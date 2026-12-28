import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ApiError, computeDataHash, computeIdempotencyKey, type CardData } from '../src/types.js';
import { MemorySessionStore } from '../src/store/memoryStore.js';
import { SqliteSessionStore } from '../src/store/sqliteStore.js';
import type { SessionStore } from '../src/store/sessionStore.js';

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

function tempStore(t: { after: (fn: () => void) => void }): SqliteSessionStore {
  const dir = mkdtempSync(join(tmpdir(), 'memorial-test-'));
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

for (const { name, make } of suites) {
  test(`${name}: criar sessão → versão 0; editar → versão 1 e hash muda; confirmação invalida na edição`, (t) => {
    const store = make(t);
    const { session, session_token } = store.createSession('2026-12-12T00:00:00.000Z');
    assert.equal(session.data_version, 0);
    assert.ok(store.authenticate(session.session_id, session_token));
    assert.equal(store.authenticate(session.session_id, 'token-errado'), false);

    const patched = store.updateCardData(
      session.session_id,
      session_token,
      { ...baseData, nome: 'Maria da Silva' },
      0,
      '2026-12-12T00:00:01.000Z',
    );
    assert.equal(patched.status, 'updated');
    if (patched.status !== 'updated') return;
    assert.equal(patched.session.data_version, 1);
    assert.equal(patched.session.status, 'awaiting_confirmation');

    const confirmed = store.confirm(
      session.session_id,
      session_token,
      1,
      '2026-12-12T00:01:00.000Z',
    );
    assert.equal(confirmed.status, 'confirmed');
    if (confirmed.status !== 'confirmed') return;
    assert.match(confirmed.confirmation_token, /^mem_ct_[a-f0-9]{48}$/);
    assert.equal(confirmed.data_hash, computeDataHash({ ...baseData, nome: 'Maria da Silva' }));

    const edited = store.updateCardData(
      session.session_id,
      session_token,
      { ...baseData, nome: 'Maria de Souza' },
      1,
      '2026-12-12T00:02:00.000Z',
    );
    assert.equal(edited.status, 'updated');
    if (edited.status !== 'updated') return;
    assert.equal(edited.session.data_version, 2);
    assert.equal(edited.session.confirmation_token_hash, undefined);
    assert.equal(edited.session.confirmation_data_hash, undefined);
    assert.equal(edited.session.confirmed_at, undefined);

    // Token do v1 não pode mais criar job.
    const rejected = store.createJobWithConsumedToken({
      sessionId: session.session_id,
      sessionToken: session_token,
      dataVersion: 1,
      confirmationToken: confirmed.confirmation_token,
      audioEnabled: true,
      now: '2026-12-12T00:02:10.000Z',
    });
    assert.equal(rejected.status, 'rejected');
    if (rejected.status !== 'rejected') return;
    assert.equal(rejected.error.code, 'stale_confirmation');
  });

  test(`${name}: updateData com expectedVersion errado → version_conflict`, (t) => {
    const store = make(t);
    const { session, session_token } = store.createSession();
    const result = store.updateCardData(session.session_id, session_token, baseData, 99);
    assert.deepEqual(result, { status: 'version_conflict', current_version: 0 });
  });

  test(`${name}: job criado atomicamente com consumo do token`, (t) => {
    const store = make(t);
    const { session, session_token } = store.createSession();
    store.updateCardData(session.session_id, session_token, baseData, 0);
    const confirmed = store.confirm(session.session_id, session_token, 1);
    assert.equal(confirmed.status, 'confirmed');
    if (confirmed.status !== 'confirmed') return;

    const result = store.createJobWithConsumedToken({
      sessionId: session.session_id,
      sessionToken: session_token,
      dataVersion: 1,
      confirmationToken: confirmed.confirmation_token,
      audioEnabled: true,
      now: '2026-12-12T00:01:00.000Z',
    });
    assert.equal(result.status, 'created');
    if (result.status !== 'created') return;
    assert.equal(result.replayed, false);
    assert.equal(result.job.status, 'pending_dispatch');
    assert.equal(
      result.job.idempotency_key,
      computeIdempotencyKey(session.session_id, 1, computeDataHash(baseData)),
    );

    const persisted = store.getSession(session.session_id);
    assert.equal(persisted?.status, 'generating');
    assert.equal(persisted?.confirmation_token_hash, undefined);
    assert.equal(persisted?.consumed_job_id, result.job.job_id);
    assert.equal(persisted?.consumed_confirmation_data_hash, computeDataHash(baseData));

    // Replay após consumo: mesmo token devolve o job existente.
    const replay = store.createJobWithConsumedToken({
      sessionId: session.session_id,
      sessionToken: session_token,
      dataVersion: 1,
      confirmationToken: confirmed.confirmation_token,
      audioEnabled: true,
      now: '2026-12-12T00:01:01.000Z',
    });
    assert.equal(replay.status, 'existing');
    if (replay.status !== 'existing') return;
    assert.equal(replay.replayed, true);
    assert.equal(replay.job.job_id, result.job.job_id);
  });

  test(`${name}: job inexistente / inexistente autenticação`, (t) => {
    const store = make(t);
    assert.equal(store.getJob('mem_job_nope'), undefined);
    assert.throws(
      () =>
        store.updateCardData('mem_sess_nope', 'token', baseData, 0),
      (error: unknown) => error instanceof ApiError && error.code === 'invalid_session',
    );
  });
}

// ---------------------------------------------------------------------------
// 2ª vinheta pelo chat (t_617c5124): uma sessão em 'done' (vinheta já gerada)
// volta a 'awaiting_confirmation' quando o chat produz um CARD NOVO (dados
// diferentes). Sem isso, o leigo não consegue pedir outra vinheta na mesma
// sessão e fica preso num card que já foi consumido.
// ---------------------------------------------------------------------------
test('sessão em done volta a awaiting_confirmation com card novo pelo chat', () => {
  const t = { after: (_fn: () => void) => undefined } as unknown as { after: (fn: () => void) => void };
  const dir = mkdtempSync(join(tmpdir(), 'memorial-test-'));
  const store = new SqliteSessionStore(join(dir, 'memorial.db'));
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const { session, session_token } = store.createSession();
  // 1ª vinheta: dados completos → confirma → gera → done
  store.saveChatTurn(session.session_id, session_token, session.data_version, 'mensagem', 'resposta', baseData, baseData, undefined);
  const conf1 = store.confirm(session.session_id, session_token, 1);
  if (!('confirmation_token' in conf1)) throw new Error('confirmação 1 falhou');
  store.createJobWithConsumedToken({
    sessionId: session.session_id,
    sessionToken: session_token,
    dataVersion: 1,
    confirmationToken: conf1.confirmation_token,
    audioEnabled: true,
  });
  store.completeJob(store.listJobs(session.session_id)[0]!.job_id, { artifacts: [] });
  const antes = store.getSession(session.session_id)!;
  assert.equal(antes.status, 'done');
  // 2ª vinheta pelo chat: o agente devolve um card DIFERENTE (novo aviso).
  const segunda: CardData = { ...baseData, mensagem: 'A despedida será às 9h, com missa logo após.' };
  store.saveChatTurn(session.session_id, session_token, antes.data_version, 'outra vinheta', 'vamos lá', segunda, segunda, undefined);
  const depois = store.getSession(session.session_id)!;
  assert.equal(depois.status, 'awaiting_confirmation');
  assert.equal(depois.data_version, antes.data_version + 1);
});

// Força compilação/import do módulo de persistência real mesmo quando o
// runner escolhe um arquivo isolado.
void (await import('../src/store/sqliteStore.js')).SqliteSessionStore;
