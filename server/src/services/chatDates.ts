import type { CardData } from '../types.js';

/**
 * Datas de cerimônia do atendimento (25/dez/2026; revisado 26/dez/2026 após o
 * parecer do PR #19).
 *
 * `velorio` e `sepultamento` são texto livre: o visitante escreve "dia 21/12" e
 * o modelo, ao remontar o `state`, completa com o ano do falecimento — o card
 * passa a afirmar uma data que ninguém deu. Aqui o servidor confere cada data
 * com ano: **o ano fica só se o visitante o deu** — com a própria data
 * ("21/12/2026") ou solto em dígitos ("em 2026"). Caso contrário, sai o ano e
 * fica o dia/mês que ele deu. A mesma conferência vale para o texto da
 * resposta, que é o que o visitante lê.
 *
 * Três regras que o parecer cobrou:
 * - **Ano dado vale sempre**, inclusive igual ao ano do falecimento (velório é,
 *   na vida real, dias depois da morte — mesmo ano).
 * - **Ano por extenso nunca atesta.** "Dois mil reais", "mil e quinhentas
 *   pessoas" e "faleceu em dezembro de dois mil e vinte e seis" não são um ano
 *   dado para a cerimônia. Sem lista de substantivos: por extenso, não conta.
 * - **O banco não é prova de si mesmo.** A evidência é o que o visitante
 *   escreveu, no histórico da conversa — nunca o valor gravado. Um ano
 *   inventado que passe uma vez não se torna "atestado" no turno seguinte.
 */

/** Campos de cerimônia cuja data pode vir sem ano. */
export const CERIMONIA_FIELDS = ['velorio', 'sepultamento'] as const;
export type CerimoniaField = (typeof CERIMONIA_FIELDS)[number];
type Estado = Partial<Record<CerimoniaField, string>> & Partial<Pick<CardData, 'nascimento' | 'falecimento'>>;

/** DD/MM ou DD/MM/AAAA (ano com 2 ou 4 dígitos), dentro de um texto. */
const DATA_RE = /(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/g;
/** Ano solto no texto, em dígitos: "em 2026", "o ano é 2026". */
const ANO_SOLTO_RE = /\b\d{4}\b/g;

/** Limite de dias por mês (29/02 aceito sem conferir o ano: o texto é do visitante). */
const DIAS_NO_MES = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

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

/** A data casada é de calendário e não é fração/quantidade ("10/12 pessoas", "1/2 litro"). */
function eData(m: RegExpExecArray, texto: string): boolean {
  const dia = Number(m[1]);
  const mes = Number(m[2]);
  if (mes < 1 || mes > 12) return false;
  if (dia < 1 || dia > DIAS_NO_MES[mes - 1]!) return false;
  // Colado em letra é fração ou código, não data ("10/12 pessoas", "km1/2").
  if (/[A-Za-zÀ-ÿ0-9]/.test(texto[m.index - 1] ?? '')) return false;
  if (/[A-Za-zÀ-ÿ0-9]/.test(texto[m.index + m[0].length] ?? '')) return false;
  // "10/12 pessoas": número seguido de unidade/substantivo é quantidade.
  const seguinte = texto.slice(m.index + m[0].length, m.index + m[0].length + 14).trimStart();
  return !/^(pessoas?|litros?|kg|quilos?|metros?|convidados?|rosas?|flores?|anos?|meses?|dias?|horas?|minutos?|unidades?|por cento|%)\b/i.test(seguinte);
}

/**
 * Extrai datas de cerimônia de um texto (mensagem do visitante ou valor do
 * estado). Frações/quantidades e datas impossíveis (32/13, 31/02) não contam.
 */
export function extraiDatas(texto: string): DataCerimonia[] {
  const datas: DataCerimonia[] = [];
  for (const m of texto.matchAll(DATA_RE)) {
    if (!eData(m, texto)) continue;
    datas.push({ dia: String(Number(m[1])), mes: String(Number(m[2])), ano: normalizaAno(m[3]) });
  }
  return datas;
}

/** Anos de nascimento/falecimento gravados (não atestam velório/sepultamento por si). */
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

/**
 * Anos que o visitante deu para este turno, soltos e em dígitos.
 *
 * Um ano igual ao de nascimento/falecimento conta **só** quando ele não vem
 * junto daquela data pessoal na mesma frase — "faleceu em 2026; velório dia
 * 21/12" não atesta 2026 para o velório, mas "2026", "em 2026", "dia 21/12,
 * em 2026" e "o velório é em 2026" atestam. Por extenso nunca atesta.
 */
function anosDadosPeloVisitante(mensagem: string, anosPessoais: ReadonlySet<string>): Set<string> {
  const dados = new Set<string>();
  const mensagemExtraiDatas = extraiDatas(mensagem);
  // Frases separadas por ; . ! ? e nova linha (a vírgula fica dentro da frase).
  for (const frase of mensagem.split(/[;.!?\n]/)) {
    // Datas COMPLETAS (DD/MM/AAAA) desta frase: são as que podem ser uma data
    // pessoal citada ("faleceu em 20/12/2026"). "21/12" sozinho não é.
    const datasDaFrase = extraiDatas(frase);
    const anosDeDatasCompletas = new Set(
      datasDaFrase.map((d) => d.ano).filter((a): a is string => a !== undefined),
    );
    const semDatas = frase.replace(DATA_RE, ' ');
    for (const m of semDatas.matchAll(ANO_SOLTO_RE)) {
      const ano = m[0];
      if (anosPessoais.has(ano)) {
        // Ano igual ao de uma data pessoal só atesta quando a MESMA frase traz
        // uma data de calendário (a da cerimônia: "dia 21/12, em 2026") que NÃO
        // seja uma data completa com esse ano ("faleceu em 20/12/2026").
        // "faleceu em 2026; velório dia 21/12" tem o ano numa frase e a data
        // em outra: não atesta. Resposta curta "2026" atesta (caso A1).
        const fraseComAnoPessoalCompleto = anosDeDatasCompletas.has(ano);
        if (fraseComAnoPessoalCompleto) continue;
        // Frase com o ano pessoal solto e SEM data nenhuma: é contexto
        // ("faleceu em 2026") ou resposta curta ("2026"). Só é resposta curta
        // quando a mensagem inteira não tem a data da cerimônia em outra frase.
        if (datasDaFrase.length === 0 && mensagemExtraiDatas.length > 0) continue;
      }
      dados.add(ano);
    }
  }
  return dados;
}

/**
 * Evidência do que o visitante deu: a mensagem deste turno e, quando houver,
 * as mensagens anteriores dele. **Nunca o valor gravado** — o banco não é
 * prova de si mesmo (A3 do parecer).
 */
export interface EvidenciaAno {
  /** Mensagens do visitante (este turno + anteriores). */
  readonly mensagens: readonly string[];
  /** Anos de nascimento/falecimento gravados. */
  readonly anosPessoais: ReadonlySet<string>;
}

export function evidenciaDeMensagens(mensagens: readonly string[], estado: Estado): EvidenciaAno {
  return { mensagens, anosPessoais: anosDasDatasPessoais(estado) };
}

/** Ano `a` foi dado pelo visitante para a data `dia/mes`? */
function anoAtestado(evidencia: EvidenciaAno, dia: string, mes: string, ano: string): boolean {
  for (const mensagem of evidencia.mensagens) {
    if (extraiDatas(mensagem).some((x) => x.dia === dia && x.mes === mes && x.ano === ano)) return true;
  }
  for (const mensagem of evidencia.mensagens) {
    if (anosDadosPeloVisitante(mensagem, evidencia.anosPessoais).has(ano)) return true;
  }
  return false;
}

/**
 * Mantém no campo de cerimônia só o ano que o visitante deu.
 *
 * `novo` é o que o modelo devolveu; a evidência é o que o visitante escreveu
 * (histórico + mensagem atual). Datas sem ano e o resto do texto passam
 * intactos. `anterior` não entra como prova: valor gravado com ano que o
 * visitante nunca deu sai, mesmo que já esteja no banco.
 */
export function dataCerimoniaFiel(
  _anterior: string | undefined,
  novo: string,
  mensagem: string,
  ignorarAnos: ReadonlySet<string> = new Set(),
  evidenciaExtra?: readonly string[],
): string {
  if (!Array.from(novo.matchAll(DATA_RE)).some((m) => m[3] !== undefined)) return novo;
  const evidencia = evidenciaDeMensagens(evidenciaExtra ? [mensagem, ...evidenciaExtra] : [mensagem], {});
  // `ignorarAnos` é o que o chamador já sabe ser pessoal; a evidência carrega
  // o mesmo conjunto para a regra "ano igual ao pessoal só com a data junto".
  const ev = { ...evidencia, anosPessoais: new Set([...evidencia.anosPessoais, ...ignorarAnos]) };
  return novo.replace(DATA_RE, (todo, dia: string, mes: string, ano?: string) => {
    if (ano === undefined) return todo;
    const d = String(Number(dia));
    const m = String(Number(mes));
    const a = normalizaAno(ano)!;
    if (anoAtestado(ev, d, m, a)) return todo;
    return `${dia}/${mes}`;                               // ano que ninguém deu: sai
  });
}

/** Aplica a fidelidade aos campos de cerimônia, devolvendo só esses campos. */
export function estadoComDatasFieis(
  anterior: Estado,
  novo: Estado,
  mensagem: string,
  historicoVisitante: readonly string[] = [],
): Partial<Record<CerimoniaField, string>> {
  const ignorar = anosDasDatasPessoais({ ...anterior, ...novo });
  const saida: Partial<Record<CerimoniaField, string>> = {};
  for (const campo of CERIMONIA_FIELDS) {
    const valorNovo = novo[campo];
    if (typeof valorNovo !== 'string' || valorNovo.trim() === '') continue;
    saida[campo] = dataCerimoniaFiel(undefined, valorNovo, mensagem, ignorar, historicoVisitante);
  }
  return saida;
}

/**
 * Texto da resposta com as datas fiéis ao estado: se a cerimônia está gravada
 * sem ano, a resposta não afirma o ano. **Só datas de velório/sepultamento**
 * são tocadas — nascimento e falecimento ficam DD/MM/AAAA (A4 do parecer), e
 * datas de outros eventos no texto (casamento, por exemplo) não são tocadas.
 */
export function replyComDatasFieis(
  reply: string,
  progress: Estado,
  mensagem: string,
  historicoVisitante: readonly string[] = [],
): string {
  if (!Array.from(reply.matchAll(DATA_RE)).some((m) => m[3] !== undefined)) return reply;
  const pessoais = (['nascimento', 'falecimento'] as const).flatMap((c) => extraiDatas(progress[c] ?? ''));
  const cerimoniasSemAno = CERIMONIA_FIELDS.flatMap((c) => extraiDatas(progress[c] ?? '')).filter((x) => x.ano === undefined);
  if (cerimoniasSemAno.length === 0) return reply;
  const ignorar = anosDasDatasPessoais(progress);
  const evidencia = evidenciaDeMensagens([mensagem, ...historicoVisitante], progress);
  const ev = { ...evidencia, anosPessoais: new Set([...evidencia.anosPessoais, ...ignorar]) };
  // Datas completas do reply, por dia/mês: se o reply traz outra data com o
  // MESMO dia/mês e ano diferente, é sinal de outro evento — mas o
  // discriminador seguro é o verbo antes da data (abaixo): "nasceu em
  // 21/12/1950; o velório é em 21/12/2026" protege só a primeira.
  // Verbos de outro evento logo antes da data: "nasceu em", "faleceu em",
  // "casaram em", "completou".
  const verboOutroEvento = (posicao: number) =>
    /\b(nasceu|nasceram|faleceu|faleceram|casou|casaram|completou|completaram|morreu|morreram)\s+(\w+\s+){0,2}$/i.test(
      reply.slice(Math.max(0, posicao - 40), posicao),
    );
  return reply.replace(DATA_RE, (todo, dia: string, mes: string, ano?: string, offset?: number) => {
    if (ano === undefined) return todo;
    const d = String(Number(dia));
    const m = String(Number(mes));
    const a = normalizaAno(ano)!;
    if (pessoais.some((x) => x.dia === d && x.mes === m && x.ano === a)) return todo;
    const cerimoniaSemAno = cerimoniasSemAno.some((x) => x.dia === d && x.mes === m);
    if (!cerimoniaSemAno) return todo;
    // A4: data de outro evento no texto (precedida de nasceu/faleceu/casou…) não é tocada.
    if (offset !== undefined && verboOutroEvento(offset)) return todo;
    if (anoAtestado(ev, d, m, a)) return todo;
    return `${dia}/${mes}`;
  });
}

/**
 * Instrução que acompanha o estado gravado em TODO turno (não só na retomada).
 * É ela que impede a pergunta "para qual ano?" de uma data que o visitante
 * já deu, e o preenchimento do ano a partir de outra data.
 */
export const DATAS_CERIMONIA_INSTRUCAO =
  'Datas de velório e sepultamento: registre exatamente como o visitante escreveu. ' +
  'Se ele deu só dia e mês, mantenha só dia e mês e NÃO pergunte o ano; siga para o próximo dado. ' +
  'Nunca complete uma data com o ano de outra (por exemplo, o do falecimento). ' +
  'Se o visitante informar o ano, registre a data com ele.';
