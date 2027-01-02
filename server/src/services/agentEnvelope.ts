/**
 * Leitura tolerante da resposta do agente `memorial-atendimento`.
 *
 * Contrato (specs/005-memorial-ptbr/atendimento.md §3): o agente responde com
 * UM objeto JSON `{ "reply": "...", "state": {…}, "choices": […], "example": "…", "correct": […], "pedir_foto": true }`.
 *
 * Na prática (25/dez/2026, rodada 21:14Z) o modelo às vezes devolve:
 * - **raciocínio vazado**: texto antes e/ou depois do objeto;
 * - **JSON duplicado**: dois objetos na mesma resposta.
 *
 * Antes disso o parser fazia `JSON.parse` estrito e o turno virava 502. Aqui o
 * objeto do contrato é **extraído** do texto; o que não é o contrato não é
 * aceito. A validação fina de `state` (tipos, card) segue no AtendimentoService.
 */

/**
 * Chaves permitidas no topo do envelope do agente. ÚNICA lista do servidor:
 * a porta estrita (aqui, via `isContractShaped`) e o AtendimentoService leem
 * da mesma constante. Com duas listas, `correct` entrou só numa delas e todo
 * envelope com correção virava `campo_invalido` em produção (B1 do PR #20).
 *
 * `choices`, `example`, `correct` e `pedir_foto` são opcionais e tolerantes: a
 * chave é aceita aqui, o valor é validado (e ignorado se malformado) por quem usa.
 * `pedir_foto` (SPEC 008 p2, 02/01/2027) é o agente SUGERINDO a foto
 * ("se você quiser, pode me enviar uma foto dele(a)") — o chat abre a zona de
 * upload no fluxo; envelope antigo sem a chave segue igual.
 */
export const ENVELOPE_KEYS: readonly string[] = ['reply', 'state', 'choices', 'example', 'correct', 'pedir_foto'];

/** Chaves permitidas dentro de `state` (contrato do card; `musica` é ignorada depois). */
export const STATE_KEYS: readonly string[] = [
  'nome', 'apelido', 'tipo_peca', 'nascimento', 'falecimento', 'cidade', 'velorio',
  'sepultamento', 'mensagem', 'voz', 'voice_profile_id', 'voice_revision', 'engine', 'musica',
];

/**
 * Forma de `state`: objeto com só chaves conhecidas e valores no tipo certo.
 * Mesma regra que o AtendimentoService aplica — repetida aqui para que um
 * `state` malformado também ganhe a repetição automática do adapter.
 */
export function isValidStateShape(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.entries(value as Record<string, unknown>).every(([key, field]) => {
    if (!STATE_KEYS.includes(key)) return false;
    if (key === 'musica') return typeof field === 'object' && field !== null;
    if (key === 'tipo_peca') return field === 'nota' || field === 'aviso_horario' || field === 'aviso_sepultamento';
    if (key === 'voice_revision') {
      return (typeof field === 'string' && field.trim() !== '') || (typeof field === 'number' && Number.isInteger(field) && field > 0);
    }
    return typeof field === 'string' && field.trim() !== '';
  });
}

/** Classificação da resposta, para log estruturado. */
export type EnvelopeFormat =
  | 'ok'
  | 'raciocinio_vazado'
  | 'json_duplicado'
  | 'sem_json'
  | 'campo_invalido';

export interface ExtractedEnvelope {
  envelope: Record<string, unknown>;
  format: EnvelopeFormat;
}

/** Objeto com `reply` textual e só chaves do contrato. */
export function isContractShaped(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (typeof record.reply !== 'string' || !record.reply.trim()) return false;
  if (!Object.keys(record).every((key) => ENVELOPE_KEYS.includes(key))) return false;
  return record.state === undefined || isValidStateShape(record.state);
}

/**
 * Varre o texto em busca de objetos JSON de topo nível (chaves balanceadas,
 * respeitando strings e escapes) e devolve os que a validação sintática aceita.
 */
function topLevelObjects(content: string): Array<{ value: unknown; start: number; end: number }> {
  const found: Array<{ value: unknown; start: number; end: number }> = [];
  let index = 0;
  while (index < content.length) {
    const start = content.indexOf('{', index);
    if (start === -1) break;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let end = -1;
    for (let i = start; i < content.length; i += 1) {
      const char = content[i]!;
      if (inString) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') inString = false;
        continue;
      }
      if (char === '"') inString = true;
      else if (char === '{') depth += 1;
      else if (char === '}') {
        depth -= 1;
        if (depth === 0) { end = i + 1; break; }
      }
    }
    if (end === -1) { index = start + 1; continue; }
    const slice = content.slice(start, end);
    let value: unknown;
    try {
      value = JSON.parse(slice);
    } catch {
      index = start + 1;
      continue;
    }
    found.push({ value, start, end });
    index = end;
  }
  return found;
}

/**
 * Extrai o envelope do contrato de uma resposta do agente.
 *
 * - Objeto único, sem texto em volta → `ok`.
 * - Objeto do contrato com texto antes/depois ou cercado de texto →
 *   `raciocinio_vazado`.
 * - Mais de um objeto de topo nível → fica o **último** que obedece ao
 *   contrato (`json_duplicado`).
 * - Nenhum objeto JSON legível → `sem_json`.
 * - Há objeto JSON, mas nenhum no formato do contrato → `campo_invalido`.
 *
 * Nunca lança: quem chama decide o que fazer com o formato.
 */
export function extractAgentEnvelope(content: string): ExtractedEnvelope | undefined {
  const objects = topLevelObjects(content);
  if (objects.length === 0) return undefined;

  const contract = objects.filter((item) => isContractShaped(item.value));
  if (contract.length === 0) {
    // Envelope vazio de propósito: nada de um objeto fora do contrato vaza
    // para o serviço — o adapter já rejeita `campo_invalido` antes de usar.
    return { envelope: { reply: '' }, format: 'campo_invalido' };
  }
  const chosen = contract[contract.length - 1]!;
  const trailing = content.slice(chosen.end);
  const leading = content.slice(0, chosen.start);
  const hasSurrounding = Boolean(leading.trim() || trailing.trim());
  const format: EnvelopeFormat =
    objects.length > 1 ? 'json_duplicado' : hasSurrounding ? 'raciocinio_vazado' : 'ok';
  return { envelope: chosen.value as Record<string, unknown>, format };
}

/** Erro de formato: a resposta chegou, mas não é o contrato do agente. */
export class EnvelopeFormatError extends Error {
  constructor(detail = 'envelope') {
    super(detail);
    this.name = 'EnvelopeFormatError';
  }
}

/**
 * Classifica um erro já capturado para o log: tipo de falha de formato
 * (`sem_json`, `campo_invalido`) ou `gateway` (HTTP/rede). Texto do erro
 * nunca vira classificação — só os rótulos fechados acima.
 */
export function failureKind(error: unknown): EnvelopeFormat | 'gateway' {
  if (error instanceof EnvelopeFormatError) return 'campo_invalido';
  if (error instanceof Error && 'kind' in error) {
    const kind = (error as { kind?: unknown }).kind;
    if (kind === 'sem_json' || kind === 'campo_invalido' || kind === 'gateway') return kind;
  }
  return 'gateway';
}
