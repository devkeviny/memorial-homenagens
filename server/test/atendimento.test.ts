import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteSessionStore } from '../src/store/sqliteStore.js';
import { AtendimentoService, CHAT_RETRY_ASK, FakeAtendimentoAdapter } from '../src/services/atendimentoService.js';
import { computeDataHash, ApiError } from '../src/types.js';

const data = { nome:'Ana', nascimento:'01/01/1950', falecimento:'01/01/2020', cidade:'Salvador', velorio:'Sala 1 da Capela Municipal, 21/12 às 8h', sepultamento:'Cemitério Parque da Paz, 22/12 às 9h', mensagem:'Saudades', voz:'voz-solene-feminina' };
test('CT-04 autenticação, persistência SQLite, card e falha fail-closed', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mem-chat-'));
  const db = join(dir, 'state.db');
  const store = new SqliteSessionStore(db);
  let storeClosed = false;
  t.after(() => { if (!storeClosed) store.close(); rmSync(dir, { recursive: true, force: true }); });
  const {session, session_token} = store.createSession();
  const adapter = new FakeAtendimentoAdapter({ reply:'Resposta fiel', state:data });
  const service = new AtendimentoService(store, adapter);
  await assert.rejects(service.chat(session.session_id, 'errado', 'Olá'), (e: unknown) => e instanceof ApiError && e.httpStatus === 401);
  const result = await service.chat(session.session_id, session_token, 'Olá');
  assert.equal(result.reply, 'Resposta fiel');
  assert.deepEqual(result.confirmation_card?.data, data);
  assert.equal(result.confirmation_card?.data_version, 1);
  assert.equal(result.confirmation_card?.data_hash, computeDataHash(data));
  assert.deepEqual(store.listChat(session.session_id, session_token).map((m) => [m.role, m.content]), [['user','Olá'],['assistant','Resposta fiel']]);
  // Resposta fora do contrato (25/dez/2026): o visitante recebe acolhimento em
  // vez de 502; nada de card novo e o histórico anterior segue intacto.
  const logs: unknown[] = [];
  const invalid = new AtendimentoService(store, new FakeAtendimentoAdapter({ reply: 42, state:data }), undefined, { logger: (e) => logs.push(e) });
  const fallback = await invalid.chat(session.session_id, session_token, 'erro');
  assert.equal(fallback.reply, CHAT_RETRY_ASK);
  // O card devolvido é o MESMO do turno válido anterior (mesma versão e hash):
  // nada novo foi montado a partir de uma resposta ilegível.
  assert.equal(fallback.data_version, result.data_version);
  assert.deepEqual(fallback.confirmation_card?.data_hash, result.confirmation_card?.data_hash);
  assert.deepEqual(store.getSession(session.session_id)?.data, data);
  assert.equal(store.listJobs(session.session_id).length, 0);
  assert.deepEqual(logs, [{ event: 'atendimento.fallback', phase: 'chat', failure_kind: 'campo_invalido', attempt: 1 }]);
  assert.deepEqual(store.listChat(session.session_id, session_token).slice(2).map(({role, content}) => [role, content]), [['user','erro'],['assistant', CHAT_RETRY_ASK]]);
  store.close();
  storeClosed = true;
  const reopened = new SqliteSessionStore(db);
  assert.deepEqual(reopened.listChat(session.session_id, session_token).map(({role, content}) => [role, content]), [['user','Olá'],['assistant','Resposta fiel'],['user','erro'],['assistant', CHAT_RETRY_ASK]]);
  const persisted = reopened.getSession(session.session_id)!;
  assert.deepEqual(persisted.data, data);
  assert.equal(persisted.data_version, 1);
  assert.equal(computeDataHash(persisted.data!), result.confirmation_card?.data_hash);
  reopened.close();
});
