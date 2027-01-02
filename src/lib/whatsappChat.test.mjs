import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHAT_RECORDING_LABEL,
  CHAT_TYPING_LABEL,
  WHATSAPP_FONT_STACK,
  formatAudioSeconds,
  formatChatTime,
  parseBold,
  plainChatText,
  isTerminalAudioStatus,
  readAgentExample,
  readChatChoices,
  readCorrectNotice,
  readPedirFoto,
  readReplyAudio,
} from './whatsappChat.ts';

test('negrito: **palavra** e **frase** viram segmentos em negrito', () => {
  const segments = parseBold('Eu preparo a **vinheta narrada** com **calma** e cuidado.');
  assert.deepEqual(segments, [
    { text: 'Eu preparo a ', bold: false },
    { text: 'vinheta narrada', bold: true },
    { text: ' com ', bold: false },
    { text: 'calma', bold: true },
    { text: ' e cuidado.', bold: false },
  ]);
  assert.equal(plainChatText('Eu preparo a **vinheta narrada** com **calma** e cuidado.'), 'Eu preparo a vinheta narrada com calma e cuidado.');
});

test('negrito: texto sem marcação, com asterisco solto ou par vazio', () => {
  assert.deepEqual(parseBold('Sem marcação nenhuma.'), [{ text: 'Sem marcação nenhuma.', bold: false }]);
  assert.deepEqual(parseBold('2 * 3 = 6'), [{ text: '2 * 3 = 6', bold: false }]);
  assert.deepEqual(parseBold('**aberto'), [{ text: '**aberto', bold: false }]);
  assert.deepEqual(parseBold('****'), [{ text: '****', bold: false }]);
  assert.deepEqual(parseBold(''), [{ text: '', bold: false }]);
});

test('negrito: vários pares e quebra de linha preservada', () => {
  const segments = parseBold('**A** linha\n**B** fim');
  assert.deepEqual(segments, [
    { text: 'A', bold: true },
    { text: ' linha\n', bold: false },
    { text: 'B', bold: true },
    { text: ' fim', bold: false },
  ]);
});

test('horário do balão no formato do WhatsApp (24h)', () => {
  const at = new Date(2026, 11, 25, 9, 7, 30).getTime();
  assert.equal(formatChatTime(at), '09:07');
  assert.equal(formatChatTime(new Date(2026, 11, 25, 23, 59)), '23:59');
  assert.equal(formatChatTime(Number.NaN), '');
});

test('duração do áudio em m:ss', () => {
  assert.equal(formatAudioSeconds(7.4), '0:07');
  assert.equal(formatAudioSeconds(0), '0:00');
  assert.equal(formatAudioSeconds(75), '1:15');
  assert.equal(formatAudioSeconds(-1), '0:00');
});

test('indicadores e pilha de fontes do WhatsApp', () => {
  assert.equal(CHAT_TYPING_LABEL, 'processando…');
  assert.equal(CHAT_RECORDING_LABEL, 'gravando áudio…');
  assert.ok(WHATSAPP_FONT_STACK.includes('Segoe UI'));
  assert.ok(WHATSAPP_FONT_STACK.includes('Helvetica'));
  assert.ok(WHATSAPP_FONT_STACK.includes('Roboto'));
});

test('correct_notice: aceita o aviso em campo separado (texto puro, curto, sem HTML) e descarta o resto', () => {
  const aviso = 'Não consegui aplicar a correção que você pediu — os dados anteriores continuam valendo. Pode dizer de novo o que você quer alterar?';
  assert.equal(readCorrectNotice({ correct_notice: aviso }), aviso);
  assert.equal(readCorrectNotice({ correct_notice: aviso, reply: 'Corrigi.' }), aviso, 'o aviso não depende do reply do agente');
  assert.equal(readCorrectNotice({ correct_notice: '   ' }), null);
  assert.equal(readCorrectNotice({ correct_notice: '<b>Corrigido</b>' }), null, 'nunca HTML');
  assert.equal(readCorrectNotice({ correct_notice: 'x'.repeat(400) }), null, 'tamanho limitado');
  assert.equal(readCorrectNotice({ correct_notice: 42 }), null);
  assert.equal(readCorrectNotice({}), null);
  assert.equal(readCorrectNotice(null), null);
});

test('reply_audio: aceita pending/ready/unavailable e só URL canônica de artefato', () => {
  assert.deepEqual(readReplyAudio({ status: 'pending', audio_key: 'chataudio_abc' }), {
    status: 'pending', audio_key: 'chataudio_abc', artifact_id: undefined, url: undefined, engine: null, voice: null, reason: undefined,
  });
  const ready = readReplyAudio({
    status: 'ready', audio_key: 'chataudio_abc', artifact_id: 'artifact_' + 'a'.repeat(32),
    url: '/api/memorial/artifacts/artifact_' + 'a'.repeat(32), engine: 'piper-v1', voice: 'pt_BR-faber-medium',
  });
  assert.equal(ready?.status, 'ready');
  assert.equal(ready?.url?.startsWith('/api/memorial/artifacts/artifact_'), true);
  // URL fora do padrão é descartada (nada de tocar áudio de host arbitrário).
  assert.equal(readReplyAudio({ status: 'ready', url: 'https://evil.example/x.mp3' })?.url, undefined);
  assert.equal(readReplyAudio({ status: 'oops' }), null);
  assert.equal(readReplyAudio(null), null);
  assert.equal(readReplyAudio({ status: 'unavailable', reason: 'voice_disabled' })?.reason, 'voice_disabled');
});

test('R1 (parecer r3): 429/404/403 encerram a espera da fala; o resto é rede instável', () => {
  assert.equal(isTerminalAudioStatus(429), true, 'limite: para de insistir');
  assert.equal(isTerminalAudioStatus(404), true, 'chave alheia ou fala expirada: para');
  assert.equal(isTerminalAudioStatus(403), true, 'artefato de outra sessão: para');
  for (const status of [0, 401, 408, 500, 502, 503, undefined, NaN]) {
    assert.equal(isTerminalAudioStatus(status), false, `status ${String(status)} segue tentando até o teto`);
  }
});

test('exemplo da pergunta: texto curto e puro; HTML e exagero são descartados', () => {
  assert.equal(readAgentExample('  Maria Aparecida de Souza  '), 'Maria Aparecida de Souza');
  assert.equal(readAgentExample('teve 85 anos, nasceu em…, foi professora, amava a igreja'), 'teve 85 anos, nasceu em…, foi professora, amava a igreja');
  assert.equal(readAgentExample('<b>Maria</b>'), undefined, 'HTML não vira exemplo');
  assert.equal(readAgentExample('x'.repeat(200)), undefined, 'exemplo é dica, não textão');
  assert.equal(readAgentExample('   '), undefined);
  assert.equal(readAgentExample(42), undefined);
  assert.equal(readAgentExample(undefined), undefined);
});

test('escolhas do agente: só label; id ausente é numerado no cliente (C6); message é ignorado (C3)', () => {
  const choices = readChatChoices([
    { id: 'comecar', label: 'Começar a homenagem', message: 'Quero começar a homenagem.' },
    { id: 'x' },
    null,
    { label: 'Sem id' },
    { id: 'a', label: 'b' },
  ]);
  // C3: o cliente guarda só id + label — o clique envia o rótulo, não um message
  assert.deepEqual(choices, [
    { id: 'comecar', label: 'Começar a homenagem' },
    { id: 'c2', label: 'Sem id' },
    { id: 'a', label: 'b' },
  ]);
  assert.equal('message' in (choices[0] ?? {}), false, 'message não chega ao cliente');
  assert.deepEqual(readChatChoices('nada'), []);
  assert.deepEqual(readChatChoices([{ label: '   ' }]), [], 'rótulo vazio não vira botão');
});

test('pedir_foto do envelope (SPEC 008 p2): só o booleano true abre a zona de upload', () => {
  assert.equal(readPedirFoto({ reply: 'Se você quiser, pode me enviar uma foto dele(a).', pedir_foto: true }), true);
  assert.equal(readPedirFoto({ reply: 'oi', pedir_foto: false }), false);
  assert.equal(readPedirFoto({ reply: 'oi' }), false, 'envelope antigo ⇒ sem zona (comportamento atual)');
});

test('pedir_foto tolerante: malformado ou resposta quebrada nunca liga a zona', () => {
  const casos = [undefined, null, 'texto', 42, [true], { pedir_foto: 'true' }, { pedir_foto: 1 }, { pedir_foto: {} }];
  for (const caso of casos) {
    assert.equal(readPedirFoto(caso), false, `ignorado: ${JSON.stringify(caso)}`);
  }
});
