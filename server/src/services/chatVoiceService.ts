import { createHash } from 'node:crypto';
import type { ChatAudioRecord } from '../store/sessionStore.js';
import type { SessionStore } from '../store/sessionStore.js';
import type { FileArtifactStore } from '../artifacts/fileArtifactStore.js';
import type { ApiError } from '../types.js';

/**
 * Fala do agente no chat (25/dez/2026).
 *
 * O `audio-service` é o dono da voz (`POST /v1/audio/speech`, `model: "piper-v1"`);
 * aqui só consumimos e persistimos o áudio como artefato da sessão. O agente
 * não processa áudio: ele só devolve texto e este serviço dá voz ao texto.
 *
 * Regras:
 * - sem chave/URL do audio-service → `unavailable` (o visitante recebe o texto;
 *   nunca inventamos áudio, `speechSynthesis` ou data URL);
 * - falha/timeout → `unavailable` com motivo, sem derrubar a conversa;
 * - mesma resposta (mesma sessão + texto) → mesma chave, sem sintetizar de novo.
 */

export interface SynthesizedSpeech {
  bytes: Buffer;
  contentType: string;
  engine: string;
  voice: string;
}

/** Tetos da fala do chat (B1/B2/B3 do parecer do PR #9). */
export interface ChatVoiceLimits {
  /** Caracteres enviados ao TTS (≈1 min de fala). Acima disso o texto é cortado. */
  maxChars: number;
  /** Sínteses simultâneas no audio-service. */
  concurrency: number;
  /** Fila de espera; acima dela a fala é recusada com `rate_limited`. */
  queueMax: number;
  /** Cota de falas por sessão (a sessão expira em 7 dias). */
  sessionQuota: number;
  /** TTL do cache de falha do motor (não re-sintetiza a cada turno). */
  failureTtlMs: number;
}

const intFromEnv = (name: string, fallback: number): number => {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : fallback;
};

export const CHAT_VOICE_LIMITS: ChatVoiceLimits = {
  maxChars: intFromEnv('MEMORIAL_CHAT_VOICE_MAX_CHARS', 700),
  concurrency: intFromEnv('MEMORIAL_CHAT_VOICE_CONCURRENCY', 2),
  queueMax: intFromEnv('MEMORIAL_CHAT_VOICE_QUEUE_MAX', 8),
  sessionQuota: intFromEnv('MEMORIAL_CHAT_VOICE_SESSION_QUOTA', 60),
  failureTtlMs: intFromEnv('MEMORIAL_CHAT_VOICE_FAILURE_TTL_MS', 60_000),
};

/**
 * Texto que vai para a boca do TTS (25/dez/2026, escopo do Kevinny): a fala
 * tem as MESMAS palavras que o balão na tela, sem formatação. O chat renderiza
 * `**negrito**` (parseBold do cliente); o áudio não pode ler asterisco, marcador
 * de lista, hashtag de título nem emoji. Fica na fronteira do ChatVoiceService
 * para valer em qualquer motor (Phonon ou audio-service).
 */
/**
 * Tira o marcador de ênfase/código preservando a fronteira entre palavras: se
 * houver letra ou número colado em qualquer um dos lados, entra um espaço.
 * `foo__bar__baz` → "foo bar baz"; `cemitério__nome__ José` → "cemitério nome
 * José"; `use`AB12`agora` → "use AB12 agora". Sem vizinho de palavra, o texto
 * sai igual (`__Negrito__ no começo` → "Negrito no começo").
 *
 * Trade-off conhecido (R3 do parecer do PR #11): um identificador que tenha
 * `__` no meio também é separado (`meu_campo__duplo__aqui` → "meu_campo duplo
 * aqui"). É o preço de não grudar palavras — e o chat não mostra identificador.
 */
function semEnfase(antes: string | undefined, meio: string, depois: string | undefined): string {
  return `${antes ? `${antes} ` : ''}${meio}${depois ? ` ${depois}` : ''}`;
}

/**
 * Aplica o marcador repetidamente até não haver mais par: `**a**b**c**` → passa
 * 1 "a b**c**" → passa 2 "a b c". Sem isso a segunda passada ficava colada.
 */
function tirarMarcador(texto: string, regex: RegExp): string {
  let atual = texto;
  for (let volta = 0; volta < 5; volta += 1) {
    const proximo = atual.replace(regex, (_t: string, antes: string | undefined, meio: string, depois: string | undefined) =>
      semEnfase(antes, meio, depois));
    if (proximo === atual) return atual;
    atual = proximo;
  }
  return atual;
}

/**
 * Pronúncias do texto FALADO (nunca do texto da tela). "Homenagens" começa com
 * H, que em português é mudo — a voz Davi do Phonon lia o H inicial como um
 * som de R ("Romenagens"). Escrever "Omenagens" na fala reproduz a pronúncia
 * correta (o-n-mê-nagens) sem mexer no que o visitante lê.
 */
/**
 * "Homenagens" em qualquer caixa (A2 do revisor, 25/dez/2026): a palavra do nome
 * "Memorial de Homenagens" sai como "Omenagens" na fala — `Homenagens`,
 * `homenagens`, `HOMENAGENS`, preservando a caixa. Só a forma plural do nome:
 * `homenagem`, `homenagear` e `homenageado` ficam como estão (teste cobre).
 */
function semHDeHomenagens(palavra: string): string {
  const base = 'omenagens';
  if (palavra === palavra.toUpperCase()) return base.toUpperCase();
  if (palavra[0] === palavra[0]?.toUpperCase()) return `O${base.slice(1)}`;
  return base;
}

const PRONUNCIAS: ReadonlyArray<[RegExp, (palavra: string) => string]> = [
  [/\bhomenagens\b/gi, semHDeHomenagens],
];

// Marcadores de ênfase e de código inline: a fronteira de palavra é preservada
// nos dois lados (M1 e R2 do parecer do PR #11), e a passada se repete até
// estabilizar (`**a**b**c**` → "a b c").
const MARCADOR_NEGRITO = /([\p{L}\p{N}])?\*\*([^*\n]+?)\*\*([\p{L}\p{N}])?/gu;
const MARCADOR_ENFASE = /([\p{L}\p{N}])?__([^_\n]+?)__([\p{L}\p{N}])?/gu;
// H2 do parecer do PR #12: `[^`\n]*?` aceita crase vazia (``) e ela some junto.
const MARCADOR_CODIGO = /([\p{L}\p{N}])?`([^`\n]*?)`([\p{L}\p{N}])?/gu;

export function plainSpeechText(input: string): string {
  // 1) cercas de bloco saem primeiro (a etiqueta de linguagem só sai quando vem
  //    antes de uma quebra de linha); o conteúdo fica
  let texto = input.replace(/```[a-zA-Z0-9]*[ \t]*\n/g, '').replace(/```/g, '');
  // 2) negrito, ênfase e código inline — repetindo até não sobrar par
  texto = tirarMarcador(texto, MARCADOR_NEGRITO);
  texto = tirarMarcador(texto, MARCADOR_ENFASE);
  texto = tirarMarcador(texto, MARCADOR_CODIGO);
  // 3) H1 do parecer do PR #12: negrito com `*` dentro (`**a * b**`) não casa a
  //    regra de fronteira (que exige `[^*\n]`); esta tira os `**` restantes
  texto = texto.replace(/\*\*([\s\S]+?)\*\*/g, '$1');
  // 4) itálico com um marcador só (o chat usa **); `_itálico_` no meio da frase e
  //    `audio_key_123` (identificador) continuam como estão
  texto = texto
    .replace(/(^|[^\w*])\*([^*\n]+)\*(?![\w*])/g, '$1$2')
    .replace(/(^|[^\w_])_([^_\n]+)_(?![\w_])/g, '$1$2')
    // título markdown no começo da linha (#, ##, ###)
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    // marcador de lista (-, *, •, ‣, ·) e numerada (1. / 1))
    .replace(/^\s{0,3}(?:[-*+•‣·–—]|\d{1,2}[.)])\s+/gm, '')
    .replace(/\u2022/g, ' ')
    // emoji, pictogramas, seletores de variação, bandeiras (2 letras regionais)
    // e modificadores de tom de pele
    .replace(/[\p{Extended_Pictographic}\uFE0F\u200D\p{Emoji_Modifier}\p{Regional_Indicator}]/gu, ' ')
    // links [texto](url) → texto
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1')
    // sobras: colapsa espaços, tira espaço antes de pontuação
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,;:!?])/g, '$1')
    .trim();

  // 5) pronúncia só na fala (o visitante continua lendo "Homenagens")
  for (const [padrao, fala] of PRONUNCIAS) texto = texto.replace(padrao, (palavra) => fala(palavra));
  return texto;
}

/**
 * Corta o texto no teto da fala, sem cortar palavra no meio: prefere o fim de
 * uma frase, depois um espaço. Nunca manda 88 mil caracteres para o TTS.
 */
export function truncateForSpeech(text: string, max: number = CHAT_VOICE_LIMITS.maxChars): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const slice = clean.slice(0, max);
  const sentenceEnd = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('! '), slice.lastIndexOf('? '));
  if (sentenceEnd >= Math.floor(max * 0.5)) return slice.slice(0, sentenceEnd + 1).trim();
  const space = slice.lastIndexOf(' ');
  return (space > 0 ? slice.slice(0, space) : slice).replace(/[\s,;:–-]+$/, '').trim();
}

export interface ReplyVoicePort {
  readonly enabled: boolean;
  synthesize(text: string): Promise<SynthesizedSpeech | null>;
}

export class UnavailableReplyVoice implements ReplyVoicePort {
  readonly enabled = false;
  async synthesize(): Promise<SynthesizedSpeech | null> {
    return null;
  }
}

export interface HttpReplyVoiceConfig {
  baseUrl?: string;
  apiKey?: string;
  /** `model` do /v1/audio/speech (voz do chat). */
  model?: string;
  /** Nome do `.onnx` no volume do audio-service. */
  voice?: string;
  format?: 'mp3' | 'wav';
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export class HttpReplyVoice implements ReplyVoicePort {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly model: string;
  private readonly voice: string;
  private readonly format: 'mp3' | 'wav';
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(config: HttpReplyVoiceConfig = {}) {
    this.baseUrl = (config.baseUrl ?? process.env.AUDIO_SERVICE_URL ?? '').replace(/\/+$/, '');
    this.apiKey = config.apiKey ?? process.env.AUDIO_API_KEY ?? '';
    // E1 do parecer: o motor/voz do chat são configuração (Phonon "Davi" quando
    // existir no audio-service; Piper enquanto não existir) — sem valor fixo no
    // código. Sem modelo ou sem voz, a fala simplesmente não liga.
    this.model = (config.model ?? process.env.MEMORIAL_CHAT_VOICE_MODEL ?? '').trim();
    this.voice = (config.voice ?? process.env.MEMORIAL_CHAT_VOICE ?? '').trim();
    this.format = config.format ?? (process.env.MEMORIAL_CHAT_VOICE_FORMAT === 'wav' ? 'wav' : 'mp3');
    this.timeoutMs = config.timeoutMs ?? Number(process.env.MEMORIAL_CHAT_VOICE_TIMEOUT_MS ?? 20000);
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  get enabled(): boolean {
    return Boolean(this.baseUrl && this.apiKey && this.model && this.voice);
  }

  async synthesize(text: string): Promise<SynthesizedSpeech | null> {
    if (!this.enabled) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImpl(`${this.baseUrl}/v1/audio/speech`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.model,
          input: text,
          voice: this.voice,
          language: 'pt-BR',
          response_format: this.format,
        }),
        signal: controller.signal,
      });
      if (!response.ok) return null;
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length === 0) return null;
      const contentType = this.format === 'wav' ? 'audio/wav' : 'audio/mpeg';
      return {
        bytes,
        contentType,
        engine: this.model,
        voice: this.voice,
      };
    } catch {
      // Timeout, recusa de conexão, JSON inválido: a conversa segue sem áudio.
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}

export type ChatAudioView =
  | { status: 'ready'; audio_key: string; artifact_id: string; url: string; engine: string | null; voice: string | null }
  | { status: 'pending'; audio_key: string }
  | { status: 'unavailable'; audio_key: string; reason: string };

export function chatAudioKey(sessionId: string, text: string): string {
  const digest = createHash('sha256').update(`${sessionId}\n${text}`).digest('hex').slice(0, 32);
  return `chataudio_${digest}`;
}

/** Falhas que valem cache curto: não re-sintetizar a mesma resposta a cada turno. */
const TRANSIENT_FAILURES = new Set(['voice_unavailable', 'voice_failed', 'voice_timeout', 'queue_full']);

/** Gera e persiste a fala das respostas do agente. */
export class ChatVoiceService {
  private readonly inFlight = new Set<string>();
  /** Fila FIFO: `enqueue` não dispara síntese sem vaga (B1). */
  private readonly queue: Array<{ key: string; text: string }> = [];
  private running = 0;

  constructor(
    private readonly store: SessionStore,
    private readonly artifacts: FileArtifactStore,
    private readonly voice: ReplyVoicePort = new UnavailableReplyVoice(),
    private readonly limits: ChatVoiceLimits = CHAT_VOICE_LIMITS,
  ) {}

  get enabled(): boolean {
    return this.voice.enabled;
  }

  /** Quantas sínteses estão em voo + na fila (para testes/monitoração). */
  get pendingCount(): number {
    return this.running + this.queue.length;
  }

  /**
   * Estado atual + disparo da síntese quando ainda não existe.
   *
   * Limites (B1 do parecer): cota por sessão, fila com concorrência máxima e
   * recusa explícita (`rate_limited`) quando estoura — a rota é anônima e cada
   * fala custa CPU no audio-service.
   */
  enqueue(sessionId: string, text: string): ChatAudioView {
    // A fala é o texto da tela sem formatação; a chave do cache é calculada
    // sobre o texto FALADO (mesma fala → mesma chave, mesmo com negrito mudado).
    const spoken = truncateForSpeech(plainSpeechText(text), this.limits.maxChars);
    const key = chatAudioKey(sessionId, spoken);
    const existing = this.store.getChatAudio(key);
    if (existing && existing.status === 'ready') return this.view(existing);
    if (this.inFlight.has(key)) return { status: 'pending', audio_key: key };

    const refuse = (reason: string): ChatAudioView => {
      if (existing?.status === 'unavailable' && existing.reason === reason) return this.view(existing);
      this.store.upsertChatAudio({ audioKey: key, sessionId, status: 'unavailable' });
      this.store.failChatAudio(key, reason);
      return this.view(this.store.getChatAudio(key) ?? { audio_key: key, session_id: sessionId, status: 'unavailable', reason });
    };

    if (!this.voice.enabled) return refuse('voice_disabled');
    // Falha recente do motor: não re-sintetiza a mesma resposta a cada turno (B3).
    if (existing?.status === 'unavailable' && existing.reason && TRANSIENT_FAILURES.has(existing.reason)) {
      const failedAt = Date.parse(existing.updated_at ?? existing.created_at ?? '');
      const fresh = Number.isFinite(failedAt) && Date.now() - failedAt < this.limits.failureTtlMs;
      if (fresh) return this.view(existing);
    }
    if (!spoken) return refuse('empty_text');
    // Cota por sessão de falas VIVAS (N2 do parecer r2): `ready` consumido e
    // `pending` em andamento contam; recusa e falha do motor não gastam a cota —
    // uma rajada não pode deixar a própria sessão muda nem um audio-service
    // fora do ar bloquear a sessão para sempre. O expurgo da sessão apaga as
    // linhas junto, então a cota acompanha a vida da sessão (7 dias).
    if (this.store.countChatAudio(sessionId) >= this.limits.sessionQuota) return refuse('rate_limited');
    // Fila cheia: recusa em vez de enfileirar trabalho infinito.
    if (this.running >= this.limits.concurrency && this.queue.length >= this.limits.queueMax) {
      return refuse('rate_limited');
    }
    this.store.upsertChatAudio({ audioKey: key, sessionId, status: 'pending' });
    this.queue.push({ key, text: spoken });
    this.drain();
    return { status: 'pending', audio_key: key };
  }

  /** Puxa trabalho da fila respeitando a concorrência máxima. */
  private drain(): void {
    while (this.running < this.limits.concurrency && this.queue.length > 0) {
      const next = this.queue.shift()!;
      if (this.inFlight.has(next.key)) continue;
      this.running += 1;
      this.start(next.key, next.text);
    }
  }

  /** Leitura do estado (polling do chat). `undefined` = chave desconhecida. */
  get(audioKey: string): ChatAudioView | undefined {
    const record = this.store.getChatAudio(audioKey);
    return record ? this.view(record) : undefined;
  }

  /** Só para testes: aguarda a fila e as sínteses em voo. */
  async settle(): Promise<void> {
    for (let guard = 0; guard < 2000; guard += 1) {
      if (this.inFlight.size === 0 && this.queue.length === 0 && this.running === 0) return;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
  }

  private start(key: string, text: string): void {
    this.inFlight.add(key);
    void (async () => {
      try {
        const speech = await this.voice.synthesize(text);
        if (!speech) {
          this.store.failChatAudio(key, 'voice_unavailable');
          return;
        }
        const meta = await this.artifacts.save({ bytes: speech.bytes, contentType: speech.contentType });
        this.store.completeChatAudio(key, {
          artifactId: meta.artifact_id,
          engine: speech.engine,
          voice: speech.voice,
        });
      } catch (error) {
        const reason = error && typeof error === 'object' && 'code' in error ? String((error as ApiError).code) : 'voice_failed';
        this.store.failChatAudio(key, reason);
      } finally {
        this.inFlight.delete(key);
        this.running -= 1;
        this.drain();
      }
    })();
  }

  private view(record: ChatAudioRecord): ChatAudioView {
    if (record.status === 'ready' && record.artifact_id) {
      // O artefato pode ter expirado (retenção de 7 dias): honestidade primeiro.
      const meta = this.artifacts.getMetadata(record.artifact_id);
      if (!meta) {
        return { status: 'unavailable', audio_key: record.audio_key, reason: 'expired' };
      }
      return {
        status: 'ready',
        audio_key: record.audio_key,
        artifact_id: record.artifact_id,
        url: `/api/memorial/artifacts/${encodeURIComponent(record.artifact_id)}`,
        engine: record.engine ?? null,
        voice: record.voice ?? null,
      };
    }
    if (record.status === 'pending') return { status: 'pending', audio_key: record.audio_key };
    return { status: 'unavailable', audio_key: record.audio_key, reason: record.reason ?? 'voice_unavailable' };
  }
}
