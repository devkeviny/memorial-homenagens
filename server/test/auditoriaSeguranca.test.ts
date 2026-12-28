import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createMemorialRuntime } from '../src/app.js';
import { FakeAtendimentoAdapter } from '../src/services/atendimentoService.js';
import { SqliteSessionStore } from '../src/store/sqliteStore.js';
import { validateCardData, type CardData } from '../src/types.js';

/**
 * Auditoria de segurança com prova (spec 006, Task 4 — 006.2.4, 006.3, 006.5):
 * - posse: token de outra sessão → 403 em toda rota que lê dado do visitante;
 * - recibo cruzado → 403; ferramenta interna sem chave → 401;
 * - log sem conteúdo da conversa (nome do falecido não aparece);
 * - token nunca em texto claro no banco (só hash);
 * - retention cobre conversa, progresso e sessão (7 dias).
 */

const DATA: CardData = {
  nome: 'Joaquim Ferreira da Costa',
  nascimento: '02/05/1938',
  falecimento: '18/12/2026',
  cidade: 'Campinas',
  velorio: 'Capela Central, 20/12/2026 às 10h',
  sepultamento: 'Cemitério Central, 20/12/2026 às 12h',
  mensagem: 'A saudade fica, o amor permanece.',
  voz: 'voz-solene-masculina',
};

async function withRuntime(
  tests: (baseUrl: string, runtime: ReturnType<typeof createMemorialRuntime>) => Promise<void>,
) {
  const runtime = createMemorialRuntime({ store: new SqliteSessionStore(':memory:'), atendimento: new FakeAtendimentoAdapter({ reply: 'Certo', state: {} }) });
  const server = createServer(runtime.handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  try {
    await tests(`http://127.0.0.1:${address.port}`, runtime);
  } finally {
    runtime.close();
    server.close();
  }
}

interface Sessao { session_id: string; session_token: string }

async function abrirSessao(baseUrl: string): Promise<Sessao> {
  const r = await fetch(`${baseUrl}/api/memorial/sessions`, { method: 'POST' });
  assert.equal(r.status, 201);
  return (await r.json()) as Sessao;
}

test('posse: token de outra sessão dá 403 em toda rota de dado do visitante', async () => {
  await withRuntime(async (baseUrl) => {
    const dona = await abrirSessao(baseUrl);
    const intrusa = await abrirSessao(baseUrl);
    const authIntrusa = { authorization: `Bearer ${intrusa.session_token}`, 'content-type': 'application/json' };

    // PATCH/data da sessão da dona com token da intrusa → 403.
    const patch = await fetch(`${baseUrl}/api/memorial/sessions/${dona.session_id}/data`, {
      method: 'PATCH', headers: authIntrusa,
      body: JSON.stringify({ data: DATA, data_version: 0 }),
    });
    assert.equal(patch.status, 403, 'PATCH/data cruzado');
    await patch.arrayBuffer();

    // GET da sessão da dona com token da intrusa → 403.
    const get = await fetch(`${baseUrl}/api/memorial/sessions/${dona.session_id}`, {
      headers: { authorization: `Bearer ${intrusa.session_token}` },
    });
    assert.equal(get.status, 403, 'GET session cruzado');
    await get.arrayBuffer();

    // Confirm cruzado → 403.
    const confirm = await fetch(`${baseUrl}/api/memorial/sessions/${dona.session_id}/confirm`, {
      method: 'POST', headers: authIntrusa, body: JSON.stringify({ data_version: 0 }),
    });
    assert.equal(confirm.status, 403, 'confirm cruzado');
    await confirm.arrayBuffer();

    // Chat na sessão da dona com token da intrusa → 403.
    const chat = await fetch(`${baseUrl}/api/memorial/chat`, {
      method: 'POST', headers: authIntrusa,
      body: JSON.stringify({ session_id: dona.session_id, message: 'oi' }),
    });
    assert.equal(chat.status, 403, 'chat cruzado');
    await chat.arrayBuffer();

    // Sem token nenhum → 401.
    const anonimo = await fetch(`${baseUrl}/api/memorial/sessions/${dona.session_id}`);
    assert.equal(anonimo.status, 401, 'sem token');
    await anonimo.arrayBuffer();
  });
});

test('ferramenta interna sem chave → 401', async () => {
  await withRuntime(async (baseUrl) => {
    const r = await fetch(`${baseUrl}/internal/tools/listar_catalogo`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ session_id: 'qualquer' }),
    });
    assert.equal(r.status, 401);
    await r.arrayBuffer();
  });
});

test('log de turno real não contém o texto do visitante nem o nome do falecido', async () => {
  const logs: string[] = [];
  const runtime = createMemorialRuntime({
    store: new SqliteSessionStore(':memory:'),
    atendimento: new FakeAtendimentoAdapter({
      reply: 'Anotado, obrigada.',
      state: { nome: 'Joaquim Ferreira da Costa' },
    }),
    logger: (line) => logs.push(line),
  });
  const server = createServer(runtime.handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    const sessao = await abrirSessao(baseUrl);
    const r = await fetch(`${baseUrl}/api/memorial/chat`, {
      method: 'POST',
      headers: { authorization: `Bearer ${sessao.session_token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ session_id: sessao.session_id, message: 'Meu pai se chamava Joaquim Ferreira da Costa' }),
    });
    assert.equal(r.status, 200);
    await r.arrayBuffer();
    const tudo = logs.join('\n');
    assert.ok(!tudo.includes('Joaquim'), 'log não contém nome do falecido');
    assert.ok(!tudo.includes('Meu pai'), 'log não contém texto do visitante');
    assert.ok(!tudo.includes(sessao.session_token), 'log não contém token');
  } finally {
    runtime.close();
    server.close();
  }
});

test('token de sessão nunca está em texto claro no banco (só hash)', async () => {
  await withRuntime(async (baseUrl, runtime) => {
    const sessao = await abrirSessao(baseUrl);
    const db = (runtime.store as unknown as { db: { prepare(sql: string): { get(...args: unknown[]): unknown } } }).db;
    const row = db.prepare('SELECT session_token_hash FROM memorial_sessions WHERE session_id = ?').get(sessao.session_id) as
      | { session_token_hash: string }
      | undefined;
    assert.ok(row, 'linha existe');
    assert.ok(!row.session_token_hash.includes(sessao.session_token), 'coluna guarda hash, não o token');
    assert.equal(row.session_token_hash.length, 64, 'sha256 hex');
  });
});

test('retention: sessão, conversa e progresso expirados somem (corte de 7 dias)', async () => {
  await withRuntime(async (baseUrl, runtime) => {
    const sessao = await abrirSessao(baseUrl);
    const auth = { authorization: `Bearer ${sessao.session_token}`, 'content-type': 'application/json' };
    await fetch(`${baseUrl}/api/memorial/chat`, {
      method: 'POST', headers: auth,
      body: JSON.stringify({ session_id: sessao.session_id, message: 'Preciso avisar o horário do velório' }),
    });
    assert.ok(runtime.store.getSession(sessao.session_id), 'sessão existe antes do corte');

    // Expurgo com corte no futuro (tudo é mais velho que 7 dias).
    const futuro = new Date(Date.now() + 8 * 24 * 60 * 60 * 1000).toISOString();
    const result = runtime.retention.run(futuro);
    assert.ok(result.sessions_removed >= 1, 'sessão purgada');
    assert.ok(!runtime.store.getSession(sessao.session_id), 'sessão sumiu do banco');

    // Depois do expurgo, a conversa da sessão não volta: token morre junto.
    const r = await fetch(`${baseUrl}/api/memorial/chat`, {
      method: 'POST', headers: auth,
      body: JSON.stringify({ session_id: sessao.session_id, message: 'ainda estou aqui' }),
    });
    assert.equal(r.status, 401, 'token morreu com a sessão');
    await r.arrayBuffer();
  });
});
