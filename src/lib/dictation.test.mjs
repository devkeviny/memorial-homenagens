import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TEXT_ALTERNATIVE_HINT,
  dictationAvailable,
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
