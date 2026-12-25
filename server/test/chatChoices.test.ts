import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { Server } from 'node:http';
import { createMemorialRuntime, createMemorialServer, type MemorialRuntime } from '../src/app.js';
import { CHOICE_LIMITS, parseAgentChoices, parseAgentExample } from '../src/services/chatChoices.js';
import { FIELD_EXAMPLES, HISTORIA_EXAMPLE, MENSAGEM_EXAMPLE, exampleForNextField, missingFields } from '../src/services/chatExamples.js';
import type { AtendimentoPort } from '../src/services/atendimentoService.js';
import { CHAT_CHOICES } from '../src/services/chatGreeting.js';

/**
 * Botões de resposta e exemplos (25/dez/2026, pedido do Kevinny): pergunta
 * fechada a pessoa clica em vez de digitar; pergunta aberta ganha um exemplo
 * discreto. O botão mal formado nunca derruba a resposta do agente.
 */

test('choices válidos: 2 a 4 opções, label curto e message enviada', () => {
  const choices = parseAgentChoices([
    { label: 'Sim, está certo', message: 'Sim, está certo.' },
    { label: 'Quero ajustar', message: 'Quero ajustar os dados.' },
  ]);
  assert.deepEqual(choices, [
    { id: 'c1', label: 'Sim, está certo', message: 'Sim, está certo.' },
    { id: 'c2', label: 'Quero ajustar', message: 'Quero ajustar os dados.' },
  ]);
  const quatro = parseAgentChoices([
    { id: 'rapida', label: 'Rápida', message: 'Prefiro a vinheta rápida.' },
    { id: 'longa', label: 'Mais longa', message: 'Prefiro a vinheta mais longa.' },
    { label: 'Tanto faz', message: 'Tanto faz para mim.' },
    { label: 'Explicar melhor', message: 'Pode me explicar melhor?' },
  ]);
  assert.equal(quatro?.length, 4);
  assert.equal(quatro?.[0]?.id, 'rapida', 'id do agente é aceito quando é slug limpo');
  assert.equal(quatro?.[2]?.id, 'c3', 'sem id, o servidor numera');
});

test('choices inválidos voltam undefined (o turno segue sem botões, nunca cai)', () => {
  const casos: unknown[] = [
    'não é lista',
    null,
    [],
    [{ label: 'Só uma', message: 'Uma opção só.' }], // menos de 2
    [
      { label: 'A', message: 'a' }, { label: 'B', message: 'b' }, { label: 'C', message: 'c' },
      { label: 'D', message: 'd' }, { label: 'E', message: 'e' },
    ], // mais de 4
    [{ label: 'Ok', message: 'ok' }, 'texto solto'], // item que não é objeto
    [{ label: '', message: 'sem rótulo' }, { label: 'B', message: 'b' }], // rótulo vazio
    [{ label: 'Ok', message: '' }, { label: 'B', message: 'b' }], // mensagem vazia
    [{ label: 'x'.repeat(CHOICE_LIMITS.labelMax + 1), message: 'b' }, { label: 'B', message: 'b' }], // rótulo longo
    [{ label: 'Ok', message: 'm'.repeat(CHOICE_LIMITS.messageMax + 1) }, { label: 'B', message: 'b' }], // mensagem longa
    [{ label: '<b>Sim</b>', message: 'Sim' }, { label: 'Não', message: 'Não' }], // HTML
    [{ label: 'Sim', message: 'Sim <script>x</script>' }, { label: 'Não', message: 'Não' }], // HTML na mensagem
    [{ label: 'Sim', message: 'sim' }, { label: 'sim', message: 'sim de novo' }], // rótulos repetidos
    [{ label: 'Sim' }, { label: 'Não', message: 'Não' }], // faltou message
  ];
  for (const caso of casos) {
    assert.equal(parseAgentChoices(caso), undefined, JSON.stringify(caso));
  }
});

test('example do agente é validado e limitado; nunca é a resposta do visitante', () => {
  assert.equal(parseAgentExample('  Maria Aparecida de Souza  '), 'Maria Aparecida de Souza');
  assert.equal(parseAgentExample(HISTORIA_EXAMPLE), HISTORIA_EXAMPLE);
  assert.equal(parseAgentExample('x'.repeat(CHOICE_LIMITS.exampleMax + 1)), undefined);
  assert.equal(parseAgentExample('<b>negrito</b>'), undefined);
  assert.equal(parseAgentExample('  '), undefined);
  assert.equal(parseAgentExample(42), undefined);
});

test('exemplo do servidor acompanha o campo que falta coletar', () => {
  assert.equal(exampleForNextField(undefined), FIELD_EXAMPLES.nome);
  assert.equal(exampleForNextField({}), FIELD_EXAMPLES.nome);
  assert.equal(exampleForNextField({ nome: 'Maria' }), FIELD_EXAMPLES.nascimento);
  assert.equal(exampleForNextField({ nome: 'Maria', nascimento: '15/05/1950' }), FIELD_EXAMPLES.falecimento);
  assert.equal(
    exampleForNextField({ nome: 'M', nascimento: '1', falecimento: '2', cidade: '3', velorio: '4', sepultamento: '5' }),
    MENSAGEM_EXAMPLE,
  );
  const completo = { nome: 'M', nascimento: '1', falecimento: '2', cidade: '3', velorio: '4', sepultamento: '5', mensagem: '6' };
  assert.equal(exampleForNextField(completo), undefined, 'card completo: não há pergunta de coleta');
  assert.deepEqual(missingFields({ nome: 'Maria' }), ['nascimento', 'falecimento', 'cidade', 'velorio', 'sepultamento', 'mensagem']);
  assert.equal(HISTORIA_EXAMPLE.includes('professora'), true, 'exemplo de trajetória é o do Kevinny');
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

test('chat: choices e example do agente chegam ao visitante; example cai no do próximo campo quando falta', async t => {
  const { base, session, auth } = await setup(t, () => ({
    reply: 'Você confere: **Maria Aparecida de Souza**, falecida em 20/12/2026?',
    state: { nome: 'Maria Aparecida de Souza', falecimento: '20/12/2026' },
    choices: [
      { label: 'Sim, está certo', message: 'Sim, está certo.' },
      { label: 'Quero ajustar', message: 'Quero ajustar os dados.' },
    ],
  }));
  const chat = await fetch(`${base}/api/memorial/chat`, {
    method: 'POST', headers: auth, body: JSON.stringify({ session_id: session.session_id, message: 'Maria Aparecida de Souza' }),
  });
  assert.equal(chat.status, 200);
  const body = (await chat.json()) as { reply: string; choices?: Array<{ label: string; message: string }>; example?: string };
  assert.equal(body.reply.includes('**Maria Aparecida de Souza**'), true, 'o texto na tela mantém o negrito');
  assert.deepEqual(body.choices?.map(c => c.label), ['Sim, está certo', 'Quero ajustar']);
  assert.equal(body.choices?.[0]?.message, 'Sim, está certo.', 'clicar envia a message, como se a pessoa tivesse digitado');
  assert.equal(body.example, FIELD_EXAMPLES.nascimento, 'exemplo do próximo campo que falta (nascimento não foi dito)');
});

test('chat: choices inválidos são descartados e a resposta do agente chega inteira', async t => {
  const { base, session, auth } = await setup(t, () => ({
    reply: 'Me diga o **nome completo**.',
    state: {},
    choices: [{ label: '<b>x</b>', message: 'x' }], // inválido: 1 opção + HTML
    example: '<script>alert(1)</script>', // inválido
  }));
  const chat = await fetch(`${base}/api/memorial/chat`, {
    method: 'POST', headers: auth, body: JSON.stringify({ session_id: session.session_id, message: 'Oi' }),
  });
  assert.equal(chat.status, 200, 'botão mal formado nunca derruba o turno');
  const body = (await chat.json()) as { reply: string; choices?: unknown; example?: string };
  assert.equal(body.reply, 'Me diga o **nome completo**.');
  assert.equal(body.choices, undefined, 'sem botões');
  assert.equal(body.example, FIELD_EXAMPLES.nome, 'caiu no exemplo do servidor, não no inválido do agente');
});

test('chat: example do agente (válido) vence o do servidor', async t => {
  const { base, session, auth } = await setup(t, () => ({
    reply: 'Me conte um pouco sobre **quem ela foi**.',
    state: { nome: 'Maria', nascimento: '15/05/1950', falecimento: '20/12/2026', cidade: 'BH' },
    example: HISTORIA_EXAMPLE,
  }));
  const body = (await (await fetch(`${base}/api/memorial/chat`, {
    method: 'POST', headers: auth, body: JSON.stringify({ session_id: session.session_id, message: 'Oi' }),
  })).json()) as { example?: string };
  assert.equal(body.example, HISTORIA_EXAMPLE);
});

test('abertura: os botões são os do agente quando válidos; senão os atalhos fixos', async t => {
  const doAgente = await setup(t, () => ({
    reply: 'Olá! Por onde quer começar?',
    choices: [
      { label: 'Começar os dados', message: 'Quero começar a homenagem.' },
      { label: 'Ver músicas', message: 'Quero ver as músicas do acervo.' },
    ],
  }));
  const res = (await (await fetch(`${doAgente.base}/api/memorial/chat/greeting`, {
    method: 'POST', headers: doAgente.auth, body: '{}',
  })).json()) as { choices: Array<{ label: string }> };
  assert.deepEqual(res.choices.map(c => c.label), ['Começar os dados', 'Ver músicas']);

  const semBotao = await setup(t, () => ({ reply: 'Olá! Me diga o nome completo?', choices: 'lixo' }));
  const res2 = (await (await fetch(`${semBotao.base}/api/memorial/chat/greeting`, {
    method: 'POST', headers: semBotao.auth, body: '{}',
  })).json()) as { choices: Array<{ label: string }> };
  assert.deepEqual(res2.choices.map(c => c.label), CHAT_CHOICES.map(c => c.label), 'reserva do servidor');
});
