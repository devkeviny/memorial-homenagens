import type { IncomingMessage, ServerResponse } from 'node:http';

/**
 * Rate limit por chave (sessão ou IP) em janela fixa, em memória (Task 1 da
 * spec 006 — chat-security.1–2). Sem dependências: um Map com reset por
 * janela. 429 sempre vem com `retry-after` em segundos.
 */
export interface RateLimitOptions {
  /** Máximo de requisições por janela. */
  readonly max: number;
  /** Janela em milissegundos. */
  readonly windowMs: number;
}

interface Bucket {
  count: number;
  resetAt: number;
}

export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();

  constructor(private readonly options: RateLimitOptions) {}

  /**
   * Consome 1 unidade da janela da chave. `retryAfterSeconds` só vem quando a
   * chamada foi RECUSADA (0 significa "não recusada").
   */
  take(key: string, now: number = Date.now()): { allowed: boolean; retryAfterSeconds: number } {
    const existing = this.buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      this.buckets.set(key, { count: 1, resetAt: now + this.options.windowMs });
      return { allowed: true, retryAfterSeconds: 0 };
    }
    if (existing.count >= this.options.max) {
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)) };
    }
    existing.count += 1;
    return { allowed: true, retryAfterSeconds: 0 };
  }

  /** Só para testes: esvazia as janelas. */
  reset(): void {
    this.buckets.clear();
  }
}

/** Extrai o IP do cliente (proxy Coolify/Vercel manda x-forwarded-for). */
export function clientIp(req: IncomingMessage): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0]!.trim();
  }
  return req.socket.remoteAddress ?? 'unknown';
}

/** Resposta 429 padrão do memorial-api. */
export function sendTooManyRequests(res: ServerResponse, retryAfterSeconds: number): void {
  res.writeHead(429, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'retry-after': String(retryAfterSeconds),
  });
  res.end(JSON.stringify({ error: { code: 'rate_limited', message: 'Muitas mensagens seguidas; aguarde um instante' } }));
}

/** Limites padrão (env sobrescreve; ver loadConfig). */
export const CHAT_RATE_DEFAULT = { max: 20, windowMs: 60_000 };
export const SESSIONS_RATE_DEFAULT = { max: 10, windowMs: 600_000 };
