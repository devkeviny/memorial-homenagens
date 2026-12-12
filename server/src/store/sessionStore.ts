export interface CreateSessionResult {
  session: import('../types.js').MemorialSession;
  session_token: string;
}

export type ConfirmResult =
  | {
      status: 'confirmed';
      confirmation_token: string;
      data_version: number;
      data_hash: string;
      confirmed_at: string;
    }
  | { status: 'not_found' };

export type UpdateDataResult =
  | { status: 'updated'; session: import('../types.js').MemorialSession }
  | { status: 'not_found' }
  | { status: 'version_conflict'; current_version: number };

export type BeginGenerationResult =
  | { status: 'created'; job: import('../types.js').MemorialJob; replayed: false }
  | { status: 'existing'; job: import('../types.js').MemorialJob; replayed: true }
  | { status: 'rejected'; error: import('../types.js').ApiError };

export interface CreateJobTxInput {
  sessionId: string;
  sessionToken: string;
  dataVersion: number;
  confirmationToken: string;
  audioEnabled: boolean;
  now?: string;
}

export interface SessionStore {
  readonly kind: 'memory' | 'sqlite';
  createSession(now?: string): CreateSessionResult;
  getSession(sessionId: string): import('../types.js').MemorialSession | undefined;
  authenticate(sessionId: string, sessionToken: string): boolean;
  updateCardData(
    sessionId: string,
    sessionToken: string,
    data: import('../types.js').CardData,
    expectedVersion: number,
    now?: string,
  ): UpdateDataResult;
  confirm(
    sessionId: string,
    sessionToken: string,
    dataVersion: number,
    now?: string,
  ): ConfirmResult;
  /** Busca por (session_id, idempotency_key) sem efeitos colaterais. */
  findJob(sessionId: string, idempotencyKey: string): import('../types.js').MemorialJob | undefined;
  /**
   * Transação única: revalida token, consome e insere job; se a chave
   * idempotente já existir, apenas devolve o job (sem consumir token).
   * Nunca chama JobPort.
   */
  createJobWithConsumedToken(input: CreateJobTxInput): BeginGenerationResult;
  markJobDispatched(
    jobId: string,
    providerJobId: string,
    status: 'queued' | 'running' | 'done' | 'failed',
    now?: string,
    artifacts?: import('../types.js').JobArtifact[],
  ): import('../types.js').MemorialJob;
  getJob(jobId: string, sessionToken?: string): import('../types.js').MemorialJob | undefined;
  listJobs(sessionId: string): import('../types.js').MemorialJob[];
  close(): void;
}
