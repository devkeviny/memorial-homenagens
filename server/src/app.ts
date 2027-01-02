import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { AudioServiceJobAdapter } from './adapters/audioServiceJob.js';
import { FileArtifactStore } from './artifacts/fileArtifactStore.js';
import { assertVoiceSelectable, MemoryVoiceCatalog } from './catalog/voiceCatalog.js';
import { ConfigError } from './config/env.js';
import { createSafeLogger } from './http/safeLog.js';
import { DisabledJobPort, type JobPort } from './jobs/jobPort.js';
import {
  CHAT_RATE_DEFAULT,
  SESSIONS_RATE_DEFAULT,
  RateLimiter,
  clientIp,
  sendTooManyRequests,
} from './http/rateLimit.js';
import { WhisperTranscriber, isSupportedAudioMime } from './services/whisperTranscribe.js';
import { JobPoller } from './jobs/jobPoller.js';
import {
  ApiError,
  buildCard,
  computeDataHash,
  hashToken,
  validateCardData,
  type CardData,
  type MemorialJob,
  type MemorialSession,
  type MusicSelection,
  type VoiceCatalog,
} from './types.js';
import { AtendimentoService, type AtendimentoPort } from './services/atendimentoService.js';
import { CHAT_VOICE_LIMITS, ChatVoiceService, type ReplyVoicePort } from './services/chatVoiceService.js';
import { CHAT_CHOICES, CHAT_GREETING } from './services/chatGreeting.js';
import { VinhetaService } from './services/vinhetaService.js';
import { RetentionPurger } from './services/retentionPurge.js';
import {
  SupabaseAuthService,
  DisabledSupabaseAuth,
  type SupabaseAuthPort,
  validEmail,
  type SupabaseUser,
} from './services/supabaseAuth.js';
import {
  SupabaseHistoryService,
  DisabledSupabaseHistory,
  type UserHistoryPort,
} from './services/supabaseHistory.js';
import {
  SupabaseArteService,
  MemoryArteStore,
  DisabledArteHistory,
  type ArtePort,
  type ArteCodigo,
} from './services/arteHistory.js';
import { SqliteSessionStore } from './store/sqliteStore.js';
import type { SessionStore } from './store/sessionStore.js';

export type RequestHandler = (req: IncomingMessage, res: ServerResponse) => void;

export interface MemorialRuntimeOptions {
  store?: SqliteSessionStore;
  catalog?: VoiceCatalog;
  jobPort?: JobPort;
  /** Adapter real do audio-service (busca/catálogo/vozes + JobPort). */
  audioAdapter?: AudioServiceJobAdapter;
  /** Chave escopada das ferramentas internas do agente (MCP). */
  toolsKey?: string;
  /** Supabase do histórico por usuário (C3/SPEC 007); ausente = portas desligadas. */
  supabaseAuth?: SupabaseAuthPort;
  supabaseHistory?: UserHistoryPort;
  /** SPEC 008: persistência do CÓDIGO da arte (tabela `homenagens.artes`). */
  arteHistory?: ArtePort;
  supabaseUrl?: string;
  supabasePublishableKey?: string;
  supabaseSecretKey?: string;
  atendimento?: AtendimentoPort;
  atendimentoService?: AtendimentoService;
  /** Rate limits do chat e da criação de sessão (spec 006 Task 1; teste injeta). */
  chatRate?: { max: number; windowMs: number };
  sessionsRate?: { max: number; windowMs: number };
  /** Origem do site autorizada no CORS (spec 006 Task 2); ausente = sem CORS. */
  allowedOrigin?: string;
  /** Transcritor do áudio do visitante (spec 006 Task 5); ausente = rota 503. */
  whisper?: WhisperTranscriber;
  /** Voz das respostas do agente no chat (audio-service). */
  replyVoice?: ReplyVoicePort;
  chatVoice?: ChatVoiceService;
  /** Tetos da fala do chat (B1/B2/B3) — só para teste; em produção vale o ambiente. */
  chatVoiceLimits?: Partial<import('./services/chatVoiceService.js').ChatVoiceLimits>;
  audioEnabled?: boolean;
  artifactDir?: string;
  dbPath?: string;
  nodeEnv?: 'development' | 'test' | 'production';
  logger?: (line: string) => void;
}

export interface MemorialRuntime {
  handler: RequestHandler;
  store: SqliteSessionStore;
  catalog: VoiceCatalog;
  jobPort: JobPort;
  audioAdapter?: AudioServiceJobAdapter;
  toolsKey?: string;
  poller: JobPoller;
  artifacts: FileArtifactStore;
  atendimento: AtendimentoService;
  chatVoice: ChatVoiceService;
  vinheta: VinhetaService;
  retention: RetentionPurger;
  audioEnabled: boolean;
  /** Supabase do histórico por usuário (C3/SPEC 007); ausente = rotas 503. */
  supabaseAuth: SupabaseAuthPort;
  supabaseHistory: UserHistoryPort;
  /** SPEC 008: persistência do CÓDIGO da arte (template/textos/framing). */
  arteHistory: ArtePort;
  /** Rate limiters do atendimento (spec 006 Task 1). */
  chatRate: RateLimiter;
  sessionsRate: RateLimiter;
  /** Origem autorizada no CORS (spec 006, Task 2). */
  allowedOrigin?: string;
  /** Transcritor do áudio do visitante (spec 006, Task 5). */
  whisper?: WhisperTranscriber;
  close(): void;
}

class UnavailableAtendimentoAdapter implements AtendimentoPort {
  async respond(): Promise<unknown> {
    throw new Error('Atendimento não configurado');
  }
}

function json(res: ServerResponse, status: number, body: unknown): number {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    // Headers de segurança (spec 006, Task 2): toda resposta JSON é API —
    // nunca deve renderizar em frame, nem ser sniffada como outro tipo.
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
  });
  res.end(JSON.stringify(body));
  return status;
}

function bearer(req: IncomingMessage): string | undefined {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return undefined;
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header.trim());
  return match?.[1];
}

function readJson(req: IncomingMessage, limit = 16 * 1024): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk: Buffer) => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += bytes.length;
      if (size > limit) {
        // Não destrói o socket: o cliente precisa receber o 413.
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      if (!tooLarge) chunks.push(bytes);
    });
    req.on('end', () => {
      if (tooLarge) {
        reject(new ApiError('invalid_data', 'Payload JSON excede 16 KB', 413));
        return;
      }
      if (size === 0) {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new ApiError('invalid_data', 'JSON inválido', 400));
      }
    });
    req.on('error', reject);
  });
}

/** Lê o corpo BINÁRIO com teto (upload do áudio do visitante — spec 006 Task 5). */
function readBinary(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk: Buffer) => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += bytes.length;
      if (size > limit) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      if (!tooLarge) chunks.push(bytes);
    });
    req.on('end', () => {
      if (tooLarge) {
        reject(new ApiError('invalid_data', 'Áudio excede o tamanho permitido', 413));
        return;
      }
      resolve(Buffer.concat(chunks));
    });
    req.on('error', reject);
  });
}

function plainSession(session: MemorialSession, progress?: Partial<CardData>): Record<string, unknown> {
  return {
    session_id: session.session_id,
    data_version: session.data_version,
    status: session.status,
    data: session.data,
    // Progresso da conversa (SPEC 008 p2, 02/01/2027): o que o agente já coletou
    // no atendimento, mesmo sem o card completo — a página de personalização
    // preenche TODOS os campos (nome, datas, frase, cerimônia) num lugar só.
    ...(progress && Object.keys(progress).length > 0 ? { progress } : {}),
    data_hash: session.data ? computeDataHash(session.data) : undefined,
    confirmed_at: session.confirmed_at,
    confirmation_expires_at: session.confirmation_expires_at,
    receipt_id: session.confirmation_receipt_id ?? null,
  };
}

const PUBLIC_METRIC_KEYS = [
  'lufs',
  'true_peak_dbtp',
  'duck_measured_db',
  'duck_target_db',
  'duration_s',
  'cached',
  'render_id',
  'voice_music_ratio_db',
];

function publicMetrics(job: MemorialJob): Record<string, unknown> | null {
  if (!job.metrics) return null;
  const out: Record<string, unknown> = {};
  for (const key of PUBLIC_METRIC_KEYS) {
    if (job.metrics[key] !== undefined) out[key] = job.metrics[key];
  }
  return Object.keys(out).length > 0 ? out : null;
}

function publicJob(job: MemorialJob, artifacts: FileArtifactStore): Record<string, unknown> {
  const first = job.artifacts?.[0];
  const persisted = first ? Boolean(artifacts.getMetadata(first.artifact_id)) : false;
  const durationS = typeof job.metrics?.duration_s === 'number' ? job.metrics.duration_s : undefined;
  return {
    job_id: job.job_id,
    status: job.status,
    error: job.error ?? null,
    duration_ms: first?.duration_ms ?? (durationS !== undefined ? Math.round(durationS * 1000) : null),
    artifact_url: persisted && first ? `/api/memorial/artifacts/${encodeURIComponent(first.artifact_id)}` : null,
    render_id: job.render_id ?? null,
    engine_used: job.engine_used ?? null,
    adjustment_of: job.adjustment_of ?? null,
    metrics: publicMetrics(job),
    artifacts: (job.artifacts ?? []).map((artifact) => ({
      artifact_id: artifact.artifact_id,
      duration_ms: artifact.duration_ms,
      persisted: Boolean(artifacts.getMetadata(artifact.artifact_id)),
    })),
  };
}

function requireToken(store: SessionStore, token: string | undefined): MemorialSession {
  if (!token) throw new ApiError('invalid_session', 'Sessão inválida', 401);
  const session = store.findSessionByToken(hashToken(token));
  if (!session) throw new ApiError('invalid_session', 'Sessão inválida', 401);
  return session;
}

function requireOwnedSession(
  store: SessionStore,
  token: string | undefined,
  sessionId: string,
): MemorialSession {
  const auth = requireToken(store, token);
  const target = store.getSession(sessionId);
  if (!target) throw new ApiError('job_not_found', 'Sessão não encontrada', 404);
  if (target.session_id !== auth.session_id) throw new ApiError('forbidden', 'Posse de sessão não autorizada', 403);
  return target;
}

/** UUID v4 canônico — formato do device-id anônimo (C5/SPEC 007). */
const DEVICE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * C5/SPEC 007: identidade anônima do dispositivo (header `x-memorial-device-id`).
 * Nunca é credencial: só âncora de correlação (sessão/conversa/jobs/artefatos
 * do MESMO navegador). Valor fora do padrão UUID v4 é ignorado, jamais
 * propagado (nem em log).
 */
function deviceFromRequest(req: IncomingMessage): string | undefined {
  const raw = req.headers['x-memorial-device-id'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === 'string' && DEVICE_ID_RE.test(value) ? value : undefined;
}

function ownedArtifact(runtime: MemorialRuntime, sessionId: string, artifactId: string): boolean {
  if (runtime.store.sessionOwnsChatAudio(sessionId, artifactId)) return true;
  return runtime.store
    .listJobs(sessionId)
    .some((job) => job.artifacts?.some((artifact) => artifact.artifact_id === artifactId) ?? false);
}

/**
 * C5: posse de artefato pelo DISPOSITIVO — todas as sessões ancoradas no mesmo
 * device-id (o visitante que volta pelo mesmo navegador reencontra os áudios
 * que criou, mesmo depois de a sessão antiga ter expirado). Só vale quando a
 * sessão autenticada é do mesmo dispositivo do header (nunca de terceiros).
 */
function deviceOwnsArtifact(runtime: MemorialRuntime, deviceId: string, artifactId: string): boolean {
  if (!deviceId) return false;
  for (const session of runtime.store.listSessionsByDevice(deviceId)) {
    if (ownedArtifact(runtime, session.session_id, artifactId)) return true;
  }
  return false;
}

/** Validador do JWT do usuário do Supabase (rotas C3 de usuário). */
async function requireUser(runtime: MemorialRuntime, token: string | undefined): Promise<SupabaseUser> {
  if (!token) throw new ApiError('user_unauthenticated', 'Faça login para ver seu histórico', 401);
  const user = await runtime.supabaseAuth.getUser(token);
  if (!user) throw new ApiError('user_unauthenticated', 'Sessão de usuário inválida ou expirada', 401);
  return user;
}

function routePattern(pathname: string): string {
  if (pathname === '/healthz') return '/healthz';
  if (pathname === '/api/memorial/voices') return '/api/memorial/voices';
  if (pathname === '/api/memorial/sessions') return '/api/memorial/sessions';
  if (pathname === '/api/memorial/chat') return '/api/memorial/chat';
  if (pathname === '/api/memorial/chat/audio') return '/api/memorial/chat/audio';
  if (pathname === '/api/memorial/chat/greeting') return '/api/memorial/chat/greeting';
  if (/^\/api\/memorial\/chat\/audio\/[A-Za-z0-9_]+$/.test(pathname)) return '/api/memorial/chat/audio/:key';
  if (pathname === '/api/memorial/history') return '/api/memorial/history';
  if (pathname === '/api/memorial/auth/magiclink') return '/api/memorial/auth/magiclink';
  if (pathname === '/api/memorial/auth/verify') return '/api/memorial/auth/verify';
  if (pathname === '/api/memorial/user/history') return '/api/memorial/user/history';
  if (pathname === '/api/memorial/user/vinhetas') return '/api/memorial/user/vinhetas';
  if (pathname === '/api/memorial/vinheta/generate') return '/api/memorial/vinheta/generate';
  if (/^\/api\/memorial\/arte$/.test(pathname)) return '/api/memorial/arte';
  if (/^\/api\/memorial\/sessions\/[^/]+\/arte$/.test(pathname)) return '/api/memorial/sessions/:id/arte';
  if (pathname === '/api/memorial/music/catalog') return '/api/memorial/music/catalog';
  if (pathname === '/api/memorial/music/search') return '/api/memorial/music/search';
  if (pathname === '/api/memorial/music/confirm') return '/api/memorial/music/confirm';
  if (/^\/api\/memorial\/jobs\/[^/]+\/adjust$/.test(pathname)) return '/api/memorial/jobs/:id/adjust';
  if (/^\/internal\/tools\/[^/]+$/.test(pathname)) return '/internal/tools/:name';
  if (/^\/api\/memorial\/sessions\/[^/]+\/data$/.test(pathname)) return '/api/memorial/sessions/:id/data';
  if (/^\/api\/memorial\/sessions\/[^/]+\/confirm$/.test(pathname)) return '/api/memorial/sessions/:id/confirm';
  if (/^\/api\/memorial\/sessions\/[^/]+$/.test(pathname)) return '/api/memorial/sessions/:id';
  if (/^\/api\/memorial\/jobs\/[^/]+$/.test(pathname)) return '/api/memorial/jobs/:id';
  if (/^\/api\/memorial\/artifacts\/[^/]+$/.test(pathname)) return '/api/memorial/artifacts/:id';
  return 'unmatched';
}

function buildCardSafe(session: MemorialSession) {
  if (!session.data) return undefined;
  return buildCard(session.data, session.data_version);
}

/**
 * Resolve a confirmação de música contra a fonte real: catálogo precisa
 * existir; YouTube é canonicalizado pela busca (o título/canal gravados
 * são os do candidato que o visitante viu, nunca texto livre do cliente).
 */
async function resolveMusicConfirmation(
  runtime: MemorialRuntime,
  body: Record<string, unknown>,
): Promise<MusicSelection | null> {
  if (body.musica === null || body.remove === true) return null;
  if (!runtime.audioAdapter) throw new ApiError('music_unavailable', 'Música indisponível', 503);
  const catalogId = body.catalog_id;
  const youtubeUrl = body.youtube_url;
  if (typeof catalogId === 'string' && catalogId.trim()) {
    const tracks = await runtime.audioAdapter.listCatalog();
    const track = tracks.find((t) => t.id === catalogId.trim());
    if (!track) throw new ApiError('music_not_found', 'Música não encontrada no catálogo', 404);
    return { fonte: 'catalogo', catalog_id: track.id, titulo: track.title };
  }
  if (typeof youtubeUrl === 'string' && youtubeUrl.trim()) {
    const result = await runtime.audioAdapter.searchMusic(youtubeUrl.trim(), 1);
    const candidate = result.candidates[0];
    if (!candidate || !candidate.url) throw new ApiError('music_not_found', 'Vídeo não encontrado', 404);
    return {
      fonte: 'youtube',
      youtube_url: candidate.url,
      titulo: candidate.title,
      canal: candidate.uploader,
    };
  }
  throw new ApiError('invalid_data', 'Informe catalog_id ou youtube_url', 400);
}

function toolsAuthorized(runtime: MemorialRuntime, req: IncomingMessage): boolean {
  if (!runtime.toolsKey) return false;
  const header = req.headers['x-memorial-tools-key'];
  if (typeof header !== 'string' || header.length !== runtime.toolsKey.length) return false;
  return timingSafeEqual(Buffer.from(header), Buffer.from(runtime.toolsKey));
}

/**
 * Ferramentas fechadas do agente memorial (Fase 4). Conjunto fixo, sem
 * shell/FFmpeg livre: cada operação valida sessão e, para gerar, exige o
 * recibo emitido no clique de confirmação do visitante.
 */
async function handleTool(
  runtime: MemorialRuntime,
  req: IncomingMessage,
  send: (status: number, body: unknown) => number,
  name: string,
): Promise<number> {
  if (!toolsAuthorized(runtime, req)) {
    return send(401, { error: { code: 'invalid_session', message: 'Não autorizado' } });
  }
  if (name === '_stats' && req.method === 'GET') {
    return send(200, { counters: runtime.audioAdapter?.counters ?? null });
  }
  if (name === 'purge_expired') {
    if (req.method !== 'POST') return send(405, { error: { code: 'method_not_allowed', message: 'Método não permitido' } });
    return send(200, { ok: true, result: runtime.retention.run() });
  }
  if (req.method !== 'POST') {
    return send(405, { error: { code: 'method_not_allowed', message: 'Método não permitido' } });
  }
  const body = (await readJson(req)) as Record<string, unknown> | undefined;
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError('invalid_data', 'Corpo inválido', 400);
  const sessionId = body.session_id;
  if (typeof sessionId !== 'string' || !sessionId) throw new ApiError('invalid_data', 'session_id é obrigatório', 400);
  const session = runtime.store.getSession(sessionId);
  if (!session) throw new ApiError('invalid_session', 'Sessão inválida', 401);
  const adapter = runtime.audioAdapter;

  switch (name) {
    case 'buscar_musica': {
      if (!adapter) throw new ApiError('music_unavailable', 'Busca de música indisponível', 503);
      const termo = body.termo;
      if (typeof termo !== 'string' || !termo.trim()) throw new ApiError('invalid_data', 'termo é obrigatório', 400);
      const result = await adapter.searchMusic(termo.trim(), 3);
      return send(200, { ok: true, result });
    }
    case 'listar_catalogo': {
      if (!adapter) throw new ApiError('music_unavailable', 'Catálogo indisponível', 503);
      const tracks = await adapter.listCatalog();
      return send(200, { ok: true, result: { tracks } });
    }
    case 'listar_vozes': {
      const catalogo = runtime.catalog.listPublicVoices();
      const servico = adapter ? await adapter.listServiceVoices() : [];
      const vozesServico = servico.map((v) => ({
        id: typeof v.id === 'string' ? v.id : typeof v.voice_id === 'string' ? v.voice_id : undefined,
        name: typeof v.name === 'string' ? v.name : undefined,
        language: typeof v.language === 'string' ? v.language : undefined,
        kind: typeof v.kind === 'string' ? v.kind : undefined,
      }));
      return send(200, {
        ok: true,
        result: {
          padrao_pt_br: { motores: ['fish-v1 (primeiro)', 'omnivoice (fallback)'], generos: ['voz-solene-feminina', 'voz-solene-masculina'] },
          catalogo_homologado: catalogo,
          vozes_servico: vozesServico,
        },
      });
    }
    case 'confirmar_musica': {
      const musica = await resolveMusicConfirmation(runtime, body);
      const { session: updated, versioned } = runtime.store.setMusicSelectionBySession(sessionId, musica);
      return send(200, {
        ok: true,
        result: {
          musica,
          versioned,
          confirmation_card: updated.data ? buildCard(updated.data, updated.data_version) : null,
        },
      });
    }
    case 'gerar_vinheta': {
      const reciboId = body.recibo_id;
      if (typeof reciboId !== 'string' || !reciboId) {
        throw new ApiError('receipt_invalid', 'Recibo de confirmação obrigatório', 403);
      }
      const owner = runtime.store.findSessionByReceipt(reciboId);
      if (!owner || owner.session_id !== sessionId) {
        throw new ApiError('receipt_invalid', 'Recibo não pertence à sessão', 403);
      }
      const result = await runtime.vinheta.generateAuthorized({
        receiptId: reciboId,
        audioEnabled: runtime.audioEnabled,
      });
      return send(202, { ok: true, result });
    }
    case 'ajustar_vinheta': {
      const jobId = body.job_id;
      if (typeof jobId !== 'string' || !jobId) throw new ApiError('invalid_data', 'job_id é obrigatório', 400);
      const result = await runtime.vinheta.adjust({
        sessionId,
        jobId,
        overrides: body.overrides,
        audioEnabled: runtime.audioEnabled,
      });
      return send(202, { ok: true, result });
    }
    case 'status_vinheta': {
      const jobId = body.job_id;
      if (typeof jobId !== 'string' || !jobId) throw new ApiError('invalid_data', 'job_id é obrigatório', 400);
      const job = runtime.store.getJob(jobId);
      if (!job) throw new ApiError('job_not_found', 'Job não encontrado', 404);
      if (job.session_id !== sessionId) throw new ApiError('forbidden', 'Job não pertence à sessão', 403);
      return send(200, { ok: true, result: publicJob(job, runtime.artifacts) });
    }
    // ===== SPEC 008: código da arte via agente (foto é OPCIONAL) =====
    case 'salvar_arte': {
      const arte = body.arte;
      if (!arte || typeof arte !== 'object' || Array.isArray(arte)) {
        throw new ApiError('invalid_data', 'arte é obrigatório', 400);
      }
      const raw = arte as Record<string, unknown>;
      const templateId = raw.template_id;
      if (typeof templateId !== 'string' || !templateId.trim()) {
        throw new ApiError('invalid_data', 'template_id é obrigatório', 400);
      }
      const codigo: ArteCodigo = {
        template_id: templateId.trim(),
        nome: typeof raw.nome === 'string' ? raw.nome : '',
        datas: typeof raw.datas === 'string' ? raw.datas : '',
        frase: typeof raw.frase === 'string' ? raw.frase : '',
        ...(typeof raw.cerimonia === 'string' && raw.cerimonia ? { cerimonia: raw.cerimonia } : {}),
        ...(typeof raw.foto_zoom === 'number' && Number.isFinite(raw.foto_zoom) ? { foto_zoom: raw.foto_zoom } : {}),
        ...(typeof raw.foto_pos_x === 'number' && Number.isFinite(raw.foto_pos_x) ? { foto_pos_x: raw.foto_pos_x } : {}),
        ...(typeof raw.foto_pos_y === 'number' && Number.isFinite(raw.foto_pos_y) ? { foto_pos_y: raw.foto_pos_y } : {}),
      };
      const ok = await runtime.arteHistory.saveArte({
        sessionId,
        deviceId: session.device_id ?? null,
        arte: codigo,
      });
      return send(200, { ok: true, result: { arte: codigo, persistido: ok } });
    }
    case 'consultar_arte': {
      const salvo = await runtime.arteHistory.getArte(sessionId);
      return send(200, { ok: true, result: { arte: salvo } });
    }
    default:
      return send(404, { error: { code: 'not_found', message: 'Ferramenta não encontrada' } });
  }
}

async function handle(
  req: IncomingMessage,
  res: ServerResponse,
  runtime: MemorialRuntime,
): Promise<number> {
  // CORS restrito (spec 006, Task 2): só o domínio do site recebe
  // Access-Control-Allow-Origin — API pública SEM "*" (evita abuso de origem
  // arbitrária com credenciais de sessão). Pré-voo responde direto.
  const origin = req.headers.origin;
  const allowedOrigin = runtime.allowedOrigin;
  if (allowedOrigin) {
    if (origin && origin === allowedOrigin) {
      res.setHeader('access-control-allow-origin', allowedOrigin);
      res.setHeader('vary', 'Origin');
      res.setHeader('access-control-allow-headers', 'authorization, content-type, x-memorial-device-id');
      res.setHeader('access-control-allow-methods', 'GET, POST, PATCH, OPTIONS');
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'cache-control': 'no-store' });
      res.end();
      return 204;
    }
  }
  const url = new URL(req.url ?? '/', 'http://localhost');
  const path = url.pathname;
  const method = req.method ?? 'GET';
  const send = (status: number, body: unknown): number => json(res, status, body);
  const unauthorized = () => send(401, { error: { code: 'invalid_session', message: 'Sessão inválida' } });

  if (path === '/healthz') {
    if (method !== 'GET') return send(405, { error: { code: 'method_not_allowed', message: 'Método não permitido' } });
    return send(200, { status: 'ok' });
  }

  if (path === '/api/memorial/voices') {
    if (method !== 'GET') return send(405, { error: { code: 'method_not_allowed', message: 'Método não permitido' } });
    const voices = runtime.catalog.listPublicVoices();
    return send(200, {
      voices,
      default_mode: { mode: 'default_pt_br', label: 'Narração padrão PT-BR' },
      preselected: null,
      has_catalog: voices.length > 0,
    });
  }

  if (path === '/api/memorial/sessions') {
    if (method !== 'POST') return send(405, { error: { code: 'method_not_allowed', message: 'Método não permitido' } });
    // Rate limit por IP (spec 006, Task 1): rota anônima que cria linha no SQLite.
    const sessionsLimit = runtime.sessionsRate.take(`sessions:${clientIp(req)}`);
    if (!sessionsLimit.allowed) { sendTooManyRequests(res, sessionsLimit.retryAfterSeconds); return 429; }
    const created = runtime.store.createSession(undefined, deviceFromRequest(req));
    return send(201, {
      session_id: created.session.session_id,
      session_token: created.session_token,
      data_version: created.session.data_version,
      status: created.session.status,
    });
  }

  const sessionDataMatch = /^\/api\/memorial\/sessions\/([^/]+)\/data$/.exec(path);
  const sessionConfirmMatch = /^\/api\/memorial\/sessions\/([^/]+)\/confirm$/.exec(path);
  const sessionMatch = /^\/api\/memorial\/sessions\/([^/]+)$/.exec(path);
  const jobMatch = /^\/api\/memorial\/jobs\/([^/]+)$/.exec(path);
  const artifactMatch = /^\/api\/memorial\/artifacts\/([^/]+)$/.exec(path);
  const token = bearer(req);

  if (sessionDataMatch && method === 'PATCH') {
    const sessionId = sessionDataMatch[1]!;
    requireOwnedSession(runtime.store, token, sessionId);
    const body = (await readJson(req)) as Record<string, unknown> | undefined;
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError('invalid_data', 'Corpo inválido', 400);
    const data = body.data;
    const version = body.data_version;
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new ApiError('invalid_data', 'data inválida', 400);
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 0) throw new ApiError('invalid_data', 'data_version inválida', 400);
    validateCardData(data as CardData);
    assertVoiceSelectable(data as CardData, runtime.catalog, 'write');
    const result = runtime.store.updateCardData(sessionId, token!, data as CardData, version);
    if (result.status === 'not_found') throw new ApiError('job_not_found', 'Sessão não encontrada', 404);
    if (result.status === 'version_conflict') {
      throw new ApiError('version_conflict', 'Versão dos dados mudou', 409, { current_version: result.current_version });
    }
    return send(200, plainSession(result.session, runtime.store.getChatProgress(sessionId, token!)));
  }

  if (sessionConfirmMatch && method === 'POST') {
    const sessionId = sessionConfirmMatch[1]!;
    const session = requireOwnedSession(runtime.store, token, sessionId);
    if (!session.data) throw new ApiError('incomplete_data', 'Card incompleto; confirme após completar os dados', 409);
    assertVoiceSelectable(session.data, runtime.catalog, 'confirm');
    const body = (await readJson(req)) as Record<string, unknown> | undefined;
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError('invalid_data', 'Corpo inválido', 400);
    const version = body.data_version;
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 0) throw new ApiError('invalid_data', 'data_version inválida', 400);
    const result = runtime.store.confirm(sessionId, token!, version);
    if (result.status === 'not_found') throw new ApiError('job_not_found', 'Sessão não encontrada', 404);
    const current = runtime.store.getSession(sessionId)!;
    return send(200, {
      confirmation_token: result.confirmation_token,
      receipt_id: result.receipt_id,
      data_version: result.data_version,
      data_hash: result.data_hash,
      confirmed_at: result.confirmed_at,
      expires_at: current.confirmation_expires_at,
    });
  }

  if (sessionMatch && method === 'GET') {
    requireOwnedSession(runtime.store, token, sessionMatch[1]!);
    const session = runtime.store.getSession(sessionMatch[1]!)!;
    return send(200, plainSession(session, runtime.store.getChatProgress(session.session_id, token!)));
  }

  // ===== SPEC 008: código da arte (foto é OPCIONAL — nunca no servidor) =====
  // O visitante grava o CÓDIGO da arte (template, textos, framing de
  // zoom/posição) no MESMO registro da conversa (tabela `homenagens`, coluna
  // `artes jsonb`, vínculo por sessão dentro do JSON). Sem foto: quando não
  // há foto, a vinheta é gerada igual com o placeholder do template — a
  // ausência nunca bloqueia. O PNG nunca é guardado; a imagem é re-renderizada.
  const arteMatch = /^\/api\/memorial\/sessions\/([^/]+)\/arte$/.exec(path);
  if (arteMatch && method === 'PUT') {
    const sessionId = arteMatch[1]!;
    const session = requireOwnedSession(runtime.store, token, sessionId);
    const body = (await readJson(req)) as Record<string, unknown> | undefined;
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError('invalid_data', 'Corpo inválido', 400);
    const rawArte = body.arte;
    if (!rawArte || typeof rawArte !== 'object' || Array.isArray(rawArte)) {
      throw new ApiError('invalid_data', 'arte é obrigatório', 400);
    }
    const arte = rawArte as Record<string, unknown>;
    const templateId = arte.template_id;
    if (typeof templateId !== 'string' || !templateId.trim()) {
      throw new ApiError('invalid_data', 'template_id é obrigatório', 400);
    }
    const codigo: ArteCodigo = {
      template_id: templateId.trim(),
      nome: typeof arte.nome === 'string' ? arte.nome : '',
      datas: typeof arte.datas === 'string' ? arte.datas : '',
      frase: typeof arte.frase === 'string' ? arte.frase : '',
      ...(typeof arte.cerimonia === 'string' && arte.cerimonia ? { cerimonia: arte.cerimonia } : {}),
      ...(typeof arte.foto_zoom === 'number' && Number.isFinite(arte.foto_zoom) ? { foto_zoom: arte.foto_zoom } : {}),
      ...(typeof arte.foto_pos_x === 'number' && Number.isFinite(arte.foto_pos_x) ? { foto_pos_x: arte.foto_pos_x } : {}),
      ...(typeof arte.foto_pos_y === 'number' && Number.isFinite(arte.foto_pos_y) ? { foto_pos_y: arte.foto_pos_y } : {}),
    };
    const ok = await runtime.arteHistory.saveArte({
      sessionId,
      deviceId: session.device_id ?? null,
      arte: codigo,
    });
    return send(200, { ok: true, arte: codigo, persistido: ok });
  }
  if (arteMatch && method === 'GET') {
    requireOwnedSession(runtime.store, token, arteMatch[1]!);
    const salvo = await runtime.arteHistory.getArte(arteMatch[1]!);
    return send(200, { ok: true, arte: salvo });
  }

  if (path === '/api/memorial/chat' && method === 'POST') {
    // Rate limit por sessão (spec 006, Task 1): cada mensagem dispara TTS e
    // chamada ao gateway — teto antes do trabalho caro, sem destruir a sessão.
    const chatBodyProbe = (await readJson(req)) as Record<string, unknown> | undefined;
    if (!chatBodyProbe || typeof chatBodyProbe !== 'object' || Array.isArray(chatBodyProbe)) throw new ApiError('invalid_data', 'Corpo inválido', 400);
    const probeSession = chatBodyProbe.session_id;
    if (typeof probeSession !== 'string' || !probeSession) throw new ApiError('invalid_data', 'session_id e message são obrigatórios', 400);
    const chatLimit = runtime.chatRate.take(`chat:${probeSession}`);
    if (!chatLimit.allowed) { sendTooManyRequests(res, chatLimit.retryAfterSeconds); return 429; }
    const body = chatBodyProbe;
    const sessionId = body.session_id;
    const message = body.message;
    if (typeof sessionId !== 'string' || typeof message !== 'string') throw new ApiError('invalid_data', 'session_id e message são obrigatórios', 400);
    requireOwnedSession(runtime.store, token, sessionId);
    const result = await runtime.atendimento.chat(sessionId, token!, message);
    // Toda resposta do agente ganha voz: o áudio é sintetizado no audio-service
    // e servido como artefato da sessão (o cliente faz polling em chat/audio).
    const replyAudio = runtime.chatVoice.enqueue(sessionId, result.reply);
    return send(200, { ...result, reply_audio: replyAudio });
  }

  if (path === '/api/memorial/chat/audio' && method === 'POST') {
    // Upload do áudio do visitante (spec 006, Task 5 — 006.4): autenticado
    // pela SESSÃO, mime de áudio, teto de 2 MB, rate limit próprio. A chave
    // do Whisper fica no servidor; o texto vira `message` do atendimento.
    if (!runtime.whisper) throw new ApiError('audio_unavailable', 'Transcrição indisponível', 503);
    const audioAuth = requireToken(runtime.store, token);
    const audioLimit = runtime.chatRate.take(`chataudio:${audioAuth.session_id}`);
    if (!audioLimit.allowed) { sendTooManyRequests(res, audioLimit.retryAfterSeconds); return 429; }
    const raw = await readBinary(req, 2 * 1024 * 1024);
    const contentType = String(req.headers['content-type'] ?? '');
    const mimeFromPart = /content-type:\s*([^\r\n]+)/i.exec(contentType === 'multipart/form-data' || contentType.startsWith('multipart/form-data') ? '' : contentType)?.[1];
    const declaredMime = mimeFromPart?.trim() ?? contentType;
    // Em multipart, o mime do arquivo está na parte; extraímos do corpo.
    const partMimeMatch = /content-type:\s*(audio\/[a-z0-9.+-]+)/i.exec(raw.toString('latin1').slice(0, 4096));
    const mime = partMimeMatch?.[1] ?? (declaredMime.startsWith('audio/') ? declaredMime : 'audio/wav');
    if (!isSupportedAudioMime(mime)) {
      throw new ApiError('invalid_data', 'Formato de áudio não suportado', 422);
    }
    const fileMatch = /filename="([^"]+)"/.exec(raw.toString('latin1').slice(0, 4096));
    const filename = fileMatch?.[1] ?? 'audio.wav';
    // Corta o corpo multipart: tudo entre o primeiro \r\n\r\n e o último boundary.
    let bytes = raw;
    if (contentType.startsWith('multipart/form-data')) {
      const start = raw.indexOf('\r\n\r\n');
      const boundaryIndex = raw.lastIndexOf(Buffer.from('\r\n--'));
      if (start !== -1 && boundaryIndex > start) bytes = raw.subarray(start + 4, boundaryIndex);
    }
    let texto: string;
    try {
      texto = await runtime.whisper.transcribe(bytes, mime, filename);
    } catch {
      // Erro do gateway é opaco: sem chave, sem URL, sem detalhe — só acolhimento.
      throw new ApiError('transcription_failed', 'Não consegui ouvir o áudio agora; pode tentar de novo?', 502);
    }
    if (texto.length > 2000) throw new ApiError('invalid_data', 'Áudio muito longo', 422);
    const resultado = await runtime.atendimento.chat(audioAuth.session_id, token!, texto);
    return send(200, { ...resultado, text: texto });
  }

  if (path === '/api/memorial/chat/greeting' && method === 'POST') {
    // Abertura PRONTA do servidor (SPEC 007 RF1, 29/dez/2026): texto e botões
    // pré-definidos respondem no primeiro paint — alvo < 500 ms, ZERO
    // dependência de LLM. O agente só assume DEPOIS do primeiro input do
    // visitante (a conversa que ele abre vive no histórico da sessão). O
    // enqueue da fala continua: o áudio pode ser gerado em background, mas o
    // texto/botões nunca esperam por ele.
    const auth = requireToken(runtime.store, token);
    return send(200, {
      reply: CHAT_GREETING,
      reply_audio: runtime.chatVoice.enqueue(auth.session_id, CHAT_GREETING),
      choices: CHAT_CHOICES,
    });
  }

  if (path === '/api/memorial/vinheta/generate' && method === 'POST') {
    const auth = requireToken(runtime.store, token);
    const body = (await readJson(req)) as Record<string, unknown> | undefined;
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError('invalid_data', 'Corpo inválido', 400);
    const sessionId = body.session_id;
    const confirmationToken = body.confirmation_token;
    const version = body.data_version;
    if (typeof sessionId !== 'string') throw new ApiError('invalid_data', 'session_id inválido', 400);
    if (typeof confirmationToken !== 'string' || !confirmationToken) throw new ApiError('confirmation_required', 'Confirmação obrigatória', 409);
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 0) throw new ApiError('invalid_data', 'data_version inválida', 400);
    if (sessionId !== auth.session_id) throw new ApiError('forbidden', 'Posse de sessão não autorizada', 403);
    const result = await runtime.vinheta.generate({
      sessionId,
      sessionToken: token!,
      confirmationToken,
      dataVersion: version,
      audioEnabled: runtime.audioEnabled,
    });
    return send(result.httpStatus, {
      job_id: result.job_id,
      status: result.status,
      replayed: result.replayed,
      provider_job_id: result.provider_job_id ?? null,
      render_id: result.render_id ?? null,
    });
  }

  // --- Música (Fase 4): catálogo, busca e confirmação do candidato ---
  if (path === '/api/memorial/music/catalog' && method === 'GET') {
    requireToken(runtime.store, token);
    if (!runtime.audioAdapter) throw new ApiError('music_unavailable', 'Catálogo de músicas indisponível', 503);
    const tracks = await runtime.audioAdapter.listCatalog();
    return send(200, { tracks });
  }

  if (path === '/api/memorial/music/search' && method === 'POST') {
    const body = (await readJson(req)) as Record<string, unknown> | undefined;
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError('invalid_data', 'Corpo inválido', 400);
    const sessionId = body.session_id;
    const query = body.query;
    if (typeof sessionId !== 'string' || typeof query !== 'string' || !query.trim()) {
      throw new ApiError('invalid_data', 'session_id e query são obrigatórios', 400);
    }
    requireOwnedSession(runtime.store, token, sessionId);
    if (!runtime.audioAdapter) throw new ApiError('music_unavailable', 'Busca de música indisponível', 503);
    const limit = typeof body.limit === 'number' ? Math.min(10, Math.max(1, Math.trunc(body.limit))) : 3;
    const result = await runtime.audioAdapter.searchMusic(query.trim(), limit);
    return send(200, result);
  }

  if (path === '/api/memorial/music/confirm' && method === 'POST') {
    const body = (await readJson(req)) as Record<string, unknown> | undefined;
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError('invalid_data', 'Corpo inválido', 400);
    const sessionId = body.session_id;
    if (typeof sessionId !== 'string') throw new ApiError('invalid_data', 'session_id inválido', 400);
    requireOwnedSession(runtime.store, token, sessionId);
    const musica = await resolveMusicConfirmation(runtime, body);
    const { session, versioned } = runtime.store.setMusicSelection(sessionId, token!, musica);
    return send(200, {
      session: plainSession(session),
      versioned,
      confirmation_card: session.data ? buildCardSafe(session) : undefined,
    });
  }

  const adjustMatch = /^\/api\/memorial\/jobs\/([^/]+)\/adjust$/.exec(path);
  if (adjustMatch && method === 'POST') {
    const auth = requireToken(runtime.store, token);
    const body = (await readJson(req)) as Record<string, unknown> | undefined;
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError('invalid_data', 'Corpo inválido', 400);
    const result = await runtime.vinheta.adjust({
      sessionId: auth.session_id,
      sessionToken: token!,
      jobId: adjustMatch[1]!,
      overrides: body.overrides,
      audioEnabled: runtime.audioEnabled,
    });
    return send(result.httpStatus, {
      job_id: result.job_id,
      status: result.status,
      replayed: result.replayed,
      provider_job_id: result.provider_job_id ?? null,
      render_id: result.render_id ?? null,
    });
  }

  // --- Ferramentas internas do agente (MCP): chave escopada, rede interna ---
  const toolsMatch = /^\/internal\/tools\/([a-z_]+)$/.exec(path);
  if (toolsMatch) {
    return handleTool(runtime, req, send, toolsMatch[1]!);
  }

  if (jobMatch && method === 'GET') {
    const auth = requireToken(runtime.store, token);
    const job = runtime.store.getJob(jobMatch[1]!);
    if (!job) throw new ApiError('job_not_found', 'Job não encontrado', 404);
    if (job.session_id !== auth.session_id) throw new ApiError('forbidden', 'Posse de job não autorizada', 403);
    return send(200, publicJob(job, runtime.artifacts));
  }

  if (/^\/api\/memorial\/chat\/audio\/[A-Za-z0-9_]+$/.test(path) && method === 'GET') {
    const auth = requireToken(runtime.store, token);
    const audioKey = path.slice('/api/memorial/chat/audio/'.length);
    const view = runtime.chatVoice.get(audioKey);
    if (!view) throw new ApiError('audio_not_found', 'Áudio não encontrado', 404);
    const record = runtime.store.getChatAudio(audioKey);
    if (!record || record.session_id !== auth.session_id) throw new ApiError('audio_not_found', 'Áudio não encontrado', 404);
    if (view.status === 'pending') return send(202, view);
    if (view.status === 'unavailable' && view.reason === 'rate_limited') {
      // B1 do parecer: rota anônima não pode virar minerador de TTS.
      res.setHeader('retry-after', '30');
      return send(429, view);
    }
    return send(200, view);
  }

  if (path === '/api/memorial/history' && method === 'GET') {
    const auth = requireToken(runtime.store, token);
    // C5/SPEC 007: o histórico do navegador cobre TODAS as sessões ancoradas
    // no mesmo device-id — não só a sessão corrente. Sem header (ou com valor
    // inválido) o comportamento é o de antes: só a sessão autenticada.
    const deviceId = deviceFromRequest(req);
    const deviceSessions = deviceId && auth.device_id === deviceId
      ? runtime.store.listSessionsByDevice(deviceId).map((session) => session.session_id)
      : [];
    const sessionIds = deviceSessions.includes(auth.session_id)
      ? deviceSessions
      : [auth.session_id, ...deviceSessions];
    const seen = new Set<string>();
    const jobs = sessionIds
      .flatMap((id) => runtime.store.listJobs(id))
      .filter((job) => {
        if (seen.has(job.job_id)) return false;
        seen.add(job.job_id);
        return true;
      })
      .map((job) => publicJob(job, runtime.artifacts));
    return send(200, { jobs });
  }

  // --- C3/SPEC 007 (RF5): login leve + histórico por usuário no Supabase ----

  if (path === '/api/memorial/auth/magiclink' && method === 'POST') {
    if (!runtime.supabaseAuth || runtime.supabaseAuth instanceof DisabledSupabaseAuth) {
      throw new ApiError('auth_unavailable', 'Login indisponível neste ambiente', 503);
    }
    const body = (await readJson(req)) as Record<string, unknown> | undefined;
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError('invalid_data', 'Corpo inválido', 400);
    const email = body.email;
    if (!validEmail(email)) throw new ApiError('invalid_email', 'Informe um e-mail válido', 422);
    // Rate limit por IP: o envio de e-mail é caro e a rota é anônima.
    const limit = runtime.sessionsRate.take(`magiclink:${clientIp(req)}`);
    if (!limit.allowed) { sendTooManyRequests(res, limit.retryAfterSeconds); return 429; }
    const redirectTo = typeof body.redirect_to === 'string' && /^https:\/\//.test(body.redirect_to)
      ? body.redirect_to
      : undefined;
    const sent = await runtime.supabaseAuth.sendMagicLink(email, redirectTo ?? '');
    if (!sent) throw new ApiError('auth_send_failed', 'Não foi possível enviar o link agora. Tente novamente.', 502);
    return send(200, { ok: true, message: 'Link enviado. Abra o e-mail e toque em "Entrar".' });
  }

  if (path === '/api/memorial/auth/verify' && method === 'POST') {
    if (!runtime.supabaseAuth || runtime.supabaseAuth instanceof DisabledSupabaseAuth) {
      throw new ApiError('auth_unavailable', 'Login indisponível neste ambiente', 503);
    }
    const body = (await readJson(req)) as Record<string, unknown> | undefined;
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError('invalid_data', 'Corpo inválido', 400);
    const tokenHash = body.token_hash;
    const type = body.type === 'signup' ? 'signup' : 'magiclink';
    if (typeof tokenHash !== 'string' || !/^[A-Za-z0-9_-]{10,256}$/.test(tokenHash)) {
      throw new ApiError('invalid_data', 'Token de login inválido', 422);
    }
    const session = await runtime.supabaseAuth.verifyOtpToken(tokenHash, type);
    if (!session) throw new ApiError('invalid_login', 'Link de login inválido ou expirado', 401);
    return send(200, {
      user: session.user,
      access_token: session.access_token,
      refresh_token: session.refresh_token,
      expires_at: session.expires_at,
    });
  }

  if (path === '/api/memorial/user/history' && method === 'GET') {
    if (!runtime.supabaseHistory || runtime.supabaseHistory instanceof DisabledSupabaseHistory) {
      throw new ApiError('user_history_unavailable', 'Histórico por usuário indisponível neste ambiente', 503);
    }
    const user = await requireUser(runtime, token);
    const vinhetas = await runtime.supabaseHistory.listVinhetas(user.user_id);
    return send(200, { vinhetas });
  }

  if (path === '/api/memorial/user/vinhetas' && method === 'POST') {
    if (!runtime.supabaseHistory || runtime.supabaseHistory instanceof DisabledSupabaseHistory) {
      throw new ApiError('user_history_unavailable', 'Histórico por usuário indisponível neste ambiente', 503);
    }
    const user = await requireUser(runtime, token);
    const body = (await readJson(req)) as Record<string, unknown> | undefined;
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError('invalid_data', 'Corpo inválido', 400);
    const jobId = body.job_id;
    if (typeof jobId !== 'string' || !/^[A-Za-z0-9_-]{6,64}$/.test(jobId)) {
      throw new ApiError('invalid_data', 'job_id inválido', 422);
    }
    // Posse: o job concluído TEM que pertencer a uma sessão autenticada por
    // Bearer local (session_token no corpo) — o Authorization é o JWT do
    // usuário (Supabase). Sem posse, 403: nunca salvamos vinheta de sessão
    // anônima de terceiros no histórico do usuário.
    const sessionToken = body.session_token;
    if (typeof sessionToken !== 'string' || !/^\S{10,256}$/.test(sessionToken)) {
      throw new ApiError('invalid_data', 'session_token inválido', 422);
    }
    const auth = requireToken(runtime.store, sessionToken);
    const job = runtime.store.getJob(jobId);
    if (!job || job.session_id !== auth.session_id) {
      throw new ApiError('forbidden', 'Job não pertence à sua sessão', 403);
    }
    if (job.status !== 'done') throw new ApiError('job_not_done', 'A vinheta ainda não está pronta', 409);
    const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim().slice(0, 200) : 'Homenagem em áudio';
    const durationMs = typeof body.duration_ms === 'number' && Number.isFinite(body.duration_ms) ? Math.round(body.duration_ms) : null;
    const metadata = typeof body.metadata === 'object' && body.metadata !== null && !Array.isArray(body.metadata)
      ? body.metadata as Record<string, unknown>
      : {};
    // O artefato salvo é a URL canônica da API (o download continua autenticado
    // por Bearer de sessão — nunca expõe bytes públicos).
    const artifactUrl = typeof body.artifact_url === 'string' && /^\/api\/memorial\/artifacts\/artifact_[0-9a-f]{32}$/.test(body.artifact_url)
      ? body.artifact_url
      : null;
    const saved = await runtime.supabaseHistory.saveVinheta({
      user_id: user.user_id,
      job_id: jobId,
      title,
      artifact_url: artifactUrl,
      duration_ms: durationMs,
      metadata,
    });
    if (!saved) throw new ApiError('user_history_write_failed', 'Não foi possível salvar no histórico agora', 502);
    return send(201, { ok: true });
  }

  if (artifactMatch && method === 'GET') {
    const auth = requireToken(runtime.store, token);
    const artifactId = artifactMatch[1]!;
    const metadata = runtime.artifacts.getMetadata(artifactId);
    if (!metadata) throw new ApiError('artifact_not_found', 'Artefato não encontrado', 404);
    const device = deviceFromRequest(req);
    // C5: a posse pelo device-id só vale quando a própria sessão autenticada
    // foi criada pelo MESMO dispositivo (o device-id não é credencial).
    const ownsDeviceArtifacts = Boolean(device && auth.device_id === device && deviceOwnsArtifact(runtime, device, artifactId));
    if (!ownsDeviceArtifacts && !ownedArtifact(runtime, auth.session_id, artifactId)) {
      throw new ApiError('forbidden', 'Posse de artefato não autorizada', 403);
    }
    const record = runtime.artifacts.get(artifactId);
    if (!record) throw new ApiError('artifact_not_found', 'Artefato não encontrado', 404);
    res.writeHead(200, {
      'content-type': record.contentType,
      'content-length': record.bytes.length,
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
    });
    res.end(record.bytes);
    return 200;
  }

  return send(404, { error: { code: 'not_found', message: 'Rota não encontrada' } });
}

export function createMemorialServer(runtime: MemorialRuntime) {
  return createServer(runtime.handler);
}

export function createMemorialRuntime(options: MemorialRuntimeOptions = {}): MemorialRuntime {
  const nodeEnv = options.nodeEnv ?? (process.env.NODE_ENV === 'production' ? 'production' : 'test');
  if (nodeEnv === 'production') {
    if (!options.atendimento && !options.atendimentoService) {
      throw new ConfigError('produção exige AtendimentoPort real (não use FakeAtendimento)');
    }
    if (!options.jobPort) {
      throw new ConfigError('produção exige JobPort real (DisabledJobPort quando áudio está desligado)');
    }
    if (!options.artifactDir && !process.env.MEMORIAL_ARTIFACT_DIR) {
      throw new ConfigError('produção exige MEMORIAL_ARTIFACT_DIR');
    }
    if (!options.dbPath && !options.store) {
      throw new ConfigError('produção exige dbPath/persistência');
    }
  }

  const store = options.store ?? new SqliteSessionStore(options.dbPath ?? (nodeEnv === 'production' ? './data/memorial.db' : ':memory:'));
  const catalog = options.catalog ?? new MemoryVoiceCatalog();
  const jobPort = options.jobPort ?? options.audioAdapter ?? new DisabledJobPort();
  const audioEnabled = options.audioEnabled ?? false;
  const artifactDir = options.artifactDir ?? (nodeEnv === 'production' ? process.env.MEMORIAL_ARTIFACT_DIR ?? './artifacts' : mkdtempSync(join(tmpdir(), 'memorial-artifacts-')));
  const artifacts = new FileArtifactStore(artifactDir, store);
  const logger = createSafeLogger(options.logger);
  const atendimento = options.atendimentoService ?? new AtendimentoService(
    store,
    options.atendimento ?? new UnavailableAtendimentoAdapter(),
    catalog,
    // Log estruturado do atendimento (formato da resposta, fallback) no mesmo
    // canal seguro dos demais eventos do servidor.
    { logger },
  );
  const chatVoice = options.chatVoice ?? new ChatVoiceService(store, artifacts, options.replyVoice, {
    ...CHAT_VOICE_LIMITS,
    ...(options.chatVoiceLimits ?? {}),
  });
  // Rate limit do atendimento (spec 006, Task 1): o chat dispara TTS + gateway
  // a cada mensagem e a criação de sessão é anônima — sem teto, viram minerador
  // e enchimento do SQLite. Janela por chave (sessão no chat, IP nas sessions).
  const chatRate = new RateLimiter(options.chatRate ?? CHAT_RATE_DEFAULT);
  const sessionsRate = new RateLimiter(options.sessionsRate ?? SESSIONS_RATE_DEFAULT);
  const vinheta = new VinhetaService(store, jobPort, catalog);
  const poller = new JobPoller(store, jobPort, artifacts, {
    logger: (event) => logger({ event: String(event.event ?? 'job.event') }),
  });
  const retention = new RetentionPurger(store, artifacts, {
    logger: (entry) => logger(entry),
  });
  // C3/SPEC 007: Supabase do histórico por usuário. Ausente = portas desligadas.
  const supabaseAuth = options.supabaseAuth
    ?? (options.supabaseUrl && options.supabasePublishableKey && options.supabaseSecretKey
      ? new SupabaseAuthService({
          baseUrl: options.supabaseUrl,
          publishableKey: options.supabasePublishableKey,
          secretKey: options.supabaseSecretKey,
        })
      : new DisabledSupabaseAuth());
  const supabaseHistory = options.supabaseHistory
    ?? (options.supabaseUrl && options.supabaseSecretKey
      ? new SupabaseHistoryService({ baseUrl: options.supabaseUrl, secretKey: options.supabaseSecretKey })
      : new DisabledSupabaseHistory());
  // SPEC 008: persistência do CÓDIGO da arte (tabela `homenagens.artes`).
  // Teste pode injetar a porta; produção usa o Supabase (secret key =
  // service_role — a RLS só abre UPDATE para service_role); dev/E2E sem
  // Supabase usa memória (o contrato das rotas continua provado).
  const arteHistory = options.arteHistory
    ?? (options.supabaseUrl && options.supabaseSecretKey
      ? new SupabaseArteService({ baseUrl: options.supabaseUrl, secretKey: options.supabaseSecretKey })
      : new MemoryArteStore());

  const runtime: MemorialRuntime = {
    handler: (req, res) => {
      const started = Date.now();
      const method = req.method ?? 'GET';
      const path = (() => {
        try {
          return new URL(req.url ?? '/', 'http://localhost').pathname;
        } catch {
          return 'unmatched';
        }
      })();
      void handle(req, res, runtime)
        .then((status) => {
          logger({ event: 'http.request', method, route: routePattern(path), status, duration_ms: Date.now() - started });
        })
        .catch((error: unknown) => {
          // O log registra o status que o cliente de fato recebeu (409 é 409, não 500).
          const status = error instanceof ApiError ? error.httpStatus : 500;
          if (error instanceof ApiError) {
            json(res, status, { error: { code: error.code, message: error.message } });
          } else {
            // C3: o log leva a causa (o 500 sem causa é indepurável em produção).
            console.error('[memorial-api] unhandled:', error instanceof Error ? (error.stack ?? error.message) : error);
            json(res, status, { error: { code: 'internal_error', message: 'Erro interno' } });
          }
          logger({ event: 'http.error', method, route: routePattern(path), status, duration_ms: Date.now() - started });
        });
    },
    store,
    catalog,
    jobPort,
    audioAdapter: options.audioAdapter,
    toolsKey: options.toolsKey,
    poller,
    artifacts,
    atendimento,
    chatVoice,
    vinheta,
    retention,
    audioEnabled,
    /** Rate limiters do atendimento (spec 006 Task 1) — o handler consome. */
    chatRate,
    sessionsRate,
    allowedOrigin: options.allowedOrigin,
    whisper: options.whisper,
    supabaseAuth,
    supabaseHistory,
    arteHistory,
    close: () => {
      poller.stop();
      retention.stop();
      store.close();
    },
  };
  return runtime;
}
