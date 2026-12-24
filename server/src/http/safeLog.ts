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
}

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
    };
    sink(JSON.stringify(safe));
  };
}
