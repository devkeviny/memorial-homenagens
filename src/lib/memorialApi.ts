export class MemorialApiError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, status: number, message: string) {
    super(message);
    this.code = code;
    this.status = status;
    this.name = 'MemorialApiError';
  }
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
type FetchLike = typeof fetch;
interface Options { baseUrl?: string; fetcher?: FetchLike; storage?: StorageLike }
export interface Session { session_id: string; session_token: string }
export interface MemorialCard { nome: string; nascimento: string; falecimento: string; cidade: string; velorio: string; sepultamento: string; mensagem: string; voz: string }
export interface MemorialResponse {
  reply?: string;
  state?: string;
  data?: MemorialCard;
  card?: MemorialCard;
  data_version?: number;
  confirmation_token?: string;
  job_id?: string;
  status?: string;
  error?: string | null;
  [key: string]: unknown;
}
export interface MemorialJob { job_id: string; status: string; artifact_url: string | null; error?: string | null; [key: string]: unknown }
const STORAGE_KEY = 'memorial_api_session';
// Não reutiliza uma credencial rejeitada se o storage não permitir sua remoção.
const rejectedSessions = new WeakMap<StorageLike, Set<string>>();

/** Aceita apenas o formato de identificador emitido pela rota de artefatos. */
export function validateArtifactUrl(value: unknown): string {
  if (typeof value !== 'string' || !/^\/api\/memorial\/artifacts\/artifact_[0-9a-f]{32}$/.test(value)) {
    throw new MemorialApiError('invalid_artifact_url', 0, 'Endereço de artefato inválido');
  }
  return value;
}

function validSession(value: unknown): value is Session {
  if (!value || typeof value !== 'object') return false;
  const s = value as Partial<Session>;
  return typeof s.session_id === 'string' && /^[a-zA-Z0-9_-]+$/.test(s.session_id)
    && typeof s.session_token === 'string' && /^\S+$/.test(s.session_token);
}

export class MemorialApi {
  private readonly baseUrl: string;
  private readonly fetcher: FetchLike;
  private readonly storage?: StorageLike;
  private session?: Session;
  private sessionPromise?: Promise<Session>;

  constructor(options: Options = {}) {
    this.baseUrl = (options.baseUrl ?? '/api/memorial').replace(/\/+$/, '');
    this.fetcher = options.fetcher ?? globalThis.fetch.bind(globalThis);
    try { this.storage = options.storage ?? (typeof window !== 'undefined' ? window.sessionStorage : undefined); } catch { /* storage desabilitado */ }
    try {
      const saved = this.storage?.getItem(STORAGE_KEY);
      const parsed: unknown = saved ? JSON.parse(saved) : undefined;
      if (validSession(parsed) && !(this.storage && rejectedSessions.get(this.storage)?.has(parsed.session_token))) this.session = parsed;
    } catch { /* fallback em memória */ }
  }

  private clearSession(expected?: Session): void {
    if (expected && this.session !== expected) return;
    if (expected && this.storage) {
      const rejected = rejectedSessions.get(this.storage) ?? new Set<string>();
      rejected.add(expected.session_token);
      rejectedSessions.set(this.storage, rejected);
    }
    this.session = undefined;
    try { this.storage?.removeItem(STORAGE_KEY); } catch { /* fallback em memória */ }
  }

  private async request(path: string, method: string, body?: unknown, session?: Session): Promise<unknown> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (session) headers.Authorization = `Bearer ${session.session_token}`;
    const response = await this.fetcher(`${this.baseUrl}${path}`, {
      method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    let payload: unknown;
    try { payload = await response.json(); } catch { payload = undefined; }
    if (!response.ok) {
      if (response.status === 401 && session) this.clearSession(session);
      const error = (payload && typeof payload === 'object' ? (payload as { error?: unknown }).error : undefined);
      const details = error && typeof error === 'object' ? error as { code?: unknown; message?: unknown } : {};
      throw new MemorialApiError(typeof details.code === 'string' ? details.code : 'request_failed', response.status,
        typeof details.message === 'string' ? details.message : 'Serviço indisponível');
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new MemorialApiError('invalid_response', response.status, 'Resposta inválida');
    }
    return payload;
  }

  async createSession(): Promise<Session> {
    if (this.session) return this.session;
    if (!this.sessionPromise) {
      this.sessionPromise = (async () => {
        const response = await this.request('/sessions', 'POST');
        if (!validSession(response)) throw new MemorialApiError('invalid_response', 0, 'Sessão inválida');
        this.session = response;
        try { this.storage?.setItem(STORAGE_KEY, JSON.stringify(response)); } catch { /* fallback em memória */ }
        return response;
      })();
    }
    try { return await this.sessionPromise; } finally { this.sessionPromise = undefined; }
  }

  async getState(): Promise<unknown> {
    const s = await this.createSession();
    return this.request(`/sessions/${encodeURIComponent(s.session_id)}`, 'GET', undefined, s);
  }
  async sendChat(message: string): Promise<unknown> {
    const s = await this.createSession();
    return this.request('/chat', 'POST', { session_id: s.session_id, message }, s);
  }
  async confirm(dataVersion: number): Promise<unknown> {
    const s = await this.createSession();
    return this.request(`/sessions/${encodeURIComponent(s.session_id)}/confirm`, 'POST', { data_version: dataVersion }, s);
  }
  async patchData(data: Record<string, unknown>, dataVersion: number): Promise<unknown> {
    const s = await this.createSession();
    return this.request(`/sessions/${encodeURIComponent(s.session_id)}/data`, 'PATCH', { data, data_version: dataVersion }, s);
  }
  async generate(confirmationToken: string, dataVersion: number): Promise<unknown> {
    const s = await this.createSession();
    return this.request('/vinheta/generate', 'POST', { session_id: s.session_id, confirmation_token: confirmationToken, data_version: dataVersion }, s);
  }
  async getJob(jobId: string): Promise<MemorialJob> {
    const s = await this.createSession();
    const result = await this.request(`/jobs/${encodeURIComponent(jobId)}`, 'GET', undefined, s) as Partial<MemorialJob>;
    if (typeof result.job_id !== 'string' || typeof result.status !== 'string') {
      throw new MemorialApiError('invalid_response', 0, 'Job inválido');
    }
    const artifact = result.artifact_url == null ? null : validateArtifactUrl(result.artifact_url);
    return { ...result, job_id: result.job_id, status: result.status, artifact_url: result.status === 'done' ? artifact : null };
  }
}
