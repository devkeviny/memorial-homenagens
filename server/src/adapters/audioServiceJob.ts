import { createHash, createHmac, randomBytes } from 'node:crypto';

import {
  ApiError,
  buildNarrationText,
  canonicalJson,
  resolveVoiceSelection,
  sha256Hex,
  type CardData,
  type MemorialJob,
} from '../types.js';
import {
  AudioUnavailableError,
  type JobDispatchInput,
  type JobPollResult,
  type JobPort,
} from '../jobs/jobPort.js';

/**
 * Adapter real do audio-service (Fase 4/T4.2).
 *
 * Contrato com o gateway (vinheta/router.py + confirmation.py):
 * - `POST /v1/vinheta/jobs` exige um recibo `confirm_generate` assinado por
 *   ESTE serviço (o gateway não emite recibos): HMAC-SHA256 com
 *   VINHETA_CONFIRMATION_KEY sobre claims canônicos vinculados ao digest
 *   exato do corpo. Sem confirmação versionada no memorial-api, nenhum
 *   recibo é emitido e nenhuma chamada sai daqui.
 * - Voz: Fish primeiro (decisão do Estúdio, 16/dez/2026); falha do Fish
 *   cai para OmniVoice local com voice_design pelo gênero do card. O
 *   gateway também tem fallback Fish→OmniVoice em indisponibilidade.
 * - O artefato do provedor é efêmero e de download único: o poll baixa os
 *   bytes uma vez e o memorial-api persiste imediatamente.
 * - Erros são opacos: nenhum detalhe interno (URL, chave, corpo do
 *   provedor) vaza para o visitante ou para logs.
 */
export interface AudioServiceJobOptions {
  baseUrl: string;
  apiKey: string;
  /** Chave HMAC dos recibos (≥32 chars, distinta da apiKey). Só via env. */
  confirmationKey: string;
  presetId?: string;
  fetchFn?: typeof fetch;
  dispatchTimeoutMs?: number;
  pollTimeoutMs?: number;
  downloadTimeoutMs?: number;
}

export interface MusicCandidate {
  id: string;
  title: string;
  duration_s?: number;
  url: string;
  thumbnail?: string;
  uploader?: string;
}

export interface MusicSearchResult {
  query: string;
  is_direct_url: boolean;
  confirmation_prompt?: string;
  candidates: MusicCandidate[];
}

export interface CatalogTrack {
  id: string;
  title: string;
  artist?: string;
  duration_s?: number;
  chorus?: { start_s: number; end_s: number; confidence?: number };
}

export interface AudioCounters {
  dispatch_calls: number;
  poll_calls: number;
  download_calls: number;
  search_calls: number;
  catalog_calls: number;
  fallback_dispatches: number;
}

const FISH_MODEL = 'fish-v1';
const OMNI_MODEL = 'omnivoice';
const MAX_REDISPATCHES = 2;

interface Attempt {
  engine: string;
  redispatches: number;
  fallbackDone: boolean;
}

function base64url(bytes: Buffer): string {
  return bytes.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Digest idêntico ao do gateway: sha256 do JSON canônico (chaves ordenadas). */
export function requestDigest(body: Record<string, unknown>): string {
  return sha256Hex(canonicalJson(body));
}

/**
 * Faixa de teste/fixture do acervo (P0-4): "Piano Prova Frente C — Acervo Teste"
 * apareceu para visitante real na auditoria. Nunca deve ser listada.
 */
const TEST_FIXTURE_RE = /(^|[^a-z0-9])(teste|test|prova|fixture|demo)([^a-z0-9]|$)/i;

export function isTestFixtureTrack(track: { id?: string; title?: string; artist?: string }): boolean {
  const haystack = `${track.id ?? ''} ${track.title ?? ''} ${track.artist ?? ''}`;
  return TEST_FIXTURE_RE.test(haystack);
}

export class AudioServiceJobAdapter implements JobPort {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly confirmationKey: string;
  private readonly presetId: string;
  private readonly fetchFn: typeof fetch;
  private readonly dispatchTimeoutMs: number;
  private readonly pollTimeoutMs: number;
  private readonly downloadTimeoutMs: number;
  private readonly attempts = new Map<string, Attempt>();
  readonly counters: AudioCounters = {
    dispatch_calls: 0,
    poll_calls: 0,
    download_calls: 0,
    search_calls: 0,
    catalog_calls: 0,
    fallback_dispatches: 0,
  };

  constructor(options: AudioServiceJobOptions) {
    let parsed: URL;
    try {
      parsed = new URL(options.baseUrl);
    } catch {
      throw new AudioUnavailableError('Configuração de áudio inválida');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new AudioUnavailableError('Configuração de áudio inválida');
    }
    if (!options.apiKey || options.apiKey.trim().length < 8) {
      throw new AudioUnavailableError('Configuração de áudio inválida');
    }
    if (!options.confirmationKey || options.confirmationKey.length < 32) {
      throw new AudioUnavailableError('Configuração de áudio inválida');
    }
    if (options.confirmationKey === options.apiKey) {
      throw new AudioUnavailableError('Configuração de áudio inválida');
    }
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.apiKey = options.apiKey.trim();
    this.confirmationKey = options.confirmationKey;
    this.presetId = options.presetId?.trim() || 'velorio';
    this.fetchFn = options.fetchFn ?? fetch;
    this.dispatchTimeoutMs = options.dispatchTimeoutMs ?? 30_000;
    this.pollTimeoutMs = options.pollTimeoutMs ?? 15_000;
    this.downloadTimeoutMs = options.downloadTimeoutMs ?? 120_000;
  }

  isAvailable(): boolean {
    return true;
  }

  /** Emite o recibo assinado vinculado ao corpo exato do pedido. */
  signReceipt(body: Record<string, unknown>, nowSeconds = Math.floor(Date.now() / 1000)): string {
    const claims = {
      v: 1,
      event: 'confirm_generate',
      request_sha256: requestDigest(body),
      expires_at: nowSeconds + 240,
      nonce: randomBytes(16).toString('hex'),
    };
    const payload = Buffer.from(canonicalJson(claims), 'utf8');
    const signature = createHmac('sha256', this.confirmationKey).update(payload).digest();
    return `${base64url(payload)}.${base64url(signature)}`;
  }

  private ttsBlock(data: CardData, engine: string): Record<string, unknown> {
    const selection = resolveVoiceSelection(data);
    const text = buildNarrationText(data);
    if (selection.mode === 'catalog') {
      return {
        model: selection.engine === 'fish' ? FISH_MODEL : OMNI_MODEL,
        input: text,
        language: 'pt',
        response_format: 'wav',
        voice: selection.voice_profile_id,
      };
    }
    if (engine === FISH_MODEL) {
      // Fish (OpenRouter): sem voice_id inventado — voz padrão do provedor.
      return { model: FISH_MODEL, input: text, language: 'pt', response_format: 'wav' };
    }
    return {
      model: OMNI_MODEL,
      input: text,
      language: 'pt',
      response_format: 'wav',
      voice_design: { gender: data.voz === 'voz-solene-feminina' ? 'female' : 'male' },
    };
  }

  private buildBody(input: JobDispatchInput, engine: string, idempotencyKey: string): Record<string, unknown> {
    const musica = input.data.musica;
    // Fallback determinístico (P2 do diagnóstico t_e7ccfa5f): sem música
    // confirmada, usa o bed padrão do acervo quando a flag estiver no env
    // (vazio = comportamento atual, `type: none`). Não reabre o fluxo de
    // escolha de música no frontend.
    const defaultCatalogId = (process.env.AUDIO_DEFAULT_MUSIC_CATALOG_ID ?? '').trim();
    const music = musica
      ? musica.fonte === 'catalogo'
        ? { catalog_id: musica.catalog_id }
        : { youtube_url: musica.youtube_url }
      : defaultCatalogId
        ? { catalog_id: defaultCatalogId }
        : { type: 'none' };
    const body: Record<string, unknown> = {
      preset_id: this.presetId,
      tts: this.ttsBlock(input.data, engine),
      music,
      response_format: 'mp3',
      idempotency_key: idempotencyKey,
    };
    if (input.overrides && Object.keys(input.overrides).length > 0) {
      body.overrides = input.overrides;
    }
    return body;
  }

  private async postJob(body: Record<string, unknown>): Promise<string> {
    const receipt = this.signReceipt(body);
    const payload = JSON.stringify({ ...body, confirmation_receipt: receipt });
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        this.counters.dispatch_calls += 1;
        const response = await this.fetchFn(`${this.baseUrl}/v1/vinheta/jobs`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${this.apiKey}`,
          },
          body: payload,
          signal: AbortSignal.timeout(this.dispatchTimeoutMs),
        });
        if (response.status >= 500) {
          lastError = new AudioUnavailableError();
          continue;
        }
        if (!response.ok) {
          // 4xx é contrato/confirmação: não repetir, não vazar detalhe.
          throw new AudioUnavailableError('Pedido de áudio recusado');
        }
        const parsed = (await response.json().catch(() => null)) as { job_id?: unknown } | null;
        if (!parsed || typeof parsed.job_id !== 'string' || !parsed.job_id) {
          throw new AudioUnavailableError();
        }
        return parsed.job_id;
      } catch (error) {
        if (error instanceof AudioUnavailableError && error.message === 'Pedido de áudio recusado') throw error;
        lastError = error;
      }
    }
    void lastError;
    throw new AudioUnavailableError();
  }

  async createJob(input: JobDispatchInput): Promise<string> {
    const selection = resolveVoiceSelection(input.data);
    const engine = selection.mode === 'catalog' && selection.engine === 'omnivoice' ? OMNI_MODEL : FISH_MODEL;
    const providerJobId = await this.postJob(
      this.buildBody(input, engine, `memorial:${input.idempotencyKey}`),
    );
    this.attempts.set(input.jobId, { engine, redispatches: 0, fallbackDone: engine === OMNI_MODEL });
    return providerJobId;
  }

  private async redispatch(job: MemorialJob, engine: string, suffix: string): Promise<string> {
    if (!job.data) throw new AudioUnavailableError();
    this.counters.fallback_dispatches += 1;
    return this.postJob(
      this.buildBody(
        {
          jobId: job.job_id,
          dataVersion: job.data_version,
          dataHash: job.data_hash,
          data: job.data,
          overrides: job.overrides,
          idempotencyKey: job.idempotency_key,
        },
        engine,
        `memorial:${job.idempotency_key}:${suffix}`,
      ),
    );
  }

  async pollJob(job: MemorialJob): Promise<JobPollResult> {
    if (!job.provider_job_id) return { state: 'failed', code: 'provider_job_missing' };
    const attempt = this.attempts.get(job.job_id) ?? { engine: FISH_MODEL, redispatches: 0, fallbackDone: false };
    this.attempts.set(job.job_id, attempt);

    let payload: Record<string, unknown>;
    try {
      this.counters.poll_calls += 1;
      const response = await this.fetchFn(
        `${this.baseUrl}/v1/jobs/${encodeURIComponent(job.provider_job_id)}`,
        {
          headers: { authorization: `Bearer ${this.apiKey}` },
          signal: AbortSignal.timeout(this.pollTimeoutMs),
        },
      );
      if (response.status === 404) {
        // Job do provedor sumiu (restart do gateway): re-despacha uma vez
        // com o mesmo corpo (cache de render torna barato).
        if (attempt.redispatches < MAX_REDISPATCHES) {
          attempt.redispatches += 1;
          const providerJobId = await this.redispatch(job, attempt.engine, `rd${attempt.redispatches}`);
          return { state: 'pending', status: 'queued', providerJobId, engineUsed: attempt.engine };
        }
        return { state: 'failed', code: 'provider_job_lost' };
      }
      if (!response.ok) throw new AudioUnavailableError();
      payload = (await response.json()) as Record<string, unknown>;
    } catch (error) {
      if (error instanceof AudioUnavailableError) throw error;
      throw new AudioUnavailableError();
    }

    const status = typeof payload.status === 'string' ? payload.status : 'unknown';
    if (status === 'queued' || status === 'processing') {
      return { state: 'pending', status: status === 'queued' ? 'queued' : 'running' };
    }
    if (status === 'failed' || status === 'cancelled') {
      const providerCode =
        payload.error && typeof payload.error === 'object'
          ? String((payload.error as Record<string, unknown>).code ?? 'provider_failed')
          : 'provider_failed';
      // Fish primeiro: falha de síntese no Fish cai para OmniVoice local.
      if (!attempt.fallbackDone && attempt.engine === FISH_MODEL) {
        attempt.fallbackDone = true;
        attempt.engine = OMNI_MODEL;
        attempt.redispatches += 1;
        const providerJobId = await this.redispatch(job, OMNI_MODEL, 'omni');
        return { state: 'pending', status: 'queued', providerJobId, engineUsed: OMNI_MODEL };
      }
      return { state: 'failed', code: providerCode };
    }
    if (status !== 'done') return { state: 'pending', status: 'running' };

    // done: baixar o artefato de uso único imediatamente.
    const artifacts = Array.isArray(payload.artifacts) ? payload.artifacts : [];
    const vinheta = artifacts.find(
      (a) => a && typeof a === 'object' && (a as Record<string, unknown>).kind === 'vinheta',
    ) as Record<string, unknown> | undefined;
    const downloadPath = vinheta && typeof vinheta.download === 'string' ? vinheta.download : undefined;
    if (!downloadPath) return { state: 'failed', code: 'artifact_missing' };

    let bytes: Buffer;
    try {
      this.counters.download_calls += 1;
      const response = await this.fetchFn(`${this.baseUrl}${downloadPath}`, {
        signal: AbortSignal.timeout(this.downloadTimeoutMs),
      });
      if (!response.ok) throw new AudioUnavailableError();
      bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length === 0) throw new AudioUnavailableError();
    } catch {
      // Token de uso único pode ter sido consumido sem entrega: re-despacha
      // (o cache de render devolve o mesmo áudio) em vez de falhar o job.
      if (attempt.redispatches < MAX_REDISPATCHES) {
        attempt.redispatches += 1;
        const providerJobId = await this.redispatch(job, attempt.engine, `dl${attempt.redispatches}`);
        return { state: 'pending', status: 'queued', providerJobId, engineUsed: attempt.engine };
      }
      return { state: 'failed', code: 'download_failed' };
    }

    const qc = (payload.qc ?? {}) as Record<string, unknown>;
    const metrics = (qc.metrics ?? {}) as Record<string, unknown>;
    const vocal = (qc.vocal ?? {}) as Record<string, unknown>;
    const engineUsed =
      typeof vocal.engine === 'string' ? vocal.engine : typeof metrics.engine === 'string' ? metrics.engine : attempt.engine;
    return {
      state: 'done',
      bytes,
      contentType: 'audio/mpeg',
      renderId: typeof metrics.render_id === 'string' ? metrics.render_id : undefined,
      engineUsed,
      metrics: { ...metrics, engine_used: engineUsed },
    };
  }

  async searchMusic(query: string, limit = 3): Promise<MusicSearchResult> {
    this.counters.search_calls += 1;
    let response: Response;
    try {
      response = await this.fetchFn(`${this.baseUrl}/v1/vinheta/youtube/search`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.apiKey}` },
        body: JSON.stringify({ query, limit }),
        signal: AbortSignal.timeout(this.dispatchTimeoutMs),
      });
    } catch {
      throw new ApiError('music_search_failed', 'Busca de música indisponível', 502);
    }
    if (response.status === 400) throw new ApiError('invalid_data', 'Consulta de música inválida', 422);
    if (!response.ok) throw new ApiError('music_search_failed', 'Busca de música indisponível', 502);
    const parsed = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (!parsed || !Array.isArray(parsed.candidates)) {
      throw new ApiError('music_search_failed', 'Busca de música indisponível', 502);
    }
    return {
      query: String(parsed.query ?? query),
      is_direct_url: parsed.is_direct_url === true,
      confirmation_prompt: typeof parsed.confirmation_prompt === 'string' ? parsed.confirmation_prompt : undefined,
      candidates: (parsed.candidates as Array<Record<string, unknown>>).map((c) => ({
        id: String(c.id ?? ''),
        title: String(c.title ?? ''),
        duration_s: typeof c.duration_s === 'number' ? c.duration_s : undefined,
        url: String(c.url ?? ''),
        thumbnail: typeof c.thumbnail === 'string' ? c.thumbnail : undefined,
        uploader: typeof c.uploader === 'string' ? c.uploader : undefined,
      })),
    };
  }

  async listCatalog(): Promise<CatalogTrack[]> {
    this.counters.catalog_calls += 1;
    // P0-4: faixa de teste do desenvolvedor nunca chega ao visitante, mesmo que
    // o acervo do audio-service ainda exponha a fixture.
    let response: Response;
    try {
      response = await this.fetchFn(`${this.baseUrl}/v1/vinheta/catalog`, {
        headers: { authorization: `Bearer ${this.apiKey}` },
        signal: AbortSignal.timeout(this.pollTimeoutMs),
      });
    } catch {
      throw new ApiError('music_unavailable', 'Catálogo de músicas indisponível', 503);
    }
    if (!response.ok) throw new ApiError('music_unavailable', 'Catálogo de músicas indisponível', 503);
    const parsed = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (!parsed || !Array.isArray(parsed.tracks)) {
      throw new ApiError('music_unavailable', 'Catálogo de músicas indisponível', 503);
    }
    return (parsed.tracks as Array<Record<string, unknown>>).map((t) => ({
      id: String(t.id ?? ''),
      title: String(t.title ?? ''),
      artist: typeof t.artist === 'string' ? t.artist : undefined,
      duration_s: typeof t.duration_s === 'number' ? t.duration_s : undefined,
      chorus:
        t.chorus && typeof t.chorus === 'object'
          ? {
              start_s: Number((t.chorus as Record<string, unknown>).start_s ?? 0),
              end_s: Number((t.chorus as Record<string, unknown>).end_s ?? 0),
              confidence:
                typeof (t.chorus as Record<string, unknown>).confidence === 'number'
                  ? ((t.chorus as Record<string, unknown>).confidence as number)
                  : undefined,
            }
          : undefined,
    })).filter((track) => !isTestFixtureTrack(track));
  }

  /** Vozes reais do audio-service (referências + perfis) para as ferramentas. */
  async listServiceVoices(): Promise<Array<Record<string, unknown>>> {
    const out: Array<Record<string, unknown>> = [];
    for (const path of ['/v1/voices', '/v1/profiles']) {
      try {
        const response = await this.fetchFn(`${this.baseUrl}${path}`, {
          headers: { authorization: `Bearer ${this.apiKey}` },
          signal: AbortSignal.timeout(this.pollTimeoutMs),
        });
        if (!response.ok) continue;
        const parsed: unknown = await response.json().catch(() => null);
        const list = Array.isArray(parsed)
          ? parsed
          : parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>).voices)
            ? ((parsed as Record<string, unknown>).voices as unknown[])
            : [];
        for (const item of list) {
          if (item && typeof item === 'object') out.push(item as Record<string, unknown>);
        }
      } catch {
        // Listagem é informativa: falha de uma fonte não derruba a outra.
      }
    }
    return out;
  }
}

export function digestForTest(body: Record<string, unknown>): string {
  return createHash('sha256').update(canonicalJson(body)).digest('hex');
}
