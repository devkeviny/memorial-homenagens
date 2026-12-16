import type { FileArtifactStore } from '../artifacts/fileArtifactStore.js';
import type { SessionStore } from '../store/sessionStore.js';
import { AudioUnavailableError, type JobPort } from './jobPort.js';

/**
 * Acompanha jobs ativos: re-despacha `pending_dispatch` (crash entre commit
 * e despacho, ou provedor fora do ar), faz polling dos despachados, baixa o
 * artefato efêmero uma única vez e persiste antes de marcar `done`.
 * Teto de acompanhamento: 600 s por job (T4.2); depois disso, falha honesta.
 */
export const JOB_TIMEOUT_MS = 600_000;

export interface JobPollerOptions {
  timeoutMs?: number;
  now?: () => number;
  logger?: (event: Record<string, unknown>) => void;
}

export class JobPoller {
  private readonly timeoutMs: number;
  private readonly now: () => number;
  private readonly logger: (event: Record<string, unknown>) => void;
  private timer: ReturnType<typeof setInterval> | undefined;
  private ticking = false;

  constructor(
    private readonly store: SessionStore,
    private readonly jobPort: JobPort,
    private readonly artifacts: FileArtifactStore,
    options: JobPollerOptions = {},
  ) {
    this.timeoutMs = options.timeoutMs ?? JOB_TIMEOUT_MS;
    this.now = options.now ?? Date.now;
    this.logger = options.logger ?? (() => undefined);
  }

  start(intervalMs = 3_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick().catch(() => undefined);
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      for (const job of this.store.listActiveJobs()) {
        await this.advance(job.job_id).catch(() => undefined);
      }
    } finally {
      this.ticking = false;
    }
  }

  private async advance(jobId: string): Promise<void> {
    const job = this.store.getJob(jobId);
    if (!job) return;
    const ageMs = this.now() - Date.parse(job.created_at);
    if (ageMs > this.timeoutMs) {
      this.store.failJob(job.job_id, 'job_timeout');
      this.logger({ event: 'job.timeout', job_id: job.job_id });
      return;
    }

    if (job.status === 'pending_dispatch' || !job.provider_job_id) {
      if (!job.data) {
        this.store.failJob(job.job_id, 'job_data_missing');
        return;
      }
      try {
        const providerId = await this.jobPort.createJob({
          jobId: job.job_id,
          dataVersion: job.data_version,
          dataHash: job.data_hash,
          data: job.data,
          overrides: job.overrides,
          idempotencyKey: job.idempotency_key,
        });
        this.store.markJobDispatched(job.job_id, providerId, 'queued');
        this.logger({ event: 'job.dispatched', job_id: job.job_id });
      } catch (error) {
        if (error instanceof AudioUnavailableError) return; // tenta no próximo tick
        throw error;
      }
      return;
    }

    let result;
    try {
      result = await this.jobPort.pollJob(job);
    } catch (error) {
      if (error instanceof AudioUnavailableError) return;
      throw error;
    }

    if (result.state === 'pending') {
      if (result.providerJobId && result.providerJobId !== job.provider_job_id) {
        this.store.markJobDispatched(job.job_id, result.providerJobId, 'queued');
        this.logger({ event: 'job.redispatched', job_id: job.job_id });
      } else if (result.status === 'running' && job.status === 'queued') {
        this.store.markJobDispatched(job.job_id, job.provider_job_id, 'running');
      }
      return;
    }
    if (result.state === 'failed') {
      this.store.failJob(job.job_id, result.code);
      this.logger({ event: 'job.failed', job_id: job.job_id, code: result.code });
      return;
    }

    // done: persistir os bytes ANTES de marcar done (download único).
    let metadata;
    try {
      metadata = await this.artifacts.save({ bytes: result.bytes, contentType: result.contentType });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code !== 'EEXIST') throw error;
      // Mesmo conteúdo já persistido (cache de render): reusa o artefato.
      const { createHash } = await import('node:crypto');
      const artifactId = `artifact_${createHash('sha256').update(result.bytes).update(result.contentType).digest('hex').slice(0, 32)}`;
      metadata = this.artifacts.getMetadata(artifactId);
      if (!metadata) throw error;
    }
    const durationS = typeof result.metrics?.duration_s === 'number' ? result.metrics.duration_s : undefined;
    this.store.completeJob(job.job_id, {
      artifacts: [
        {
          artifact_id: metadata.artifact_id,
          content_type: metadata.content_type,
          duration_ms: durationS !== undefined ? Math.round(durationS * 1000) : undefined,
        },
      ],
      renderId: result.renderId,
      engineUsed: result.engineUsed,
      metrics: result.metrics,
    });
    this.logger({ event: 'job.done', job_id: job.job_id, render_id: result.renderId ?? null });
  }
}
