/**
 * PORTA: Auth de usuário leve do C3 (SPEC 007 RF5) — o memorial-api fala com
 * o Supabase Auth (magic link por e-mail) e valida o JWT do usuário nas rotas
 * de histórico por usuário. O navegador NUNCA fala com o Supabase (borda R3):
 * tudo passa por /api/memorial/*.
 *
 * As chaves vivem no ambiente do servidor:
 *   SUPABASE_URL (ex.: https://<ref>.supabase.co)
 *   SUPABASE_PUBLISHABLE_KEY (anon/publishable — envio do magic link)
 *   SUPABASE_SECRET_KEY (service_role — validação do JWT e escrita no histórico)
 *
 * Em produção (nodeEnv=production) a ausência de qualquer uma DESLIGA a porta
 * (fail-closed): as rotas respondem 503 e o histórico por usuário volta vazio,
 * sem quebrar o fallback anônimo.
 */

export interface SupabaseUser {
  /** UUID do usuário no auth.users do Supabase. */
  user_id: string;
  email: string | null;
}

/** Resultado da troca do token do magic link por sessão do Supabase. */
export interface SupabaseSession {
  user: SupabaseUser;
  access_token: string;
  refresh_token: string;
  expires_at: number | null;
}

export interface SupabaseAuthPort {
  /** Envia o magic link (e-mail). true quando o Supabase aceitou a requisição. */
  sendMagicLink(email: string, redirectTo: string): Promise<boolean>;
  /** Troca o token do link por tokens de sessão (rota /auth/v1/verify). */
  verifyOtpToken(tokenHash: string, type: string): Promise<SupabaseSession | null>;
  /** Valida um access_token (JWT) e devolve o usuário — chamada por rota autenticada. */
  getUser(accessToken: string): Promise<SupabaseUser | null>;
}

interface SupabaseAuthOptions {
  baseUrl: string;
  publishableKey: string;
  secretKey: string;
  /** Fetch injetável (testes). */
  fetcher?: typeof fetch;
  /** Prazo das chamadas ao Supabase (ms). */
  timeoutMs?: number;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function validEmail(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 254 && EMAIL_RE.test(value) && !/\s/.test(value);
}

async function prazo<T>(promise: Promise<T>, ms: number, mensagem: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const estouro = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(mensagem)), ms);
  });
  try {
    return await Promise.race([promise, estouro]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export class SupabaseAuthService implements SupabaseAuthPort {
  private readonly baseUrl: string;
  private readonly publishableKey: string;
  private readonly secretKey: string;
  private readonly fetcher: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: SupabaseAuthOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.publishableKey = options.publishableKey;
    this.secretKey = options.secretKey;
    this.fetcher = options.fetcher ?? globalThis.fetch.bind(globalThis);
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  private async call(path: string, init: { method: string; body?: unknown; key: string; bearer?: string }): Promise<{ status: number; body: unknown }> {
    try {
      return await this.callOnce(path, init);
    } catch (cause) {
      // Rede oscilou (fetch failed): 1 retry após breve espera — falhas HTTP
      // do Supabase (status != 2xx) NÃO caem aqui, viram { status, body }.
      console.error('[supabase-auth] fetch falhou:', cause instanceof Error ? (cause.cause as { code?: string })?.code ?? cause.message : cause, '| hostname procurado visível no baseUrl do runtime');
      await new Promise((r) => setTimeout(r, 400));
      return await this.callOnce(path, init);
    }
  }

  private async callOnce(path: string, init: { method: string; body?: unknown; key: string; bearer?: string }): Promise<{ status: number; body: unknown }> {
    const response = await prazo(
      this.fetcher(`${this.baseUrl}${path}`, {
        method: init.method,
        headers: {
          apikey: init.key,
          Authorization: `Bearer ${init.bearer ?? init.key}`,
          'content-type': 'application/json',
        },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      }),
      this.timeoutMs,
      'Supabase não respondeu a tempo',
    );
    let body: unknown = null;
    try { body = await response.json(); } catch { /* corpo vazio/inválido segue nulo */ }
    return { status: response.status, body };
  }

  async sendMagicLink(email: string, redirectTo: string): Promise<boolean> {
    const { status } = await this.call('/auth/v1/magiclink', {
      method: 'POST',
      key: this.publishableKey,
      body: { email, create_user: true, ...(redirectTo ? { options: { redirect_to: redirectTo } } : {}) },
    });
    // 200 = link enviado; 422 com "user not found" também aceitável? Não:
    // com create_user:true o Supabase cria o usuário, então 200 é o caminho.
    return status === 200;
  }

  async verifyOtpToken(tokenHash: string, type: string): Promise<SupabaseSession | null> {
    const { status, body } = await this.call('/auth/v1/verify', {
      method: 'POST',
      key: this.publishableKey,
      body: { type, token: tokenHash },
    });
    if (status !== 200 || typeof body !== 'object' || body === null) return null;
    const b = body as Record<string, unknown>;
    const user = b.user as Record<string, unknown> | undefined;
    const userId = typeof user?.id === 'string' ? user.id : undefined;
    const accessToken = typeof b.access_token === 'string' ? b.access_token : undefined;
    const refreshToken = typeof b.refresh_token === 'string' ? b.refresh_token : undefined;
    const expiresAt = typeof b.expires_at === 'number' ? b.expires_at : null;
    if (!userId || !accessToken || !refreshToken) return null;
    return {
      user: { user_id: userId, email: typeof user?.email === 'string' ? user.email : null },
      access_token: accessToken,
      refresh_token: refreshToken,
      expires_at: expiresAt,
    };
  }

  async getUser(accessToken: string): Promise<SupabaseUser | null> {
    // O JWT do usuário vai como Bearer; a apikey é a publicable (o access_token
    // do usuário NÃO é uma apikey do Supabase — a requisição é rejeitada antes
    // do JWT se mandarmos apikey=access_token).
    const { status, body } = await this.call('/auth/v1/user', { method: 'GET', key: this.publishableKey, bearer: accessToken });
    if (status !== 200 || typeof body !== 'object' || body === null) return null;
    const b = body as Record<string, unknown>;
    if (typeof b.id !== 'string') return null;
    return {
      user_id: b.id,
      email: typeof b.email === 'string' ? b.email : null,
    };
  }
}

/**
 * Porta desligada: responde nulo/false sem rede (produção sem variáveis do
 * Supabase, ou testes). As rotas devolvem 503 — o fallback anônimo segue.
 */
export class DisabledSupabaseAuth implements SupabaseAuthPort {
  async sendMagicLink(): Promise<boolean> { return false; }
  async verifyOtpToken(): Promise<SupabaseSession | null> { return null; }
  async getUser(): Promise<SupabaseUser | null> { return null; }
}
