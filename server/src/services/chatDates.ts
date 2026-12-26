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

/** Evento pessoal na cláusula: o ano que vem depois é dele, não da cerimônia. */
const EVENTO_PESSOAL_RE =
  /\b(falec\w*|nasc\w*|morr\w*|morte|viveu|viveram|complet\w*|tinha\s+\d+\s+anos?)\b/i;
/** A frase fala da cerimônia: "o velório é em 2026" é o ano dela. */
const CERIMONIA_RE = /vel[óo]ri|sepultament|enterro|cerim[ôo]nia/i;

/**
 * Como o visitante mencionou o ano `ano`, em todas as mensagens (atual e
 * anteriores). Ele costuma contar a morte ("meu pai faleceu em 2026") num
 * turno e dar o velório noutro: o ano dito assim é **contexto**, e contexto
 * nenhum atesta a cerimônia. Por isso a decisão não pode ser por frase (`,`
 * e " e " não separam frases) nem olhar só a mensagem atual. Cada ocorrência
 * do ano cai numa classe (N1 do parecer, 26/dez/2026):
 * - **contexto**: a cláusula (separada por `,` ou " e ") traz evento pessoal
 *   ("faleceu em 2026", "tinha 85 anos e faleceu em 2026",
 *   "faleceu dia vinte de dezembro de 2026");
 * - **com a cerimônia**: a frase traz `DD/MM` ("dia 21/12, em 2026") ou nomeia
 *   velório/sepultamento ("o velório é em 2026");
 * - **solto**: sem data e sem cerimônia ("2026", "em 2026") — resposta curta.
 *
 * Dito junto da cerimônia, atesta — mesmo que o visitante tenha contado a
 * morte com o ano antes. Solto ("2026", "em 2026") atesta só enquanto o ano
 * nunca tiver aparecido como contexto: aí não dá para saber se ele responde
 * sobre a cerimônia ou está repetindo o ano da morte.
 */
function classificacaoDoAno(
  mensagens: readonly string[],
  ano: string,
): { contexto: boolean; comCerimonia: boolean; solto: boolean } {
  const classe = { contexto: false, comCerimonia: false, solto: false };
  for (const mensagem of mensagens) {
    for (const frase of mensagem.split(/[;.!?\n]/)) {
      const semDatas = frase.replace(DATA_RE, ' ');
      for (const m of semDatas.matchAll(ANO_SOLTO_RE)) {
        if (m[0] !== ano) continue;
        const antes = semDatas.slice(0, m.index);
        const clausula = antes.split(/,|\s+e\s+/).pop() ?? '';
        if (EVENTO_PESSOAL_RE.test(clausula)) {
          classe.contexto = true;
        } else if (extraiDatas(frase).length > 0 || CERIMONIA_RE.test(frase)) {
          classe.comCerimonia = true;
        } else {
          classe.solto = true;
        }
      }
    }
  }
  return classe;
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
  // Data completa escrita pelo visitante: é a prova direta.
  for (const mensagem of evidencia.mensagens) {
    if (extraiDatas(mensagem).some((x) => x.dia === dia && x.mes === mes && x.ano === ano)) return true;
  }
  const classe = classificacaoDoAno(evidencia.mensagens, ano);
  // Dito junto da cerimônia ("dia 21/12, em 2026", "o velório é em 2026"),
  // atesta — mesmo que o visitante tenha contado a morte com o ano antes.
  // Solto ("2026", "em 2026"), só enquanto o ano nunca apareceu como contexto
  // de evento pessoal ("faleceu em 2026"): aí não dá para saber de qual dos dois
  // ele está falando, e o ano da morte não atesta a cerimônia.
  return classe.comCerimonia || (classe.solto && !classe.contexto);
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

/** Texto com o ano das datas removido — para comparar só a parte sem ano. */
function semAnoDasDatas(texto: string): string {
  return texto.replace(DATA_RE, (todo, dia: string, mes: string, ano?: string) => (ano === undefined ? todo : `${dia}/${mes}`));
}

/**
 * Campos de cerimônia em que o modelo só ACRESCENTOU o ano que o visitante deu
 * num turno posterior (T3.3: "…, 21/12" → "…, 21/12/2026" com o visitante
 * dizendo "o velório é dia 21/12/2026").
 *
 * A guarda de progresso da #17/#20 mantém campo já preenchido sem `correct`;
 * aqui o pedido é do visitante e o guard de datas confere o ano — o campo
 * conta como corrigido por ele (entra no `correct` da guarda). A regra é
 * estreita: só o ano pode ter mudado (o texto sem ano tem de ser o mesmo do
 * valor gravado) e o ano tem de ser atestado pelo que o visitante escreveu.
 */
export function camposComAnoDoVisitante(
  anterior: Estado,
  proposto: Estado,
  mensagem: string,
  historicoVisitante: readonly string[] = [],
): CerimoniaField[] {
  const ignorar = anosDasDatasPessoais({ ...anterior, ...proposto });
  const out: CerimoniaField[] = [];
  for (const campo of CERIMONIA_FIELDS) {
    const antigo = anterior[campo];
    const novo = proposto[campo];
    if (typeof antigo !== 'string' || typeof novo !== 'string') continue;
    if (antigo.trim() === novo.trim()) continue;
    if (semAnoDasDatas(novo).trim() !== antigo.trim()) continue;
    if (dataCerimoniaFiel(undefined, novo, mensagem, ignorar, historicoVisitante) !== novo) continue;
    out.push(campo);
  }
  return out;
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
