import type { ReplyVoicePort, SynthesizedSpeech } from './chatVoiceService.js';

/**
 * Voz do agente pelo sidecar `memorial-voice` (25/dez/2026).
 *
 * Por que sidecar: o Phonon (`ptts`, runtime Rust com binding Python) é uma
 * biblioteca Python e o memorial-api é Node; e o Kevinny definiu que o
 * `audio-service` fica só como API de voz genérica, não carrega nada do
 * Memorial. O `memorial-voice` fala HTTP na rede interna e devolve WAV 24 kHz.
 *
 * O Phonon é SÓ o text-to-speech da conversa: a vinheta continua no fluxo de
 * sempre (Fish/OmniVoice).
 */
export interface PhononVoiceConfig {
  /** URL interna do sidecar, ex.: http://memorial-voice:8077 */
  baseUrl?: string;
  /** Chave interna simples (só rede interna; não é token de nuvem). */
  apiKey?: string;
  /** Voz do catálogo Phonon — a homologada é "Davi". */
  voice?: string;
  /** Teto de espera da síntese (o sidecar mede RTF ~0,4; 20 s é folgado). */
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export class PhononVoice implements ReplyVoicePort {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly voice: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(config: PhononVoiceConfig = {}) {
    this.baseUrl = (config.baseUrl ?? process.env.MEMORIAL_VOICE_URL ?? '').replace(/\/+$/, '');
    this.apiKey = config.apiKey ?? process.env.MEMORIAL_VOICE_API_KEY ?? '';
    // Voz é configuração (nunca constante no código): MEMORIAL_CHAT_VOICE=Davi.
    this.voice = (config.voice ?? process.env.MEMORIAL_CHAT_VOICE ?? '').trim();
    this.timeoutMs = config.timeoutMs ?? Number(process.env.MEMORIAL_CHAT_VOICE_TIMEOUT_MS ?? 20000);
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  get enabled(): boolean {
    return Boolean(this.baseUrl && this.apiKey && this.voice);
  }

  /**
   * Devolve a fala sintetizada ou `null` (nunca lança para o visitante): o
   * ChatVoiceService marca `unavailable`, o texto na tela fica, e o cache de
   * falha de 60 s evita re-sintetizar a mesma resposta a cada turno.
   */
  async synthesize(text: string): Promise<SynthesizedSpeech | null> {
    if (!this.enabled || !text.trim()) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImpl(`${this.baseUrl}/synthesize`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-internal-key': this.apiKey,
        },
        body: JSON.stringify({ text, voice: this.voice }),
        signal: controller.signal,
      });
      if (!response.ok) return null;
      const buffer = Buffer.from(await response.arrayBuffer());
      // WAV começa com "RIFF"; qualquer outra coisa (JSON de erro, html de proxy)
      // não é fala — melhor ficar sem voz do que tocar lixo.
      if (buffer.length < 44 || buffer.subarray(0, 4).toString('latin1') !== 'RIFF') return null;
      return {
        bytes: buffer,
        contentType: response.headers.get('content-type') ?? 'audio/wav',
        engine: 'phonon-40m-pt',
        voice: this.voice,
      };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}
