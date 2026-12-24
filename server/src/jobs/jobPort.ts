import { createHash } from 'node:crypto';

import type { CardData, MemorialJob } from '../types.js';

/**
 * Porta de job de áudio (Fase 4). O VinhetaService só chama a porta APÓS o
 * commit da transação que consumiu a confirmação. `createJob` despacha;
 * `pollJob` acompanha até concluir e devolve os bytes para o memorial-api
 * persistir imediatamente (o artefato do provedor é efêmero/de uso único).
 */
export interface JobDispatchInput {
  jobId: string;
  dataVersion: number;
  dataHash: string;
  /** Snapshot dos dados confirmados que o job renderiza. */
  data: CardData;
  /** Overrides de apresentação (ajustes); ausente = preset puro. */
  overrides?: Record<string, number>;
  /** Chave idempotente do memorial (o provedor deduplica por ela). */
  idempotencyKey: string;
}

export type JobPollResult =
  | {
      state: 'pending';
      status: string;
      /** Novo job do provedor após re-despacho/fallback (poller atualiza). */
      providerJobId?: string;
      engineUsed?: string;
    }
  | {
      state: 'done';
      bytes: Buffer;
      contentType: string;
      renderId?: string;
      engineUsed?: string;
      metrics?: Record<string, unknown>;
    }
  | { state: 'failed'; code: string };

export interface JobPort {
  isAvailable(): boolean;
  createJob(input: JobDispatchInput): Promise<string>;
  pollJob(job: MemorialJob): Promise<JobPollResult>;
}

export class AudioUnavailableError extends Error {
  constructor(message = 'Áudio indisponível') {
    super(message);
    this.name = 'AudioUnavailableError';
  }
}

export class DisabledJobPort implements JobPort {
  isAvailable(): boolean { return false; }

  async createJob(): Promise<string> {
    throw new AudioUnavailableError();
  }

  async pollJob(): Promise<JobPollResult> {
    throw new AudioUnavailableError();
  }
}

/** Fake local para testes: registra chamadas, conclui no poll com MP3 falso. */
export class FakeJobPort implements JobPort {
  isAvailable(): boolean { return true; }

  calls = 0;
  polls = 0;
  created: JobDispatchInput[] = [];
  private readonly delayMs: number;
  private readonly failWith: Error | undefined;
  private readonly failPollWith: string | undefined;

  constructor(options?: { delayMs?: number; failWith?: Error; failPollWith?: string }) {
    this.delayMs = options?.delayMs ?? 0;
    this.failWith = options?.failWith;
    this.failPollWith = options?.failPollWith;
  }

  async createJob(input: JobDispatchInput): Promise<string> {
    this.calls += 1;
    this.created.push({ ...input });
    if (this.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    }
    if (this.failWith) throw this.failWith;
    return providerJobId(input.jobId);
  }

  async pollJob(job: MemorialJob): Promise<JobPollResult> {
    this.polls += 1;
    if (this.failPollWith) return { state: 'failed', code: this.failPollWith };
    const renderId = createHash('sha256')
      .update(`${job.data_hash}:${JSON.stringify(job.overrides ?? {})}`)
      .digest('hex')
      .slice(0, 16);
    return {
      state: 'done',
      bytes: Buffer.from(`ID3-fake-vinheta-${renderId}`),
      contentType: 'audio/mpeg',
      renderId,
      engineUsed: 'fake',
      metrics: { lufs: -14.0, true_peak_dbtp: -1.5, duration_s: 30, cached: false, render_id: renderId },
    };
  }
}

export function providerJobId(jobId: string): string {
  return `job_provider_${createHash('sha256').update(jobId).digest('hex').slice(0, 24)}`;
}

export function jobView(job: MemorialJob): {
  job_id: string;
  status: string;
  provider_job_id?: string;
  replayed?: boolean;
} {
  return {
    job_id: job.job_id,
    status: job.status,
    provider_job_id: job.provider_job_id,
  };
}
