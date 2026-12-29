import { readFile } from 'node:fs/promises';
import test from 'node:test';
import assert from 'node:assert/strict';

/**
 * SPEC 007 C1 (RF1): a abertura é PRONTA DO SERVIDOR — a mesma greeting e os
 * mesmos rótulos leigos existem no servidor (autoridade, /chat/greeting) e no
 * cliente (renderizada no 1º paint, sem rede). Este teste prova que os dois
 * lados dizem EXATAMENTE a mesma coisa.
 */

const ROTULOS_OBRIGATORIOS = ['Criar a vinheta', 'Escolher uma música do acervo', 'Tenho o nome de uma música', 'Quero uma imagem para postar'];

async function readServer() {
  return readFile(new URL('../../server/src/services/chatGreeting.ts', import.meta.url), 'utf8');
}
async function readClient() {
  return readFile(new URL('./chatGreeting.ts', import.meta.url), 'utf8');
}

/** Extrai o valor de uma constante string (com concatenação `+`) do fonte. */
function extractConst(source, name) {
  const start = source.indexOf(`export const ${name} =`);
  assert.ok(start >= 0, `${name} deve existir`);
  const end = source.indexOf(';', start);
  return source.slice(start, end).replace(/\s+/g, ' ');
}

/** Extrai a lista `{ id, label }` de uma constante de choices. */
function extractChoices(source, name) {
  const start = source.indexOf(`export const ${name}`);
  assert.ok(start >= 0, `${name} deve existir`);
  const open = source.indexOf('[', start);
  const close = source.indexOf('];', open);
  const body = source.slice(open, close);
  return [...body.matchAll(/\{\s*id:\s*'([^']+)',\s*label:\s*'([^']+)'\s*\}/g)].map((m) => ({ id: m[1], label: m[2] }));
}

test('RF1: a greeting e os rótulos leigos do cliente são IDÊNTICOS aos do servidor', async () => {
  const server = await readServer();
  const client = await readClient();
  assert.equal(extractConst(client, 'CHAT_GREETING'), extractConst(server, 'CHAT_GREETING'), 'texto da abertura idêntico nos dois lados');
  assert.deepEqual(extractChoices(client, 'CHAT_CHOICES'), extractChoices(server, 'CHAT_CHOICES'), 'botões da abertura idênticos nos dois lados');
});

test('RF1: os rótulos leigos obrigatórios estão na lista; "Começar a homenagem" é proibido', async () => {
  const server = await readServer();
  const client = await readClient();
  for (const source of [server, client]) {
    const rotulos = extractChoices(source, 'CHAT_CHOICES').map((c) => c.label);
    for (const obrigatorio of ROTULOS_OBRIGATORIOS) assert.ok(rotulos.includes(obrigatorio), `faltou rótulo leigo: ${obrigatorio}`);
    assert.equal(rotulos.includes('Começar a homenagem'), false, 'jargão interno proibido');
  }
});

test('RF1: a rota /chat/greeting responde a constante pronta e NÃO chama o agente', async () => {
  const app = await readFile(new URL('../../server/src/app.ts', import.meta.url), 'utf8');
  // A ÚLTIMA ocorrência é a rota real (as anteriores são de log/rate-limit).
  const start = app.lastIndexOf("'/api/memorial/chat/greeting'");
  const route = app.slice(start, start + 900);
  assert.ok(route.includes('reply: CHAT_GREETING'), 'a rota responde a constante pronta');
  assert.ok(route.includes('choices: CHAT_CHOICES'), 'a rota responde os botões fixos');
  assert.equal(route.includes('atendimento.opening('), false, 'a abertura não depende do LLM');
  assert.equal(route.includes('opened_by'), false, 'o contrato antigo (opened_by) saiu');
});

test('RF1: ChatScreen renderiza a greeting do servidor no 1º paint (sem esperar rede)', async () => {
  const chat = await readFile(new URL('../screens/ChatScreen.tsx', import.meta.url), 'utf8');
  assert.ok(chat.includes("from '../lib/chatGreeting'"), 'a tela importa a fonte primária da abertura');
  // A greeting é o estado INICIAL das mensagens quando não há conversa retomada.
  assert.ok(chat.includes('const [messages, setMessages] = useState<Message[]>(() => mensagemInicial());'),
    'a primeira mensagem nasce da greeting pronta, antes de qualquer fetch');
  // O servidor confirma a mesma greeting e anexa a fala (sem acrescentar outra).
  const loadFn = chat.slice(chat.indexOf('const loadGreeting'), chat.indexOf('const stopReplyAudio'));
  assert.ok(/getApi\(\)\.getGreeting\(\)/.test(loadFn), 'a confirmação vem do memorial-api');
  assert.ok(/previous\.map\(\(m\) =>/.test(loadFn), 'a fala entra na greeting que já está na tela (sem duplicar)');
  assert.ok(/pollReplyAudio\(audio\.key, id\)/.test(loadFn), 'a fala da abertura é acompanhada por polling');
});
