/**
 * Roteiro da vinheta — padrão "Nota de falecimento" (skill
 * `skill-vinhetas-nota-falecimento` v2.0.0, decisão do Kevinny 25/dez/2026).
 * Cópia rastreável do padrão: `docs/skill-vinhetas-nota-falecimento.md`.
 *
 * Regras (ordem dos blocos):
 *  1. Abertura "Nota de falecimento."
 *  2. "É com profundo pesar que comunicamos o falecimento de {nome}, ocorrido em {data}."
 *  3. Nome repetido com a idade, calculada na data do falecimento, por extenso.
 *     A data de nascimento NUNCA é narrada — só serve para a conta da idade.
 *  4. Velório e sepultamento (data, hora e local) com números falados por extenso.
 *  5. Convite padrão.
 *  6. Mensagem da família (verbatim, se houver).
 *  7. Conforto religioso padrão.
 *  8. Fecho "Acabamos de comunicar o falecimento de {nome}."
 *
 * Bloco cujo dado não foi informado é OMITIDO — nada é inventado (sem
 * parentesco, cidade, capela, causa ou circunstância).
 */

/** Versão do roteiro. Entra no hash do card: texto novo = card antigo não vale. */
export const NARRATION_VERSION = 2;

export const ABERTURA = 'Nota de falecimento.';
export const CONVITE =
  'Parentes e amigos convidam a todos para participarem deste momento de despedida, prestando suas últimas homenagens.';
export const CONFORTO =
  'Que Deus, em sua infinita bondade, conceda o descanso eterno e conforte o coração de todos os familiares e amigos.';

export interface NarrationInput {
  nome?: string;
  nascimento?: string;
  falecimento?: string;
  cidade?: string;
  velorio?: string;
  sepultamento?: string;
  mensagem?: string;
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
  // "mil e cinco" / "dois mil e vinte e seis"; "mil novecentos e quarenta e sete"
  return resto < 100 ? `${milParte} e ${ate999(resto)}` : `${milParte} ${ate999(resto)}`;
}

const DATE_RE = /^(\d{2})\/(\d{2})\/(\d{4})$/;

function parseDate(value: string | undefined): { day: number; month: number; year: number } | null {
  if (typeof value !== 'string') return null;
  const match = DATE_RE.exec(value.trim());
  if (!match) return null;
  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  // Calendário de verdade: 31/02 não existe (senão a idade sairia de uma data falsa).
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) {
    return null;
  }
  return { day, month, year };
}

/** "25/12/2026" → "vinte e cinco de dezembro de dois mil e vinte e seis". */
export function dataPorExtenso(value: string | undefined): string {
  const parsed = parseDate(value);
  if (!parsed) return '';
  const dia = numeroPorExtenso(parsed.day);
  const mes = MESES[parsed.month - 1]!;
  const ano = numeroPorExtenso(parsed.year);
  return parsed.day === 1
    ? `primeiro de ${mes} de ${ano}`
    : `${dia} de ${mes} de ${ano}`;
}

/**
 * Idade na data do falecimento: ano a ano, subtraindo 1 quando o aniversário
 * ainda não tinha ocorrido naquele ano. Sem nascimento ou falecimento válidos
 * (ou nascimento depois do falecimento) devolve ``null`` — nunca chuta.
 */
export function idadeNaData(nascimento: string | undefined, falecimento: string | undefined): number | null {
  const born = parseDate(nascimento);
  const died = parseDate(falecimento);
  if (!born || !died) return null;
  let idade = died.year - born.year;
  if (died.month < born.month || (died.month === born.month && died.day < born.day)) {
    idade -= 1;
  }
  return idade >= 0 ? idade : null;
}

function horaPorExtenso(hours: number, minutes: number): string {
  if (!Number.isInteger(hours) || hours < 0 || hours > 23) return '';
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 59) return '';
  const horaTexto = hours === 1 ? 'uma hora' : `${numeroPorExtenso(hours)} horas`;
  if (minutes === 0) {
    return hours < 12 ? `${horaTexto} da manhã` : horaTexto;
  }
  const minutoTexto = minutes === 1 ? 'um minuto' : `${numeroPorExtenso(minutes)} minutos`;
  const base = `${horaTexto} e ${minutoTexto}`;
  return hours < 12 ? `${base} da manhã` : base;
}

/**
 * Deixa datas e horários falados por extenso dentro de um texto livre
 * (campo de velório/sepultamento): "09h00" → "nove horas", "16h30" →
 * "dezesseis horas e trinta minutos", "25/11" → "vinte e cinco de novembro".
 * Também troca separadores visuais ("•", "|") por vírgula, que é o que a
 * locução entende.
 */
export function textoFalado(value: string | undefined): string {
  if (typeof value !== 'string') return '';
  return value
    // "Capela da Paz • 09h00" fala "Capela da Paz, às nove horas"; bullet
    // seguido de número é horário/data da cerimônia.
    .replace(/\s*[•|]\s*(?=\d)/g, ', às ')
    .replace(/\s*[•|]\s*/g, ', ')
    .replace(/\b(\d{1,2})\s*[hH]\s*(\d{2})\b/g, (whole, h: string, m: string) => horaPorExtenso(Number(h), Number(m)) || whole)
    .replace(/\b(\d{1,2})\s*[hH]\b/g, (whole, h: string) => horaPorExtenso(Number(h), 0) || whole)
    .replace(/\b(\d{1,2}):(\d{2})\b/g, (whole, h: string, m: string) => horaPorExtenso(Number(h), Number(m)) || whole)
    .replace(/\b(\d{2})\/(\d{2})(?:\/(\d{4}))?\b/g, (whole, d: string, mo: string, y?: string) => {
      const month = Number(mo);
      if (month < 1 || month > 12) return whole;
      const dia = Number(d) === 1 ? 'primeiro' : numeroPorExtenso(Number(d));
      const base = `${dia} de ${MESES[month - 1]}`;
      return y ? `${base} de ${numeroPorExtenso(Number(y))}` : base;
    })
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,;])/g, '$1')
    .replace(/,\s*,/g, ', ')
    .trim();
}

function limpar(value: string | undefined): string {
  return typeof value === 'string' ? value.trim() : '';
}

function fraseIdade(nome: string, idade: number): string {
  if (idade === 100) return `${nome}, aos cem anos de idade, alcançando um século de vida.`;
  return `${nome}, aos ${numeroPorExtenso(idade)} anos de idade.`;
}

/** Monta o texto da vinheta no padrão "Nota de falecimento" (v2.0.0). */
export function buildNarrationText(data: NarrationInput): string {
  const nome = limpar(data.nome);
  const nascimento = limpar(data.nascimento);
  const falecimento = limpar(data.falecimento);
  const cidade = limpar(data.cidade);
  const velorio = limpar(data.velorio);
  const sepultamento = limpar(data.sepultamento);
  const mensagem = limpar(data.mensagem);
  const idade = idadeNaData(nascimento, falecimento);

  const blocos: string[] = [ABERTURA];

  if (nome) {
    const dataFalecimento = dataPorExtenso(falecimento);
    const local = cidade ? `, em ${cidade}` : '';
    blocos.push(
      dataFalecimento
        ? `É com profundo pesar que comunicamos o falecimento de ${nome}, ocorrido em ${dataFalecimento}${local}.`
        : `É com profundo pesar que comunicamos o falecimento de ${nome}${local}.`,
    );
    if (idade !== null) blocos.push(fraseIdade(nome, idade));
  }
  if (velorio) blocos.push(`O velório será realizado em ${textoFalado(velorio)}.`);
  if (sepultamento) blocos.push(`O sepultamento será em ${textoFalado(sepultamento)}.`);
  // Palavra da família: vai como foi escrita (não reescrevemos a mensagem).
  if (mensagem) blocos.push(mensagem);
  blocos.push(CONVITE);
  blocos.push(CONFORTO);
  if (nome) blocos.push(`Acabamos de comunicar o falecimento de ${nome}.`);

  return blocos.join(' ').replace(/\s+/g, ' ').trim();
}
