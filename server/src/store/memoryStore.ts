import {
  ApiError,
  CONFIRMATION_TTL_MS,
  canonicalJson,
  computeDataHash,
  computeIdempotencyKey,
  hashToken,
  newConfirmationToken,
  newJobId,
  newReceiptId,
  newSessionId,
  newSessionToken,
  sha256Hex,
  validateMusicSelection,
  type CardData,
  type JobArtifact,
  type MemorialJob,
  type MemorialSession,
  type MusicSelection,
} from '../types.js';
import type {
  BeginGenerationResult,
  ChatAudioRecord,
  ChatAudioStatus,
  ConfirmResult,
  CreateJobTxInput,
  CreateSessionResult,
  PurgeOptions,
  PurgeResult,
  SessionStore,
  UpdateDataResult,
} from './sessionStore.js';

function cloneSession(session: MemorialSession): MemorialSession {
  return { ...session, data: session.data ? { ...session.data } : undefined };
}

function cloneJob(job: MemorialJob): MemorialJob {
  return {
    ...job,
    artifacts: job.artifacts ? [...job.artifacts] : undefined,
    data: job.data ? { ...job.data } : undefined,
    overrides: job.overrides ? { ...job.overrides } : undefined,
    metrics: job.metrics ? { ...job.metrics } : undefined,
  };
}

function nowIso(now?: string): string {
  return now ?? new Date().toISOString();
}

export class MemorySessionStore implements SessionStore {
  readonly kind = 'memory' as const;
  private readonly sessions = new Map<string, MemorialSession>();
  private readonly jobs = new Map<string, MemorialJob>();
  private readonly jobsByKey = new Map<string, string>();
  private readonly chatProgress = new Map<string, Partial<CardData>>();
  private readonly chatAudio = new Map<string, ChatAudioRecord>();
  /** Turnos da conversa (só o necessário para a abertura não se repetir). */
  private readonly chatRows = new Map<string, Array<{ role: 'user' | 'assistant'; content: string }>>();

  createSession(now?: string, deviceId?: string): CreateSessionResult {
    const timestamp = nowIso(now);
    const sessionToken = newSessionToken();
    const session: MemorialSession = {
      session_id: newSessionId(),
      data_version: 0,
      status: 'collecting',
      session_token_hash: hashToken(sessionToken),
      ...(deviceId ? { device_id: deviceId } : {}),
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

  listSessionsByDevice(deviceId: string): MemorialSession[] {
    if (!deviceId) return [];
    return [...this.sessions.values()]
      .filter((session) => session.device_id === deviceId)
      .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0))
      .map(cloneSession);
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
    session.confirmation_receipt_id = undefined;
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
    const receiptId = newReceiptId();
    const dataHash = computeDataHash(session.data);
    session.confirmation_token_hash = hashToken(token);
    session.confirmation_data_hash = dataHash;
    session.confirmation_data_version = dataVersion;
    session.confirmation_expires_at = new Date(Date.parse(timestamp) + CONFIRMATION_TTL_MS).toISOString();
    session.confirmed_at = timestamp;
    session.confirmation_receipt_id = receiptId;
    session.status = 'confirmed';
    session.updated_at = timestamp;
    return {
      status: 'confirmed',
      confirmation_token: token,
      receipt_id: receiptId,
      data_version: dataVersion,
      data_hash: dataHash,
      confirmed_at: timestamp,
    };
  }

  createJobWithConsumedToken(input: CreateJobTxInput): BeginGenerationResult {
    const hasToken = typeof input.confirmationToken === 'string' && input.confirmationToken.length > 0;
    const hasReceipt = typeof input.receiptId === 'string' && input.receiptId.length > 0;
    if (hasToken === hasReceipt) {
      return reject('confirmation_mismatch', 'Informe exatamente uma credencial de confirmação');
    }
    // Caminho do recibo (ferramenta do agente): a credencial é o recibo,
    // validado abaixo contra a sessão; o token de sessão não transita aqui.
    const session = hasReceipt
      ? this.sessions.get(input.sessionId)
      : this.requireSession(input.sessionId, input.sessionToken);
    if (!session) throw new ApiError('invalid_session', 'Sessão inválida', 401);
    const now = nowIso(input.now);
    const tokenHash = hasToken ? hashToken(input.confirmationToken as string) : undefined;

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
      const credentialOk = hasToken
        ? session.consumed_confirmation_token_hash === tokenHash
        : session.consumed_receipt_id === input.receiptId;
      if (
        job.data_version !== input.dataVersion ||
        job.data_hash !== currentDataHash ||
        !credentialOk ||
        session.consumed_confirmation_data_version !== job.data_version ||
        session.consumed_confirmation_data_hash !== job.data_hash ||
        session.consumed_job_id !== job.job_id
      ) {
        return reject('confirmation_mismatch', 'Credencial não pertence a esta sessão/versão/hash');
      }
      return { status: 'existing', job: cloneJob(job), replayed: true };
    }

    if (!session.confirmation_token_hash || !session.confirmation_data_hash) {
      return reject('confirmation_required', 'Confirmação obrigatória');
    }
    if (session.confirmation_data_version !== input.dataVersion) {
      return reject('stale_confirmation', 'Confirmação de outra versão dos dados');
    }
    const credentialOk = hasToken
      ? safeEqual(session.confirmation_token_hash, tokenHash as string)
      : session.confirmation_receipt_id === input.receiptId;
    if (!credentialOk) {
      return reject('confirmation_mismatch', 'Credencial não pertence a esta sessão/versão');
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
      data: { ...session.data },
    };
    session.consumed_confirmation_token_hash = session.confirmation_token_hash;
    session.consumed_confirmation_data_version = input.dataVersion;
    session.consumed_confirmation_data_hash = currentDataHash;
    session.consumed_job_id = job.job_id;
    session.consumed_receipt_id = session.confirmation_receipt_id;
    session.confirmation_token_hash = undefined;
    session.confirmation_data_hash = undefined;
    session.confirmation_data_version = undefined;
    session.confirmation_expires_at = undefined;
    session.confirmation_receipt_id = undefined;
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

  findSessionByReceipt(receiptId: string): MemorialSession | undefined {
    for (const session of this.sessions.values()) {
      if (session.confirmation_receipt_id && session.confirmation_receipt_id === receiptId) {
        return cloneSession(session);
      }
    }
    return undefined;
  }

  setMusicSelection(
    sessionId: string,
    sessionToken: string,
    musica: MusicSelection | null,
    now?: string,
  ): { session: MemorialSession; versioned: boolean } {
    this.requireSession(sessionId, sessionToken);
    return this.applyMusicSelection(sessionId, musica, now);
  }

  setMusicSelectionBySession(
    sessionId: string,
    musica: MusicSelection | null,
    now?: string,
  ): { session: MemorialSession; versioned: boolean } {
    if (!this.sessions.get(sessionId)) throw new ApiError('invalid_session', 'Sessão inválida', 401);
    return this.applyMusicSelection(sessionId, musica, now);
  }

  private applyMusicSelection(
    sessionId: string,
    musica: MusicSelection | null,
    now?: string,
  ): { session: MemorialSession; versioned: boolean } {
    const session = this.sessions.get(sessionId)!;
    validateMusicSelection(musica ?? undefined);
    if (session.data) {
      const next: CardData = { ...session.data };
      if (musica) next.musica = { ...musica };
      else delete next.musica;
      computeDataHash(next);
      session.data = next;
      session.data_version += 1;
      session.status = 'awaiting_confirmation';
      session.confirmation_token_hash = undefined;
      session.confirmation_data_hash = undefined;
      session.confirmation_data_version = undefined;
      session.confirmation_expires_at = undefined;
      session.confirmed_at = undefined;
      session.confirmation_receipt_id = undefined;
      session.updated_at = nowIso(now);
      return { session: cloneSession(session), versioned: true };
    }
    const progress = { ...(this.chatProgress.get(sessionId) ?? {}) };
    if (musica) progress.musica = { ...musica };
    else delete progress.musica;
    this.chatProgress.set(sessionId, progress);
    session.updated_at = nowIso(now);
    return { session: cloneSession(session), versioned: false };
  }

  createAdjustmentJob(input: {
    sessionId: string;
    sourceJobId: string;
    overrides: Record<string, number>;
    now?: string;
  }): BeginGenerationResult {
    const now = nowIso(input.now);
    const source = this.jobs.get(input.sourceJobId);
    if (!source || source.session_id !== input.sessionId) {
      return reject('confirmation_mismatch', 'Job original não pertence à sessão');
    }
    if (source.status !== 'done' || !source.data) {
      return reject('confirmation_required', 'Ajuste exige uma vinheta concluída');
    }
    const key = sha256Hex(`adjust:${source.job_id}:${canonicalJson(input.overrides)}`);
    const existingId = this.jobsByKey.get(key);
    if (existingId) {
      const existing = this.jobs.get(existingId);
      if (existing) return { status: 'existing', job: cloneJob(existing), replayed: true };
    }
    const job: MemorialJob = {
      job_id: newJobId(),
      session_id: source.session_id,
      data_version: source.data_version,
      data_hash: source.data_hash,
      idempotency_key: key,
      status: 'pending_dispatch',
      created_at: now,
      updated_at: now,
      data: { ...source.data },
      overrides: { ...input.overrides },
      adjustment_of: source.job_id,
    };
    this.jobs.set(job.job_id, job);
    this.jobsByKey.set(key, job.job_id);
    return { status: 'created', job: cloneJob(job), replayed: false };
  }

  listActiveJobs(): MemorialJob[] {
    return [...this.jobs.values()]
      .filter((job) => job.status === 'pending_dispatch' || job.status === 'queued' || job.status === 'running')
      .map(cloneJob);
  }

  completeJob(
    jobId: string,
    input: { artifacts: JobArtifact[]; renderId?: string; engineUsed?: string; metrics?: Record<string, unknown>; now?: string },
  ): MemorialJob {
    const job = this.jobs.get(jobId);
    if (!job) throw new ApiError('job_not_found', 'Job não encontrado', 404);
    job.status = 'done';
    job.artifacts = input.artifacts.map((a) => ({ ...a }));
    job.render_id = input.renderId;
    job.engine_used = input.engineUsed;
    job.metrics = input.metrics ? { ...input.metrics } : undefined;
    job.error = null;
    job.updated_at = nowIso(input.now);
    const session = this.sessions.get(job.session_id);
    if (session && !job.adjustment_of) {
      session.status = 'done';
      session.updated_at = job.updated_at;
    }
    return cloneJob(job);
  }

  failJob(jobId: string, errorCode: string, now?: string): MemorialJob {
    const job = this.jobs.get(jobId);
    if (!job) throw new ApiError('job_not_found', 'Job não encontrado', 404);
    job.status = 'failed';
    job.error = errorCode;
    job.updated_at = nowIso(now);
    return cloneJob(job);
  }

  // ---------------- fala do agente no chat ----------------

  upsertChatAudio(entry: { audioKey: string; sessionId: string; status: ChatAudioStatus }): ChatAudioRecord {
    const existing = this.chatAudio.get(entry.audioKey);
    const now = new Date().toISOString();
    const record: ChatAudioRecord = {
      audio_key: entry.audioKey,
      session_id: entry.sessionId,
      status: entry.status,
      artifact_id: existing?.artifact_id ?? null,
      engine: existing?.engine ?? null,
      voice: existing?.voice ?? null,
      reason: null,
      created_at: existing?.created_at ?? now,
      updated_at: now,
    };
    this.chatAudio.set(entry.audioKey, record);
    return { ...record };
  }

  countChatAudio(sessionId: string): number {
    // N2 do parecer r2: igual ao SQLite — só `pending`/`ready` contam.
    let total = 0;
    for (const record of this.chatAudio.values()) {
      if (record.session_id === sessionId && (record.status === 'pending' || record.status === 'ready')) total += 1;
    }
    return total;
  }

  appendAssistantMessage(sessionId: string, token: string, version: number, reply: string): MemorialSession {
    const session = this.requireSession(sessionId, token);
    if (session.data_version !== version) throw new ApiError('version_conflict', 'Versão alterada', 409);
    const rows = this.chatRows.get(sessionId) ?? [];
    rows.push({ role: 'assistant', content: reply });
    this.chatRows.set(sessionId, rows);
    return cloneSession(session);
  }

  listChatRows(sessionId: string): Array<{ role: 'user' | 'assistant'; content: string }> {
    return [...(this.chatRows.get(sessionId) ?? [])];
  }

  getChatAudio(audioKey: string): ChatAudioRecord | undefined {
    const record = this.chatAudio.get(audioKey);
    return record ? { ...record } : undefined;
  }

  completeChatAudio(audioKey: string, input: { artifactId: string; engine: string; voice: string }): void {
    const record = this.chatAudio.get(audioKey);
    if (!record) return;
    this.chatAudio.set(audioKey, { ...record, status: 'ready', artifact_id: input.artifactId, engine: input.engine, voice: input.voice, reason: null });
  }

  failChatAudio(audioKey: string, reason: string): void {
    const record = this.chatAudio.get(audioKey);
    if (!record) return;
    this.chatAudio.set(audioKey, { ...record, status: 'unavailable', reason: reason.slice(0, 200) });
  }

  sessionOwnsChatAudio(sessionId: string, artifactId: string): boolean {
    for (const record of this.chatAudio.values()) {
      if (record.session_id === sessionId && record.artifact_id === artifactId) return true;
    }
    return false;
  }

  purgeExpired(options: PurgeOptions): PurgeResult {
    const cutoffMs = Date.parse(options.cutoff);
    const result: PurgeResult = {
      cutoff: options.cutoff,
      sessions_removed: 0,
      chat_removed: 0,
      chat_progress_removed: 0,
      jobs_removed: 0,
      artifacts_removed: 0,
      artifacts: [],
    };
    const active = new Set<string>();
    for (const job of this.jobs.values()) {
      if (job.status === 'pending_dispatch' || job.status === 'queued' || job.status === 'running') {
        active.add(job.session_id);
      }
    }
    const expired = new Set<string>();
    for (const session of this.sessions.values()) {
      const recency = Date.parse(session.updated_at ?? session.created_at);
      if (recency < cutoffMs && !active.has(session.session_id)) expired.add(session.session_id);
    }
    for (const sessionId of expired) {
      this.sessions.delete(sessionId);
      result.sessions_removed += 1;
    }
    for (const [jobId, job] of [...this.jobs.entries()]) {
      if (!expired.has(job.session_id)) continue;
      this.jobs.delete(jobId);
      this.jobsByKey.delete(job.idempotency_key);
      result.jobs_removed += 1;
    }
    for (const sessionId of expired) {
      if (this.chatProgress.delete(sessionId)) result.chat_progress_removed += 1;
    }
    // Fala do agente no chat expira junto com a sessão.
    for (const [audioKey, record] of [...this.chatAudio.entries()]) {
      if (expired.has(record.session_id)) this.chatAudio.delete(audioKey);
    }
    return result;
  }

  close(): void {
    this.sessions.clear();
    this.jobs.clear();
    this.jobsByKey.clear();
    this.chatProgress.clear();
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
