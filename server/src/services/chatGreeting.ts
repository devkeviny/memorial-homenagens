/**
 * Abertura do atendimento (SPEC 007, C1 — 29/dez/2026).
 *
 * O agente abre a conversa com uma saudação **pronta do servidor**: texto e
 * botões pré-definidos renderizados no primeiro paint (alvo < 500 ms, zero
 * dependência de LLM). A fala (áudio) é sempre a mesma coisa que o visitante
 * lê — e o chat nunca peça síntese de texto arbitrário.
 *
 * `**negrito**` é a marcação que o chat renderiza.
 */
export const CHAT_GREETING =
  'Olá. Meus sentimentos pela sua perda. Eu preparo com você a **vinheta narrada** da homenagem: ' +
  'recolho os dados da cerimônia, você confere tudo antes de gerar e eu cuido da **narração** e da **trilha**. ' +
  'As artes em imagem ficam na área de Postagens.';

/**
 * Botões da abertura (rótulos leigos obrigatórios — SPEC 007 RF1).
 * O clique envia o rótulo (C3 do parecer do PR #14): o visitante só vê e só
 * manda o que leu. Fora desta lista não existe botão na abertura.
 */
export const CHAT_CHOICES: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'vinheta', label: 'Criar a vinheta' },
  { id: 'acervo', label: 'Escolher uma música do acervo' },
  { id: 'musica', label: 'Tenho o nome de uma música' },
  { id: 'imagem', label: 'Quero uma imagem para postar' },
];

/** Rótulos leigos permitidos (SPEC 007 RF1), normalizados sem acento/caixa. */
const LABELS_LEIGOS = new Set(
  CHAT_CHOICES.map((choice) => normalizarRotulo(choice.label)),
);

/** Rótulos proibidos (jargão interno), inclusive variações por acento/caixa. */
const LABELS_PROIBIDOS = new Set(['comecar a homenagem']);

/** `Criar a vinheta` → `criar a vinheta` (minúsculas, sem acento). */
function normalizarRotulo(label: string): string {
  return label
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export interface AgentChoice {
  id: string;
  label: string;
}

/**
 * Trava de rótulos leigos (SPEC 007 RF1 + R1): os botões que o AGENTE manda
 * num turno passam pela mesma lista fechada. Fora da lista ⇒ o rótulo é
 * descartado; se nenhum sobrar, o turno segue SEM botões — nunca quebra.
 * Jargão interno ("Começar a homenagem") é barrado sempre.
 */
export function filtrarRotulosLeigos(choices: ReadonlyArray<AgentChoice>): AgentChoice[] {
  return choices.filter((choice) => {
    const rotulo = normalizarRotulo(choice.label);
    if (rotulo === '') return false;
    if (LABELS_PROIBIDOS.has(rotulo)) return false;
    return LABELS_LEIGOS.has(rotulo);
  });
}
