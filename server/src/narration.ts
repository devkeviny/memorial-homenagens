/**
 * Roteiro da vinheta — modelo editorial da skill
 * `skill-vinhetas-nota-falecimento` v2.0.0 (§6 "Estrutura narrativa padrão").
 * Cópia rastreável: `docs/skill-vinhetas-nota-falecimento.md`.
 *
 * Ordem e fórmulas dos 9 blocos (o texto segue a skill, não uma adaptação
 * livre — ordem do Kevinny, 25/dez/2026):
 *  1. "Nota de falecimento."
 *  2. "É com profundo pesar que comunicamos o falecimento de {NOME},
 *      conhecido carinhosamente como {APELIDO}, ocorrido {DATA} [, em CIDADE]."
 *  3. "{NOME [ou NOME + APELIDO]} parte aos {IDADE POR EXTENSO} anos de idade,
 *      deixando saudades entre familiares e amigos."
 *  4. "O velório de {NOME} está sendo realizado|será realizado {LOCAL, DATA,
 *      HORÁRIO}."
 *  5. "O sepultamento será realizado {HOJE|AMANHÃ|NO DIA DATA}, às {HORA POR
 *      EXTENSO}, no {LOCAL}."
 *  6. "Parentes e amigos convidam a todos para participarem deste momento de
 *      despedida, prestando suas últimas homenagens."
 *  7. "{HOMENAGEM OU VERSÍCULO}" (mensagem da família, verbatim).
 *  8. "Que Deus, em sua infinita bondade, conceda o descanso eterno e conforte
 *      o coração de todos os familiares e amigos."
 *  9. "Acabamos de comunicar o falecimento de {NOME}, {APELIDO, SE ÚTIL}."
 *
 * Regras que valem junto:
 * - a data de nascimento NUNCA é narrada: só serve para calcular a idade na
 *   data do falecimento (ano a ano, subtraindo 1 se o aniversário ainda não
 *   tinha ocorrido);
 * - tempos verbais seguem o estado real do evento (velório no mesmo dia do
 *   falecimento → "está sendo realizado"; caso contrário → "será realizado");
 * - datas relativas ("hoje", "amanhã", "daqui a pouco") só aparecem quando
 *   vieram do próprio dado; sem data de transmissão informada, a data vai
 *   absoluta ("no dia 22 de dezembro de dois mil e vinte e seis");
 * - bloco sem dado é OMITIDO; nunca se inventa dado (parentesco, endereço,
 *   capela, causa, circunstância).
 */

/** Versão do roteiro. Entra no hash do card e na migração do `data_version`. */
export const NARRATION_VERSION = 3;

export const ABERTURA = 'Nota de falecimento.';
export const CONVITE =
  'Parentes e amigos convidam a todos para participarem deste momento de despedida, prestando suas últimas homenagens.';
export const CONFORTO =
  'Que Deus, em sua infinita bondade, conceda o descanso eterno e conforte o coração de todos os familiares e amigos.';

export interface NarrationInput {
  nome?: string;
  apelido?: string;
  nascimento?: string;
  /** Idade direta (quando o card não tem nascimento). Só o número. */
  idade?: string;
  falecimento?: string;
  cidade?: string;
  velorio?: string;
  sepultamento?: string;
  mensagem?: string;
  /** Tipo de peça: 'nota' (padrão), 'aviso_horario' ou 'aviso_sepultamento'. */
  tipo_peca?: 'nota' | 'aviso_horario' | 'aviso_sepultamento';
}

const UNIDADES = ['zero', 'um', 'dois', 'três', 'quatro', 'cinco', 'seis', 'sete', 'oito', 'nove'];
const DEZ_A_DEZENOVE = ['dez', 'onze', 'doze', 'treze', 'quatorze', 'quinze', 'dezesseis', 'dezessete', 'dezoito', 'dezenove'];
const DEZENAS = ['', '', 'vinte', 'trinta', 'quarenta', 'cinquenta', 'sessenta', 'setenta', 'oitenta', 'noventa'];
const CENTENAS = ['', 'cento', 'duzentos', 'trezentos', 'quatrocentos', 'quinhentos', 'seiscentos', 'setecentos', 'oitocentos', 'novecentos'];
const MESES = [
  'janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho',
  'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro',
];

function ate999(n: number): string {
  if (n === 100) return 'cem';
  const centena = Math.floor(n / 100);
  const resto = n % 100;
  const partes: string[] = [];
  if (centena > 0) partes.push(CENTENAS[centena]!);
  if (resto > 0) {
    if (resto < 10) partes.push(UNIDADES[resto]!);
    else if (resto < 20) partes.push(DEZ_A_DEZENOVE[resto - 10]!);
    else {
      const dezena = Math.floor(resto / 10);
      const unidade = resto % 10;
      partes.push(unidade > 0 ? `${DEZENAS[dezena]} e ${UNIDADES[unidade]}` : DEZENAS[dezena]!);
    }
  }
  return partes.join(' e ');
}

/** Número cardinal por extenso (0..9999) — idade e anos. */
export function numeroPorExtenso(value: number): string {
  if (!Number.isInteger(value) || value < 0) return '';
  if (value === 0) return 'zero';
  if (value < 1000) return ate999(value);
  const milhar = Math.floor(value / 1000);
  const resto = value % 1000;
  const milParte = milhar === 1 ? 'mil' : `${ate999(milhar)} mil`;
  if (resto === 0) return milParte;
  // "dois mil e cinco" / "dois mil e vinte e seis" / "mil novecentos e quarenta e sete"
  return resto < 100 ? `${milParte} e ${ate999(resto)}` : `${milParte} ${ate999(resto)}`;
}

export interface CalendarDate {
  day: number;
  month: number;
  year?: number;
}

const DATE_RE = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?$/;

/** Aceita "20/12/2026", "21/12" e "9/1/2026"; devolve null para data inválida. */
export function parseDate(value: string | undefined): CalendarDate | null {
  if (typeof value !== 'string') return null;
  const match = DATE_RE.exec(value.trim());
  if (!match) return null;
  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = match[3] === undefined ? undefined : Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (year !== undefined) {
    // Calendário de verdade: 31/02 não existe (senão a idade sairia de data falsa).
    const probe = new Date(Date.UTC(year, month - 1, day));
    if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) {
      return null;
    }
  } else if ((month === 2 && day > 29) || ([4, 6, 9, 11].includes(month) && day > 30)) {
    return null;
  }
  return year === undefined ? { day, month } : { day, month, year };
}

/** Data por extenso: "20/12/2026" → "vinte de dezembro de dois mil e vinte e seis". */
export function dataExtenso(date: CalendarDate): string {
  const dia = date.day === 1 ? 'primeiro' : numeroPorExtenso(date.day);
  const mes = MESES[date.month - 1]!;
  return date.year === undefined ? `${dia} de ${mes}` : `${dia} de ${mes} de ${numeroPorExtenso(date.year)}`;
}

export function dataPorExtenso(value: string | undefined): string {
  const parsed = parseDate(value);
  return parsed ? dataExtenso(parsed) : '';
}

/**
 * Idade na data do falecimento: ano a ano, subtraindo 1 quando o aniversário
 * ainda não tinha ocorrido naquele ano. Sem nascimento ou falecimento válidos
 * (ou nascimento depois do falecimento) devolve `null` — nunca chuta.
 */
export function idadeNaData(nascimento: string | undefined, falecimento: string | undefined): number | null {
  const born = parseDate(nascimento);
  const died = parseDate(falecimento);
  if (!born || !died) return null;
  // Sem ano (ex.: "20/12") não há como calcular idade sem chutar: devolve null.
  if (born.year === undefined || died.year === undefined) return null;
  const diedYear = died.year;
  const bornYear = born.year;
  let idade = diedYear - bornYear;
  if (died.month < born.month || (died.month === born.month && died.day < born.day)) idade -= 1;
  return idade >= 0 ? idade : null;
}

function periodoDoDia(hours: number): string {
  if (hours < 12) return 'da manhã';
  if (hours < 18) return 'da tarde';
  return 'da noite';
}

/** Horário falado: 9h → "nove horas da manhã"; 16h30 → "dezesseis horas e trinta minutos da tarde". */
export function horaPorExtenso(hours: number, minutes = 0): string {
  if (!Number.isInteger(hours) || hours < 0 || hours > 23) return '';
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 59) return '';
  const horaTexto = hours === 1 ? 'uma hora' : `${numeroPorExtenso(hours)} horas`;
  const base = minutes === 0
    ? horaTexto
    : `${horaTexto} e ${minutes === 1 ? 'um minuto' : `${numeroPorExtenso(minutes)} minutos`}`;
  return `${base} ${periodoDoDia(hours)}`;
}

interface ParsedWhen {
  date?: CalendarDate;
  relative?: string;
  from?: { hours: number; minutes: number };
  to?: { hours: number; minutes: number };
  local: string;
}

const RELATIVE_RE = /(?<![\p{L}])(hoje|amanhã|amanha|daqui a pouco|neste momento|agora)(?![\p{L}])/iu;
const FRAGMENT_MARK = '\u0000';
const PREPOSITION_RE = /^(?:na|no|nas|nos|em|ao|à|aos|das|do|da)(?![\p{L}])/iu;

// Palavras de ligação que sobram nas pontas do local ("... dia", "das", "às").
// `\b` do JS é ASCII e não pega "às" (à não é word char) — daí o lookaround
// unicode em vez de fronteira de palavra.
const EDGE_START = /^(?:(?:dia|das|da|de|do|às|as|no|na|em|e|a partir das|começando às|com início às|horas?)(?![\p{L}])[\s,]*)+/iu;
const EDGE_END = /(?:[\s,]+(?:dia|das|da|de|do|às|as|no|na|em|e|horas?)(?![\p{L}]))+[\s,.]*$/iu;

function cleanFragment(value: string): string {
  let text = value.replace(/\s+/g, ' ').trim();
  text = text.replace(/^[\s,.\-–—]+/, '').replace(/[\s,.\-–—]+$/, '');
  text = text.replace(EDGE_START, '').replace(EDGE_END, '');
  return text.replace(/^[\s,.\-–—]+/, '').replace(/[\s,.\-–—]+$/, '').trim();
}

/**
 * Lê um campo livre de cerimônia ("Capela do Planalto dia 21/12 das 8h às
 * 18h", "22/12/2026 às 9h no Cemitério Parque da Paz") e separa data, horas e
 * local. Texto que não casa com nada volta inteiro em `local` — quem chama
 * decide se usa como veio.
 */
export function parseWhen(value: string | undefined): ParsedWhen {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return { local: '' };
  const result: ParsedWhen = { local: '' };

  let rest = raw.replace(/\s*[•|]\s*/g, ', ');

  const relative = RELATIVE_RE.exec(rest);
  if (relative) {
    const token = relative[1]!.toLowerCase();
    result.relative = token === 'amanha' ? 'amanhã' : token;
    rest = rest.replace(relative[0], FRAGMENT_MARK);
  }

  const dateMatch = /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?\b/.exec(rest);
  if (dateMatch) {
    const parsed = parseDate(dateMatch[0]);
    if (parsed) {
      result.date = parsed;
      rest = rest.replace(dateMatch[0], FRAGMENT_MARK);
    }
  }

  const times: Array<{ hours: number; minutes: number }> = [];
  const takeTime = (hours: string, minutes?: string): string => {
    const h = Number(hours);
    const m = minutes === undefined || minutes === '' ? 0 : Number(minutes);
    if (Number.isInteger(h) && h >= 0 && h <= 23 && Number.isInteger(m) && m >= 0 && m <= 59) {
      times.push({ hours: h, minutes: m });
    }
    return FRAGMENT_MARK;
  };
  rest = rest.replace(/\b(\d{1,2})\s*[hH]\s*(\d{2})\b/g, (_w, h: string, m: string) => takeTime(h, m));
  rest = rest.replace(/\b(\d{1,2})\s*[hH]\b/g, (_w, h: string) => takeTime(h));
  rest = rest.replace(/\b(\d{1,2}):(\d{2})\b/g, (_w, h: string, m: string) => takeTime(h, m));
  rest = rest.replace(/\b(\d{1,2})\s*horas?\b/gi, (_w, h: string) => takeTime(h));
  if (times.length >= 1) result.from = times[0];
  if (times.length >= 2) result.to = times[1];

  result.local = rest
    .split(FRAGMENT_MARK)
    .map(cleanFragment)
    .filter(fragment => fragment !== '')
    .join(', ');
  return result;
}

/** Deixa horários/datas falados por extenso e troca separadores visuais. */
export function textoFalado(value: string | undefined): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\s*[•|]\s*(?=\d)/g, ', às ')
    .replace(/\s*[•|]\s*/g, ', ')
    .replace(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?\b/g, (whole, d: string, mo: string, y?: string) => (
      dataPorExtenso(`${d}/${mo}${y ? `/${y}` : ''}`) || whole
    ))
    .replace(/\b(\d{1,2})\s*[hH]\s*(\d{2})\b/g, (whole, h: string, m: string) => horaPorExtenso(Number(h), Number(m)) || whole)
    .replace(/\b(\d{1,2})\s*[hH]\b/g, (whole, h: string) => horaPorExtenso(Number(h), 0) || whole)
    .replace(/\b(\d{1,2}):(\d{2})\b/g, (whole, h: string, m: string) => horaPorExtenso(Number(h), Number(m)) || whole)
    .replace(/\s+/g, ' ')
    .replace(/\s+,/g, ',')
    .replace(/,\s*,/g, ', ')
    .trim();
}

function comArtigo(local: string): string {
  if (!local) return '';
  if (PREPOSITION_RE.test(local)) return local;
  const first = local.split(/\s+/)[0] ?? '';
  if (/a$/i.test(first)) return `na ${local}`;
  if (/o$/i.test(first)) return `no ${local}`;
  if (/ão$/i.test(first) || /[lr sz]$/i.test(first)) return `no ${local}`;
  return `em ${local}`;
}

function limpar(value: string | undefined): string {
  return typeof value === 'string' ? value.trim() : '';
}

function faixaHorario(
  from: { hours: number; minutes: number } | undefined,
  to: { hours: number; minutes: number } | undefined,
): string {
  if (!from) return '';
  if (!to) return `às ${horaPorExtenso(from.hours, from.minutes)}`;
  const mesmoPeriodo = periodoDoDia(from.hours) === periodoDoDia(to.hours);
  const inicio = horaPorExtenso(from.hours, from.minutes);
  const fim = numeroPorExtenso(to.hours) + ' horas'
    + (to.minutes > 0 ? ` e ${to.minutes === 1 ? 'um minuto' : `${numeroPorExtenso(to.minutes)} minutos`}` : '')
    + (mesmoPeriodo ? '' : ` ${periodoDoDia(to.hours)}`);
  return `das ${inicio} às ${fim}`;
}

function mesmoDia(a: CalendarDate | undefined, b: CalendarDate | undefined): boolean {
  if (!a || !b) return false;
  if (a.day !== b.day || a.month !== b.month) return false;
  if (a.year !== undefined && b.year !== undefined) return a.year === b.year;
  return true;
}

/** Bloco 2 — comunicação do falecimento (apelido, data e cidade). */
function blocoComunicacao(nome: string, apelido: string, falecimento: string, cidade: string): string {
  const apelidoParte = apelido ? `, conhecido carinhosamente como ${apelido}` : '';
  const when = parseWhen(falecimento);
  let quando = '';
  if (when.date) {
    quando = ` em ${dataExtenso(when.date)}`;
    if (when.from) quando += `, ${horaPorExtenso(when.from.hours, when.from.minutes)}`;
  } else if (falecimento) {
    // Campo livre sem data reconhecível: usa como veio, sem inventar.
    const texto = textoFalado(falecimento);
    quando = texto ? ` em ${texto}` : '';
  }
  const local = cidade ? `, em ${cidade}` : '';
  return `É com profundo pesar que comunicamos o falecimento de ${nome}${apelidoParte}, ocorrido${quando}${local}.`
    .replace(/,\s*,/g, ',')
    .replace(/,\s*\./g, '.')
    .replace(/\s+/g, ' ');
}

/** Bloco 3 — nome (+ apelido) com a idade calculada na data do falecimento. */
function blocoIdade(nome: string, apelido: string, idade: number | null): string {
  if (idade === null) return '';
  const referencia = apelido ? `${nome}, ${apelido}` : nome;
  return `${referencia} parte aos ${numeroPorExtenso(idade)} anos de idade, deixando saudades entre familiares e amigos.`;
}

/** Bloco 4 — velório: o verbo segue o estado real do evento. */
/** O campo diz, em linguagem natural, que a cerimônia NÃO vai existir? */
const CERIMONIA_AUSENTE_RE = /n(?:ã|a)o haver(?:á|a)|sem (?:vel(?:ó|o)rio|sepultamento)|n(?:ã|a)o h(?:á|a)|cancelad/i;

function blocoVelorio(nome: string, velorio: string, falecimento: string): string {
  if (CERIMONIA_AUSENTE_RE.test(velorio)) return '';
  const when = parseWhen(velorio);
  const continuo = Boolean(when.relative && /hoje|agora|neste momento/.test(when.relative));
  const verbo = continuo || mesmoDia(when.date, parseWhen(falecimento).date)
    ? 'está sendo realizado'
    : 'será realizado';
  const dono = nome ? ` de ${nome}` : '';

  const partes: string[] = [];
  if (when.local) partes.push(comArtigo(when.local));
  if (when.relative) partes.push(when.relative);
  else if (when.date) partes.push(`no dia ${dataExtenso(when.date)}`);
  const horario = faixaHorario(when.from, when.to);
  if (horario) partes.push(horario);

  if (partes.length === 0) return `O velório${dono} ${verbo} em ${textoFalado(velorio)}.`;
  return `O velório${dono} ${verbo} ${partes.join(', ')}.`;
}

/** Bloco 5 — sepultamento: data (relativa só se veio do dado), hora e local. */
function blocoSepultamento(sepultamento: string, falecimento: string): string {
  if (CERIMONIA_AUSENTE_RE.test(sepultamento)) return '';
  const when = parseWhen(sepultamento);
  let quando = '';
  if (when.relative) quando = when.relative;
  else if (when.date) quando = mesmoDia(when.date, parseWhen(falecimento).date) ? 'hoje' : `no dia ${dataExtenso(when.date)}`;

  const partes: string[] = [];
  if (quando) partes.push(quando);
  const horario = faixaHorario(when.from, undefined);
  if (horario) partes.push(horario);
  if (when.local) partes.push(comArtigo(when.local));

  if (partes.length === 0) return `O sepultamento será realizado em ${textoFalado(sepultamento)}.`;
  return `O sepultamento será realizado ${partes.join(', ')}.`;
}

/** Abertura dos avisos (peças curtas, fora do roteiro de nota de falecimento). */
const ABERTURA_AVISO = 'Atenção, avisamos mudança de horário.';
const ABERTURA_AVISO_SEPULTAMENTO = 'Avisamos o sepultamento.';

/** Monta o texto da vinheta seguindo o modelo editorial da skill (v2.0.0 §6).
 * Tipos de peça (t_617c5124): além da nota de falecimento, avisos curtos —
 * mudança de horário do velório e aviso de sepultamento — sem os blocos que
 * só pertencem à nota (idade, convite, conforto, fecho de falecimento). */
export function buildNarrationText(data: NarrationInput): string {
  const nome = limpar(data.nome);
  const apelido = limpar(data.apelido);
  const nascimento = limpar(data.nascimento);
  const falecimento = limpar(data.falecimento);
  const cidade = limpar(data.cidade);
  const velorio = limpar(data.velorio);
  const sepultamento = limpar(data.sepultamento);
  const mensagem = limpar(data.mensagem);
  // Idade: nascimento + falecimento (skill §6). Sem nascimento, aceita a idade
  // direta informada no card (o visitante que não soube o nascimento) — nunca chuta.
  const idadeDireta = data.idade ? Number(data.idade) : null;
  const idade = idadeNaData(nascimento, falecimento) ?? (idadeDireta && Number.isFinite(idadeDireta) && idadeDireta > 0 ? idadeDireta : null);
  const tipo = data.tipo_peca ?? 'nota';

  // Palavra da família: vai como foi escrita (não reescrevemos a mensagem);
  // só garante fim de frase para a locução não emendar com o bloco seguinte.
  const palavraFamilia = mensagem ? (/['\".!?…]$/.test(mensagem) ? mensagem : `${mensagem}.`) : '';

  // ---- Avisos (peças curtas) --------------------------------------------
  if (tipo === 'aviso_horario') {
    const blocos: string[] = [ABERTURA_AVISO];
    if (velorio) blocos.push(`O velório de ${nome} passará a ser realizado ${quadroQuando(blocoVelorio(nome, velorio, falecimento))}.`);
    if (mensagem) blocos.push(palavraFamilia);
    return blocos.filter((bloco) => bloco && bloco.trim() !== '').join(' ').replace(/\s+/g, ' ').trim();
  }
  if (tipo === 'aviso_sepultamento') {
    const blocos: string[] = [ABERTURA_AVISO_SEPULTAMENTO];
    if (sepultamento) blocos.push(`O sepultamento de ${nome} será realizado ${quadroQuando(blocoSepultamento(sepultamento, falecimento))}.`);
    if (mensagem) blocos.push(palavraFamilia);
    return blocos.filter((bloco) => bloco && bloco.trim() !== '').join(' ').replace(/\s+/g, ' ').trim();
  }

  // ---- Nota de falecimento (padrão) -------------------------------------
  const blocos: string[] = [ABERTURA];

  if (nome) {
    blocos.push(blocoComunicacao(nome, apelido, falecimento, cidade));
    blocos.push(blocoIdade(nome, apelido, idade));
  }
  if (velorio) blocos.push(blocoVelorio(nome, velorio, falecimento));
  if (sepultamento) blocos.push(blocoSepultamento(sepultamento, falecimento));
  blocos.push(CONVITE);
  if (mensagem) blocos.push(palavraFamilia);
  blocos.push(CONFORTO);
  if (nome) blocos.push(`Acabamos de comunicar o falecimento de ${nome}${apelido ? `, ${apelido}` : ''}.`);

  return blocos.filter((bloco) => bloco && bloco.trim() !== '').join(' ').replace(/\s+/g, ' ').trim();
}

/** Tira o verbo inicial ("O velório de X será realizado"/"O sepultamento de X
 * será realizado") do bloco e devolve só o quadro (quando/horário/local) para
 * embutir nas frases dos avisos. Sem conteúdo aproveitável, volta vazio. */
function quadroQuando(bloco: string): string {
  const semVerbo = bloco
    .replace(/^O velório[^,]*?(?:será realizado|está sendo realizado)\s*/i, '')
    .replace(/^O sepultamento (?:de [^,]*?)?será realizado\s*/i, '')
    .replace(/\.$/, '')
    .trim();
  return semVerbo;
}
