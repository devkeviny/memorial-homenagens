import {
  ApiError,
  CONFIRMATION_TTL_MS,
  computeDataHash,
  computeIdempotencyKey,
  hashToken,
  newConfirmationToken,
  newJobId,
  newSessionId,
  newSessionToken,
  type CardData,
  type MemorialJob,
  type MemorialSession,
} from '../types.js';
import type {
  BeginGenerationResult,
  ConfirmResult,
  CreateJobTxInput,
  CreateSessionResult,
  SessionStore,
  UpdateDataResult,
} from './sessionStore.js';

function cloneSession(session: MemorialSession): MemorialSession {
  return { ...session, data: session.data ? { ...session.data } : undefined };
}

function cloneJob(job: MemorialJob): MemorialJob {
  return { ...job, artifacts: job.artifacts ? [...job.artifacts] : undefined };
}

function nowIso(now?: string): string {
  return now ?? new Date().toISOString();
}

export class MemorySessionStore implements SessionStore {
  readonly kind = 'memory' as const;
  private readonly sessions = new Map<string, MemorialSession>();
  private readonly jobs = new Map<string, MemorialJob>();
  private readonly jobsByKey = new Map<string, string>();

  createSession(now?: string): CreateSessionResult {
    const timestamp = nowIso(now);
    const sessionToken = newSessionToken();
    const session: MemorialSession = {
      session_id: newSessionId(),
      data_version: 0,
      status: 'collecting',
      session_token_hash: hashToken(sessionToken),
      created_at: timestamp,
      updated_at: timestamp,
    };
    this.sessions.set(session.session_id, session);
    return { session: cloneSession(session), session_token: sessionToken };
  }

  getSession(sessionId: string): MemorialSession | undefined {
    const session = this.sessions.get(sessionId);
    return session ? cloneSession(session) : undefined;
  }

  authenticate(sessionId: string, sessionToken: string): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    return safeEqual(session.session_token_hash, hashToken(sessionToken));
  }

  findSessionByToken(tokenHash: string): MemorialSession | undefined {
    for (const session of this.sessions.values()) {
      if (safeEqual(session.session_token_hash, tokenHash)) return cloneSession(session);
    }
    return undefined;
  }

  updateCardData(
    sessionId: string,
    sessionToken: string,
    data: CardData,
    expectedVersion: number,
    now?: string,
  ): UpdateDataResult {
    const session = this.requireSession(sessionId, sessionToken);
    if (session.data_version !== expectedVersion) {
      return { status: 'version_conflict', current_version: session.data_version };
    }
    computeDataHash(data); // valida payload antes de qualquer gravação
    const timestamp = nowIso(now);
    session.data = { ...data };
    session.data_version += 1;
    session.status = 'awaiting_confirmation';
    session.confirmation_token_hash = undefined;
    session.confirmation_data_hash = undefined;
    session.confirmation_data_version = undefined;
    session.confirmation_expires_at = undefined;
    session.confirmed_at = undefined;
    session.updated_at = timestamp;
    return { status: 'updated', session: cloneSession(session) };
  }

  confirm(
    sessionId: string,
    sessionToken: string,
    dataVersion: number,
    now?: string,
  ): ConfirmResult {
    const session = this.requireSession(sessionId, sessionToken);
    if (!session.data) return { status: 'not_found' };
    if (session.data_version !== dataVersion) {
      throw new ApiError('stale_version', 'Versão diferente da atual', 409);
    }
    const timestamp = nowIso(now);
    const token = newConfirmationToken();
    const dataHash = computeDataHash(session.data);
    session.confirmation_token_hash = hashToken(token);
    session.confirmation_data_hash = dataHash;
    session.confirmation_data_version = dataVersion;
    session.confirmation_expires_at = new Date(Date.parse(timestamp) + CONFIRMATION_TTL_MS).toISOString();
    session.confirmed_at = timestamp;
    session.status = 'confirmed';
    session.updated_at = timestamp;
    return {
      status: 'confirmed',
      confirmation_token: token,
      data_version: dataVersion,
      data_hash: dataHash,
      confirmed_at: timestamp,
    };
  }

  createJobWithConsumedToken(input: CreateJobTxInput): BeginGenerationResult {
    const session = this.requireSession(input.sessionId, input.sessionToken);
    const now = nowIso(input.now);
    const tokenHash = hashToken(input.confirmationToken);

    // A versão da sessão é a barreira contra tokens/jobs de versões antigas.
    if (session.data_version !== input.dataVersion || !session.data) {
      return reject('stale_confirmation', 'Versão dos dados mudou; confirme novamente');
    }
    const currentDataHash = computeDataHash(session.data);
    const idempotencyKey = computeIdempotencyKey(session.session_id, session.data_version, currentDataHash);
    const existingJobId = this.jobsByKey.get(idempotencyKey);

    if (existingJobId) {
      const job = this.jobs.get(existingJobId);
      if (!job) return reject('stale_confirmation', 'Job existente não encontrado');
      if (
        job.data_version !== input.dataVersion ||
        job.data_hash !== currentDataHash ||
        session.consumed_confirmation_token_hash !== tokenHash ||
        session.consumed_confirmation_data_version !== job.data_version ||
        session.consumed_confirmation_data_hash !== job.data_hash ||
        session.consumed_job_id !== job.job_id
      ) {
        return reject('confirmation_mismatch', 'Token não pertence a esta sessão/versão/hash');
      }
      return { status: 'existing', job: cloneJob(job), replayed: true };
    }

    if (!session.confirmation_token_hash || !session.confirmation_data_hash) {
      return reject('confirmation_required', 'Confirmação obrigatória');
    }
    if (session.confirmation_data_version !== input.dataVersion) {
      return reject('stale_confirmation', 'Confirmação de outra versão dos dados');
    }
    if (!safeEqual(session.confirmation_token_hash, tokenHash)) {
      return reject('confirmation_mismatch', 'Token não pertence a esta sessão/versão');
    }
    if (session.confirmation_data_hash !== currentDataHash) {
      return reject('stale_confirmation', 'Hash dos dados mudou; confirme novamente');
    }
    if (!session.confirmation_expires_at || Date.parse(session.confirmation_expires_at) <= Date.parse(now)) {
      return reject('confirmation_required', 'Confirmação expirada');
    }
    if (!input.audioEnabled) {
      return reject('audio_unavailable', 'Áudio indisponível');
    }
    if (input.beforeCommit) input.beforeCommit(session.data);

    // Bloco atômico de criação + consumo (síncrono no Memory, transação no SQLite).
    const job: MemorialJob = {
      job_id: newJobId(),
      session_id: session.session_id,
      data_version: input.dataVersion,
      data_hash: currentDataHash,
      idempotency_key: idempotencyKey,
      status: 'pending_dispatch',
      created_at: now,
      updated_at: now,
    };
    session.consumed_confirmation_token_hash = tokenHash;
    session.consumed_confirmation_data_version = input.dataVersion;
    session.consumed_confirmation_data_hash = currentDataHash;
    session.consumed_job_id = job.job_id;
    session.confirmation_token_hash = undefined;
    session.confirmation_data_hash = undefined;
    session.confirmation_data_version = undefined;
    session.confirmation_expires_at = undefined;
    session.status = 'generating';
    session.updated_at = now;

    this.jobs.set(job.job_id, job);
    this.jobsByKey.set(idempotencyKey, job.job_id);
    return { status: 'created', job: cloneJob(job), replayed: false };
  }

  findJob(sessionId: string, idempotencyKey: string): MemorialJob | undefined {
    const jobId = this.jobsByKey.get(idempotencyKey);
    if (!jobId) return undefined;
    const job = this.jobs.get(jobId);
    if (!job || job.session_id !== sessionId) return undefined;
    return cloneJob(job);
  }

  markJobDispatched(
    jobId: string,
    providerJobId: string,
    status: 'queued' | 'running' | 'done' | 'failed',
    now?: string,
    artifacts?: import('../types.js').JobArtifact[],
  ): MemorialJob {
    const job = this.jobs.get(jobId);
    if (!job) throw new ApiError('job_not_found', 'Job não encontrado', 404);
    job.provider_job_id = providerJobId;
    job.status = status;
    if (artifacts !== undefined) job.artifacts = artifacts.map((artifact) => ({ ...artifact }));
    job.updated_at = nowIso(now);
    return cloneJob(job);
  }

  getJob(jobId: string, sessionToken?: string): MemorialJob | undefined {
    const job = this.jobs.get(jobId);
    if (!job || (sessionToken !== undefined && !this.authenticate(job.session_id, sessionToken))) return undefined;
    return cloneJob(job);
  }

  listJobs(sessionId: string): MemorialJob[] {
    return [...this.jobs.values()].filter((job) => job.session_id === sessionId).map(cloneJob);
  }

  close(): void {
    this.sessions.clear();
    this.jobs.clear();
    this.jobsByKey.clear();
  }

  private requireSession(sessionId: string, sessionToken: string): MemorialSession {
    const session = this.sessions.get(sessionId);
    if (!session || !safeEqual(session.session_token_hash, hashToken(sessionToken))) {
      throw new ApiError('invalid_session', 'Sessão inválida', 401);
    }
    return session;
  }
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function reject(
  code: 'stale_confirmation' | 'confirmation_mismatch' | 'confirmation_required' | 'audio_unavailable',
  message: string,
): BeginGenerationResult {
  const httpStatus = code === 'audio_unavailable' ? 503 : 409;
  return { status: 'rejected', error: new ApiError(code, message, httpStatus) };
}
