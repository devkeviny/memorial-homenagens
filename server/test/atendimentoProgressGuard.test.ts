import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { AtendimentoService, CHAT_RETRY_ASK, CORRECT_DROPPED_NOTICE } from '../src/services/atendimentoService.js';
import { applyStateWithGuard, parseCorrectField } from '../src/services/chatProgressGuard.js';
import { extractAgentEnvelope } from '../src/services/agentEnvelope.js';
import { ProfileAtendimentoAdapter } from '../src/adapters/profileAtendimento.js';
import { SqliteSessionStore } from '../src/store/sqliteStore.js';
import { MemoryVoiceCatalog } from '../src/catalog/voiceCatalog.js';
import { createMemorialRuntime, createMemorialServer } from '../src/app.js';
import type { SafeLogEntry } from '../src/http/safeLog.js';
import type { CardData } from '../src/types.js';

const baseData: CardData = {
  nome: 'Ana',
  nascimento: '01/01/1950',
  falecimento: '01/01/2020',
  cidade: 'Salvador',
  velorio: 'Sala 1 da Capela Municipal, 21/12 às 8h',
  sepultamento: 'Cemitério Parque da Paz, 22/12 às 9h',
  mensagem: 'Saudades',
  voz: 'voz-solene-feminina',
  voice_profile_id: 'voz-solene-feminina',
  voice_revision: 1,
  engine: 'omnivoice',
};

/**
 * Guarda do progresso do atendimento + ajustes de acolhimento e log
 * (26/dez/2026), ressalvas do parecer do PR #17 (§3, §6 e §10).
 */

const TEST_KEY = 'test-gateway-key-0123456789abcdef';

async function startMockGateway(handler: (res: ServerResponse, call: number) => void) {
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

/**
 * Daqui para baixo (B1 do parecer do PR #20) o caminho é o de produção:
 * gateway falso → `ProfileAtendimentoAdapter` real (porta estrita de
 * `agentEnvelope.ts`) → `AtendimentoService`. O mock de `AtendimentoPort`
 * pula o adapter e por isso não viu o `correct` ser rejeitado.
 */
async function startScriptedGateway(script: string[]) {
  const queue = [...script];
  return startMockGateway((res) => completion(res, queue.shift() ?? script[script.length - 1]!));
}

type GatewayHarness = Awaited<ReturnType<typeof startMockGateway>>;

function realService(h: GatewayHarness, store: SqliteSessionStore): AtendimentoService {
  const adapter = new ProfileAtendimentoAdapter({
    baseUrl: h.baseUrl,
    apiKey: TEST_KEY,
    retryDelayMs: 1,
    logger: (entry) => h.logs.push(entry),
  });
  return new AtendimentoService(store, adapter, undefined, { logger: (entry) => h.logs.push(entry) });
}

const ANOTOU_SALVADOR = JSON.stringify({ reply: 'Anotei Salvador.', state: { cidade: 'Salvador' } });

test('correct (porta real): `correct: ["cidade"]` pelo adapter real corrige o campo e não cai no acolhimento', async (t) => {
  const h = await startScriptedGateway([
    ANOTOU_SALVADOR,
    JSON.stringify({ reply: 'Corrigi para Rio de Janeiro.', state: { cidade: 'Rio de Janeiro' }, correct: ['cidade'] }),
  ]);
  t.after(() => h.close());
  const store = new SqliteSessionStore(':memory:');
  t.after(() => store.close());
  const service = realService(h, store);
  const { session, session_token } = store.createSession();

  await service.chat(session.session_id, session_token, 'A cidade é Salvador');
  const mark = h.logs.length;
  const res = await service.chat(session.session_id, session_token, 'Na verdade a cidade é Rio de Janeiro');

  assert.equal(res.reply, 'Corrigi para Rio de Janeiro.');
  assert.equal(res.state?.cidade, 'Rio de Janeiro');
  assert.equal(store.getChatProgress(session.session_id, session_token).cidade, 'Rio de Janeiro');
  assert.equal(h.count(), 2, 'uma chamada por turno: `correct` não é campo_invalido');
  assert.equal(res.correct_notice, undefined, 'correção aplicada: nenhum aviso de descarte');
  assert.deepEqual(h.logs.slice(mark), [
    { event: 'atendimento.progress_guard', phase: 'chat', fields: 0, corrected: 1 },
  ]);
});

test('correct (porta real): malformado é descartado com `correct_dropped` no log (sem o valor) e aviso em campo separado', async (t) => {
  const casos: Array<[string, unknown, 'nao_lista' | 'nome_desconhecido']> = [
    ['string', 'cidade', 'nao_lista'],
    ['número', 42, 'nao_lista'],
    ['objeto', { cidade: true }, 'nao_lista'],
    ['nulo', null, 'nao_lista'],
    ['campo inexistente', ['inexistente'], 'nome_desconhecido'],
  ];
  const respostas: string[] = [];
  for (const [, raw] of casos) {
    respostas.push(ANOTOU_SALVADOR, JSON.stringify({ reply: 'Corrigi a cidade.', state: { cidade: 'Fortaleza' }, correct: raw }));
  }
  const h = await startScriptedGateway(respostas);
  t.after(() => h.close());
  const store = new SqliteSessionStore(':memory:');
  t.after(() => store.close());
  const service = realService(h, store);

  for (const [index, [nome, , razao]] of casos.entries()) {
    const { session, session_token } = store.createSession();
    await service.chat(session.session_id, session_token, 'A cidade é Salvador');
    const mark = h.logs.length;
    const res = await service.chat(session.session_id, session_token, 'Na verdade a cidade é Fortaleza');

    // 26/dez/2026 (t_fe73412f): com `correct` malformado, a correção FALADA
    // pelo visitante continua valendo — erro de formato do agente não recusa
    // um pedido legítimo. O descarte segue no log (sem o valor); o aviso de
    // "nada mudou" não aparece porque a correção entrou.
    assert.equal(res.reply, 'Corrigi a cidade.', `${nome}: o reply do agente segue (sem acolhimento)`);
    assert.equal(res.correct_notice, undefined, `${nome}: correção pedida aplicada — sem aviso`);
    assert.equal(res.state?.cidade, 'Fortaleza', `${nome}: valor novo entra (pedido do visitante)`);
    assert.equal(store.getChatProgress(session.session_id, session_token).cidade, 'Fortaleza', nome);
    assert.deepEqual(h.logs.slice(mark), [
      { event: 'atendimento.correct_dropped', phase: 'chat', reason: razao },
      { event: 'atendimento.progress_guard', phase: 'chat', fields: 0, corrected: 1 },
    ], `${nome}: descarte registrado com rótulo fechado, sem o valor do campo`);
    const registro = JSON.stringify(h.logs.slice(mark));
    assert.equal(registro.includes('Fortaleza'), false, `${nome}: o valor do campo não vai para o log`);
    assert.equal(registro.includes('Salvador'), false, `${nome}: nem o valor antigo`);
    assert.equal(registro.includes('inexistente'), false, `${nome}: nem o nome inválido mandado pelo agente`);
  }
});

test('correct (porta real): correção parcial válida (`cidade` + nome inválido) aplica o campo e só registra o descarte', async (t) => {
  const h = await startScriptedGateway([
    ANOTOU_SALVADOR,
    JSON.stringify({ reply: 'Corrigi a cidade.', state: { cidade: 'Rio de Janeiro' }, correct: ['cidade', 'musica'] }),
  ]);
  t.after(() => h.close());
  const store = new SqliteSessionStore(':memory:');
  t.after(() => store.close());
  const service = realService(h, store);
  const { session, session_token } = store.createSession();

  await service.chat(session.session_id, session_token, 'A cidade é Salvador');
  const mark = h.logs.length;
  const res = await service.chat(session.session_id, session_token, 'Na verdade a cidade é Rio de Janeiro');

  assert.equal(res.state?.cidade, 'Rio de Janeiro', 'a correção pedida de fato entrou');
  assert.equal(res.correct_notice, undefined, 'nada ficou por aplicar: sem aviso de descarte');
  assert.deepEqual(h.logs.slice(mark), [
    { event: 'atendimento.correct_dropped', phase: 'chat', reason: 'nome_desconhecido' },
    { event: 'atendimento.progress_guard', phase: 'chat', fields: 0, corrected: 1 },
  ]);
});

test('correct (porta real): `correct: []` é contrato válido; sem sinal de correção o valor antigo prevalece', async (t) => {
  const h = await startScriptedGateway([
    ANOTOU_SALVADOR,
    JSON.stringify({ reply: 'Anotei a capela.', state: { cidade: 'Fortaleza', velorio: 'Capela Central, 8h' }, correct: [] }),
  ]);
  t.after(() => h.close());
  const store = new SqliteSessionStore(':memory:');
  t.after(() => store.close());
  const service = realService(h, store);
  const { session, session_token } = store.createSession();

  await service.chat(session.session_id, session_token, 'A cidade é Salvador');
  const mark = h.logs.length;
  const res = await service.chat(session.session_id, session_token, 'O velório será na Capela Central');

  assert.equal(res.reply, 'Anotei a capela.');
  assert.equal(res.state?.cidade, 'Salvador');
  assert.equal(res.state?.velorio, 'Capela Central, 8h');
  assert.equal(h.count(), 2);
  assert.deepEqual(h.logs.slice(mark), [
    { event: 'atendimento.progress_guard', phase: 'chat', fields: 1, corrected: 0 },
  ]);
});

test('correct (porta real): `correct` malformado não derruba o turno — reply do agente segue, o descarte não passa em silêncio e a correção falada entra', async (t) => {
  // `[]` é contrato válido (lista vazia = nenhuma correção): não há sinal
  // descartado, logo não há `correct_dropped` nem aviso. Todo o resto é sinal
  // que cai fora: registro no log e nota para o visitante.
  const casos: Array<[string, unknown, ('nao_lista' | 'nome_desconhecido') | null]> = [
    ['string', 'cidade', 'nao_lista'],
    ['número', 42, 'nao_lista'],
    ['lista vazia', [], null],
    ['campo inexistente', ['inexistente'], 'nome_desconhecido'],
    ['nulo', null, 'nao_lista'],
    ['objeto', { cidade: true }, 'nao_lista'],
  ];
  const respostas: string[] = [];
  for (const [, raw] of casos) {
    respostas.push(ANOTOU_SALVADOR, JSON.stringify({ reply: 'Corrigi a cidade.', state: { cidade: 'Fortaleza' }, correct: raw }));
  }
  const h = await startScriptedGateway(respostas);
  t.after(() => h.close());
  const store = new SqliteSessionStore(':memory:');
  t.after(() => store.close());
  const service = realService(h, store);

  for (const [index, [nome, , razao]] of casos.entries()) {
    const { session, session_token } = store.createSession();
    await service.chat(session.session_id, session_token, 'A cidade é Salvador');
    const mark = h.logs.length;
    const calls = h.count();
    const res = await service.chat(session.session_id, session_token, 'Na verdade a cidade é Fortaleza');

    assert.equal(extractAgentEnvelope(respostas[index * 2 + 1]!)?.format, 'ok', `${nome}: contrato nas duas portas`);
    assert.equal(res.reply, 'Corrigi a cidade.', `${nome}: o reply do agente segue (sem acolhimento)`);
    // Correção falada: o visitante disse "Fortaleza", o valor entra mesmo com
    // o sinal malformado (26/dez/2026, t_fe73412f).
    assert.equal(res.state?.cidade, 'Fortaleza', `${nome}: valor novo entra (pedido do visitante)`);
    assert.equal(store.getChatProgress(session.session_id, session_token).cidade, 'Fortaleza', nome);
    assert.equal(h.count(), calls + 1, `${nome}: uma chamada só, sem repetição`);
    assert.equal(
      res.correct_notice,
      undefined,
      `${nome}: correção pedida aplicada — sem aviso de descarte`,
    );
    assert.deepEqual(h.logs.slice(mark), [
      ...(razao ? [{ event: 'atendimento.correct_dropped', phase: 'chat', reason: razao }] : []),
      { event: 'atendimento.progress_guard', phase: 'chat', fields: 0, corrected: 1 },
    ], `${nome}: guarda registrada (e o descarte, quando há), sem envelope nem fallback`);
  }
});

test('correct (porta real): sinal malformado E valor novo ausente da fala — valor antigo prevalece e o aviso de descarte aparece', async (t) => {
  // Cobertura do PR #21 continua valendo onde ela nasceu: o agente troca a
  // cidade sem que o visitante tenha pedido. A inferência da correção falada
  // (26/dez/2026) só aceita valor que o VISITANTE disse neste turno.
  const h = await startScriptedGateway([
    ANOTOU_SALVADOR,
    JSON.stringify({ reply: 'Corrigi a cidade.', state: { cidade: 'Fortaleza' }, correct: 'cidade' }),
  ]);
  t.after(() => h.close());
  const store = new SqliteSessionStore(':memory:');
  t.after(() => store.close());
  const service = realService(h, store);
  const { session, session_token } = store.createSession();

  await service.chat(session.session_id, session_token, 'A cidade é Salvador');
  const mark = h.logs.length;
  const res = await service.chat(session.session_id, session_token, 'O velório será na Capela Central');

  assert.equal(res.reply, 'Corrigi a cidade.', 'reply do agente segue');
  assert.equal(res.state?.cidade, 'Salvador', 'valor antigo prevalece: o visitante não pediu Fortaleza');
  assert.equal(store.getChatProgress(session.session_id, session_token).cidade, 'Salvador');
  assert.equal(res.correct_notice, CORRECT_DROPPED_NOTICE, 'aviso em campo separado');
  assert.deepEqual(h.logs.slice(mark), [
    { event: 'atendimento.correct_dropped', phase: 'chat', reason: 'nao_lista' },
    { event: 'atendimento.progress_guard', phase: 'chat', fields: 1, corrected: 0 },
  ]);
});

test('guarda: cidade salva (Salvador) não é sobrescrita por Rio de Janeiro da segunda tentativa; antigo prevalece e registra no log', async (t) => {
  const store = new SqliteSessionStore(':memory:');
  t.after(() => store.close());
  const logs: SafeLogEntry[] = [];
  const { session, session_token } = store.createSession();

  // Turno 1: visitante informa Salvador e o progresso fica salvo.
  const primeiro = new AtendimentoService(store, {
    respond: async () => ({ reply: 'Anotei Salvador.', state: { cidade: 'Salvador' } }),
  });
  await primeiro.chat(session.session_id, session_token, 'A cerimônia será em Salvador');
  assert.equal(store.getChatProgress(session.session_id, session_token).cidade, 'Salvador');

  // Turno 2: visitante fala de outro assunto, mas a segunda tentativa do agente
  // devolve `cidade: 'Rio de Janeiro'` sem sinal de correção (`correct`).
  const segundo = new AtendimentoService(
    store,
    {
      respond: async () => ({
        reply: 'Obrigado, anotei a data.',
        state: { cidade: 'Rio de Janeiro', velorio: 'Capela Central, 8h' },
      }),
    },
    undefined,
    { logger: (entry) => logs.push(entry) },
  );
  const res = await segundo.chat(session.session_id, session_token, 'O velório será na Capela Central');

  // Salvador prevalece; campo novo (`velorio`) entra normalmente.
  const salvo = store.getChatProgress(session.session_id, session_token);
  assert.equal(salvo.cidade, 'Salvador');
  assert.equal(salvo.velorio, 'Capela Central, 8h');
  assert.equal(res.state?.cidade, 'Salvador');
  assert.equal(res.state?.velorio, 'Capela Central, 8h');

  // Fato vai para o log estruturado sem vazar valores da conversa.
  assert.deepEqual(logs, [
    { event: 'atendimento.progress_guard', phase: 'chat', fields: 1, corrected: 0 },
  ]);
  const serialized = JSON.stringify(logs);
  assert.equal(serialized.includes('Salvador'), false);
  assert.equal(serialized.includes('Rio de Janeiro'), false);
});

test('guarda: quando o visitante pede correção (`correct`), o campo é atualizado e contado no log', async (t) => {
  const store = new SqliteSessionStore(':memory:');
  t.after(() => store.close());
  const logs: SafeLogEntry[] = [];
  const { session, session_token } = store.createSession();

  const seed = new AtendimentoService(store, {
    respond: async () => ({ reply: 'Anotei Salvador.', state: { cidade: 'Salvador' } }),
  });
  await seed.chat(session.session_id, session_token, 'Moro em Salvador');

  const correcao = new AtendimentoService(
    store,
    {
      respond: async () => ({
        reply: 'Corrigi para Rio de Janeiro.',
        state: { cidade: 'Rio de Janeiro' },
        correct: ['cidade'],
      }),
    },
    undefined,
    { logger: (entry) => logs.push(entry) },
  );
  const res = await correcao.chat(session.session_id, session_token, 'Na verdade a cidade é Rio de Janeiro');

  assert.equal(res.state?.cidade, 'Rio de Janeiro');
  assert.equal(store.getChatProgress(session.session_id, session_token).cidade, 'Rio de Janeiro');
  assert.deepEqual(logs, [
    { event: 'atendimento.progress_guard', phase: 'chat', fields: 0, corrected: 1 },
  ]);
});

test('guarda: campo novo, mesmo valor e `correct` inválido não derrubam nem geram ruído', () => {
  const same = applyStateWithGuard({ cidade: 'Salvador' }, { cidade: 'Salvador', nome: 'Maria' }, []);
  assert.deepEqual(same.progress, { cidade: 'Salvador', nome: 'Maria' });
  assert.deepEqual(same.kept, []);
  assert.deepEqual(same.corrected, []);

  // `correct` com nome fora da lista fechada (ex.: `musica`, `__proto__`) é ignorado.
  assert.deepEqual(parseCorrectField(['cidade', 'musica', '__proto__', 42, null]), ['cidade']);
  assert.deepEqual(parseCorrectField('cidade'), []);
  assert.deepEqual(parseCorrectField(null), []);

  // Tentativa de apagar campo já preenchido com string vazia também é ignorada.
  const blank = applyStateWithGuard({ cidade: 'Salvador' }, { cidade: '   ' }, ['cidade']);
  assert.deepEqual(blank.progress, { cidade: 'Salvador' });
});

test('acolhimento: texto de repetição serve para voz e texto (não diz "ouvir" nem "escrever")', () => {
  assert.equal(/ouvir/i.test(CHAT_RETRY_ASK), false, 'não deve presumir voz ("ouvir")');
  assert.equal(/escrever|digitar/i.test(CHAT_RETRY_ASK), false, 'não deve presumir texto ("escrever")');
  assert.match(CHAT_RETRY_ASK, /repetir/i);
});

test('envelope: log `atendimento.envelope` carrega `phase: opening` na abertura e `phase: chat` no turno', async (t) => {
  const h = await startMockGateway((res) => completion(res, 'texto solto sem json'));
  t.after(() => h.close());
  const store = new SqliteSessionStore(':memory:');
  t.after(() => store.close());
  const adapter = new ProfileAtendimentoAdapter({
    baseUrl: h.baseUrl,
    apiKey: TEST_KEY,
    retryDelayMs: 1,
    logger: (entry) => h.logs.push(entry),
  });
  const service = new AtendimentoService(store, adapter, undefined, {
    logger: (entry) => h.logs.push(entry),
  });
  const { session, session_token } = store.createSession();

  await service.opening(session.session_id, session_token);
  await service.chat(session.session_id, session_token, 'Oi');

  const envelopeLogs = h.logs.filter((e) => e.event === 'atendimento.envelope');
  assert.equal(envelopeLogs.length, 4, '2 tentativas na abertura + 2 no turno');
  assert.deepEqual(envelopeLogs.map((e) => e.phase), ['opening', 'opening', 'chat', 'chat']);
});

test('http.error: registra o status real (409 do conflito de versão), não 500 fixo', async (t) => {
  const lines: string[] = [];
  const runtime = createMemorialRuntime({
    logger: (line) => lines.push(line),
    catalog: new MemoryVoiceCatalog([{
      voice_profile_id: 'voz-solene-feminina',
      label: 'Voz solene feminina',
      voice_revision: 1,
      engine: 'omnivoice',
      status: 'homologado',
    }]),
  });
  const server = createMemorialServer(runtime);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    runtime.close();
  });
  const address = server.address() as { port: number };
  const base = `http://127.0.0.1:${address.port}`;

  const created = await fetch(`${base}/api/memorial/sessions`, { method: 'POST' }).then((r) => r.json()) as {
    session_id: string;
    session_token: string;
  };
  // Grava uma vez (v0 → v1) e repete com a versão velha (v0): conflito → 409.
  const put = () =>
    fetch(`${base}/api/memorial/sessions/${created.session_id}/data`, {
      method: 'PATCH',
      headers: { authorization: `Bearer ${created.session_token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ data: baseData, data_version: 0 }),
    });
  const first = await put();
  assert.equal(first.status, 200);
  const conflict = await put();
  assert.equal(conflict.status, 409);
  const logged = lines.map((l) => JSON.parse(l)).filter((e) => e.event === 'http.error');
  assert.equal(logged.length, 1);
  assert.equal(logged[0].status, 409, 'o log carrega o status que o cliente recebeu');
  assert.equal(logged[0].route, '/api/memorial/sessions/:id/data');
});
