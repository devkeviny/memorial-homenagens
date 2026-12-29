import {
  ApiError,
  buildCard,
  validateCardData,
  type CardData,
  type ConfirmationCard,
  type SessionStatus,
  type VoiceCatalog,
} from '../types.js';
import type { SqliteSessionStore } from '../store/sqliteStore.js';
import { createHash } from 'node:crypto';
import { MemoryVoiceCatalog, assertVoiceSelectable } from '../catalog/voiceCatalog.js';
import { CHAT_CHOICES, CHAT_GREETING, filtrarRotulosLeigos } from './chatGreeting.js';
import { parseAgentChoices, parseAgentExample, type AgentChoice } from './chatChoices.js';
import { exampleForNextField } from './chatExamples.js';
import { ENVELOPE_KEYS, EnvelopeFormatError, failureKind } from './agentEnvelope.js';
import { applyStateWithGuard, camposCorrigidosNaFala, parseCorrectSignal } from './chatProgressGuard.js';
import type { SafeLogEntry } from '../http/safeLog.js';
import { camposComAnoDoVisitante, estadoComDatasFieis, replyComDatasFieis } from './chatDates.js';

/** Contexto por turno entregue ao adapter de atendimento (F3/T3.3). */
export interface AtendimentoContext {
  sessionId: string;
  /** Abertura (agente fala primeiro) ou turno (visitante escreveu). Só para log. */
  phase?: 'opening' | 'chat';
  /** Progresso já coletado e persistido (fonte da verdade do memorial-api). */
  progress?: Partial<CardData>;
  /** Recibo da confirmação ativa (Fase 4): habilita a ferramenta gerar_vinheta. */
  receiptId?: string;
  /** Último job da sessão (para status/ajustes conversando). */
  lastJob?: { job_id: string; status: string; render_id?: string };
}

export interface AtendimentoPort {
  respond(message: string, context?: AtendimentoContext): Promise<unknown>;
  /** Sinal opcional: a sessão conversacional do provedor foi reiniciada. */
  takeSessionReset?(sessionId: string): boolean;
}
export class FakeAtendimentoAdapter implements AtendimentoPort {
  constructor(private readonly response: unknown) {}
  async respond(): Promise<unknown> { return this.response; }
}

/**
 * Instruções internas que abrem o atendimento: o visitante não escreveu nada,
 * o agente fala primeiro (E2 do parecer do PR #9 — a abertura é do agente, não
 * uma constante do servidor).
 *
 * O Kevinny determinou (25/dez/2026) que a saudação inicial NÃO pode ser sempre
 * igual: cada atendimento recebe uma partida diferente (tom e construção), e
 * toda partida pede uma abertura NOVA, escrita na hora pelo agente. O sorteio é
 * pelo hash da sessão: varia de uma sessão para outra e é estável para a mesma
 * sessão (retry não troca a instrução).
 */
const ABERTURA_BASE =
  'escreva a abertura NOVA, com suas próprias palavras (não repita uma saudação de sempre); ' +
  'diga em uma ou duas frases o que você pode fazer (a vinheta narrada da homenagem: dados da cerimônia, ' +
  'narração e trilha; as artes em imagem ficam na área de Postagens do site) e faça a primeira pergunta ' +
  'para começar a coleta; use **negrito** nas palavras-chave e algum emoji com moderação; ' +
  'não invente nenhum dado.';

export const OPENING_KICKOFFS: readonly string[] = [
  '[Início do atendimento: o visitante acabou de abrir o chat e ainda não escreveu nada. '
    + 'Abra com uma saudação curta e calorosa: ' + ABERTURA_BASE + ']',
  '[Início do atendimento: o visitante acabou de abrir o chat e ainda não escreveu nada. '
    + 'Comece de forma serena e próxima, como quem recebe alguém com cuidado: ' + ABERTURA_BASE + ']',
  '[Início do atendimento: o visitante acabou de abrir o chat e ainda não escreveu nada. '
    + 'Dê boas-vindas em poucas palavras, com jeito de conversa de WhatsApp: ' + ABERTURA_BASE + ']',
  '[Início do atendimento: o visitante acabou de abrir o chat e ainda não escreveu nada. '
    + 'Apresente-se de um jeito simples e direto, sem formalidade: ' + ABERTURA_BASE + ']',
];

/** Instrução de partida desta sessão (varia entre sessões; estável na mesma). */
export function openingKickoff(sessionId: string): string {
  const digest = createHash('sha256').update(`abertura\n${sessionId}`).digest();
  return OPENING_KICKOFFS[digest[0]! % OPENING_KICKOFFS.length]!;
}

/**
 * Acolhimento quando a resposta do agente não pôde ser lida nem com uma
 * repetição (25/dez/2026). Um visitante de luto nunca recebe "502 mudo": a
 * conversa segue, o progresso coletado fica intacto e ele é convidado a repetir.
 * O texto serve para voz e para texto: não presume que o visitante falou
 * ("ouvir"/"escrever") — ele pode ter digitado.
 */
export const CHAT_RETRY_ASK =
  'Desculpe, tive uma dificuldade agora e não consegui bem o que você disse. ' +
  'Pode me repetir, por favor? Estou aqui com você.';

/**
 * Aviso de correção descartada (26/dez/2026, ressalva do parecer do PR #20).
 *
 * Quando o agente manda `correct` malformado, o sinal de correção cai fora e o
 * valor antigo continua valendo — enquanto o `reply` dele pode dizer "Corrigi".
 * Este texto vai num CAMPO SEPARADO da resposta (`correct_notice`), para o chat
 * mostrar como nota discreta: nada foi alterado e o visitante é convidado a
 * refazer. Nunca entra no `reply`: o texto do agente é dele.
 */
export const CORRECT_DROPPED_NOTICE =
  'Não consegui aplicar a correção que você pediu — os dados anteriores continuam valendo. ' +
  'Pode dizer de novo o que você quer alterar?';

export interface AtendimentoServiceOptions {
  /** Log estruturado (nunca recebe conteúdo da conversa). */
  logger?: (entry: SafeLogEntry) => void;
}

/**
 * Tetos por campo do state (spec 006, Task 2 — chat-security.5): texto livre
 * demais entra no TTS e no prompt do gateway; o teto é do servidor, não do
 * cliente. Excedente = EnvelopeFormatError('state') → acolhimento, sem card.
 */
export const STATE_FIELD_MAX: Readonly<Record<string, number>> = {
  nome: 200,
  cidade: 120,
  mensagem: 2000,
  nascimento: 40,
  falecimento: 40,
  velorio: 60,
  sepultamento: 60,
  voz: 60,
  voice_profile_id: 120,
  engine: 40,
};

/** Resposta de um turno do atendimento (contrato de `POST /api/memorial/chat`). */
export interface AtendimentoChatResponse {
  reply: string;
  state: Partial<CardData>;
  data_version: number;
  status: SessionStatus;
  confirmation_card: ConfirmationCard | undefined;
  choices?: AgentChoice[];
  example?: string;
  /** Correção do agente descartada: aviso para o chat, em campo separado do `reply`. */
  correct_notice?: string;
  session_reset?: boolean;
}

/** Valida o topo do envelope (chaves e `reply`); `state` é validado à parte. */
function readEnvelope(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new EnvelopeFormatError();
  const obj = raw as Record<string, unknown>;
  if (Object.keys(obj).some((key) => !ENVELOPE_KEYS.includes(key)) || typeof obj.reply !== 'string' || !obj.reply.trim()) {
    throw new EnvelopeFormatError();
  }
  return obj;
}

export class AtendimentoService {
  private readonly logger: (entry: SafeLogEntry) => void;

  constructor(
    private readonly store: SqliteSessionStore,
    private readonly port: AtendimentoPort,
    private readonly catalog: VoiceCatalog = new MemoryVoiceCatalog(),
    options: AtendimentoServiceOptions = {},
  ) {
    this.logger = options.logger ?? (() => undefined);
  }

  /**
   * Executa a chamada ao agente e classifica a falha. Devolve `ok: false`
   * quando nem com a repetição veio o contrato (ou o gateway caiu). Erro que
   * não é do agente (`ApiError` de sessão/versão, falha do store) segue para
   * cima: acolhimento não pode esconder bug interno.
   */
  private async askAgent<T>(
    phase: 'opening' | 'chat',
    call: () => Promise<T>,
  ): Promise<{ ok: true; value: T } | { ok: false; failure_kind: string; attempt: number }> {
    try {
      return { ok: true, value: await call() };
    } catch (error) {
      // Só falha de formato/gateway vira acolhimento. Erro do store ou bug
      // interno (ApiError de versão, SQLite) segue para cima — não é do agente.
      if (error instanceof ApiError) throw error;
      const kind = failureKind(error);
      const attempt = error instanceof Error && 'attempt' in error
        ? Number((error as { attempt?: unknown }).attempt) || 1
        : 1;
      this.logger({ event: 'atendimento.fallback', phase, failure_kind: kind, attempt });
      return { ok: false, failure_kind: kind, attempt };
    }
  }
  /**
   * Abertura do atendimento: quem fala é o AGENTE (E2 do parecer). A resposta
   * do agente é validada como no chat e fica gravada como primeira fala; a
   * constante `CHAT_GREETING` vira só reserva caso o agente não responda.
   * Sessão que já tem conversa não fala de novo — devolve a primeira fala.
   */
  async opening(sessionId: string, token: string): Promise<{
    reply: string;
    opened_by: 'agent' | 'server_fallback';
    choices?: AgentChoice[];
    example?: string;
  }> {
    if (!this.store.authenticate(sessionId, token)) throw new ApiError('invalid_session', 'Sessão inválida', 401);
    const history = this.store.listChat(sessionId, token);
    const first = history.find((turn) => turn.role === 'assistant');
    if (first) return { reply: first.content, opened_by: 'agent' };

    const before = this.store.getSession(sessionId)!;
    let reply: string;
    let openedBy: 'agent' | 'server_fallback' = 'agent';
    let choices: AgentChoice[] | undefined;
    let example: string | undefined;
    const agent = await this.askAgent('opening', async () => {
      const raw = await this.port.respond(openingKickoff(sessionId), { sessionId, phase: 'opening' });
      const obj = readEnvelope(raw);
      return {
        reply: String(obj.reply).trim(),
        choices: parseAgentChoices(obj.choices),
        example: parseAgentExample(obj.example),
      };
    });
    if (agent.ok) {
      reply = agent.value.reply;
      choices = agent.value.choices;
      example = agent.value.example;
    } else {
      // Agente fora do ar ou fora do formato: a conversa não pode nascer vazia.
      reply = CHAT_GREETING;
      openedBy = 'server_fallback';
    }
    this.store.appendAssistantMessage(sessionId, token, before.data_version, reply);
    return {
      reply,
      opened_by: openedBy,
      ...(choices && choices.length > 0 ? { choices } : {}),
      ...(example ? { example } : {}),
    };
  }

  async chat(sessionId: string, token: string, message: string): Promise<AtendimentoChatResponse> {
    if (!this.store.authenticate(sessionId, token)) throw new ApiError('invalid_session', 'Sessão inválida', 401);
    if (typeof message !== 'string' || !message.trim()) throw new ApiError('invalid_data', 'Mensagem inválida', 422);
    const before = this.store.getSession(sessionId)!;
    const previous = this.store.getChatProgress(sessionId, token);
    // Evidência para o guard de datas: só o que o VISITANTE escreveu antes
    // (A3 do parecer do PR #19) — o valor gravado nunca é prova de si mesmo.
    const historicoVisitante = this.store.listChat(sessionId, token)
      .filter((turn) => turn.role === 'user')
      .map((turn) => turn.content);
    const jobs = this.store.listJobs(sessionId);
    const lastJobRow = jobs[jobs.length - 1];
    const receiptActive =
      before.confirmation_receipt_id &&
      before.confirmation_expires_at &&
      Date.parse(before.confirmation_expires_at) > Date.now()
        ? before.confirmation_receipt_id
        : undefined;
    let progress: Partial<CardData> = previous;
    let reply: string;
    let data: CardData | undefined;
    let choices: AgentChoice[] | undefined;
    let agentExample: string | undefined;
    let correctNotice: string | undefined;
    const agent = await this.askAgent('chat', async () => {
      const raw = await this.port.respond(message, {
        sessionId,
        phase: 'chat',
        progress: previous,
        receiptId: receiptActive,
        lastJob: lastJobRow
          ? { job_id: lastJobRow.job_id, status: lastJobRow.status, render_id: lastJobRow.render_id }
          : undefined,
      });
      const obj = readEnvelope(raw);
      const reply = obj.reply as string;
      // O texto da resposta pode ser reescrito pelo guard de datas (N2 do
      // PR #19) sem tocar no `reply` original do envelope.
      let replyFinal = reply;
      let progress: Partial<CardData> = previous;
      let data: CardData | undefined;
      // Sinal de correção do agente lido ANTES do state: o descarte é registro
      // e aviso mesmo quando o envelope nem traz `state` (ressalva do PR #20).
      // O log leva só o rótulo fechado do motivo — o `correct` malformado pode
      // ter dado pessoal. O aviso (visitante) vai em campo separado do `reply`
      // e só quando NADA do sinal pôde ser aproveitado: com um campo válido a
      // correção pedida de fato entrou, e o texto de "nada mudou" seria falso.
      const correctSignal = parseCorrectSignal(obj.correct);
      if (correctSignal.dropped) {
        this.logger({ event: 'atendimento.correct_dropped', phase: 'chat', reason: correctSignal.reason });
      }
      // O aviso de "não consegui aplicar" só faz sentido quando NADA da
      // correção pedida entrou. É decidido depois da guarda (abaixo), porque a
      // correção pode ter entrado pela fala do visitante mesmo com o sinal
      // malformado — e aí o aviso seria falso.
      let correctNotice: string | undefined;
      if (obj.state !== undefined) {
        if (!obj.state || typeof obj.state !== 'object' || Array.isArray(obj.state)) throw new EnvelopeFormatError('state');
        const state = obj.state as Record<string, unknown>;
        const fields = [
          'nome',
          'apelido',
          'nascimento',
          'falecimento',
          'cidade',
          'velorio',
          'sepultamento',
          'mensagem',
          'tipo_peca',
          'voz',
          'voice_profile_id',
          'voice_revision',
          'engine',
          'musica',
        ];
        const allowed = (key: string, value: unknown): boolean => {
          if (!fields.includes(key)) return false;
          if (key === 'musica') return typeof value === 'object' && value !== null;
          if (key === 'tipo_peca') return value === 'nota' || value === 'aviso_horario' || value === 'aviso_sepultamento';
          if (key === 'voice_revision') {
            return (typeof value === 'string' && value.trim() !== '') || (typeof value === 'number' && Number.isInteger(value) && value > 0);
          }
          if (typeof value !== 'string' || value.trim() === '') return false;
          // Teto por campo (spec 006, Task 2): excedente é formato inválido.
          const max = STATE_FIELD_MAX[key];
          return max === undefined || value.length <= max;
        };
        if (Object.keys(state).some((key) => !allowed(key, state[key]))) throw new EnvelopeFormatError('state');
        // Música NUNCA entra pelo state do modelo: ela só é gravada pela
        // confirmação explícita do visitante (ferramenta confirmar_musica /
        // endpoint de música). Um `musica` vindo do modelo é ignorado —
        // derrubar o turno por isso perderia a conversa (lição da F3).
        const { musica: _ignoredMusica, ...stateWithoutMusic } = state as Record<string, unknown>;
        void _ignoredMusica;
        // Guarda de progresso (parecer do PR #17, ajuste 1): campo já preenchido
        // só muda se houve correção pedida pelo visitante. O pedido pode vir
        // por três caminhos, que se somam:
        //   1. `correct` do agente (sinal explícito do envelope);
        //   2. ano de velório/sepultamento dado depois (T3.3);
        //   3. correção FALADA (26/dez/2026): o agente propôs valor novo e o
        //      visitante o disse nesta mensagem — em produção o `correct`
        //      nunca vinha, e o visitante lia "corrigi" com o valor antigo.
        // Sem nenhum deles, o valor antigo prevalece e fica no log — só a
        // contagem de campos, nunca o valor nem a conversa.
        const guard = applyStateWithGuard(
          previous,
          stateWithoutMusic as Record<string, unknown>,
          [
            ...correctSignal.fields,
            // T3.3 datas: o visitante que dá o ano depois ("o velório é dia
            // 21/12/2026" sobre "…, 21/12") está completando a data — o campo
            // entra como corrigido por ele (o guard de datas confere o ano).
            ...camposComAnoDoVisitante(
              previous,
              stateWithoutMusic as Partial<CardData>,
              message,
              historicoVisitante,
            ),
            // Com `correct` malformado, o pedido que está na fala do visitante
            // continua valendo: erro de formato do agente não pode virar
            // recusa de uma correção legítima (ver teste abaixo).
            ...camposCorrigidosNaFala(previous, stateWithoutMusic as Record<string, unknown>, message),
          ],
        );
        progress = guard.progress;
        if (guard.kept.length > 0 || guard.corrected.length > 0) {
          this.logger({
            event: 'atendimento.progress_guard',
            phase: 'chat',
            fields: guard.kept.length,
            corrected: guard.corrected.length,
          });
        }
        // Aviso só quando o sinal caiu inteiro E nenhum campo entrou (nem
        // pelo sinal válido, nem pelo ano do T3.3, nem pela fala do visitante).
        if (correctSignal.dropped && correctSignal.fields.length === 0 && guard.corrected.length === 0) {
          correctNotice = CORRECT_DROPPED_NOTICE;
        }
        // Ano de velório/sepultamento só se o visitante deu: o modelo costuma
        // completar "dia 21/12" com o ano do falecimento ao remontar o state.
        progress = {
          ...progress,
          ...estadoComDatasFieis(previous, progress, message, historicoVisitante),
        } as Partial<CardData>;
        // O texto da resposta afirma o mesmo que o estado: sem o ano que o
        // visitante não deu.
        replyFinal = replyComDatasFieis(reply, progress, message, historicoVisitante);
        // Normalização determinística da voz: o modelo pode devolver a
        // preferência em linguagem natural ("solene feminina"); o contrato
        // do card exige o valor canônico. Sinônimos inequívocos são mapeados;
        // qualquer outro valor segue para a validação (sem inventar voz).
        if (typeof progress.voz === 'string') {
          const voz = progress.voz.trim().toLowerCase();
          if (voz === 'voz-solene-feminina' || voz === 'voz-solene-masculina') {
            progress.voz = voz;
          } else if (/\b(feminina|mulher)\b/.test(voz)) {
            progress.voz = 'voz-solene-feminina';
          } else if (/\b(masculina|homem)\b/.test(voz)) {
            progress.voz = 'voz-solene-masculina';
          }
        }
        if (typeof progress.voice_revision === 'string') {
          const parsed = Number(progress.voice_revision);
          if (!Number.isInteger(parsed) || parsed < 1) throw new EnvelopeFormatError('state');
          progress.voice_revision = parsed;
        }
        const baseFields = [
          'nome',
          'nascimento',
          'falecimento',
          'cidade',
          'velorio',
          'sepultamento',
          'mensagem',
          'voz',
        ];
        const hasVoiceFields = Boolean(
          progress.voice_profile_id || progress.voice_revision !== undefined || progress.engine,
        );
        const catalogEmpty = !this.catalog.hasHomologatedVoices();
        const completeVoiceSelection =
          Boolean(
            progress.voice_profile_id &&
              progress.engine &&
              typeof progress.voice_revision === 'number' &&
              Number.isInteger(progress.voice_revision) &&
              progress.voice_revision > 0,
          );
        // Campos base são obrigatórios; os três campos de voz são todos ou nenhum.
        // Sem catálogo homologado, PT-BR padrão é explícito (sem voice_id inventado).
        const complete =
          baseFields.every((key) => typeof (progress as Record<string, unknown>)[key] === 'string' && String((progress as Record<string, unknown>)[key]).trim() !== '') &&
          (hasVoiceFields ? completeVoiceSelection : catalogEmpty);
        if (complete) {
          try {
            validateCardData(progress);
            assertVoiceSelectable(progress, this.catalog, 'write');
            data = progress;
          } catch (error) {
            // Dado completo mas inválido: o turno é salvo sem card e a conversa
            // continua — o agente corrige no próximo turno. Virar 502 aqui
            // descartaria a conversa inteira.
            if (!(error instanceof ApiError) || error.code !== 'invalid_data') throw error;
            // t_617c5124 (Kevinny, 28/12): o agente PRECISA saber por que o card
            // não saiu (ex.: 'cemitério local', horário sem local) — senão ele
            // segue achando que está tudo pronto e o visitante espera o card.
            // A recusa vai no `correct_notice`: nota discreta, sem fingir que
            // foi corrigido e sem derrubar o turno.
            correctNotice = `O card não foi gerado: ${error.message}`;
          }
        }
      } else if (correctSignal.dropped && correctSignal.fields.length === 0) {
        // Envelope sem `state`: não há guarda, então o sinal caído é tudo que
        // se sabe — o aviso segue (ressalva do PR #20).
        correctNotice = CORRECT_DROPPED_NOTICE;
      }
      // Botões e exemplo (25/dez/2026): opcionais e TOLERANTES — se vierem
      // inválidos (quantidade, tamanho, HTML), são descartados e a resposta
      // segue só com o texto. Botão mal formado nunca derruba o turno.
      // Trava de rótulos leigos (SPEC 007 RF1 + R1): os botões que o agente
      // mandar passam pela lista fechada do servidor. Sobrou menos de 2
      // válidos ⇒ cai no default fixo (CHAT_CHOICES) — o turno nunca quebra.
      const choicesDoAgente = parseAgentChoices(obj.choices);
      const choicesFiltrados = choicesDoAgente ? filtrarRotulosLeigos(choicesDoAgente) : undefined;
      const choices = choicesDoAgente === undefined
        ? undefined // agente não mandou botões: turno de coleta aberto, sem botão
        : (choicesFiltrados && choicesFiltrados.length >= 2 ? choicesFiltrados : [...CHAT_CHOICES]);
      return {
        reply: replyFinal,
        progress,
        data,
        choices,
        example: parseAgentExample(obj.example),
        correctNotice,
      };
    });
    if (agent.ok) {
      reply = agent.value.reply;
      progress = agent.value.progress;
      data = agent.value.data;
      choices = agent.value.choices;
      agentExample = agent.value.example;
      correctNotice = agent.value.correctNotice;
    } else {
      // Falha de formato ou gateway (após a repetição do adapter): o visitante
      // recebe acolhimento pedindo para repetir; o progresso coletado fica
      // intacto e nada de card é gerado a partir de uma resposta ilegível.
      reply = CHAT_RETRY_ASK;
    }
    const session = this.store.saveChatTurn(sessionId, token, before.data_version, message, reply, data, progress, previous);
    // Exemplo discreto: o do agente (se válido) ou o do próximo campo que falta
    // coletar. Nunca é enviado como resposta — só ajuda quem está de luto.
    const example = agentExample ?? (data ? undefined : exampleForNextField(progress));
    return { reply, state: progress, data_version: session.data_version, status: session.status,
      confirmation_card: session.data ? buildCard(session.data, session.data_version) : undefined,
      ...(choices && choices.length > 0 ? { choices } : {}),
      ...(example ? { example } : {}),
      ...(correctNotice ? { correct_notice: correctNotice } : {}),
      ...(this.port.takeSessionReset?.(sessionId) ? { session_reset: true } : {}) };
  }
}
