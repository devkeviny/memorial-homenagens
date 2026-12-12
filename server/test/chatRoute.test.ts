import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { SqliteSessionStore } from '../src/store/sqliteStore.js';
import { AtendimentoService } from '../src/services/atendimentoService.js';
import { createChatHandler } from '../src/routes/chat.js';

test('CT-04 HTTP bearer 401, 200 e 502 sem gravação quando adapter falha', async t => {
  const store = new SqliteSessionStore(':memory:');
  let fail = false; let calls = 0;
  const service = new AtendimentoService(store, { respond: async () => { calls++; if (fail) throw new Error('offline'); return {reply:'Acolhimento çã', state:{nome:'Ana'}}; } });
  const server = createServer(createChatHandler(service));
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { await new Promise<void>((resolve,reject) => server.close(e => e ? reject(e) : resolve())); store.close(); });
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('address');
  const {session, session_token: token} = store.createSession();
  const send = (auth: string) => fetch(`http://127.0.0.1:${address.port}/api/memorial/chat`, {method:'POST', headers:{'content-type':'application/json', authorization:auth}, body:JSON.stringify({session_id:session.session_id,message:'Olá'})});
  const unauthorized = await send('Bearer invalid'); assert.equal(unauthorized.status,401); assert.equal(calls,0);
  const ok = await send(`Bearer ${token}`); assert.equal(ok.status,200); const body = await ok.json() as {reply:string}; assert.equal(body.reply,'Acolhimento çã');
  const before = store.getSession(session.session_id); const chat = store.listChat(session.session_id,token);
  fail = true; const bad = await send(`Bearer ${token}`); assert.equal(bad.status,502); assert.equal((await bad.json() as any).error.code,'atendimento_unavailable');
  assert.deepEqual(store.getSession(session.session_id),before); assert.deepEqual(store.listChat(session.session_id,token),chat); assert.equal(store.listJobs(session.session_id).length,0);
});
