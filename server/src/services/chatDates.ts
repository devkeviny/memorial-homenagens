import type { CardData } from '../types.js';

/**
 * Datas de cerimônia do atendimento (25/dez/2026).
 *
 * `velorio` e `sepultamento` são texto livre: o visitante escreve "dia 21/12" e
 * o modelo, ao remontar o `state`, completa com o ano do falecimento — o card
 * passa a afirmar uma data que ninguém deu. Aqui o servidor confere cada data
 * com ano: o ano fica só se estiver atestado na mensagem do visitante (com a
 * própria data, solto — "em 2026" — ou falado — "dois mil e vinte e seis") ou
 * já estivesse gravado no turno anterior. Caso contrário, sai o ano e fica o
 * dia/mês que o visitante deu. A mesma conferência vale para o texto da
 * resposta, que é o que o visitante lê.
 *
 * Ano que o visitante deu só por extenso e sem ser reconhecível como número
 * (sotaque, transcrição imperfeita) pode ser retirado: perde-se o ano, mas
 * nunca se afirma um ano que ele não deu.
 */

/** Campos de cerimônia cuja data pode vir sem ano. */
export const CERIMONIA_FIELDS = ['velorio', 'sepultamento'] as const;
export type CerimoniaField = (typeof CERIMONIA_FIELDS)[number];
type Estado = Partial<Record<CerimoniaField, string>> & Partial<Pick<CardData, 'nascimento' | 'falecimento'>>;

/** DD/MM ou DD/MM/AAAA (ano com 2 ou 4 dígitos), dentro de um texto. */
const DATA_RE = /(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/g;
/** Ano solto no texto: "em 2026", "o ano é 2026". */
const ANO_SOLTO_RE = /\b\d{4}\b/g;

/** Números por extenso de que um ano precisa (1–999 e "mil"). */
const EXTENSO: Record<string, number> = {
  um: 1, uma: 1, dois: 2, duas: 2, três: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9,
  dez: 10, onze: 11, doze: 12, treze: 13, catorze: 14, quatorze: 14, quinze: 15,
  dezesseis: 16, dezessete: 17, dezoito: 18, dezenove: 19,
  vinte: 20, trinta: 30, quarenta: 40, cinquenta: 50, sessenta: 60, setenta: 70, oitenta: 80, noventa: 90,
  cem: 100, cento: 100, duzentos: 200, duzentas: 200, trezentos: 300, trezentas: 300,
  quatrocentos: 400, quatrocentas: 400, quinhentos: 500, quinhentas: 500,
  seiscentos: 600, seiscentas: 600, setecentos: 700, setecentas: 700,
  oitocentos: 800, oitocentas: 800, novecentos: 900, novecentas: 900,
};

/**
 * Anos ditados por extenso no texto: "dois mil e vinte e seis", "mil
 * novecentos e cinquenta". Só sequências com "mil" e total entre 1000 e 9999.
 */
export function anosPorExtenso(texto: string): string[] {
  const anos: string[] = [];
  const palavras = texto.toLowerCase().normalize('NFD').replace(/[^a-z]+/g, ' ').split(' ').filter(Boolean);
  let total = 0;
  let parcial = 0;
  let temMil = false;
  const zerar = () => { total = 0; parcial = 0; temMil = false; };
  const fechar = () => {
    const totalGeral = total + parcial;
    // "mil pessoas" sozinho não é ano: exige o "mil" e mais alguma coisa.
    const soMil = temMil && total === 1000 && parcial === 0;
    if (temMil && !soMil && totalGeral >= 1000 && totalGeral <= 9999) anos.push(String(totalGeral));
    zerar();
  };
  for (const palavra of palavras) {
    if (palavra === 'mil') {
      total += (parcial === 0 ? 1 : parcial) * 1000;
      parcial = 0;
      temMil = true;
      continue;
    }
    const valor = EXTENSO[palavra];
    if (valor === undefined) {
      if (palavra !== 'e' && palavra !== 'de') fechar();
      continue;
    }
    if (valor === 100 && parcial === 0 && !temMil) { fechar(); continue; } // "cem" isolado não é ano
    parcial += valor;
  }
  fechar();
  return anos;
}

export interface DataCerimonia {
  dia: string;
  mes: string;
  /** Ausente quando o visitante escreveu só dia e mês. */
  ano?: string;
}

function normalizaAno(ano: string | undefined): string | undefined {
  if (!ano) return undefined;
  return ano.length === 2 ? `20${ano}` : ano;
}

/** Extrai datas de cerimônia de um texto (mensagem do visitante ou valor do estado). */
export function extraiDatas(texto: string): DataCerimonia[] {
  const datas: DataCerimonia[] = [];
  for (const m of texto.matchAll(DATA_RE)) {
    datas.push({ dia: String(Number(m[1])), mes: String(Number(m[2])), ano: normalizaAno(m[3]) });
  }
  return datas;
}

/** Anos que já apareceram em nascimento/falecimento (não atestam velório/sepultamento). */
function anosDasDatasPessoais(estado: Estado): Set<string> {
  const anos = new Set<string>();
  for (const campo of ['nascimento', 'falecimento'] as const) {
    const valor = estado[campo];
    if (typeof valor !== 'string') continue;
    for (const d of extraiDatas(valor)) {
      if (d.ano) anos.add(d.ano);
    }
  }
  return anos;
}

/** O ano aparece na mensagem fora de uma data: em dígitos ou ditado por extenso. */
function anoMencionadoSolto(mensagem: string, ano: string, ignorarAnos: ReadonlySet<string>): boolean {
  if (anosPorExtenso(mensagem).includes(ano)) return true;
  if (ignorarAnos.has(ano)) return false;
  const semDatas = mensagem.replace(DATA_RE, ' ');
  return Array.from(semDatas.matchAll(ANO_SOLTO_RE)).some((m) => m[0] === ano);
}

/** Anos que o visitante já deu para este dia/mês: na mensagem ou gravados com ano. */
function anoAtestado(
  mensagem: string,
  gravadas: DataCerimonia[],
  ignorarAnos: ReadonlySet<string>,
): (dia: string, mes: string, ano: string) => boolean {
  const datasMensagem = extraiDatas(mensagem);
  return (dia, mes, ano) =>
    datasMensagem.some((x) => x.dia === dia && x.mes === mes && x.ano === ano) ||
    gravadas.some((x) => x.dia === dia && x.mes === mes && x.ano === ano) ||
    anoMencionadoSolto(mensagem, ano, ignorarAnos);
}

/**
 * Mantém no campo de cerimônia só o ano que o visitante deu.
 *
 * `anterior` é o valor gravado no turno anterior; `novo` é o que o modelo
 * devolveu agora; `mensagem` é o que o visitante escreveu neste turno.
 * Datas sem ano e o resto do texto passam intactos.
 */
export function dataCerimoniaFiel(
  anterior: string | undefined,
  novo: string,
  mensagem: string,
  ignorarAnos: ReadonlySet<string> = new Set(),
): string {
  if (!Array.from(novo.matchAll(DATA_RE)).some((m) => m[3] !== undefined)) return novo;
  const datasMensagem = extraiDatas(mensagem);
  const datasAnteriores = extraiDatas(anterior ?? '');
  return novo.replace(DATA_RE, (todo, dia: string, mes: string, ano?: string) => {
    if (ano === undefined) return todo;
    const d = String(Number(dia));
    const m = String(Number(mes));
    const a = normalizaAno(ano)!;
    // Veio com a própria data agora, ou já estava gravado com ano.
    if (datasMensagem.some((x) => x.dia === d && x.mes === m && x.ano === a)) return todo;
    if (datasAnteriores.some((x) => x.dia === d && x.mes === m && x.ano === a)) return todo;
    // "dia 21/12, em 2026" ou o ano dito em voz alta.
    if (anoMencionadoSolto(mensagem, a, ignorarAnos)) return todo;
    return `${dia}/${mes}`;                               // ano que ninguém deu: sai
  });
}

/**
 * Aplica a fidelidade aos campos de cerimônia, devolvendo só esses campos.
 * O resto do estado novo fica como o modelo mandou.
 */
export function estadoComDatasFieis(anterior: Estado, novo: Estado, mensagem: string): Partial<Record<CerimoniaField, string>> {
  const ignorar = anosDasDatasPessoais({ ...anterior, ...novo });
  const saida: Partial<Record<CerimoniaField, string>> = {};
  for (const campo of CERIMONIA_FIELDS) {
    const valorNovo = novo[campo];
    if (typeof valorNovo !== 'string' || valorNovo.trim() === '') continue;
    const anteriorCampo = typeof anterior[campo] === 'string' ? anterior[campo] : undefined;
    saida[campo] = dataCerimoniaFiel(anteriorCampo, valorNovo, mensagem, ignorar);
  }
  return saida;
}

/**
 * Texto da resposta com as datas fiéis ao estado: se a cerimônia está gravada
 * sem ano, a resposta não afirma o ano. Datas de nascimento/falecimento com o
 * mesmo dia/mês (e com ano) não são tocadas.
 */
export function replyComDatasFieis(reply: string, progress: Estado, mensagem: string): string {
  if (!Array.from(reply.matchAll(DATA_RE)).some((m) => m[3] !== undefined)) return reply;
  const campos = [...CERIMONIA_FIELDS, 'nascimento', 'falecimento'] as const;
  const datas = (campo: (typeof campos)[number]) => extraiDatas(progress[campo] ?? '');
  const cerimonias = CERIMONIA_FIELDS.flatMap(datas);
  const pessoais = (['nascimento', 'falecimento'] as const).flatMap(datas);
  const ignorar = anosDasDatasPessoais(progress);
  const atestavel = anoAtestado(mensagem, cerimonias, ignorar);
  return reply.replace(DATA_RE, (todo, dia: string, mes: string, ano?: string) => {
    if (ano === undefined) return todo;
    const d = String(Number(dia));
    const m = String(Number(mes));
    const a = normalizaAno(ano)!;
    const semAno = cerimonias.some((x) => x.dia === d && x.mes === m && x.ano === undefined);
    if (!semAno) return todo;
    if (pessoais.some((x) => x.dia === d && x.mes === m && x.ano === a)) return todo;
    if (atestavel(d, m, a)) return todo;
    return `${dia}/${mes}`;
  });
}

/**
 * Instrução que acompanha o estado gravado em TODO turno (não só na retomada).
 * É ela que impede a pergunta "para qual ano?" de uma data que o visitante
 * já deu, e o preenchimento do ano a partir do falecimento.
 */
export const DATAS_CERIMONIA_INSTRUCAO =
  'Datas de velório e sepultamento: registre exatamente como o visitante escreveu. ' +
  'Se ele deu só dia e mês, mantenha só dia e mês e NÃO pergunte o ano; siga para o próximo dado. ' +
  'Nunca complete uma data com o ano de outra (por exemplo, o do falecimento).';
