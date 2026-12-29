import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { Server } from 'node:http';
import { createMemorialRuntime, createMemorialServer, type MemorialRuntime } from '../src/app.js';
import { plainSpeechText, chatAudioKey } from '../src/services/chatVoiceService.js';
import { OPENING_KICKOFFS, openingKickoff } from '../src/services/atendimentoService.js';
import { CHAT_CHOICES, CHAT_GREETING } from '../src/services/chatGreeting.js';
import { PhononVoice } from '../src/services/phononVoice.js';
import { loadConfig } from '../src/config/env.js';
import type { AtendimentoPort } from '../src/services/atendimentoService.js';

/**
 * Voz do agente pelo sidecar `memorial-voice` (Phonon 40m-pt, voz Davi) —
 * 25/dez/2026. O Phonon é SÓ o text-to-speech da conversa: a vinheta continua
 * no fluxo de sempre.
 */

const WAV = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(40, 1)]);

function fakeFetch(handler: (url: string, init: RequestInit) => Response | Promise<Response>): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => handler(String(input), init ?? {})) as typeof fetch;
}

test('texto falado é o mesmo do balão, sem markdown, marcador de lista, hashtag nem emoji', () => {
  const naTela = 'Olá. Meus sentimentos pela sua perda. Eu preparo com você a **vinheta narrada**: '
    + 'recolho os dados, você confere e eu cuido da **narração** e da **trilha** 🕊️.';
  const falado = plainSpeechText(naTela);
  assert.equal(
    falado,
    'Olá. Meus sentimentos pela sua perda. Eu preparo com você a vinheta narrada: recolho os dados, '
    + 'você confere e eu cuido da narração e da trilha.',
  );
  // mesmas palavras, só sem a formatação: tirando `**` e o emoji da tela, sobra
  // exatamente a fala (nada de resumo, paráfrase ou palavra extra)
  assert.equal(falado, naTela.replace(/\*\*/g, '').replace(/\s*\p{Extended_Pictographic}\uFE0F?\s*/gu, ''));
  assert.equal(falado.split(/\s+/).length, naTela.replace(/\*\*/g, '').split(/\s+/).length - 1, 'só o emoji como token sai');
  for (const proibido of ['*', '#', '•', '🕊', '`', '_']) {
    assert.equal(falado.includes(proibido), false, `sobrou ${proibido} na fala`);
  }
});

test('texto falado limpa listas, títulos, itálico, código, links e emoji de reação', () => {
  assert.equal(plainSpeechText('## Próximo passo\n\n- **Nome completo**\n- Data do falecimento'), 'Próximo passo Nome completo Data do falecimento');
  assert.equal(plainSpeechText('1. Me diga o nome\n2. E o local'), 'Me diga o nome E o local');
  assert.equal(plainSpeechText('Use *itálico* e _ênfase_ aqui'), 'Use itálico e ênfase aqui');
  assert.equal(plainSpeechText('Rodou `comando` e o bloco ```código```'), 'Rodou comando e o bloco código');
  assert.equal(plainSpeechText('```python\nprint(1)\n```'), 'print(1)');
  assert.equal(plainSpeechText('Veja [a página](https://exemplo.com)'), 'Veja a página');
  assert.equal(plainSpeechText('Tudo certo ✅👍'), 'Tudo certo');
  assert.equal(plainSpeechText('  vários    espaços  '), 'vários espaços');
  // sem espaço sobrando antes de pontuação
  assert.equal(plainSpeechText('Pode ser **assim** .'), 'Pode ser assim.');
});

test('M1 (parecer PR #11): ênfase colada em palavra dos dois lados separa em vez de grudar', () => {
  // antes: foo__bar__baz virava "foobarbaz"
  assert.equal(plainSpeechText('foo__bar__baz'), 'foo bar baz');
  assert.equal(plainSpeechText('variável__valor__outro'), 'variável valor outro');
  assert.equal(plainSpeechText('um**dois**três'), 'um dois três');
  // o caso comum continua igual: _itálico_ no meio da frase, **negrito** no balão
  assert.equal(plainSpeechText('Use _itálico_ no meio da frase.'), 'Use itálico no meio da frase.');
  assert.equal(plainSpeechText('A **vinheta narrada** está pronta.'), 'A vinheta narrada está pronta.');
  assert.equal(plainSpeechText('__Negrito__ no começo'), 'Negrito no começo');
  // e identificador com underscore simples segue intacto (não vira "audio key 123")
  assert.equal(plainSpeechText('O arquivo é audio_key_123'), 'O arquivo é audio_key_123');
});

test('R2 (parecer PR #11): ênfase e código colados de UM lado só também separam', () => {
  assert.equal(plainSpeechText('cemitério__nome__ José'), 'cemitério nome José');
  assert.equal(plainSpeechText('Fulano__apelido__'), 'Fulano apelido');
  assert.equal(plainSpeechText('use`AB12`agora'), 'use AB12 agora');
  assert.equal(plainSpeechText('o código `x=1` no meio'), 'o código x=1 no meio');
  assert.equal(plainSpeechText('veja**isto**aqui'), 'veja isto aqui');
  // sem vizinho de palavra o texto não ganha espaço sobrando
  assert.equal(plainSpeechText('__Negrito__ no começo'), 'Negrito no começo');
  assert.equal(plainSpeechText('Isto é __forte__.'), 'Isto é forte.');
  // R3 (trade-off registrado): identificador com `__` no meio é separado
  assert.equal(plainSpeechText('meu_campo__duplo__aqui'), 'meu_campo duplo aqui');
});

test('formatação do agente: emoji, negrito, itálico, lista, link e código não sobram na fala e nenhuma palavra some', () => {
  const casos: Array<[string, string]> = [
    ['Olá 👋 Tudo bem?', 'Olá Tudo bem?'],
    ['Meus sentimentos 🕊️ pela sua perda.', 'Meus sentimentos pela sua perda.'],
    ['Oi 👋🏽 tudo certo? 👍🏽', 'Oi tudo certo?'],
    ['Bom dia 👨‍👩‍👧‍👦 família 🇧🇷', 'Bom dia família'],
    ['Olá 👋👋👋👋', 'Olá'],
    ['**Atenção**: me diga o **nome completo** e a **data** do falecimento.', 'Atenção: me diga o nome completo e a data do falecimento.'],
    ['Use *itálico* e _ênfase_ aqui.', 'Use itálico e ênfase aqui.'],
    ['## Próximo passo\n- nome\n- data\n1. local\n2. horário', 'Próximo passo nome data local horário'],
    ['Veja [a página](https://exemplo.com) para detalhes.', 'Veja a página para detalhes.'],
    ['Rodou `comando` e `código` agora.', 'Rodou comando e código agora.'],
    ['**Negrito com * dentro** aqui.', 'Negrito com * dentro aqui.'],
    ['so `` vazio', 'so vazio'],
  ];
  for (const [entrada, esperada] of casos) {
    const fala = plainSpeechText(entrada);
    assert.equal(fala, esperada, `entrada: ${entrada}`);
    // nenhum caractere de formatação sobra
    for (const proibido of ['**', '__', '`', '#', '•', '\uFE0F', '\u200D']) {
      assert.equal(fala.includes(proibido), false, `sobrou ${proibido} em ${JSON.stringify(fala)}`);
    }
    assert.equal(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}]/u.test(fala), false, `sobrou emoji em ${JSON.stringify(fala)}`);
  }
  // nenhuma palavra do conteúdo se perde: comparando as palavras "de conteúdo"
  const comFormato = '**Atenção** 👏: me diga o **nome completo** 🙏 e a **data** do falecimento.';
  const palavras = (t: string) => t
    .replace(/\*\*|\*|_|`|#|[\p{Extended_Pictographic}\uFE0F\u200D\p{Emoji_Modifier}\p{Regional_Indicator}]/gu, ' ')
    .replace(/\s+([.,;:!?])/g, '$1')
    .split(/\s+/).filter(Boolean);
  assert.deepEqual(plainSpeechText(comFormato).split(/\s+/), palavras(comFormato));
});

test('pronúncia: "Homenagens" sai como "Omenagens" na fala (o H é mudo em português), a tela não muda', () => {
  const naTela = 'Olá! Eu sou o assistente do **Memorial de Homenagens** 🕊️.';
  const fala = plainSpeechText(naTela);
  assert.equal(fala, 'Olá! Eu sou o assistente do Memorial de Omenagens.');
  assert.equal(fala.includes('Homenagens'), false, 'a grafia que a voz lia como R não vai para o TTS');
  assert.ok(naTela.includes('Homenagens'), 'a tela continua escrito Homenagens');
  // A2 do revisor: a palavra sai como "Omenagens" em qualquer caixa, preservando a caixa
  assert.equal(plainSpeechText('Homenagens e mais nada'), 'Omenagens e mais nada');
  assert.equal(plainSpeechText('as homenagens da noite'), 'as omenagens da noite');
  assert.equal(plainSpeechText('MEMORIAL DE HOMENAGENS'), 'MEMORIAL DE OMENAGENS');
  // e o que NÃO deve ser trocado continua intacto
  assert.equal(plainSpeechText('uma homenagem sincera'), 'uma homenagem sincera');
  assert.equal(plainSpeechText('vamos homenagear quem partiu'), 'vamos homenagear quem partiu');
  assert.equal(plainSpeechText('o homenageado recebe as flores'), 'o homenageado recebe as flores');
  // "homenagens" só some com o H; o resto da palavra fica igual
  assert.equal(plainSpeechText('Homenageado e homenagem'), 'Homenageado e homenagem');
});

test('texto falado não destrói o que não é formatação', () => {
  assert.equal(plainSpeechText('Capela do Planalto, dia 21/12, às 8h.'), 'Capela do Planalto, dia 21/12, às 8h.');
  assert.equal(plainSpeechText('O arquivo é audio_key_123'), 'O arquivo é audio_key_123', 'underscore dentro de palavra fica');
  assert.equal(plainSpeechText(''), '');
  // idempotente: limpar duas vezes não muda nada
  const uma = plainSpeechText('**Nota** de falecimento. 1. Nada 👍');
  assert.equal(plainSpeechText(uma), uma);
});

test('a chave do cache da fala é calculada sobre o texto falado (mesma fala, mesma chave)', () => {
  const comNegrito = plainSpeechText('Olá. Eu cuido da **narração**.');
  const semNegrito = plainSpeechText('Olá. Eu cuido da narração.');
  assert.equal(comNegrito, semNegrito);
  assert.equal(chatAudioKey('sess_1', comNegrito), chatAudioKey('sess_1', semNegrito));
  assert.notEqual(chatAudioKey('sess_1', comNegrito), chatAudioKey('sess_1', 'Outra fala.'));
});

test('PhononVoice: sem URL, chave ou voz fica desligado e não sintetiza', async () => {
  const semUrl = new PhononVoice({ baseUrl: '', apiKey: 'k', voice: 'Davi' });
  assert.equal(semUrl.enabled, false);
  assert.equal(await semUrl.synthesize('oi'), null);
  const semVoz = new PhononVoice({ baseUrl: 'http://memorial-voice:8077', apiKey: 'k', voice: '' });
  assert.equal(semVoz.enabled, false, 'voz é configuração: sem voz não liga');
  const semChave = new PhononVoice({ baseUrl: 'http://memorial-voice:8077', apiKey: '', voice: 'Davi' });
  assert.equal(semChave.enabled, false);
});

test('PhononVoice: sucesso manda texto e voz na rede interna e devolve WAV 24 kHz', async () => {
  let visto: { url: string; init: RequestInit } | undefined;
  const voice = new PhononVoice({
    baseUrl: 'http://memorial-voice:8077/',
    apiKey: 'chave-interna',
    voice: 'Davi',
    fetchImpl: fakeFetch((url, init) => {
      visto = { url, init };
      return new Response(WAV, { status: 200, headers: { 'content-type': 'audio/wav' } });
    }),
  });
  const speech = await voice.synthesize('Meus sentimentos pela sua perda.');
  assert.ok(speech);
  assert.equal(speech.engine, 'phonon-40m-pt');
  assert.equal(speech.voice, 'Davi');
  assert.equal(speech.contentType, 'audio/wav');
  assert.equal(speech.bytes.subarray(0, 4).toString('latin1'), 'RIFF');
  assert.equal(visto?.url, 'http://memorial-voice:8077/synthesize');
  assert.equal((visto?.init.headers as Record<string, string>)['x-internal-key'], 'chave-interna');
  assert.deepEqual(JSON.parse(String(visto?.init.body)), { text: 'Meus sentimentos pela sua perda.', voice: 'Davi' });
});

test('PhononVoice: sidecar fora do ar, 500, resposta que não é WAV ou timeout ⇒ null (sem erro para o visitante)', async () => {
  const fazer = (impl: typeof fetch) => new PhononVoice({ baseUrl: 'http://memorial-voice:8077', apiKey: 'k', voice: 'Davi', fetchImpl: impl, timeoutMs: 50 });

  const erro500 = await fazer(fakeFetch(() => new Response('{"error":"synthesis_failed"}', { status: 500 }))).synthesize('oi');
  assert.equal(erro500, null);
  const naoWav = await fazer(fakeFetch(() => new Response('<html>proxy</html>', { status: 200 }))).synthesize('oi');
  assert.equal(naoWav, null, 'resposta que não é RIFF não vira fala');
  const rede = await fazer(fakeFetch(() => { throw new TypeError('fetch failed'); })).synthesize('oi');
  assert.equal(rede, null);
  const lento = await fazer((async (_u: Parameters<typeof fetch>[0], init?: RequestInit) => {
    await new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    return new Response(WAV);
  }) as unknown as typeof fetch).synthesize('oi');
  assert.equal(lento, null, 'timeout devolve null');
});

test('config: MEMORIAL_CHAT_VOICE_ENGINE escolhe o motor; phonon pede URL interna, chave e voz', () => {
  const CHAVE = 'k'.repeat(32);
  // 3 do parecer do PR #11: chave interna curta (segredo de verdade) falha fechado
  assert.throws(
    () => loadConfig({
      NODE_ENV: 'development',
      MEMORIAL_CHAT_VOICE_ENGINE: 'phonon',
      MEMORIAL_VOICE_URL: 'http://memorial-voice:8077',
      MEMORIAL_VOICE_API_KEY: 'curta',
      MEMORIAL_CHAT_VOICE: 'Davi',
    } as never),
    /MEMORIAL_VOICE_API_KEY.*32/,
  );
  const phonon = loadConfig({
    NODE_ENV: 'development',
    MEMORIAL_CHAT_VOICE_ENGINE: 'phonon',
    MEMORIAL_VOICE_URL: 'http://memorial-voice:8077',
    MEMORIAL_VOICE_API_KEY: CHAVE,
    MEMORIAL_CHAT_VOICE: 'Davi',
  } as never);
  assert.equal(phonon.chatVoice.engine, 'phonon');
  assert.equal(phonon.chatVoice.enabled, true);
  assert.equal(phonon.chatVoice.serviceUrl, 'http://memorial-voice:8077');
  assert.equal(phonon.chatVoice.model, undefined, 'no Phonon o modelo é o do sidecar (nada fixo no servidor)');

  const phononSemVoz = loadConfig({
    NODE_ENV: 'development',
    MEMORIAL_CHAT_VOICE_ENGINE: 'phonon',
    MEMORIAL_VOICE_URL: 'http://memorial-voice:8077',
    MEMORIAL_VOICE_API_KEY: 'k'.repeat(32),
  } as never);
  assert.equal(phononSemVoz.chatVoice.enabled, false);

  assert.throws(
    () => loadConfig({ NODE_ENV: 'development', MEMORIAL_CHAT_VOICE_ENGINE: 'turbo' } as never),
    /MEMORIAL_CHAT_VOICE_ENGINE/,
  );

  const service = loadConfig({
    NODE_ENV: 'development',
    MEMORIAL_CHAT_VOICE_ENGINE: 'audio-service',
    AUDIO_SERVICE_URL: 'https://audio.exemplo.com',
    AUDIO_SERVICE_API_KEY: 'chave',
    MEMORIAL_CHAT_VOICE_MODEL: 'piper-v1',
    MEMORIAL_CHAT_VOICE: 'pt_BR-faber-medium',
  } as never);
  assert.equal(service.chatVoice.engine, 'audio-service');
  assert.equal(service.chatVoice.enabled, true);
});

test('abertura: a instrução de partida VARIA entre sessões e é estável na mesma sessão', () => {
  // 20 sessões distintas: tem de sair mais de uma formulação
  const ids = Array.from({ length: 20 }, (_, i) => `sess_${String(i).padStart(4, '0')}`);
  const partidas = ids.map(openingKickoff);
  assert.ok(new Set(partidas).size >= 2, `variação entre sessões: ${new Set(partidas).size} formulações`);
  assert.equal(partidas.every(texto => OPENING_KICKOFFS.includes(texto)), true, 'só formulações conhecidas');
  // estável: mesma sessão, mesma partida (retry não troca a instrução)
  assert.equal(openingKickoff(ids[0]!), openingKickoff(ids[0]!));
  // toda partida pede abertura nova, a primeira pergunta e proíbe inventar dado
  for (const texto of OPENING_KICKOFFS) {
    assert.match(texto, /abertura NOVA/i);
    assert.match(texto, /primeira pergunta/i);
    assert.match(texto, /não invente nenhum dado/i);
    assert.match(texto, /negrito/i, 'o agente escreve com negrito e emoji');
  }
  assert.equal(new Set(OPENING_KICKOFFS).size, OPENING_KICKOFFS.length, 'formulações diferentes entre si');
});

test('abertura HTTP (SPEC 007 RF1): a abertura é pronta do servidor e NÃO chama o agente', async t => {
  let chamadas = 0;
  const atendimento: AtendimentoPort = {
    respond: async () => {
      chamadas += 1;
      return { reply: 'Olá! Sou o assistente do Memorial. Qual é o **nome completo**?' };
    },
  };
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
  for (let i = 0; i < 6; i += 1) {
    const criada = (await (await fetch(`${base}/api/memorial/sessions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json()) as { session_token: string };
    const res = await fetch(`${base}/api/memorial/chat/greeting`, {
      method: 'POST', headers: { authorization: `Bearer ${criada.session_token}`, 'content-type': 'application/json' }, body: '{}',
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { reply: string; choices: Array<{ label: string }> };
    assert.equal(body.reply, CHAT_GREETING, 'abertura pronta do servidor');
    assert.deepEqual(body.choices.map(c => c.label), CHAT_CHOICES.map(c => c.label));
  }
  assert.equal(chamadas, 0, 'a abertura não depende do agente');
});

async function setupRuntime(t: test.TestContext, voice: PhononVoice) {
  const atendimento: AtendimentoPort = { respond: async () => ({ reply: 'Olá. Me diga o **nome completo**.' }) };
  const runtime: MemorialRuntime = createMemorialRuntime({ atendimento, replyVoice: voice, nodeEnv: 'test', dbPath: ':memory:' });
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

test('chat: fala do Phonon fica pronta como artefato da sessão e o texto falado vai limpo', async t => {
  let recebido: { text?: string; voice?: string } = {};
  const voice = new PhononVoice({
    baseUrl: 'http://memorial-voice:8077',
    apiKey: 'chave-interna',
    voice: 'Davi',
    fetchImpl: fakeFetch((_url, init) => {
      recebido = JSON.parse(String(init.body));
      return new Response(WAV, { status: 200, headers: { 'content-type': 'audio/wav' } });
    }),
  });
  const { base, auth, session, runtime } = await setupRuntime(t, voice);
  const chat = await fetch(`${base}/api/memorial/chat`, {
    method: 'POST', headers: auth, body: JSON.stringify({ session_id: session.session_id, message: 'Oi' }),
  });
  assert.equal(chat.status, 200);
  const body = (await chat.json()) as { reply: string; reply_audio: { status: string; audio_key: string } };
  assert.equal(body.reply, 'Olá. Me diga o **nome completo**.', 'o texto na tela mantém o negrito do chat');
  await runtime.chatVoice.settle();
  assert.deepEqual(recebido, { text: 'Olá. Me diga o nome completo.', voice: 'Davi' }, 'a fala recebe o texto limpo, mesmas palavras');
  const view = (await (await fetch(`${base}/api/memorial/chat/audio/${body.reply_audio.audio_key}`, { headers: auth })).json()) as { status: string; engine?: string; voice?: string };
  assert.equal(view.status, 'ready');
  assert.equal(view.engine, 'phonon-40m-pt');
  assert.equal(view.voice, 'Davi');
});

test('chat: sidecar fora do ar ⇒ unavailable e o visitante fica com o texto, sem erro', async t => {
  const voice = new PhononVoice({
    baseUrl: 'http://memorial-voice:8077',
    apiKey: 'chave-interna',
    voice: 'Davi',
    fetchImpl: fakeFetch(() => new Response('{"error":"synthesis_failed"}', { status: 500 })),
  });
  const { base, auth, session, runtime } = await setupRuntime(t, voice);
  const chat = await fetch(`${base}/api/memorial/chat`, {
    method: 'POST', headers: auth, body: JSON.stringify({ session_id: session.session_id, message: 'Oi' }),
  });
  assert.equal(chat.status, 200, 'a conversa nunca cai por falta de voz');
  const body = (await chat.json()) as { reply: string; reply_audio: { status: string; audio_key: string; reason?: string } };
  assert.ok(body.reply.length > 0);
  await runtime.chatVoice.settle();
  const poll = await fetch(`${base}/api/memorial/chat/audio/${body.reply_audio.audio_key}`, { headers: auth });
  assert.equal(poll.status, 200);
  const view = (await poll.json()) as { status: string; reason: string };
  assert.equal(view.status, 'unavailable');
  assert.equal(view.reason, 'voice_unavailable');
});
