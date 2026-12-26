import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { reduceAmplitude, amplitudeFromAudioBuffer, analyzeAudio, audioDuration, computeWaveform, CHAT_PALETTE, VOICE_NOTE } from './chatShell.ts';

/**
 * Casca do chat (26/dez/2026, prints do Kevinny): paleta do site e nota de voz
 * com waveform da amplitude REAL do áudio. (Node remove os tipos do .ts.)
 */

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');

test('paleta do chat usa tokens do site, nunca hexadecimal do WhatsApp', () => {
  const todas = Object.values(CHAT_PALETTE).join(' ');
  for (const hex of ['#0b141a', '#202c33', '#005c4b', '#d9fdd3', '#efeae2', '#00a884', '#075e54', '#8696a0', '#667781']) {
    assert.equal(todas.includes(hex), false, `${hex} é do WhatsApp, não do site`);
  }
  assert.ok(todas.includes('bg-surface') && todas.includes('bg-canvas'), 'fundos são os do site');
  assert.ok(todas.includes('var(--btn-action-bg)'), 'balão do visitante = botão de ação do site');
  assert.ok(CHAT_PALETTE.foco.includes('focus-visible:ring-2'), 'anel de foco do C2 segue presente');
  // as variáveis existem de fato no CSS do site
  const css = read('../index.css');
  for (const v of ['--bg-primary', '--bg-surface', '--bg-surface-elevated', '--btn-action-bg', '--accent-wine']) {
    assert.ok(css.includes(`${v}:`), `${v} existe no index.css`);
  }
});

test('reduceAmplitude: n colunas, pico normalizado em 1, silêncio vira zeros', () => {
  const onda = new Float32Array(1000);
  for (let i = 0; i < 1000; i += 1) onda[i] = Math.sin(i / 10) * (i / 1000); // crescente
  const barras = reduceAmplitude(onda, VOICE_NOTE.barras);
  assert.equal(barras.length, VOICE_NOTE.barras);
  assert.equal(Math.max(...barras), 1, 'pico da mensagem fica em 1');
  assert.ok(barras[0] < barras[barras.length - 1], 'acompanha a envelope (crescente)');
  assert.ok(new Set(barras).size > 3, 'não é linha reta');
  assert.deepEqual(reduceAmplitude(new Float32Array(0), 36), new Array(36).fill(0));
  assert.deepEqual(reduceAmplitude([0, 0, 0], 4), [0, 0, 0, 0]);
  // negativo conta como amplitude (abs)
  assert.deepEqual(reduceAmplitude([-1, 1, -0.5], 3), [1, 1, 0.5]);
});

test('amplitudeFromAudioBuffer: pico por janela do canal 0, limitado a 4096 amostras', () => {
  const tamanho = 8192;
  const buffer = {
    length: tamanho,
    getChannelData: () => {
      const c = new Float32Array(tamanho);
      for (let i = 0; i < tamanho; i += 1) c[i] = i < tamanho / 2 ? 0.5 : 0.1;
      return c;
    },
  };
  const amp = amplitudeFromAudioBuffer(buffer);
  assert.equal(amp.length, 4096, 'áudio longo não vira laço gigante na render');
  const perto = (a, b) => Math.abs(a - b) < 1e-6;
  assert.ok(perto(amp[0], 0.5), `1ª janela ~0.5 (veio ${amp[0]})`);
  assert.ok(perto(amp[amp.length - 1], 0.1), `última janela ~0.1 (veio ${amp[amp.length - 1]})`);
});

test('analyzeAudio decodifica o áudio UMA vez e devolve amplitude e duração (B1 do parecer do PR #16)', async () => {
  // AudioContext falso: conta as decodificações — tem de ser exatamente 1.
  let decodificacoes = 0;
  let fechado = 0;
  class AudioContextFalso {
    async decodeAudioData() {
      decodificacoes += 1;
      const tamanho = 1600;
      return {
        duration: 0.1, // 1600 amostras a 16 kHz
        getChannelData: () => { const c = new Float32Array(tamanho); c.fill(0.25); return c; },
      };
    }
    async close() { fechado += 1; }
  }
  const original = globalThis.window;
  globalThis.window = { AudioContext: AudioContextFalso };
  try {
    const r = await analyzeAudio(new ArrayBuffer(8), 18);
    assert.equal(decodificacoes, 1, 'uma única decodificação por nota');
    assert.equal(fechado, 1, 'contexto fechado (sem vazamento)');
    assert.equal(r.duracao, 0.1);
    assert.equal(r.amplitude.length, 18);
    assert.ok(r.amplitude.every((v) => v === 1), 'pico normalizado para 1 (áudio constante)');
  } finally {
    globalThis.window = original;
  }
  // Sem AudioContext: nada quebra, devolve null nos dois.
  globalThis.window = {};
  try {
    assert.deepEqual(await analyzeAudio(new ArrayBuffer(8), 18), { amplitude: null, duracao: null });
  } finally {
    globalThis.window = original;
  }
});

test('audioDuration e computeWaveform continuam existindo como wrappers de analyzeAudio', async () => {
  let decodificacoes = 0;
  class AudioContextFalso {
    async decodeAudioData() {
      decodificacoes += 1;
      return { duration: 2, getChannelData: () => new Float32Array(800).fill(0.5) };
    }
    async close() {}
  }
  const original = globalThis.window;
  globalThis.window = { AudioContext: AudioContextFalso };
  try {
    assert.equal(await audioDuration(new ArrayBuffer(8)), 2);
    assert.equal((await computeWaveform(new ArrayBuffer(8), 9)).length, 9);
    assert.equal(decodificacoes, 2, 'cada wrapper decodifica uma vez (sem duplicar dentro de um)');
  } finally {
    globalThis.window = original;
  }
});
