import { ApiError, buildCard, validateCardData, type CardData, type VoiceCatalog } from '../types.js';
import type { SqliteSessionStore } from '../store/sqliteStore.js';
import { createHash } from 'node:crypto';
import { MemoryVoiceCatalog, assertVoiceSelectable } from '../catalog/voiceCatalog.js';
import { CHAT_GREETING } from './chatGreeting.js';
import { parseAgentChoices, parseAgentExample, type AgentChoice } from './chatChoices.js';
import { exampleForNextField } from './chatExamples.js';

/** Contexto por turno entregue ao adapter de atendimento (F3/T3.3). */
export interface AtendimentoContext {
  sessionId: string;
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

export class AtendimentoService {
  constructor(
    private readonly store: SqliteSessionStore,
    private readonly port: AtendimentoPort,
    private readonly catalog: VoiceCatalog = new MemoryVoiceCatalog(),
  ) {}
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
    try {
      const raw = await this.port.respond(openingKickoff(sessionId), { sessionId });
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('envelope');
      const obj = raw as Record<string, unknown>;
      if (Object.keys(obj).some((key) => !['reply', 'state', 'choices', 'example'].includes(key)) || typeof obj.reply !== 'string' || !obj.reply.trim()) {
        throw new Error('envelope');
      }
      reply = obj.reply.trim();
      choices = parseAgentChoices(obj.choices);
      example = parseAgentExample(obj.example);
    } catch {
      // Agente fora do ar: a conversa não pode nascer vazia.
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

  async chat(sessionId: string, token: string, message: string) {
    if (!this.store.authenticate(sessionId, token)) throw new ApiError('invalid_session', 'Sessão inválida', 401);
    if (typeof message !== 'string' || !message.trim()) throw new ApiError('invalid_data', 'Mensagem inválida', 422);
    const before = this.store.getSession(sessionId)!;
    const previous = this.store.getChatProgress(sessionId, token);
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
    try {
      const raw = await this.port.respond(message, {
        sessionId,
        progress: previous,
        receiptId: receiptActive,
        lastJob: lastJobRow
          ? { job_id: lastJobRow.job_id, status: lastJobRow.status, render_id: lastJobRow.render_id }
          : undefined,
      });
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('envelope');
      const obj = raw as Record<string, unknown>;
      if (Object.keys(obj).some((k) => !['reply', 'state', 'choices', 'example'].includes(k)) || typeof obj.reply !== 'string' || !obj.reply.trim()) throw new Error('envelope');
      reply = obj.reply;
      // Botões e exemplo (25/dez/2026): opcionais e TOLERANTES — se vierem
      // inválidos (quantidade, tamanho, HTML), são descartados e a resposta
      // segue só com o texto. Botão mal formado nunca derruba o turno.
      choices = parseAgentChoices(obj.choices);
      agentExample = parseAgentExample(obj.example);
      if (obj.state !== undefined) {
        if (!obj.state || typeof obj.state !== 'object' || Array.isArray(obj.state)) throw new Error('state');
        const state = obj.state as Record<string, unknown>;
        const fields = [
          'nome',
          'nascimento',
          'falecimento',
          'cidade',
          'velorio',
          'sepultamento',
          'mensagem',
          'voz',
          'voice_profile_id',
          'voice_revision',
          'engine',
          'musica',
        ];
        const allowed = (key: string, value: unknown): boolean => {
          if (!fields.includes(key)) return false;
          if (key === 'musica') return typeof value === 'object' && value !== null;
          if (key === 'voice_revision') {
            return (typeof value === 'string' && value.trim() !== '') || (typeof value === 'number' && Number.isInteger(value) && value > 0);
          }
          return typeof value === 'string' && value.trim() !== '';
        };
        if (Object.keys(state).some((key) => !allowed(key, state[key]))) throw new Error('state');
        // Música NUNCA entra pelo state do modelo: ela só é gravada pela
        // confirmação explícita do visitante (ferramenta confirmar_musica /
        // endpoint de música). Um `musica` vindo do modelo é ignorado —
        // derrubar o turno por isso perderia a conversa (lição da F3).
        const { musica: _ignoredMusica, ...stateWithoutMusic } = state as Record<string, unknown>;
        void _ignoredMusica;
        progress = { ...previous, ...stateWithoutMusic } as Partial<CardData>;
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
          if (!Number.isInteger(parsed) || parsed < 1) throw new Error('state');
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
            // Dado completo mas inválido (ex.: data fora do formato): o turno
            // é salvo sem card e a conversa continua — o agente corrige no
            // próximo turno. Virar 502 aqui descartaria a conversa inteira.
            if (!(error instanceof ApiError) || error.code !== 'invalid_data') throw error;
          }
        }
      }
    } catch {
      throw new ApiError('atendimento_unavailable', 'Atendimento indisponível', 502);
    }
    const session = this.store.saveChatTurn(sessionId, token, before.data_version, message, reply, data, progress, previous);
    // Exemplo discreto: o do agente (se válido) ou o do próximo campo que falta
    // coletar. Nunca é enviado como resposta — só ajuda quem está de luto.
    const example = agentExample ?? (data ? undefined : exampleForNextField(progress));
    return { reply, state: progress, data_version: session.data_version, status: session.status,
      confirmation_card: session.data ? buildCard(session.data, session.data_version) : undefined,
      ...(choices && choices.length > 0 ? { choices } : {}),
      ...(example ? { example } : {}),
      ...(this.port.takeSessionReset?.(sessionId) ? { session_reset: true } : {}) };
  }
}
