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

/**
 * Por que um sinal de correção caiu fora — rótulos fechados, nunca o valor:
 * `nao_lista` (o `correct` veio e não é lista) ou `nome_desconhecido` (lista
 * com entrada fora da lista fechada de campos).
 */
export type CorrectDropReason = 'nao_lista' | 'nome_desconhecido';

export interface CorrectSignal {
  /** Campos que passaram na validação (lista fechada, sem repetição). */
  readonly fields: readonly ProgressField[];
  /** Houve sinal de correção que não passou na validação (total ou parcial). */
  readonly dropped: boolean;
  readonly reason?: CorrectDropReason;
}

/**
 * Lê o `correct` do envelope separando o que vale do que cai fora (26/dez/2026,
 * ressalva do parecer do PR #20).
 *
 * Antes o descarte era silencioso: o agente mandava `correct` malformado, o
 * valor antigo continuava valendo e o `reply` dizia "Corrigi". Agora quem
 * chama fica sabendo que algo caiu (`dropped`) e por quê (`reason`) — para
 * registrar sem o valor e avisar o visitante.
 *
 * - ausente (`undefined`) → sem sinal de correção: `{ fields: [], dropped: false }`;
 * - presente e fora do contrato (string, número, objeto, `null`) → `nao_lista`;
 * - lista com qualquer entrada fora da lista fechada → `nome_desconhecido`
 *   (as entradas válidas continuam valendo);
 * - lista vazia → contrato válido, nada a corrigir e nada descartado.
 */
export function parseCorrectSignal(raw: unknown): CorrectSignal {
  if (raw === undefined) return { fields: [], dropped: false };
  if (!Array.isArray(raw)) return { fields: [], dropped: true, reason: 'nao_lista' };
  const out = new Set<ProgressField>();
  let dropped = false;
  for (const item of raw) {
    if (typeof item === 'string' && (PROGRESS_FIELDS as readonly string[]).includes(item)) out.add(item as ProgressField);
    else dropped = true;
  }
  const fields = [...out];
  return dropped ? { fields, dropped: true, reason: 'nome_desconhecido' } : { fields, dropped: false };
}

/** Só os campos válidos de `correct` (lista fechada); o resto é ignorado. */
export function parseCorrectField(raw: unknown): readonly ProgressField[] {
  return parseCorrectSignal(raw).fields;
}

/**
 * Correção FALADA pelo visitante (26/dez/2026, achado da prova em produção
 * depois do PR #21).
 *
 * O sinal `correct` depende do agente — e em produção ele nunca veio: o
 * contrato do perfil não o documenta e o visitante leu "Fica registrado: de
 * **Campinas**" com `Sorocaba` no card. Quem pediu a correção foi o
 * VISITANTE; a mensagem dele é a prova. Regra: o `state` do agente propõe
 * valor NOVO para um campo já preenchido, e a mensagem do visitante contém
 * esse valor novo. O valor antigo citado só barra quando AFIRMADO ("morou em
 * Sorocaba"); negado ("não é Sorocaba, é Campinas") é a própria correção.
 *
 * Só campos cujo valor o visitante escreve por extenso: `mensagem` fica de
 * fora (texto longo que o agente reformula) e voz não é texto do visitante.
 * Em `velorio`/`sepultamento` a regra convive com o guard de datas, que só
 * decide o ANO — trocar o dia ou o local é correção como outra qualquer.
 */
const FALADOS_PELO_VISITANTE = [
  'nome', 'cidade', 'nascimento', 'falecimento', 'velorio', 'sepultamento',
] as const;

function citado(texto: string, valor: string): boolean {
  const normalizado = (s: string) => s.normalize('NFC').toLocaleLowerCase('pt-BR').replace(/\s+/g, ' ').trim();
  const alvo = normalizado(valor);
  if (!alvo) return false;
  return normalizado(texto).includes(alvo);
}

/** "15 de março de 1940", "15/03/1940", "15-03-1940" → o mesmo dia. */
const DATA_EXTENSO_RE =
  /\b(\d{1,2})\s+(?:de\s+)?(janeiro|fevereiro|mar[çc]o|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)\b(?:\s+(?:de\s+)?(\d{4}))?/gi;
const MESES = ['janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

/** Dia por extenso ("quinze de março", "vinte e um de janeiro", "primeiro de maio"). */
const DIAS_EXTENSO: Readonly<Record<string, number>> = {
  primeiro: 1, um: 1, dois: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9, dez: 10,
  onze: 11, doze: 12, treze: 13, catorze: 14, quinze: 15, dezesseis: 16, dezessete: 17, dezoito: 18,
  dezenove: 19, vinte: 20, 'vinte e um': 21, 'vinte e dois': 22, 'vinte e tres': 23, 'vinte e quatro': 24,
  'vinte e cinco': 25, 'vinte e seis': 26, 'vinte e sete': 27, 'vinte e oito': 28, 'vinte e nove': 29,
  trinta: 30, 'trinta e um': 31,
};
const DIA_EXTENSO_RE = new RegExp(
  `\\b(${Object.keys(DIAS_EXTENSO).sort((a, b) => b.length - a.length).join('|')})\\s+de\\s+(${MESES.join('|')})\\b(?:\\s+de\\s+(\\d{4}))?`,
  'gi',
);

/** Remove acentos para comparar com as listas sem acento. */
function semAcento(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ç/g, 'c');
}

/** Ano com 2 dígitos lido de "15/03/40" vira século atual, como no guard de datas. */
function comAno(dia: number, mes: number, ano?: string): string {
  if (!ano) return `${dia}/${mes}`;
  return `${dia}/${mes}/${ano.length === 2 ? `20${ano}` : ano}`;
}

/** Datas (dia/mês[/ano]) que o texto cita, em qualquer grafia. */
function datasCitadas(texto: string): Set<string> {
  const out = new Set<string>();
  for (const m of texto.normalize('NFC').matchAll(/\b(\d{1,2})\s*[\/-]\s*(\d{1,2})(?:\s*[\/-]\s*(\d{2,4}))?/g)) {
    out.add(comAno(Number(m[1]), Number(m[2]), m[3]));
  }
  const minusculo = semAcento(texto.normalize('NFC').toLowerCase());
  for (const m of minusculo.matchAll(DATA_EXTENSO_RE)) {
    const mes = MESES.indexOf(m[2]) + 1;
    if (mes === 0) continue;
    out.add(comAno(Number(m[1]), mes, m[3]));
  }
  for (const m of minusculo.matchAll(DIA_EXTENSO_RE)) {
    const dia = DIAS_EXTENSO[m[1]];
    const mes = MESES.indexOf(m[2]) + 1;
    if (!dia || mes === 0) continue;
    out.add(comAno(dia, mes, m[3]));
  }
  return out;
}

/** O texto cita a data `valor` (DD/MM/AAAA gravado) — por extenso ou em dígitos? */
function dataCitada(texto: string, valor: string): boolean {
  const alvo = datasCitadas(valor).values().next().value;
  if (alvo === undefined) return false;
  return datasCitadas(texto).has(alvo);
}

/**
 * Campos cujo valor NOVO o agente propôs e o visitante de fato disse neste
 * turno (correção falada). Compara com a mensagem do visitante, nunca com o
 * valor gravado — o banco não é prova de si mesmo.
 */
export function camposCorrigidosNaFala(
  anterior: Partial<CardData>,
  proposto: Record<string, unknown>,
  mensagem: string,
): ProgressField[] {
  const out: ProgressField[] = [];
  for (const field of FALADOS_PELO_VISITANTE) {
    const antigo = (anterior as Record<string, unknown>)[field];
    const novo = proposto[field];
    if (typeof antigo !== 'string' || typeof novo !== 'string') continue;
    if (antigo.trim() === '' || novo.trim() === '') continue;
    if (igual(antigo, novo)) continue;
    // O valor novo tem de estar na fala do visitante. O antigo pode aparecer
    // desde que NEGADO ("não é Sorocaba, é Campinas"): aí é correção, não
    // conferência. Antigo afirmado sem negação ("morou em Sorocaba") barra.
    if (!mencionado(mensagem, novo)) continue;
    if (antigoAfirmando(mensagem, antigo)) continue;
    out.push(field);
  }
  return out;
}

/**
 * "não é X", "não era X", "em vez de X", "esquece X", "na verdade", "corrig…":
 * marca de correção/negação antes do valor, na mesma oração.
 */
const MARCA_CORRECAO_RE =
  /\b(n[aã]o|nunca|em\s+vez\s+de|esque[cç]a\w*|erramos|corrig\w*|retific\w*|troq\w*|na\s+verdade|na\s+real|melhor|quis\s+dizer|queria\s+dizer)\b/i;

/**
 * O texto cita o valor antigo AFIRMANDO-o: aparece numa oração sem marca de
 * correção/negação antes dele. Citado junto da marca ("não é Sorocaba, é
 * Campinas") é negação — não barra a correção.
 */
function antigoAfirmando(mensagem: string, antigo: string): boolean {
  const texto = mensagem.normalize('NFC').toLocaleLowerCase('pt-BR');
  const alvo = antigo.normalize('NFC').toLocaleLowerCase('pt-BR').trim();
  if (!alvo) return false;
  for (const oracao of texto.split(/[.!?;\n]/)) {
    let from = 0;
    for (;;) {
      const i = oracao.indexOf(alvo, from);
      if (i < 0) break;
      if (!MARCA_CORRECAO_RE.test(oracao.slice(0, i))) return true;
      from = i + alvo.length;
    }
  }
  return false;
}

/** O texto do visitante menciona o valor gravado do campo (texto ou data). */
function mencionado(mensagem: string, valor: string): boolean {
  return citado(mensagem, valor) || dataCitada(mensagem, valor);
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
 * - campo **já preenchido** → só aceita se estiver em `correct` (o valor já
 *   foi validado antes, no AtendimentoService);
 * - campo preenchido com o **mesmo** valor → não é mudança, não é registrado.
 */
export function applyStateWithGuard(
  previous: Partial<CardData>,
  state: Record<string, unknown>,
  correct: readonly ProgressField[],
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
    if (pedido.has(field)) {
      progress[field] = value;
      corrected.push(field);
      continue;
    }
    kept.push(field);
  }
  return { progress: progress as Partial<CardData>, kept, corrected };
}
