import type { FileArtifactStore } from '../artifacts/fileArtifactStore.js';
import type { SafeLogEntry } from '../http/safeLog.js';
import type { PurgeResult, SessionStore } from '../store/sessionStore.js';

/** R3 §1: retenção de 7 dias para homenagens, conversas e arquivos. */
export const RETENTION_DAYS = 7;
export const RETENTION_MS = RETENTION_DAYS * 24 * 60 * 60 * 1000;
export const RETENTION_INTERVAL_MS = 24 * 60 * 60 * 1000;

export interface RetentionRunResult extends PurgeResult {
  /** Arquivos de artefatos removidos junto com metadados expurgados. */
  files_removed: number;
  /** Arquivos órfãos (sem metadado) mais antigos que o corte. */
  orphans_removed: string[];
}

export interface RetentionPurgerOptions {
  retentionMs?: number;
  now?: () => number;
  logger?: (entry: SafeLogEntry) => void;
}

/**
 * Expurgo de retenção do memorial-api: DB (sessões + filhos + metadados de
 * artefato) e arquivos em MEMORIAL_ARTIFACT_DIR. Roda no start do servidor e
 * a cada 24h; também pode ser disparado manualmente pelo gatilho autenticado.
 */
export class RetentionPurger {
  private readonly retentionMs: number;
  private readonly now: () => number;
  private readonly logger: (entry: SafeLogEntry) => void;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly store: SessionStore,
    private readonly artifacts: FileArtifactStore,
    options: RetentionPurgerOptions = {},
  ) {
    this.retentionMs = options.retentionMs ?? RETENTION_MS;
    this.now = options.now ?? Date.now;
    this.logger = options.logger ?? (() => undefined);
  }

  run(now?: string): RetentionRunResult {
    const nowMs = now !== undefined ? Date.parse(now) : this.now();
    const cutoffMs = nowMs - this.retentionMs;
    const cutoff = new Date(cutoffMs).toISOString();
    const purged = this.store.purgeExpired({ cutoff });
    let filesRemoved = 0;
    for (const artifact of purged.artifacts) {
      try {
        if (this.artifacts.remove(artifact.artifact_id, artifact.content_type)) filesRemoved += 1;
      } catch {
        // Falha em um arquivo não pode interromper o expurgo dos demais;
        // o órfão fica para a varredura por mtime no próximo ciclo.
        this.logger({ event: 'retention.file_error' });
      }
    }
    const orphansRemoved = this.artifacts.pruneOrphans(cutoffMs);
    const result: RetentionRunResult = { ...purged, files_removed: filesRemoved, orphans_removed: orphansRemoved };
    this.logger({
      event: 'retention.purge',
      sessions_removed: result.sessions_removed,
      chat_removed: result.chat_removed,
      chat_progress_removed: result.chat_progress_removed,
      jobs_removed: result.jobs_removed,
      artifacts_removed: result.artifacts_removed,
      files_removed: result.files_removed,
      orphans_removed: result.orphans_removed.length,
    });
    return result;
  }

  /** Executa já no start e agenda um ciclo diário (timer não segura o processo). */
  start(intervalMs = RETENTION_INTERVAL_MS): void {
    if (this.timer) return;
    try {
      this.run();
    } catch {
      this.logger({ event: 'retention.error' });
    }
    this.timer = setInterval(() => {
      try {
        this.run();
      } catch {
        this.logger({ event: 'retention.error' });
      }
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}
