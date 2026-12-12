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
  const { api, calls } = harness([[200, session], [401, { error: { code: 'invalid_session', message: 'inválida' } }], [200, { session_id: 'sess_new', session_token: 'new-token' }], [200, { state: 'collecting' }]], storage);
  await assert.rejects(api.getState(), e => e instanceof MemorialApiError && e.code === 'invalid_session' && e.status === 401);
  assert.equal(map.size, 0);
  await api.getState();
  assert.equal(calls[2].url, '/api/memorial/sessions');
  assert.equal(calls[3].init.headers.Authorization, 'Bearer new-token');
});

test('operações usam métodos e dados do contrato de cliente', async () => {
  const { api, calls } = harness([[200, session], [200, { confirmation_token: 'ct' }], [200, {}], [200, { job_id: 'job_1' }], [200, { job_id:'job_1', status:'running', artifact_url:null }], [200, { job_id:'job_1', status:'done', artifact_url:'/api/memorial/artifacts/artifact_0123456789abcdef0123456789abcdef' }]]);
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
  const second = harness([[200, {session_id:'sess_new',session_token:'new-token'}], [200, {state:'collecting'}]], broken);
  await second.api.getState();
  assert.equal(second.calls[0].url, '/api/memorial/sessions');
});

test('envelope parcial e indisponibilidade não criam artefato falso', async () => {
  const { api } = harness([[200, session], [200, { job_id:'job_1', status:'done', artifact_url:'https://evil.test/a' }], [503, { error: { code:'audio_unavailable', message:'indisponível' } }]]);
  await assert.rejects(api.getJob('job_1'), e => e.code === 'invalid_artifact_url');
  await assert.rejects(api.generate('ct', 1), e => e.code === 'audio_unavailable' && e.status === 503);
});
