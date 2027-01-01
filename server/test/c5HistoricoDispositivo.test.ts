/**
 * C5/SPEC 007 (t_823c80d7): histórico permanente do visitante por device-id
 * anônimo. Roda os dois stores (Memory + Sqlite) e o runtime real.
 *
 * Provas:
 *  - Sessões nascem com a âncora do dispositivo (header x-memorial-device-id).
 *  - GET /history devolve jobs de TODAS as sessões do MESMO dispositivo —
 *    e nada de outro dispositivo.
 *  - Artefato de sessão antiga do mesmo dispositivo é acessível pela sessão
 *    nova (posse pelo dispositivo), mas nunca por sessão de terceiros.
 *  - Header fora do formato UUID v4 é ignorado (nunca vira vínculo).
 *  - CORS anuncia o header (frontend cross-origin precisa do allow-headers).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

import { createMemorialRuntime, createMemorialServer } from '../src/app.js';
import { FakeAtendimentoAdapter } from '../src/services/atendimentoService.js';
import { FakeJobPort } from '../src/jobs/jobPort.js';
import { MemorySessionStore } from '../src/store/memoryStore.js';
import { SqliteSessionStore } from '../src/store/sqliteStore.js';
import type { SessionStore } from '../src/store/sessionStore.js';
import type { CardData } from '../src/types.js';

const DEVICE_A = '01234567-89ab-4cde-8f01-23456789abcd';
const DEVICE_B = 'fedcba98-7654-4321-8abc-def012345678';

const cardData: CardData = {
  nome: 'João da Silva',
  nascimento: '15/04/1954',
  falecimento: '20/11/2026',
  cidade: 'São Paulo/SP',
  velorio: 'Cemitério Municipal, Sala 02, 8h',
  sepultamento: 'Cemitério da Paz, 22/12 às 16h',
  mensagem: 'Sua memória permanecerá viva em cada coração que tocou.',
  voz: 'voz-solene-masculina',
};

function tempSqlite(t: { after: (fn: () => void) => void }, options: { close?: boolean } = {}): SqliteSessionStore {
  const dir = mkdtempSync(join(tmpdir(), 'memorial-device-'));
  const store = new SqliteSessionStore(join(dir, 'memorial.db'));
  t.after(() => {
    if (options.close !== false) {
      try { store.close(); } catch { /* já fechado */ }
    }
    rmSync(dir, { recursive: true, force: true });
  });
  return store;
}

const stores: Array<{ name: string; make: (t: { after: (fn: () => void) => void }) => SessionStore }> = [
  { name: 'MemorySessionStore', make: () => new MemorySessionStore() },
  { name: 'SqliteSessionStore', make: tempSqlite },
];

/** GET/POST que devolve JSON quando o corpo é JSON (artefato é binário). */
async function http(url: string, init: RequestInit = {}): Promise<{ status: number; body: any; bytes: Buffer }> {
  const response = await fetch(url, init);
  const bytes = Buffer.from(await response.arrayBuffer());
  const type = response.headers.get('content-type') ?? '';
  const body = type.includes('json') && bytes.length > 0 ? JSON.parse(bytes.toString('utf8')) : null;
  return { status: response.status, body, bytes };
}

for (const { name, make } of stores) {
  test(`${name}: createSession com device-id grava a âncora do dispositivo`, (t) => {
    const store = make(t);
    const withDevice = store.createSession('2027-01-01T00:00:00.000Z', DEVICE_A);
    assert.equal(withDevice.session.device_id, DEVICE_A);
    const without = store.createSession('2027-01-01T00:00:01.000Z');
    assert.equal(without.session.device_id, undefined);
    // Busca por dispositivo: só a sessão ancorada, mais recente primeiro.
    const found = store.listSessionsByDevice(DEVICE_A);
    assert.equal(found.length, 1);
    assert.equal(found[0]!.session_id, withDevice.session.session_id);
    assert.equal(store.listSessionsByDevice('').length, 0);
    assert.equal(store.listSessionsByDevice(DEVICE_B).length, 0);

    // Duas sessões do mesmo dispositivo: a mais recente vem primeiro.
    const later = store.createSession('2027-01-01T00:01:00.000Z', DEVICE_A);
    const both = store.listSessionsByDevice(DEVICE_A);
    assert.deepEqual(both.map((s) => s.session_id), [later.session.session_id, withDevice.session.session_id]);
  });
}

async function bootRuntime(t: test.TestContext) {
  // O runtime fecha o store no close(); o cleanup do tempSqlite não deve fechar de novo.
  const store = tempSqlite(t, { close: false });
  const runtime = createMemorialRuntime({
    store,
    atendimento: new FakeAtendimentoAdapter({ reply: 'Olá, seguimos por aqui.', state: {} }),
    jobPort: new FakeJobPort(),
    audioEnabled: true,
  });
  const server = createMemorialServer(runtime);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise<void>((resolveClose, reject) => server.close((e) => (e ? reject(e) : resolveClose())));
    runtime.close();
  });
  return { runtime, baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

/** Cria sessão com card → confirmação → job (sem artefato salvo). */
function seedConfirmedJob(store: SessionStore, deviceId: string | undefined, now: string): { sessionId: string; token: string; jobId: string } {
  const created = store.createSession(now, deviceId);
  const sessionId = created.session.session_id;
  const token = created.session_token;
  const patched = store.updateCardData(sessionId, token, cardData, 0, now);
  assert.equal(patched.status, 'updated');
  const confirmed = store.confirm(sessionId, token, 1, now);
  if (confirmed.status !== 'confirmed') throw new Error('setup: confirmação falhou');
  const job = store.createJobWithConsumedToken({
    sessionId,
    sessionToken: token,
    dataVersion: 1,
    confirmationToken: confirmed.confirmation_token,
    audioEnabled: true,
    now,
  });
  if (job.status !== 'created') throw new Error('setup: job não criado');
  return { sessionId, token, jobId: job.job.job_id };
}

test('runtime real: /history do mesmo dispositivo junta jobs de todas as sessões dele; outro dispositivo não vê nada', async (t) => {
  const { runtime, baseUrl } = await bootRuntime(t);
  const store = runtime.store;

  // Sessão ANTIGA do dispositivo A com job concluído.
  const old = seedConfirmedJob(store, DEVICE_A, '2027-01-01T00:00:00.000Z');
  const done = store.completeJob(old.jobId, {
    artifacts: [{ artifact_id: `artifact_${'a'.repeat(32)}`, content_type: 'audio/mpeg', duration_ms: 1000 }],
  });
  assert.equal(done.status, 'done');

  // Sessão CORRENTE do dispositivo A (a que o Bearer autentica agora).
  const current = store.createSession('2027-01-01T00:05:00.000Z', DEVICE_A);
  const tokenA = current.session_token;

  // Dispositivo B (navegador diferente): sessão própria, sem jobs.
  const other = store.createSession('2027-01-01T00:06:00.000Z', DEVICE_B);

  const headers = (token: string, device?: string) => ({
    authorization: `Bearer ${token}`,
    ...(device ? { 'x-memorial-device-id': device } : {}),
  });

  // Mesmo dispositivo: vê o job da sessão antiga.
  const historyA = await http(`${baseUrl}/api/memorial/history`, { headers: headers(tokenA, DEVICE_A) });
  assert.equal(historyA.status, 200);
  const idsA = (historyA.body.jobs as { job_id: string }[]).map((j) => j.job_id);
  assert.deepEqual(idsA, [old.jobId]);

  // Sem header: comportamento de antes (só a sessão corrente).
  const historyNoDevice = await http(`${baseUrl}/api/memorial/history`, { headers: headers(tokenA) });
  assert.equal((historyNoDevice.body.jobs as { job_id: string }[]).length, 0);

  // Device-id fora do padrão UUID v4: ignorado (só a sessão corrente).
  const historyFake = await http(`${baseUrl}/api/memorial/history`, { headers: headers(tokenA, 'not-a-uuid') });
  assert.equal((historyFake.body.jobs as { job_id: string }[]).length, 0);

  // Dispositivo B com o header do B: zero jobs (nada vazou de DEVICE_A).
  const historyB = await http(`${baseUrl}/api/memorial/history`, { headers: headers(other.session_token, DEVICE_B) });
  assert.equal(historyB.status, 200);
  assert.equal((historyB.body.jobs as { job_id: string }[]).length, 0);

  // Bearer do dispositivo B + header do dispositivo A: não vê jobs de A.
  const historyCross = await http(`${baseUrl}/api/memorial/history`, { headers: headers(other.session_token, DEVICE_A) });
  assert.equal(historyCross.status, 200);
  assert.equal((historyCross.body.jobs as { job_id: string }[]).length, 0);
});

test('runtime real: artefato de sessão antiga do MESMO dispositivo passa na posse; de OUTRO dispositivo é 403', async (t) => {
  const { runtime, baseUrl } = await bootRuntime(t);
  const store = runtime.store;

  const meta = await runtime.artifacts.save({ bytes: Buffer.from('ID3-audio-test'), contentType: 'audio/mpeg' });
  const old = seedConfirmedJob(store, DEVICE_A, '2027-01-01T00:00:00.000Z');
  store.completeJob(old.jobId, { artifacts: [{ artifact_id: meta.artifact_id, content_type: meta.content_type, duration_ms: 1000 }] });

  // Sessão nova do MESMO dispositivo (o token da sessão antiga já era).
  const s2 = store.createSession('2027-01-01T00:02:00.000Z', DEVICE_A);
  const ok = await http(`${baseUrl}/api/memorial/artifacts/${meta.artifact_id}`, {
    headers: { authorization: `Bearer ${s2.session_token}`, 'x-memorial-device-id': DEVICE_A },
  });
  assert.equal(ok.status, 200, `mesmo dispositivo deveria baixar: ${ok.bytes.toString('utf8').slice(0, 120)}`);
  assert.equal(ok.bytes.toString('utf8'), 'ID3-audio-test');

  // Sem o header do dispositivo, a sessão nova não é dona do artefato: 403.
  const semHeader = await http(`${baseUrl}/api/memorial/artifacts/${meta.artifact_id}`, {
    headers: { authorization: `Bearer ${s2.session_token}` },
  });
  assert.equal(semHeader.status, 403);

  // Navegador diferente (DEVICE_B): 403.
  const sB = store.createSession('2027-01-01T00:03:00.000Z', DEVICE_B);
  const denied = await http(`${baseUrl}/api/memorial/artifacts/${meta.artifact_id}`, {
    headers: { authorization: `Bearer ${sB.session_token}`, 'x-memorial-device-id': DEVICE_B },
  });
  assert.equal(denied.status, 403);

  // Header do dispositivo A mas Bearer de B: 403 (device-id não é credencial).
  const cross = await http(`${baseUrl}/api/memorial/artifacts/${meta.artifact_id}`, {
    headers: { authorization: `Bearer ${sB.session_token}`, 'x-memorial-device-id': DEVICE_A },
  });
  assert.equal(cross.status, 403);
});

test('runtime real: POST /sessions grava o device-id do header; header inválido não vincula', async (t) => {
  const { runtime, baseUrl } = await bootRuntime(t);
  const withHeader = await http(`${baseUrl}/api/memorial/sessions`, {
    method: 'POST',
    headers: { 'x-memorial-device-id': DEVICE_A },
  });
  assert.equal(withHeader.status, 201);
  assert.equal(runtime.store.getSession(withHeader.body.session_id)?.device_id, DEVICE_A);

  const bad = await http(`${baseUrl}/api/memorial/sessions`, {
    method: 'POST',
    headers: { 'x-memorial-device-id': ' <script>alert(1)</script> ' },
  });
  assert.equal(bad.status, 201);
  assert.equal(runtime.store.getSession(bad.body.session_id)?.device_id, undefined);

  const none = await http(`${baseUrl}/api/memorial/sessions`, { method: 'POST' });
  assert.equal(none.status, 201);
  assert.equal(runtime.store.getSession(none.body.session_id)?.device_id, undefined);
});

test('CORS do preflight anuncia x-memorial-device-id no allow-headers', async (t) => {
  const runtime = createMemorialRuntime({
    atendimento: new FakeAtendimentoAdapter({ reply: 'Olá.', state: {} }),
    jobPort: new FakeJobPort(),
    allowedOrigin: 'https://memorial-homenagens.vercel.app',
  });
  const server = createMemorialServer(runtime);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise<void>((resolveClose, reject) => server.close((e) => (e ? reject(e) : resolveClose())));
    runtime.close();
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const response = await fetch(`${url}/api/memorial/sessions`, {
    method: 'OPTIONS',
    headers: { origin: 'https://memorial-homenagens.vercel.app', 'access-control-request-headers': 'authorization, content-type, x-memorial-device-id' },
  });
  assert.equal(response.status, 204);
  const allow = response.headers.get('access-control-allow-headers') ?? '';
  assert.ok(allow.includes('x-memorial-device-id'), `allow-headers deveria anunciar o device-id: ${allow}`);
});
