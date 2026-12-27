import type {
  ConfirmationCardPayload,
  MemorialCard,
  MemorialJob,
  MemorialResponse,
  SessionState,
} from './memorialApi';

const CARD_STRINGS = ['nome', 'nascimento', 'falecimento', 'cidade', 'velorio', 'sepultamento', 'mensagem', 'voz'] as const;

export function isCardLike(value: unknown): value is MemorialCard {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const card = value as Record<string, unknown>;
  // `apelido` é opcional: ausente ou vazio é "não informado"; se vier, é texto.
  if (card.apelido !== undefined && typeof card.apelido !== 'string') return false;
  return CARD_STRINGS.every((key) => typeof card[key] === 'string' && (card[key] as string).trim() !== '');
}

/** Valida o confirmation_card vindo do servidor; nunca inventa campos. */
export function parseConfirmationCard(value: unknown): ConfirmationCardPayload | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const card = value as Record<string, unknown>;
  if (card.type !== 'confirmation_card') return null;
  if (!isCardLike(card.data)) return null;
  if (typeof card.data_version !== 'number' || !Number.isInteger(card.data_version) || card.data_version < 1) return null;
  if (typeof card.data_hash !== 'string' || !/^[0-9a-f]{64}$/.test(card.data_hash)) return null;
  if (!Array.isArray(card.actions) || card.actions.length < 2) return null;
  return {
    type: 'confirmation_card',
    data: card.data,
    data_version: card.data_version,
    data_hash: card.data_hash,
    actions: card.actions as ConfirmationCardPayload['actions'],
  };
}

export interface ChatTurnView {
  reply: string | null;
  confirmationCard: ConfirmationCardPayload | null;
  card: MemorialCard | null;
  version: number | null;
  status: string | null;
  /** Card presente no envelope mas inválido: erro honesto, nada aplicado. */
  invalidCard: boolean;
}

/** Traduz a resposta real de POST /chat para o que a tela mostra. */
export function readChatResponse(response: MemorialResponse): ChatTurnView {
  const reply = typeof response.reply === 'string' && response.reply.trim() ? response.reply : null;
  const version = typeof response.data_version === 'number' && Number.isInteger(response.data_version) ? response.data_version : null;
  const status = typeof response.status === 'string' ? response.status : null;
  const rawCard = response.confirmation_card;
  if (rawCard !== undefined && rawCard !== null) {
    const parsed = parseConfirmationCard(rawCard);
    if (parsed) {
      return { reply, confirmationCard: parsed, card: parsed.data, version: parsed.data_version, status, invalidCard: false };
    }
    return { reply, confirmationCard: null, card: null, version, status, invalidCard: true };
  }
  const legacy = isCardLike(response.data) ? response.data : isCardLike(response.card) ? response.card : null;
  // Contrato real do memorial-api (F1) com catálogo homologado NÃO vazio: enquanto
  // a voz não foi escolhida explicitamente, POST /chat devolve o state com os 8
  // campos base completos e SEM confirmation_card (data_version 0, status
  // "collecting"). Esse state card-like É o card da tela — sem ele o visitante
  // nunca veria o card nem o seletor de voz. Sem os campos de voz no card, a
  // seleção continua pendente (voiceSelectionState => choose) e a confirmação
  // segue bloqueada até a escolha explícita (fail-closed).
  const stateCard = !legacy && isCardLike(response.state) ? response.state : null;
  const card = legacy ?? stateCard;
  return { reply, confirmationCard: null, card, version, status, invalidCard: false };
}

export interface HydratedSession {
  card: MemorialCard | null;
  version: number | null;
  status: string;
  receiptId: string | null;
  confirmationActive: boolean;
}

/** Hidratação ao recarregar: estado real do memorial-api, sem simular conversa. */
export function hydrateSession(state: SessionState, nowMs: number = Date.now()): HydratedSession {
  const expires = typeof state.confirmation_expires_at === 'string' ? Date.parse(state.confirmation_expires_at) : NaN;
  return {
    card: isCardLike(state.data) ? state.data : null,
    version: Number.isInteger(state.data_version) ? state.data_version : null,
    status: state.status,
    receiptId: typeof state.receipt_id === 'string' ? state.receipt_id : null,
    confirmationActive: Number.isFinite(expires) && expires > nowMs,
  };
}

export function isTerminalJob(status: string): boolean {
  return status === 'done' || status === 'failed';
}

export type PollDecision = 'continue' | 'stop';

/** Polling manual/controlado: para em done/failed ou ao esgotar tentativas. */
export function nextPollDecision(job: MemorialJob, attempts: number, maxAttempts: number): PollDecision {
  if (isTerminalJob(job.status)) return 'stop';
  if (attempts >= maxAttempts) return 'stop';
  return 'continue';
}

export interface JobView {
  jobId: string;
  status: string;
  statusLabel: string;
  error: string | null;
  durationSeconds: number | null;
  duckMeasuredDb: number | null;
  lufs: number | null;
  engineUsed: string | null;
  artifactUrl: string | null;
  adjustmentOf: string | null;
}

const STATUS_LABELS: Record<string, string> = {
  pending_dispatch: 'Aguardando envio ao serviço de áudio',
  queued: 'Na fila do serviço de áudio',
  running: 'Gerando a vinheta',
  done: 'Vinheta pronta',
  failed: 'Falha na geração',
};

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Métricas reais do job — nenhum valor é inventado quando ausente. */
export function jobView(job: MemorialJob): JobView {
  const metrics = job.metrics ?? {};
  const durationS = finiteNumber(metrics.duration_s);
  const durationMs = finiteNumber(job.duration_ms);
  const durationSeconds = durationS ?? (durationMs !== null ? Math.round(durationMs / 100) / 10 : null);
  return {
    jobId: job.job_id,
    status: job.status,
    statusLabel: STATUS_LABELS[job.status] ?? job.status,
    error: typeof job.error === 'string' && job.error ? job.error : null,
    durationSeconds,
    duckMeasuredDb: finiteNumber(metrics.duck_measured_db),
    lufs: finiteNumber(metrics.lufs),
    engineUsed: typeof job.engine_used === 'string' ? job.engine_used : null,
    artifactUrl: job.artifact_url,
    adjustmentOf: typeof job.adjustment_of === 'string' ? job.adjustment_of : null,
  };
}

/** Lê o código de erro sem depender de instanceof (mantém o módulo puro/testável). */
export function errorCode(error: unknown): string | null {
  if (!error || typeof error !== 'object') return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' && code ? code : null;
}

/**
 * Mensagens honestas por código de erro — em linguagem de gente: nada de
 * "servidor", "catálogo", "card" ou nome de rota na cara do visitante.
 */
export function describeError(error: unknown): string {
  const code = errorCode(error);
  const raw = error instanceof Error ? error.message : '';
  if (code) {
    switch (code) {
      case 'version_conflict':
        return 'Atualizamos seus dados com o que acabou de ser confirmado. Confira o resumo e confirme de novo.';
      case 'invalid_session':
        return 'Seu atendimento expirou. Recarregue a página para começar outro.';
      case 'confirmation_required':
      case 'receipt_invalid':
        return 'A confirmação não está mais válida. Revise os dados e confirme novamente.';
      case 'incomplete_data':
        return 'Ainda falta alguma informação para gerar o áudio. Revise os dados e escolha a voz antes de confirmar.';
      case 'stale_version':
        return 'Atualizamos seus dados. Confira o resumo e confirme de novo.';
      case 'stale_confirmation':
        return 'A voz escolhida mudou desde a confirmação. Vamos mostrar seus dados de novo — confira e confirme outra vez.';
      case 'invalid_data':
        return raw || 'Algum dado não foi aceito. Revise o resumo antes de continuar.';
      case 'atendimento_unavailable':
        return 'O atendimento está indisponível agora. Tente novamente em instantes.';
      case 'audio_unavailable':
      case 'music_unavailable':
        return 'Não conseguimos preparar o áudio agora. Tente novamente em instantes.';
      case 'artifact_not_found':
      case 'invalid_artifact_url':
        return 'Este áudio não está mais disponível.';
      case 'forbidden':
        return 'Este conteúdo não pertence ao seu atendimento.';
      case 'job_not_found':
        return 'Não encontramos esse áudio.';
      default:
        return raw || 'Algo deu errado. Tente novamente.';
    }
  }
  if (raw) return raw;
  return 'Algo deu errado. Tente novamente.';
}

/**
 * Erro de rede não chega ao visitante como "Failed to fetch" (inglês cru do
 * navegador): TypeError de fetch e AbortError viram frase em PT-BR.
 */
export function describeNetworkError(error: unknown): string | null {
  const name = error && typeof error === 'object' ? (error as { name?: unknown }).name : undefined;
  const raw = error instanceof Error ? error.message : '';
  if (name === 'AbortError') return 'Não consegui enviar. Verifique sua conexão e tente de novo.';
  if (error instanceof TypeError && /failed to fetch|load failed|networkerror|fetch/i.test(raw)) {
    return 'Não consegui enviar. Verifique sua conexão e tente de novo.';
  }
  return null;
}

/** Formata duração real (segundos) para exibição; null quando desconhecida. */
export function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return 'Duração não informada';
  const total = Math.round(seconds);
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `${minutes}:${String(rest).padStart(2, '0')}`;
}
