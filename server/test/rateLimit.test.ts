import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createMemorialRuntime } from '../src/app.js';
import { FakeAtendimentoAdapter } from '../src/services/atendimentoService.js';
import { SqliteSessionStore } from '../src/store/sqliteStore.js';

/**
 * Prova da Task 1 (spec 006 — chat-security.1–2): rate limit no chat e na
 * criação de sessão, com 429 + retry-after, sem destruir a sessão.
 */

async function withServer(tests: (baseUrl: string, runtime: ReturnType<typeof createMemorialRuntime>) => Promise<void>) {
  const store = new SqliteSessionStore(':memory:');
  const runtime = createMemorialRuntime({
    store,
    atendimento: new FakeAtendimentoAdapter({ reply: 'Olá', state: {} }),
    chatRate: { max: 3, windowMs: 60_000 },
    sessionsRate: { max: 2, windowMs: 60_000 },
    chatVoiceLimits: { concurrency: 1, queueMax: 3 },
  });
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

test('chat: rajada acima do teto recebe 429 com retry-after e a sessão sobrevive', async () => {
  await withServer(async (baseUrl, runtime) => {
    const created = await fetch(`${baseUrl}/api/memorial/sessions`, { method: 'POST' });
    assert.equal(created.status, 201);
    const { session_id, session_token } = (await created.json()) as { session_id: string; session_token: string };

    const statuses: number[] = [];
    let retryAfter: string | undefined;
    for (let i = 0; i < 5; i += 1) {
      const response = await fetch(`${baseUrl}/api/memorial/chat`, {
        method: 'POST',
        headers: { authorization: `Bearer ${session_token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ session_id, message: `mensagem ${i}` }),
      });
      statuses.push(response.status);
      if (response.status === 429) retryAfter = response.headers.get('retry-after') ?? undefined;
      await response.arrayBuffer();
    }
    // Teto 3: as três primeiras passam (200), as duas seguintes são 429.
    assert.deepEqual(statuses, [200, 200, 200, 429, 429]);
    assert.ok(retryAfter !== undefined && Number(retryAfter) >= 1, '429 precisa de retry-after');

    // A sessão NÃO foi destruída pela recusa (429 não invalida token).
    const after = await fetch(`${baseUrl}/api/memorial/sessions/${session_id}`, {
      headers: { authorization: `Bearer ${session_token}` },
    });
    assert.equal(after.status, 200);
    assert.equal(runtime.store.getSession(session_id)?.session_id, session_id);
  });
});

test('sessions: rajada por IP recebe 429 (teto 2)', async () => {
  await withServer(async (baseUrl) => {
    const statuses: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      const response = await fetch(`${baseUrl}/api/memorial/sessions`, { method: 'POST' });
      statuses.push(response.status);
      await response.arrayBuffer();
    }
    assert.deepEqual(statuses, [201, 201, 429, 429]);
  });
});

test('sessions: outro IP não herda a janela do primeiro', async () => {
  await withServer(async (baseUrl) => {
    for (let i = 0; i < 2; i += 1) {
      const response = await fetch(`${baseUrl}/api/memorial/sessions`, { method: 'POST' });
      await response.arrayBuffer();
    }
    const other = await fetch(`${baseUrl}/api/memorial/sessions`, {
      method: 'POST',
      headers: { 'x-forwarded-for': '203.0.113.9' },
    });
    assert.equal(other.status, 201);
  });
});
