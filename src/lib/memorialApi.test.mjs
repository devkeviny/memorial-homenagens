import test from 'node:test';
import assert from 'node:assert/strict';
import { MemorialApi, MemorialApiError, validateArtifactUrl } from './memorialApi.ts';

function harness(responses, storage) {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : undefined });
    const [status, body] = responses.shift();
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  return { api: new MemorialApi({ baseUrl: '/api/memorial', fetcher, storage }), calls };
}
const session = { session_id: 'sess_test', session_token: 'test-token' };

test('sessão lazy, bearer e reaproveitamento mesmo sem storage disponível', async () => {
  const unavailable = { getItem() { throw Error('disabled'); }, setItem() { throw Error('disabled'); }, removeItem() { throw Error('disabled'); } };
  const { api, calls } = harness([[200, session], [200, { reply: 'Olá', state: 'collecting' }], [200, { reply: 'Oi' }]], unavailable);
  assert.equal(calls.length, 0);
  await api.sendChat('bom dia');
  await api.sendChat('boa tarde');
  assert.equal(calls.length, 3);
  assert.equal(calls[0].url, '/api/memorial/sessions');
  assert.equal(calls[0].init.headers.Authorization, undefined);
  assert.equal(calls[1].init.headers.Authorization, 'Bearer test-token');
  assert.deepEqual(calls[1].body, { session_id: 'sess_test', message: 'bom dia' });
});

test('401 limpa credencial; próximo pedido cria nova sessão e expõe code', async () => {
  const map = new Map();
  const storage = { getItem: k => map.get(k) ?? null, setItem: (k,v) => map.set(k,v), removeItem: k => map.delete(k) };
  const { api, calls } = harness([[200, session], [401, { error: { code: 'invalid_session', message: 'inválida' } }], [200, { session_id: 'sess_new', session_token: 'new-token' }], [200, { session_id: 'sess_new', data_version: 1, status: 'collecting' }]], storage);
  await assert.rejects(api.getState(), e => e instanceof MemorialApiError && e.code === 'invalid_session' && e.status === 401);
  assert.equal(map.size, 0);
  await api.getState();
  assert.equal(calls[2].url, '/api/memorial/sessions');
  assert.equal(calls[3].init.headers.Authorization, 'Bearer new-token');
});

test('operações usam métodos e dados do contrato de cliente', async () => {
  const { api, calls } = harness([[200, session], [200, { confirmation_token: 'ct' }], [200, { session_id: 'sess_test', data_version: 4, status: 'collecting' }], [200, { job_id: 'job_1' }], [200, { job_id:'job_1', status:'running', artifact_url:null }], [200, { job_id:'job_1', status:'done', artifact_url:'/api/memorial/artifacts/artifact_0123456789abcdef0123456789abcdef' }]]);
  await api.confirm(3);
  await api.patchData({ nome: 'Nome' }, 3);
  await api.generate('ct', 3);
  const pending = await api.getJob('job_1');
  const done = await api.getJob('job_1');
  assert.deepEqual(calls.slice(1).map(c => [c.init.method, c.url]), [['POST','/api/memorial/sessions/sess_test/confirm'], ['PATCH','/api/memorial/sessions/sess_test/data'], ['POST','/api/memorial/vinheta/generate'], ['GET','/api/memorial/jobs/job_1'], ['GET','/api/memorial/jobs/job_1']]);
  assert.deepEqual(calls[1].body, { data_version: 3 });
  assert.deepEqual(calls[2].body, { data: { nome: 'Nome' }, data_version: 3 });
  assert.deepEqual(calls[3].body, { session_id: 'sess_test', confirmation_token: 'ct', data_version: 3 });
  assert.equal(pending.artifact_url, null);
  assert.equal(done.artifact_url, '/api/memorial/artifacts/artifact_0123456789abcdef0123456789abcdef');
});

test('URLs de artefato aceitam apenas IDs canônicos locais', () => {
  const path = '/api/memorial/artifacts/artifact_0123456789abcdef0123456789abcdef';
  assert.equal(validateArtifactUrl(path), path);
  for (const value of ['blob:https://x/id','data:audio/x,x','audio:vinheta','https://x/api/memorial/artifacts/a','//x/api/memorial/artifacts/a','/api/memorial/artifacts/../private','/api/memorial/artifacts/%2e%2e','/api/memorial/artifacts/a?token=x','/api/memorial/artifacts/a_1','/api/memorial/artifacts/artifact_0123456789ABCDEF0123456789abcdef']) assert.throws(() => validateArtifactUrl(value));
});

test('falha ao remover storage não restaura token rejeitado na nova instância', async () => {
  const stale = JSON.stringify(session);
  const broken = { getItem() { return stale; }, setItem() { throw Error('blocked'); }, removeItem() { throw Error('blocked'); } };
  const first = harness([[401, {error:{code:'invalid_session'}}]], broken);
  await assert.rejects(first.api.getState(), e => e.code === 'invalid_session');
  const second = harness([[200, {session_id:'sess_new',session_token:'new-token'}], [200, {session_id:'sess_new', data_version: 1, status:'collecting'}]], broken);
  await second.api.getState();
  assert.equal(second.calls[0].url, '/api/memorial/sessions');
});

test('envelope parcial e indisponibilidade não criam artefato falso', async () => {
  const { api } = harness([[200, session], [200, { job_id:'job_1', status:'done', artifact_url:'https://evil.test/a' }], [503, { error: { code:'audio_unavailable', message:'indisponível' } }]]);
  await assert.rejects(api.getJob('job_1'), e => e.code === 'invalid_artifact_url');
  await assert.rejects(api.generate('ct', 1), e => e.code === 'audio_unavailable' && e.status === 503);
});

// --- T2.1: estado, histórico, catálogo de vozes, bytes autenticados e guardas ---

const ARTIFACT = '/api/memorial/artifacts/artifact_0123456789abcdef0123456789abcdef';
const jobDone = { job_id: 'job_1', status: 'done', artifact_url: ARTIFACT, metrics: { duck_measured_db: -20.29, duration_s: 34.872 } };

test('getHistory exige bearer e devolve jobs reais validados', async () => {
  const { api, calls } = harness([[200, session], [200, { jobs: [jobDone, { job_id: 'job_2', status: 'running', artifact_url: null }] }]]);
  const jobs = await api.getHistory();
  assert.equal(calls[1].url, '/api/memorial/history');
  assert.equal(calls[1].init.method, 'GET');
  assert.equal(calls[1].init.headers.Authorization, 'Bearer test-token');
  assert.equal(jobs.length, 2);
  assert.equal(jobs[0].artifact_url, ARTIFACT);
  assert.equal(jobs[1].artifact_url, null);
});

test('getHistory rejeita envelope sem lista e artefato fora do padrão', async () => {
  const bad = harness([[200, session], [200, { jobs: 'nope' }]]);
  await assert.rejects(bad.api.getHistory(), e => e.code === 'invalid_response');
  const evil = harness([[200, session], [200, { jobs: [{ job_id: 'j', status: 'done', artifact_url: 'https://evil.test/a.wav' }] }]]);
  await assert.rejects(evil.api.getHistory(), e => e.code === 'invalid_artifact_url');
});

test('getVoices não manda token, não pré-seleciona e recusa item inválido', async () => {
  const voices = [{ voice_profile_id: 'voz_fish_solene', label: 'Voz Solene (Fish)', voice_revision: 2, engine: 'fish' }];
  const { api, calls } = harness([[200, { voices, default_mode: { mode: 'default_pt_br', label: 'Narração padrão PT-BR' }, preselected: null, has_catalog: true }]]);
  const result = await api.getVoices();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/memorial/voices');
  assert.equal(calls[0].init.headers.Authorization, undefined);
  assert.equal(result.preselected, null);
  assert.deepEqual(result.voices, voices);
  assert.equal(result.has_catalog, true);

  const invalid = harness([[200, { voices: [{ voice_profile_id: '', label: 'x', voice_revision: 0, engine: 'microsoft' }] }]]);
  await assert.rejects(invalid.api.getVoices(), e => e.code === 'invalid_response');
  const noList = harness([[200, { voices: null }]]);
  await assert.rejects(noList.api.getVoices(), e => e.code === 'invalid_response');
});

test('fetchArtifactBytes manda Bearer no header, nunca token na URL, e devolve bytes', async () => {
  const bytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]);
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, init });
    if (calls.length === 1) return new Response(JSON.stringify(session), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response(bytes, { status: 200, headers: { 'content-type': 'audio/wav' } });
  };
  const api = new MemorialApi({ baseUrl: '/api/memorial', fetcher });
  const blob = await api.fetchArtifactBytes(ARTIFACT);
  assert.equal(blob.size, bytes.length);
  assert.equal(calls[1].url, '/api/memorial/artifacts/artifact_0123456789abcdef0123456789abcdef');
  assert.equal(calls[1].url.includes('token'), false);
  assert.equal(calls[1].init.headers.Authorization, 'Bearer test-token');
  assert.equal(calls[1].init.method, 'GET');
});

test('fetchArtifactBytes valida a URL antes de qualquer fetch e trata 401/403/JSON', async () => {
  const untouched = harness([]);
  await assert.rejects(untouched.api.fetchArtifactBytes('blob:https://x/1'), e => e.code === 'invalid_artifact_url');
  assert.equal(untouched.calls.length, 0);

  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, init });
    if (calls.length === 1) return new Response(JSON.stringify(session), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({ error: { code: 'forbidden', message: 'Posse de artefato não autorizada' } }), { status: 403, headers: { 'content-type': 'application/json' } });
  };
  const api = new MemorialApi({ baseUrl: '/api/memorial', fetcher });
  await assert.rejects(api.fetchArtifactBytes(ARTIFACT), e => e.code === 'forbidden' && e.status === 403);

  const jsonCalls = [];
  const jsonFetcher = async (url, init) => {
    jsonCalls.push({ url, init });
    if (jsonCalls.length === 1) return new Response(JSON.stringify(session), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const apiJson = new MemorialApi({ baseUrl: '/api/memorial', fetcher: jsonFetcher });
  await assert.rejects(apiJson.fetchArtifactBytes(ARTIFACT), e => e.code === 'invalid_response');
});

test('concorrência: chamadas simultâneas criam uma única sessão', async () => {
  let sessionsCreated = 0;
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/sessions')) {
      sessionsCreated += 1;
      await new Promise(r => setTimeout(r, 5));
      return new Response(JSON.stringify({ session_id: `sess_${sessionsCreated}`, session_token: `token_${sessionsCreated}` }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ state: 'collecting', status: 'collecting', data_version: 1, session_id: 'sess_1' }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const api = new MemorialApi({ baseUrl: '/api/memorial', fetcher });
  await Promise.all([api.getState(), api.getState(), api.getState()]);
  assert.equal(sessionsCreated, 1);
  assert.equal(calls.filter(c => c.url.endsWith('/sessions')).length, 1);
});

test('rejeição persistente: token rejeitado nunca é reaproveitado mesmo com storage travado', async () => {
  const staleToken = 'token-rejeitado-persistente';
  const stale = JSON.stringify({ session_id: 'sess_old', session_token: staleToken });
  const broken = { getItem() { return stale; }, setItem() { throw Error('blocked'); }, removeItem() { throw Error('blocked'); } };
  const first = harness([[401, { error: { code: 'invalid_session', message: 'inválida' } }]], broken);
  await assert.rejects(first.api.getState(), e => e.code === 'invalid_session');
  const second = harness([[200, { session_id: 'sess_new2', session_token: 'token-novo-2' }], [200, { session_id: 'sess_new2', status: 'collecting', data_version: 1 }]], broken);
  await second.api.getState();
  assert.equal(second.calls[0].url, '/api/memorial/sessions');
  assert.equal(second.calls[1].init.headers.Authorization, 'Bearer token-novo-2');
  // Terceira instância com o mesmo storage travado também não reusa o token velho.
  const third = harness([[200, { session_id: 'sess_new3', session_token: 'token-novo-3' }], [200, { session_id: 'sess_new3', status: 'collecting', data_version: 1 }]], broken);
  await third.api.getState();
  assert.equal(third.calls[0].url, '/api/memorial/sessions');
  assert.equal(third.calls[1].init.headers.Authorization, 'Bearer token-novo-3');
});

/**
 * Botão "Ouvir" travado (26/dez/2026, t_fe73412f): o download do artefato não
 * tinha timeout. Com a rede pendurada, `fetchArtifactBytes` nunca resolvia e o
 * `VoiceNote` ficava `disabled` até recarregar a página.
 */
const semStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };

test('fetchArtifactBytes: fetch pendurado é rejeitado por timeout (code artifact_timeout) — a promise nunca fica aberta', async () => {
  const api = new MemorialApi({ baseUrl: '/api/memorial', fetcher: () => new Promise(() => {}), storage: semStorage, artifactTimeoutMs: 40 });
  // A sessão já existe em memória: o pendurado é o próprio GET do artefato.
  api.session = session;
  const inicio = Date.now();
  await assert.rejects(
    api.fetchArtifactBytes(ARTIFACT),
    error => error instanceof MemorialApiError && error.code === 'artifact_timeout' && Date.now() - inicio < 1000,
    'a promise fecha sozinha; o botão volta a ser clicável',
  );
});

test('fetchArtifactBytes: áudio que chega a tempo não é afetado pelo timeout', async () => {
  const fetcher = async () => new Response(new Blob([new Uint8Array(4)]), { status: 200, headers: { 'content-type': 'audio/wav' } });
  const api = new MemorialApi({ baseUrl: '/api/memorial', fetcher, storage: semStorage, artifactTimeoutMs: 2000 });
  api.session = session;
  const blob = await api.fetchArtifactBytes(ARTIFACT);
  assert.equal(blob.size, 4);
});

/**
 * B4 do parecer do PR #22 (t_74344dc3): `createSession()` ficava FORA do
 * prazo. Sem sessão (aba nova, ou depois de 401 que limpa a sessão) o
 * `POST /sessions` pendurado deixava `fetchArtifactBytes` aberta para sempre —
 * o botão "Ouvir" voltava a ficar `disabled` sem volta.
 */
test('B4: fetchArtifactBytes SEM sessão e POST /sessions pendurado → artifact_timeout (o prazo cobre a criação da sessão)', { timeout: 2000 }, async () => {
  const calls = [];
  const fetcher = (url) => { calls.push(url); return new Promise(() => {}); };
  const api = new MemorialApi({ baseUrl: '/api/memorial', fetcher, storage: semStorage, artifactTimeoutMs: 40 });
  assert.equal(api.hasSession(), false, 'o caminho é o de aba nova: sem sessão');
  const inicio = Date.now();
  await assert.rejects(
    api.fetchArtifactBytes(ARTIFACT),
    error => error instanceof MemorialApiError && error.code === 'artifact_timeout' && Date.now() - inicio < 1000,
    'a promise fecha no prazo mesmo com a criação de sessão pendurada',
  );
  assert.equal(calls.length, 1, 'pendurou no POST /sessions');
  assert.ok(calls[0].endsWith('/sessions'));
});

test('B4: POST /sessions lento mas dentro do prazo → áudio chega e o botão não fica morto', { timeout: 3000 }, async () => {
  const fetcher = async (url) => {
    if (url.endsWith('/sessions')) {
      await new Promise(r => setTimeout(r, 10));
      return new Response(JSON.stringify(session), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(new Blob([new Uint8Array(3)]), { status: 200, headers: { 'content-type': 'audio/wav' } });
  };
  const api = new MemorialApi({ baseUrl: '/api/memorial', fetcher, storage: semStorage, artifactTimeoutMs: 2000 });
  const blob = await api.fetchArtifactBytes(ARTIFACT);
  assert.equal(blob.size, 3);
});

test('B4: depois do timeout na criação da sessão, "Tentar de novo" cria sessão nova (a promise pendurada não fica presa)', { timeout: 3000 }, async () => {
  let sessions = 0;
  let pendurarSessao = true;
  const fetcher = (url) => {
    if (url.endsWith('/sessions')) {
      sessions += 1;
      if (pendurarSessao) return new Promise(() => {});
      return Promise.resolve(new Response(JSON.stringify(session), { status: 200, headers: { 'content-type': 'application/json' } }));
    }
    return Promise.resolve(new Response(new Blob([new Uint8Array(5)]), { status: 200, headers: { 'content-type': 'audio/wav' } }));
  };
  const api = new MemorialApi({ baseUrl: '/api/memorial', fetcher, storage: semStorage, artifactTimeoutMs: 40 });
  await assert.rejects(api.fetchArtifactBytes(ARTIFACT), e => e.code === 'artifact_timeout');

  pendurarSessao = false;
  const blob = await api.fetchArtifactBytes(ARTIFACT);
  assert.equal(blob.size, 5, 'o retry não herda a criação de sessão pendurada');
  assert.equal(sessions, 2, 'uma nova tentativa de sessão');
});

test('B4: o erro do timeout na sessão chega ao botão como motivo honesto e botão clicável (VoiceNote)', { timeout: 2000 }, async () => {
  const { motivoDoAudio, estadoDoBotaoDeVoz, VOICE_NOTE_TIMEOUT, VOICE_NOTE_ROTULO_TENTAR } = await import('./chatShell.ts');
  const api = new MemorialApi({ baseUrl: '/api/memorial', fetcher: () => new Promise(() => {}), storage: semStorage, artifactTimeoutMs: 40 });
  let erro = null;
  try { await api.fetchArtifactBytes(ARTIFACT); } catch (e) { erro = e; }
  const motivo = motivoDoAudio(erro);
  assert.equal(motivo, VOICE_NOTE_TIMEOUT);
  const botao = estadoDoBotaoDeVoz({ tocando: false, carregando: false, falha: motivo, duracaoS: null, progresso: 0, formatar: s => `${s}s` });
  assert.equal(botao.disabled, false, 'o botão volta a ser clicável');
  assert.equal(botao.ariaLabel, VOICE_NOTE_ROTULO_TENTAR);
});
