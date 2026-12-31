/**
 * PORTA: histórico por usuário no Supabase (C3 do SPEC 007, RF5). O
 * memorial-api escreve cada vinheta concluída (quando o usuário está logado)
 * e lê o histórico de todas as sessões do usuário. Escrita/leitura SEMPRE com
 * a secret key (service_role, modelo R3): a RLS da tabela `user_vinhetas`
 * bloqueia anon/authenticated — o navegador nunca fala com o PostgREST.
 *
 * Falha de rede/Supabase NÃO quebra a geração: o erro é logado e o histórico
 * por usuário devolve vazio com erro honesto (fallback anônimo segue).
 */

export interface UserVinhetaRow {
  id: string;
  job_id: string;
  title: string;
  artifact_url: string | null;
  duration_ms: number | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface UserHistoryPort {
  /** Grava a vinheta concluída do usuário. Idempotente por (user_id, job_id). */
  saveVinheta(input: {
    user_id: string;
    job_id: string;
    title: string;
    artifact_url: string | null;
    duration_ms: number | null;
    metadata: Record<string, unknown>;
  }): Promise<boolean>;
  /** Histórico do usuário (mais recente primeiro). */
  listVinhetas(userId: string, limit?: number): Promise<UserVinhetaRow[]>;
  /** Lê a vinheta pelo id (para recuperar metadados sem expor service key). */
  getVinheta(userId: string, jobId: string): Promise<UserVinhetaRow | null>;
}

interface SupabaseHistoryOptions {
  baseUrl: string;
  secretKey: string;
  fetcher?: typeof fetch;
  timeoutMs?: number;
}

export class SupabaseHistoryService implements UserHistoryPort {
  private readonly baseUrl: string;
  private readonly secretKey: string;
  private readonly fetcher: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: SupabaseHistoryOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.secretKey = options.secretKey;
    this.fetcher = options.fetcher ?? globalThis.fetch.bind(globalThis);
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  private async call(path: string, init: { method: string; body?: unknown; prefer?: string }): Promise<{ status: number; body: unknown }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetcher(`${this.baseUrl}${path}`, {
        method: init.method,
        headers: {
          apikey: this.secretKey,
          Authorization: `Bearer ${this.secretKey}`,
          'content-type': 'application/json',
          ...(init.prefer ? { Prefer: init.prefer } : {}),
        },
        signal: controller.signal,
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      });
      let body: unknown = null;
      const text = await response.text();
      if (text) { try { body = JSON.parse(text); } catch { /* segue nulo */ } }
      return { status: response.status, body };
    } finally {
      clearTimeout(timer);
    }
  }

  async saveVinheta(input: {
    user_id: string; job_id: string; title: string;
    artifact_url: string | null; duration_ms: number | null;
    metadata: Record<string, unknown>;
  }): Promise<boolean> {
    const { status } = await this.call('/rest/v1/user_vinhetas', {
      method: 'POST',
      // Idempotência: um job concluído entra uma única vez (o Postgres devolve
      // 409 no segundo POST e tratamos como sucesso — a linha já está lá).
      prefer: 'resolution=ignore-duplicates,return=none',
      body: {
        user_id: input.user_id,
        job_id: input.job_id,
        title: input.title,
        artifact_url: input.artifact_url,
        duration_ms: input.duration_ms,
        metadata: input.metadata,
      },
    });
    return status === 201 || status === 409;
  }

  async listVinhetas(userId: string, limit = 50): Promise<UserVinhetaRow[]> {
    const { status, body } = await this.call(
      `/rest/v1/user_vinhetas?select=*&user_id=eq.${encodeURIComponent(userId)}&order=created_at.desc&limit=${limit}`,
      { method: 'GET' },
    );
    if (status !== 200 || !Array.isArray(body)) return [];
    return (body as unknown[]).map((row) => this.parseRow(row)).filter((r): r is UserVinhetaRow => r !== null);
  }

  async getVinheta(userId: string, jobId: string): Promise<UserVinhetaRow | null> {
    const { status, body } = await this.call(
      `/rest/v1/user_vinhetas?select=*&user_id=eq.${encodeURIComponent(userId)}&job_id=eq.${encodeURIComponent(jobId)}&limit=1`,
      { method: 'GET' },
    );
    if (status !== 200 || !Array.isArray(body) || body.length === 0) return null;
    return this.parseRow(body[0]);
  }

  private parseRow(value: unknown): UserVinhetaRow | null {
    if (typeof value !== 'object' || value === null) return null;
    const r = value as Record<string, unknown>;
    if (typeof r.id !== 'string' || typeof r.job_id !== 'string') return null;
    return {
      id: r.id,
      job_id: r.job_id,
      title: typeof r.title === 'string' && r.title ? r.title : 'Homenagem em áudio',
      artifact_url: typeof r.artifact_url === 'string' ? r.artifact_url : null,
      duration_ms: typeof r.duration_ms === 'number' ? r.duration_ms : null,
      metadata: typeof r.metadata === 'object' && r.metadata !== null && !Array.isArray(r.metadata)
        ? r.metadata as Record<string, unknown>
        : {},
      created_at: typeof r.created_at === 'string' ? r.created_at : '',
    };
  }
}

/** Porta desligada (produção sem variáveis do Supabase): histórico vazio. */
export class DisabledSupabaseHistory implements UserHistoryPort {
  async saveVinheta(): Promise<boolean> { return false; }
  async listVinhetas(): Promise<UserVinhetaRow[]> { return []; }
  async getVinheta(): Promise<UserVinhetaRow | null> { return null; }
}
