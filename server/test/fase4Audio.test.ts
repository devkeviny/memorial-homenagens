import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

import {
  createMemorialRuntime,
  createMemorialServer,
  type MemorialRuntime,
} from '../src/app.js';
import { AudioServiceJobAdapter } from '../src/adapters/audioServiceJob.js';
import { FakeAtendimentoAdapter } from '../src/services/atendimentoService.js';
import { FakeJobPort } from '../src/jobs/jobPort.js';
import { ApiError, computeDataHash, type CardData } from '../src/types.js';
import { VinhetaService } from '../src/services/vinhetaService.js';
import { MemorySessionStore } from '../src/store/memoryStore.js';

const baseData: CardData = {
  nome: 'Maria Silva',
  nascimento: '10/03/1940',
  falecimento: '10/12/2026',
  cidade: 'Teófilo Otoni/MG',
  velorio: 'Capela Central, às 9h',
  sepultamento: 'Cemitério Municipal, às 15h',
  mensagem: 'Sua luz seguirá guiando nossa família.',
  voz: 'voz-solene-feminina',
};

const TOOLS_KEY = 'chave-de-ferramentas-com-mais-de-32-chars';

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

function bearer(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
}

async function confirmedSession(baseUrl: string, data: CardData = baseData) {
  const created = await jsonFetch(`${baseUrl}/api/memorial/sessions`, { method: 'POST' });
  const id = created.body.session_id as string;
  const token = created.body.session_token as string;
  const patched = await jsonFetch(`${baseUrl}/api/memorial/sessions/${id}/data`, {
    method: 'PATCH',
    headers: bearer(token),
    body: JSON.stringify({ data, data_version: 0 }),
  });
  assert.equal(patched.status, 200);
  const confirmed = await jsonFetch(`${baseUrl}/api/memorial/sessions/${id}/confirm`, {
    method: 'POST',
    headers: bearer(token),
    body: JSON.stringify({ data_version: 1 }),
  });
  assert.equal(confirmed.status, 200);
  return { id, token, confirmationToken: confirmed.body.confirmation_token as string, receiptId: confirmed.body.receipt_id as string };
}

test('F4 música: entra no hash; trocar depois de confirmar invalida a confirmação (CT02)', () => {
  const comCatalogo: CardData = { ...baseData, musica: { fonte: 'catalogo', catalog_id: 'piano_suave_solene' } };
  const comYoutube: CardData = {
    ...baseData,
    musica: { fonte: 'youtube', youtube_url: 'https://www.youtube.com/watch?v=YrLk4vdY28Q', titulo: 'Hallelujah' },
  };
  assert.notEqual(computeDataHash(baseData), computeDataHash(comCatalogo));
  assert.notEqual(computeDataHash(comCatalogo), computeDataHash(comYoutube));
  // YouTube sem título do candidato confirmado não fecha.
  assert.throws(
    () => computeDataHash({ ...baseData, musica: { fonte: 'youtube', youtube_url: 'https://www.youtube.com/watch?v=YrLk4vdY28Q' } }),
    (error: unknown) => error instanceof ApiError && error.code === 'invalid_data',
  );
});

test('F4 serviço: recibo gera; recibo falso não gera nem chama o provedor', async () => {
  const store = new MemorySessionStore();
  const fake = new FakeJobPort();
  const service = new VinhetaService(store, fake);
  const { session, session_token } = store.createSession();
  store.updateCardData(session.session_id, session_token, baseData, 0);
  const confirmed = store.confirm(session.session_id, session_token, 1);
  assert.equal(confirmed.status, 'confirmed');
  if (confirmed.status !== 'confirmed') throw new Error('setup');

  await assert.rejects(
    service.generateAuthorized({ receiptId: 'rcpt_falso', audioEnabled: true }),
    (error: unknown) => error instanceof ApiError && error.code === 'receipt_invalid' && error.httpStatus === 403,
  );
  assert.equal(fake.calls, 0, 'zero chamada ao provedor sem recibo válido');

  const accepted = await service.generateAuthorized({ receiptId: confirmed.receipt_id, audioEnabled: true });
  assert.equal(accepted.httpStatus, 202);
  assert.equal(accepted.replayed, false);
  assert.equal(fake.calls, 1);
  assert.equal(fake.created[0]?.data.nome, baseData.nome, 'dispatch leva o snapshot confirmado');
});

test('F4 serviço: ajuste cria job novo; mesmo ajuste é replay; override desconhecido é 422', async () => {
  const store = new MemorySessionStore();
  const fake = new FakeJobPort();
  const service = new VinhetaService(store, fake);
  const { session, session_token } = store.createSession();
  store.updateCardData(session.session_id, session_token, baseData, 0);
  const confirmed = store.confirm(session.session_id, session_token, 1);
  if (confirmed.status !== 'confirmed') throw new Error('setup');
  const generated = await service.generate({
    sessionId: session.session_id,
    sessionToken: session_token,
    dataVersion: 1,
    confirmationToken: confirmed.confirmation_token,
    audioEnabled: true,
  });
  // Conclui o job original (poller faria isso em produção).
  store.completeJob(generated.job_id, {
    artifacts: [{ artifact_id: 'artifact_' + 'a'.repeat(32), content_type: 'audio/mpeg', duration_ms: 30000 }],
    renderId: 'render-original',
  });

  const adjusted = await service.adjust({
    sessionId: session.session_id,
    sessionToken: session_token,
    jobId: generated.job_id,
    overrides: { bed_pct: 8 },
    audioEnabled: true,
  });
  assert.equal(adjusted.replayed, false);
  assert.notEqual(adjusted.job_id, generated.job_id);
  const adjustment = store.getJob(adjusted.job_id);
  assert.equal(adjustment?.adjustment_of, generated.job_id);
  assert.deepEqual(adjustment?.overrides, { bed_pct: 8 });

  const replay = await service.adjust({
    sessionId: session.session_id,
    sessionToken: session_token,
    jobId: generated.job_id,
    overrides: { bed_pct: 8 },
    audioEnabled: true,
  });
  assert.equal(replay.replayed, true);
  assert.equal(replay.job_id, adjusted.job_id);

  await assert.rejects(
    service.adjust({
      sessionId: session.session_id,
      sessionToken: session_token,
      jobId: generated.job_id,
      overrides: { comando_ffmpeg: 'rm -rf' },
      audioEnabled: true,
    }),
    (error: unknown) => error instanceof ApiError && error.code === 'invalid_override',
  );
});

test('F4 HTTP: fluxo completo com poller, player privado A/B e reemissão', async (t) => {
  const fake = new FakeJobPort();
  const { baseUrl, runtime } = await boot(t, {
    atendimento: new FakeAtendimentoAdapter({ reply: 'ok', state: {} }),
    jobPort: fake,
    audioEnabled: true,
    toolsKey: TOOLS_KEY,
  });
  const a = await confirmedSession(baseUrl);
  const generated = await jsonFetch(`${baseUrl}/api/memorial/vinheta/generate`, {
    method: 'POST',
    headers: bearer(a.token),
    body: JSON.stringify({ session_id: a.id, confirmation_token: a.confirmationToken, data_version: 1 }),
  });
  assert.equal(generated.status, 202);
  const jobId = generated.body.job_id as string;

  await runtime.poller.tick();
  const job = await jsonFetch(`${baseUrl}/api/memorial/jobs/${jobId}`, { headers: bearer(a.token) });
  assert.equal(job.body.status, 'done');
  assert.equal(job.body.render_id.length, 16);
  assert.equal(job.body.metrics.lufs, -14.0);
  assert.ok(job.body.artifact_url);

  const artifact = await fetch(`${baseUrl}${job.body.artifact_url}`, { headers: bearer(a.token) });
  assert.equal(artifact.status, 200);
  assert.match(await artifact.text(), /ID3-fake-vinheta/);

  // Reemissão: mesmo token devolve o mesmo job/render, sem nova chamada.
  const callsBefore = fake.calls;
  const reissued = await jsonFetch(`${baseUrl}/api/memorial/vinheta/generate`, {
    method: 'POST',
    headers: bearer(a.token),
    body: JSON.stringify({ session_id: a.id, confirmation_token: a.confirmationToken, data_version: 1 }),
  });
  assert.equal(reissued.body.replayed, true);
  assert.equal(reissued.body.job_id, jobId);
  assert.equal(fake.calls, callsBefore);

  // Isolamento: outra sessão não baixa nem vê o job.
  const b = await confirmedSession(baseUrl);
  const foreignJob = await jsonFetch(`${baseUrl}/api/memorial/jobs/${jobId}`, { headers: bearer(b.token) });
  assert.equal(foreignJob.status, 403);
  const foreignArtifact = await fetch(`${baseUrl}${job.body.artifact_url}`, { headers: bearer(b.token) });
  assert.equal(foreignArtifact.status, 403);
});

test('F4 HTTP: ferramentas exigem chave escopada e recibo; sem recibo, zero despacho', async (t) => {
  const fake = new FakeJobPort();
  const { baseUrl } = await boot(t, {
    atendimento: new FakeAtendimentoAdapter({ reply: 'ok', state: {} }),
    jobPort: fake,
    audioEnabled: true,
    toolsKey: TOOLS_KEY,
  });
  const a = await confirmedSession(baseUrl);

  const noKey = await jsonFetch(`${baseUrl}/internal/tools/gerar_vinheta`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ session_id: a.id, recibo_id: a.receiptId }),
  });
  assert.equal(noKey.status, 401);

  const fakeReceipt = await jsonFetch(`${baseUrl}/internal/tools/gerar_vinheta`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-memorial-tools-key': TOOLS_KEY },
    body: JSON.stringify({ session_id: a.id, recibo_id: 'rcpt_inventado' }),
  });
  assert.equal(fakeReceipt.status, 403);
  assert.equal(fake.calls, 0, 'injeção sem recibo não despacha');

  const generated = await jsonFetch(`${baseUrl}/internal/tools/gerar_vinheta`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-memorial-tools-key': TOOLS_KEY },
    body: JSON.stringify({ session_id: a.id, recibo_id: a.receiptId }),
  });
  assert.equal(generated.status, 202);
  assert.equal(fake.calls, 1);

  const status = await jsonFetch(`${baseUrl}/internal/tools/status_vinheta`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-memorial-tools-key': TOOLS_KEY },
    body: JSON.stringify({ session_id: a.id, job_id: generated.body.result.job_id }),
  });
  assert.equal(status.status, 200);
  assert.equal(status.body.result.job_id, generated.body.result.job_id);
});

test('F4 HTTP: reconfirmar música idêntica preserva recibo; mudança invalida', async (t) => {
  const adapter = new AudioServiceJobAdapter({ baseUrl: 'http://127.0.0.1:9', apiKey: 'test-only', confirmationKey: 'chave-de-recibos-com-mais-de-32-caracteres' });
  adapter.listCatalog = async () => [
    { id: 'piano_suave_solene', title: 'Piano Suave Solene', duration_s: 24 },
    { id: 'orgao_solene', title: 'Órgão Solene', duration_s: 30 },
  ];
  const fake = new FakeJobPort();
  const { baseUrl, runtime } = await boot(t, { audioAdapter: adapter, jobPort: fake, audioEnabled: true, toolsKey: TOOLS_KEY });
  const a = await confirmedSession(baseUrl, { ...baseData, musica: { fonte: 'catalogo', catalog_id: 'piano_suave_solene', titulo: 'Piano Suave Solene' } });
  const before = runtime.store.getSession(a.id)!;
  const tool = (catalog_id: string, session_id = a.id) => jsonFetch(`${baseUrl}/internal/tools/confirmar_musica`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-memorial-tools-key': TOOLS_KEY },
    body: JSON.stringify({ session_id, catalog_id }),
  });
  const same = await tool('piano_suave_solene');
  assert.equal(same.status, 200);
  assert.equal(same.body.result.versioned, false);
  assert.deepEqual(runtime.store.getSession(a.id), before);
  assert.equal(same.body.result.confirmation_card.data_hash, computeDataHash(before.data!));
  const unauthorized = await jsonFetch(`${baseUrl}/internal/tools/gerar_vinheta`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-memorial-tools-key': TOOLS_KEY },
    body: JSON.stringify({ session_id: a.id }),
  });
  assert.equal(unauthorized.status, 403);
  assert.equal(fake.calls, 0);
  const invalid = await tool('inexistente');
  assert.equal(invalid.status, 404);
  assert.deepEqual(runtime.store.getSession(a.id), before);
  const b = await confirmedSession(baseUrl, { ...baseData, musica: { fonte: 'catalogo', catalog_id: 'piano_suave_solene', titulo: 'Piano Suave Solene' } });
  assert.equal((await tool('piano_suave_solene', b.id)).body.result.versioned, false);
  const changed = await tool('orgao_solene');
  const valid = await jsonFetch(`${baseUrl}/internal/tools/gerar_vinheta`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-memorial-tools-key': TOOLS_KEY },
    body: JSON.stringify({ session_id: b.id, recibo_id: b.receiptId }),
  });
  assert.equal(valid.status, 202);
  assert.equal(fake.calls, 1);
  assert.equal(changed.status, 200);
  assert.equal(changed.body.result.versioned, true);
  const stale = await jsonFetch(`${baseUrl}/internal/tools/gerar_vinheta`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-memorial-tools-key': TOOLS_KEY },
    body: JSON.stringify({ session_id: a.id, recibo_id: a.receiptId }),
  });
  assert.equal(stale.status, 403);
  assert.equal(fake.calls, 1);
  assert.equal(runtime.store.listJobs(a.id).length, 0);
});

test('F4 HTTP: música do catálogo entra no card e trocar invalida a confirmação', async (t) => {
  const adapter = new AudioServiceJobAdapter({
    baseUrl: 'http://127.0.0.1:9',
    apiKey: 'test-only-audio-key',
    confirmationKey: 'chave-de-recibos-com-mais-de-32-caracteres',
  });
  // Catálogo falso sem rede: substitui os métodos de leitura do adapter.
  adapter.listCatalog = async () => [
    { id: 'piano_suave_solene', title: 'Piano Suave Solene', duration_s: 24 },
    { id: 'orgao_solene', title: 'Órgão Solene', duration_s: 30 },
  ];
  adapter.searchMusic = async () => ({
    query: 'x',
    is_direct_url: true,
    candidates: [{ id: 'YrLk4vdY28Q', title: 'Hallelujah', url: 'https://www.youtube.com/watch?v=YrLk4vdY28Q', uploader: 'Canal' }],
  });
  const { baseUrl } = await boot(t, {
    atendimento: new FakeAtendimentoAdapter({ reply: 'ok', state: {} }),
    audioAdapter: adapter,
    audioEnabled: true,
    toolsKey: TOOLS_KEY,
  });
  const a = await confirmedSession(baseUrl);

  const confirmedMusic = await jsonFetch(`${baseUrl}/api/memorial/music/confirm`, {
    method: 'POST',
    headers: bearer(a.token),
    body: JSON.stringify({ session_id: a.id, catalog_id: 'piano_suave_solene' }),
  });
  assert.equal(confirmedMusic.status, 200);
  assert.equal(confirmedMusic.body.versioned, true);
  assert.equal(confirmedMusic.body.confirmation_card.data.musica.catalog_id, 'piano_suave_solene');
  assert.equal(confirmedMusic.body.confirmation_card.data_version, 2);

  // Confirmação antiga (versão 1) não gera mais: CT02 pela música.
  const stale = await jsonFetch(`${baseUrl}/api/memorial/vinheta/generate`, {
    method: 'POST',
    headers: bearer(a.token),
    body: JSON.stringify({ session_id: a.id, confirmation_token: a.confirmationToken, data_version: 1 }),
  });
  assert.equal(stale.status, 409);

  // YouTube: canonicaliza pela busca e grava título/canal do candidato.
  const yt = await jsonFetch(`${baseUrl}/api/memorial/music/confirm`, {
    method: 'POST',
    headers: bearer(a.token),
    body: JSON.stringify({ session_id: a.id, youtube_url: 'https://youtu.be/YrLk4vdY28Q' }),
  });
  assert.equal(yt.status, 200);
  assert.equal(yt.body.confirmation_card.data.musica.fonte, 'youtube');
  assert.equal(yt.body.confirmation_card.data.musica.titulo, 'Hallelujah');
  assert.equal(yt.body.confirmation_card.data.musica.canal, 'Canal');
});
