import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { FileArtifactStore } from './artifacts/fileArtifactStore.js';
import { assertVoiceSelectable, MemoryVoiceCatalog } from './catalog/voiceCatalog.js';
import { ConfigError } from './config/env.js';
import { createSafeLogger } from './http/safeLog.js';
import { DisabledJobPort, type JobPort } from './jobs/jobPort.js';
import {
  ApiError,
  computeDataHash,
  hashToken,
  validateCardData,
  type CardData,
  type MemorialJob,
  type MemorialSession,
  type VoiceCatalog,
} from './types.js';
import { AtendimentoService, type AtendimentoPort } from './services/atendimentoService.js';
import { VinhetaService } from './services/vinhetaService.js';
import { SqliteSessionStore } from './store/sqliteStore.js';
import type { SessionStore } from './store/sessionStore.js';

export type RequestHandler = (req: IncomingMessage, res: ServerResponse) => void;

export interface MemorialRuntimeOptions {
  store?: SqliteSessionStore;
  catalog?: VoiceCatalog;
  jobPort?: JobPort;
  atendimento?: AtendimentoPort;
  atendimentoService?: AtendimentoService;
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
  artifacts: FileArtifactStore;
  atendimento: AtendimentoService;
  vinheta: VinhetaService;
  audioEnabled: boolean;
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

function plainSession(session: MemorialSession): Record<string, unknown> {
  return {
    session_id: session.session_id,
    data_version: session.data_version,
    status: session.status,
    data: session.data,
    data_hash: session.data ? computeDataHash(session.data) : undefined,
    confirmed_at: session.confirmed_at,
    confirmation_expires_at: session.confirmation_expires_at,
  };
}

function publicJob(job: MemorialJob, artifacts: FileArtifactStore): Record<string, unknown> {
  const first = job.artifacts?.[0];
  const persisted = first ? Boolean(artifacts.getMetadata(first.artifact_id)) : false;
  return {
    job_id: job.job_id,
    status: job.status,
    error: job.error ?? null,
    duration_ms: first?.duration_ms ?? null,
    artifact_url: persisted && first ? `/api/memorial/artifacts/${encodeURIComponent(first.artifact_id)}` : null,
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

function ownedArtifact(runtime: MemorialRuntime, sessionId: string, artifactId: string): boolean {
  return runtime.store
    .listJobs(sessionId)
    .some((job) => job.artifacts?.some((artifact) => artifact.artifact_id === artifactId) ?? false);
}

function routePattern(pathname: string): string {
  if (pathname === '/healthz') return '/healthz';
  if (pathname === '/api/memorial/voices') return '/api/memorial/voices';
  if (pathname === '/api/memorial/sessions') return '/api/memorial/sessions';
  if (pathname === '/api/memorial/chat') return '/api/memorial/chat';
  if (pathname === '/api/memorial/history') return '/api/memorial/history';
  if (pathname === '/api/memorial/vinheta/generate') return '/api/memorial/vinheta/generate';
  if (/^\/api\/memorial\/sessions\/[^/]+\/data$/.test(pathname)) return '/api/memorial/sessions/:id/data';
  if (/^\/api\/memorial\/sessions\/[^/]+\/confirm$/.test(pathname)) return '/api/memorial/sessions/:id/confirm';
  if (/^\/api\/memorial\/sessions\/[^/]+$/.test(pathname)) return '/api/memorial/sessions/:id';
  if (/^\/api\/memorial\/jobs\/[^/]+$/.test(pathname)) return '/api/memorial/jobs/:id';
  if (/^\/api\/memorial\/artifacts\/[^/]+$/.test(pathname)) return '/api/memorial/artifacts/:id';
  return 'unmatched';
}

async function handle(
  req: IncomingMessage,
  res: ServerResponse,
  runtime: MemorialRuntime,
): Promise<number> {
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
    const created = runtime.store.createSession();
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
    return send(200, plainSession(result.session));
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
      data_version: result.data_version,
      data_hash: result.data_hash,
      confirmed_at: result.confirmed_at,
      expires_at: current.confirmation_expires_at,
    });
  }

  if (sessionMatch && method === 'GET') {
    requireOwnedSession(runtime.store, token, sessionMatch[1]!);
    return send(200, plainSession(runtime.store.getSession(sessionMatch[1]!)!));
  }

  if (path === '/api/memorial/chat' && method === 'POST') {
    const body = (await readJson(req)) as Record<string, unknown> | undefined;
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError('invalid_data', 'Corpo inválido', 400);
    const sessionId = body.session_id;
    const message = body.message;
    if (typeof sessionId !== 'string' || typeof message !== 'string') throw new ApiError('invalid_data', 'session_id e message são obrigatórios', 400);
    requireOwnedSession(runtime.store, token, sessionId);
    const result = await runtime.atendimento.chat(sessionId, token!, message);
    return send(200, result);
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
    });
  }

  if (jobMatch && method === 'GET') {
    const auth = requireToken(runtime.store, token);
    const job = runtime.store.getJob(jobMatch[1]!);
    if (!job) throw new ApiError('job_not_found', 'Job não encontrado', 404);
    if (job.session_id !== auth.session_id) throw new ApiError('forbidden', 'Posse de job não autorizada', 403);
    return send(200, publicJob(job, runtime.artifacts));
  }

  if (path === '/api/memorial/history' && method === 'GET') {
    const auth = requireToken(runtime.store, token);
    const jobs = runtime.store.listJobs(auth.session_id).map((job) => publicJob(job, runtime.artifacts));
    return send(200, { jobs });
  }

  if (artifactMatch && method === 'GET') {
    const auth = requireToken(runtime.store, token);
    const artifactId = artifactMatch[1]!;
    const metadata = runtime.artifacts.getMetadata(artifactId);
    if (!metadata) throw new ApiError('artifact_not_found', 'Artefato não encontrado', 404);
    if (!ownedArtifact(runtime, auth.session_id, artifactId)) throw new ApiError('forbidden', 'Posse de artefato não autorizada', 403);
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
  const jobPort = options.jobPort ?? new DisabledJobPort();
  const audioEnabled = options.audioEnabled ?? false;
  const artifactDir = options.artifactDir ?? (nodeEnv === 'production' ? process.env.MEMORIAL_ARTIFACT_DIR ?? './artifacts' : mkdtempSync(join(tmpdir(), 'memorial-artifacts-')));
  const artifacts = new FileArtifactStore(artifactDir, store);
  const atendimento = options.atendimentoService ?? new AtendimentoService(store, options.atendimento ?? new UnavailableAtendimentoAdapter(), catalog);
  const vinheta = new VinhetaService(store, jobPort, catalog);
  const logger = createSafeLogger(options.logger);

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
          if (error instanceof ApiError) {
            json(res, error.httpStatus, { error: { code: error.code, message: error.message } });
          } else {
            json(res, 500, { error: { code: 'internal_error', message: 'Erro interno' } });
          }
          logger({ event: 'http.error', method, route: routePattern(path), status: 500, duration_ms: Date.now() - started });
        });
    },
    store,
    catalog,
    jobPort,
    artifacts,
    atendimento,
    vinheta,
    audioEnabled,
    close: () => {
      store.close();
    },
  };
  return runtime;
}
