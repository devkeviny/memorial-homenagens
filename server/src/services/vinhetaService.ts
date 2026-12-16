import {
  ApiError,
  computeDataHash,
  computeIdempotencyKey,
  hashToken,
  sanitizeOverrides,
  type JobStatus,
  type MemorialJob,
} from '../types.js';
import { AudioUnavailableError, type JobPort } from '../jobs/jobPort.js';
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

export interface GenerateAuthorizedInput {
  /** Recibo público emitido no clique de confirmação do visitante. */
  receiptId: string;
  audioEnabled: boolean;
  now?: string;
}

export interface GenerateAccepted {
  httpStatus: 202;
  job_id: string;
  status: JobStatus;
  replayed: boolean;
  provider_job_id?: string;
  render_id?: string;
}

/**
 * Orquestra a trava versionada. Ordem do spec §4.6:
 * validar sessão/versão/hash → idempotency_key → replay → transação
 * (valida/consome confirmação + insere job) → JobPort após commit.
 *
 * Fase 4: dois caminhos de credencial com a MESMA trava —
 * o clique do visitante (confirmationToken) e a ferramenta do agente
 * (receiptId emitido naquele clique). Ajustes de apresentação sobre uma
 * vinheta concluída não pedem nova confirmação de conteúdo: o conteúdo
 * confirmado não muda, só a mixagem (overrides com clamp).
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

    // 1) Replay de job já existente: não exige confirmação não consumida e
    // não chama JobPort. A credencial precisa pertencer à sessão/versão/hash.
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
      return this.accepted(result.job, true);
    }
    return this.dispatch(result.job, input.now);
  }

  /**
   * Caminho da ferramenta do agente: o recibo só existe se o visitante
   * clicou em confirmar; sem recibo válido da sessão, recusa — mesmo que
   * o visitante tente convencer o agente no chat.
   */
  async generateAuthorized(input: GenerateAuthorizedInput): Promise<GenerateAccepted> {
    const session = this.store.findSessionByReceipt(input.receiptId);
    if (!session || !session.data) {
      throw new ApiError('receipt_invalid', 'Recibo de confirmação inválido', 403);
    }
    if (!input.audioEnabled || !this.jobPort.isAvailable()) {
      throw new ApiError('audio_unavailable', 'Áudio indisponível', 503);
    }
    assertVoiceSelectable(session.data, this.catalog, 'generate');
    const result = this.store.createJobWithConsumedToken({
      sessionId: session.session_id,
      sessionToken: '',
      dataVersion: session.data_version,
      receiptId: input.receiptId,
      audioEnabled: input.audioEnabled && this.jobPort.isAvailable(),
      now: input.now,
      beforeCommit: (data) => assertVoiceSelectable(data, this.catalog, 'generate'),
    });
    if (result.status === 'rejected') throw result.error;
    if (result.status === 'existing') return this.accepted(result.job, true);
    return this.dispatch(result.job, input.now);
  }

  /**
   * Ajuste de apresentação ("música mais baixa", "intro mais curta") sobre
   * uma vinheta concluída da própria sessão. Conteúdo não muda: overrides
   * com clamp; mesmo ajuste de novo = mesmo job (replay) e mesmo render.
   */
  async adjust(input: {
    sessionId: string;
    sessionToken?: string;
    jobId: string;
    overrides: unknown;
    audioEnabled: boolean;
    now?: string;
  }): Promise<GenerateAccepted> {
    if (input.sessionToken !== undefined) {
      const session = this.store.getSession(input.sessionId);
      if (!session || !this.store.authenticate(input.sessionId, input.sessionToken)) {
        throw new ApiError('invalid_session', 'Sessão inválida', 401);
      }
    }
    if (!input.audioEnabled || !this.jobPort.isAvailable()) {
      throw new ApiError('audio_unavailable', 'Áudio indisponível', 503);
    }
    const overrides = sanitizeOverrides(input.overrides);
    if (Object.keys(overrides).length === 0) {
      throw new ApiError('invalid_override', 'Informe ao menos um ajuste', 422);
    }
    const source = this.store.getJob(input.jobId);
    if (!source || source.session_id !== input.sessionId) {
      throw new ApiError('forbidden', 'Job não pertence à sessão', 403);
    }
    if (source.status !== 'done') {
      throw new ApiError('confirmation_required', 'Ajuste exige uma vinheta concluída', 409);
    }
    const result = this.store.createAdjustmentJob({
      sessionId: input.sessionId,
      sourceJobId: source.adjustment_of ?? source.job_id,
      overrides: { ...(source.overrides ?? {}), ...overrides },
      now: input.now,
    });
    if (result.status === 'rejected') throw result.error;
    if (result.status === 'existing') return this.accepted(result.job, true);
    return this.dispatch(result.job, input.now);
  }

  /** JobPort somente após o commit. Falha de despacho deixa pending_dispatch. */
  private async dispatch(job: MemorialJob, now?: string): Promise<GenerateAccepted> {
    if (!job.data) {
      const failed = this.store.failJob(job.job_id, 'job_data_missing', now);
      return this.accepted(failed, false);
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
      const updated = this.store.markJobDispatched(job.job_id, providerId, 'queued', now);
      return this.accepted(updated, false);
    } catch (error) {
      if (error instanceof AudioUnavailableError) {
        // O poller re-despacha pending_dispatch; a confirmação já foi
        // consumida pela transação e o job é o registro durável do pedido.
        return this.accepted(job, false);
      }
      throw error;
    }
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

  private accepted(job: MemorialJob, replayed: boolean): GenerateAccepted {
    return {
      httpStatus: 202,
      job_id: job.job_id,
      status: job.status,
      replayed,
      provider_job_id: job.provider_job_id,
      render_id: job.render_id,
    };
  }
}
