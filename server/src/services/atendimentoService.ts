import { ApiError, buildCard, validateCardData, type CardData } from '../types.js';
import type { SqliteSessionStore } from '../store/sqliteStore.js';

export interface AtendimentoPort { respond(message: string): Promise<unknown> }
export class FakeAtendimentoAdapter implements AtendimentoPort {
  constructor(private readonly response: unknown) {}
  async respond(): Promise<unknown> { return this.response; }
}

export class AtendimentoService {
  constructor(private readonly store: SqliteSessionStore, private readonly port: AtendimentoPort) {}
  async chat(sessionId: string, token: string, message: string) {
    if (!this.store.authenticate(sessionId, token)) throw new ApiError('invalid_session', 'Sessão inválida', 401);
    if (typeof message !== 'string' || !message.trim()) throw new ApiError('invalid_data', 'Mensagem inválida', 422);
    const before = this.store.getSession(sessionId)!;
    let reply: string;
    let data: CardData | undefined;
    try {
      const raw = await this.port.respond(message);
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('envelope');
      const obj = raw as Record<string, unknown>;
      if (Object.keys(obj).some((k) => !['reply', 'state'].includes(k)) || typeof obj.reply !== 'string' || !obj.reply.trim()) throw new Error('envelope');
      reply = obj.reply;
      if (obj.state !== undefined) {
        if (!obj.state || typeof obj.state !== 'object' || Array.isArray(obj.state)) throw new Error('state');
        const state = obj.state as Record<string, unknown>;
        const fields = ['nome','nascimento','falecimento','cidade','velorio','sepultamento','mensagem','voz'];
        if (Object.keys(state).some((key) => !fields.includes(key) || typeof state[key] !== 'string')) throw new Error('state');
        if (Object.keys(state).length) { validateCardData(state); data = state; }
      }
    } catch {
      throw new ApiError('atendimento_unavailable', 'Atendimento indisponível', 502);
    }
    const session = this.store.saveChatTurn(sessionId, token, before.data_version, message, reply, data);
    return { reply, state: session.data, data_version: session.data_version, status: session.status,
      confirmation_card: session.data ? buildCard(session.data, session.data_version) : undefined };
  }
}
