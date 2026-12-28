import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SqliteSessionStore } from '../src/store/sqliteStore.js';
import { AtendimentoService, CHAT_RETRY_ASK } from '../src/services/atendimentoService.js';
import { FakeJobPort } from '../src/jobs/jobPort.js';

const full = { nome:'Ana', nascimento:'01/01/1950', falecimento:'01/01/2020', cidade:'Salvador', velorio: 'Sala 1 da Capela Municipal, 21/12 às 8h', sepultamento: 'Cemitério Parque da Paz, 22/12 às 9h', mensagem:'Saudades', voz:'voz-solene-feminina' };
test('CT-04 multi-turno parcial persiste e completa após reabrir SQLite', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'mem-04b-')); const path = join(dir, 'a.db');
  let store = new SqliteSessionStore(path); t.after(() => { store.close(); rmSync(dir, {recursive:true,force:true}); });
  const {session, session_token:token} = store.createSession();
  const {nome, nascimento, ...rest} = full;
  const one = new AtendimentoService(store, {respond: async () => ({reply:'Primeiro', state:{nome,nascimento}})});
  const partial = await one.chat(session.session_id, token, 'Olá');
  assert.equal(partial.status, 'collecting'); assert.equal(partial.data_version, 0); assert.equal(partial.confirmation_card, undefined);
  assert.deepEqual(partial.state, {nome,nascimento});
  store.close(); store = new SqliteSessionStore(path);
  const two = new AtendimentoService(store, {respond: async () => ({reply:'Pronto', state:rest})});
  const complete = await two.chat(session.session_id, token, 'Mais dados');
  assert.deepEqual(complete.confirmation_card?.data, full); assert.equal(complete.data_version, 1);
  assert.equal(complete.status, 'awaiting_confirmation');
  const calls = new FakeJobPort();
  const fail = new AtendimentoService(store, {respond: async () => { throw new Error('provider failed'); }});
  const before = store.getSession(session.session_id); const beforeChat = store.listChat(session.session_id, token);
  // Falha do agente (25/dez/2026): acolhimento em vez de 502; card, versão e
  // progresso seguem exatamente como estavam — só entra o par de mensagens.
  const fallback = await fail.chat(session.session_id, token, 'Erro');
  assert.equal(fallback.reply, CHAT_RETRY_ASK);
  const after = store.getSession(session.session_id)!; const afterChat = store.listChat(session.session_id, token);
  assert.equal(after.data_version, before!.data_version); assert.deepEqual(after.data, before?.data);
  assert.deepEqual(afterChat.slice(0, -2), beforeChat);
  assert.deepEqual(afterChat.slice(-2).map(({role, content}) => [role, content]), [['user','Erro'],['assistant', CHAT_RETRY_ASK]]);
  assert.deepEqual(JSON.parse(JSON.stringify(store.getChatProgress(session.session_id, token))), full);
  assert.equal(calls.calls, 0); assert.equal(store.listJobs(session.session_id).length, 0);
});
