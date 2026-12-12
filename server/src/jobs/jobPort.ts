import { createHash } from 'node:crypto';

import type { MemorialJob } from '../types.js';

/**
 * Porta de job de áudio. Nesta fatia, produção fica `disabled`;
 * o teste usa `FakeJobPort`. JobPort só pode ser chamado APÓS o
 * commit da transação que criou o job.
 */
export interface JobPort {
  isAvailable(): boolean;
  createJob(input: { jobId: string; dataVersion: number; dataHash: string }): Promise<string>;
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
}

/** Fake local para testes: registra chamadas e permite atraso/falha. */
export class FakeJobPort implements JobPort {
  isAvailable(): boolean { return true; }

  calls = 0;
  created: Array<{ jobId: string; dataVersion: number; dataHash: string }> = [];
  private readonly delayMs: number;
  private readonly failWith: Error | undefined;

  constructor(options?: { delayMs?: number; failWith?: Error }) {
    this.delayMs = options?.delayMs ?? 0;
    this.failWith = options?.failWith;
  }

  async createJob(input: { jobId: string; dataVersion: number; dataHash: string }): Promise<string> {
    this.calls += 1;
    this.created.push({ ...input });
    if (this.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    }
    if (this.failWith) throw this.failWith;
    return `job_provider_${createHash('sha256').update(input.jobId).digest('hex').slice(0, 24)}`;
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
