import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { SqliteSessionStore } from '../src/store/sqliteStore.js';
import { AtendimentoService, CHAT_RETRY_ASK } from '../src/services/atendimentoService.js';
import { createChatHandler } from '../src/routes/chat.js';

test('CT-04 HTTP bearer 401, 200; adapter falha vira 200 com acolhimento e sem card', async t => {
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
  // 25/dez/2026: falha do agente não é mais 502 mudo — o visitante recebe
  // um pedido de repetir; o card/versão ficam como estavam e nada é gerado.
  fail = true; const held = await send(`Bearer ${token}`); assert.equal(held.status,200);
  const heldBody = await held.json() as any; assert.equal(heldBody.reply, CHAT_RETRY_ASK); assert.equal(heldBody.confirmation_card, undefined);
  assert.deepEqual(heldBody.state, {nome:'Ana'});
  const after = store.getSession(session.session_id)!; assert.equal(after.data_version, before!.data_version); assert.deepEqual(after.data, before?.data);
  assert.deepEqual(store.listChat(session.session_id,token).slice(0,-2), chat); assert.equal(store.listJobs(session.session_id).length,0);
});
