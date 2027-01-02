import type { AtendimentoContext, AtendimentoPort } from '../services/atendimentoService.js';
import type { CardData } from '../types.js';
import { DATAS_CERIMONIA_INSTRUCAO, extraiDatas } from '../services/chatDates.js';

/** Tipos de peça (t_617c5124): o agente marca o tipo no `state.tipo_peca`. */
const TIPOS_DE_PECA_INSTRUCAO =
  'Tipos de peça: quando o pedido NÃO for uma nota de falecimento, marque no state ' +
  'o campo tipo_peca: "aviso_horario" (aviso de mudança de horário do velório) ou ' +
  '"aviso_sepultamento" (aviso do sepultamento para outro dia). Para nota de falecimento, ' +
  'não envie tipo_peca. O tipo muda o roteiro narrado: os avisos são curtos e não levam ' +
  'os blocos da nota (idade, convite, conforto, fecho de falecimento). ';

/**
 * SPEC 008 / decisão Kevinny (01/01/2027): a foto é OPCIONAL e por SUgestão.
 * O agente pergunta se a pessoa quer mandar a foto — nunca exige; sem foto a
 * arte sai com o placeholder do template (a geração nunca é bloqueada). Quem
 * escolhe e manda a foto é a pessoa: o agente não envia foto por conta própria.
 */
const FOTO_OPCIONAL_INSTRUCAO =
  'Foto é OPCIONAL, por sugestão: pergunte uma vez à pessoa se ela quer enviar a foto de ' +
  'quem será homenageado (ex.: "se você quiser, pode me enviar uma foto dele(a)"), nunca ' +
  'exija. Na MESMA resposta em que sugerir a foto, mande "pedir_foto": true no envelope ' +
  '— o chat abre uma área de envio para a pessoa tocar e escolher a foto. A foto chega ' +
  'sozinha pelo chat: você não recebe pixels nem precisa pedir para colar imagem. ' +
  'Se ela não quiser ou não tiver foto, a arte sai do mesmo jeito — o modelo tem ' +
  'o espaço da foto com a arte do placeholder —, então nunca diga que falta foto nem ' +
  'trave a geração por causa dela. Você não escolhe nem manda foto por conta própria. ';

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
 * - Resposta inválida (HTTP, JSON, envelope) → erro opaco com o TIPO da falha
 *   (`kind`), para log estruturado. O AtendimentoService decide o que o
 *   visitante recebe (acolhimento) e valida o envelope estritamente (campo
 *   extra = rejeitado). Sem fallback heurístico de conteúdo.
 * - Resposta fora do formato (texto em volta do JSON, JSON duplicado, sem
 *   JSON): o envelope é extraído por `extractAgentEnvelope`; se nem assim for
 *   legível, UMA repetição da chamada antes de falhar (25/dez/2026).
 * - Nenhum segredo ou URL interna aparece em mensagens de erro/logs.
 */
import { extractAgentEnvelope } from '../services/agentEnvelope.js';
import type { SafeLogEntry } from '../http/safeLog.js';

/** Falha de formato da resposta do agente que justifica repetir a chamada. */
export type AtendimentoFailureKind = 'sem_json' | 'campo_invalido' | 'gateway';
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
  /** Log estruturado de formato da resposta (nunca recebe o conteúdo). */
  logger?: (entry: SafeLogEntry) => void;
}

export class AtendimentoGatewayError extends Error {
  /** Tipo da falha: `gateway` (HTTP/rede) ou falha de formato da resposta. */
  readonly kind: AtendimentoFailureKind;
  /** Em qual tentativa a falha aconteceu (1 = primeira). */
  readonly attempt: number;
  constructor(kind: AtendimentoFailureKind = 'gateway', attempt = 1, message = 'Atendimento indisponível') {
    super(message);
    this.name = 'AtendimentoGatewayError';
    this.kind = kind;
    this.attempt = attempt;
  }
}

const SESSION_HEADER_MAX = 256;

function sanitizeSessionPart(sessionId: string): string {
  return sessionId.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 200);
}

function hasProgress(progress: Partial<CardData> | undefined): boolean {
  return Boolean(progress && Object.keys(progress).length > 0);
}

/**
 * Estado que vai ao gateway — texto livre do visitante **sanitizado**
 * (26/dez/2026, B1 do parecer do PR #19). O bloco é enviado em todo turno;
 * sem cuidado, o próprio visitante escreve o prompt dentro dele. Aqui:
 * - `mensagem` (homenagem, texto longo) não vai: o agente não precisa dela
 *   para conduzir a coleta, e ela já está no histórico do gateway;
 * - nos campos de texto, `]`/`[` (fechariam/abririam o bloco), quebras de
 *   linha e caracteres de controle são removidos, e o valor é cortado em 120
 *   caracteres — sem descartar a data de cerimônia, que vai para o fim do
 *   campo cortado (N2). O local do velório continua indo — tirá-lo faria o
 *   modelo remontar o campo sem ele.
 */
const CAMPOS_LIVRES = ['mensagem'] as const;
const TEXTO_MAX = 120;

function limpaTexto(valor: string): string {
  return valor
    .replace(/\s+/g, ' ')
    .replace(/[[\]{}]/g, '')
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e]/g, '')
    .trim();
}

/**
 * Datas de cerimônia do campo (DD/MM ou DD/MM/AAAA), na ordem em que aparecem.
 * Usa a mesma regra de "o que é data" do guard (frações e quantidades ficam
 * de fora), para o prompt e o banco não divergirem sobre o que é uma data.
 */
function datasDoCampo(valor: string): string[] {
  return extraiDatas(valor).map((d) => `${d.dia}/${d.mes}${d.ano ? `/${d.ano}` : ''}`);
}

function sanitiza(valor: string): string {
  const limpo = limpaTexto(valor);
  if (limpo.length <= TEXTO_MAX) return limpo;
  // N2 do parecer (26/dez/2026): o corte não pode descartar a data que o
  // visitante deu — com local longo, ela ia no fim do campo e sumia do prompt;
  // o modelo devolvia o que viu e o banco perdia a data. A data é reaposta ao
  // fim do campo cortado, dentro do mesmo teto.
  const datas = datasDoCampo(limpo);
  if (datas.length === 0) return limpo.slice(0, TEXTO_MAX);
  // N2-D (parecer r3, 26/dez/2026): só se reaplica a data que o corte deixou
  // de mostrar. A que já está visível no corpo cortado não vai de novo — a
  // reaplicação cega duplicava o campo ("21/12 ..., 21/12"). Reaplicar encurta
  // o corpo (o sufixo ocupa o mesmo teto), então uma data recém-escondida
  // também entra: o laço só solta do sufixo o que continua visível, e o
  // conjunto só diminui — sempre termina.
  let faltando = [...datas];
  for (;;) {
    const sufixo = faltando.length > 0 ? `, ${faltando.join(', ')}` : '';
    const corte = limpo.slice(0, TEXTO_MAX - sufixo.length).trimEnd();
    const visiveis = faltando.filter((data) => corte.includes(data));
    if (visiveis.length === 0) return `${corte}${sufixo}`;
    faltando = faltando.filter((data) => !visiveis.includes(data));
  }
}

export function estadoParaGateway(progress: Partial<CardData>): Record<string, unknown> {
  const saida: Record<string, unknown> = {};
  for (const [chave, valor] of Object.entries(progress)) {
    if ((CAMPOS_LIVRES as readonly string[]).includes(chave)) continue;
    if (valor === undefined || valor === null) continue;
    if (typeof valor === 'string') {
      const limpo = sanitiza(valor);
      if (limpo === '') continue;
      saida[chave] = limpo;
      continue;
    }
    saida[chave] = valor;
  }
  return saida;
}

function contextMessage(progress: Partial<CardData>): string {
  return (
    '[Retomada de atendimento: a conversa foi reiniciada no sistema. ' +
    `Dados já coletados até aqui: ${JSON.stringify(estadoParaGateway(progress))}. ` +
    'Continue a coleta a partir desses dados, sem repetir perguntas já respondidas. ' +
    DATAS_CERIMONIA_INSTRUCAO +
    ']'
  );
}

/**
 * Estado gravado, enviado em TODO turno que já tem progresso (não só na
 * retomada). O histórico do gateway continua valendo para a conversa, mas o
 * `state` que o modelo devolve é conferido contra este — sem ele o modelo
 * remonta o estado de memória e "arruma" datas (ano de velório que o
 * visitante não deu).
 */
function stateMessage(progress: Partial<CardData>): string {
  return (
    `[Estado gravado no sistema, fonte da verdade: ${JSON.stringify(estadoParaGateway(progress))}. ` +
    'Mantenha estes valores exatamente como estão; altere um deles só se o visitante ' +
    'corrigi-lo nesta mensagem, e acrescente só o que ele informar agora. ' +
    TIPOS_DE_PECA_INSTRUCAO +
    DATAS_CERIMONIA_INSTRUCAO +
    FOTO_OPCIONAL_INSTRUCAO +
    ']'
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
    // 2ª vinheta pelo chat (t_617c5124): a sessão não fica presa em 'done'.
    // O agente oferece outra vinheta e devolve o card novo no state.
    if (context.lastJob.status === 'done') {
      lines.push(
        'A vinheta anterior já foi gerada e entregue. Se o visitante quiser OUTRA vinheta ' +
          'na mesma conversa, NÃO peça confirmação do card antigo: comece uma nova coleta, ' +
          'preencha os campos no state (mudando ao menos um campo, por exemplo a mensagem), ' +
          'e o card novo aparece para ele confirmar. Diga a ele que o card novo está na tela.',
      );
    }
  }
  lines.push(
    'Arte por modelo (SPEC 008): quando o visitante escolher um dos 6 modelos e os textos, ' +
      'grave o CÓDIGO da arte com a ferramenta salvar_arte (template_id, nome, datas, frase e, ' +
      'se houver foto, foto_zoom/foto_pos_x/foto_pos_y) — nunca envie pixels nem data URL de foto. ' +
      'A foto é OPCIONAL: você pode SUGERIR uma foto ("se você quiser, pode me enviar uma foto dele(a)") ' +
      'e, na mesma resposta, mandar "pedir_foto": true no envelope — o chat abre a área de envio no fluxo ' +
      'da conversa; nunca exigir; sem foto a arte sai com o espaço reservado do modelo e nunca bloqueia a geração. ' +
      'Use consultar_arte para ver o que já foi salvo na sessão.',
  );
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
  private readonly logger: (entry: SafeLogEntry) => void;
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
      throw new AtendimentoGatewayError('gateway', 1, 'Configuração de atendimento inválida');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new AtendimentoGatewayError('gateway', 1, 'Configuração de atendimento inválida');
    }
    if (!options.apiKey || options.apiKey.trim().length < 16) {
      throw new AtendimentoGatewayError('gateway', 1, 'Configuração de atendimento inválida');
    }
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.apiKey = options.apiKey.trim();
    this.profile = options.profile?.trim() || 'memorial-atendimento';
    this.fetchFn = options.fetchFn ?? fetch;
    this.readTimeoutMs = options.readTimeoutMs ?? 120_000;
    this.retryDelayMs = options.retryDelayMs ?? 500;
    this.maxContentBytes = options.maxContentBytes ?? 65_536;
    this.logger = options.logger ?? (() => undefined);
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
    } else if (hasProgress(progress)) {
      parts.push(stateMessage(progress as Partial<CardData>));
    }
    const signature = context && sessionId
      ? JSON.stringify([context.receiptId ?? null, context.lastJob?.job_id ?? null, context.lastJob?.status ?? null, context.lastJob?.render_id ?? null])
      : undefined;
    if (context && sessionId && signature !== undefined && this.toolsContextSent.get(sessionId) !== signature) {
      parts.push(toolsContextMessage(context));
    }
    parts.push(message);
    const messages = [{ role: 'user', content: parts.join('\n\n') }];

    const { envelope, returnedSessionId, sessionRecreated } = await this.callGateway(messages, sessionId, hermesId, context?.phase);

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
    phase?: 'chat',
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

    // Até 2 tentativas (25/dez/2026): rede/5xx/timeout, recriação de sessão
    // após 404 e falha de FORMATO da resposta repetem uma vez antes de falhar.
    // 401/403/4xx: falha de configuração — sem retry.
    let lastError = new AtendimentoGatewayError('gateway', 1);
    let retryable = true;
    let sessionRecreated = false;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      if (attempt > 1 && this.retryDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, this.retryDelayMs));
      }
      retryable = true;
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
          throw new AtendimentoGatewayError('gateway', attempt);
        }
        if (response.status >= 500) {
          throw new AtendimentoGatewayError('gateway', attempt);
        }
        if (!response.ok) {
          // 401/403/4xx: falha de configuração/contrato — sem retry.
          retryable = false;
          throw new AtendimentoGatewayError('gateway', attempt);
        }
        const returnedSessionId =
          response.headers.get('x-hermes-session-id')?.trim() || undefined;
        let payload: unknown;
        try {
          payload = await response.json();
        } catch {
          throw new AtendimentoGatewayError('sem_json', attempt);
        }
        return { envelope: this.parseEnvelope(payload, attempt, phase), returnedSessionId, sessionRecreated };
      } catch (error) {
        lastError = error instanceof AtendimentoGatewayError
          ? error
          : new AtendimentoGatewayError('gateway', attempt);
        if (attempt === 2 || !retryable) throw lastError;
      }
    }
    throw lastError;
  }

  private parseEnvelope(payload: unknown, attempt: number, phase?: 'chat'): unknown {
    // `phase` (26/dez/2026): o service diz se é abertura ou turno — permite medir
    // "quantas aberturas foram recuperadas" sem olhar o conteúdo.
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new AtendimentoGatewayError('sem_json');
    }
    const choices = (payload as Record<string, unknown>).choices;
    if (!Array.isArray(choices) || choices.length === 0) {
      throw new AtendimentoGatewayError('sem_json');
    }
    const first = choices[0] as Record<string, unknown> | undefined;
    const message = first?.message as Record<string, unknown> | undefined;
    const content = message?.content;
    if (typeof content !== 'string' || !content.trim()) {
      throw new AtendimentoGatewayError('sem_json');
    }
    if (Buffer.byteLength(content, 'utf8') > this.maxContentBytes) {
      throw new AtendimentoGatewayError('campo_invalido');
    }
    // Leitura tolerante (25/dez/2026): texto em volta do JSON ou JSON
    // duplicado não derrubam mais o turno — fica o último objeto do contrato.
    const extracted = extractAgentEnvelope(content);
    if (!extracted) {
      this.logger({ event: 'atendimento.envelope', phase: phase ?? 'chat', format: 'sem_json', attempt, recovered: false });
      throw new AtendimentoGatewayError('sem_json', attempt);
    }
    // Objeto legível mas fora do contrato (sem `reply`, campo extra) NÃO é
    // aceito. A validação fina de `state` (tipos, card) é do AtendimentoService.
    if (extracted.format === 'campo_invalido') {
      this.logger({ event: 'atendimento.envelope', phase: phase ?? 'chat', format: 'campo_invalido', attempt, recovered: false });
      throw new AtendimentoGatewayError('campo_invalido', attempt);
    }
    // Resposta no formato certo é silenciosa; falha de formato RECUPERADA fica
    // visível para medir a frequência sem esperar o turno cair no fallback.
    if (extracted.format !== 'ok') {
      this.logger({ event: 'atendimento.envelope', phase: phase ?? 'chat', format: extracted.format, attempt, recovered: true });
    }
    return extracted.envelope;
  }
}
