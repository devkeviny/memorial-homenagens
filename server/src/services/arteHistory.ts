/**
 * SPEC 008 — persistência do CÓDIGO da arte no Supabase (tabela `homenagens`).
 *
 * Regra do sistema (C5/SPEC 007 + nota do operador 01/01/2027): o servidor
 * guarda SOMENTE o código da arte — template, textos e framing (zoom/posição
 * da foto dentro da caixa). A FOTO nunca sai do dispositivo e o PNG nunca é
 * guardado: a imagem é re-renderizada a partir do código.
 *
 * A tabela `homenagens` (specs/005-memorial-ptbr/supabase-homenagens-hardened-
 * 2026-12-25.sql) tem `artes jsonb` e NÃO tem coluna de sessão — o vínculo da
 * arte com a sessão (e o device-id) fica DENTRO do próprio JSON, em
 * `artes.sessao_id` / `artes.device_id`. Escrita/leitura SEMPRE com a secret
 * key (service_role, modelo R3): a RLS da tabela só abre SELECT/INSERT para
 * anon/authenticated — o memorial-api faz o UPDATE.
 *
 * Falha de rede/Supabase NÃO bloqueia a arte (nota do operador 01/01/2027):
 * devolve false/null com erro honesto; o cliente continua com o código no
 * dispositivo (localStorage) e a vinheta sai do mesmo jeito.
 */

/** Código da arte (mesma forma do cliente — campos snake_case). */
export interface ArteCodigo {
  template_id: string;
  nome: string;
  datas: string;
  frase: string;
  cerimonia?: string;
  foto_zoom?: number;
  foto_pos_x?: number;
  foto_pos_y?: number;
}

export interface ArteSalva extends ArteCodigo {
  sessao_id: string;
  device_id: string | null;
  gerada_em: string;
}

export interface ArtePort {
  /**
   * Grava o código da arte vinculado à sessão. Se já existe uma homenagem
   * para a sessão, faz UPDATE do `artes`; senão INSERT (a RLS do visitante
   * permite INSERT público; o UPDATE fica exclusivo do service_role).
   */
  saveArte(input: { sessionId: string; deviceId?: string | null; arte: ArteCodigo }): Promise<boolean>;
  /** Código da arte salvo para a sessão (null quando não há). */
  getArte(sessionId: string): Promise<ArteSalva | null>;
}

interface SupabaseArteOptions {
  baseUrl: string;
  secretKey: string;
  fetcher?: typeof fetch;
  timeoutMs?: number;
}

function isArteCodigo(value: unknown): value is ArteCodigo {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  return typeof r.template_id === 'string' && r.template_id.length > 0
    && typeof r.nome === 'string'
    && typeof r.datas === 'string'
    && typeof r.frase === 'string';
}

export class SupabaseArteService implements ArtePort {
  private readonly baseUrl: string;
  private readonly secretKey: string;
  private readonly fetcher: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: SupabaseArteOptions) {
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
    } catch {
      // Rede/Supabase fora do ar ou timeout: devolve status 0 e deixa o
      // chamador decidir (false/null) — a arte nunca bloqueia por causa disso.
      return { status: 0, body: null };
    } finally {
      clearTimeout(timer);
    }
  }

  /** Linha da homenagem desta sessão (vínculo dentro do JSON de `artes`). */
  private async encontrarLinha(sessaoId: string): Promise<{ id: string } | null> {
    const { status, body } = await this.call(
      `/rest/v1/homenagens?select=id&artes->>sessao_id=eq.${encodeURIComponent(sessaoId)}&limit=1`,
      { method: 'GET' },
    );
    if (status !== 200 || !Array.isArray(body) || body.length === 0) return null;
    const primeiro = body[0] as { id?: unknown };
    return typeof primeiro?.id === 'string' ? { id: primeiro.id } : null;
  }

  async saveArte(input: { sessionId: string; deviceId?: string | null; arte: ArteCodigo }): Promise<boolean> {
    if (!isArteCodigo(input.arte)) return false;
    const payload: ArteSalva = {
      ...input.arte,
      sessao_id: input.sessionId,
      device_id: input.deviceId ?? null,
      gerada_em: new Date().toISOString(),
    };
    const existente = await this.encontrarLinha(input.sessionId);
    if (existente) {
      const { status } = await this.call(
        `/rest/v1/homenagens?id=eq.${encodeURIComponent(existente.id)}`,
        { method: 'PATCH', body: { artes: payload } },
      );
      return status === 200 || status === 204;
    }
    const { status } = await this.call('/rest/v1/homenagens', {
      method: 'POST',
      // Um visitante sem atendimento concluído ainda pode guardar o código da
      // arte (a tabela exige só `nome_falecido`).
      body: {
        nome_falecido: input.arte.nome || 'Homenagem',
        artes: payload,
      },
    });
    return status === 201;
  }

  async getArte(sessionId: string): Promise<ArteSalva | null> {
    const { status, body } = await this.call(
      `/rest/v1/homenagens?select=artes&artes->>sessao_id=eq.${encodeURIComponent(sessionId)}&limit=1`,
      { method: 'GET' },
    );
    if (status !== 200 || !Array.isArray(body) || body.length === 0) return null;
    const row = body[0] as { artes?: unknown };
    if (!isArteCodigo(row?.artes)) return null;
    const artes = row.artes as unknown as Record<string, unknown>;
    return {
      ...artes as unknown as ArteSalva,
      sessao_id: typeof artes.sessao_id === 'string' ? artes.sessao_id : sessionId,
      device_id: typeof artes.device_id === 'string' ? artes.device_id : null,
      gerada_em: typeof artes.gerada_em === 'string' ? artes.gerada_em : '',
    };
  }
}

/** Porta desligada (dev/E2E sem Supabase): a arte vive só no dispositivo. */
export class DisabledArteHistory implements ArtePort {
  async saveArte(): Promise<boolean> { return false; }
  async getArte(): Promise<ArteSalva | null> { return null; }
}

/**
 * Memória de dev/E2E: mesma porta, sem Supabase — o código da arte vive
 * enquanto o processo viver (as rotas provam o contrato; a persistência
 * durável de produção é o SupabaseArteService).
 */
export class MemoryArteStore implements ArtePort {
  private readonly porSessao = new Map<string, ArteSalva>();

  async saveArte(input: { sessionId: string; deviceId?: string | null; arte: ArteCodigo }): Promise<boolean> {
    if (!isArteCodigo(input.arte)) return false;
    this.porSessao.set(input.sessionId, {
      ...input.arte,
      sessao_id: input.sessionId,
      device_id: input.deviceId ?? null,
      gerada_em: new Date().toISOString(),
    });
    return true;
  }

  async getArte(sessionId: string): Promise<ArteSalva | null> {
    return this.porSessao.get(sessionId) ?? null;
  }
}
