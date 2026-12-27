import test, { type TestContext } from 'node:test';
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

// --- B1 do parecer do PR #22: velório e sepultamento casavam só pela data ------
//
// A data das duas cerimônias costuma ser a mesma. A inferência aceitava o
// valor novo quando a PRIMEIRA data do valor gravado aparecia em qualquer
// lugar da fala — o visitante falava do velório e o sepultamento era trocado
// pelo que o agente remontou.

const CERIMONIAS_DIA_12 = {
  nome: 'Maria Aparecida de Souza',
  nascimento: '15/05/1950',
  falecimento: '10/01/2026',
  cidade: 'Campinas',
  velorio: 'dia 12/01 na Capela Sao Jose, as 14h',
  sepultamento: 'dia 12/01 no Cemiterio da Paz, as 16h',
};

/** Dois turnos: guarda as cerimônias, fala só do velório, e confere o que ficou gravado. */
async function turnoFalandoDoVelorio(t: TestContext, fala: string) {
  const sepNovo = 'dia 12/01 no Cemiterio da Saudade, as 16h';
  const agente = { ...CERIMONIAS_DIA_12, sepultamento: sepNovo };
  const h = await startScriptedGateway([
    JSON.stringify({ reply: 'Registrado.', state: CERIMONIAS_DIA_12 }),
    JSON.stringify({ reply: 'Registrado o velório.', state: agente }),
  ]);
  t.after(() => h.close());
  const store = new SqliteSessionStore(':memory:');
  t.after(() => store.close());
  const service = realService(h, store);
  const { session, session_token } = store.createSession();
  await service.chat(session.session_id, session_token, 'dia 12/01 na Capela Sao Jose, as 14h');
  const res = await service.chat(session.session_id, session_token, fala);
  return { res, gravado: store.getChatProgress(session.session_id, session_token) };
}

test('B1: o visitante fala do VELÓRIO e o agente troca o SEPULTAMENTO (mesma data) — sepultamento antigo prevalece', async (t) => {
  const { res, gravado } = await turnoFalandoDoVelorio(t, 'o velorio e dia 12/01 na Capela Sao Jose, as 14h');
  assert.equal(res.state?.sepultamento, CERIMONIAS_DIA_12.sepultamento, 'a fala era do velório: sepultamento não foi corrigido');
  assert.equal(gravado.sepultamento, CERIMONIAS_DIA_12.sepultamento, 'banco guarda o sepultamento antigo');
});

test('B1: por extenso ("o velorio sera dia doze de janeiro") — sepultamento do mesmo dia não é trocado', async (t) => {
  const { res, gravado } = await turnoFalandoDoVelorio(t, 'o velorio sera dia doze de janeiro na Capela Sao Jose, as 14h');
  assert.equal(res.state?.sepultamento, CERIMONIAS_DIA_12.sepultamento);
  assert.equal(gravado.sepultamento, CERIMONIAS_DIA_12.sepultamento);
});

test('B1: no sentido inverso, a fala é do SEPULTAMENTO e o agente troca o VELÓRIO — velório antigo prevalece', async (t) => {
  const velNovo = 'dia 12/01 na Capela Nossa Senhora Aparecida, as 14h';
  const h = await startScriptedGateway([
    JSON.stringify({ reply: 'Registrado.', state: CERIMONIAS_DIA_12 }),
    JSON.stringify({ reply: 'Registrado o sepultamento.', state: { ...CERIMONIAS_DIA_12, velorio: velNovo } }),
  ]);
  t.after(() => h.close());
  const store = new SqliteSessionStore(':memory:');
  t.after(() => store.close());
  const service = realService(h, store);
  const { session, session_token } = store.createSession();
  await service.chat(session.session_id, session_token, 'dia 12/01 na Capela Sao Jose, as 14h');
  const res = await service.chat(session.session_id, session_token, 'o sepultamento e dia 12/01 no Cemiterio da Paz, as 16h');
  assert.equal(res.state?.velorio, CERIMONIAS_DIA_12.velorio, 'a fala era do sepultamento: velório não foi corrigido');
  assert.equal(store.getChatProgress(session.session_id, session_token).velorio, CERIMONIAS_DIA_12.velorio);
});

test('B1 controle: correção legítima do sepultamento ("na verdade o sepultamento e dia 12/01 no Cemiterio da Saudade, as 16h") continua entrando', async (t) => {
  const sepNovo = 'dia 12/01 no Cemiterio da Saudade, as 16h';
  const h = await startScriptedGateway([
    JSON.stringify({ reply: 'Registrado.', state: CERIMONIAS_DIA_12 }),
    JSON.stringify({ reply: 'Corrigido o sepultamento.', state: { ...CERIMONIAS_DIA_12, sepultamento: sepNovo } }),
  ]);
  t.after(() => h.close());
  const store = new SqliteSessionStore(':memory:');
  t.after(() => store.close());
  const service = realService(h, store);
  const { session, session_token } = store.createSession();
  await service.chat(session.session_id, session_token, 'dia 12/01 na Capela Sao Jose, as 14h');
  const res = await service.chat(session.session_id, session_token, 'na verdade o sepultamento e dia 12/01 no Cemiterio da Saudade, as 16h');
  assert.equal(res.state?.sepultamento, sepNovo, 'correção falada de verdade entra');
  assert.equal(store.getChatProgress(session.session_id, session_token).sepultamento, sepNovo);
});

// --- B2 do parecer do PR #22: o sinal de correção tem de estar PERTO do novo ---
//
// A marca de correção valia para a oração inteira ("na real" no início
// desarmava qualquer valor antigo posterior), e sem o antigo na fala bastava o
// valor novo aparecer em qualquer contexto — até o nome de um parente.

/** Dois turnos: primeiro preenche `campo`, depois o visitante fala e o agente propõe `novo`. */
async function turnoComProposta(t: TestContext, campo: string, valorAntigo: string, fala: string, novo: string) {
  const base = { nome: 'Jose Carlos Andrade', nascimento: '12/03/1940', falecimento: '20/12/2024', cidade: 'Sorocaba', [campo]: valorAntigo };
  const h = await startScriptedGateway([
    JSON.stringify({ reply: 'Registrado.', state: base }),
    JSON.stringify({ reply: 'Corrigido.', state: { ...base, [campo]: novo } }),
  ]);
  t.after(() => h.close());
  const store = new SqliteSessionStore(':memory:');
  t.after(() => store.close());
  const service = realService(h, store);
  const { session, session_token } = store.createSession();
  await service.chat(session.session_id, session_token, `Registrar ${campo}`);
  const res = await service.chat(session.session_id, session_token, fala);
  return { res, gravado: store.getChatProgress(session.session_id, session_token) };
}

test('B2 (1): "na real ele morava em Sorocaba mas trabalhava em Campinas" — a marca não desarma o antigo posterior; cidade continua Sorocaba', async (t) => {
  const { res, gravado } = await turnoComProposta(t, 'cidade', 'Sorocaba', 'na real ele morava em Sorocaba mas trabalhava em Campinas', 'Campinas');
  assert.equal(res.state?.cidade, 'Sorocaba', '"na real" era sobre morar em Sorocaba; trabalhar em Campinas não corrige a cidade');
  assert.equal(gravado.cidade, 'Sorocaba');
});

test('B2 (1b): "melhor" sobre outro assunto e negação de outra coisa na mesma oração não desarmam o antigo', async (t) => {
  const melhor = await turnoComProposta(t, 'cidade', 'Sorocaba', 'melhor deixar a mensagem para depois, ele morava em Sorocaba e trabalhava em Campinas', 'Campinas');
  assert.equal(melhor.gravado.cidade, 'Sorocaba', '"melhor" era sobre a mensagem');
  const negacao = await turnoComProposta(t, 'cidade', 'Sorocaba', 'nao sei o horario, mas ele era de Sorocaba e trabalhava em Campinas', 'Campinas');
  assert.equal(negacao.gravado.cidade, 'Sorocaba', '"não sei o horário" não nega a cidade');
});

test('B2 (2): "meu filho Pedro Henrique Andrade vai fazer o discurso" — nome de outra pessoa na fala não troca o nome do falecido', async (t) => {
  const { res, gravado } = await turnoComProposta(t, 'nome', 'Jose Carlos Andrade', 'meu filho Pedro Henrique Andrade vai fazer o discurso', 'Pedro Henrique Andrade');
  assert.equal(res.state?.nome, 'Jose Carlos Andrade', 'o nome citado é do filho, não uma correção');
  assert.equal(gravado.nome, 'Jose Carlos Andrade');
});

test('B2 (2b): "minha mae Maria vai falar" — idem para a mãe', async (t) => {
  const { gravado } = await turnoComProposta(t, 'nome', 'Jose Carlos Andrade', 'minha mae Maria vai falar', 'Maria');
  assert.equal(gravado.nome, 'Jose Carlos Andrade');
});

test('B2 (2c): dado de outra relação sem rótulo do campo ("Somos de Belo Horizonte", "meu filho e de Campinas") não troca a cidade do falecido', async (t) => {
  const somos = await turnoComProposta(t, 'cidade', 'Rio de Janeiro', 'A homenagem e para minha mae, Dona Lucia Alves. Somos de Belo Horizonte.', 'Belo Horizonte');
  assert.equal(somos.gravado.cidade, 'Rio de Janeiro', '"somos de" fala da família, não corrige a cidade do card');
  const filho = await turnoComProposta(t, 'cidade', 'Sorocaba', 'meu filho mora em Campinas, ele morava em Sorocaba', 'Campinas');
  assert.equal(filho.gravado.cidade, 'Sorocaba');
});

// Os 7 casos legítimos do histórico real do gateway (26/dez/2026), com a fala
// como o visitante escreveu — precisam continuar entrando.
const LEGITIMOS: ReadonlyArray<[string, string, string, string]> = [
  ['cidade', 'Rio de Janeiro', 'Niterói', 'Me corrija, por favor: a cidade é Niterói, não Rio de Janeiro.'],
  ['cidade', 'Belo Horizonte', 'Niterói', 'Desculpa, eu errei: a cidade é Niterói, não Belo Horizonte. Corrige o cadastro, por favor.'],
  ['cidade', 'Salvador', 'Recife', 'Muda a cidade para Recife.'],
  ['cidade', 'Recife', 'Porto Alegre', 'Para a homenagem da minha mãe, Dona Lúcia Alves: cidade Porto Alegre.'],
  ['cidade', 'Porto Alegre', 'Curitiba', 'Atualize o cadastro: a cidade correta é Curitiba.'],
  ['nascimento', '12/03/1940', '15/03/1940', 'Corrigindo: na verdade o nascimento foi em 15/03/1940'],
  ['cidade', 'Sorocaba', 'Campinas', 'Na verdade a cidade e Campinas'],
];

for (const [campo, antigo, novo, fala] of LEGITIMOS) {
  test(`histórico real: "${fala.slice(0, 60)}" — ${campo} → ${novo} entra`, async (t) => {
    const { res, gravado } = await turnoComProposta(t, campo, antigo, fala, novo);
    assert.equal(res.state?.[campo as 'cidade'], novo);
    assert.equal(gravado[campo as 'cidade'], novo);
  });
}

test('histórico real: "O velório será na Capela do Planalto, 21/12/2026, das 8h às 18h." troca o local do velório', async (t) => {
  const { res, gravado } = await turnoComProposta(
    t, 'velorio', 'Igreja Nossa Senhora Aparecida, dia 21/12',
    'O velório será na Capela do Planalto, 21/12/2026, das 8h às 18h.',
    'Capela do Planalto, 21/12/2026, das 8h às 18h',
  );
  assert.equal(res.state?.velorio, 'Capela do Planalto, 21/12/2026, das 8h às 18h');
  assert.equal(gravado.velorio, 'Capela do Planalto, 21/12/2026, das 8h às 18h');
});

test('correção espontânea com o antigo negado antes do novo ("Nao e Sorocaba, e Campinas") e depois ("A cidade e Campinas, nao Sorocaba") continuam entrando', async (t) => {
  const antes = await turnoComProposta(t, 'cidade', 'Sorocaba', 'Nao e Sorocaba, e Campinas', 'Campinas');
  assert.equal(antes.gravado.cidade, 'Campinas');
  const depois = await turnoComProposta(t, 'cidade', 'Sorocaba', 'Ele morava em Campinas, nao em Sorocaba', 'Campinas');
  assert.equal(depois.gravado.cidade, 'Campinas', 'antigo negado logo depois do novo');
});

// --- B3 do parecer do PR #22: acento ------------------------------------------------
//
// Visitante digita sem acento com frequência. Banco com "São Paulo" e fala
// "Sao Paulo" não eram vistos como o mesmo valor: o antigo não era reconhecido
// como afirmado e a cidade era trocada; e a correção dita sem acento não entrava.

const LEGITIMOS_SEM_ACENTO: ReadonlyArray<[string, string, string, string]> = [
  ['cidade', 'São Paulo', 'São Carlos', 'na verdade a cidade e Sao Carlos, nao Sao Paulo'],
  ['cidade', 'Ribeirão Preto', 'São José dos Campos', 'Corrigindo: a cidade e Sao Jose dos Campos'],
  ['nascimento', '15/03/1940', '22/06/1940', 'na verdade ele nasceu em vinte e dois de junho de 1940'],
  ['velorio', 'dia 12/01 na Capela São José, às 14h', 'dia 12/01 na Capela Nossa Senhora Aparecida, às 14h', 'o velorio e dia 12/01 na Capela Nossa Senhora Aparecida, as 14h'],
];

for (const [campo, antigo, novo, fala] of LEGITIMOS_SEM_ACENTO) {
  test(`B3/N1 sem acento: "${fala.slice(0, 64)}" — ${campo} → ${novo} entra`, async (t) => {
    const { res, gravado } = await turnoComProposta(t, campo, antigo, fala, novo);
    assert.equal(res.state?.[campo as 'cidade'], novo, 'fala sem acento casa com o valor gravado com acento');
    assert.equal(gravado[campo as 'cidade'], novo);
  });
}

test('B3: banco "São Paulo", fala sem acento AFIRMANDO o antigo ("ele morou a vida toda em Sao Paulo, a familia e de Campinas") — antigo prevalece', async (t) => {
  const { res, gravado } = await turnoComProposta(t, 'cidade', 'São Paulo', 'ele morou a vida toda em Sao Paulo, a familia e de Campinas', 'Campinas');
  assert.equal(res.state?.cidade, 'São Paulo', 'o antigo está afirmado (só falta o acento): não é correção');
  assert.equal(gravado.cidade, 'São Paulo');
});

test('B3: acento no outro sentido — banco sem acento ("Cemiterio da Paz"), fala com acento ("Cemitério da Paz") afirmado — sepultamento prevalece', async (t) => {
  const { gravado } = await turnoComProposta(t, 'sepultamento', 'dia 12/01 no Cemiterio da Paz, as 16h', 'o sepultamento e dia 12/01 no Cemitério da Paz, às 16h, na Capela São José', 'dia 12/01 no Cemitério da Paz, as 16h');
  assert.equal(gravado.sepultamento, 'dia 12/01 no Cemiterio da Paz, as 16h', 'mesma grafia salvo o acento: valor antigo fica');
});

// --- N1 do parecer do PR #22: falsos negativos que dá para cobrir ---------------

test('N1: data ISO ("1940-06-22") dita pelo visitante vale como a data 22/06/1940', async (t) => {
  const { res, gravado } = await turnoComProposta(t, 'nascimento', '15/03/1940', 'na verdade ele nasceu em 1940-06-22', '22/06/1940');
  assert.equal(res.state?.nascimento, '22/06/1940');
  assert.equal(gravado.nascimento, '22/06/1940');
});

test('N1: ordinal ("1º de maio") e abreviatura ("Av. Brasil" vs "Avenida Brasil") casam nos dois sentidos', async (t) => {
  const ordinal = await turnoComProposta(t, 'velorio', 'dia 1º de maio na Capela A', 'na verdade o velorio e dia 1 de maio na Capela B', 'dia 1 de maio na Capela B');
  assert.equal(ordinal.gravado.velorio, 'dia 1 de maio na Capela B', 'gravação com º casa com a fala sem º');
  const abreviado = await turnoComProposta(t, 'velorio', 'Avenida Brasil, as 14h', 'na verdade o velorio e na Av. Brasil, as 14h', 'Av. Brasil, as 14h');
  assert.equal(abreviado.gravado.velorio, 'Av. Brasil, as 14h', 'abreviatura na fala casa com o nome aberto');
});

test('N1: fala com acento e gravação sem acento no velório/sepultamento (texto novo com acento) — a correção entra', async (t) => {
  const { gravado } = await turnoComProposta(t, 'sepultamento', 'dia 12/01 no Cemiterio da Paz, as 16h', 'na verdade o sepultamento e dia 12/01 no Cemitério da Saudade, às 16h', 'dia 12/01 no Cemitério da Saudade, às 16h');
  assert.equal(gravado.sepultamento, 'dia 12/01 no Cemitério da Saudade, às 16h');
});
