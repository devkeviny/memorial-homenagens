import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { SqliteSessionStore } from '../src/store/sqliteStore.js';
import { AtendimentoService, CHAT_RETRY_ASK } from '../src/services/atendimentoService.js';
import { CHAT_GREETING } from '../src/services/chatGreeting.js';
import { ProfileAtendimentoAdapter, AtendimentoGatewayError } from '../src/adapters/profileAtendimento.js';
import { extractAgentEnvelope, isContractShaped } from '../src/services/agentEnvelope.js';
import { ApiError } from '../src/types.js';
import type { SafeLogEntry } from '../src/http/safeLog.js';

/**
 * Resposta do agente `memorial-atendimento` fora do formato (25/dez/2026,
 * rodada 21:14Z): raciocínio vazado antes/depois do JSON e JSON duplicado.
 * O servidor lê o contrato mesmo assim; quando não consegue, o visitante
 * recebe um acolhimento pedindo para repetir — nunca um 502 mudo.
 */

const TEST_KEY = 'test-gateway-key-0123456789abcdef';
const VALID = { reply: 'Pode me dizer o nome completo?', state: {} };

/** Dois objetos JSON na mesma resposta (o segundo é o contrato). */
const DUPLICADO = JSON.stringify({ reply: 'Resposta antiga', state: { nome: 'Ana' } })
  + '\n\n' + JSON.stringify(VALID);
/** Texto de "raciocínio" antes e depois do objeto do contrato. */
const VAZADO = 'O visitante quer começar. Vou responder em JSON, segue: {\n'
  + JSON.stringify(VALID)
  + '\nPronto, enviei a resposta acima.';

interface Harness {
  baseUrl: string;
  count: () => number;
  logs: SafeLogEntry[];
  close: () => Promise<void>;
}

async function startMockGateway(handler: (res: ServerResponse, call: number) => void): Promise<Harness> {
  let calls = 0;
  const logs: SafeLogEntry[] = [];
  const server = createServer((req, res) => {
    req.on('data', () => undefined);
    req.on('end', () => {
      calls += 1;
      handler(res, calls);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('address');
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    count: () => calls,
    logs,
    close: () => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}

function completion(res: ServerResponse, content: string): void {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }));
}

function adapterFor(h: Harness): ProfileAtendimentoAdapter {
  return new ProfileAtendimentoAdapter({
    baseUrl: h.baseUrl,
    apiKey: TEST_KEY,
    retryDelayMs: 1,
    logger: (entry) => h.logs.push(entry),
  });
}

function storeFor(t: { after: (fn: () => void) => void }): SqliteSessionStore {
  const store = new SqliteSessionStore(':memory:');
  t.after(() => store.close());
  return store;
}

test('formato: raciocínio vazado e JSON duplicado são lidos como o contrato (último objeto válido)', async (t) => {
  const contents = [DUPLICADO, VAZADO];
  const h = await startMockGateway((res) => completion(res, contents.shift() ?? JSON.stringify(VALID)));
  t.after(() => h.close());
  const adapter = adapterFor(h);
  // Dois objetos: fica o último que obedece ao contrato.
  assert.deepEqual(await adapter.respond('oi', { sessionId: 's1' }), VALID);
  // Texto antes e depois: o objeto do meio é extraído.
  assert.deepEqual(await adapter.respond('oi', { sessionId: 's1' }), VALID);
  assert.equal(h.count(), 2);
  // Um evento por resposta, com o tipo de falha tolerada (sem retry).
  assert.deepEqual(h.logs, [
    { event: 'atendimento.envelope', phase: 'chat', format: 'json_duplicado', attempt: 1, recovered: true },
    { event: 'atendimento.envelope', phase: 'chat', format: 'raciocinio_vazado', attempt: 1, recovered: true },
  ]);
});

test('formato: objeto fora do contrato (campo extra) não é aceito nem dentro de texto', async (t) => {
  const h = await startMockGateway((res) => completion(
    res,
    'Vou responder.\n' + JSON.stringify({ reply: 'ok', gerar_audio: true }) + '\nfim',
  ));
  t.after(() => h.close());
  const adapter = adapterFor(h);
  await assert.rejects(
    adapter.respond('oi', { sessionId: 's1' }),
    (e: unknown) => e instanceof AtendimentoGatewayError && e.kind === 'campo_invalido',
  );
  // Falha de formato ganha uma repetição antes de desistir.
  assert.equal(h.count(), 2);
  assert.deepEqual(h.logs, [
    { event: 'atendimento.envelope', phase: 'chat', format: 'campo_invalido', attempt: 1, recovered: false },
    { event: 'atendimento.envelope', phase: 'chat', format: 'campo_invalido', attempt: 2, recovered: false },
  ]);
});

test('formato: segunda chamada devolve o contrato e a falha de formato fica transparente', async (t) => {
  const contents = ['Claro, vou ajudar. Qual o nome?', JSON.stringify(VALID)];
  const h = await startMockGateway((res) => completion(res, contents.shift() ?? JSON.stringify(VALID)));
  t.after(() => h.close());
  const adapter = adapterFor(h);
  assert.deepEqual(await adapter.respond('oi', { sessionId: 's1' }), VALID);
  assert.equal(h.count(), 2);
  assert.deepEqual(h.logs, [
    { event: 'atendimento.envelope', phase: 'chat', format: 'sem_json', attempt: 1, recovered: false },
  ]);
});

test('formato: turno no meio da conversa recebe acolhimento em vez de 502; progresso intacto', async (t) => {
  const h = await startMockGateway((res) => completion(res, 'Claro, vou ajudar. Qual o nome?'));
  t.after(() => h.close());
  const store = storeFor(t);
  const service = new AtendimentoService(store, adapterFor(h), undefined, {
    logger: (entry) => h.logs.push(entry),
  });
  const { session, session_token } = store.createSession();
  // Um turno válido antes, para haver progresso a preservar.
  const ok = new AtendimentoService(store, { respond: async () => ({ reply: 'Primeiro', state: { nome: 'Ana' } }) });
  await ok.chat(session.session_id, session_token, 'Ela se chamava Ana');
  const previous = JSON.parse(JSON.stringify(store.getChatProgress(session.session_id, session_token)));

  const result = await service.chat(session.session_id, session_token, 'A cerimônia será no dia 27');
  assert.equal(h.count(), 2, 'uma repetição automática antes do acolhimento');
  assert.equal(result.reply, CHAT_RETRY_ASK);
  assert.deepEqual(result.state, previous);
  assert.equal(result.confirmation_card, undefined);
  assert.equal(store.listJobs(session.session_id).length, 0);
  // A conversa registra o que o visitante escreveu e o que recebeu.
  const history = store.listChat(session.session_id, session_token);
  assert.deepEqual(history.slice(-2).map((m) => [m.role, m.content]), [
    ['user', 'A cerimônia será no dia 27'],
    ['assistant', CHAT_RETRY_ASK],
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(store.getChatProgress(session.session_id, session_token))), previous);
  // Log do servidor com o motivo.
  assert.deepEqual(h.logs, [
    { event: 'atendimento.envelope', phase: 'chat', format: 'sem_json', attempt: 1, recovered: false },
    { event: 'atendimento.envelope', phase: 'chat', format: 'sem_json', attempt: 2, recovered: false },
    { event: 'atendimento.fallback', phase: 'chat', failure_kind: 'sem_json', attempt: 2 },
  ]);
  // O log nunca carrega o conteúdo da conversa nem a resposta do modelo.
  assert.equal(JSON.stringify(h.logs).includes('Claro, vou ajudar'), false);
  assert.equal(JSON.stringify(h.logs).includes('27'), false);
});

test('formato: erro de gateway (401) no meio da conversa também vira acolhimento, com o motivo no log', async (t) => {
  const h = await startMockGateway((res) => { res.writeHead(401); res.end(); });
  t.after(() => h.close());
  const store = storeFor(t);
  const service = new AtendimentoService(store, adapterFor(h), undefined, {
    logger: (entry) => h.logs.push(entry),
  });
  const { session, session_token } = store.createSession();
  const result = await service.chat(session.session_id, session_token, 'oi');
  assert.equal(result.reply, CHAT_RETRY_ASK);
  assert.equal(h.count(), 1, '401 continua sem retry');
  assert.deepEqual(h.logs.filter((l) => l.event === 'atendimento.fallback'), [
    { event: 'atendimento.fallback', phase: 'chat', failure_kind: 'gateway', attempt: 1 },
  ]);
});

test('formato: abertura fora do formato usa o texto de emergência e registra o motivo', async (t) => {
  // 1ª tentativa: dois objetos, nenhum com `reply`. 2ª: texto solto.
  const contents = [
    JSON.stringify({ texto: 'resposta sem reply' }) + '\n' + JSON.stringify({ action: 'gerar' }),
    'Olá! Posso ajudar?',
  ];
  const h = await startMockGateway((res) => completion(res, contents.shift() ?? 'Olá!'));
  t.after(() => h.close());
  const store = storeFor(t);
  const service = new AtendimentoService(store, adapterFor(h), undefined, {
    logger: (entry) => h.logs.push(entry),
  });
  const { session, session_token } = store.createSession();
  const opening = await service.opening(session.session_id, session_token);
  assert.equal(opening.opened_by, 'server_fallback');
  assert.equal(opening.reply, CHAT_GREETING);
  assert.equal(h.count(), 2);
  assert.deepEqual(h.logs, [
    { event: 'atendimento.envelope', phase: 'opening', format: 'campo_invalido', attempt: 1, recovered: false },
    { event: 'atendimento.envelope', phase: 'opening', format: 'sem_json', attempt: 2, recovered: false },
    { event: 'atendimento.fallback', phase: 'opening', failure_kind: 'sem_json', attempt: 2 },
  ]);
});

test('formato (unidade): extrator cobre bloco markdown, chave solta no raciocínio e último válido entre dois', () => {
  const json = JSON.stringify(VALID);
  // Bloco de código markdown em volta.
  assert.deepEqual(extractAgentEnvelope('```json\n' + json + '\n```'), { envelope: VALID, format: 'raciocinio_vazado' });
  // Chave aberta no texto anterior não engole o objeto real.
  assert.deepEqual(
    extractAgentEnvelope('Considere { isto: ' + json),
    { envelope: VALID, format: 'raciocinio_vazado' },
  );
  // Dois objetos: o primeiro é rascunho fora do contrato (campo extra) e o
  // último é o contrato — fica o último VÁLIDO.
  assert.deepEqual(
    extractAgentEnvelope(JSON.stringify({ reply: 'rascunho', gerar_audio: true }) + '\n' + json),
    { envelope: VALID, format: 'json_duplicado' },
  );
  // Objeto com `state` malformado não é contrato.
  assert.equal(isContractShaped({ reply: 'x', state: { campo_que_nao_existe: 'v' } }), false);
  assert.equal(isContractShaped({ reply: 'x', state: 'texto' }), false);
  assert.equal(isContractShaped({ reply: 'x', state: { nome: 'Ana', musica: { fonte: 'youtube' } } }), true);
  // Nada de JSON.
  assert.equal(extractAgentEnvelope('só texto'), undefined);
  // JSON que não é o contrato.
  assert.equal(extractAgentEnvelope(JSON.stringify({ ok: true }))!.format, 'campo_invalido');
  // `correct` é chave do contrato (B1 do PR #20): aceito, inclusive malformado
  // — quem decide o que fazer com o valor é a guarda de progresso.
  for (const correct of [['cidade'], [], 'cidade', 42, null, ['inexistente']]) {
    assert.deepEqual(
      extractAgentEnvelope(JSON.stringify({ ...VALID, correct })),
      { envelope: { ...VALID, correct }, format: 'ok' },
      `correct=${JSON.stringify(correct)}`,
    );
  }
  assert.equal(isContractShaped({ reply: 'x', correct: ['cidade'] }), true);
  // Campo que não é do contrato continua rejeitado.
  assert.equal(isContractShaped({ reply: 'x', corrigir: ['cidade'] }), false);
});

test('formato: `state` fora do contrato ganha repetição no adapter e, se persistir, vira acolhimento', async (t) => {
  const h = await startMockGateway((res) => completion(res, JSON.stringify({ reply: 'ok', state: { surpresa: 1 } })));
  t.after(() => h.close());
  const adapter = adapterFor(h);
  await assert.rejects(
    adapter.respond('oi', { sessionId: 's1' }),
    (e: unknown) => e instanceof AtendimentoGatewayError && e.kind === 'campo_invalido' && e.attempt === 2,
  );
  assert.equal(h.count(), 2);
});

test('formato: erro interno (ApiError de versão) NÃO vira acolhimento — segue para cima', async (t) => {
  const store = storeFor(t);
  const port = {
    respond: async () => { throw new ApiError('version_conflict', 'Versão alterada', 409); },
  };
  const logs: SafeLogEntry[] = [];
  const service = new AtendimentoService(store, port, undefined, { logger: (e) => logs.push(e) });
  const { session, session_token } = store.createSession();
  await assert.rejects(
    service.chat(session.session_id, session_token, 'oi'),
    (e: unknown) => e instanceof ApiError && e.httpStatus === 409,
  );
  assert.deepEqual(logs, []);
  assert.equal(store.listChat(session.session_id, session_token).length, 0);
});
