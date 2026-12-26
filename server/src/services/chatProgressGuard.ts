import type { CardData } from '../types.js';

/**
 * Guarda do progresso do atendimento (26/dez/2026, ajuste 1 do parecer do PR #17).
 *
 * O `state` do envelope vencedor era aplicado por cima do progresso salvo sem
 * guarda: um retry "rascunho" podia trocar `cidade: 'Salvador'` por
 * `'Rio de Janeiro'` sem o visitante pedir. Regra: **campo já preenchido só
 * muda se o visitante pediu correção nesse turno**. Quem leu a mensagem foi o
 * agente, então o sinal vem dele, no campo opcional `correct` do envelope
 * (lista de nomes de campo). Sem o sinal, o valor antigo prevalece.
 *
 * Nunca lançamos erro aqui: campo bloqueado é mantido e registrado. Nada de
 * conteúdo da conversa sai — só contagens e nomes da lista fechada de campos.
 */

export const PROGRESS_FIELDS = [
  'nome', 'nascimento', 'falecimento', 'cidade', 'velorio', 'sepultamento', 'mensagem',
  'voz', 'voice_profile_id', 'voice_revision', 'engine',
] as const;

export type ProgressField = (typeof PROGRESS_FIELDS)[number];

export interface ProgressGuardResult {
  /** Progresso final: campos novos entram, campos já preenchidos só mudam com `correct`. */
  readonly progress: Partial<CardData>;
  /** Campos que o agente tentou mudar e foram mantidos com o valor antigo. */
  readonly kept: readonly ProgressField[];
  /** Campos alterados porque o visitante pediu correção (`correct`). */
  readonly corrected: readonly ProgressField[];
}

/** Lista de campos de `correct`: só nomes da lista fechada; o resto é ignorado. */
export function parseCorrectField(raw: unknown): readonly ProgressField[] {
  if (!Array.isArray(raw)) return [];
  const out = new Set<ProgressField>();
  for (const item of raw) {
    if (typeof item === 'string' && (PROGRESS_FIELDS as readonly string[]).includes(item)) out.add(item as ProgressField);
  }
  return [...out];
}

function preenchido(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === 'string') return value.trim() !== '';
  return true;
}

function igual(a: unknown, b: unknown): boolean {
  if (typeof a === 'string' && typeof b === 'string') return a.trim() === b.trim();
  return a === b;
}

/**
 * Aplica o `state` do agente sobre o progresso salvo com a guarda.
 * - campo **vazio/ausente** no salvo → aceita o valor do agente;
 * - campo **já preenchido** → só aceita se estiver em `correct` (e aí o valor
 *   tem de ser válido pelo `accept`, senão o antigo fica);
 * - campo preenchido com o **mesmo** valor → não é mudança, não é registrado.
 */
export function applyStateWithGuard(
  previous: Partial<CardData>,
  state: Record<string, unknown>,
  correct: readonly ProgressField[],
  accept: (key: ProgressField, value: unknown) => boolean = () => true,
): ProgressGuardResult {
  const progress: Record<string, unknown> = { ...previous };
  const kept: ProgressField[] = [];
  const corrected: ProgressField[] = [];
  const pedido = new Set(correct);
  for (const [key, value] of Object.entries(state)) {
    if (!(PROGRESS_FIELDS as readonly string[]).includes(key)) continue;
    const field = key as ProgressField;
    const antigo = (previous as Record<string, unknown>)[field];
    const novoPreenchido = preenchido(value);
    if (!novoPreenchido) continue; // estado nunca apaga campo (mesmo antes da guarda)
    if (!preenchido(antigo)) {
      progress[field] = value;
      continue;
    }
    if (igual(antigo, value)) continue;
    if (pedido.has(field) && accept(field, value)) {
      progress[field] = value;
      corrected.push(field);
      continue;
    }
    kept.push(field);
  }
  return { progress: progress as Partial<CardData>, kept, corrected };
}
