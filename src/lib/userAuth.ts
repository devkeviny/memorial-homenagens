/**
 * C3/SPEC 007 (RF5): login leve do usuário — sessão persistente no
 * dispositivo. O navegador NUNCA fala com o Supabase (borda R3): o magic link
 * é pedido por /api/memorial/auth/magiclink e o token_hash do link é trocado
 * por sessão em /api/memorial/auth/verify.
 *
 * A sessão vive em localStorage (persistente — o usuário não repete login a
 * cada visita). Logout remove os dados locais SEM apagar nada do usuário no
 * Supabase (o histórico remoto é dele, não do dispositivo).
 */

export interface UserSession {
  user_id: string;
  email: string | null;
  access_token: string;
  refresh_token: string;
  /** unix epoch (s) — 0 quando desconhecido. */
  expires_at: number;
}

export class UserAuthError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, status: number, message: string) {
    super(message);
    this.code = code;
    this.status = status;
    this.name = 'UserAuthError';
  }
}

type FetchLike = typeof fetch;
type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const SESSION_KEY = 'memorial_user_session';
/** cookie/token do magic link (7/12: token_hash no query do callback). */
const TOKEN_RE = /^[A-Za-z0-9_-]{10,256}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function validSession(value: unknown): value is UserSession {
  if (!isRecord(value)) return false;
  return typeof value.user_id === 'string' && value.user_id.length > 0
    && typeof value.access_token === 'string' && value.access_token.length > 0
    && typeof value.refresh_token === 'string' && value.refresh_token.length > 0
    && typeof value.expires_at === 'number';
}

export interface MagicLinkRequest {
  /** URL de retorno (o Supabase redireciona para ela com o token). */
  redirectTo?: string;
}

export interface VerifyRequest {
  /** token_hash vindo do query do callback do magic link. */
  tokenHash: string;
  /** tipo do link: 'magiclink' (padrão) ou 'signup'. */
  type?: 'magiclink' | 'signup';
}

export class UserAuth {
  private readonly fetcher: FetchLike;
  private readonly storage?: StorageLike;
  private readonly baseUrl: string;
  private session?: UserSession;

  constructor(options: { baseUrl?: string; fetcher?: FetchLike; storage?: StorageLike } = {}) {
    this.baseUrl = (options.baseUrl ?? '/api/memorial').replace(/\/+$/, '');
    this.fetcher = options.fetcher ?? globalThis.fetch.bind(globalThis);
    try { this.storage = options.storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined); } catch { /* storage desabilitado */ }
    try {
      const saved = this.storage?.getItem(SESSION_KEY);
      const parsed: unknown = saved ? JSON.parse(saved) : undefined;
      if (validSession(parsed)) this.session = parsed;
    } catch { /* fallback em memória */ }
  }

  /** true quando há sessão de usuário (não confunde com a sessão anônima do MemorialApi). */
  hasSession(): boolean {
    return this.session !== undefined;
  }

  getSession(): UserSession | undefined {
    return this.session;
  }

  /** Sessão expirada? (folga de 60 s; refresh explícito fica para o servidor.) */
  isExpired(): boolean {
    if (!this.session) return true;
    if (!this.session.expires_at) return false;
    return Math.floor(Date.now() / 1000) >= this.session.expires_at - 60;
  }

  async sendMagicLink(email: string, options: MagicLinkRequest = {}): Promise<void> {
    if (typeof email !== 'string' || !EMAIL_RE.test(email)) {
      throw new UserAuthError('invalid_email', 422, 'Informe um e-mail válido');
    }
    const response = await this.fetcher(`${this.baseUrl}/auth/magiclink`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, ...(options.redirectTo ? { redirect_to: options.redirectTo } : {}) }),
    });
    if (!response.ok) {
      let code = 'request_failed';
      let message = 'Não foi possível enviar o link agora. Tente novamente.';
      try {
        const payload: unknown = await response.json();
        if (isRecord(payload) && isRecord(payload.error)) {
          if (typeof payload.error.code === 'string') code = payload.error.code;
          if (typeof payload.error.message === 'string') message = payload.error.message;
        }
      } catch { /* mantém a mensagem padrão */ }
      throw new UserAuthError(code, response.status, message);
    }
  }

  /** Troca o token_hash do link pela sessão persistente do dispositivo. */
  async verify(request: VerifyRequest): Promise<UserSession> {
    if (typeof request.tokenHash !== 'string' || !TOKEN_RE.test(request.tokenHash)) {
      throw new UserAuthError('invalid_login', 422, 'Link de login inválido ou expirado');
    }
    const response = await this.fetcher(`${this.baseUrl}/auth/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token_hash: request.tokenHash, type: request.type ?? 'magiclink' }),
    });
    const payload: unknown = await response.json().catch(() => undefined);
    if (!response.ok || !isRecord(payload)) {
      throw new UserAuthError('invalid_login', response.status, 'Link de login inválido ou expirado');
    }
    const user = payload.user;
    const session: UserSession = {
      user_id: isRecord(user) && typeof user.user_id === 'string' ? user.user_id : '',
      email: isRecord(user) && typeof user.email === 'string' ? user.email : null,
      access_token: typeof payload.access_token === 'string' ? payload.access_token : '',
      refresh_token: typeof payload.refresh_token === 'string' ? payload.refresh_token : '',
      expires_at: typeof payload.expires_at === 'number' ? payload.expires_at : 0,
    };
    if (!session.user_id || !session.access_token || !session.refresh_token) {
      throw new UserAuthError('invalid_login', response.status, 'Link de login inválido ou expirado');
    }
    this.session = session;
    try { this.storage?.setItem(SESSION_KEY, JSON.stringify(session)); } catch { /* fallback em memória */ }
    return session;
  }

  /**
   * Logout: limpa a sessão local do dispositivo. NÃO apaga dados do usuário
   * no Supabase (o histórico remoto continua de pé para o próximo login).
   */
  signOut(): void {
    this.session = undefined;
    try { this.storage?.removeItem(SESSION_KEY); } catch { /* fallback em memória */ }
  }

  /**
   * C5/SPEC 007: encerra a sessão local de usuário SEM oferecer login na UI.
   * Usado só para descartar uma sessão expirada; a rota `#entrar` (C3) segue
   * existindo no código como opção futura.
   */
  endLocalSession(): void {
    this.signOut();
  }
}
