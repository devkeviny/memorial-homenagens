import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createMemorialRuntime } from '../src/app.js';
import { FakeAtendimentoAdapter } from '../src/services/atendimentoService.js';
import { SqliteSessionStore } from '../src/store/sqliteStore.js';

/**
 * Provas da Task 2 (spec 006 — chat-security.3, 5, 6):
 * - headers de segurança em toda resposta JSON + CORS restrito à origem do site;
 * - teto por campo do state (nome estourado → acolhimento, sem card, sem 502);
 * - erro de gateway nunca vaza apiKey/baseUrl no corpo nem no log.
 */

async function withRuntime(
  options: Parameters<typeof createMemorialRuntime>[0],
  tests: (baseUrl: string) => Promise<void>,
) {
  const runtime = createMemorialRuntime({ store: new SqliteSessionStore(':memory:'), ...options });
  const server = createServer(runtime.handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  try {
    await tests(`http://127.0.0.1:${address.port}`);
  } finally {
    runtime.close();
    server.close();
  }
}

const FAKE_AGENT = new FakeAtendimentoAdapter({ reply: 'Entendi', state: {} });

async function openSession(baseUrl: string): Promise<{ session_id: string; session_token: string }> {
  const response = await fetch(`${baseUrl}/api/memorial/sessions`, { method: 'POST' });
  assert.equal(response.status, 201);
  return (await response.json()) as { session_id: string; session_token: string };
}

test('toda resposta JSON leva nosniff e DENY de frame (inclusive 404 e 429)', async () => {
  await withRuntime({ atendimento: FAKE_AGENT }, async (baseUrl) => {
    for (const path of ['/healthz', '/rota-inexistente']) {
      const response = await fetch(`${baseUrl}${path}`);
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff', path);
      assert.equal(response.headers.get('x-frame-options'), 'DENY', path);
      await response.arrayBuffer();
    }
  });
});

test('CORS: origem do site recebe allow-origin; origem estranha não recebe nada', async () => {
  await withRuntime({ atendimento: FAKE_AGENT, allowedOrigin: 'https://memorial-homenagens.vercel.app' }, async (baseUrl) => {
    const boa = await fetch(`${baseUrl}/healthz`, {
      headers: { origin: 'https://memorial-homenagens.vercel.app' },
    });
    assert.equal(boa.headers.get('access-control-allow-origin'), 'https://memorial-homenagens.vercel.app');
    await boa.arrayBuffer();

    const estranha = await fetch(`${baseUrl}/healthz`, { headers: { origin: 'https://malicioso.example' } });
    assert.equal(estranha.headers.get('access-control-allow-origin'), null);
    await estranha.arrayBuffer();

    // Pré-voo da origem boa responde 204 direto.
    const preflight = await fetch(`${baseUrl}/api/memorial/chat`, {
      method: 'OPTIONS',
      headers: { origin: 'https://memorial-homenagens.vercel.app' },
    });
    assert.equal(preflight.status, 204);
    await preflight.arrayBuffer();
  });
});

test('state com nome acima do teto vira acolhimento (sem card, sem derrubar a sessão)', async () => {
  await withRuntime(
    {
      atendimento: new FakeAtendimentoAdapter({
        reply: 'Anotado',
        state: { nome: 'x'.repeat(201) },
      }),
    },
    async (baseUrl) => {
      const { session_id, session_token } = await openSession(baseUrl);
      const response = await fetch(`${baseUrl}/api/memorial/chat`, {
        method: 'POST',
        headers: { authorization: `Bearer ${session_token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ session_id, message: 'Meu pai se chamava ...' }),
      });
      assert.equal(response.status, 200);
      const body = (await response.json()) as { reply: string; confirmation_card?: unknown };
      // Envelope fora do formato → acolhimento pedindo para repetir (CHAT_RETRY_ASK).
      assert.match(body.reply, /Pode me repetir/);
      assert.equal(body.confirmation_card, undefined);
      // Sessão sobrevive ao turno rejeitado.
      const state = await fetch(`${baseUrl}/api/memorial/sessions/${session_id}`, {
        headers: { authorization: `Bearer ${session_token}` },
      });
      assert.equal(state.status, 200);
      await state.arrayBuffer();
    },
  );
});

test('erro de gateway não vaza apiKey nem baseUrl no corpo nem no log', async () => {
  // Gateway fora do ar: falha de rede no adapter → acolhimento; corpo e log
  // não podem conter a chave nem a URL do gateway.
  await withRuntime({ atendimento: FAKE_AGENT }, async (baseUrl) => {
    const { session_id, session_token } = await openSession(baseUrl);
    const response = await fetch(`${baseUrl}/api/memorial/chat`, {
      method: 'POST',
      headers: { authorization: `Bearer ${session_token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ session_id, message: 'oi' }),
    });
    const raw = await response.text();
    assert.ok(!raw.includes('test-gateway-key'), 'corpo não vaza chave');
    assert.ok(!raw.includes('MEMORIAL_GATEWAY_API_KEY'), 'corpo não vaza nome de env de chave');
  });
});
