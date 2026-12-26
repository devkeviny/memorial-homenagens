import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { AtendimentoService } from '../src/services/atendimentoService.js';
import { ProfileAtendimentoAdapter } from '../src/adapters/profileAtendimento.js';
import { SqliteSessionStore } from '../src/store/sqliteStore.js';
import type { SafeLogEntry } from '../src/http/safeLog.js';

/**
 * Correção FALADA pelo visitante (26/dez/2026, achados da prova em produção
 * depois do PR #21 - cartões t_c22ba1c5 / t_fe73412f).
 *
 * Nas duas conversas reais o agente respondeu "Fica registrado: de
 * **Campinas**" / "Atualizei o **nascimento** para **15/03/1940**", o `state`
 * dele trazia o valor novo - e o envelope NÃO trazia `correct`. O guard de
 * progresso (#17/#20) mantém campo já preenchido sem `correct`, então o
 * visitante lia "corrigi" com o valor antigo no card e no banco. `correct`
 * não foi descartado (não houve `correct_dropped`): ele simplesmente nunca
 * chegou, porque o contrato do perfil não o exige e a instrução por turno
 * ("altere um deles só se o visitante corrigi-lo nesta mensagem") não pede
 * o sinal.
 *
 * Aqui o caminho é o de produção: gateway falso -> `ProfileAtendimentoAdapter`
 * real -> `AtendimentoService` -> store SQLite real.
 */

const TEST_KEY = 'test-gateway-key-0123456789abcdef';

async function startScriptedGateway(script: string[]) {
  const queue = [...script];
  const logs: SafeLogEntry[] = [];
  const requests: string[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      requests.push(Buffer.concat(chunks).toString('utf8'));
      const content = queue.shift() ?? '{}';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('address');
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    logs,
    requests,
    close: () => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}

type Harness = Awaited<ReturnType<typeof startScriptedGateway>>;

function realService(h: Harness, store: SqliteSessionStore): AtendimentoService {
  const adapter = new ProfileAtendimentoAdapter({
    baseUrl: h.baseUrl,
    apiKey: TEST_KEY,
    retryDelayMs: 1,
    logger: (entry) => h.logs.push(entry),
  });
  return new AtendimentoService(store, adapter, undefined, { logger: (entry) => h.logs.push(entry) });
}

/** Estado do que o agente devolveu em produção (nomes trocados). */
const APOS_CIDADE = {
  nome: 'Maria Aparecida de Souza',
  nascimento: '15/05/1950',
  falecimento: '10/01/2026',
  cidade: 'Sorocaba',
};

const COMPLETO_CAMPINAS = {
  ...APOS_CIDADE,
  cidade: 'Campinas',
  velorio: 'dia 12/01 na Capela Sao Jose, as 14h',
  sepultamento: 'dia 12/01 no Cemiterio da Saudade, as 16h',
  mensagem: 'Teve 75 anos, foi enfermeira, amava plantas e os netos',
  voz: 'voz-solene-feminina',
};

test('correção falada (cidade): "Na verdade a cidade é Campinas" com state corrigido e SEM `correct` - valor novo em state, no banco e no card', async (t) => {
  const h = await startScriptedGateway([
    JSON.stringify({ reply: 'Que ela descanse em paz. Haverá velório?', state: APOS_CIDADE }),
    JSON.stringify({
      reply: 'Sem problema, agradeço pela correção. Fica registrado: de **Campinas**. Haverá **velório**?',
      state: { ...APOS_CIDADE, cidade: 'Campinas' },
    }),
    JSON.stringify({ reply: 'Registrado o velório.', state: { ...APOS_CIDADE, cidade: 'Campinas', velorio: COMPLETO_CAMPINAS.velorio } }),
    JSON.stringify({ reply: 'Registrado o sepultamento.', state: { ...APOS_CIDADE, cidade: 'Campinas', velorio: COMPLETO_CAMPINAS.velorio, sepultamento: COMPLETO_CAMPINAS.sepultamento } }),
    JSON.stringify({ reply: 'Registrada a mensagem.', state: { ...COMPLETO_CAMPINAS, voz: undefined } }),
    JSON.stringify({ reply: 'Qual voz você prefere?', state: { ...COMPLETO_CAMPINAS, voz: undefined } }),
    JSON.stringify({ reply: 'Tudo pronto para sua conferência.', state: COMPLETO_CAMPINAS }),
  ]);
  t.after(() => h.close());
  const store = new SqliteSessionStore(':memory:');
  t.after(() => store.close());
  const service = realService(h, store);
  const { session, session_token } = store.createSession();

  await service.chat(session.session_id, session_token, 'Faleceu em 10/01/2026. Era da cidade de Sorocaba');
  assert.equal(store.getChatProgress(session.session_id, session_token).cidade, 'Sorocaba');

  const res = await service.chat(session.session_id, session_token, 'Na verdade a cidade é Campinas');

  assert.equal(res.state?.cidade, 'Campinas', 'state da resposta traz o valor corrigido');
  assert.equal(store.getChatProgress(session.session_id, session_token).cidade, 'Campinas', 'banco guarda o valor corrigido');
  assert.equal(res.correct_notice, undefined, 'correção pedida foi aplicada: nenhum aviso de descarte');

  await service.chat(session.session_id, session_token, 'dia 12/01 na Capela Sao Jose, as 14h');
  await service.chat(session.session_id, session_token, 'dia 12/01 no Cemiterio da Saudade, as 16h');
  await service.chat(session.session_id, session_token, 'Teve 75 anos, foi enfermeira, amava plantas e os netos');
  await service.chat(session.session_id, session_token, 'Voz feminina');
  const card = await service.chat(session.session_id, session_token, 'Pode confirmar');

  assert.equal(card.confirmation_card?.data.cidade, 'Campinas', 'card fecha com o valor corrigido');
  assert.equal(store.getSession(session.session_id)?.data?.cidade, 'Campinas', 'banco (card) guarda o valor corrigido');
});

test('correção falada (nascimento): "na verdade o nascimento foi em 15/03/1940" com state corrigido e SEM `correct` - data nova vale em state, no banco e no card', async (t) => {
  const corrigido = { nome: 'Jose Carlos Andrade', nascimento: '15/03/1940' };
  const comFal = { ...corrigido, falecimento: '20/12/2024' };
  const comCid = { ...comFal, cidade: 'Campinas' };
  const comVel = { ...comCid, velorio: 'Capela da Vila Nova, a partir das 14h' };
  const comSep = { ...comVel, sepultamento: 'Cemiterio Memorial, as 16h30' };
  const comMsg = { ...comSep, mensagem: 'Professor dedicado, amava a familia e a musica' };
  const h = await startScriptedGateway([
    JSON.stringify({ reply: 'Registrado o nascimento.', state: { nome: 'Jose Carlos Andrade', nascimento: '12/03/1940' } }),
    JSON.stringify({ reply: 'Obrigado pela correção. Atualizei o **nascimento** para **15/03/1940**.', state: corrigido }),
    JSON.stringify({ reply: 'Registrado o falecimento.', state: comFal }),
    JSON.stringify({ reply: 'Registrada a cidade.', state: comCid }),
    JSON.stringify({ reply: 'Registrado o velório.', state: comVel }),
    JSON.stringify({ reply: 'Registrado o sepultamento.', state: comSep }),
    JSON.stringify({ reply: 'Registrada a mensagem.', state: comMsg }),
    JSON.stringify({ reply: 'Qual voz você prefere?', state: comMsg }),
    JSON.stringify({ reply: 'Tudo pronto.', state: { ...comMsg, voz: 'voz-solene-feminina' } }),
  ]);
  t.after(() => h.close());
  const store = new SqliteSessionStore(':memory:');
  t.after(() => store.close());
  const service = realService(h, store);
  const { session, session_token } = store.createSession();

  await service.chat(session.session_id, session_token, 'Jose Carlos Andrade');
  await service.chat(session.session_id, session_token, 'Nasceu em 12/03/1940');
  assert.equal(store.getChatProgress(session.session_id, session_token).nascimento, '12/03/1940');

  const res = await service.chat(session.session_id, session_token, 'Corrigindo: na verdade o nascimento foi em 15/03/1940');

  assert.equal(res.state?.nascimento, '15/03/1940', 'state da resposta traz a data corrigida');
  assert.equal(store.getChatProgress(session.session_id, session_token).nascimento, '15/03/1940', 'banco guarda a data corrigida');
  assert.equal(res.correct_notice, undefined, 'correção pedida foi aplicada: nenhum aviso de descarte');

  await service.chat(session.session_id, session_token, 'Faleceu dia 20/12/2024');
  await service.chat(session.session_id, session_token, 'Foi em Campinas');
  await service.chat(session.session_id, session_token, 'Capela da Vila Nova, a partir das 14h');
  await service.chat(session.session_id, session_token, 'Cemiterio Memorial, as 16h30');
  await service.chat(session.session_id, session_token, 'Professor dedicado, amava a familia e a musica');
  await service.chat(session.session_id, session_token, 'Voz feminina');
  const card = await service.chat(session.session_id, session_token, 'Pode confirmar');

  assert.equal(card.confirmation_card?.data.nascimento, '15/03/1940', 'card fecha com a data corrigida');
  assert.equal(store.getSession(session.session_id)?.data?.nascimento, '15/03/1940', 'banco (card) guarda a data corrigida');
});

test('correção falada (velório, data de cerimônia): "na verdade o velório é dia 13/01" vale e não é desfeita no turno seguinte', async (t) => {
  const base = { nome: 'Ana', nascimento: '01/01/1950', falecimento: '10/01/2026', cidade: 'Campinas' };
  const vel12 = 'dia 12/01 na Capela Sao Jose, as 14h';
  const vel13 = 'dia 13/01 na Capela Sao Jose, as 14h';
  const h = await startScriptedGateway([
    JSON.stringify({ reply: 'Registrado o velório.', state: { ...base, velorio: vel12 } }),
    JSON.stringify({ reply: 'Corrigido: o velório é dia 13/01 na Capela Sao Jose, as 14h.', state: { ...base, velorio: vel13 } }),
    JSON.stringify({ reply: 'Certo. E o sepultamento?', state: { ...base, cidade: 'Campins', velorio: vel12 } }),
  ]);
  t.after(() => h.close());
  const store = new SqliteSessionStore(':memory:');
  t.after(() => store.close());
  const service = realService(h, store);
  const { session, session_token } = store.createSession();

  await service.chat(session.session_id, session_token, 'dia 12/01 na Capela Sao Jose, as 14h');
  const res = await service.chat(session.session_id, session_token, 'na verdade o velorio e dia 13/01 na Capela Sao Jose, as 14h');

  assert.equal(res.state?.velorio, vel13, 'data da cerimônia corrigida vale');
  assert.equal(store.getChatProgress(session.session_id, session_token).velorio, vel13, 'banco guarda a data corrigida');
  assert.equal(res.correct_notice, undefined);

  const depois = await service.chat(session.session_id, session_token, 'e o sepultamento?');
  assert.equal(depois.state?.velorio, vel13, 'correção anterior não é desfeita sem novo pedido');
  assert.equal(depois.state?.cidade, 'Campinas', 'cidade não é alterada sem pedido');
});

/**
 * Limite da inferência: ela só vale quando o valor NOVO está na fala do
 * visitante. O guard (#17/#20) existe para o agente que troca campo sem
 * pedido — um "rascunho" de retry não pode virar correção.
 */
test('sem correção falada: o agente troca a cidade sozinho (valor novo ausente da fala) — valor antigo prevalece', async (t) => {
  const h = await startScriptedGateway([
    JSON.stringify({ reply: 'Anotado.', state: APOS_CIDADE }),
    JSON.stringify({ reply: 'Certo.', state: { ...APOS_CIDADE, cidade: 'Campinas' } }),
  ]);
  t.after(() => h.close());
  const store = new SqliteSessionStore(':memory:');
  t.after(() => store.close());
  const service = realService(h, store);
  const { session, session_token } = store.createSession();

  await service.chat(session.session_id, session_token, 'Faleceu em 10/01/2026. Era da cidade de Sorocaba');
  const res = await service.chat(session.session_id, session_token, 'Haverá velório?');

  assert.equal(res.state?.cidade, 'Sorocaba', 'valor antigo prevalece: o visitante não pediu Campinas');
  assert.equal(store.getChatProgress(session.session_id, session_token).cidade, 'Sorocaba');
});

test('correção falada com o antigo NEGADO ("Nao e Sorocaba, e Campinas") — o novo entra', async (t) => {
  const h = await startScriptedGateway([
    JSON.stringify({ reply: 'Anotado.', state: APOS_CIDADE }),
    JSON.stringify({ reply: 'Corrigido.', state: { ...APOS_CIDADE, cidade: 'Campinas' } }),
  ]);
  t.after(() => h.close());
  const store = new SqliteSessionStore(':memory:');
  t.after(() => store.close());
  const service = realService(h, store);
  const { session, session_token } = store.createSession();

  await service.chat(session.session_id, session_token, 'Faleceu em 10/01/2026. Era da cidade de Sorocaba');
  const res = await service.chat(session.session_id, session_token, 'Nao e Sorocaba, e Campinas');

  assert.equal(res.state?.cidade, 'Campinas', 'o visitante pediu explicitamente a troca: o novo entra');
  assert.equal(store.getChatProgress(session.session_id, session_token).cidade, 'Campinas');
});

test('sem correção falada: o visitante cita a cidade antiga em outra frase ("morou em Sorocaba") e o agente propõe Campinas — antigo prevalece', async (t) => {
  const h = await startScriptedGateway([
    JSON.stringify({ reply: 'Anotado.', state: APOS_CIDADE }),
    JSON.stringify({ reply: 'Corrigido.', state: { ...APOS_CIDADE, cidade: 'Campinas' } }),
  ]);
  t.after(() => h.close());
  const store = new SqliteSessionStore(':memory:');
  t.after(() => store.close());
  const service = realService(h, store);
  const { session, session_token } = store.createSession();

  await service.chat(session.session_id, session_token, 'Faleceu em 10/01/2026. Era da cidade de Sorocaba');
  const res = await service.chat(session.session_id, session_token, 'Ele morou em Sorocaba a vida toda');

  assert.equal(res.state?.cidade, 'Sorocaba', 'citar a cidade antiga em outra frase não é correção');
  assert.equal(store.getChatProgress(session.session_id, session_token).cidade, 'Sorocaba');
});

test('correção falada com data por extenso ("quinze de marco de 1940") — o novo entra', async (t) => {
  const base = { nome: 'Jose', nascimento: '12/03/1940' };
  const h = await startScriptedGateway([
    JSON.stringify({ reply: 'Anotado.', state: base }),
    JSON.stringify({ reply: 'Corrigido.', state: { ...base, nascimento: '15/03/1940' } }),
  ]);
  t.after(() => h.close());
  const store = new SqliteSessionStore(':memory:');
  t.after(() => store.close());
  const service = realService(h, store);
  const { session, session_token } = store.createSession();

  await service.chat(session.session_id, session_token, 'Nasceu em 12/03/1940');
  const res = await service.chat(session.session_id, session_token, 'na verdade ele nasceu em quinze de marco de 1940');

  assert.equal(res.state?.nascimento, '15/03/1940', 'data dita por extenso casa com a gravada em digitos');
  assert.equal(store.getChatProgress(session.session_id, session_token).nascimento, '15/03/1940');
});

test('correção falada: antigo citado e NEGADO depois do novo ("e Campinas, nao Sorocaba") — o novo entra', async (t) => {
  const h = await startScriptedGateway([
    JSON.stringify({ reply: 'Anotado.', state: APOS_CIDADE }),
    JSON.stringify({ reply: 'Corrigido.', state: { ...APOS_CIDADE, cidade: 'Campinas' } }),
  ]);
  t.after(() => h.close());
  const store = new SqliteSessionStore(':memory:');
  t.after(() => store.close());
  const service = realService(h, store);
  const { session, session_token } = store.createSession();

  await service.chat(session.session_id, session_token, 'Faleceu em 10/01/2026. Era da cidade de Sorocaba');
  const res = await service.chat(session.session_id, session_token, 'A cidade e Campinas, nao Sorocaba');

  assert.equal(res.state?.cidade, 'Campinas');
  assert.equal(store.getChatProgress(session.session_id, session_token).cidade, 'Campinas');
});
