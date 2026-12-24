import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TEXT_ALTERNATIVE_HINT,
  composeDictationText,
  dictationAvailable,
  dictationTranscript,
  initialDictationState,
  reduceDictation,
} from './dictation.ts';

test('estado inicial é idle e o texto é sempre a alternativa', () => {
  const state = initialDictationState();
  assert.equal(state.phase, 'idle');
  assert.match(state.message, /digite/i);
});

test('fluxo feliz: start -> requesting -> started -> listening -> stop', () => {
  let s = initialDictationState();
  s = reduceDictation(s, { type: 'start' });
  assert.equal(s.phase, 'requesting');
  s = reduceDictation(s, { type: 'permission-requested' });
  assert.equal(s.phase, 'requesting');
  s = reduceDictation(s, { type: 'started' });
  assert.equal(s.phase, 'listening');
  s = reduceDictation(s, { type: 'result' });
  assert.equal(s.phase, 'listening');
  s = reduceDictation(s, { type: 'stop' });
  assert.equal(s.phase, 'stopped');
  assert.match(s.message, /Revise o texto/);
});

test('start durante escuta não reinicia o estado', () => {
  let s = reduceDictation(initialDictationState(), { type: 'start' });
  s = reduceDictation(s, { type: 'started' });
  const again = reduceDictation(s, { type: 'start' });
  assert.equal(again, s);
});

test('permissão negada e erros de microfone são honestos e mantêm a alternativa em texto', () => {
  const denied = reduceDictation(initialDictationState(), { type: 'error', code: 'not-allowed' });
  assert.equal(denied.phase, 'denied');
  assert.match(denied.message, /negada/i);
  assert.match(denied.message, /digitando/);

  const noMic = reduceDictation(initialDictationState(), { type: 'error', code: 'audio-capture' });
  assert.equal(noMic.phase, 'error');
  assert.match(noMic.message, /microfone/i);

  const noSpeech = reduceDictation(initialDictationState(), { type: 'error', code: 'no-speech' });
  assert.equal(noSpeech.phase, 'error');

  const network = reduceDictation(initialDictationState(), { type: 'error', code: 'network' });
  assert.equal(network.phase, 'error');

  for (const state of [denied, noMic, noSpeech, network]) {
    assert.ok(state.message.includes(TEXT_ALTERNATIVE_HINT) || /digitando/.test(state.message));
  }
});

test('navegador sem reconhecimento de fala cai em unavailable, não em erro mudo', () => {
  const unavailable = reduceDictation(initialDictationState(), { type: 'unavailable' });
  assert.equal(unavailable.phase, 'unavailable');
  assert.match(unavailable.message, /indisponível/i);
  assert.equal(dictationAvailable({}), false);
  assert.equal(dictationAvailable(undefined), false);
  assert.equal(dictationAvailable({ webkitSpeechRecognition: function Fake() {} }), true);
  assert.equal(dictationAvailable({ SpeechRecognition: function Fake() {} }), true);
});

test('fim de escuta volta para idle e reset limpa o estado', () => {
  let s = reduceDictation(initialDictationState(), { type: 'start' });
  s = reduceDictation(s, { type: 'started' });
  s = reduceDictation(s, { type: 'end' });
  assert.equal(s.phase, 'idle');
  const reset = reduceDictation({ phase: 'denied', message: 'x' }, { type: 'reset' });
  assert.deepEqual(reset, initialDictationState());
});

function srResult(transcript, isFinal = false) {
  return Object.assign([{ transcript }], { isFinal });
}

test('ditado: onresult cumulativo (parcial + final) não duplica o texto', () => {
  // SpeechRecognition emite o mesmo enunciado como parcial e depois como final
  // na MESMA posição de event.results; o campo é recomposto, nunca somado.
  const partial = [srResult('olá', false)];
  assert.equal(composeDictationText('', partial), 'olá');
  const final = [srResult('olá tudo bem', true)];
  assert.equal(composeDictationText('', final), 'olá tudo bem');
  assert.notEqual(composeDictationText('', final), 'olá olá tudo bem');

  // Texto digitado antes do ditado é preservado; o segmento ditado substitui o parcial.
  assert.equal(composeDictationText('Querida mãe,', partial), 'Querida mãe, olá');
  assert.equal(composeDictationText('Querida mãe,', final), 'Querida mãe, olá tudo bem');
});

test('ditado: múltiplos enunciados mantêm ordem e o último parcial é substituído pelo final', () => {
  const results = [srResult('olá tudo bem', true), srResult('e', false)];
  assert.equal(dictationTranscript(results), 'olá tudo bem e');
  assert.equal(composeDictationText('  ', results), 'olá tudo bem e');
  results[1] = srResult('e feliz', true);
  assert.equal(composeDictationText('', results), 'olá tudo bem e feliz');
});

test('ditado: sem resultados ou transcrição vazia preserva o texto-base', () => {
  assert.equal(dictationTranscript(null), '');
  assert.equal(dictationTranscript(undefined), '');
  assert.equal(dictationTranscript([]), '');
  assert.equal(composeDictationText('texto digitado', []), 'texto digitado');
  assert.equal(composeDictationText('texto digitado', [[]]), 'texto digitado');
  assert.equal(composeDictationText('', [srResult('   ', false)]), '');
  assert.equal(composeDictationText(undefined, [srResult('oi', true)]), 'oi');
});
