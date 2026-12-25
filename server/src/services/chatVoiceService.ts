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
    this.model = config.model ?? process.env.MEMORIAL_CHAT_VOICE_MODEL ?? 'piper-v1';
    this.voice = config.voice ?? process.env.MEMORIAL_CHAT_VOICE ?? 'pt_BR-faber-medium';
    this.format = config.format ?? (process.env.MEMORIAL_CHAT_VOICE_FORMAT === 'wav' ? 'wav' : 'mp3');
    this.timeoutMs = config.timeoutMs ?? Number(process.env.MEMORIAL_CHAT_VOICE_TIMEOUT_MS ?? 20000);
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  get enabled(): boolean {
    return Boolean(this.baseUrl && this.apiKey);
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

/** Gera e persiste a fala das respostas do agente. */
export class ChatVoiceService {
  private readonly inFlight = new Set<string>();

  constructor(
    private readonly store: SessionStore,
    private readonly artifacts: FileArtifactStore,
    private readonly voice: ReplyVoicePort = new UnavailableReplyVoice(),
  ) {}

  get enabled(): boolean {
    return this.voice.enabled;
  }

  /** Estado atual + disparo da síntese quando ainda não existe. */
  enqueue(sessionId: string, text: string): ChatAudioView {
    const key = chatAudioKey(sessionId, text);
    const existing = this.store.getChatAudio(key);
    if (existing && existing.status === 'ready') {
      return this.view(existing);
    }
    if (existing && existing.status === 'pending' && this.inFlight.has(key)) {
      return { status: 'pending', audio_key: key };
    }
    if (!this.voice.enabled) {
      const record = this.store.upsertChatAudio({ audioKey: key, sessionId, status: 'unavailable' });
      this.store.failChatAudio(key, 'voice_disabled');
      return this.view(this.store.getChatAudio(key) ?? record);
    }
    if (existing?.status === 'unavailable' && existing.reason === 'voice_disabled') {
      // Motor indisponível na configuração: não fica tentando a cada turno.
      return this.view(existing);
    }
    this.store.upsertChatAudio({ audioKey: key, sessionId, status: 'pending' });
    this.start(key, text);
    return { status: 'pending', audio_key: key };
  }

  /** Leitura do estado (polling do chat). `undefined` = chave desconhecida. */
  get(audioKey: string): ChatAudioView | undefined {
    const record = this.store.getChatAudio(audioKey);
    return record ? this.view(record) : undefined;
  }

  /** Só para testes: aguarda as sínteses em voo. */
  async settle(): Promise<void> {
    while (this.inFlight.size > 0) {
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
