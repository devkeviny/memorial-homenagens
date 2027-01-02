/**
 * Casca e comunicação do chat no estilo WhatsApp (ordem do Kevinny, 25/dez/2026).
 *
 * Funções puras (testáveis sem React): negrito das mensagens do agente,
 * horário do balão, rótulos de "digitando…" / "gravando áudio…" e a pilha de
 * fontes equivalente à do WhatsApp.
 */

/** Pilha de fontes do WhatsApp Web (Segoe UI no Windows, Helvetica no Mac, Roboto no Android). */
export const WHATSAPP_FONT_STACK =
  "'Segoe UI', 'Helvetica Neue', Helvetica, 'Noto Sans', Roboto, Arial, sans-serif";

/** Rótulos do indicador de atividade do agente. */
export const CHAT_TYPING_LABEL = 'processando…';
export const CHAT_RECORDING_LABEL = 'gravando áudio…';
/**
 * Nome acessível do indicador de espera (RF6 do SPEC 007, ciclo C4): é o que
 * leitor de tela anuncia enquanto o agente trabalha. A frase é a mesma que o
 * Kevinny usa para descrever o indicador ("o agente está escrevendo…"); o
 * texto visível da bolha continua curto (`CHAT_TYPING_LABEL`).
 */
export const CHAT_WRITING_LABEL = 'o agente está escrevendo…';

export interface BoldSegment {
  text: string;
  bold: boolean;
}

/**
 * Quebra o texto em segmentos normais/negrito. `**assim**` vira negrito
 * (mesma marcação do mockup inicial e do que o servidor manda na abertura).
 * Sem fechar o par, o texto fica como está — nunca "come" caracteres.
 */
export function parseBold(input: string): BoldSegment[] {
  const text = typeof input === 'string' ? input : '';
  const segments: BoldSegment[] = [];
  const pattern = /\*\*([^*]+(?:\*(?!\*)[^*]*)*)\*\*/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ text: text.slice(lastIndex, match.index), bold: false });
    }
    segments.push({ text: match[1] ?? '', bold: true });
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) segments.push({ text: text.slice(lastIndex), bold: false });
  if (segments.length === 0) segments.push({ text, bold: false });
  return segments;
}

/** Texto sem marcação (para título de áudio/aria-label e para o ditado). */
export function plainChatText(input: string): string {
  return parseBold(input).map(segment => segment.text).join('');
}

/** Horário do balão, como no WhatsApp: "14:32" (24h, zero à esquerda). */
export function formatChatTime(at: number | Date): string {
  const date = at instanceof Date ? at : new Date(at);
  if (Number.isNaN(date.getTime())) return '';
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

/** Segundos de áudio em "0:07" (para o player das falas do agente). */
export function formatAudioSeconds(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.round(seconds);
  const minutes = Math.floor(total / 60);
  const rest = String(total % 60).padStart(2, '0');
  return `${minutes}:${rest}`;
}

export type ReplyAudioStatus = 'pending' | 'ready' | 'unavailable';

export interface ReplyAudioView {
  status: ReplyAudioStatus;
  audio_key?: string;
  artifact_id?: string;
  url?: string;
  engine?: string | null;
  voice?: string | null;
  reason?: string;
}

/**
 * Exemplo discreto que acompanha a pergunta (25/dez/2026): só uma dica, nunca
 * é enviado. Texto puro, curto, sem HTML.
 */
export function readAgentExample(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const limpo = value.replace(/\s+/g, ' ').trim();
  if (!limpo || limpo.length > 160 || /[<>]/.test(limpo)) return undefined;
  return limpo;
}

/**
 * O agente SUGERIU a foto (SPEC 008 p2, 02/01/2027): o chat abre a zona de
 * upload no fluxo da conversa. Tolerante: só o booleano `true` liga a zona —
 * ausente, `false` ou malformado é ignorado (sem zona, comportamento de antes).
 */
export function readPedirFoto(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return (value as Record<string, unknown>).pedir_foto === true;
}

export interface ChatChoice {
  id: string;
  label: string;
}

/**
 * Aviso de correção descartada (26/dez/2026, ressalva do parecer do PR #20):
 * o servidor manda `correct_notice` em CAMPO SEPARADO do `reply` do agente
 * (que pode dizer "Corrigi" enquanto nada mudou). O chat mostra como nota
 * discreta. Mesma tolerância do exemplo: texto puro, curto, sem HTML.
 */
export function readCorrectNotice(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const notice = (value as Record<string, unknown>).correct_notice;
  if (typeof notice !== 'string') return null;
  const limpo = notice.replace(/\s+/g, ' ').trim();
  if (!limpo || limpo.length > 240 || /[<>]/.test(limpo)) return null;
  return limpo;
}

/** Valida a resposta do servidor sem confiar no formato. */
export function readReplyAudio(value: unknown): ReplyAudioView | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const status = record.status;
  if (status !== 'pending' && status !== 'ready' && status !== 'unavailable') return null;
  const url = typeof record.url === 'string' && /^\/api\/memorial\/artifacts\/artifact_[0-9a-f]{32}$/.test(record.url)
    ? record.url
    : undefined;
  return {
    status,
    audio_key: typeof record.audio_key === 'string' ? record.audio_key : undefined,
    artifact_id: typeof record.artifact_id === 'string' ? record.artifact_id : undefined,
    url,
    engine: typeof record.engine === 'string' ? record.engine : null,
    voice: typeof record.voice === 'string' ? record.voice : null,
    reason: typeof record.reason === 'string' ? record.reason : undefined,
  };
}

/**
 * Respostas HTTP que encerram a espera da fala do agente (R1 do parecer r3):
 * 429 = recusa por limite (insistir piora); 404 = chave que não é desta sessão
 * ou fala expirada (7 dias); 403 = artefato de outra sessão. Qualquer outra
 * coisa (5xx, timeout, sem rede) ainda é "rede instável: tenta de novo".
 */
export const TERMINAL_AUDIO_STATUSES: ReadonlySet<number> = new Set([429, 404, 403]);

export function isTerminalAudioStatus(status: number | undefined): boolean {
  return typeof status === 'number' && TERMINAL_AUDIO_STATUSES.has(status);
}

export function readChatChoices(value: unknown): ChatChoice[] {
  if (!Array.isArray(value)) return [];
  const choices: ChatChoice[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    if (typeof record.label !== 'string' || !record.label.trim()) continue;
    // C6 do parecer: `id` ausente não derruba o botão — o cliente numera.
    const id = typeof record.id === 'string' && record.id.trim() ? record.id : `c${choices.length + 1}`;
    choices.push({ id, label: record.label });
  }
  return choices;
}
