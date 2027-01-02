import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { Server } from 'node:http';
import { createMemorialRuntime, createMemorialServer, type MemorialRuntime } from '../src/app.js';
import { parseAgentPedirFoto } from '../src/services/chatPedirFoto.js';
import { extractAgentEnvelope, isContractShaped, ENVELOPE_KEYS } from '../src/services/agentEnvelope.js';
import type { AtendimentoPort } from '../src/services/atendimentoService.js';

/**
 * SPEC 008 p2 (02/01/2027, pedido do Kevinny): o agente SUGERE a foto no chat.
 * O envelope ganhou a chave opcional `pedir_foto: true` → o chat abre a zona
 * de upload no fluxo; a foto continua vindo SEMPRE do visitante (o agente não
 * recebe pixels). Tolerante como `choices`/`example`/`correct`: malformado é
 * ignorado e envelope antigo (chave ausente) segue idêntico.
 */

test('pedir_foto: só o booleano true liga a zona de upload (tolerante ao resto)', () => {
  assert.equal(parseAgentPedirFoto(true), true);
  const casos: unknown[] = [false, undefined, null, 'true', 'sim', 1, 0, {}, [], [true]];
  for (const caso of casos) {
    assert.equal(parseAgentPedirFoto(caso), undefined, `ignorado: ${JSON.stringify(caso)}`);
  }
});

test('envelope: pedir_foto é chave do contrato (lista única) e envelope antigo continua válido', () => {
  assert.ok(ENVELOPE_KEYS.includes('pedir_foto'), 'pedir_foto na UNICA lista de chaves');
  const comFoto = extractAgentEnvelope(JSON.stringify({
    reply: 'Se você quiser, pode me enviar uma foto dele(a).',
    pedir_foto: true,
  }));
  assert.equal(comFoto?.format, 'ok', 'pedir_foto não é mais campo fora do contrato');
  assert.equal(comFoto?.envelope.pedir_foto, true);
  // envelope antigo (sem a chave) segue no contrato, formato 'ok'
  const antigo = extractAgentEnvelope(JSON.stringify({ reply: 'Quem vamos homenagear?' }));
  assert.equal(antigo?.format, 'ok');
  assert.equal('pedir_foto' in (antigo?.envelope ?? {}), false);
  // chave desconhecida continua fora do contrato
  assert.equal(isContractShaped({ reply: 'oi', mandar_foto: true }), false);
});

async function setup(t: test.TestContext, respond: () => unknown) {
  const atendimento: AtendimentoPort = { respond: async () => respond() };
  const runtime: MemorialRuntime = createMemorialRuntime({ atendimento, nodeEnv: 'test', dbPath: ':memory:' });
  const server: Server = createMemorialServer(runtime);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await runtime.chatVoice.settle();
    await new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
    runtime.close();
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('endereço');
  const base = `http://127.0.0.1:${address.port}`;
  const criada = (await (await fetch(`${base}/api/memorial/sessions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json()) as { session_id: string; session_token: string };
  const auth = { authorization: `Bearer ${criada.session_token}`, 'content-type': 'application/json' };
  return { runtime, base, session: criada, auth };
}

test('chat: envelope com pedir_foto=true devolve pedir_foto=true ao visitante', async t => {
  const { base, session, auth } = await setup(t, () => ({
    reply: 'Se você quiser, pode me enviar uma foto dele(a).',
    pedir_foto: true,
  }));
  const chat = await fetch(`${base}/api/memorial/chat`, {
    method: 'POST', headers: auth, body: JSON.stringify({ session_id: session.session_id, message: 'Oi' }),
  });
  assert.equal(chat.status, 200);
  const body = (await chat.json()) as { reply: string; pedir_foto?: boolean };
  assert.equal(body.reply, 'Se você quiser, pode me enviar uma foto dele(a).');
  assert.equal(body.pedir_foto, true, 'o chat recebe o pedido de foto para abrir a zona de upload');
});

test('chat: envelope antigo (sem pedir_foto) não ganha a chave — comportamento atual intacto', async t => {
  const { base, session, auth } = await setup(t, () => ({
    reply: 'Quem vamos homenagear?',
    state: { nome: 'Maria' },
  }));
  const body = (await (await fetch(`${base}/api/memorial/chat`, {
    method: 'POST', headers: auth, body: JSON.stringify({ session_id: session.session_id, message: 'Oi' }),
  })).json()) as Record<string, unknown>;
  assert.equal('pedir_foto' in body, false, 'chave ausente no envelope ⇒ resposta sem pedir_foto');
  assert.equal(body.reply, 'Quem vamos homenagear?');
});

test('chat: pedir_foto malformado (texto, número, objeto, false) é ignorado e o turno segue inteiro', async t => {
  const casos: unknown[] = ['true', 'sim', 1, { sim: true }, false, null, [true]];
  for (const caso of casos) {
    const { base, session, auth } = await setup(t, () => ({
      reply: 'Me diga o **nome completo**.',
      state: { nome: 'Maria' },
      pedir_foto: caso,
    }));
    const chat = await fetch(`${base}/api/memorial/chat`, {
      method: 'POST', headers: auth, body: JSON.stringify({ session_id: session.session_id, message: 'Oi' }),
    });
    assert.equal(chat.status, 200, `turno nunca quebra: ${JSON.stringify(caso)}`);
    const body = (await chat.json()) as Record<string, unknown>;
    assert.equal(body.reply, 'Me diga o **nome completo**.');
    assert.equal('pedir_foto' in body, false, `malformado é ignorado: ${JSON.stringify(caso)}`);
  }
});

test('chat: pedir_foto convive com state e choices (sugere a foto sem perder os dados do turno)', async t => {
  const { base, session, auth } = await setup(t, () => ({
    reply: 'Anotei, **Maria**. Se você quiser, pode me enviar uma foto dela.',
    state: { nome: 'Maria', nascimento: '15/05/1950' },
    pedir_foto: true,
  }));
  const body = (await (await fetch(`${base}/api/memorial/chat`, {
    method: 'POST', headers: auth, body: JSON.stringify({ session_id: session.session_id, message: 'Maria, 15/05/1950' }),
  })).json()) as { pedir_foto?: boolean; state?: Record<string, string> };
  assert.equal(body.pedir_foto, true);
  assert.equal(body.state?.nome, 'Maria', 'o state do mesmo envelope continua entrando');
  assert.equal(body.state?.nascimento, '15/05/1950');
});

test('chat: falha do gateway (acolhimento) não vaza pedir_foto nem de turno anterior', async t => {
  // 1º turno com pedir_foto; 2º turno o gateway responde lixo (sem JSON).
  let chamada = 0;
  const { base, session, auth } = await setup(t, () => {
    chamada += 1;
    return chamada === 1 ? { reply: 'Pode me enviar uma foto?', pedir_foto: true } : 'texto sem envelope';
  });
  const primeiro = (await (await fetch(`${base}/api/memorial/chat`, {
    method: 'POST', headers: auth, body: JSON.stringify({ session_id: session.session_id, message: 'Oi' }),
  })).json()) as { pedir_foto?: boolean };
  assert.equal(primeiro.pedir_foto, true);
  const segundo = (await (await fetch(`${base}/api/memorial/chat`, {
    method: 'POST', headers: auth, body: JSON.stringify({ session_id: session.session_id, message: 'Tudo bem' }),
  })).json()) as { reply: string; pedir_foto?: boolean };
  assert.equal('pedir_foto' in segundo, false, 'acolhimento não carrega o pedido do turno anterior');
});

test('GET /sessions/:id devolve o progresso coletado pelo agente (mesmo sem card) — prefill da página', async t => {
  const { base, session, auth } = await setup(t, () => ({
    reply: 'Anotado.',
    state: { nome: 'Maria', velorio: 'Capela 1, 21/12 8h', mensagem: 'Saudades eternas' },
  }));
  await fetch(`${base}/api/memorial/chat`, {
    method: 'POST', headers: auth, body: JSON.stringify({ session_id: session.session_id, message: 'Oi' }),
  });
  const state = (await (await fetch(`${base}/api/memorial/sessions/${session.session_id}`, {
    method: 'GET', headers: auth,
  })).json()) as { data?: unknown; progress?: Record<string, string> };
  assert.equal(state.data, undefined, 'card ainda não está completo');
  assert.equal(state.progress?.nome, 'Maria', 'progresso do agente volta pela sessão');
  assert.equal(state.progress?.velorio, 'Capela 1, 21/12 8h');
  assert.equal(state.progress?.mensagem, 'Saudades eternas');

  // Sessão nova sem conversa: nada de progresso inventado.
  const fresh = (await (await fetch(`${base}/api/memorial/sessions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json()) as { session_id: string; session_token: string };
  const estadoVazio = (await (await fetch(`${base}/api/memorial/sessions/${fresh.session_id}`, {
    method: 'GET', headers: { authorization: `Bearer ${fresh.session_token}` },
  })).json()) as Record<string, unknown>;
  assert.equal('progress' in estadoVazio, false, 'sem dados coletados ⇒ sem progress');
});
