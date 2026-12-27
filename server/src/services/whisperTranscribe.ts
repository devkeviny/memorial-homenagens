/**
 * Transcrição do áudio do visitante (spec 006, Task 5 — 006.4):
 * Whisper Groq via OmniRoute, SEMPRE no servidor — a credencial nunca chega
 * ao cliente e nunca vai para log. Formato do gateway: OpenAI-compatible
 * (`POST {baseUrl}/audio/transcriptions`, multipart `file`+`model`).
 */
export interface WhisperTranscriberOptions {
  /** Base do gateway OmniRoute (ex.: https://omniroute.../v1). */
  readonly baseUrl: string;
  /** Chave STT do OmniRoute (env do servidor; nunca logada). */
  readonly apiKey: string;
  /** Modelo STT (default do ambiente: whisper-large-v3-turbo). */
  readonly model: string;
  readonly timeoutMs?: number;
}

const AUDIO_MIME = /^audio\/(wav|x-wav|ogg|mpeg|mp4|webm)$/;

export function isSupportedAudioMime(mime: string): boolean {
  return AUDIO_MIME.test(mime.trim().toLowerCase());
}

export class WhisperTranscriber {
  private readonly url: string;

  constructor(private readonly options: WhisperTranscriberOptions) {
    const base = options.baseUrl.replace(/\/+$/, '');
    this.url = `${base}/audio/transcriptions`;
  }

  /** Devolve o texto transcrito; erro vira ApiError na camada da rota. */
  async transcribe(bytes: Buffer, mime: string, filename = 'audio.wav'): Promise<string> {
    if (!isSupportedAudioMime(mime)) {
      throw new TypeError(`mime de áudio não suportado: ${mime}`);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.options.timeoutMs ?? 30_000);
    try {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(bytes)], { type: mime }), filename);
      form.append('model', this.options.model);
      const response = await fetch(this.url, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.options.apiKey}` },
        body: form,
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`gateway de transcrição respondeu ${response.status}`);
      }
      const body = (await response.json()) as { text?: unknown };
      if (typeof body.text !== 'string' || !body.text.trim()) {
        throw new Error('gateway não devolveu texto');
      }
      return body.text.trim();
    } finally {
      clearTimeout(timer);
    }
  }
}
