import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { createMemorialRuntime, type MemorialRuntime } from '../src/app.js';
import { createMemorialServer } from '../src/app.js';
import type { ReplyVoicePort, SynthesizedSpeech } from '../src/services/chatVoiceService.js';
import type { AtendimentoPort } from '../src/services/atendimentoService.js';
import { CHAT_CHOICES, CHAT_GREETING } from '../src/services/chatGreeting.js';

/**
 * Fala do agente no chat (25/dez/2026): resposta do agente → áudio no
 * audio-service → artefato da sessão → polling do chat.
 *
 * O port de voz é injetado (nada de rede): o que se prova aqui é o contrato
 * do memorial-api — pending/ready, posse do artefato, idempotência, falha
 * honesta quando a voz não está disponível e o texto da abertura.
 */

const MP3_BYTES = Buffer.from([0xff, 0xfb, 0x90, 0x64, 0x00, 0x00, 0x00, 0x00]);

class ScriptedVoice implements ReplyVoicePort {
  readonly enabled = true;
  calls = 0;
  fail = false;
  constructor(private readonly chat: (text: string) => unknown = () => ({ reply: 'Acolhi seus dados com carinho.' })) {}
  async synthesize(): Promise<SynthesizedSpeech | null> {
    this.calls += 1;
    await new Promise(resolve => setTimeout(resolve, 5));
    if (this.fail) return null;
    return { bytes: MP3_BYTES, contentType: 'audio/mpeg', engine: 'piper-v1', voice: 'pt_BR-faber-medium' };
  }
  /** Resposta do agente usada pelo adapter de atendimento. */
  respond = async (_message: string) => this.chat(_message);
}

async function setup(t: test.TestContext, options: { voice?: ReplyVoicePort; respond?: () => unknown } = {}) {
  const voice = options.voice ?? new ScriptedVoice();
  const atendimento: AtendimentoPort = {
    respond: async () => (options.respond ? options.respond() : { reply: 'Acolhi seus dados com carinho.' }),
  };
  const runtime: MemorialRuntime = createMemorialRuntime({
    atendimento,
    replyVoice: voice,
    nodeEnv: 'test',
    dbPath: ':memory:',
  });
  const server: Server = createMemorialServer(runtime);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    // Síntese em voo precisa terminar antes de fechar o banco (senão o INSERT
    // do artefato cai em "database is not open" e vira rejeição solta).
    await runtime.chatVoice.settle();
    await new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
    runtime.close();
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('endereço do servidor');
  const base = `http://127.0.0.1:${address.port}`;
  const created = await fetch(`${base}/api/memorial/sessions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  const session = (await created.json()) as { session_id: string; session_token: string };
  const auth = { authorization: `Bearer ${session.session_token}`, 'content-type': 'application/json' };
  return { runtime, base, session, auth, voice };
}

test('chat devolve reply_audio pending e o áudio fica pronto no polling', async t => {
  const { base, session, auth, voice, runtime } = await setup(t);
  const chat = await fetch(`${base}/api/memorial/chat`, {
    method: 'POST', headers: auth, body: JSON.stringify({ session_id: session.session_id, message: 'Oi' }),
  });
  assert.equal(chat.status, 200);
  const body = (await chat.json()) as { reply: string; reply_audio: { status: string; audio_key: string } };
  assert.ok(body.reply.length > 0);
  assert.equal(body.reply_audio.status, 'pending');
  assert.match(body.reply_audio.audio_key, /^chataudio_[a-f0-9]{32}$/);

  await runtime.chatVoice.settle();
  void voice;
  const audio = await fetch(`${base}/api/memorial/chat/audio/${body.reply_audio.audio_key}`, { headers: auth });
  assert.equal(audio.status, 200);
  const view = (await audio.json()) as { status: string; artifact_id: string; url: string; engine: string; voice: string };
  assert.equal(view.status, 'ready');
  assert.equal(view.engine, 'piper-v1');
  assert.match(view.url, /^\/api\/memorial\/artifacts\/artifact_[a-f0-9]{32}$/);

  // O artefato é servido com os bytes do audio-service e o tipo certo.
  const bytes = await fetch(`${base}${view.url}`, { headers: auth });
  assert.equal(bytes.status, 200);
  assert.equal(bytes.headers.get('content-type'), 'audio/mpeg');
  assert.deepEqual(Buffer.from(await bytes.arrayBuffer()), MP3_BYTES);
});

test('áudio do agente é da sessão: outra sessão não lê chave nem artefato', async t => {
  const { base, session, auth, runtime } = await setup(t);
  const chat = await fetch(`${base}/api/memorial/chat`, {
    method: 'POST', headers: auth, body: JSON.stringify({ session_id: session.session_id, message: 'Oi' }),
  });
  const body = (await chat.json()) as { reply_audio: { audio_key: string } };
  await runtime.chatVoice.settle();
  const ready = (await (await fetch(`${base}/api/memorial/chat/audio/${body.reply_audio.audio_key}`, { headers: auth })).json()) as { url: string };

  const other = await fetch(`${base}/api/memorial/sessions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  const otherSession = (await other.json()) as { session_token: string };
  const otherAuth = { authorization: `Bearer ${otherSession.session_token}` };
  const deniedKey = await fetch(`${base}/api/memorial/chat/audio/${body.reply_audio.audio_key}`, { headers: otherAuth });
  assert.equal(deniedKey.status, 404);
  const deniedArtifact = await fetch(`${base}${ready.url}`, { headers: otherAuth });
  assert.equal(deniedArtifact.status, 403);
  const noToken = await fetch(`${base}/api/memorial/chat/audio/${body.reply_audio.audio_key}`);
  assert.equal(noToken.status, 401);
});

test('mesma resposta repetida não sintetiza de novo (mesma chave, mesmo artefato)', async t => {
  const { base, session, auth, voice, runtime } = await setup(t);
  const send = () => fetch(`${base}/api/memorial/chat`, {
    method: 'POST', headers: auth, body: JSON.stringify({ session_id: session.session_id, message: 'Oi' }),
  });
  const first = (await (await send()).json()) as { reply_audio: { audio_key: string } };
  await runtime.chatVoice.settle();
  const second = (await (await send()).json()) as { reply_audio: { audio_key: string; status: string; artifact_id?: string } };
  assert.equal(second.reply_audio.audio_key, first.reply_audio.audio_key);
  assert.equal(second.reply_audio.status, 'ready', 'a segunda resposta igual já acha o áudio pronto');
  assert.equal((voice as ScriptedVoice).calls, 1, 'uma única síntese para a mesma fala');
});

test('sem voz configurada o chat segue sem áudio e diz o motivo', async t => {
  const silent: ReplyVoicePort = { enabled: false, synthesize: async () => null };
  const { base, session, auth } = await setup(t, { voice: silent });
  const chat = await fetch(`${base}/api/memorial/chat`, {
    method: 'POST', headers: auth, body: JSON.stringify({ session_id: session.session_id, message: 'Oi' }),
  });
  assert.equal(chat.status, 200, 'a conversa nunca cai por falta de voz');
  const body = (await chat.json()) as { reply: string; reply_audio: { status: string; reason: string } };
  assert.ok(body.reply.length > 0);
  assert.equal(body.reply_audio.status, 'unavailable');
  assert.equal(body.reply_audio.reason, 'voice_disabled');
});

test('falha do audio-service vira unavailable honesto, sem artefato', async t => {
  const voice = new ScriptedVoice();
  voice.fail = true;
  const { base, session, auth, runtime } = await setup(t, { voice });
  const chat = await fetch(`${base}/api/memorial/chat`, {
    method: 'POST', headers: auth, body: JSON.stringify({ session_id: session.session_id, message: 'Oi' }),
  });
  const body = (await chat.json()) as { reply_audio: { status: string; audio_key: string } };
  await runtime.chatVoice.settle();
  const view = (await (await fetch(`${base}/api/memorial/chat/audio/${body.reply_audio.audio_key}`, { headers: auth })).json()) as { status: string; reason: string };
  assert.equal(view.status, 'unavailable');
  assert.equal(view.reason, 'voice_unavailable');
  assert.equal((voice as ScriptedVoice).calls, 1);
  void runtime;
});

/**
 * SPEC 007 C1 (29/dez/2026): a abertura é PRONTA DO SERVIDOR — texto e botões
 * pré-definidos, sem chamada ao agente. Testes reescritos para o novo contrato.
 */
test('abertura: greeting pronta do servidor, sem LLM, com os rótulos leigos', async t => {
  let chamadas = 0;
  const { base, auth, runtime } = await setup(t, { respond: () => { chamadas += 1; return { reply: 'abertura do agente' }; } });
  const res = await fetch(`${base}/api/memorial/chat/greeting`, { method: 'POST', headers: auth, body: '{}' });
  assert.equal(res.status, 200);
  const body = (await res.json()) as {
    reply: string; choices: Array<{ id: string; label: string }>;
    reply_audio: { status: string; audio_key: string };
  };
  assert.equal(body.reply, CHAT_GREETING, 'a abertura é a constante pronta do servidor');
  assert.equal(chamadas, 0, 'ZERO chamada ao agente na abertura');
  assert.deepEqual(body.choices.map(c => c.label), CHAT_CHOICES.map(c => c.label), 'botões fixos com rótulos leigos');
  assert.equal(body.reply_audio.status === 'pending' || body.reply_audio.status === 'ready', true);
  await runtime.chatVoice.settle();
  const view = (await (await fetch(`${base}/api/memorial/chat/audio/${body.reply_audio.audio_key}`, { headers: auth })).json()) as { status: string };
  assert.equal(view.status, 'ready');

  // segunda abertura na mesma sessão: mesma greeting pronta, idempotente
  const again = (await (await fetch(`${base}/api/memorial/chat/greeting`, { method: 'POST', headers: auth, body: '{}' })).json()) as { reply: string; choices: Array<{ label: string }> };
  assert.equal(again.reply, CHAT_GREETING);
  assert.deepEqual(again.choices.map(c => c.label), CHAT_CHOICES.map(c => c.label));
});

test('abertura: os rótulos leigos obrigatórios estão na lista fixa (SPEC 007)', async t => {
  const { base, auth } = await setup(t, { respond: () => ({ reply: "abertura do agente" }) });
  const body = (await (await fetch(`${base}/api/memorial/chat/greeting`, { method: 'POST', headers: auth, body: '{}' })).json()) as { choices: Array<{ label: string }> };
  const rotulos = body.choices.map(c => c.label);
  for (const obrigatorio of ['Criar a vinheta', 'Escolher uma música do acervo', 'Tenho o nome de uma música', 'Quero uma imagem para postar']) {
    assert.ok(rotulos.includes(obrigatorio), `rótulo leigo ausente: ${obrigatorio}`);
  }
  assert.equal(rotulos.includes('Começar a homenagem'), false, 'jargão proibido');
});

test('abertura não aceita texto do cliente: nada de TTS arbitrário', async t => {
  const voice = new ScriptedVoice();
  const { base, auth } = await setup(t, { voice, respond: () => ({ reply: 'abertura do agente' }) });
  const res = await fetch(`${base}/api/memorial/chat/greeting`, {
    method: 'POST', headers: auth, body: JSON.stringify({ text: 'fale qualquer coisa' }),
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { reply: string };
  assert.equal(body.reply, CHAT_GREETING, 'o texto do cliente é ignorado: a abertura é a pronta do servidor');
});

test('audio_not_found para chave inexistente', async t => {
  const { base, auth } = await setup(t);
  const res = await fetch(`${base}/api/memorial/chat/audio/chataudio_00000000000000000000000000000000`, { headers: auth });
  assert.equal(res.status, 404);
  assert.equal(((await res.json()) as { error: { code: string } }).error.code, 'audio_not_found');
});
