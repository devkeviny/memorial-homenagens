import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { SqliteSessionStore } from '../src/store/sqliteStore.js';
import { AtendimentoService, CHAT_RETRY_ASK } from '../src/services/atendimentoService.js';
import {
  ProfileAtendimentoAdapter,
  AtendimentoGatewayError,
} from '../src/adapters/profileAtendimento.js';
import { loadConfig, ConfigError } from '../src/config/env.js';
import { ApiError } from '../src/types.js';

const TEST_KEY = 'test-gateway-key-0123456789abcdef';

interface RecordedRequest {
  url: string;
  headers: IncomingMessage['headers'];
  body: any;
}

async function startMockGateway(
  handler: (req: RecordedRequest, res: ServerResponse, call: number) => void,
): Promise<{ baseUrl: string; requests: RecordedRequest[]; close: () => Promise<void> }> {
  const requests: RecordedRequest[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(Buffer.from(c)));
    req.on('end', () => {
      let body: any = undefined;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        body = undefined;
      }
      const recorded: RecordedRequest = { url: req.url ?? '', headers: req.headers, body };
      requests.push(recorded);
      handler(recorded, res, requests.length);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('address');
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}

function completion(res: ServerResponse, envelope: unknown, sessionId?: string): void {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (sessionId) headers['x-hermes-session-id'] = sessionId;
  res.writeHead(200, headers);
  res.end(
    JSON.stringify({
      choices: [
        {
          message: {
            role: 'assistant',
            content: typeof envelope === 'string' ? envelope : JSON.stringify(envelope),
          },
        },
      ],
    }),
  );
}

const fullData = {
  nome: 'Ana',
  nascimento: '01/01/1950',
  falecimento: '01/01/2020',
  cidade: 'Salvador',
  velorio: 'Sala 1 da Capela Municipal, 21/12 às 8h',
  sepultamento: 'Cemitério Parque da Paz, 22/12 às 9h',
  mensagem: 'Saudades',
  voz: 'voz-solene-feminina',
};

test('T3.3 adapter: caminho feliz mapeia sessão, auth e corpo OpenAI', async (t) => {
  const mock = await startMockGateway((req, res) => {
    completion(res, { reply: 'Acolhimento', state: { nome: 'Ana' } }, req.headers['x-hermes-session-id'] as string);
  });
  t.after(() => mock.close());
  const adapter = new ProfileAtendimentoAdapter({ baseUrl: mock.baseUrl, apiKey: TEST_KEY });
  const envelope = await adapter.respond('Olá', { sessionId: 'sess-1', progress: {} });
  assert.deepEqual(envelope, { reply: 'Acolhimento', state: { nome: 'Ana' } });
  assert.equal(mock.requests.length, 1);
  const req = mock.requests[0]!;
  assert.equal(req.url, '/p/memorial-atendimento/v1/chat/completions');
  assert.equal(req.headers.authorization, `Bearer ${TEST_KEY}`);
  assert.equal(req.headers['x-hermes-session-id'], 'memorial-sess-1');
  assert.equal(req.headers['x-hermes-session-key'], 'memorial:sess-1');
  assert.equal(req.body.model, 'memorial-atendimento');
  assert.equal(req.body.stream, false);
  assert.equal(req.body.messages.length, 1);
  assert.equal(req.body.messages[0].role, 'user');
  assert.match(req.body.messages[0].content, /sessão sess-1/);
  assert.match(req.body.messages[0].content, /nenhuma vinheta pode ser gerada/);
  assert.match(req.body.messages[0].content, /\n\nOlá$/);
  assert.equal(JSON.stringify(req.body).includes(TEST_KEY), false);
  assert.equal(adapter.takeSessionReset('sess-1'), false);
});

test('T3.3 serviço: envelope completo monta card; campo extra = recusado → acolhimento sem gravar card', async (t) => {
  let mode: 'ok' | 'extra' = 'ok';
  const mock = await startMockGateway((_req, res) => {
    if (mode === 'ok') completion(res, { reply: 'Resumo pronto', state: fullData });
    else completion(res, { reply: 'x', state: fullData, gerar_audio: true });
  });
  t.after(() => mock.close());
  const store = new SqliteSessionStore(':memory:');
  t.after(() => store.close());
  const adapter = new ProfileAtendimentoAdapter({ baseUrl: mock.baseUrl, apiKey: TEST_KEY });
  const service = new AtendimentoService(store, adapter);
  const { session, session_token } = store.createSession();
  const result = await service.chat(session.session_id, session_token, 'quero homenagear minha mãe');
  assert.equal(result.reply, 'Resumo pronto');
  assert.deepEqual(result.confirmation_card?.data, fullData);
  // Campo extra nunca é aceito (nem com retry: o adapter tenta 2x). O
  // visitante recebe acolhimento; a sessão não ganha card nem versão.
  const logs: any[] = [];
  const logged = new AtendimentoService(store, adapter, undefined, { logger: (e) => logs.push(e) });
  mode = 'extra';
  const held = await logged.chat(session.session_id, session_token, 'muda algo');
  assert.equal(held.reply, CHAT_RETRY_ASK);
  assert.equal(held.data_version, result.data_version);
  assert.deepEqual(held.confirmation_card?.data_hash, result.confirmation_card?.data_hash);
  assert.equal(store.listChat(session.session_id, session_token).length, 4);
  assert.equal(store.listJobs(session.session_id).length, 0);
  assert.deepEqual(logs, [{ event: 'atendimento.fallback', phase: 'chat', failure_kind: 'campo_invalido', attempt: 2 }]);
});

test('T3.3 serviço: voz em linguagem natural normaliza; dado inválido salva turno sem card', async (t) => {
  let mode: 'voz-natural' | 'data-invalida' = 'voz-natural';
  const mock = await startMockGateway((_req, res) => {
    if (mode === 'voz-natural') {
      completion(res, { reply: 'Resumo', state: { ...fullData, voz: 'solene feminina' } });
    } else {
      completion(res, { reply: 'Confere a data?', state: { ...fullData, nascimento: '1950-01-01' } });
    }
  });
  t.after(() => mock.close());
  const store = new SqliteSessionStore(':memory:');
  t.after(() => store.close());
  const adapter = new ProfileAtendimentoAdapter({ baseUrl: mock.baseUrl, apiKey: TEST_KEY });
  const service = new AtendimentoService(store, adapter);
  const { session, session_token } = store.createSession();
  const r1 = await service.chat(session.session_id, session_token, 'dados completos');
  assert.equal(r1.confirmation_card?.data.voz, 'voz-solene-feminina');
  mode = 'data-invalida';
  const { session: s2, session_token: tok2 } = store.createSession();
  const r2 = await service.chat(s2.session_id, tok2, 'dados com data errada');
  assert.equal(r2.reply, 'Confere a data?');
  assert.equal(r2.confirmation_card, undefined);
  assert.equal(store.listChat(s2.session_id, tok2).length, 2);
  assert.equal(store.listJobs(s2.session_id).length, 0);
});

test('T3.3 session_reset: id novo sinaliza e o turno seguinte reenvia o progresso', async (t) => {
  const mock = await startMockGateway((req, res, call) => {
    if (call === 1) completion(res, { reply: 'Primeiro', state: { nome: 'Ana' } }, 'memorial-sess-9');
    else if (call === 2) completion(res, { reply: 'Segundo', state: { nome: 'Ana' } }, 'recreated-42');
    else completion(res, { reply: 'Terceiro', state: { nome: 'Ana', cidade: 'Salvador' } }, 'recreated-42');
  });
  t.after(() => mock.close());
  const store = new SqliteSessionStore(':memory:');
  t.after(() => store.close());
  const adapter = new ProfileAtendimentoAdapter({ baseUrl: mock.baseUrl, apiKey: TEST_KEY });
  const service = new AtendimentoService(store, adapter);
  const { session, session_token } = store.createSession();
  // Sessão do memorial usa id próprio; o adapter deriva o id do gateway dele.
  const r1 = await service.chat(session.session_id, session_token, 'oi');
  assert.equal((r1 as any).session_reset, undefined);
  const r2 = await service.chat(session.session_id, session_token, 'continuando');
  assert.equal((r2 as any).session_reset, true);
  await service.chat(session.session_id, session_token, 'sou de Salvador');
  const third = mock.requests[2]!;
  assert.equal(third.headers['x-hermes-session-id'], 'recreated-42');
  assert.equal(third.body.messages.length, 1);
  assert.match(third.body.messages[0].content, /Dados já coletados/);
  assert.match(third.body.messages[0].content, /Ana/);
  assert.match(third.body.messages[0].content, /Contexto do sistema/);
  assert.match(third.body.messages[0].content, /\n\nsou de Salvador$/);
});

test('T3.3 erros: 401 sem retry; 5xx com 1 retry; timeout com 1 retry; conteúdo não-JSON = erro', async (t) => {
  let mode: '401' | 'flaky' | 'slow' | 'badjson' = '401';
  let flakyAttempts = 0;
  const mock = await startMockGateway((_req, res) => {
    if (mode === '401') {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Invalid gateway API key' } }));
    } else if (mode === 'flaky') {
      flakyAttempts += 1;
      if (flakyAttempts === 1) {
        res.writeHead(503, { 'content-type': 'application/json' });
        res.end('{}');
      } else completion(res, { reply: 'ok' });
    } else if (mode === 'slow') {
      setTimeout(() => completion(res, { reply: 'tarde' }), 1500);
    } else {
      completion(res, 'isto não é json');
    }
  });
  t.after(() => mock.close());
  const adapter = new ProfileAtendimentoAdapter({
    baseUrl: mock.baseUrl,
    apiKey: TEST_KEY,
    // Margem larga: sob carga paralela da suíte, 60ms fazia até o 401
    // estourar o timeout e quebrar a contagem de retries (flake).
    readTimeoutMs: 400,
    retryDelayMs: 1,
  });
  await assert.rejects(adapter.respond('oi', { sessionId: 's1' }), AtendimentoGatewayError);
  assert.equal(mock.requests.length, 1);
  mode = 'flaky';
  const ok = await adapter.respond('oi', { sessionId: 's1' });
  assert.deepEqual(ok, { reply: 'ok' });
  assert.equal(mock.requests.length, 3);
  mode = 'slow';
  await assert.rejects(adapter.respond('oi', { sessionId: 's1' }), AtendimentoGatewayError);
  assert.equal(mock.requests.length, 5);
  mode = 'badjson';
  // Conteúdo não-JSON agora tem uma repetição antes de falhar.
  await assert.rejects(
    adapter.respond('oi', { sessionId: 's1' }),
    (e: unknown) => e instanceof AtendimentoGatewayError && e.kind === 'sem_json' && e.attempt === 2,
  );
  assert.equal(mock.requests.length, 7);
});

test('contexto operacional: entrega, mudança, falha e reset sem progresso', async (t) => {
  let fail = false;
  let reset = false;
  let current = 'gateway-1';
  const mock = await startMockGateway((_req, res) => {
    if (fail) { res.writeHead(401); res.end(); return; }
    if (reset) { current = 'gateway-2'; reset = false; }
    completion(res, { reply: 'ok', state: {} }, current);
  });
  t.after(() => mock.close());
  const adapter = new ProfileAtendimentoAdapter({ baseUrl: mock.baseUrl, apiKey: TEST_KEY });
  const ctx = { sessionId: 'session-test', progress: {} };
  const hasTools = (i: number) => mock.requests[i]!.body.messages.some((m: {content: string}) => m.content.includes('Contexto do sistema'));
  fail = true;
  await assert.rejects(adapter.respond('início', ctx), AtendimentoGatewayError);
  fail = false;
  await adapter.respond('início', ctx);
  await adapter.respond('continua', ctx);
  assert.equal(hasTools(0), true);
  assert.equal(hasTools(1), true);
  assert.equal(hasTools(2), false);
  // O estado gravado vai em todo turno com progresso (não só na retomada).
  const estadoEm = (i: number) => mock.requests[i]!.body.messages[0].content.includes('Estado gravado no sistema');
  assert.equal(estadoEm(1), false); // progresso vazio: nada a enviar
  await adapter.respond('continua 2', { ...ctx, progress: { nome: 'Ana' } });
  assert.match(mock.requests[3]!.body.messages[0].content, /Estado gravado no sistema[^]*"nome":"Ana"[^]*\n\ncontinua 2$/);
  await adapter.respond('continua 3', { ...ctx, progress: { nome: 'Ana' } });
  assert.equal(estadoEm(4), true);
  await adapter.respond('confirmado', { ...ctx, receiptId: 'receipt-test' });
  assert.equal(hasTools(5), true);
  await adapter.respond('editado', ctx);
  assert.equal(hasTools(6), true);
  reset = true;
  await adapter.respond('reset', ctx);
  await adapter.respond('após reset', ctx);
  assert.equal(hasTools(8), true);
  await adapter.respond('outra sessão', { sessionId: 'other-session', progress: {} });
  assert.equal(hasTools(9), true);
  assert.match(mock.requests[9]!.body.messages[0].content, /other-session/);
});

test('T3.3 datas: o servidor não deixa o modelo completar o ano de data que o visitante não deu', async (t) => {
  // Gateway que se comporta como o modelo real da conversa de 25/dez: remonta o
  // state a partir do que já recebeu e "arruma" datas com o ano do falecimento.
  let gravado: Record<string, string> = {};
  // Passo 7 real: o texto da resposta também afirma o ano inventado.
  let reply = 'ok';
  const mock = await startMockGateway((req, res) => {
    const texto = req.body.messages[0].content as string;
    const estado = /Estado gravado no sistema, fonte da verdade: (\{.*?\})\./s.exec(texto);
    gravado = estado ? JSON.parse(estado[1]!) : gravado;
    if (/velório na igreja nossa senhora aparecida, dia 21\/12/i.test(texto)) {
      gravado = { ...gravado, velorio: 'Igreja Nossa Senhora Aparecida, 21/12/2026, 8h' };
    } else if (/cemitério são pedro, dia 22\/12/i.test(texto)) {
      gravado = { ...gravado, sepultamento: 'Cemitério São Pedro, 22/12/2026 às 9h' };
      reply = 'O velório será na Igreja em 21/12/2026 e o sepultamento no Cemitério em 22/12/2026, correto?';
    } else if (/velório é dia 21\/12\/2026/i.test(texto)) {
      gravado = { ...gravado, velorio: 'Igreja Nossa Senhora Aparecida, 21/12/2026, 8h' };
    }
    completion(res, { reply, state: { ...gravado } }, req.headers['x-hermes-session-id'] as string);
  });
  t.after(() => mock.close());
  const store = new SqliteSessionStore(':memory:');
  t.after(() => store.close());
  const adapter = new ProfileAtendimentoAdapter({ baseUrl: mock.baseUrl, apiKey: TEST_KEY });
  const service = new AtendimentoService(store, adapter);
  const { session, session_token } = store.createSession();
  const r1 = await service.chat(session.session_id, session_token, 'Velório na Igreja Nossa Senhora Aparecida, dia 21/12');
  assert.equal((r1 as any).state.velorio, 'Igreja Nossa Senhora Aparecida, 21/12, 8h');
  const r2 = await service.chat(session.session_id, session_token, 'Sepultamento no Cemitério São Pedro, dia 22/12');
  // O estado gravado (sem o ano inventado) é o que volta para o agente no turno seguinte.
  // B1 (26/dez/2026): o local continua indo (sem ele o modelo remontaria o campo
 // sem o local), mas o texto vai sanitizado — sem `]`/`[` nem quebra de linha.
  assert.match(mock.requests[1]!.body.messages[0].content, /Estado gravado no sistema[^]*"velorio":"Igreja Nossa Senhora Aparecida, 21\/12, 8h"/);
  assert.deepEqual((r2 as any).state, {
    velorio: 'Igreja Nossa Senhora Aparecida, 21/12, 8h',
    sepultamento: 'Cemitério São Pedro, 22/12 às 9h',
  });
  assert.equal(
    (r2 as any).reply,
    'O velório será na Igreja em 21/12 e o sepultamento no Cemitério em 22/12, correto?',
  );
  // O visitante dá o ano depois: aí o ano fica.
  const r3 = await service.chat(session.session_id, session_token, 'o velório é dia 21/12/2026');
  assert.equal((r3 as any).state.velorio, 'Igreja Nossa Senhora Aparecida, 21/12/2026, 8h');
});

test('T3.3 config: produção exige gateway; dev aceita ausente; parcial aborta', () => {
  assert.throws(
    () => loadConfig({ NODE_ENV: 'production', SESSION_SECRET: 'segredo-de-teste' }),
    (e: unknown) => e instanceof ConfigError && /MEMORIAL_GATEWAY_URL/.test(e.message),
  );
  const prod = loadConfig({
    NODE_ENV: 'production',
    SESSION_SECRET: 'segredo-de-teste',
    MEMORIAL_GATEWAY_URL: 'http://hermes-agent-x:8642',
    MEMORIAL_GATEWAY_API_KEY: TEST_KEY,
  });
  assert.deepEqual(prod.gateway, {
    baseUrl: 'http://hermes-agent-x:8642',
    apiKey: TEST_KEY,
    profile: 'memorial-atendimento',
  });
  const dev = loadConfig({ NODE_ENV: 'development' });
  assert.equal(dev.gateway, undefined);
  assert.throws(
    () => loadConfig({ NODE_ENV: 'development', MEMORIAL_GATEWAY_URL: 'http://x:8642' }),
    (e: unknown) => e instanceof ConfigError && /MEMORIAL_GATEWAY_API_KEY/.test(e.message),
  );
  assert.throws(
    () =>
      loadConfig({
        NODE_ENV: 'development',
        MEMORIAL_GATEWAY_URL: 'ftp://x',
        MEMORIAL_GATEWAY_API_KEY: TEST_KEY,
      }),
    (e: unknown) => e instanceof ConfigError && /MEMORIAL_GATEWAY_URL/.test(e.message),
  );
});
