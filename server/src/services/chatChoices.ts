/**
 * Botões de resposta do agente (25/dez/2026): pergunta fechada ("você
 * concorda?", "prefere rápida ou mais longa?") a pessoa clica em vez de digitar.
 *
 * Contrato (opcional) na resposta do agente:
 *   { "reply": "...", "state": {...},
 *     "choices": [ { "label": "Sim, está certo", "message": "Sim, está certo." }, ... ],
 *     "example": "Maria Aparecida de Souza" }
 *
 * `choices`: 2 a 4 itens; `label` é o que aparece no botão (até 40 chars);
 * `message` é o que é enviado quando a pessoa clica (até 200 chars), como se
 * tivesse digitado. Sem HTML. `id` é opcional (o servidor gera c1..c4).
 *
 * Regra de ouro: opção inválida NÃO derruba o turno — o servidor descarta as
 * opções e entrega o texto. O visitante nunca perde a resposta por causa de um
 * botão mal formado.
 */

export interface AgentChoice {
  id: string;
  label: string;
  message: string;
}

export const CHOICE_LIMITS = {
  min: 2,
  max: 4,
  labelMax: 40,
  messageMax: 200,
  exampleMax: 160,
} as const;

/** HTML/script ou quebra de linha em botão/exemplo: recusa (não é texto de chat). */
const TEM_HTML = /[<>]|<\/?[a-z]/i;

function textoLimpo(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const limpo = value.replace(/\s+/g, ' ').trim();
  if (!limpo || limpo.length > max) return undefined;
  if (TEM_HTML.test(limpo)) return undefined;
  return limpo;
}

/**
 * Valida `choices` do agente. Qualquer problema ⇒ `undefined` (o chamador segue
 * sem botões). Nunca lança.
 */
export function parseAgentChoices(value: unknown): AgentChoice[] | undefined {
  if (!Array.isArray(value)) return undefined;
  if (value.length < CHOICE_LIMITS.min || value.length > CHOICE_LIMITS.max) return undefined;
  const saida: AgentChoice[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const item = value[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) return undefined;
    const registro = item as Record<string, unknown>;
    const label = textoLimpo(registro.label, CHOICE_LIMITS.labelMax);
    const message = textoLimpo(registro.message, CHOICE_LIMITS.messageMax);
    if (!label || !message) return undefined;
    const id = textoLimpo(registro.id, 24)?.replace(/[^a-zA-Z0-9_-]/g, '') || `c${i + 1}`;
    saida.push({ id, label, message });
  }
  // rótulos repetidos confundem ("sim" e "sim") — descarta
  if (new Set(saida.map((c) => c.label.toLowerCase())).size !== saida.length) return undefined;
  return saida;
}

/** Exemplo discreto que guia quem está de luto: nunca é enviado. */
export function parseAgentExample(value: unknown): string | undefined {
  return textoLimpo(value, CHOICE_LIMITS.exampleMax);
}
