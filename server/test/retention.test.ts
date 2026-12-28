import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { createMemorialRuntime, createMemorialServer, type MemorialRuntime } from '../src/app.js';
import { FileArtifactStore } from '../src/artifacts/fileArtifactStore.js';
import { FakeAtendimentoAdapter } from '../src/services/atendimentoService.js';
import { RETENTION_MS, RetentionPurger } from '../src/services/retentionPurge.js';
import { MemorySessionStore } from '../src/store/memoryStore.js';
import { SqliteSessionStore } from '../src/store/sqliteStore.js';
import type { PurgeResult } from '../src/store/sessionStore.js';
import type { CardData } from '../src/types.js';

const OLD = '2026-12-01T12:00:00.000Z';
const RECENT = '2026-12-23T12:00:00.000Z';
const NOW = '2026-12-24T12:00:00.000Z';
const TOOLS_KEY = 'chave-de-ferramentas-com-mais-de-32-chars';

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

interface Harness {
  dir: string;
  dbPath: string;
  artifactDir: string;
  store: SqliteSessionStore;
  artifacts: FileArtifactStore;
}

function harness(t: test.TestContext): Harness {
  const dir = mkdtempSync(join(tmpdir(), 'memorial-retention-'));
  const dbPath = join(dir, 'memorial.db');
  const artifactDir = join(dir, 'artifacts');
  const store = new SqliteSessionStore(dbPath);
  const artifacts = new FileArtifactStore(artifactDir, store);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, dbPath, artifactDir, store, artifacts };
}

function artifactPath(artifactDir: string, artifactId: string, ext = 'mp3'): string {
  return join(artifactDir, `${artifactId}.${ext}`);
}

interface StoredArtifact {
  artifactId: string;
  path: string;
}

async function saveArtifact(
  h: Harness,
  bytes: string,
  createdAt: string = OLD,
): Promise<StoredArtifact> {
  const meta = await h.artifacts.save({ bytes: Buffer.from(bytes), contentType: 'audio/mpeg' });
  // A criação real usa o relógio corrente; aqui fixamos o carimbo para o cenário de retenção.
  h.store.saveArtifact({ ...meta, created_at: createdAt });
  return { artifactId: meta.artifact_id, path: artifactPath(h.artifactDir, meta.artifact_id) };
}

async function seedSessionWithJob(
  h: Harness,
  now: string,
  options: { bytes: string; finish: boolean },
): Promise<{ sessionId: string; token: string; jobId: string; artifact?: StoredArtifact }> {
  const { session, session_token: token } = h.store.createSession(now);
  const sessionId = session.session_id;
  const patched = h.store.updateCardData(sessionId, token, baseData, 0, now);
  assert.equal(patched.status, 'updated');
  const confirmed = h.store.confirm(sessionId, token, 1, now);
  if (confirmed.status !== 'confirmed') throw new Error('setup: confirmação falhou');
  const created = h.store.createJobWithConsumedToken({
    sessionId,
    sessionToken: token,
    confirmationToken: confirmed.confirmation_token,
    dataVersion: 1,
    audioEnabled: true,
    now,
  });
  if (created.status !== 'created') throw new Error('setup: job não criado');
  if (!options.finish) {
    h.store.markJobDispatched(created.job.job_id, 'provider-1', 'running', now);
    return { sessionId, token, jobId: created.job.job_id };
  }
  const artifact = await saveArtifact(h, options.bytes, now);
  h.store.completeJob(created.job.job_id, {
    artifacts: [{ artifact_id: artifact.artifactId, content_type: 'audio/mpeg', duration_ms: 1000 }],
    now,
  });
  return { sessionId, token, jobId: created.job.job_id, artifact };
}

function rawCounts(dbPath: string, sessionId: string): Record<string, number> {
  const db = new DatabaseSync(dbPath);
  try {
    const count = (table: string): number => {
      const row = db.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE session_id = ?`).get(sessionId) as { c: number };
      return Number(row.c);
    };
    return {
      sessions: count('memorial_sessions'),
      chat: count('memorial_chat'),
      progress: count('memorial_chat_progress'),
      jobs: count('memorial_jobs'),
    };
  } finally {
    db.close();
  }
}

test('retenção 7d: sessão antiga sai com chat/progresso/jobs/artefato; recente e recém-tocada ficam', async (t) => {
  const h = harness(t);

  // Sessão antiga completa: conversa + progresso + job concluído + artefato.
  const old = await seedSessionWithJob(h, OLD, { bytes: 'audio-antigo', finish: true });
  h.store.saveChatTurn(old.sessionId, old.token, 1, 'oi', 'olá, vamos começar', undefined, { nome: 'Parcial' });
  assert.equal(rawCounts(h.dbPath, old.sessionId).chat, 2);
  assert.equal(rawCounts(h.dbPath, old.sessionId).progress, 1);

  // Sessão recente: fica inteira.
  const recent = await seedSessionWithJob(h, RECENT, { bytes: 'audio-recente', finish: true });

  // Sessão criada há mais de 7 dias mas tocada dentro da janela: recência fica.
  const touched = h.store.createSession(OLD);
  h.store.updateCardData(touched.session.session_id, touched.session_token, baseData, 0, RECENT);

  const purger = new RetentionPurger(h.store, h.artifacts);
  const result = purger.run(NOW);

  assert.equal(result.cutoff, new Date(Date.parse(NOW) - RETENTION_MS).toISOString());
  assert.equal(result.sessions_removed, 1);
  assert.equal(result.chat_removed, 2);
  assert.equal(result.chat_progress_removed, 1);
  assert.equal(result.jobs_removed, 1);
  assert.equal(result.artifacts_removed, 1);
  assert.equal(result.files_removed, 1);
  assert.deepEqual(rawCounts(h.dbPath, old.sessionId), { sessions: 0, chat: 0, progress: 0, jobs: 0 });

  // Antiga: sessão, job, metadado e arquivo somem.
  assert.equal(h.store.getSession(old.sessionId), undefined);
  assert.equal(h.store.authenticate(old.sessionId, old.token), false);
  assert.equal(h.store.listJobs(old.sessionId).length, 0);
  assert.equal(h.artifacts.getMetadata(old.artifact!.artifactId), undefined);
  assert.equal(existsSync(old.artifact!.path), false);

  // Recente: tudo preservado.
  assert.ok(h.store.getSession(recent.sessionId));
  assert.equal(h.store.listJobs(recent.sessionId).length, 1);
  assert.ok(h.artifacts.getMetadata(recent.artifact!.artifactId));
  assert.equal(existsSync(recent.artifact!.path), true);

  // Tocada na janela: preservada mesmo com created_at antigo.
  assert.ok(h.store.getSession(touched.session.session_id));
});

test('retenção 7d: sessão antiga com job em andamento não é apagada', async (t) => {
  const h = harness(t);
  const running = await seedSessionWithJob(h, OLD, { bytes: 'audio-em-andamento', finish: false });
  const store = h.store;
  const pending = store.createSession(OLD);
  store.updateCardData(pending.session.session_id, pending.session_token, baseData, 0, OLD);
  const confirmed = store.confirm(pending.session.session_id, pending.session_token, 1, OLD);
  if (confirmed.status !== 'confirmed') throw new Error('setup');
  const pendingJob = store.createJobWithConsumedToken({
    sessionId: pending.session.session_id,
    sessionToken: pending.session_token,
    confirmationToken: confirmed.confirmation_token,
    dataVersion: 1,
    audioEnabled: true,
    now: OLD,
  });
  assert.equal(pendingJob.status, 'created');

  const purger = new RetentionPurger(store, h.artifacts);
  const result = purger.run(NOW);

  assert.equal(result.sessions_removed, 0);
  assert.equal(result.jobs_removed, 0);
  assert.ok(store.getSession(running.sessionId));
  assert.equal(store.getJob(running.jobId)?.status, 'running');
  assert.equal(running.artifact, undefined);
  assert.ok(store.getSession(pending.session.session_id));
  assert.equal(store.listJobs(pending.session.session_id).length, 1);
});

test('retenção 7d: artefato compartilhado com sessão retida não é apagado', async (t) => {
  const h = harness(t);
  const shared = await saveArtifact(h, 'audio-compartilhado', OLD);

  const oldSession = h.store.createSession(OLD);
  h.store.updateCardData(oldSession.session.session_id, oldSession.session_token, baseData, 0, OLD);
  const oldConfirmed = h.store.confirm(oldSession.session.session_id, oldSession.session_token, 1, OLD);
  if (oldConfirmed.status !== 'confirmed') throw new Error('setup');
  const oldJob = h.store.createJobWithConsumedToken({
    sessionId: oldSession.session.session_id,
    sessionToken: oldSession.session_token,
    confirmationToken: oldConfirmed.confirmation_token,
    dataVersion: 1,
    audioEnabled: true,
    now: OLD,
  });
  if (oldJob.status !== 'created') throw new Error('setup');
  h.store.completeJob(oldJob.job.job_id, {
    artifacts: [{ artifact_id: shared.artifactId, content_type: 'audio/mpeg' }],
    now: OLD,
  });

  const recent = h.store.createSession(RECENT);
  h.store.updateCardData(recent.session.session_id, recent.session_token, baseData, 0, RECENT);
  const recentConfirmed = h.store.confirm(recent.session.session_id, recent.session_token, 1, RECENT);
  if (recentConfirmed.status !== 'confirmed') throw new Error('setup');
  const recentJob = h.store.createJobWithConsumedToken({
    sessionId: recent.session.session_id,
    sessionToken: recent.session_token,
    confirmationToken: recentConfirmed.confirmation_token,
    dataVersion: 1,
    audioEnabled: true,
    now: RECENT,
  });
  if (recentJob.status !== 'created') throw new Error('setup');
  h.store.completeJob(recentJob.job.job_id, {
    artifacts: [{ artifact_id: shared.artifactId, content_type: 'audio/mpeg' }],
    now: RECENT,
  });

  const result = new RetentionPurger(h.store, h.artifacts).run(NOW);

  assert.equal(result.sessions_removed, 1);
  assert.equal(result.artifacts_removed, 0);
  assert.equal(result.files_removed, 0);
  assert.equal(h.store.getSession(oldSession.session.session_id), undefined);
  assert.ok(h.store.getSession(recent.session.session_id));
  assert.ok(h.artifacts.getMetadata(shared.artifactId), 'artefato ainda referenciado por job retido');
  assert.equal(existsSync(shared.path), true);
});

test('retenção 7d: arquivos órfãos antigos em artifacts são removidos; recentes e alheios ficam', (t) => {
  const h = harness(t);
  const oldOrphanId = `artifact_${'b'.repeat(32)}`;
  const recentOrphanId = `artifact_${'c'.repeat(32)}`;
  const oldOrphan = artifactPath(h.artifactDir, oldOrphanId);
  const recentOrphan = artifactPath(h.artifactDir, recentOrphanId);
  const other = join(h.artifactDir, 'nota.txt');
  writeFileSync(oldOrphan, 'orfao-antigo');
  writeFileSync(recentOrphan, 'orfao-recente');
  writeFileSync(other, 'alheio');
  utimesSync(oldOrphan, new Date(OLD), new Date(OLD));
  utimesSync(other, new Date(OLD), new Date(OLD));
  utimesSync(recentOrphan, new Date(RECENT), new Date(RECENT));

  const result = new RetentionPurger(h.store, h.artifacts).run(NOW);

  assert.deepEqual(result.orphans_removed, [oldOrphanId]);
  assert.equal(existsSync(oldOrphan), false);
  assert.equal(existsSync(recentOrphan), true);
  assert.equal(existsSync(other), true);
});

test('retenção 7d: MemorySessionStore mantém paridade (antiga sai, recente e job ativo ficam)', (t) => {
  const store = new MemorySessionStore();
  const dir = mkdtempSync(join(tmpdir(), 'memorial-retention-mem-'));
  const artifacts = new FileArtifactStore(dir, {
    saveArtifact: () => undefined,
    getArtifact: () => undefined,
  });
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const oldSession = store.createSession(OLD);
  store.updateCardData(oldSession.session.session_id, oldSession.session_token, baseData, 0, OLD);
  const oldConf = store.confirm(oldSession.session.session_id, oldSession.session_token, 1, OLD);
  if (oldConf.status !== 'confirmed') throw new Error('setup');
  const oldJob = store.createJobWithConsumedToken({
    sessionId: oldSession.session.session_id,
    sessionToken: oldSession.session_token,
    confirmationToken: oldConf.confirmation_token,
    dataVersion: 1,
    audioEnabled: true,
    now: OLD,
  });
  if (oldJob.status !== 'created') throw new Error('setup');
  store.completeJob(oldJob.job.job_id, { artifacts: [], now: OLD });

  const progressOnly = store.createSession(OLD);
  store.setMusicSelection(progressOnly.session.session_id, progressOnly.session_token, {
    fonte: 'catalogo',
    catalog_id: 'piano_suave_solene',
  }, OLD);

  const active = store.createSession(OLD);
  store.updateCardData(active.session.session_id, active.session_token, baseData, 0, OLD);
  const activeConf = store.confirm(active.session.session_id, active.session_token, 1, OLD);
  if (activeConf.status !== 'confirmed') throw new Error('setup');
  const activeJob = store.createJobWithConsumedToken({
    sessionId: active.session.session_id,
    sessionToken: active.session_token,
    confirmationToken: activeConf.confirmation_token,
    dataVersion: 1,
    audioEnabled: true,
    now: OLD,
  });
  assert.equal(activeJob.status, 'created');

  const recent = store.createSession(RECENT);

  const purger = new RetentionPurger(store, artifacts);
  const result = purger.run(NOW);

  assert.equal(result.sessions_removed, 2);
  assert.equal(result.jobs_removed, 1);
  assert.equal(result.chat_progress_removed, 1);
  assert.equal(store.getSession(oldSession.session.session_id), undefined);
  assert.equal(store.getSession(progressOnly.session.session_id), undefined);
  assert.equal(store.listJobs(oldSession.session.session_id).length, 0);
  assert.ok(store.getSession(active.session.session_id));
  assert.equal(store.listJobs(active.session.session_id).length, 1);
  assert.ok(store.getSession(recent.session.session_id));
});

test('retenção 7d: start() expurga imediatamente e agenda sem manter o processo vivo', (t) => {
  const store = new MemorySessionStore();
  const dir = mkdtempSync(join(tmpdir(), 'memorial-retention-start-'));
  const artifacts = new FileArtifactStore(dir, {
    saveArtifact: () => undefined,
    getArtifact: () => undefined,
  });
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const old = store.createSession(OLD);
  const purger = new RetentionPurger(store, artifacts, { now: () => Date.parse(NOW) });
  purger.start(60_000);
  t.after(() => purger.stop());
  assert.equal(store.getSession(old.session.session_id), undefined);
  purger.start(60_000); // idempotente
  purger.stop();
});

async function boot(
  t: test.TestContext,
  options: Parameters<typeof createMemorialRuntime>[0],
): Promise<{ baseUrl: string; runtime: MemorialRuntime }> {
  const runtime = createMemorialRuntime(options);
  const server = createMemorialServer(runtime);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    runtime.close();
  });
  const address = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${address.port}`, runtime };
}

async function jsonFetch(url: string, init: RequestInit = {}): Promise<{ status: number; body: any }> {
  const response = await fetch(url, init);
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined };
}

test('retenção 7d: gatilho manual /internal/tools/purge_expired exige chave das ferramentas', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'memorial-retention-http-'));
  const store = new SqliteSessionStore(join(dir, 'memorial.db'));
  const artifactDir = join(dir, 'artifacts');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const old = store.createSession(OLD);
  const { baseUrl } = await boot(t, {
    store,
    artifactDir,
    atendimento: new FakeAtendimentoAdapter({ reply: 'ok', state: {} }),
    toolsKey: TOOLS_KEY,
  });
  const url = `${baseUrl}/internal/tools/purge_expired`;

  const missing = await jsonFetch(url, { method: 'POST' });
  assert.equal(missing.status, 401);
  const wrong = await jsonFetch(url, { method: 'POST', headers: { 'x-memorial-tools-key': 'x'.repeat(TOOLS_KEY.length) } });
  assert.equal(wrong.status, 401);
  assert.ok(store.getSession(old.session.session_id), 'sem chave não expurga');

  const getWrong = await jsonFetch(url, { method: 'GET', headers: { 'x-memorial-tools-key': TOOLS_KEY } });
  assert.equal(getWrong.status, 405);

  const ok = await jsonFetch(url, { method: 'POST', headers: { 'x-memorial-tools-key': TOOLS_KEY } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.ok, true);
  const result = ok.body.result as PurgeResult;
  assert.equal(result.sessions_removed, 1);
  assert.equal(store.getSession(old.session.session_id), undefined);
});
