import { DatabaseSync } from 'node:sqlite';

import { NARRATION_VERSION } from '../narration.js';
import { ApiError,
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
  type ArtifactMetadata,
  type SessionStatus,
  type JobStatus,
} from '../types.js';
import type {
  ChatAudioRecord,
  ChatAudioStatus,
  BeginGenerationResult,
  ConfirmResult,
  CreateJobTxInput,
  CreateSessionResult,
  PurgeArtifactRef,
  PurgeOptions,
  PurgeResult,
  SessionStore,
  UpdateDataResult,
} from './sessionStore.js';
const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS memorial_sessions (
  session_id TEXT PRIMARY KEY,
  data_version INTEGER NOT NULL,
  status TEXT NOT NULL,
  data_json TEXT,
  session_token_hash TEXT NOT NULL,
  confirmation_token_hash TEXT,
  confirmation_data_hash TEXT,
  confirmation_data_version INTEGER,
  confirmation_expires_at TEXT,
  confirmed_at TEXT,
  consumed_confirmation_token_hash TEXT,
  consumed_confirmation_data_version INTEGER,
  consumed_confirmation_data_hash TEXT,
  consumed_job_id TEXT,
  confirmation_receipt_id TEXT,
  consumed_receipt_id TEXT,
  device_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS memorial_jobs (
  job_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  data_version INTEGER NOT NULL,
  data_hash TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  status TEXT NOT NULL,
  provider_job_id TEXT,
  artifacts_json TEXT,
  error TEXT,
  data_json TEXT,
  overrides_json TEXT,
  adjustment_of TEXT,
  render_id TEXT,
  engine_used TEXT,
  metrics_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (session_id) REFERENCES memorial_sessions(session_id),
  UNIQUE (session_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS memorial_chat_progress (
  session_id TEXT PRIMARY KEY REFERENCES memorial_sessions(session_id),
  state_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS memorial_chat (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES memorial_sessions(session_id),
  role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
  content TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_session ON memorial_chat(session_id, id);

CREATE INDEX IF NOT EXISTS idx_jobs_session ON memorial_jobs(session_id);
CREATE INDEX IF NOT EXISTS idx_jobs_idem ON memorial_jobs(session_id, idempotency_key);
CREATE TABLE IF NOT EXISTS memorial_chat_audio (
  audio_key TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES memorial_sessions(session_id),
  status TEXT NOT NULL CHECK(status IN ('pending', 'ready', 'unavailable')),
  artifact_id TEXT,
  engine TEXT,
  voice TEXT,
  reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_chat_audio_session ON memorial_chat_audio(session_id);
CREATE INDEX IF NOT EXISTS idx_chat_audio_artifact ON memorial_chat_audio(artifact_id);
CREATE TABLE IF NOT EXISTS memorial_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS memorial_artifacts (
  artifact_id TEXT PRIMARY KEY,
  content_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`;

interface SessionRow {
  session_id: string;
  data_version: number;
  status: string;
  data_json: string | null;
  session_token_hash: string;
  confirmation_token_hash: string | null;
  confirmation_data_hash: string | null;
  confirmation_data_version: number | null;
  confirmation_expires_at: string | null;
  confirmed_at: string | null;
  consumed_confirmation_token_hash: string | null;
  consumed_confirmation_data_version: number | null;
  consumed_confirmation_data_hash: string | null;
  consumed_job_id: string | null;
  confirmation_receipt_id: string | null;
  consumed_receipt_id: string | null;
  device_id: string | null;
  created_at: string;
  updated_at: string;
}

interface JobRow {
  job_id: string;
  session_id: string;
  data_version: number;
  data_hash: string;
  idempotency_key: string;
  status: string;
  provider_job_id: string | null;
  artifacts_json: string | null;
  error: string | null;
  data_json: string | null;
  overrides_json: string | null;
  adjustment_of: string | null;
  render_id: string | null;
  engine_used: string | null;
  metrics_json: string | null;
  created_at: string;
  updated_at: string;
}

function nowIso(now?: string): string {
  return now ?? new Date().toISOString();
}

function rowToSession(row: SessionRow): MemorialSession {
  return {
    session_id: row.session_id,
    data_version: row.data_version,
    status: row.status as SessionStatus,
    data: row.data_json ? (JSON.parse(row.data_json) as CardData) : undefined,
    session_token_hash: row.session_token_hash,
    confirmation_token_hash: row.confirmation_token_hash ?? undefined,
    confirmation_data_hash: row.confirmation_data_hash ?? undefined,
    confirmation_data_version: row.confirmation_data_version ?? undefined,
    confirmation_expires_at: row.confirmation_expires_at ?? undefined,
    confirmed_at: row.confirmed_at ?? undefined,
    consumed_confirmation_token_hash: row.consumed_confirmation_token_hash ?? undefined,
    consumed_confirmation_data_version: row.consumed_confirmation_data_version ?? undefined,
    consumed_confirmation_data_hash: row.consumed_confirmation_data_hash ?? undefined,
    consumed_job_id: row.consumed_job_id ?? undefined,
    confirmation_receipt_id: row.confirmation_receipt_id ?? undefined,
    consumed_receipt_id: row.consumed_receipt_id ?? undefined,
    device_id: row.device_id ?? undefined,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function rowToJob(row: JobRow): MemorialJob {
  return {
    job_id: row.job_id,
    session_id: row.session_id,
    data_version: row.data_version,
    data_hash: row.data_hash,
    idempotency_key: row.idempotency_key,
    status: row.status as JobStatus,
    provider_job_id: row.provider_job_id ?? undefined,
    artifacts: row.artifacts_json ? (JSON.parse(row.artifacts_json) as JobArtifact[]) : undefined,
    error: row.error ?? undefined,
    data: row.data_json ? (JSON.parse(row.data_json) as CardData) : undefined,
    overrides: row.overrides_json ? (JSON.parse(row.overrides_json) as Record<string, number>) : undefined,
    adjustment_of: row.adjustment_of ?? undefined,
    render_id: row.render_id ?? undefined,
    engine_used: row.engine_used ?? undefined,
    metrics: row.metrics_json ? (JSON.parse(row.metrics_json) as Record<string, unknown>) : undefined,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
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

/** Colunas da Fase 4 adicionadas a bancos criados antes dela. */
const MIGRATIONS: Array<[string, string]> = [
  ['memorial_sessions', 'confirmation_receipt_id TEXT'],
  ['memorial_sessions', 'consumed_receipt_id TEXT'],
  ['memorial_sessions', 'device_id TEXT'],
  ['memorial_jobs', 'data_json TEXT'],
  ['memorial_jobs', 'overrides_json TEXT'],
  ['memorial_jobs', 'adjustment_of TEXT'],
  ['memorial_jobs', 'render_id TEXT'],
  ['memorial_jobs', 'engine_used TEXT'],
  ['memorial_jobs', 'metrics_json TEXT'],
  ['memorial_chat_audio', 'updated_at TEXT'],
];

export class SqliteSessionStore implements SessionStore {
  readonly kind = 'sqlite' as const;
  private readonly db: DatabaseSync;

  constructor(filename: string) {
    this.db = new DatabaseSync(filename);
    try {
      this.db.exec('PRAGMA busy_timeout = 5000');
      // Bootstrap is idempotent; only retry SQLite busy errors, never transactions.
      for (let attempt = 0; ; attempt += 1) {
        try {
          this.db.exec(SCHEMA);
          this.migrate();
          break;
        } catch (error) {
          const sqlite = error as { code?: string; errcode?: number };
          const busy = sqlite.code === 'SQLITE_BUSY' ||
            (typeof sqlite.errcode === 'number' && (sqlite.errcode & 0xff) === 5);
          if (!busy || attempt >= 4) throw error;
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 * (attempt + 1));
        }
      }
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  private migrate(): void {
    for (const [table, columnDef] of MIGRATIONS) {
      const column = columnDef.split(' ')[0];
      const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
      if (!cols.some((c) => c.name === column)) {
        this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${columnDef}`);
      }
    }
    this.migrateNarrationVersion();
  }

  /**
   * 25/dez/2026: o texto da vinheta passou a seguir o modelo editorial da skill
   * "Nota de falecimento". Sessões que já têm card sobem de `data_version` e
   * perdem a confirmação antiga: um card emitido com o texto anterior não pode
   * gerar um áudio diferente do que o visitante leu. Roda uma vez por banco
   * (`memorial_meta`), idempotente.
   */
  private migrateNarrationVersion(): void {
    const row = this.db
      .prepare('SELECT value FROM memorial_meta WHERE key = ?')
      .get('narration_version') as { value: string } | undefined;
    if (row && Number(row.value) >= NARRATION_VERSION) return;

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const now = nowIso();
      this.db
        .prepare(
          `UPDATE memorial_sessions
             SET data_version = data_version + 1,
                 status = CASE WHEN status = 'awaiting_confirmation' THEN 'collecting' ELSE status END,
                 confirmation_token_hash = NULL, confirmation_data_hash = NULL,
                 confirmation_data_version = NULL, confirmation_expires_at = NULL,
                 confirmed_at = NULL, confirmation_receipt_id = NULL,
                 updated_at = ?
           WHERE data_json IS NOT NULL`,
        )
        .run(now);
      this.db
        .prepare(`INSERT INTO memorial_meta (key, value) VALUES (?, ?)
                  ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
        .run('narration_version', String(NARRATION_VERSION));
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  createSession(now?: string, deviceId?: string): CreateSessionResult {
    const timestamp = nowIso(now);
    const sessionId = newSessionId();
    const token = newSessionToken();
    const session: MemorialSession = {
      session_id: sessionId,
      data_version: 0,
      status: 'collecting',
      session_token_hash: hashToken(token),
      ...(deviceId ? { device_id: deviceId } : {}),
      created_at: timestamp,
      updated_at: timestamp,
    };
    this.db
      .prepare(
        `INSERT INTO memorial_sessions (
          session_id, data_version, status, data_json, session_token_hash, device_id,
          created_at, updated_at
        ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?)`,
      )
      .run(sessionId, 0, 'collecting', session.session_token_hash, deviceId ?? null, timestamp, timestamp);
    return { session: { ...session }, session_token: token };
  }

  getSession(sessionId: string): MemorialSession | undefined {
    const row = this.db.prepare('SELECT * FROM memorial_sessions WHERE session_id = ?').get(sessionId) as
      | SessionRow
      | undefined;
    return row ? rowToSession(row) : undefined;
  }

  authenticate(sessionId: string, sessionToken: string): boolean {
    const row = this.db
      .prepare('SELECT session_token_hash FROM memorial_sessions WHERE session_id = ?')
      .get(sessionId) as { session_token_hash: string } | undefined;
    if (!row) return false;
    return safeEqual(row.session_token_hash, hashToken(sessionToken));
  }

  findSessionByToken(tokenHash: string): MemorialSession | undefined {
    const row = this.db
      .prepare('SELECT * FROM memorial_sessions WHERE session_token_hash = ?')
      .get(tokenHash) as SessionRow | undefined;
    return row ? rowToSession(row) : undefined;
  }

  listSessionsByDevice(deviceId: string): MemorialSession[] {
    if (!deviceId) return [];
    const rows = this.db
      .prepare('SELECT * FROM memorial_sessions WHERE device_id = ? ORDER BY created_at DESC')
      .all(deviceId) as unknown as SessionRow[];
    return rows.map(rowToSession);
  }

  listChat(sessionId: string, token: string): Array<{role: 'user' | 'assistant'; content: string}> {
    this.requireSession(sessionId, token);
    return this.db.prepare('SELECT role, content FROM memorial_chat WHERE session_id = ? ORDER BY id').all(sessionId) as Array<{role: 'user' | 'assistant'; content: string}>;
  }

  getChatProgress(sessionId: string, token: string): Partial<CardData> {
    this.requireSession(sessionId, token);
    const current = this.getSession(sessionId)?.data;
    if (current) return current;
    const row = this.db.prepare('SELECT state_json FROM memorial_chat_progress WHERE session_id = ?').get(sessionId) as {state_json: string} | undefined;
    return row ? JSON.parse(row.state_json) as Partial<CardData> : {};
  }

  saveChatTurn(sessionId: string, token: string, version: number, message: string, reply: string, data?: CardData, progress?: Partial<CardData>, expectedProgress?: Partial<CardData>): MemorialSession {
    if (data) computeDataHash(data);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.requireSession(sessionId, token);
      const session = this.getSession(sessionId)!;
      // Conflito de versão do turno (t_ec7fd73c, 28/dez/2026): a ferramenta de
      // música (confirmar_musica) roda no MEIO do turno e grava a escolha —
      // no card (sobe data_version) ou no progresso da conversa (sem card).
      // O salvamento end-of-turn chega com a versão e o progresso lidos antes
      // da ferramenta: derrubar o turno em 409 punia o visitante por uma
      // gravação que DEU CERTO (música registrada, resposta perdida após
      // ~207 s de retries do agente). Tolera a divergência SOMENTE quando a
      // única mudança por outra via foi a `musica` da própria ferramenta —
      // qualquer outro campo mudado em paralelo continua em 409.
      const currentProgress = this.getChatProgress(sessionId, token);
      const stripMusica = (p: Partial<CardData> | undefined): Partial<CardData> | undefined => {
        if (!p) return p;
        const { musica: _musica, ...rest } = p;
        void _musica;
        return rest;
      };
      const onlyMusicaChanged =
        expectedProgress !== undefined &&
        JSON.stringify(stripMusica(currentProgress)) === JSON.stringify(stripMusica(expectedProgress));
      if (session.data_version !== version && !onlyMusicaChanged) {
        throw new ApiError('version_conflict', 'Versão alterada', 409);
      }
      if (expectedProgress && !onlyMusicaChanged &&
          JSON.stringify(currentProgress) !== JSON.stringify(expectedProgress)) {
        throw new ApiError('version_conflict', 'Progresso alterado', 409);
      }
      if (onlyMusicaChanged) {
        // Preserva a música confirmada no meio do turno: o state do modelo
        // nunca traz `musica` (o guard do atendimento descarta), então ela
        // seria apagada pelo progresso do modelo — reinjeta no progresso e,
        // se o turno montou card novo, no card (sem subir a versão duas vez,
        // pois o hash do card corrente já contém a mesma música).
        const musica = currentProgress.musica ?? session.data?.musica;
        if (musica) {
          progress = { ...(progress ?? expectedProgress), musica: { ...musica } };
          if (data) data = { ...data, musica: { ...musica } };
        }
      }
      if (progress) this.db.prepare(`INSERT INTO memorial_chat_progress (session_id, state_json) VALUES (?, ?)
        ON CONFLICT(session_id) DO UPDATE SET state_json=excluded.state_json`).run(sessionId, JSON.stringify(progress));
      const insert = this.db.prepare('INSERT INTO memorial_chat (session_id, role, content) VALUES (?, ?, ?)');
      insert.run(sessionId, 'user', message);
      insert.run(sessionId, 'assistant', reply);
      if (data && (!session.data || computeDataHash(session.data) !== computeDataHash(data))) {
        // Card NOVO pelo chat: vale até para a sessão em 'done' (vinheta já
        // gerada) — o visitante pode pedir outra vinheta na mesma sessão e
        // o card novo volta ao fluxo de confirmação (t_617c5124, erro do
        // PATCH). Reserva reservada do update de status do turno.
        this.db.prepare(`UPDATE memorial_sessions SET data_json=?, data_version=data_version+1,
          status='awaiting_confirmation', confirmation_token_hash=NULL, confirmation_data_hash=NULL,
          confirmation_data_version=NULL, confirmation_expires_at=NULL, confirmed_at=NULL, confirmation_receipt_id=NULL, updated_at=?
          WHERE session_id=?`).run(JSON.stringify(data), nowIso(), sessionId);
      }
      const updated = this.getSession(sessionId)!;
      this.db.exec('COMMIT');
      return updated;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  updateCardData(
    sessionId: string,
    sessionToken: string,
    data: CardData,
    expectedVersion: number,
    now?: string,
  ): UpdateDataResult {
    this.requireSession(sessionId, sessionToken);
    computeDataHash(data); // valida payload antes de qualquer gravação
    const timestamp = nowIso(now);

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db.prepare('SELECT data_version FROM memorial_sessions WHERE session_id = ?').get(sessionId) as
        | { data_version: number }
        | undefined;
      if (!row) {
        this.db.exec('ROLLBACK');
        return { status: 'not_found' };
      }
      if (row.data_version !== expectedVersion) {
        this.db.exec('ROLLBACK');
        return { status: 'version_conflict', current_version: row.data_version };
      }
      this.db
        .prepare(
          `UPDATE memorial_sessions
           SET data_json = ?, data_version = data_version + 1, status = 'awaiting_confirmation',
               confirmation_token_hash = NULL, confirmation_data_hash = NULL,
               confirmation_data_version = NULL, confirmation_expires_at = NULL,
               confirmed_at = NULL, confirmation_receipt_id = NULL, updated_at = ?
           WHERE session_id = ?`,
        )
        .run(JSON.stringify(data), timestamp, sessionId);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }

    const session = this.getSession(sessionId);
    if (!session) throw new ApiError('invalid_session', 'Sessão inválida', 401);
    return { status: 'updated', session };
  }

  confirm(
    sessionId: string,
    sessionToken: string,
    dataVersion: number,
    now?: string,
  ): ConfirmResult {
    this.requireSession(sessionId, sessionToken);
    const timestamp = nowIso(now);
    const token = newConfirmationToken();
    const tokenHash = hashToken(token);
    const receiptId = newReceiptId();

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db.prepare('SELECT * FROM memorial_sessions WHERE session_id = ?').get(sessionId) as
        | SessionRow
        | undefined;
      if (!row || !row.data_json) {
        this.db.exec('ROLLBACK');
        return { status: 'not_found' };
      }
      if (row.data_version !== dataVersion) {
        this.db.exec('ROLLBACK');
        throw new ApiError('stale_version', 'Versão diferente da atual', 409);
      }
      const data = JSON.parse(row.data_json) as CardData;
      const dataHash = computeDataHash(data);
      const expiresAt = new Date(Date.parse(timestamp) + CONFIRMATION_TTL_MS).toISOString();
      this.db
        .prepare(
          `UPDATE memorial_sessions
           SET confirmation_token_hash = ?, confirmation_data_hash = ?,
               confirmation_data_version = ?, confirmation_expires_at = ?,
               confirmed_at = ?, confirmation_receipt_id = ?, status = 'confirmed', updated_at = ?
           WHERE session_id = ?`,
        )
        .run(tokenHash, dataHash, dataVersion, expiresAt, timestamp, receiptId, timestamp, sessionId);
      this.db.exec('COMMIT');
      return {
        status: 'confirmed',
        confirmation_token: token,
        receipt_id: receiptId,
        data_version: dataVersion,
        data_hash: dataHash,
        confirmed_at: timestamp,
      };
    } catch (error) {
      if (error instanceof ApiError) throw error;
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  findJob(sessionId: string, idempotencyKey: string): MemorialJob | undefined {
    const row = this.db
      .prepare('SELECT * FROM memorial_jobs WHERE session_id = ? AND idempotency_key = ?')
      .get(sessionId, idempotencyKey) as JobRow | undefined;
    return row ? cloneJob(rowToJob(row)) : undefined;
  }

  saveArtifact(meta: ArtifactMetadata): void {
    this.db.prepare(`INSERT INTO memorial_artifacts (artifact_id, content_type, size, sha256, created_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(artifact_id) DO UPDATE SET content_type=excluded.content_type, size=excluded.size,
      sha256=excluded.sha256, created_at=excluded.created_at`)
      .run(meta.artifact_id, meta.content_type, meta.size, meta.sha256, meta.created_at);
  }

  getArtifact(artifactId: string): ArtifactMetadata | undefined {
    return this.db.prepare('SELECT artifact_id, content_type, size, sha256, created_at FROM memorial_artifacts WHERE artifact_id = ?').get(artifactId) as ArtifactMetadata | undefined;
  }

  createJobWithConsumedToken(input: CreateJobTxInput): BeginGenerationResult {
    const hasToken = typeof input.confirmationToken === 'string' && input.confirmationToken.length > 0;
    const hasReceipt = typeof input.receiptId === 'string' && input.receiptId.length > 0;
    if (hasToken === hasReceipt) {
      return reject('confirmation_mismatch', 'Informe exatamente uma credencial de confirmação');
    }
    // Caminho do recibo (ferramenta do agente): a credencial é o recibo,
    // validado na transação; o token de sessão não transita aqui.
    if (!hasReceipt) this.requireSession(input.sessionId, input.sessionToken);
    const now = nowIso(input.now);
    const tokenHash = hasToken ? hashToken(input.confirmationToken as string) : undefined;

    this.db.exec('BEGIN IMMEDIATE');
    let committed = false;
    try {
      const row = this.db.prepare('SELECT * FROM memorial_sessions WHERE session_id = ?').get(input.sessionId) as
        | SessionRow
        | undefined;
      if (!row) {
        this.db.exec('ROLLBACK');
        throw new ApiError('invalid_session', 'Sessão inválida', 401);
      }
      if (row.data_version !== input.dataVersion || !row.data_json) {
        this.db.exec('ROLLBACK');
        return reject('stale_confirmation', 'Versão dos dados mudou; confirme novamente');
      }
      const currentData = JSON.parse(row.data_json) as CardData;
      const currentDataHash = computeDataHash(currentData);
      const idempotencyKey = computeIdempotencyKey(row.session_id, row.data_version, currentDataHash);

      // 1) Replay: procura job existente antes de exigir token não consumido.
      const existing = this.db
        .prepare('SELECT * FROM memorial_jobs WHERE session_id = ? AND idempotency_key = ?')
        .get(row.session_id, idempotencyKey) as JobRow | undefined;
      if (existing) {
        const job = rowToJob(existing);
        const credentialOk = hasToken
          ? row.consumed_confirmation_token_hash === tokenHash
          : row.consumed_receipt_id === input.receiptId;
        if (
          job.data_version !== input.dataVersion ||
          job.data_hash !== currentDataHash ||
          !credentialOk ||
          row.consumed_confirmation_data_version !== job.data_version ||
          row.consumed_confirmation_data_hash !== job.data_hash ||
          row.consumed_job_id !== job.job_id
        ) {
          this.db.exec('ROLLBACK');
          return reject('confirmation_mismatch', 'Credencial não pertence a esta sessão/versão/hash');
        }
        this.db.exec('COMMIT');
        committed = true;
        return { status: 'existing', job, replayed: true };
      }

      // 2) Criação: validar token ativo e não expirado.
      if (
        !row.confirmation_token_hash ||
        !row.confirmation_data_hash ||
        row.confirmation_data_version !== input.dataVersion
      ) {
        this.db.exec('ROLLBACK');
        return reject('stale_confirmation', 'Confirmação não pertence à versão atual');
      }
      const credentialOk = hasToken
        ? row.confirmation_token_hash === tokenHash
        : row.confirmation_receipt_id === input.receiptId;
      if (!credentialOk) {
        this.db.exec('ROLLBACK');
        return reject('confirmation_mismatch', 'Credencial não pertence a esta sessão/versão');
      }
      if (row.confirmation_data_hash !== currentDataHash) {
        this.db.exec('ROLLBACK');
        return reject('stale_confirmation', 'Hash dos dados mudou; confirme novamente');
      }
      if (!row.confirmation_expires_at || Date.parse(row.confirmation_expires_at) <= Date.parse(now)) {
        this.db.exec('ROLLBACK');
        return reject('confirmation_required', 'Confirmação expirada');
      }
      if (!input.audioEnabled) {
        this.db.exec('ROLLBACK');
        return reject('audio_unavailable', 'Áudio indisponível');
      }
      if (input.beforeCommit) input.beforeCommit(currentData);

      // 3) Consumir token e inserir job na mesma transação.
      const jobId = newJobId();
      this.db
        .prepare(
          `UPDATE memorial_sessions
           SET confirmation_token_hash = NULL,
               confirmation_data_hash = NULL,
               confirmation_data_version = NULL,
               confirmation_expires_at = NULL,
               confirmation_receipt_id = NULL,
               consumed_confirmation_token_hash = ?,
               consumed_confirmation_data_version = ?,
               consumed_confirmation_data_hash = ?,
               consumed_job_id = ?,
               consumed_receipt_id = ?,
               status = 'generating',
               updated_at = ?
           WHERE session_id = ?`,
        )
        .run(row.confirmation_token_hash, input.dataVersion, currentDataHash, jobId, row.confirmation_receipt_id, now, row.session_id);
      try {
        this.db
          .prepare(
            `INSERT INTO memorial_jobs (
              job_id, session_id, data_version, data_hash, idempotency_key,
              status, data_json, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, 'pending_dispatch', ?, ?, ?)`,
          )
          .run(jobId, row.session_id, input.dataVersion, currentDataHash, idempotencyKey, JSON.stringify(currentData), now, now);
      } catch (insertError) {
        // Corrida impossível dentro de BEGIN IMMEDIATE no mesmo DB, mas a
        // restrição UNIQUE é a barreira final. Relê o vencedor se ocorrer.
        const winner = this.db
          .prepare('SELECT * FROM memorial_jobs WHERE session_id = ? AND idempotency_key = ?')
          .get(row.session_id, idempotencyKey) as JobRow | undefined;
        if (!winner) throw insertError;
        this.db.exec('ROLLBACK');
        committed = false;
        return { status: 'existing', job: rowToJob(winner), replayed: true };
      }
      this.db.exec('COMMIT');
      committed = true;
      const job: MemorialJob = {
        job_id: jobId,
        session_id: row.session_id,
        data_version: input.dataVersion,
        data_hash: currentDataHash,
        idempotency_key: idempotencyKey,
        status: 'pending_dispatch',
        created_at: now,
        updated_at: now,
        data: currentData,
      };
      return { status: 'created', job, replayed: false };
    } catch (error) {
      if (!committed) {
        try {
          this.db.exec('ROLLBACK');
        } catch {
          /* transação já encerrada */
        }
      }
      throw error;
    }
  }

  markJobDispatched(
    jobId: string,
    providerJobId: string,
    status: 'queued' | 'running' | 'done' | 'failed',
    now?: string,
    artifacts?: JobArtifact[],
  ): MemorialJob {
    const timestamp = nowIso(now);
    const result = this.db
      .prepare(
        `UPDATE memorial_jobs
         SET provider_job_id = ?, status = ?, artifacts_json = COALESCE(?, artifacts_json), updated_at = ?
         WHERE job_id = ?`,
      )
      .run(providerJobId, status, artifacts === undefined ? null : JSON.stringify(artifacts), timestamp, jobId);
    if (result.changes === 0) throw new ApiError('job_not_found', 'Job não encontrado', 404);
    const job = this.getJob(jobId);
    if (!job) throw new ApiError('job_not_found', 'Job não encontrado', 404);
    return job;
  }

  getJob(jobId: string, sessionToken?: string): MemorialJob | undefined {
    const row = this.db.prepare('SELECT * FROM memorial_jobs WHERE job_id = ?').get(jobId) as
      | JobRow
      | undefined;
    if (!row || (sessionToken !== undefined && !this.authenticate(row.session_id, sessionToken))) return undefined;
    return rowToJob(row);
  }

  listJobs(sessionId: string): MemorialJob[] {
    const rows = this.db
      .prepare('SELECT * FROM memorial_jobs WHERE session_id = ? ORDER BY created_at')
      .all(sessionId) as unknown as JobRow[];
    return rows.map(rowToJob);
  }

  findSessionByReceipt(receiptId: string): MemorialSession | undefined {
    const row = this.db
      .prepare('SELECT * FROM memorial_sessions WHERE confirmation_receipt_id = ?')
      .get(receiptId) as SessionRow | undefined;
    return row ? rowToSession(row) : undefined;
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
    if (!this.getSession(sessionId)) throw new ApiError('invalid_session', 'Sessão inválida', 401);
    return this.applyMusicSelection(sessionId, musica, now);
  }

  private applyMusicSelection(
    sessionId: string,
    musica: MusicSelection | null,
    now?: string,
  ): { session: MemorialSession; versioned: boolean } {
    validateMusicSelection(musica ?? undefined);
    const session = this.getSession(sessionId)!;
    if (session.data) {
      const next: CardData = { ...session.data };
      if (musica) next.musica = { ...musica };
      else delete next.musica;
      const nextHash = computeDataHash(next); // valida antes de gravar
      // Apenas a seleção integralmente igual ao card é no-op: metadados
      // alterados também exigem nova confirmação explícita.
      if (nextHash === computeDataHash(session.data)) return { session, versioned: false };
      const result = this.db
        .prepare(
          `UPDATE memorial_sessions
           SET data_json = ?, data_version = data_version + 1, status = 'awaiting_confirmation',
               confirmation_token_hash = NULL, confirmation_data_hash = NULL,
               confirmation_data_version = NULL, confirmation_expires_at = NULL,
               confirmed_at = NULL, confirmation_receipt_id = NULL, updated_at = ?
           WHERE session_id = ? AND data_version = ?`,
        )
        .run(JSON.stringify(next), nowIso(now), sessionId, session.data_version);
      if (result.changes === 0) throw new ApiError('version_conflict', 'Versão dos dados mudou', 409);
      return { session: this.getSession(sessionId)!, versioned: true };
    }
    const row = this.db.prepare('SELECT state_json FROM memorial_chat_progress WHERE session_id = ?').get(sessionId) as
      | { state_json: string }
      | undefined;
    const progress: Partial<CardData> = row ? (JSON.parse(row.state_json) as Partial<CardData>) : {};
    if (musica) progress.musica = { ...musica };
    else delete progress.musica;
    this.db.prepare(`INSERT INTO memorial_chat_progress (session_id, state_json) VALUES (?, ?)
      ON CONFLICT(session_id) DO UPDATE SET state_json=excluded.state_json`).run(sessionId, JSON.stringify(progress));
    this.db.prepare('UPDATE memorial_sessions SET updated_at = ? WHERE session_id = ?').run(nowIso(now), sessionId);
    return { session: this.getSession(sessionId)!, versioned: false };
  }

  createAdjustmentJob(input: {
    sessionId: string;
    sourceJobId: string;
    overrides: Record<string, number>;
    now?: string;
  }): BeginGenerationResult {
    const now = nowIso(input.now);
    const source = this.getJob(input.sourceJobId);
    if (!source || source.session_id !== input.sessionId) {
      return reject('confirmation_mismatch', 'Job original não pertence à sessão');
    }
    if (source.status !== 'done' || !source.data) {
      return reject('confirmation_required', 'Ajuste exige uma vinheta concluída');
    }
    const key = sha256Hex(`adjust:${source.job_id}:${canonicalJson(input.overrides)}`);
    const existing = this.findJob(input.sessionId, key);
    if (existing) return { status: 'existing', job: existing, replayed: true };
    const jobId = newJobId();
    this.db
      .prepare(
        `INSERT INTO memorial_jobs (
          job_id, session_id, data_version, data_hash, idempotency_key,
          status, data_json, overrides_json, adjustment_of, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'pending_dispatch', ?, ?, ?, ?, ?)`,
      )
      .run(jobId, source.session_id, source.data_version, source.data_hash, key,
        JSON.stringify(source.data), JSON.stringify(input.overrides), source.job_id, now, now);
    return { status: 'created', job: this.getJob(jobId)!, replayed: false };
  }

  listActiveJobs(): MemorialJob[] {
    const rows = this.db
      .prepare(`SELECT * FROM memorial_jobs WHERE status IN ('pending_dispatch', 'queued', 'running') ORDER BY created_at`)
      .all() as unknown as JobRow[];
    return rows.map(rowToJob);
  }

  completeJob(
    jobId: string,
    input: { artifacts: JobArtifact[]; renderId?: string; engineUsed?: string; metrics?: Record<string, unknown>; now?: string },
  ): MemorialJob {
    const timestamp = nowIso(input.now);
    const result = this.db
      .prepare(
        `UPDATE memorial_jobs
         SET status = 'done', artifacts_json = ?, render_id = ?, engine_used = ?, metrics_json = ?, error = NULL, updated_at = ?
         WHERE job_id = ?`,
      )
      .run(JSON.stringify(input.artifacts), input.renderId ?? null, input.engineUsed ?? null,
        input.metrics ? JSON.stringify(input.metrics) : null, timestamp, jobId);
    if (result.changes === 0) throw new ApiError('job_not_found', 'Job não encontrado', 404);
    const job = this.getJob(jobId)!;
    if (!job.adjustment_of) {
      this.db.prepare(`UPDATE memorial_sessions SET status = 'done', updated_at = ? WHERE session_id = ?`)
        .run(timestamp, job.session_id);
    }
    return job;
  }

  failJob(jobId: string, errorCode: string, now?: string): MemorialJob {
    const result = this.db
      .prepare(`UPDATE memorial_jobs SET status = 'failed', error = ?, updated_at = ? WHERE job_id = ?`)
      .run(errorCode, nowIso(now), jobId);
    if (result.changes === 0) throw new ApiError('job_not_found', 'Job não encontrado', 404);
    return this.getJob(jobId)!;
  }

  /**
   * Expurgo de retenção (R3 §1) em transação única:
   * - sessões com recência (updated_at/created_at) anterior ao corte e sem job
   *   em andamento saem junto com chat, progresso e jobs;
   * - artefatos só saem se não restar nenhum job (de sessão preservada) que os
   *   referencie — ids são content-addressed e podem ser compartilhados;
   * - artefatos órfãos com created_at anterior ao corte também saem.
   */
  // ---------------- fala do agente no chat ----------------

  upsertChatAudio(entry: { audioKey: string; sessionId: string; status: ChatAudioStatus }): ChatAudioRecord {
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO memorial_chat_audio (audio_key, session_id, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(audio_key) DO UPDATE SET status=excluded.status, reason=NULL, updated_at=excluded.updated_at`,
      )
      .run(entry.audioKey, entry.sessionId, entry.status, now, now);
    return this.getChatAudio(entry.audioKey)!;
  }

  countChatAudio(sessionId: string): number {
    // N2 do parecer r2: só falas vivas gastam a cota — `unavailable` (recusada
    // por limite ou falha do motor) não é consumo, é recusa.
    const row = this.db
      .prepare("SELECT COUNT(*) AS n FROM memorial_chat_audio WHERE session_id = ? AND status IN ('pending', 'ready')")
      .get(sessionId) as { n: number } | undefined;
    return Number(row?.n ?? 0);
  }

  appendAssistantMessage(sessionId: string, token: string, version: number, reply: string): MemorialSession {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.requireSession(sessionId, token);
      const session = this.getSession(sessionId)!;
      if (session.data_version !== version) throw new ApiError('version_conflict', 'Versão alterada', 409);
      this.db
        .prepare("INSERT INTO memorial_chat (session_id, role, content) VALUES (?, 'assistant', ?)")
        .run(sessionId, reply);
      this.db.prepare('UPDATE memorial_sessions SET updated_at = ? WHERE session_id = ?').run(nowIso(), sessionId);
      const updated = this.getSession(sessionId)!;
      this.db.exec('COMMIT');
      return updated;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  getChatAudio(audioKey: string): ChatAudioRecord | undefined {
    const row = this.db
      .prepare('SELECT audio_key, session_id, status, artifact_id, engine, voice, reason, created_at, updated_at FROM memorial_chat_audio WHERE audio_key = ?')
      .get(audioKey) as ChatAudioRecord | undefined;
    return row ? { ...row } : undefined;
  }

  completeChatAudio(audioKey: string, input: { artifactId: string; engine: string; voice: string }): void {
    this.db
      .prepare(
        `UPDATE memorial_chat_audio SET status='ready', artifact_id=?, engine=?, voice=?, reason=NULL, updated_at=?
         WHERE audio_key = ?`,
      )
      .run(input.artifactId, input.engine, input.voice, nowIso(), audioKey);
  }

  failChatAudio(audioKey: string, reason: string): void {
    this.db
      .prepare(`UPDATE memorial_chat_audio SET status='unavailable', reason=?, updated_at=? WHERE audio_key = ?`)
      .run(reason.slice(0, 200), nowIso(), audioKey);
  }

  sessionOwnsChatAudio(sessionId: string, artifactId: string): boolean {
    const row = this.db
      .prepare('SELECT 1 AS ok FROM memorial_chat_audio WHERE session_id = ? AND artifact_id = ? LIMIT 1')
      .get(sessionId, artifactId) as { ok: number } | undefined;
    return Boolean(row);
  }

  purgeExpired(options: PurgeOptions): PurgeResult {
    const cutoff = options.cutoff;
    const result: PurgeResult = {
      cutoff,
      sessions_removed: 0,
      chat_removed: 0,
      chat_progress_removed: 0,
      jobs_removed: 0,
      artifacts_removed: 0,
      artifacts: [],
    };
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const purgeSessions = this.db
        .prepare(
          `SELECT session_id FROM memorial_sessions
           WHERE COALESCE(updated_at, created_at) < ?
             AND session_id NOT IN (
               SELECT DISTINCT session_id FROM memorial_jobs
               WHERE status IN ('pending_dispatch', 'queued', 'running')
             )
           ORDER BY session_id`,
        )
        .all(cutoff) as Array<{ session_id: string }>;
      const sessionIds = purgeSessions.map((row) => row.session_id);
      const candidates = new Set<string>();

      for (const batch of chunk(sessionIds, SQL_IN_BATCH)) {
        const placeholders = batch.map(() => '?').join(',');
        const jobs = this.db
          .prepare(`SELECT artifacts_json FROM memorial_jobs WHERE session_id IN (${placeholders})`)
          .all(...batch) as Array<{ artifacts_json: string | null }>;
        for (const job of jobs) {
          for (const artifactId of artifactIdsFromJson(job.artifacts_json)) candidates.add(artifactId);
        }
        result.chat_removed += changesOf(
          this.db.prepare(`DELETE FROM memorial_chat WHERE session_id IN (${placeholders})`).run(...batch),
        );
        result.chat_progress_removed += changesOf(
          this.db.prepare(`DELETE FROM memorial_chat_progress WHERE session_id IN (${placeholders})`).run(...batch),
        );
        // Fala do agente no chat expira junto com a sessão (R3: 7 dias).
        this.db.prepare(`DELETE FROM memorial_chat_audio WHERE session_id IN (${placeholders})`).run(...batch);
        result.jobs_removed += changesOf(
          this.db.prepare(`DELETE FROM memorial_jobs WHERE session_id IN (${placeholders})`).run(...batch),
        );
        result.sessions_removed += changesOf(
          this.db.prepare(`DELETE FROM memorial_sessions WHERE session_id IN (${placeholders})`).run(...batch),
        );
      }

      const oldArtifacts = this.db
        .prepare('SELECT artifact_id FROM memorial_artifacts WHERE created_at < ?')
        .all(cutoff) as Array<{ artifact_id: string }>;
      for (const row of oldArtifacts) candidates.add(row.artifact_id);

      if (candidates.size > 0) {
        const remaining = this.db
          .prepare('SELECT artifacts_json FROM memorial_jobs WHERE artifacts_json IS NOT NULL')
          .all() as Array<{ artifacts_json: string | null }>;
        const referenced = new Set<string>();
        for (const row of remaining) {
          for (const artifactId of artifactIdsFromJson(row.artifacts_json)) referenced.add(artifactId);
        }
        // Artefatos de fala do chat continuam vivos enquanto a linha da sessão existir.
        const chatAudio = this.db
          .prepare('SELECT artifact_id FROM memorial_chat_audio WHERE artifact_id IS NOT NULL')
          .all() as Array<{ artifact_id: string }>;
        for (const row of chatAudio) referenced.add(row.artifact_id);
      const getArtifact = this.db.prepare(
          'SELECT artifact_id, content_type FROM memorial_artifacts WHERE artifact_id = ?',
        );
        const deleteArtifact = this.db.prepare('DELETE FROM memorial_artifacts WHERE artifact_id = ?');
        for (const artifactId of candidates) {
          if (referenced.has(artifactId)) continue;
          const row = getArtifact.get(artifactId) as PurgeArtifactRef | undefined;
          if (!row) continue;
          deleteArtifact.run(artifactId);
          result.artifacts_removed += 1;
          result.artifacts.push({ artifact_id: row.artifact_id, content_type: row.content_type });
        }
      }

      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        /* transação já encerrada */
      }
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }

  private requireSession(sessionId: string, sessionToken: string): SessionRow {
    const row = this.db.prepare('SELECT * FROM memorial_sessions WHERE session_id = ?').get(sessionId) as
      | SessionRow
      | undefined;
    if (!row || !safeEqual(row.session_token_hash, hashToken(sessionToken))) {
      throw new ApiError('invalid_session', 'Sessão inválida', 401);
    }
    return row;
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

const SQL_IN_BATCH = 200;

function chunk<T>(items: T[], size: number): T[][] {
  const batches: T[][] = [];
  for (let i = 0; i < items.length; i += size) batches.push(items.slice(i, i + size));
  return batches;
}

function changesOf(result: { changes: number | bigint }): number {
  return Number(result.changes);
}

function artifactIdsFromJson(json: string | null): string[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json) as unknown;
    if (!Array.isArray(parsed)) return [];
    const ids: string[] = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') continue;
      const id = (entry as { artifact_id?: unknown }).artifact_id;
      if (typeof id === 'string' && id.length > 0) ids.push(id);
    }
    return ids;
  } catch {
    return [];
  }
}
