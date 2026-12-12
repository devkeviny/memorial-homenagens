import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createHealthHandler } from '../src/http/health.js';
import { createSafeLogger, type SafeLogEntry } from '../src/http/safeLog.js';

async function withHealthServer(run: (baseUrl: string) => Promise<void>): Promise<void> {
  const server = createServer(createHealthHandler());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    server.close();
    await once(server, 'close');
  }
}

test('T6 healthz: GET responde 200 sem conteúdo e outras rotas 404', async () => {
  await withHealthServer(async (baseUrl) => {
    const ok = await fetch(`${baseUrl}/healthz`);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await ok.json(), { status: 'ok' });

    const missing = await fetch(`${baseUrl}/outro`);
    assert.equal(missing.status, 404);

    const post = await fetch(`${baseUrl}/healthz`, { method: 'POST' });
    assert.equal(post.status, 404);
  });
});

test('T6 log: somente metadados enumerados, sem mensagem, segredo ou conteúdo', () => {
  const lines: string[] = [];
  const log = createSafeLogger((line) => lines.push(line));
  const entry = {
    event: 'http.request',
    method: 'POST',
    route: '/api/memorial/chat',
    status: 200,
    duration_ms: 12,
    message: 'conteúdo íntimo do usuário',
    authorization: 'Bearer segredo',
    body: 'outro conteúdo',
  } as SafeLogEntry & Record<string, unknown>;
  log(entry);
  assert.deepEqual(JSON.parse(lines[0]), {
    event: 'http.request',
    method: 'POST',
    route: '/api/memorial/chat',
    status: 200,
    duration_ms: 12,
  });
  const serialized = lines[0];
  assert.equal(serialized.includes('conteúdo'), false);
  assert.equal(serialized.includes('segredo'), false);
  assert.equal(serialized.includes('authorization'), false);
  assert.equal(serialized.includes('message'), false);
});
