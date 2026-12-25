/**
 * Botões de resposta do agente (25/dez/2026): pergunta fechada ("você
 * concorda?", "prefere rápida ou mais longa?") a pessoa clica em vez de digitar.
 *
 * Contrato (opcional) na resposta do agente — só `label`:
 *   { "reply": "...", "state": {...},
 *     "choices": [ { "label": "Sim, está certo" }, { "label": "Quero ajustar" } ],
 *     "example": "Maria Aparecida de Souza" }
 *
 * `choices`: 2 a 4 itens, cada um com `label` (o texto do botão, até 60
 * caracteres); `id` é opcional (o servidor numera `c1..c4`).
 *
 * C3 do parecer do PR #14 (decisão da Sage): **o clique envia o `label`**, e
 * não um `message` que o modelo escreveu. O visitante só vê o rótulo — então o
 * que ele envia é exatamente o que ele leu. Se o agente ainda mandar `message`,
 * o servidor **ignora** (não existe mais no contrato); instrução longa deixou de
 * caber num botão.
 *
 * Regra de ouro: opção inválida NÃO derruba o turno — o servidor descarta as
 * opções e entrega o texto. O visitante nunca perde a resposta por causa de um
 * botão mal formado.
 */

export interface AgentChoice {
  id: string;
  label: string;
}

export const CHOICE_LIMITS = {
  min: 2,
  max: 4,
  labelMax: 60,
  exampleMax: 160,
} as const;

/** Etiqueta HTML parecida com tag (`<b>`, `</b>`, `<img onerror=…>`) some. */
const TAGS = /<\/?[a-zA-Z][^>]*>/g;
/**
 * Controles, zero-width e marcas bidirecionais (C7 do parecer): `Sim\u202Enp`
 * pode enganar quem lê. Saem do texto — não viram letra escondida no botão.
 */
const CONTROLE_E_BIDI = /[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g;

/**
 * Limpa em vez de recusar (C5 do parecer): um rótulo legítimo com `<` ou `>`
 * ("Idade > 80") continua virando botão; só tag de verdade e caractere
 * invisível saem.
 */
function sanear(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  return value.replace(TAGS, ' ').replace(CONTROLE_E_BIDI, '').replace(/\s+/g, ' ').trim();
}

function textoLimpo(value: unknown, max: number): string | undefined {
  const limpo = sanear(value);
  if (!limpo || limpo.length > max) return undefined;
  return limpo;
}

/**
 * Valida `choices` do agente. Qualquer problema ⇒ `undefined` (o chamador segue
 * sem botões). Nunca lança. `message` é ignorado (C3).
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
    if (!label) return undefined;
    const idBase = typeof registro.id === 'string' ? registro.id.replace(/[^a-zA-Z0-9_-]/g, '') : '';
    const id = idBase.slice(0, 24) || `c${i + 1}`;
    saida.push({ id, label });
  }
  // rótulos repetidos confundem ("sim" e "sim") — descarta
  if (new Set(saida.map((c) => c.label.toLowerCase())).size !== saida.length) return undefined;
  // ids repetidos: o cliente usa o id como chave — renumera
  if (new Set(saida.map((c) => c.id)).size !== saida.length) saida.forEach((c, i) => { c.id = `c${i + 1}`; });
  return saida;
}

/** Exemplo discreto que guia quem está de luto: nunca é enviado. */
export function parseAgentExample(value: unknown): string | undefined {
  return textoLimpo(value, CHOICE_LIMITS.exampleMax);
}
