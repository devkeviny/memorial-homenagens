/**
 * C3/SPEC 007 (RF5): testes do login leve (UserAuth). Contratos provados:
 * magic link válido/inválido, verify persiste a sessão no localStorage,
 * sessão sobrevive a nova instância (persistência no dispositivo), logout
 * limpa local SEM tocar no histórico remoto, storage indisponível degrada.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { UserAuth, UserAuthError } from './userAuth.ts';

function storageFrom(map) {
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: (k) => map.delete(k) };
}

function harness(responses, map = new Map()) {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : undefined });
    const [status, body] = responses.length ? responses.shift() : [500, { error: { code: 'no_response', message: 'esgotado' } }];
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  const auth = new UserAuth({ fetcher, storage: storageFrom(map) });
  return { auth, calls, map };
}

const verifyOk = { user: { user_id: 'uid-1', email: 'a@b.com' }, access_token: 'at', refresh_token: 'rt', expires_at: 4102444800 };

test('magic link: envio manda POST /auth/magiclink com e-mail; e-mail inválido falha sem rede', async () => {
  const { auth, calls } = harness([[200, { ok: true }]]);
  await auth.sendMagicLink('pessoa@exemplo.com', { redirectTo: 'https://site.example/entrar' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/memorial/auth/magiclink');
  assert.deepEqual(calls[0].body, { email: 'pessoa@exemplo.com', redirect_to: 'https://site.example/entrar' });
  await assert.rejects(auth.sendMagicLink('nao-email'), (e) => e instanceof UserAuthError && e.code === 'invalid_email');
  assert.equal(calls.length, 1); // rede não foi chamada de novo
});

test('magic link: 429 do servidor propaga código e mensagem honesta', async () => {
  const { auth } = harness([[429, { error: { code: 'too_many_requests', message: 'Aguarde' } }]]);
  await assert.rejects(auth.sendMagicLink('pessoa@exemplo.com'), (e) => e instanceof UserAuthError && e.status === 429 && e.message === 'Aguarde');
});

test('verify: token válido persiste a sessão no localStorage (persistente no dispositivo)', async () => {
  const map = new Map();
  const { auth } = harness([[200, verifyOk]], map);
  assert.equal(auth.hasSession(), false);
  const session = await auth.verify({ tokenHash: 'token_hash_abc123' });
  assert.equal(session.user_id, 'uid-1');
  assert.equal(auth.hasSession(), true);
  assert.equal(JSON.parse(map.get('memorial_user_session')).access_token, 'at');
  // Nova instância (nova visita) hidrata do localStorage — sem login repetido.
  const revived = new UserAuth({ fetcher: async () => { throw new Error('sem rede'); }, storage: storageFrom(map) });
  assert.equal(revived.hasSession(), true);
  assert.equal(revived.getSession().user_id, 'uid-1');
});

test('verify: token inválido/estrutura errada → invalid_login sem sessão', async () => {
  const { auth } = harness([[401, { error: { code: 'invalid_login', message: 'expirado' } }]]);
  await assert.rejects(auth.verify({ tokenHash: 'token_hash_curto' }), (e) => e instanceof UserAuthError && e.code === 'invalid_login');
  await assert.rejects(auth.verify({ tokenHash: 'token_valido_1234' }));
  assert.equal(auth.hasSession(), false);
});

test('logout: limpa a sessão local SEM chamar rede (dados do usuário ficam no Supabase)', async () => {
  const map = new Map();
  const { auth, calls } = harness([[200, verifyOk]], map);
  await auth.verify({ tokenHash: 'token_hash_abc123' });
  assert.equal(map.has('memorial_user_session'), true);
  auth.signOut();
  assert.equal(auth.hasSession(), false);
  assert.equal(map.has('memorial_user_session'), false);
  assert.equal(calls.length, 1); // nenhuma chamada a mais: nada remoto foi apagado
});

test('expiração: isExpired usa expires_at com folga; sem expires_at não expira', async () => {
  const map = new Map();
  const { auth } = harness([[200, { ...verifyOk, expires_at: Math.floor(Date.now() / 1000) - 10 }]], map);
  await auth.verify({ tokenHash: 'token_hash_abc123' });
  assert.equal(auth.isExpired(), true);
  const { auth: auth2 } = harness([[200, { ...verifyOk, expires_at: 0 }]], new Map());
  await auth2.verify({ tokenHash: 'token_hash_abc123' });
  assert.equal(auth2.isExpired(), false);
});

test('storage indisponível: login funciona só em memória, sem quebrar', async () => {
  const unavailable = { getItem() { throw Error('disabled'); }, setItem() { throw Error('disabled'); }, removeItem() { throw Error('disabled'); } };
  const calls = [];
  const fetcher = async (url, init) => { calls.push(url); return new Response(JSON.stringify(verifyOk), { status: 200, headers: { 'content-type': 'application/json' } }); };
  const auth = new UserAuth({ fetcher, storage: unavailable });
  await auth.verify({ tokenHash: 'token_hash_abc123' });
  assert.equal(auth.hasSession(), true);
  auth.signOut();
  assert.equal(auth.hasSession(), false);
});
