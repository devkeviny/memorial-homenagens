export interface SafeLogEntry {
  readonly event: string;
  readonly method?: string;
  readonly route?: string;
  readonly status?: number;
  readonly duration_ms?: number;
  readonly sessions_removed?: number;
  readonly chat_removed?: number;
  readonly chat_progress_removed?: number;
  readonly jobs_removed?: number;
  readonly artifacts_removed?: number;
  readonly files_removed?: number;
  readonly orphans_removed?: number;
  /** Eventos `atendimento.*`: classificação da resposta do agente. */
  readonly format?: string;
  readonly phase?: string;
  readonly failure_kind?: string;
  readonly attempt?: number;
  readonly recovered?: boolean;
  /** `atendimento.progress_guard`: quantos campos mantidos (antigo prevaleceu) e quantos corrigidos a pedido. */
  readonly fields?: number;
  readonly corrected?: number;
  /** `atendimento.correct_dropped`: por que o sinal de correção caiu fora (rótulo fechado, nunca o valor). */
  readonly reason?: string;
}

export type SafeLogFormat = 'ok' | 'raciocinio_vazado' | 'json_duplicado' | 'sem_json' | 'campo_invalido';
export type SafeLogPhase = 'opening' | 'chat';
export type SafeLogFailureKind = SafeLogFormat | 'gateway';
const LOG_FORMATS: readonly string[] = ['ok', 'raciocinio_vazado', 'json_duplicado', 'sem_json', 'campo_invalido'];
const LOG_PHASES: readonly string[] = ['opening', 'chat'];
const LOG_FAILURE_KINDS: readonly string[] = [...LOG_FORMATS, 'gateway'];
/** Motivos de descarte do `correct` (espelha CorrectDropReason de chatProgressGuard.ts). */
const LOG_CORRECT_DROP_REASONS: readonly string[] = ['nao_lista', 'nome_desconhecido'];

/**
 * Logger estrito: aceita apenas metadados previamente enumerados.
 * Mensagens, corpo, token, cookie, headers e err.message não entram no log.
 */
export function createSafeLogger(sink: (line: string) => void = console.log) {
  return (entry: SafeLogEntry): void => {
    const safe: SafeLogEntry = {
      event: String(entry.event).slice(0, 80),
      ...(typeof entry.method === 'string' ? { method: entry.method.slice(0, 12) } : {}),
      ...(typeof entry.route === 'string' ? { route: entry.route.slice(0, 160) } : {}),
      ...(typeof entry.status === 'number' ? { status: entry.status } : {}),
      ...(typeof entry.duration_ms === 'number' ? { duration_ms: entry.duration_ms } : {}),
      ...(typeof entry.sessions_removed === 'number' ? { sessions_removed: entry.sessions_removed } : {}),
      ...(typeof entry.chat_removed === 'number' ? { chat_removed: entry.chat_removed } : {}),
      ...(typeof entry.chat_progress_removed === 'number' ? { chat_progress_removed: entry.chat_progress_removed } : {}),
      ...(typeof entry.jobs_removed === 'number' ? { jobs_removed: entry.jobs_removed } : {}),
      ...(typeof entry.artifacts_removed === 'number' ? { artifacts_removed: entry.artifacts_removed } : {}),
      ...(typeof entry.files_removed === 'number' ? { files_removed: entry.files_removed } : {}),
      ...(typeof entry.orphans_removed === 'number' ? { orphans_removed: entry.orphans_removed } : {}),
      // Só valores de listas fechadas: nunca texto livre vindo do modelo.
      ...(LOG_FORMATS.includes(entry.format as string) ? { format: entry.format } : {}),
      ...(LOG_PHASES.includes(entry.phase as string) ? { phase: entry.phase } : {}),
      ...(LOG_FAILURE_KINDS.includes(entry.failure_kind as string) ? { failure_kind: entry.failure_kind } : {}),
      ...(typeof entry.attempt === 'number' && Number.isInteger(entry.attempt) && entry.attempt >= 1 && entry.attempt <= 2 ? { attempt: entry.attempt } : {}),
      ...(typeof entry.recovered === 'boolean' ? { recovered: entry.recovered } : {}),
      // Contagens de campos (0–32), nunca nomes de pessoas nem valores.
      ...(Number.isInteger(entry.fields) && entry.fields! >= 0 && entry.fields! <= 32 ? { fields: entry.fields } : {}),
      ...(Number.isInteger(entry.corrected) && entry.corrected! >= 0 && entry.corrected! <= 32 ? { corrected: entry.corrected } : {}),
      // Só o rótulo fechado do motivo: o `correct` malformado pode trazer dado pessoal.
      ...(LOG_CORRECT_DROP_REASONS.includes(entry.reason as string) ? { reason: entry.reason } : {}),
    };
    sink(JSON.stringify(safe));
  };
}
