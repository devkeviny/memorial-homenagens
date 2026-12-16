import { ApiError, buildCard, validateCardData, type CardData, type VoiceCatalog } from '../types.js';
import type { SqliteSessionStore } from '../store/sqliteStore.js';
import { MemoryVoiceCatalog, assertVoiceSelectable } from '../catalog/voiceCatalog.js';

/** Contexto por turno entregue ao adapter de atendimento (F3/T3.3). */
export interface AtendimentoContext {
  sessionId: string;
  /** Progresso já coletado e persistido (fonte da verdade do memorial-api). */
  progress?: Partial<CardData>;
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

export class AtendimentoService {
  constructor(
    private readonly store: SqliteSessionStore,
    private readonly port: AtendimentoPort,
    private readonly catalog: VoiceCatalog = new MemoryVoiceCatalog(),
  ) {}
  async chat(sessionId: string, token: string, message: string) {
    if (!this.store.authenticate(sessionId, token)) throw new ApiError('invalid_session', 'Sessão inválida', 401);
    if (typeof message !== 'string' || !message.trim()) throw new ApiError('invalid_data', 'Mensagem inválida', 422);
    const before = this.store.getSession(sessionId)!;
    const previous = this.store.getChatProgress(sessionId, token);
    let progress: Partial<CardData> = previous;
    let reply: string;
    let data: CardData | undefined;
    try {
      const raw = await this.port.respond(message, { sessionId, progress: previous });
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('envelope');
      const obj = raw as Record<string, unknown>;
      if (Object.keys(obj).some((k) => !['reply', 'state'].includes(k)) || typeof obj.reply !== 'string' || !obj.reply.trim()) throw new Error('envelope');
      reply = obj.reply;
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
        ];
        const allowed = (key: string, value: unknown): boolean => {
          if (!fields.includes(key)) return false;
          if (key === 'voice_revision') {
            return (typeof value === 'string' && value.trim() !== '') || (typeof value === 'number' && Number.isInteger(value) && value > 0);
          }
          return typeof value === 'string' && value.trim() !== '';
        };
        if (Object.keys(state).some((key) => !allowed(key, state[key]))) throw new Error('state');
        progress = { ...previous, ...state } as Partial<CardData>;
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
    return { reply, state: progress, data_version: session.data_version, status: session.status,
      confirmation_card: session.data ? buildCard(session.data, session.data_version) : undefined,
      ...(this.port.takeSessionReset?.(sessionId) ? { session_reset: true } : {}) };
  }
}
