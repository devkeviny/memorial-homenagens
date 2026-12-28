import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { setTimeout as delay } from 'node:timers/promises';

import {
  ApiError,
  computeDataHash,
  computeIdempotencyKey,
  hashToken,
  type CardData,
  type MemorialJob,
} from '../src/types.js';
import { MemorySessionStore } from '../src/store/memoryStore.js';
import { SqliteSessionStore } from '../src/store/sqliteStore.js';
import type { SessionStore } from '../src/store/sessionStore.js';
import { DisabledJobPort, FakeJobPort, type JobPort } from '../src/jobs/jobPort.js';
import { VinhetaService, type GenerateAccepted } from '../src/services/vinhetaService.js';

const baseData: CardData = {
  nome: 'João da Silva',
  nascimento: '15/04/1954',
  falecimento: '20/11/2026',
  cidade: 'São Paulo/SP',
  velorio: 'Cemitério Municipal, Sala 02, 8h',
  sepultamento: 'Cemitério da Paz, 22/12 às 16h',
  mensagem: 'Sua memória permanecerá viva em cada coração que tocou.',
  voz: 'voz-solene-masculina',
};

const NOW_1 = '2026-12-12T00:01:00.000Z';
const NOW_2 = '2026-12-12T00:01:01.000Z';
const NOW_3 = '2026-12-12T00:01:02.000Z';

const compiledRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
// O worker .mjs não é emitido pelo tsc: roda do fonte e importa o JS compilado.
const workerPath = join(process.cwd(), 'server/test/_concurrencyWorker.mjs');

function tempStore(t: { after: (fn: () => void) => void }): SqliteSessionStore {
  const dir = mkdtempSync(join(tmpdir(), 'memorial-t3-'));
  const store = new SqliteSessionStore(join(dir, 'memorial.db'));
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return store;
}

const suites: Array<{ name: string; make: (t: { after: (fn: () => void) => void }) => SessionStore }> = [
  { name: 'MemorySessionStore', make: () => new MemorySessionStore() },
  { name: 'SqliteSessionStore', make: tempStore },
];

function setupConfirmed(store: SessionStore): {
  sessionId: string;
  sessionToken: string;
  confirmationToken: string;
  dataVersion: number;
} {
  const { session, session_token } = store.createSession('2026-12-12T00:00:00.000Z');
  const updated = store.updateCardData(session.session_id, session_token, baseData, 0, NOW_1);
  assert.equal(updated.status, 'updated');
  const confirmed = store.confirm(session.session_id, session_token, 1, NOW_1);
  assert.equal(confirmed.status, 'confirmed');
  if (confirmed.status !== 'confirmed') throw new Error('setup: confirmação falhou');
  return {
    sessionId: session.session_id,
    sessionToken: session_token,
    confirmationToken: confirmed.confirmation_token,
    dataVersion: 1,
  };
}

async function expectApiError(
  promise: Promise<unknown>,
  code: string,
  httpStatus: number,
  message: string,
): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof ApiError, `${message}: esperava ApiError, recebeu ${String(error)}`);
    if (!(error instanceof ApiError)) throw error;
    assert.equal(error.code, code, `${message}: code`);
    assert.equal(error.httpStatus, httpStatus, `${message}: httpStatus`);
    return error;
  }
  assert.fail(`${message}: esperava rejeição ${code}/${httpStatus}, mas resolveu`);
}

function pendingJobs(store: SessionStore, sessionId: string): MemorialJob[] {
  return store.listJobs(sessionId).filter((job) => job.status === 'pending_dispatch');
}

// ---------------------------------------------------------------------------
// CT-01 (contrato do seu mapeamento): sem confirmação/token inválido → 409,
// happy path com FakeJobPort → 202, exatamente 1 chamada de JobPort.
// ---------------------------------------------------------------------------
for (const { name, make } of suites) {
  test(`${name} CT-01a: sem confirmação → 409, sem job e sem chamada ao JobPort`, async (t) => {
    const store = make(t);
    const { session, session_token } = store.createSession();
    const updated = store.updateCardData(session.session_id, session_token, baseData, 0, NOW_1);
    assert.equal(updated.status, 'updated');

    const fake = new FakeJobPort();
    const service = new VinhetaService(store, fake);
    const error = await expectApiError(
      service.generate({
        sessionId: session.session_id,
        sessionToken: session_token,
        dataVersion: 1,
        confirmationToken: 'mem_ct_token_inexistente',
        audioEnabled: true,
        now: NOW_2,
      }),
      'confirmation_required',
      409,
      'sem confirmação prévia',
    );
    assert.equal(error.httpStatus, 409);
    assert.equal(store.listJobs(session.session_id).length, 0);
    assert.equal(fake.calls, 0, 'JobPort não pode ser chamado sem confirmação');
    const persisted = store.getSession(session.session_id);
    assert.equal(persisted?.status, 'awaiting_confirmation');
    assert.equal(persisted?.data_version, 1);
  });

  test(`${name} CT-01b: token errado → 409 (confirmation_mismatch), sem consumir e sem criar job`, async (t) => {
    const store = make(t);
    const fixture = setupConfirmed(store);
    const fake = new FakeJobPort();
    const service = new VinhetaService(store, fake);

    await expectApiError(
      service.generate({
        sessionId: fixture.sessionId,
        sessionToken: fixture.sessionToken,
        dataVersion: fixture.dataVersion,
        confirmationToken: 'mem_ct_token_errado',
        audioEnabled: true,
        now: NOW_2,
      }),
      'confirmation_mismatch',
      409,
      'token errado',
    );
    assert.equal(fake.calls, 0);
    assert.equal(store.listJobs(fixture.sessionId).length, 0);
    const persisted = store.getSession(fixture.sessionId);
    assert.equal(persisted?.status, 'confirmed');
    assert.ok(persisted?.confirmation_token_hash, 'token correto deve continuar pendente');
    assert.equal(persisted?.consumed_job_id, undefined);
    assert.equal(persisted?.consumed_confirmation_token_hash, undefined);
  });

  test(`${name} CT-01c: happy path com FakeJobPort → 202 + 1 job + 1 chamada, replay após consumo`, async (t) => {
    const store = make(t);
    const fixture = setupConfirmed(store);
    const fake = new FakeJobPort();
    const service = new VinhetaService(store, fake);
    const input = {
      sessionId: fixture.sessionId,
      sessionToken: fixture.sessionToken,
      dataVersion: fixture.dataVersion,
      confirmationToken: fixture.confirmationToken,
      audioEnabled: true,
      now: NOW_2,
    };

    const first: GenerateAccepted = await service.generate(input);
    assert.equal(first.httpStatus, 202);
    assert.equal(first.replayed, false);
    assert.match(first.job_id, /^mem_job_[a-f0-9]{32}$/);
    assert.equal(first.status, 'queued');
    assert.match(first.provider_job_id ?? '', /^job_provider_[a-f0-9]{24}$/);
    assert.equal(fake.calls, 1, 'JobPort chamado exatamente 1 vez após commit');

    const expectedHash = computeDataHash(baseData);
    assert.equal(
      first.job_id,
      store.listJobs(fixture.sessionId)[0]?.job_id,
      'job retornado deve ser o persistido',
    );
    const job = store.getJob(first.job_id);
    assert.ok(job);
    assert.equal(job?.data_hash, expectedHash);
    assert.equal(job?.idempotency_key, computeIdempotencyKey(fixture.sessionId, 1, expectedHash));
    assert.equal(job?.provider_job_id, first.provider_job_id);

    const persisted = store.getSession(fixture.sessionId);
    assert.equal(persisted?.status, 'generating');
    assert.equal(persisted?.confirmation_token_hash, undefined);
    assert.equal(persisted?.confirmation_data_hash, undefined);
    assert.equal(persisted?.confirmation_data_version, undefined);
    assert.equal(persisted?.confirmation_expires_at, undefined);
    assert.equal(persisted?.consumed_confirmation_token_hash, hashToken(fixture.confirmationToken));
    assert.equal(persisted?.consumed_confirmation_data_version, 1);
    assert.equal(persisted?.consumed_confirmation_data_hash, expectedHash);
    assert.equal(persisted?.consumed_job_id, first.job_id);

    // Replay após consumo: mesmo token devolve o mesmo job, sem 2ª chamada.
    const replay = await service.generate({ ...input, now: NOW_3 });
    assert.equal(replay.httpStatus, 202);
    assert.equal(replay.replayed, true);
    assert.equal(replay.job_id, first.job_id);
    assert.equal(replay.provider_job_id, first.provider_job_id);
    assert.equal(store.listJobs(fixture.sessionId).length, 1, 'replay não cria segundo job');
    assert.equal(fake.calls, 1, 'replay não chama JobPort');
    assert.equal(pendingJobs(store, fixture.sessionId).length, 0);
  });
}

// ---------------------------------------------------------------------------
// CT-02: edição após confirmação invalida a trava e exige nova confirmação.
// ---------------------------------------------------------------------------
for (const { name, make } of suites) {
  test(`${name} CT-02: editar após confirmar invalida token, cria nova versão e exige reconfirmação`, async (t) => {
    const store = make(t);
    const fixture = setupConfirmed(store);
    const fake = new FakeJobPort();
    const service = new VinhetaService(store, fake);

    // Token de v1 é válidado antes da edição (sanity sem consumir? não: apenas
    // confirma que o fixture está consistente).
    const before = store.getSession(fixture.sessionId);
    assert.equal(before?.confirmation_data_version, 1);
    assert.equal(before?.confirmation_data_hash, computeDataHash(baseData));

    const edited = store.updateCardData(
      fixture.sessionId,
      fixture.sessionToken,
      { ...baseData, nome: 'Maria de Souza' },
      1,
      NOW_2,
    );
    assert.equal(edited.status, 'updated');
    if (edited.status !== 'updated') return;
    assert.equal(edited.session.data_version, 2);
    assert.equal(edited.session.status, 'awaiting_confirmation');
    assert.equal(edited.session.confirmation_token_hash, undefined);
    assert.equal(edited.session.confirmation_data_hash, undefined);
    assert.equal(edited.session.confirmation_data_version, undefined);
    assert.equal(edited.session.confirmation_expires_at, undefined);
    assert.equal(edited.session.confirmed_at, undefined);

    // Token do v1 não gera job no v2.
    await expectApiError(
      service.generate({
        sessionId: fixture.sessionId,
        sessionToken: fixture.sessionToken,
        dataVersion: 2,
        confirmationToken: fixture.confirmationToken,
        audioEnabled: true,
        now: NOW_2,
      }),
      'confirmation_required',
      409,
      'token v1 após edição para v2',
    );
    assert.equal(fake.calls, 0);
    assert.equal(store.listJobs(fixture.sessionId).length, 0);

    // Também não pode usar a versão antiga do token.
    const old = store.createJobWithConsumedToken({
      sessionId: fixture.sessionId,
      sessionToken: fixture.sessionToken,
      dataVersion: 1,
      confirmationToken: fixture.confirmationToken,
      audioEnabled: true,
      now: NOW_2,
    });
    assert.equal(old.status, 'rejected');
    if (old.status === 'rejected') assert.equal(old.error.code, 'stale_confirmation');

    // Reconfirma v2 e conclui: 1 job na nova versão/hash.
    const confirmedV2 = store.confirm(fixture.sessionId, fixture.sessionToken, 2, NOW_2);
    assert.equal(confirmedV2.status, 'confirmed');
    if (confirmedV2.status !== 'confirmed') return;
    assert.notEqual(confirmedV2.confirmation_token, fixture.confirmationToken);
    assert.equal(confirmedV2.data_hash, computeDataHash({ ...baseData, nome: 'Maria de Souza' }));

    const accepted = await service.generate({
      sessionId: fixture.sessionId,
      sessionToken: fixture.sessionToken,
      dataVersion: 2,
      confirmationToken: confirmedV2.confirmation_token,
      audioEnabled: true,
      now: NOW_3,
    });
    assert.equal(accepted.httpStatus, 202);
    assert.equal(accepted.replayed, false);
    assert.equal(fake.calls, 1);
    assert.equal(store.listJobs(fixture.sessionId).length, 1);
    assert.equal(store.getJob(accepted.job_id)?.data_hash, confirmedV2.data_hash);
  });
}

// ---------------------------------------------------------------------------
// CT-06: 503 audio_unavailable sem consumir token/sem job; retry idêntico;
// ao habilitar, cria 1 job (com FakeJobPort).
// ---------------------------------------------------------------------------
for (const { name, make } of suites) {
  test(`${name} CT-06: audioEnabled=false → 503 audio_unavailable sem consumo; retry; habilitado cria 1 job`, async (t) => {
    const store = make(t);
    const fixture = setupConfirmed(store);
    const fake = new FakeJobPort();
    const service = new VinhetaService(store, fake);
    const input = {
      sessionId: fixture.sessionId,
      sessionToken: fixture.sessionToken,
      dataVersion: fixture.dataVersion,
      confirmationToken: fixture.confirmationToken,
      audioEnabled: false,
      now: NOW_2,
    };

    const firstError = await expectApiError(
      service.generate(input),
      'audio_unavailable',
      503,
      'primeira tentativa com áudio indisponível',
    );
    assert.equal(firstError.code, 'audio_unavailable');
    assert.equal(fake.calls, 0, 'JobPort não pode ser chamado com áudio indisponível');

    let persisted = store.getSession(fixture.sessionId);
    assert.equal(persisted?.status, 'confirmed', 'status não muda');
    assert.equal(persisted?.data_version, 1);
    assert.ok(persisted?.confirmation_token_hash, 'token permanece pendente');
    assert.equal(persisted?.confirmation_token_hash, hashToken(fixture.confirmationToken));
    assert.equal(persisted?.confirmation_data_version, 1);
    assert.equal(persisted?.confirmation_data_hash, computeDataHash(baseData));
    assert.equal(persisted?.consumed_job_id, undefined);
    assert.equal(persisted?.consumed_confirmation_token_hash, undefined);
    assert.equal(store.listJobs(fixture.sessionId).length, 0);

    // Retry idêntico: mesmo 503, ainda sem consumo e sem job.
    await expectApiError(
      service.generate({ ...input, now: NOW_3 }),
      'audio_unavailable',
      503,
      'retry idêntico com áudio indisponível',
    );
    persisted = store.getSession(fixture.sessionId);
    assert.equal(persisted?.confirmation_token_hash, hashToken(fixture.confirmationToken));
    assert.equal(persisted?.consumed_job_id, undefined);
    assert.equal(store.listJobs(fixture.sessionId).length, 0);
    assert.equal(fake.calls, 0);

    // Ao habilitar, o MESMO token cria exatamente 1 job.
    const accepted = await service.generate({ ...input, audioEnabled: true, now: NOW_3 });
    assert.equal(accepted.httpStatus, 202);
    assert.equal(accepted.replayed, false);
    assert.equal(fake.calls, 1);
    assert.equal(store.listJobs(fixture.sessionId).length, 1);
    assert.equal(store.getJob(accepted.job_id)?.status, 'queued');
    assert.equal(store.getSession(fixture.sessionId)?.consumed_job_id, accepted.job_id);
  });
}

for (const { name, make } of suites) {
  test(`${name} porta desabilitada com flag ativa retorna 503 sem consumir confirmação ou criar job`, async (t) => {
    const store = make(t);
    const fixture = setupConfirmed(store);
    const port = new DisabledJobPort();
    let calls = 0;
    const original = port.createJob.bind(port);
    port.createJob = async () => { calls += 1; return original(); };
    const service = new VinhetaService(store, port);
    await expectApiError(service.generate({
      sessionId: fixture.sessionId,
      sessionToken: fixture.sessionToken,
      dataVersion: fixture.dataVersion,
      confirmationToken: fixture.confirmationToken,
      audioEnabled: true,
      now: NOW_2,
    }), 'audio_unavailable', 503, 'porta desabilitada');
    const session = store.getSession(fixture.sessionId);
    assert.equal(session?.status, 'confirmed');
    assert.equal(session?.confirmation_token_hash, hashToken(fixture.confirmationToken));
    assert.equal(session?.consumed_job_id, undefined);
    assert.equal(store.listJobs(fixture.sessionId).length, 0);
    assert.equal(calls, 0);
    const enabled = new VinhetaService(store, new FakeJobPort());
    const input = {
      sessionId: fixture.sessionId, sessionToken: fixture.sessionToken,
      dataVersion: fixture.dataVersion, confirmationToken: fixture.confirmationToken,
      audioEnabled: true, now: NOW_2,
    };
    const created = await enabled.generate(input);
    const replay = await service.generate(input);
    assert.equal(replay.replayed, true);
    assert.equal(replay.job_id, created.job_id);
    assert.equal(calls, 0);
  });
}

// ---------------------------------------------------------------------------
// CT-01d: token de outra sessão → confirmation_mismatch (mapping T3).
// ---------------------------------------------------------------------------
test('CT-01d: token de outra sessão/versão → confirmation_mismatch, sem job', async (t) => {
  const store = tempStore(t);
  const fake = new FakeJobPort();
  const service = new VinhetaService(store, fake);
  const a = setupConfirmed(store);
  const b = setupConfirmed(store);
  assert.notEqual(a.sessionId, b.sessionId);

  await expectApiError(
    service.generate({
      sessionId: a.sessionId,
      sessionToken: a.sessionToken,
      dataVersion: a.dataVersion,
      confirmationToken: b.confirmationToken,
      audioEnabled: true,
      now: NOW_2,
    }),
    'confirmation_mismatch',
    409,
    'token de outra sessão',
  );
  assert.equal(fake.calls, 0);
  assert.equal(store.listJobs(a.sessionId).length, 0);
  assert.equal(store.listJobs(b.sessionId).length, 0);
});

// ---------------------------------------------------------------------------
// CT-06b: FakeJobPort falha após commit → job fica pending_dispatch (nunca
// duas criações para a mesma chave); retry replay devolve o mesmo job.
// ---------------------------------------------------------------------------
test('CT-06b: falha do JobPort após commit preserva job pending_dispatch', async (t) => {
  const store = tempStore(t);
  const fixture = setupConfirmed(store);
  const failing = new FakeJobPort({ failWith: new Error('provider down') });
  const service = new VinhetaService(store, failing);
  const input = {
    sessionId: fixture.sessionId,
    sessionToken: fixture.sessionToken,
    dataVersion: fixture.dataVersion,
    confirmationToken: fixture.confirmationToken,
    audioEnabled: true,
    now: NOW_2,
  };
  await assert.rejects(service.generate(input), /provider down/);
  const jobs = store.listJobs(fixture.sessionId);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0]?.status, 'pending_dispatch');
  assert.equal(failing.calls, 1);

  // Retry com o mesmo token e um JobPort saudável: replay do mesmo job,
  // sem nova chamada ao provider.
  const healthy = new FakeJobPort();
  const retryService = new VinhetaService(store, healthy);
  const replay = await retryService.generate({ ...input, now: NOW_3 });
  assert.equal(replay.replayed, true);
  assert.equal(replay.job_id, jobs[0]?.job_id);
  assert.equal(replay.status, 'pending_dispatch');
  assert.equal(healthy.calls, 0);
  assert.equal(store.listJobs(fixture.sessionId).length, 1);
});

// ---------------------------------------------------------------------------
// Concorrência real: N worker_threads no MESMO arquivo SQLite, todos com o
// mesmo token/versão. Exatamente 1 created, N-1 replayed, mesmo job_id, 1 job
// persistido e zero 5xx/erros de lock.
// ---------------------------------------------------------------------------
type WorkerResult =
  | { ok: true; replayed: boolean; status: number; jobId: string; providerCalls: number }
  | { ok: false; code?: string; httpStatus?: number; message?: string };

function runWorker(dbPath: string, fixture: {
  sessionId: string;
  sessionToken: string;
  dataVersion: number;
  confirmationToken: string;
}): Promise<WorkerResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerPath, {
      workerData: { distRoot: compiledRoot, dbPath, ...fixture },
    });
    let settled = false;
    const finish = (result: WorkerResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    worker.once('message', (message: WorkerResult) => finish(message));
    worker.once('error', (error) => reject(error));
    worker.once('exit', (code) => {
      if (!settled) {
        if (code === 0) reject(new Error('worker terminou sem postMessage'));
        else reject(new Error(`worker saiu com código ${code}`));
      }
    });
  });
}

test('CT-06 concorrência real: N processos no mesmo SQLite → 1 job, N-1 replays, mesmo job_id, zero 5xx', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'memorial-t3-race-'));
  const dbPath = join(dir, 'memorial.db');
  const seed = new SqliteSessionStore(dbPath);
  // O worker chama generate() sem `now` — usa o relógio real. Confirmação
  // precisa ser emitida com horários reais para não expirar o TTL.
  const seeded = seed.createSession();
  const updated = seed.updateCardData(seeded.session.session_id, seeded.session_token, baseData, 0);
  assert.equal(updated.status, 'updated');
  const confirmed = seed.confirm(seeded.session.session_id, seeded.session_token, 1);
  assert.equal(confirmed.status, 'confirmed');
  if (confirmed.status !== 'confirmed') throw new Error('seed: confirmação falhou');
  const fixture = {
    sessionId: seeded.session.session_id,
    sessionToken: seeded.session_token,
    dataVersion: 1,
    confirmationToken: confirmed.confirmation_token,
  };
  seed.close();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const N = 8;
  const startAt = Date.now() + 500;
  const results = await Promise.all(
    Array.from({ length: N }, async () => {
      const wait = startAt - Date.now();
      if (wait > 0) await delay(wait);
      return runWorker(dbPath, fixture);
    }),
  );

  const failures = results.filter((r): r is Extract<WorkerResult, { ok: false }> => !r.ok);
  assert.deepEqual(
    failures,
    [],
    `nenhum worker pode falhar (5xx/erro): ${JSON.stringify(failures.slice(0, 3))}`,
  );
  const oks = results.filter((r): r is Extract<WorkerResult, { ok: true }> => r.ok);
  assert.equal(oks.length, N);
  for (const result of oks) {
    assert.equal(result.status, 202, 'todas as respostas são 202 (nada de 5xx)');
  }
  const created = oks.filter((r) => r.replayed === false);
  const replayed = oks.filter((r) => r.replayed === true);
  assert.equal(created.length, 1, 'exatamente 1 created');
  assert.equal(replayed.length, N - 1, 'demais são replays');
  const ids = new Set(oks.map((r) => r.jobId));
  assert.equal(ids.size, 1, 'todos veem o mesmo job_id');
  assert.equal(created[0]?.jobId, replayed[0]?.jobId);
  assert.ok(oks.every((r) => r.providerCalls === (r.replayed ? 0 : 1)), 'só o vencedor chama JobPort');
  assert.equal(oks.reduce((sum, r) => sum + r.providerCalls, 0), 1, 'JobPort total = 1');

  const verify = new SqliteSessionStore(dbPath);
  const jobs = verify.listJobs(fixture.sessionId);
  assert.equal(jobs.length, 1, 'exatamente 1 job persistido no SQLite');
  assert.equal(jobs[0]?.job_id, [...ids][0]);
  assert.equal(jobs[0]?.data_version, 1);
  assert.equal(jobs[0]?.data_hash, computeDataHash(baseData));
  assert.equal(jobs[0]?.status, 'queued', 'vencedor atualizou para queued após commit');
  const session = verify.getSession(fixture.sessionId);
  assert.equal(session?.status, 'generating');
  assert.equal(session?.consumed_job_id, jobs[0]?.job_id);
  assert.equal(session?.consumed_confirmation_token_hash, hashToken(fixture.confirmationToken));
  assert.equal(session?.confirmation_token_hash, undefined);
  verify.close();
});