import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { reduceAmplitude, amplitudeFromAudioBuffer, analyzeAudio, audioDuration, computeWaveform, withTimeout, CHAT_PALETTE, VOICE_NOTE } from './chatShell.ts';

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

test('A1 do parecer do PR #16: "Tentar novamente" ≥ 4,5:1 como a pessoa vê, no dark e no light', () => {
  const chat = readFileSync(new URL('../screens/ChatScreen.tsx', import.meta.url), 'utf8');
  const css = read('../index.css');
  const lum = ([r, g, b]) => {
    const f = v => { const n = v / 255; return n <= 0.03928 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const contraste = (a, b) => { const la = lum(a), lb = lum(b); return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05); };
  const tokens = bloco => Object.fromEntries([...bloco.matchAll(/(--[a-z-]+)\s*:\s*(#[0-9A-Fa-f]{6})\s*;/g)].map(m => [m[1], m[2]]));
  const blocoDark = css.slice(css.indexOf(':root {'), css.indexOf('html.light'));
  const blocoLight = css.slice(css.indexOf('html.light'), css.indexOf('}\n}', css.indexOf('html.light')) + 2);
  const dark = tokens(blocoDark);
  const light = { ...dark, ...tokens(blocoLight) };

  // O balão que falhou NÃO pode ser esmaecido: com opacity-70 o link caía para
  // 5,33:1 (dark) e 4,26:1 (light) — abaixo de 4,5:1 no tema claro.
  assert.equal(/message\.failed \? 'opacity-70'/.test(chat), false, 'balão com falha não aplica opacity-70');
  const linhaDoBalao = chat.split('\n').find(l => l.includes('BUBBLE_USER : BUBBLE_ASSISTANT}')) ?? '';
  assert.equal(/opacity-\d/.test(linhaDoBalao), false, 'o balão em si não tem classe de opacidade');

  // A cor declarada é a do texto da própria bolha (invertida em relação ao site).
  assert.match(CHAT_PALETTE.erroNaBolha, /text-\[var\(--btn-action-text\)\]/);
  assert.match(CHAT_PALETTE.visitante, /bg-\[var\(--btn-action-bg\)\]/);

  for (const [tema, vars] of [['dark', dark], ['light', light]]) {
    const texto = hex(vars['--btn-action-text']);
    const fundo = hex(vars['--btn-action-bg']);
    const cr = contraste(texto, fundo);
    assert.ok(cr >= 4.5, `${tema}: contraste de "Tentar novamente" = ${cr.toFixed(2)}:1 (< 4,5:1)`);
  }
});

const hex = s => [1, 3, 5].map(i => parseInt(s.slice(i, i + 2), 16));

/**
 * Botão "Ouvir" travado (26/dez/2026, prova em produção depois do PR #21 —
 * t_fe73412f): enquanto o áudio mais recente era buscado, o botão ficava
 * `disabled` e NÃO voltava até recarregar a página.
 *
 * Causa: o download do artefato não tinha timeout em nenhum ponto do caminho
 * (`fetchArtifactBytes` → `createSession` → `fetch`), e o `VoiceNote` só
 * limpava o `disabled` no `finally`. Requisição pendurada = botão morto.
 */
test('withTimeout: a promise que nunca resolve é rejeitada dentro do prazo — o botão nunca fica pendurado', async () => {
  const nunca = new Promise(() => {});
  const inicio = Date.now();
  await assert.rejects(withTimeout(nunca, 50, 'sem resposta'));
  assert.ok(Date.now() - inicio < 400, 'rejeita perto do prazo, não espera a rede');
});

test('withTimeout: a promise que resolve a tempo devolve o valor intacto', async () => {
  assert.equal(await withTimeout(Promise.resolve('ok'), 1000, 'x'), 'ok');
  await assert.rejects(withTimeout(Promise.reject(new Error('rede')), 1000, 'x'), /rede/);
});

test('withTimeout: o erro de timeout é um TimeoutError identificável', async () => {
  await assert.rejects(
    withTimeout(new Promise(() => {}), 20, 'o audio demorou'),
    error => error instanceof Error && error.name === 'TimeoutError' && /audio demorou/.test(error.message),
  );
});
