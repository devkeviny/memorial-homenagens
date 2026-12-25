import test from 'node:test';
import assert from 'node:assert/strict';
import { type Server } from 'node:http';
import { once } from 'node:events';
import { createMemorialRuntime, createMemorialServer, type MemorialRuntime } from '../src/app.js';
import {
  CHAT_VOICE_LIMITS, truncateForSpeech,
  type ChatVoiceLimits, type ReplyVoicePort, type SynthesizedSpeech,
} from '../src/services/chatVoiceService.js';
import type { AtendimentoPort } from '../src/services/atendimentoService.js';

/**
 * Limites da fala do chat — B1, B2 e B3 do parecer do PR #9 (25/dez/2026):
 * B1 rota anônima não pode virar minerador de TTS (cota por sessão, fila com
 *    concorrência máxima, 429 ao estourar);
 * B2 o texto vai inteiro para o TTS (uma resposta de 88 mil caracteres foi
 *    enviada) — teto de ~700 caracteres, cortando em fim de frase ou palavra;
 * B3 falha do audio-service era re-sintetizada a cada turno — cache curto.
 */

const MP3_BYTES = Buffer.from([0xff, 0xfb, 0x90, 0x64, 0x00, 0x00, 0x00, 0x00]);

class SlowVoice implements ReplyVoicePort {
  readonly enabled = true;
  calls = 0;
  fail = false;
  texts: string[] = [];
  constructor(private readonly delayMs = 15) {}
  async synthesize(text: string): Promise<SynthesizedSpeech | null> {
    this.calls += 1;
    this.texts.push(text);
    await new Promise(resolve => setTimeout(resolve, this.delayMs));
    if (this.fail) return null;
    return { bytes: MP3_BYTES, contentType: 'audio/mpeg', engine: 'phonon-v1', voice: 'Davi' };
  }
}

const LIMITS: ChatVoiceLimits = {
  maxChars: 700, concurrency: 2, queueMax: 3, sessionQuota: 5, failureTtlMs: 60_000,
};

async function setup(t: test.TestContext, options: { limits?: Partial<ChatVoiceLimits>; delayMs?: number; reply?: string } = {}) {
  const voice = new SlowVoice(options.delayMs ?? 15);
  let reply = options.reply ?? 'Resposta curta do agente.';
  const atendimento: AtendimentoPort = { respond: async () => ({ reply }) };
  const runtime: MemorialRuntime = createMemorialRuntime({
    atendimento, replyVoice: voice, nodeEnv: 'test', dbPath: ':memory:',
    chatVoiceLimits: { ...LIMITS, ...(options.limits ?? {}) },
  });
  const server: Server = createMemorialServer(runtime);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await runtime.chatVoice.settle();
    await new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
    runtime.close();
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('endereço do servidor');
  const base = `http://127.0.0.1:${address.port}`;
  const createExtraSession = async () => {
    const res = (await (await fetch(`${base}/api/memorial/sessions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json()) as { session_id: string };
    return res.session_id;
  };
  const createSession = async () => {
    const res = (await (await fetch(`${base}/api/memorial/sessions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json()) as { session_id: string; session_token: string };
    return { ...res, auth: { authorization: `Bearer ${res.session_token}`, 'content-type': 'application/json' } };
  };
  const session = await createSession();
  return {
    runtime, base, voice, session, auth: session.auth, createSession, createExtraSession,
    setReply: (next: string) => { reply = next; },
  };
}

test('B2: o texto vai para o TTS com teto — 88 mil caracteres viram ~700', () => {
  assert.equal(CHAT_VOICE_LIMITS.maxChars, 700, 'teto padrão da fala');
  const enorme = 'Meus sentimentos pela sua perda. '.repeat(3000);
  assert.ok(enorme.length > 80_000, `texto de teste: ${enorme.length}`);
  const cortado = truncateForSpeech(enorme, 700);
  assert.ok(cortado.length <= 700, `cortou: ${cortado.length}`);
  assert.ok(cortado.length >= 600, 'aproveita o teto, não corta na primeira frase');
  assert.equal(cortado.endsWith('.'), true, 'corta em fim de frase');

  const semPontuacao = 'palavra '.repeat(400);
  const cortaPalavra = truncateForSpeech(semPontuacao, 50);
  assert.ok(cortaPalavra.length <= 50);
  assert.equal(cortaPalavra.endsWith('palavra'), true, 'corte em espaço, não no meio da palavra');
  assert.equal(truncateForSpeech('  oi  ', 700), 'oi');
  assert.equal(truncateForSpeech('', 700), '');
});

test('B2: a síntese recebe o texto cortado (nunca os 88 mil)', async t => {
  const enorme = `Meus sentimentos pela sua perda. ${'Detalhe da cerimônia. '.repeat(4000)}`;
  const { base, auth, session, voice, runtime } = await setup(t, { reply: enorme });
  const chat = await fetch(`${base}/api/memorial/chat`, {
    method: 'POST', headers: auth, body: JSON.stringify({ session_id: session.session_id, message: 'Oi' }),
  });
  assert.equal(chat.status, 200);
  await runtime.chatVoice.settle();
  assert.equal(voice.calls, 1);
  assert.ok(voice.texts[0]!.length <= 700, `texto enviado ao TTS: ${voice.texts[0]!.length} chars`);
  assert.ok(enorme.length > 80_000);
});

test('B1: fila com concorrência máxima — 20 respostas simultâneas não viram 20 sínteses', async t => {
  const { base, auth, session, voice, runtime, setReply } = await setup(t, { delayMs: 60 });
  // respostas diferentes ⇒ chaves de fala diferentes
  const results: Array<{ status: number; reply_audio: { status: string; reason?: string } }> = [];
  for (let i = 0; i < 20; i += 1) {
    setReply(`Resposta número ${i}.`);
    const res = await fetch(`${base}/api/memorial/chat`, {
      method: 'POST', headers: auth, body: JSON.stringify({ session_id: session.session_id, message: `mensagem ${i}` }),
    });
    results.push({ status: res.status, reply_audio: ((await res.json()) as { reply_audio: { status: string; reason?: string } }).reply_audio });
  }
  const aceitas = results.filter(r => r.reply_audio.status === 'pending');
  const recusadas = results.filter(r => r.reply_audio.status === 'unavailable');
  assert.ok(aceitas.length <= 5, `aceitas: ${aceitas.length}`);
  assert.ok(recusadas.length >= 15, `recusadas: ${recusadas.length}`);
  assert.equal(recusadas.every(r => r.reply_audio.reason === 'rate_limited'), true,
    JSON.stringify(recusadas.map(r => r.reply_audio)));
  assert.equal(results.every(r => r.status === 200), true, 'a conversa sempre devolve 200 com o texto — só a fala é limitada');
  await runtime.chatVoice.settle();
  assert.ok(voice.calls <= 5, `sínteses disparadas: ${voice.calls}`);
});

test('B1: o polling de uma fala recusada responde 429 com Retry-After', async t => {
  const { base, auth, session, runtime, voice, setReply } = await setup(t, { delayMs: 80 });
  let recusada: { audio_key: string; status: string; reason?: string } | undefined;
  for (let k = 0; k < 12 && !recusada; k += 1) {
    setReply(`Resposta distinta ${k}.`);
    const res = await fetch(`${base}/api/memorial/chat`, {
      method: 'POST', headers: auth, body: JSON.stringify({ session_id: session.session_id, message: `msg ${k}` }),
    });
    const body = (await res.json()) as { reply_audio: { audio_key: string; status: string; reason?: string } };
    if (body.reply_audio.status === 'unavailable' && body.reply_audio.reason === 'rate_limited') recusada = body.reply_audio;
  }
  assert.ok(recusada, 'alguma fala foi recusada por limite');
  const poll = await fetch(`${base}/api/memorial/chat/audio/${recusada!.audio_key}`, { headers: auth });
  assert.equal(poll.status, 429, 'fala recusada por limite responde 429 no polling');
  assert.equal(poll.headers.get('retry-after'), '30');
  const view = (await poll.json()) as { status: string; reason: string };
  assert.equal(view.status, 'unavailable');
  assert.equal(view.reason, 'rate_limited');
  await runtime.chatVoice.settle();
  assert.ok(voice.calls <= 5, `sínteses: ${voice.calls}`);
});

test('B1: cota por sessão — a fala além da cota é recusada; outra sessão não é afetada', async t => {
  const { runtime, session, createSession } = await setup(t, { limits: { sessionQuota: 2, queueMax: 100, concurrency: 4 }, delayMs: 5 });
  const svc = runtime.chatVoice;
  const first = svc.enqueue(session.session_id, 'Primeira fala.');
  await svc.settle();
  assert.equal(svc.get(first.audio_key!)?.status, 'ready');
  const second = svc.enqueue(session.session_id, 'Segunda fala.');
  await svc.settle();
  assert.equal(svc.get(second.audio_key!)?.status, 'ready');
  const third = svc.enqueue(session.session_id, 'Terceira fala.');
  assert.equal(third.status, 'unavailable');
  assert.equal(third.reason, 'rate_limited');
  await svc.settle();

  const other = await createSession();
  const nova = svc.enqueue(other.session_id, 'Fala da outra sessão.');
  assert.equal(nova.status, 'pending', 'a cota é por sessão');
  await svc.settle();
  assert.equal(svc.get(nova.audio_key!)?.status, 'ready');
});

test('B3: falha do audio-service fica em cache curto e não re-sintetiza a cada turno', async t => {
  const { base, auth, session, voice, runtime } = await setup(t, { delayMs: 5 });
  voice.fail = true;
  let key = '';
  for (let k = 0; k < 5; k += 1) {
    const res = await fetch(`${base}/api/memorial/chat`, {
      method: 'POST', headers: auth, body: JSON.stringify({ session_id: session.session_id, message: 'Oi' }),
    });
    const body = (await res.json()) as { reply_audio: { audio_key: string } };
    key = body.reply_audio.audio_key;
    await runtime.chatVoice.settle();
  }
  assert.equal(voice.calls, 1, `uma única tentativa em 5 turnos (era 5 por turno): ${voice.calls}`);
  const poll = (await (await fetch(`${base}/api/memorial/chat/audio/${key}`, { headers: auth })).json()) as { status: string; reason: string };
  assert.equal(poll.status, 'unavailable');
  assert.equal(poll.reason, 'voice_unavailable');
  assert.equal(voice.calls, 1, 'continua sem re-tentar dentro do TTL');
});

test('B3: passado o TTL, a mesma fala pode ser tentada de novo', async t => {
  const { runtime, session, voice } = await setup(t, { limits: { failureTtlMs: 40, sessionQuota: 50 }, delayMs: 5 });
  const svc = runtime.chatVoice;
  voice.fail = true;
  const first = svc.enqueue(session.session_id, 'Fala que falha.');
  await svc.settle();
  assert.equal(svc.get(first.audio_key!)?.status, 'unavailable');
  assert.equal(voice.calls, 1);
  assert.equal(svc.enqueue(session.session_id, 'Fala que falha.').status, 'unavailable');
  await svc.settle();
  assert.equal(voice.calls, 1, 'dentro do TTL não re-tenta');
  await new Promise(resolve => setTimeout(resolve, 60));
  voice.fail = false;
  const retry = svc.enqueue(session.session_id, 'Fala que falha.');
  assert.equal(retry.status, 'pending', 'passado o TTL a fala é re-tentada');
  await svc.settle();
  assert.equal(svc.get(retry.audio_key!)?.status, 'ready');
  assert.equal(voice.calls, 2);
});

test('N2 (parecer r2): recusa e falha não gastam a cota — a sessão não fica muda', async t => {
  const { runtime, session, voice, createExtraSession } = await setup(t, { limits: { sessionQuota: 2, queueMax: 100, concurrency: 4, failureTtlMs: 30 }, delayMs: 5 });
  const svc = runtime.chatVoice;

  // Cota 2: duas falas vivas esgotam; a terceira é recusada (não gasta linha de consumo).
  const first = svc.enqueue(session.session_id, 'Viva 1.');
  await svc.settle();
  assert.equal(svc.get(first.audio_key!)?.status, 'ready');
  const second = svc.enqueue(session.session_id, 'Viva 2.');
  await svc.settle();
  assert.equal(svc.get(second.audio_key!)?.status, 'ready');
  const recusada = svc.enqueue(session.session_id, 'Terceira viva.');
  assert.equal(recusada.status, 'unavailable');
  assert.equal(recusada.status === 'unavailable' ? recusada.reason : '', 'rate_limited');

  // Motor fora do ar: 3 tentativas falham — nenhuma gasta cota.
  voice.fail = true;
  for (let k = 0; k < 3; k += 1) {
    const v = svc.enqueue(session.session_id, `Falha ${k}.`);
    await svc.settle();
    assert.equal(svc.get(v.audio_key!)?.status, 'unavailable');
  }
  voice.fail = false;
  await new Promise(resolve => setTimeout(resolve, 40)); // deixa o TTL de falha passar

  // R3 do parecer r3: a prova que importa é na MESMA sessão — ela não fica
  // muda depois de falhas do motor. Cota 2 já está gasta pelas 2 vivas, então
  // para ver a fala sair na mesma sessão usamos uma sessão com cota 1 onde a
  // única fala anterior FALHOU (não ficou viva).
  const other = await createExtraSession();
  const deVoltaOutra = svc.enqueue(other, 'Fala após falhas em outra sessão.');
  await svc.settle();
  assert.equal(svc.get(deVoltaOutra.audio_key!)?.status, 'ready', 'outra sessão não é afetada pelas falhas da primeira');

  // Sessão própria: cota 1, motor fora do ar (a fala falha e não fica viva),
  // motor volta → a fala seguinte da MESMA sessão tem de sair `ready`.
  {
    const s = await setup(t, { limits: { sessionQuota: 1, queueMax: 5, concurrency: 2, failureTtlMs: 20 }, delayMs: 5 });
    s.voice.fail = true;
    const falhou = s.runtime.chatVoice.enqueue(s.session.session_id, 'Fala que falha.');
    await s.runtime.chatVoice.settle();
    assert.equal(s.runtime.chatVoice.get(falhou.audio_key!)?.status, 'unavailable', 'falha fica unavailable');
    s.voice.fail = false;
    await new Promise(resolve => setTimeout(resolve, 30)); // passa o TTL da falha
    const mesmaSessao = s.runtime.chatVoice.enqueue(s.session.session_id, 'Fala depois do motor voltar.');
    await s.runtime.chatVoice.settle();
    const record = s.runtime.chatVoice.get(mesmaSessao.audio_key!);
    assert.equal(record?.status, 'ready', 'na MESMA sessão o motor voltou e atende (falha não gastou a cota)');
    await s.runtime.chatVoice.settle();
  }
});

test('B1: fila nunca passa da concorrência máxima (medido no serviço)', async t => {
  const { runtime, session, voice } = await setup(t, { limits: { concurrency: 2, queueMax: 2, sessionQuota: 100 }, delayMs: 30 });
  const svc = runtime.chatVoice;
  const views = Array.from({ length: 12 }, (_, i) => svc.enqueue(session.session_id, `Fala distinta ${i}.`));
  const pendentes = views.filter(v => v.status === 'pending').length;
  const recusadas = views.filter(v => v.status === 'unavailable' && v.reason === 'rate_limited').length;
  assert.equal(pendentes, 4, 'concorrência 2 + fila 2 = 4 aceitas');
  assert.equal(recusadas, 8, 'as outras 8 são recusadas na hora');
  assert.ok(svc.pendingCount <= 4, `em voo + fila: ${svc.pendingCount}`);
  await svc.settle();
  assert.equal(voice.calls, 4, 'só as 4 aceitas foram sintetizadas');
});
