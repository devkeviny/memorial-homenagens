import type { AtendimentoContext, AtendimentoPort } from '../services/atendimentoService.js';
import type { CardData } from '../types.js';

/**
 * Adapter real de atendimento (F3/T3.3): chama o gateway Hermes multiplex
 * na rota do perfil isolado (`/p/<perfil>/v1/chat/completions`).
 *
 * Contrato (specs/005-memorial-ptbr/atendimento.md §3):
 * - Sessão do memorial → `X-Hermes-Session-Id` estável por visitante +
 *   `X-Hermes-Session-Key: memorial:<session_id>`; o histórico conversacional
 *   vive no gateway, mas o progresso coletado vive no store do memorial-api
 *   (fonte da verdade) e é reenviado como contexto quando a sessão do
 *   gateway é reiniciada (`session_reset`).
 * - Timeout de leitura 120s (conexão falha rápido no fetch); sem retry em
 *   401/4xx; no máximo 1 retry em 5xx/timeout/rede.
 * - Resposta inválida (HTTP, JSON, envelope) → erro opaco; o
 *   AtendimentoService mapeia para 502 `atendimento_unavailable` e valida o
 *   envelope estritamente (campo extra = 502). Sem fallback heurístico.
 * - Nenhum segredo ou URL interna aparece em mensagens de erro/logs.
 */
export interface ProfileAtendimentoOptions {
  /** Base do gateway Hermes, ex.: http://hermes-agent-<uuid>:8642 */
  baseUrl: string;
  /** API_SERVER_KEY do perfil (só via env; nunca logar). */
  apiKey: string;
  /** Perfil servido pelo multiplex. Padrão: memorial-atendimento. */
  profile?: string;
  fetchFn?: typeof fetch;
  /** Timeout total da chamada (leitura). Padrão: 120_000 ms. */
  readTimeoutMs?: number;
  /** Espera antes do único retry em 5xx/timeout/rede. Padrão: 500 ms. */
  retryDelayMs?: number;
  /** Teto do conteúdo da resposta do modelo. Padrão: 65_536 bytes. */
  maxContentBytes?: number;
}

export class AtendimentoGatewayError extends Error {
  constructor(message = 'Atendimento indisponível') {
    super(message);
    this.name = 'AtendimentoGatewayError';
  }
}

const SESSION_HEADER_MAX = 256;

function sanitizeSessionPart(sessionId: string): string {
  return sessionId.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 200);
}

function hasProgress(progress: Partial<CardData> | undefined): boolean {
  return Boolean(progress && Object.keys(progress).length > 0);
}

function contextMessage(progress: Partial<CardData>): string {
  return (
    '[Retomada de atendimento: a conversa foi reiniciada no sistema. ' +
    `Dados já coletados até aqui: ${JSON.stringify(progress)}. ` +
    'Continue a coleta a partir desses dados, sem repetir perguntas já respondidas.]'
  );
}

/**
 * Contexto operacional das ferramentas (Fase 4): o agente só enxerga o
 * recibo quando o visitante já confirmou o card. Sem recibo, gerar_vinheta
 * recusa — a trava é do memorial-api, não do prompt.
 */
function toolsContextMessage(context: AtendimentoContext): string {
  const lines = [`[Contexto do sistema: sessão ${context.sessionId}.`];
  if (context.receiptId) {
    lines.push(
      `O visitante confirmou o card. Recibo de confirmação: ${context.receiptId}. ` +
        'Você pode gerar a vinheta com a ferramenta gerar_vinheta usando esse recibo e o session_id acima.',
    );
  } else {
    lines.push('O card ainda não foi confirmado pelo visitante: nenhuma vinheta pode ser gerada.');
  }
  if (context.lastJob) {
    lines.push(
      `Última vinheta: job ${context.lastJob.job_id}, status ${context.lastJob.status}` +
        (context.lastJob.render_id ? `, render ${context.lastJob.render_id}` : '') +
        '. Use status_vinheta para acompanhar e ajustar_vinheta para correções de mixagem pedidas pelo visitante.',
    );
  }
  lines.push(']');
  return lines.join(' ');
}

export class ProfileAtendimentoAdapter implements AtendimentoPort {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly profile: string;
  private readonly fetchFn: typeof fetch;
  private readonly readTimeoutMs: number;
  private readonly retryDelayMs: number;
  private readonly maxContentBytes: number;
  /** sessionId do memorial → X-Hermes-Session-Id vigente no gateway. */
  private readonly hermesSessionByMemorial = new Map<string, string>();
  /** Sessões cuja conversa no gateway foi reiniciada (sinal pendente). */
  private readonly pendingResets = new Set<string>();
  /** Sessões que ainda precisam receber o progresso como contexto. */
  private readonly contextPending = new Set<string>();
  /** Última assinatura de contexto de ferramentas enviada por sessão. */
  private readonly toolsContextSent = new Map<string, string>();

  constructor(options: ProfileAtendimentoOptions) {
    let parsed: URL;
    try {
      parsed = new URL(options.baseUrl);
    } catch {
      throw new AtendimentoGatewayError('Configuração de atendimento inválida');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new AtendimentoGatewayError('Configuração de atendimento inválida');
    }
    if (!options.apiKey || options.apiKey.trim().length < 16) {
      throw new AtendimentoGatewayError('Configuração de atendimento inválida');
    }
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.apiKey = options.apiKey.trim();
    this.profile = options.profile?.trim() || 'memorial-atendimento';
    this.fetchFn = options.fetchFn ?? fetch;
    this.readTimeoutMs = options.readTimeoutMs ?? 120_000;
    this.retryDelayMs = options.retryDelayMs ?? 500;
    this.maxContentBytes = options.maxContentBytes ?? 65_536;
  }

  /** Consome (uma vez) o sinal de que a sessão do gateway foi reiniciada. */
  takeSessionReset(sessionId: string): boolean {
    const reset = this.pendingResets.has(sessionId);
    if (reset) this.pendingResets.delete(sessionId);
    return reset;
  }

  async respond(message: string, context?: AtendimentoContext): Promise<unknown> {
    const sessionId = context?.sessionId;
    const progress = context?.progress;
    const knownHermesId = sessionId ? this.hermesSessionByMemorial.get(sessionId) : undefined;
    const hermesId = sessionId
      ? knownHermesId ?? `memorial-${sanitizeSessionPart(sessionId)}`
      : undefined;
    const needsContext =
      hasProgress(progress) &&
      (knownHermesId === undefined || (sessionId ? this.contextPending.has(sessionId) : false));

    // O gateway processa apenas a última mensagem user do request. Contextos e
    // texto do visitante devem permanecer juntos no mesmo turno.
    const parts: string[] = [];
    if (needsContext) {
      parts.push(contextMessage(progress as Partial<CardData>));
    }
    const signature = context && sessionId
      ? JSON.stringify([context.receiptId ?? null, context.lastJob?.job_id ?? null, context.lastJob?.status ?? null, context.lastJob?.render_id ?? null])
      : undefined;
    if (context && sessionId && signature !== undefined && this.toolsContextSent.get(sessionId) !== signature) {
      parts.push(toolsContextMessage(context));
    }
    parts.push(message);
    const messages = [{ role: 'user', content: parts.join('\n\n') }];

    const { envelope, returnedSessionId, sessionRecreated } = await this.callGateway(messages, sessionId, hermesId);

    if (sessionId) {
      if (needsContext) this.contextPending.delete(sessionId);
      if (signature !== undefined) this.toolsContextSent.set(sessionId, signature);
    }
    if (sessionId && sessionRecreated) {
      this.contextPending.add(sessionId);
      this.toolsContextSent.delete(sessionId);
    }
    if (sessionId && returnedSessionId) {
      if (knownHermesId !== undefined && returnedSessionId !== knownHermesId) {
        // O gateway recriou a sessão: histórico perdido. O progresso segue
        // íntegro no store do memorial-api e volta como contexto no próximo
        // turno; o serviço sinaliza `session_reset` na resposta da API.
        this.pendingResets.add(sessionId);
        this.contextPending.add(sessionId);
        this.toolsContextSent.delete(sessionId);
      }
      this.hermesSessionByMemorial.set(sessionId, returnedSessionId.slice(0, SESSION_HEADER_MAX));
    }
    return envelope;
  }

  private async callGateway(
    messages: Array<{ role: string; content: string }>,
    sessionId: string | undefined,
    hermesId: string | undefined,
  ): Promise<{ envelope: unknown; returnedSessionId?: string; sessionRecreated: boolean }> {
    const url = `${this.baseUrl}/p/${encodeURIComponent(this.profile)}/v1/chat/completions`;
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      authorization: `Bearer ${this.apiKey}`,
    };
    if (sessionId && hermesId) {
      headers['x-hermes-session-id'] = hermesId.slice(0, SESSION_HEADER_MAX);
      headers['x-hermes-session-key'] = `memorial:${sanitizeSessionPart(sessionId)}`.slice(
        0,
        SESSION_HEADER_MAX,
      );
    }
    const body = JSON.stringify({ model: this.profile, messages, stream: false });

    let lastError: unknown;
    let sessionRecreated = false;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (attempt > 0 && this.retryDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, this.retryDelayMs));
      }
      try {
        const response = await this.fetchFn(url, {
          method: 'POST',
          headers,
          body,
          signal: AbortSignal.timeout(this.readTimeoutMs),
        });
        if (response.status === 404 && sessionId) {
          // Sessão desconhecida no gateway: recria sem o id anterior e
          // sinaliza o reinício (atendimento.md §3: SESSAO_REINICIADA).
          this.hermesSessionByMemorial.delete(sessionId);
          this.pendingResets.add(sessionId);
          this.contextPending.add(sessionId);
          this.toolsContextSent.delete(sessionId);
          sessionRecreated = true;
          throw new AtendimentoGatewayError();
        }
        if (response.status >= 500) {
          lastError = new AtendimentoGatewayError();
          continue;
        }
        if (!response.ok) {
          // 401/403/4xx: falha de configuração/contrato — sem retry.
          throw new AtendimentoGatewayError();
        }
        const returnedSessionId =
          response.headers.get('x-hermes-session-id')?.trim() || undefined;
        const payload: unknown = await response.json().catch(() => {
          throw new AtendimentoGatewayError();
        });
        return { envelope: this.parseEnvelope(payload), returnedSessionId, sessionRecreated };
      } catch (error) {
        if (error instanceof AtendimentoGatewayError) {
          if (attempt === 0 && sessionRecreated) {
            // Recriação de sessão após 404: uma nova tentativa; o gateway
            // cria a sessão a partir do header determinístico.
            lastError = error;
            continue;
          }
          throw error;
        }
        // Rede/timeout/abort: elegível ao único retry.
        lastError = error;
      }
    }
    void lastError;
    throw new AtendimentoGatewayError();
  }

  private parseEnvelope(payload: unknown): unknown {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new AtendimentoGatewayError();
    }
    const choices = (payload as Record<string, unknown>).choices;
    if (!Array.isArray(choices) || choices.length === 0) {
      throw new AtendimentoGatewayError();
    }
    const first = choices[0] as Record<string, unknown> | undefined;
    const message = first?.message as Record<string, unknown> | undefined;
    const content = message?.content;
    if (typeof content !== 'string' || !content.trim()) {
      throw new AtendimentoGatewayError();
    }
    if (Buffer.byteLength(content, 'utf8') > this.maxContentBytes) {
      throw new AtendimentoGatewayError();
    }
    let envelope: unknown;
    try {
      envelope = JSON.parse(content);
    } catch {
      throw new AtendimentoGatewayError();
    }
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
      throw new AtendimentoGatewayError();
    }
    // A validação estrita de campos (reply/state, tipos, card) é do
    // AtendimentoService; aqui só garantimos JSON-objeto.
    return envelope;
  }
}
