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
  'nome', 'apelido', 'tipo_peca', 'nascimento', 'falecimento', 'cidade', 'velorio',
  'sepultamento', 'mensagem', 'voz', 'voice_profile_id', 'voice_revision', 'engine',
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

/**
 * Texto comparável (B3/N1 do parecer do PR #22): NFC, sem acento, minúsculas,
 * espaços colapsados e abreviaturas de endereço abertas — nos DOIS lados
 * ("São Paulo" no banco vs "Sao Paulo" na fala; "Av. Brasil" vs "Avenida
 * Brasil"). Visitantes digitam sem acento com frequência.
 */
const ABREVIATURAS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bav\.?\s/g, 'avenida '],
  [/\br\.?\s/g, 'rua '],
  [/\bdr\.?\s/g, 'doutor '],
  [/\bpr\.?\s/g, 'praca '],
  [/\bpe\.?\s/g, 'padre '],
  [/\bsta\.?\s/g, 'santa '],
];

function normalizar(s: string): string {
  const base = semAcento(s.normalize('NFC')).toLocaleLowerCase('pt-BR').replace(/[ºª°]/g, '').replace(/\s+/g, ' ').trim();
  let out = base;
  for (const [re, por] of ABREVIATURAS) out = out.replace(re, por);
  return out;
}

function citado(texto: string, valor: string): boolean {
  const alvo = normalizar(valor);
  if (!alvo) return false;
  return normalizar(texto).includes(alvo);
}

/** "15 de março de 1940", "15/03/1940", "15-03-1940" → o mesmo dia. */
const DATA_EXTENSO_RE =
  /\b(\d{1,2})(?:[ºª°])?\s+(?:de\s+)?(janeiro|fevereiro|mar[çc]o|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)\b(?:\s+(?:de\s+)?(\d{4}))?/gi;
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
  // ISO (1940-03-15): ano-mês-dia, para não ler "03-15" como 3/15.
  for (const m of texto.normalize('NFC').matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) {
    out.add(`${Number(m[3])}/${Number(m[2])}/${m[1]}`);
  }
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
 * Campos com valor NOVO proposto pelo agente que o visitante de fato pediu
 * neste turno (correção FALADA) — 3ª porta do guard, B1/B2/B3 do parecer do
 * PR #22. Compara com a mensagem do visitante, nunca com o valor gravado.
 *
 * Regra (o parecer do PR #22 mostrou que "valor novo na fala" sozinho trocava
 * campo certo e que marca em qualquer lugar da oração desarmava o antigo):
 * 1. o valor novo tem de estar na fala, e — em `velorio`/`sepultamento` —
 *    como TEXTO (o local), não só pela data: as duas cerimônias caem no mesmo
 *    dia (B1);
 * 2. perto do valor novo tem de haver sinal de correção: marca de correção na
 *    mesma frase (até ~6 palavras antes), o rótulo do campo ("a cidade é…",
 *    "ele nasceu em…"), ou o antigo negado na mesma frase (B2);
 * 3. o antigo citado AFIRMADO na fala barra ("morou em Sorocaba", mesmo com a
 *    marca em outra cláusula) — citado junto da negação não barra.
 * Acentos, abreviaturas e datas são normalizados nos dois lados (B3/N1).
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
    const ehCerimonia = field === 'velorio' || field === 'sepultamento';
    if (!mencionado(mensagem, novo, ehCerimonia)) continue;
    if (!pedidoDeCorrecao(mensagem, field, antigo, novo)) continue;
    if (antigoAfirmando(mensagem, antigo, ehCerimonia)) continue;
    out.push(field);
  }
  return out;
}

/**
 * "não", "na verdade", "corrig…", "muda…", "atualize…": marca de correção ou
 * negação. "melhor" e "nunca" sobre outro assunto não entram.
 */
const MARCA_CORRECAO_RE =
  /\b(n[aã]o|nunca|em\s+vez\s+de|esque[cç]a\w*|err\w*|corrig\w*|retific\w*|troq\w*|mud\w*|atualiz\w*|corret[oa]|na\s+verdade|na\s+real|quis\s+dizer|queria\s+dizer)\b/i;

/** Negação propriamente dita (para "antigo negado" acionar a porta). */
const NEGACAO_RE = /\b(n[aã]o|nunca|em\s+vez\s+de)\b/i;

/** Como o visitante nomeia cada campo ao corrigir ("a cidade é…", "ele nasceu em…"). */
const ROTULO_CAMPO: Readonly<Record<string, RegExp>> = {
  nome: /\b(nome|chamava|chamad[oa]|homenagead[oa])\b/i,
  nascimento: /\b(nasceu|nascia|nascimento|nascid[oa])\b/i,
  falecimento: /\b(faleceu|falecimento|morreu|morte|falecid[oa])\b/i,
  cidade: /\b(cidade|natural\s+de)\b/i,
  velorio: /\b(vel[óo]rio|vel\w*|capela|c[âa]mara\s+ardente)\b/i,
  sepultamento: /\b(sepult\w*|enterro|enterr\w*|cemit[ée]rio)\b/i,
};

/** Fronteira de FRASE (vírgula NÃO corta): marca e valor precisam estar na mesma frase. */
const FRASE_RE = /[.!?;\n]/g;

/** Corte dentro da frase: conjunção adversativa/causal — a marca não atravessa. */
const CORTE_CLAUSULA_RE = /\b(?:mas|por[ée]m|contudo|todavia|entretanto|porque|enquanto|quando)\b|[.!?;:,\n]/gi;

/** Janela (em palavras) antes do valor novo onde a marca ou o rótulo valem. */
const JANELA_PALAVRAS = 6;

/** Início da cláusula que contém `fim`: depois da última frase ou conjunção de corte. */
function inicioDaClausula(texto: string, fim: number): number {
  let inicio = 0;
  for (const m of texto.slice(0, fim).matchAll(CORTE_CLAUSULA_RE)) inicio = (m.index ?? 0) + m[0].length;
  return inicio;
}

/** Início da frase que contém a posição `fim`. */
function inicioDaFrase(texto: string, fim: number): number {
  let inicio = 0;
  for (const m of texto.slice(0, fim).matchAll(FRASE_RE)) inicio = (m.index ?? 0) + m[0].length;
  return inicio;
}

/** Fim da frase que começa em `inicio`. */
function fimDaFrase(texto: string, inicio: number): number {
  const m = new RegExp(FRASE_RE.source).exec(texto.slice(inicio));
  return m ? inicio + m.index : texto.length;
}

/** Escapa texto para uso literal em RegExp. */
function escapeRegExp(texto: string): string {
  return texto.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** As últimas `n` palavras de um trecho (parênteses de contexto). */
function janelaAntes(trecho: string, n = JANELA_PALAVRAS): string {
  const palavras = trecho.trimEnd().split(/\s+/);
  return palavras.slice(Math.max(0, palavras.length - n)).join(' ');
}

/** Posições (no texto normalizado) em que o valor está citado — texto ou data. */
function posicoesDe(textoNormalizado: string, valor: string, soTexto = false): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const alvo = normalizar(valor);
  if (alvo) {
    let from = 0;
    for (;;) {
      const i = textoNormalizado.indexOf(alvo, from);
      if (i < 0) break;
      out.push([i, i + alvo.length]);
      from = i + alvo.length;
    }
  }
  if (out.length > 0 || soTexto) return out;
  const dataAlvo = datasCitadas(valor).values().next().value;
  if (dataAlvo === undefined) return out;
  // ISO (1940-06-22): ano-mês-dia.
  for (const m of textoNormalizado.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) {
    if (`${Number(m[3])}/${Number(m[2])}/${m[1]}` === dataAlvo) out.push([m.index, m.index + m[0].length]);
  }
  for (const m of textoNormalizado.matchAll(/\b(\d{1,2})\s*[\/-]\s*(\d{1,2})(?:\s*[\/-]\s*(\d{2,4}))?/g)) {
    if (comAno(Number(m[1]), Number(m[2]), m[3]) === dataAlvo) out.push([m.index, m.index + m[0].length]);
  }
  for (const re of [DATA_EXTENSO_RE, DIA_EXTENSO_RE]) {
    for (const m of textoNormalizado.matchAll(re)) {
      const dia = /^\d+$/.test(m[1]) ? Number(m[1]) : DIAS_EXTENSO[m[1]];
      const mes = MESES.indexOf(m[2]) + 1;
      if (!dia || mes === 0) continue;
      if (comAno(dia, mes, m[3]) === dataAlvo) out.push([m.index, m.index + m[0].length]);
    }
  }
  return out;
}

/**
 * A fala pede a correção do campo (B2 do parecer do PR #22)? Sim quando, na
 * cláusula do valor NOVO (frase cortada em ",", "mas", "porque"…):
 * - há marca de correção na janela de ~6 palavras antes dele ("na verdade a
 *   cidade é | Campinas", "Muda a cidade para | Recife");
 * - ou o campo está nomeado antes dele ("a cidade é | Niterói", "ele nasceu
 *   em | 15/03/1940", "O velório será na | Capela do Planalto…");
 * - ou o valor antigo está NEGADO junto do novo ("não é Sorocaba, é | Campinas"
 *   ou "| Campinas, não Sorocaba").
 * "na real ele morava em Sorocaba mas trabalhava em | Campinas": a cláusula do
 * novo é "trabalhava em Campinas" — sem marca, sem rótulo de cidade e sem
 * negação; não é correção.
 */
function pedidoDeCorrecao(mensagem: string, field: string, antigo: string, novo: string): boolean {
  const texto = normalizar(mensagem);
  const alvoAntigo = normalizar(antigo);
  const rotulo = ROTULO_CAMPO[field];
  for (const [i, fimNovo] of posicoesDe(texto, novo)) {
    const clausula = texto.slice(inicioDaClausula(texto, i), i);
    const janela = janelaAntes(clausula);
    if (MARCA_CORRECAO_RE.test(janela)) return true;
    if (rotulo && rotulo.test(janela)) return true;
    if (alvoAntigo) {
      // "não é Sorocaba, é Campinas": a negação tem de estar colada no antigo
      // (até 3 palavras antes) — "não sei o horário, mas … Sorocaba" não nega
      // a cidade (B2).
      const fraseIni = inicioDaFrase(texto, i);
      const frase = texto.slice(fraseIni, fimDaFrase(texto, fraseIni));
      for (const m of frase.matchAll(new RegExp(escapeRegExp(alvoAntigo), 'g'))) {
        const antesDoAntigo = janelaAntes(frase.slice(0, m.index ?? 0), 3);
        if (NEGACAO_RE.test(antesDoAntigo)) return true;
      }
    }
  }
  return false;
}

/**
 * O texto cita o valor antigo AFIRMANDO-o: aparece sem negação/marca ao lado.
 * "na real ele morava em Sorocaba mas trabalhava em Campinas" tem "na real" em
 * outra cláusula — Sorocaba está afirmado, e barra (B2).
 */
function antigoAfirmando(mensagem: string, antigo: string, soTexto = false): boolean {
  const texto = normalizar(mensagem);
  for (const [i] of posicoesDe(texto, antigo, soTexto)) {
    const clausula = texto.slice(inicioDaClausula(texto, i), i);
    if (!MARCA_CORRECAO_RE.test(janelaAntes(clausula, 10))) return true;
  }
  return false;
}

/** O texto do visitante menciona o valor: texto, ou data (exceto cerimônia). */
function mencionado(mensagem: string, valor: string, soTexto = false): boolean {
  return citado(mensagem, valor) || (!soTexto && dataCitada(mensagem, valor));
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
