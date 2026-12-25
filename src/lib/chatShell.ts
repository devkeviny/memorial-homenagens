/**
 * Casca visual do chat (26/dez/2026, prints do Kevinny): "estilo WhatsApp" é o
 * COMPORTAMENTO (bolhas, hora, nota de voz, digitando…), nunca a paleta.
 *
 * As cores voltam a ser as do site (`--bg-*`, `--text-*`, `--accent-wine`),
 * definidas em `src/index.css` e usadas em todas as outras telas. Nada de
 * hexadecimal do WhatsApp aqui. Este arquivo só nomeia os tokens para o chat e
 * guarda a lógica pura (testável sem React) da nota de voz e dos avisos.
 */

export const CHAT_PALETTE = {
  /** Fundo da área de mensagens: igual ao fundo do site em cada tema (`bg-canvas`). */
  fundo: 'bg-canvas',
  /** Balão do agente: superfície do site com hairline. */
  agente: 'bg-surface border border-hairline text-primary',
  /** Balão do visitante: o botão de ação do site (branco no escuro, grafite no claro). */
  visitante: 'bg-[var(--btn-action-bg)] text-[var(--btn-action-text)]',
  /** Metadados (hora, duração): texto secundário do site. */
  meta: 'text-secondary',
  /** Aviso do sistema: chip discreto, centrado. */
  aviso: 'bg-surface-elevated text-secondary border border-hairline',
  /** Erro de envio. */
  erro: 'text-red-700 dark:text-red-400',
  /** Acento pontual (ícone, foco): vinho do site. */
  acento: 'text-accent-wine',
  /** Anel de foco (C2 do PR #14): cor de acento do site, com contraste nos dois temas. */
  foco: 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-wine focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg-primary)]',
} as const;

/**
 * Fonte. O site usa Plus Jakarta Sans / Inter; o WhatsApp Android usa Roboto
 * ("droide alguma coisa"). Roboto não está carregada no site — adicioná-la só
 * para o chat criaria uma terceira fonte e um download a mais. Decisão: o chat
 * usa a fonte do site (`font-sans`), que é a mesma do restante do aplicativo.
 * `WHATSAPP_FONT_STACK` continua existindo como referência no lib, mas a tela
 * não a aplica mais.
 */
export const CHAT_FONT = 'font-sans';

/**
 * Tamanhos de uma nota de voz: altura da waveform em px e quantas barras por
 * mensagem (a waveform é tirada da amplitude REAL do áudio, reduzida para esse
 * número de colunas).
 */
export const VOICE_NOTE = { barras: 36, alturaMax: 20, alturaMin: 3 } as const;

/**
 * Reduz a amplitude real do áudio (0..1 por amostra, já absoluta) em `n`
 * colunas para a waveform. Roda fora da thread de render (ver
 * `computeWaveform`), nunca no paint: com áudio longo o laço é só aritmética em
 * um Float32Array, sem re-render por amostra.
 */
export function reduceAmplitude(amplitude: Float32Array | number[], n: number): number[] {
  if (!amplitude.length || n <= 0) return new Array(Math.max(0, n)).fill(0);
  const total = amplitude.length;
  const out: number[] = [];
  for (let i = 0; i < n; i += 1) {
    const inicio = Math.floor((i * total) / n);
    const fim = Math.max(inicio + 1, Math.floor(((i + 1) * total) / n));
    let pico = 0;
    for (let j = inicio; j < fim && j < total; j += 1) {
      const v = Math.abs(amplitude[j] as number);
      if (v > pico) pico = v;
    }
    out.push(pico);
  }
  // normaliza para o pico da mensagem ficar em 1 (áudio baixo não vira linha reta)
  const maior = Math.max(...out);
  if (maior > 0) for (let i = 0; i < out.length; i += 1) out[i] = (out[i] as number) / maior;
  return out;
}

/**
 * Amplitude por amostra de um áudio decodificado, reduzida para o canal 0 e a
 * taxa do AudioBuffer. Chamado de um `OfflineAudioContext`/`decodeAudioData`
 * depois do download — nunca bloqueia a UI.
 */
export function amplitudeFromAudioBuffer(buffer: AudioBuffer): Float32Array {
  const canal = buffer.getChannelData(0);
  const passo = Math.max(1, Math.floor(canal.length / 4096));
  const out = new Float32Array(Math.ceil(canal.length / passo));
  for (let i = 0, j = 0; i < canal.length; i += passo, j += 1) {
    const janelaFim = Math.min(canal.length, i + passo);
    let pico = 0;
    for (let k = i; k < janelaFim; k += 1) {
      const v = Math.abs(canal[k] as number);
      if (v > pico) pico = v;
    }
    out[j] = pico;
  }
  return out;
}

/** Duração em segundos de um áudio decodificado; `null` se não decodificar. */
export async function audioDuration(bytes: ArrayBuffer): Promise<number | null> {
  const Ctor = typeof window !== 'undefined' ? window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext : undefined;
  if (!Ctor) return null;
  try {
    const ctx = new Ctor();
    try {
      return (await ctx.decodeAudioData(bytes.slice(0))).duration;
    } finally {
      void ctx.close();
    }
  } catch {
    return null;
  }
}

/**
 * Amplitude de um áudio como bytes (WAV/MP3) via Web Audio. Devolve `null`
 * quando o navegador não consegue decodificar (formato, ausência de
 * AudioContext) — o balão cai nas barras fixas e nada quebra.
 */
export async function computeWaveform(bytes: ArrayBuffer, barras: number): Promise<number[] | null> {
  const Ctor = typeof window !== 'undefined' ? window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext : undefined;
  if (!Ctor) return null;
  try {
    const ctx = new Ctor();
    try {
      const buffer = await ctx.decodeAudioData(bytes.slice(0));
      return reduceAmplitude(amplitudeFromAudioBuffer(buffer), barras);
    } finally {
      void ctx.close();
    }
  } catch {
    return null;
  }
}
