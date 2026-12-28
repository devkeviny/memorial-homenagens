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
  /**
   * Link "Tentar novamente" DENTRO da bolha do visitante (A1 do parecer do
   * PR #16). A bolha usa `--btn-action-bg` — invertida em relação ao fundo
   * do site — então o vermelho de `erro` fica em 2,89:1 (dark) e 2,76:1
   * (light). Aqui vale a cor do texto da própria bolha (`--btn-action-text`,
   * 19,9 / 17,72) com `underline` para ler como link.
   */
  erroNaBolha: 'text-[var(--btn-action-text)] underline underline-offset-2 font-semibold',
  /** Acento pontual (ícone, foco): vinho do site. */
  acento: 'text-accent-wine',
  /** Rodapé da prévia de link (estilo WhatsApp, 28/dez/2026): sobre a thumbnail elevada. */
  previewAgente: 'text-secondary',
  previewUsuario: 'text-[var(--btn-action-text)] opacity-90',
  /** Anel de foco (C2 do PR #14): cor de acento do site, com contraste nos dois temas. */
  foco: 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-wine focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg-primary)]',
} as const;

/**
 * Fonte do chat (decisão do Kevinny, 26/dez/2026 — fecha O1 do parecer do
 * PR #16). O WhatsApp Android usa Roboto; ela é carregada autohospedada
 * (`public/fonts/roboto-latin-var.woff2`, variável 400–700, SIL OFL 1.1) e
 * aplicada só na tela do chat via `@utility font-chat`. O restante do site
 * continua com `font-sans` (Plus Jakarta Sans / Inter).
 */
export const CHAT_FONT = 'font-chat';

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

/**
 * Decodifica o áudio UMA vez e devolve amplitude e duração juntas (B1 do
 * parecer do PR #16: `computeWaveform` e `audioDuration` baixavam e
 * decodificavam o mesmo arquivo duas vezes por nota). `null` nos dois campos
 * quando o navegador não consegue decodificar — nada quebra.
 */
export async function analyzeAudio(bytes: ArrayBuffer, barras: number): Promise<{ amplitude: number[] | null; duracao: number | null }> {
  const Ctor = typeof window !== 'undefined' ? window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext : undefined;
  if (!Ctor) return { amplitude: null, duracao: null };
  try {
    const ctx = new Ctor();
    try {
      const buffer = await ctx.decodeAudioData(bytes.slice(0));
      const duracao = Number.isFinite(buffer.duration) && buffer.duration > 0 ? buffer.duration : null;
      return { amplitude: reduceAmplitude(amplitudeFromAudioBuffer(buffer), barras), duracao };
    } finally {
      void ctx.close();
    }
  } catch {
    return { amplitude: null, duracao: null };
  }
}

/** Duração em segundos de um áudio decodificado; `null` se não decodificar. */
export async function audioDuration(bytes: ArrayBuffer): Promise<number | null> {
  return (await analyzeAudio(bytes, 1)).duracao;
}

/**
 * Timeout para qualquer promise (26/dez/2026, t_fe73412f — botão "Ouvir"
 * travado em produção). O download do artefato não tinha prazo: com a rede
 * pendurada a promise nunca resolvia e o botão ficava `disabled` até
 * recarregar a página. Quem chama decide o que fazer com a rejeição — aqui
 * só garantimos que ela ACONTECE.
 *
 * O timer é limpo nos dois caminhos (resolve/rejeita) para não segurar o loop.
 */
export class TimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TimeoutError';
  }
}

export function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  if (!Number.isFinite(ms) || ms <= 0) return promise;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const prazo = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(message)), ms);
  });
  return Promise.race([promise, prazo]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

/**
 * Estado do botão de voz a partir do que está acontecendo (26/dez/2026,
 * t_fe73412f). Pura — o componente só traduz para atributos. Regras:
 * - `disabled` SÓ enquanto o download roda (`carregando`), e o `finally` do
 *   componente sempre o limpa: nunca fica preso sem prazo;
 * - com falha, o botão fica HABILITADO com rótulo "Tentar de novo" e o
 *   motivo aparece no lugar da waveform — sem botão morto.
 */
export type EstadoBotaoVoz = {
  disabled: boolean;
  /** Rótulo acessível do botão. */
  ariaLabel: string;
  /** Texto do rodapé (duração / "Ouvir" / "Tentar de novo"). */
  rotape: string;
  /** Motivo exibido no lugar da waveform quando há falha. */
  motivo: string | null;
};

export const VOICE_NOTE_ROTULO_OUVIR = 'Ouvir a nota de voz';
export const VOICE_NOTE_ROTULO_PAUSAR = 'Pausar a nota de voz';
export const VOICE_NOTE_ROTULO_TENTAR = 'Tentar de novo';
export const VOICE_NOTE_ERRO = 'Não foi possível carregar o áudio.';
export const VOICE_NOTE_TIMEOUT = 'O áudio demorou demais para chegar.';

/** Traduz o erro do download em frase curta para o visitante. */
export function motivoDoAudio(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error && (error as { code?: unknown }).code === 'artifact_timeout') {
    return VOICE_NOTE_TIMEOUT;
  }
  return VOICE_NOTE_ERRO;
}

export function estadoDoBotaoDeVoz(atual: {
  tocando: boolean;
  carregando: boolean;
  falha: string | null;
  duracaoS: number | null;
  progresso: number;
  formatar: (segundos: number) => string;
}): EstadoBotaoVoz {
  if (atual.tocando) {
    return {
      disabled: atual.carregando,
      ariaLabel: VOICE_NOTE_ROTULO_PAUSAR,
      rotape: atual.formatar(atual.progresso * (atual.duracaoS ?? 0)),
      motivo: null,
    };
  }
  if (atual.falha) {
    return { disabled: atual.carregando, ariaLabel: VOICE_NOTE_ROTULO_TENTAR, rotape: VOICE_NOTE_ROTULO_TENTAR, motivo: atual.falha };
  }
  return {
    disabled: atual.carregando,
    ariaLabel: VOICE_NOTE_ROTULO_OUVIR,
    rotape: atual.duracaoS ? atual.formatar(atual.duracaoS) : 'Ouvir',
    motivo: null,
  };
}

/**
 * Amplitude de um áudio como bytes (WAV/MP3) via Web Audio. Devolve `null`
 * quando o navegador não consegue decodificar (formato, ausência de
 * AudioContext) — o balão cai nas barras fixas e nada quebra.
 */
export async function computeWaveform(bytes: ArrayBuffer, barras: number): Promise<number[] | null> {
  return (await analyzeAudio(bytes, barras)).amplitude;
}
