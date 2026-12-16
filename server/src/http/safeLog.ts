export interface SafeLogEntry {
  readonly event: string;
  readonly method?: string;
  readonly route?: string;
  readonly status?: number;
  readonly duration_ms?: number;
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
    };
    sink(JSON.stringify(safe));
  };
}
