import {
  ApiError,
  computeDataHash,
  computeIdempotencyKey,
  hashToken,
  type JobStatus,
} from '../types.js';
import type { JobPort } from '../jobs/jobPort.js';
import type { SessionStore } from '../store/sessionStore.js';
import { MemoryVoiceCatalog, assertVoiceSelectable } from '../catalog/voiceCatalog.js';
import type { VoiceCatalog } from '../types.js';

export interface GenerateInput {
  sessionId: string;
  sessionToken: string;
  dataVersion: number;
  confirmationToken: string;
  audioEnabled: boolean;
  now?: string;
}

export interface GenerateAccepted {
  httpStatus: 202;
  job_id: string;
  status: JobStatus;
  replayed: boolean;
  provider_job_id?: string;
}

/**
 * Orquestra a trava versionada. Ordem do spec §4.6:
 * validar sessão/versão/hash → idempotency_key → replay → transação
 * (valida/consome token + insere job) → JobPort após commit.
 */
export class VinhetaService {
  constructor(
    private readonly store: SessionStore,
    private readonly jobPort: JobPort,
    private readonly catalog: VoiceCatalog = new MemoryVoiceCatalog(),
  ) {}

  async generate(input: GenerateInput): Promise<GenerateAccepted> {
    const session = this.store.getSession(input.sessionId);
    if (!session || !this.store.authenticate(input.sessionId, input.sessionToken)) {
      throw new ApiError('invalid_session', 'Sessão inválida', 401);
    }
    if (!session.data || session.data_version !== input.dataVersion) {
      throw new ApiError('stale_confirmation', 'Versão dos dados mudou; confirme novamente', 409);
    }

    const currentDataHash = computeDataHash(session.data);
    const idempotencyKey = computeIdempotencyKey(session.session_id, session.data_version, currentDataHash);

    // 1) Replay de job já existente: não exige token não consumido e não
    // chama JobPort. O token precisa pertencer à sessão/versão/hash do job.
    const existing = this.store.findJob(session.session_id, idempotencyKey);
    if (existing) {
      this.assertReplayToken(input.confirmationToken, existing);
      return this.accepted(existing, true);
    }

    // 2) Áudio indisponível/flag off: 503 antes de consumir confirmação ou criar job.
    if (!input.audioEnabled || !this.jobPort.isAvailable()) {
      throw new ApiError('audio_unavailable', 'Áudio indisponível', 503);
    }

    // 3) Voz precisa ser homologada na combinação exata (mesma transação no store).
    assertVoiceSelectable(session.data, this.catalog, 'generate');

    if (!session.confirmation_token_hash || !session.confirmation_data_hash) {
      throw new ApiError('confirmation_required', 'Confirmação obrigatória', 409);
    }
    if (session.confirmation_data_version !== input.dataVersion) {
      throw new ApiError('stale_confirmation', 'Confirmação de outra versão dos dados', 409);
    }
    if (session.confirmation_data_hash !== currentDataHash) {
      throw new ApiError('stale_confirmation', 'Hash dos dados mudou; confirme novamente', 409);
    }

    // 2) Transação de consumo + inserção. `audioEnabled=false` rejeita
    // antes de consumir/criar e devolve 503 sem chamar JobPort.
    const result = this.store.createJobWithConsumedToken({
      sessionId: input.sessionId,
      sessionToken: input.sessionToken,
      dataVersion: input.dataVersion,
      confirmationToken: input.confirmationToken,
      audioEnabled: input.audioEnabled && this.jobPort.isAvailable(),
      now: input.now,
      beforeCommit: (data) => assertVoiceSelectable(data, this.catalog, 'generate'),
    });

    if (result.status === 'rejected') throw result.error;
    if (result.status === 'existing') {
      // Perdeu a corrida: o job vencedor já é o mesmo retorno idempotente.
      return this.accepted(result.job, true);
    }

    // 3) JobPort somente após o commit. Se o processo cair aqui, o job
    // fica pending_dispatch — nunca duas criações para a mesma chave.
    const providerId = await this.jobPort.createJob({
      jobId: result.job.job_id,
      dataVersion: result.job.data_version,
      dataHash: result.job.data_hash,
    });
    const updated = this.store.markJobDispatched(result.job.job_id, providerId, 'queued', input.now);
    return this.accepted(updated, false);
  }

  private assertReplayToken(
    confirmationToken: string,
    job: { session_id: string; data_version: number; data_hash: string },
  ): void {
    const session = this.store.getSession(job.session_id);
    if (!session) throw new ApiError('confirmation_mismatch', 'Token não pertence à sessão', 409);
    const tokenHash = hashToken(confirmationToken);
    if (
      session.consumed_confirmation_token_hash !== tokenHash ||
      session.consumed_confirmation_data_version !== job.data_version ||
      session.consumed_confirmation_data_hash !== job.data_hash ||
      session.consumed_job_id === undefined
    ) {
      throw new ApiError('confirmation_mismatch', 'Token não pertence a esta sessão/versão/hash', 409);
    }
  }

  private accepted(
    job: { job_id: string; status: JobStatus; provider_job_id?: string },
    replayed: boolean,
  ): GenerateAccepted {
    return {
      httpStatus: 202,
      job_id: job.job_id,
      status: job.status,
      replayed,
      provider_job_id: job.provider_job_id,
    };
  }
}
