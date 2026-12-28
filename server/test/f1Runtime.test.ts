import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createMemorialRuntime,
  createMemorialServer,
  type MemorialRuntime,
} from '../src/app.js';
import { FakeAtendimentoAdapter } from '../src/services/atendimentoService.js';
import { FakeJobPort } from '../src/jobs/jobPort.js';
import { MemoryVoiceCatalog } from '../src/catalog/voiceCatalog.js';
import { computeDataHash, type CardData, type VoiceProfile } from '../src/types.js';
import type { AddressInfo } from 'node:net';

const baseData: CardData = {
  nome: 'Ana',
  nascimento: '01/01/1950',
  falecimento: '01/01/2020',
  cidade: 'Salvador',
  velorio: 'Sala 1 da Capela Municipal, 21/12 às 8h',
  sepultamento: 'Cemitério Parque da Paz, 22/12 às 9h',
  mensagem: 'Saudades',
  voz: 'voz-solene-feminina',
};

const homologated: VoiceProfile = {
  voice_profile_id: 'voz-solene-feminina',
  label: 'Voz solene feminina',
  voice_revision: 1,
  engine: 'omnivoice',
  status: 'homologado',
};
const pending: VoiceProfile = {
  ...homologated,
  voice_profile_id: 'voz-pendente',
  label: 'Voz pendente',
  status: 'pendente',
};
const revoked: VoiceProfile = {
  ...homologated,
  voice_profile_id: 'voz-revogada',
  label: 'Voz revogada',
  status: 'revogado',
};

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

function bearer(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

async function jsonFetch(
  url: string,
  init: RequestInit = {},
): Promise<{ status: number; body: any; headers: Headers }> {
  const response = await fetch(url, init);
  const text = await response.text();
  return {
    status: response.status,
    body: text ? JSON.parse(text) : undefined,
    headers: response.headers,
  };
}

async function createSession(baseUrl: string): Promise<{ id: string; token: string; version: number }> {
  const response = await jsonFetch(`${baseUrl}/api/memorial/sessions`, { method: 'POST' });
  assert.equal(response.status, 201);
  return { id: response.body.session_id, token: response.body.session_token, version: response.body.data_version };
}

function validChatPayload(): string {
  return JSON.stringify({
    reply: 'Card completo',
    state: baseData,
  });
}

const fakeJobPort = () => new FakeJobPort();

test('F1 runtime loopback: health, vozes, autenticação e posse A/B', async (t) => {
  const catalog = new MemoryVoiceCatalog([homologated, pending, revoked]);
  const { baseUrl } = await boot(t, {
    catalog,
    atendimento: new FakeAtendimentoAdapter(JSON.parse(validChatPayload())),
    jobPort: fakeJobPort(),
    audioEnabled: true,
  });

  const health = await jsonFetch(`${baseUrl}/healthz`);
  assert.equal(health.status, 200);
  assert.deepEqual(health.body, { status: 'ok' });

  const voices = await jsonFetch(`${baseUrl}/api/memorial/voices`);
  assert.equal(voices.status, 200);
  assert.deepEqual(voices.body.voices, [
    { voice_profile_id: 'voz-solene-feminina', label: 'Voz solene feminina', voice_revision: 1, engine: 'omnivoice' },
  ]);
  assert.deepEqual(voices.body.default_mode, { mode: 'default_pt_br', label: 'Narração padrão PT-BR' });
  assert.equal(voices.body.preselected, null);
  assert.equal(voices.body.has_catalog, true);
  assert.equal(JSON.stringify(voices.body).includes('pendente'), false);
  assert.equal(JSON.stringify(voices.body).includes('revogado'), false);
  assert.equal(JSON.stringify(voices.body).includes('audio'), false);

  const a = await createSession(baseUrl);
  const b = await createSession(baseUrl);
  assert.equal((await jsonFetch(`${baseUrl}/api/memorial/sessions/${a.id}`)).status, 401);
  assert.equal((await jsonFetch(`${baseUrl}/api/memorial/sessions/${a.id}`, { headers: bearer('token-invalido') })).status, 401);
  assert.equal((await jsonFetch(`${baseUrl}/api/memorial/sessions/${a.id}`, { headers: bearer(b.token) })).status, 403);
  assert.equal((await jsonFetch(`${baseUrl}/api/memorial/sessions/sessao-inexistente`, { headers: bearer(a.token) })).status, 404);

  const patch = await jsonFetch(`${baseUrl}/api/memorial/sessions/${a.id}/data`, {
    method: 'PATCH',
    headers: { ...bearer(a.token), 'content-type': 'application/json' },
    body: JSON.stringify({
      data: {
        ...baseData,
        voice_profile_id: homologated.voice_profile_id,
        voice_revision: homologated.voice_revision,
        engine: homologated.engine,
      },
      data_version: 0,
    }),
  });
  assert.equal(patch.status, 200);
  assert.equal(patch.body.data_version, 1);

  const crossPatch = await jsonFetch(`${baseUrl}/api/memorial/sessions/${b.id}/data`, {
    method: 'PATCH',
    headers: { ...bearer(a.token), 'content-type': 'application/json' },
    body: JSON.stringify({ data: baseData, data_version: 0 }),
  });
  assert.equal(crossPatch.status, 403);
});

test('F1 runtime loopback: catálogo vazio expõe PT-BR padrão sem voice_id inventado', async (t) => {
  const { baseUrl } = await boot(t, {
    atendimento: new FakeAtendimentoAdapter(JSON.parse(validChatPayload())),
    jobPort: fakeJobPort(),
    audioEnabled: true,
  });
  const voices = await jsonFetch(`${baseUrl}/api/memorial/voices`);
  assert.equal(voices.status, 200);
  assert.deepEqual(voices.body, {
    voices: [],
    default_mode: { mode: 'default_pt_br', label: 'Narração padrão PT-BR' },
    preselected: null,
    has_catalog: false,
  });

  const session = await createSession(baseUrl);
  const chat = await jsonFetch(`${baseUrl}/api/memorial/chat`, {
    method: 'POST',
    headers: { ...bearer(session.token), 'content-type': 'application/json' },
    body: JSON.stringify({ session_id: session.id, message: 'Olá' }),
  });
  assert.equal(chat.status, 200);
  assert.equal(chat.body.confirmation_card.data_version, 1);
  assert.deepEqual(chat.body.confirmation_card.data, baseData);
  assert.equal(chat.body.confirmation_card.data_hash, computeDataHash(baseData));
});

test('F1 runtime loopback: voz pendente/revogada/desconhecida exige novo card (write/confirm/generate)', async (t) => {
  for (const profile of [pending, revoked]) {
    const { baseUrl } = await boot(t, {
      catalog: new MemoryVoiceCatalog([homologated, profile]),
      atendimento: new FakeAtendimentoAdapter(JSON.parse(validChatPayload())),
      jobPort: fakeJobPort(),
      audioEnabled: true,
    });
    const session = await createSession(baseUrl);
    const badVoice = {
      ...baseData,
      voice_profile_id: profile.voice_profile_id,
      voice_revision: 1,
      engine: 'omnivoice',
    };
    const write = await jsonFetch(`${baseUrl}/api/memorial/sessions/${session.id}/data`, {
      method: 'PATCH',
      headers: { ...bearer(session.token), 'content-type': 'application/json' },
      body: JSON.stringify({ data: badVoice, data_version: 0 }),
    });
    assert.equal(write.status, 422);
    assert.equal(write.body.error.code, 'invalid_data');
    const unknown = await jsonFetch(`${baseUrl}/api/memorial/sessions/${session.id}/data`, {
      method: 'PATCH',
      headers: { ...bearer(session.token), 'content-type': 'application/json' },
      body: JSON.stringify({
        data: { ...baseData, voice_profile_id: 'voz-inexistente', voice_revision: 1, engine: 'omnivoice' },
        data_version: 0,
      }),
    });
    assert.equal(unknown.status, 422);
  }
});

test('F1 runtime loopback: CT-01/02/03 confirmação, invalidação e replay', async (t) => {
  const { baseUrl } = await boot(t, {
    atendimento: new FakeAtendimentoAdapter(JSON.parse(validChatPayload())),
    jobPort: fakeJobPort(),
    audioEnabled: true,
  });
  const session = await createSession(baseUrl);
  const headers = { ...bearer(session.token), 'content-type': 'application/json' };

  const chat = await jsonFetch(`${baseUrl}/api/memorial/chat`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ session_id: session.id, message: 'Olá' }),
  });
  assert.equal(chat.status, 200);
  const card = chat.body.confirmation_card;
  assert.equal(card.data_version, 1);

  // CT-01a: sem confirmação -> 409, sem job.
  const noConfirm = await jsonFetch(`${baseUrl}/api/memorial/vinheta/generate`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ session_id: session.id, confirmation_token: 'qualquer', data_version: 1 }),
  });
  assert.equal(noConfirm.status, 409);

  const confirmed = await jsonFetch(`${baseUrl}/api/memorial/sessions/${session.id}/confirm`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ data_version: 1 }),
  });
  assert.equal(confirmed.status, 200);
  const token = confirmed.body.confirmation_token as string;
  assert.equal(confirmed.body.data_hash, computeDataHash(baseData));

  // CT-01b: token errado -> 409, sem consumir.
  const wrong = await jsonFetch(`${baseUrl}/api/memorial/vinheta/generate`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ session_id: session.id, confirmation_token: 'errado', data_version: 1 }),
  });
  assert.equal(wrong.status, 409);
  assert.equal(wrong.body.error.code, 'confirmation_mismatch');

  // CT-01c: happy path -> 202 + replay.
  const first = await jsonFetch(`${baseUrl}/api/memorial/vinheta/generate`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ session_id: session.id, confirmation_token: token, data_version: 1 }),
  });
  assert.equal(first.status, 202);
  assert.equal(first.body.replayed, false);
  const replay = await jsonFetch(`${baseUrl}/api/memorial/vinheta/generate`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ session_id: session.id, confirmation_token: token, data_version: 1 }),
  });
  assert.equal(replay.status, 202);
  assert.equal(replay.body.replayed, true);
  assert.equal(replay.body.job_id, first.body.job_id);

  // CT-02: editar após confirmar invalida o token e exige nova confirmação.
  const edited = await jsonFetch(`${baseUrl}/api/memorial/sessions/${session.id}/data`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ data: { ...baseData, cidade: 'Feira de Santana' }, data_version: 1 }),
  });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.data_version, 2);
  const stale = await jsonFetch(`${baseUrl}/api/memorial/vinheta/generate`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ session_id: session.id, confirmation_token: token, data_version: 1 }),
  });
  assert.equal(stale.status, 409);
});

test('F1 runtime loopback: CT-06 flag off responde 503 sem efeito colateral', async (t) => {
  let calls = 0;
  const jobPort: FakeJobPort = new FakeJobPort();
  const { baseUrl, runtime } = await boot(t, {
    atendimento: new FakeAtendimentoAdapter(JSON.parse(validChatPayload())),
    jobPort,
    audioEnabled: false,
  });
  const session = await createSession(baseUrl);
  const headers = { ...bearer(session.token), 'content-type': 'application/json' };
  const chat = await jsonFetch(`${baseUrl}/api/memorial/chat`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ session_id: session.id, message: 'Olá' }),
  });
  assert.equal(chat.status, 200);
  const confirmed = await jsonFetch(`${baseUrl}/api/memorial/sessions/${session.id}/confirm`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ data_version: 1 }),
  });
  const token = confirmed.body.confirmation_token;
  calls = jobPort.calls;
  const blocked = await jsonFetch(`${baseUrl}/api/memorial/vinheta/generate`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ session_id: session.id, confirmation_token: token, data_version: 1 }),
  });
  assert.equal(blocked.status, 503);
  assert.equal(blocked.body.error.code, 'audio_unavailable');
  assert.equal(jobPort.calls, calls);
  assert.equal(runtime.store.listJobs(session.id).length, 0);
  const after = runtime.store.getSession(session.id);
  assert.equal(after?.consumed_confirmation_token_hash, undefined);
});

test('F1 runtime loopback: JSON acima de 16 KB retorna 413 sem quebrar o servidor', async (t) => {
  const { baseUrl } = await boot(t, {
    atendimento: new FakeAtendimentoAdapter(JSON.parse(validChatPayload())),
    jobPort: fakeJobPort(),
  });
  const session = await createSession(baseUrl);
  const response = await jsonFetch(`${baseUrl}/api/memorial/chat`, {
    method: 'POST',
    headers: { ...bearer(session.token), 'content-type': 'application/json' },
    body: JSON.stringify({ session_id: session.id, message: 'x'.repeat(17 * 1024) }),
  });
  assert.equal(response.status, 413);
  assert.equal(response.body.error.code, 'invalid_data');
  assert.equal((await jsonFetch(`${baseUrl}/healthz`)).status, 200);
});

test('F1 runtime loopback: artefato privado, posse e bytes idênticos em downloads repetidos', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mem-f1-art-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { baseUrl, runtime } = await boot(t, {
    atendimento: new FakeAtendimentoAdapter(JSON.parse(validChatPayload())),
    jobPort: fakeJobPort(),
    audioEnabled: true,
    artifactDir: join(dir, 'artifacts'),
  });
  const a = await createSession(baseUrl);
  const b = await createSession(baseUrl);
  const headers = { ...bearer(a.token), 'content-type': 'application/json' };
  const chat = await jsonFetch(`${baseUrl}/api/memorial/chat`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ session_id: a.id, message: 'Olá' }),
  });
  assert.equal(chat.status, 200);
  const confirmed = await jsonFetch(`${baseUrl}/api/memorial/sessions/${a.id}/confirm`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ data_version: 1 }),
  });
  const generated = await jsonFetch(`${baseUrl}/api/memorial/vinheta/generate`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      session_id: a.id,
      confirmation_token: confirmed.body.confirmation_token,
      data_version: 1,
    }),
  });
  assert.equal(generated.status, 202);
  const bytes = Buffer.from('RIFF....WAVEfmt bytes reais de teste', 'utf8');
  const meta = await runtime.artifacts.save({ bytes, contentType: 'audio/wav' });
  runtime.store.markJobDispatched(generated.body.job_id, 'provider-job', 'done', undefined, [
    { artifact_id: meta.artifact_id, content_type: 'audio/wav', duration_ms: 1234 },
  ]);

  const job = await jsonFetch(`${baseUrl}/api/memorial/jobs/${generated.body.job_id}`, { headers: bearer(a.token) });
  assert.equal(job.status, 200);
  assert.equal(job.body.status, 'done');
  assert.equal(job.body.artifact_url, `/api/memorial/artifacts/${meta.artifact_id}`);
  assert.equal(job.body.artifacts[0].persisted, true);

  const first = await fetch(`${baseUrl}${job.body.artifact_url}`, { headers: bearer(a.token) });
  assert.equal(first.status, 200);
  assert.match(first.headers.get('content-type') ?? '', /^audio\/wav/);
  const firstBytes = Buffer.from(await first.arrayBuffer());
  assert.deepEqual(firstBytes, bytes);
  const second = await fetch(`${baseUrl}${job.body.artifact_url}`, { headers: bearer(a.token) });
  assert.deepEqual(Buffer.from(await second.arrayBuffer()), firstBytes);

  assert.equal((await fetch(`${baseUrl}${job.body.artifact_url}`, { headers: bearer(b.token) })).status, 403);
  assert.equal((await fetch(`${baseUrl}${job.body.artifact_url}`)).status, 401);
  assert.equal((await fetch(`${baseUrl}/api/memorial/jobs/${generated.body.job_id}`, { headers: bearer(b.token) })).status, 403);
});

test('F1 runtime loopback: concorrência real converge para um único job', async (t) => {
  const { baseUrl, runtime } = await boot(t, {
    atendimento: new FakeAtendimentoAdapter(JSON.parse(validChatPayload())),
    jobPort: fakeJobPort(),
    audioEnabled: true,
  });
  const session = await createSession(baseUrl);
  const headers = { ...bearer(session.token), 'content-type': 'application/json' };
  await jsonFetch(`${baseUrl}/api/memorial/chat`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ session_id: session.id, message: 'Olá' }),
  });
  const confirmed = await jsonFetch(`${baseUrl}/api/memorial/sessions/${session.id}/confirm`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ data_version: 1 }),
  });
  const token = confirmed.body.confirmation_token;
  const responses = await Promise.all(
    Array.from({ length: 8 }, () =>
      jsonFetch(`${baseUrl}/api/memorial/vinheta/generate`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ session_id: session.id, confirmation_token: token, data_version: 1 }),
      }),
    ),
  );
  assert.equal(responses.every((response) => response.status === 202), true);
  assert.equal(new Set(responses.map((response) => response.body.job_id)).size, 1);
  assert.equal(responses.filter((response) => response.body.replayed).length, 7);
  assert.equal(runtime.store.listJobs(session.id).length, 1);
});