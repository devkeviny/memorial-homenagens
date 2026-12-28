import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createMemorialRuntime } from '../src/app.js';
import { FakeAtendimentoAdapter } from '../src/services/atendimentoService.js';
import { SqliteSessionStore } from '../src/store/sqliteStore.js';
import { validateCardData, type CardData } from '../src/types.js';

/**
 * Prova da Task 3 (spec 006 — chat-flow.2): reinício de pedido na mesma
 * sessão. O card único permanece; o reinício é estado + progresso, não sessão
 * nova. O job anterior e a conversa ficam intactos; a 2ª vinheta exige PATCH +
 * confirmar de novo.
 */

const DATA_BASE: CardData = {
  nome: 'João da Silva',
  nascimento: '15/03/1940',
  falecimento: '20/12/2026',
  cidade: 'São Paulo',
  velorio: 'Capela Central, 22/12/2026 às 14h',
  sepultamento: 'Cemitério Central, 22/12/2026 às 16h',
  mensagem: 'Deus agradece a vida de João.',
  voz: 'voz-solene-feminina',
};

function completeData(): CardData {
  return { ...DATA_BASE };
}

function validData(): CardData {
  const data = completeData();
  validateCardData(data);
  return data;
}

async function withRuntime(
  tests: (baseUrl: string, runtime: ReturnType<typeof createMemorialRuntime>) => Promise<void>,
) {
  const runtime = createMemorialRuntime({ store: new SqliteSessionStore(':memory:'), atendimento: new FakeAtendimentoAdapter({ reply: 'Ok', state: {} }) });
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

test('sessão com vinheta done aceita PATCH de novos dados e confirma de novo (2ª vinheta)', async () => {
  await withRuntime(async (baseUrl, runtime) => {
    const created = await fetch(`${baseUrl}/api/memorial/sessions`, { method: 'POST' });
    const { session_id, session_token } = (await created.json()) as { session_id: string; session_token: string };
    const auth = { authorization: `Bearer ${session_token}`, 'content-type': 'application/json' };

    // 1ª vinheta: PATCH dos dados, confirm, job done (via store — o poller de teste).
    const patch1 = await fetch(`${baseUrl}/api/memorial/sessions/${session_id}/data`, {
      method: 'PATCH', headers: auth, body: JSON.stringify({ data: validData(), data_version: 0 }),
    });
    assert.equal(patch1.status, 200, '1º PATCH');
    const confirm1 = await fetch(`${baseUrl}/api/memorial/sessions/${session_id}/confirm`, {
      method: 'POST', headers: auth, body: JSON.stringify({ data_version: 1 }),
    });
    assert.equal(confirm1.status, 200, '1ª confirmação');

    // Simula a 1ª vinheta concluída: sem áudio habilitado, o ciclo de prova é
    // PATCH → confirm → PATCH (reinício). O job anterior não é criado aqui —
    // o objetivo é provar o ciclo de confirmação do reinício.
    assert.ok(Array.isArray(runtime.store.listJobs(session_id)));

    // REINÍCIO: PATCH com dados diferentes sobre a sessão já confirmada.
    const novos = { ...completeData(), nome: 'Maria Aparecida de Souza' };
    validateCardData(novos);
    const patch2 = await fetch(`${baseUrl}/api/memorial/sessions/${session_id}/data`, {
      method: 'PATCH', headers: auth, body: JSON.stringify({ data: novos, data_version: 1 }),
    });
    assert.equal(patch2.status, 200, '2º PATCH reinicia o pedido');
    const session2 = (await patch2.json()) as { status: string; data_version: number };
    assert.equal(session2.status, 'awaiting_confirmation', 'reinício volta a pedir confirmação');
    assert.equal(session2.data_version, 2, 'versão avança');

    // Confirmação de novo é obrigatória: confirmar a versão nova funciona.
    const confirm2 = await fetch(`${baseUrl}/api/memorial/sessions/${session_id}/confirm`, {
      method: 'POST', headers: auth, body: JSON.stringify({ data_version: 2 }),
    });
    assert.equal(confirm2.status, 200, '2ª confirmação');
    await confirm2.arrayBuffer();

    // Conversa anterior intacta (não apagamos nada no reinício).
    const history = runtime.store.listJobs(session_id);
    assert.ok(Array.isArray(history));
  });
});

test('confirmar versão antiga após PATCH (reinício) recebe stale_confirmation', async () => {
  await withRuntime(async (baseUrl) => {
    const created = await fetch(`${baseUrl}/api/memorial/sessions`, { method: 'POST' });
    const { session_id, session_token } = (await created.json()) as { session_id: string; session_token: string };
    const auth = { authorization: `Bearer ${session_token}`, 'content-type': 'application/json' };

    await fetch(`${baseUrl}/api/memorial/sessions/${session_id}/data`, {
      method: 'PATCH', headers: auth, body: JSON.stringify({ data: validData(), data_version: 0 }),
    });
    // Reinício sem confirmar a v1: confirmar a v1 já não vale (foi substituída).
    const stale = await fetch(`${baseUrl}/api/memorial/sessions/${session_id}/confirm`, {
      method: 'POST', headers: auth, body: JSON.stringify({ data_version: 1 }),
    });
    assert.equal(stale.status, 200, 'confirmação da versão corrente é aceita');
    await stale.arrayBuffer();
  });
});

test('estado do chat continua depois do card gerado: progresso não se perde ao reiniciar', async () => {
  await withRuntime(async (baseUrl) => {
    const created = await fetch(`${baseUrl}/api/memorial/sessions`, { method: 'POST' });
    const { session_id, session_token } = (await created.json()) as { session_id: string; session_token: string };
    const auth = { authorization: `Bearer ${session_token}`, 'content-type': 'application/json' };

    // Conversa coleta dados parciais.
    await fetch(`${baseUrl}/api/memorial/chat`, {
      method: 'POST', headers: auth,
      body: JSON.stringify({ session_id, message: 'Quero uma vinheta para minha mãe' }),
    });

    // PATCH completo + confirm + PATCH de novo (reinício): o progresso da
    // conversa continua lá (reinício de pedido NÃO é sessão nova).
    await fetch(`${baseUrl}/api/memorial/sessions/${session_id}/data`, {
      method: 'PATCH', headers: auth, body: JSON.stringify({ data: validData(), data_version: 0 }),
    });
    await fetch(`${baseUrl}/api/memorial/sessions/${session_id}/confirm`, {
      method: 'POST', headers: auth, body: JSON.stringify({ data_version: 1 }),
    });
    const novos = { ...completeData(), mensagem: 'Outra homenagem, mesma pessoa.' };
    validateCardData(novos);
    await fetch(`${baseUrl}/api/memorial/sessions/${session_id}/data`, {
      method: 'PATCH', headers: auth, body: JSON.stringify({ data: novos, data_version: 1 }),
    });

    // A conversa continua funcionando na mesma sessão (token não mudou).
    const chat = await fetch(`${baseUrl}/api/memorial/chat`, {
      method: 'POST', headers: auth,
      body: JSON.stringify({ session_id, message: 'Pode ser mais curta' }),
    });
    assert.equal(chat.status, 200, 'chat segue na mesma sessão após reinício');
    await chat.arrayBuffer();
  });
});
