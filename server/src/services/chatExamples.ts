import type { CardData } from '../types.js';

/**
 * Exemplos para as perguntas do atendimento (25/dez/2026).
 *
 * Cada pergunta ganha um exemplo discreto e realista — o do Kevinny: "teve 85
 * anos, nasceu em…, foi professora, amava a igreja". O exemplo é só uma dica:
 * NUNCA é enviado como resposta e nunca vira dado do card.
 *
 * Quem decide qual exemplo mostrar é o próprio servidor: o primeiro campo que
 * ainda falta coletar (o agente pergunta o mesmo campo que o servidor espera).
 * Se o agente mandar `example` na resposta, vale o dele (validado).
 */

/** Campo → exemplo realista, no formato que o card aceita. */
export const FIELD_EXAMPLES: Readonly<Record<string, string>> = {
  nome: 'Maria Aparecida de Souza',
  nascimento: '15/05/1950',
  apelido: 'Dona Cida',
  falecimento: '20/12/2026, em Belo Horizonte',
  cidade: 'Belo Horizonte',
  velorio: 'Capela do Planalto, dia 21/12, das 8h às 18h',
  sepultamento: '22/12/2026 às 9h, no Cemitério Parque da Paz',
  voz: 'voz feminina, mais grave e devagar',
};

/**
 * Pergunta de trajetória (quem foi a pessoa): é a que mais costuma travar quem
 * está de luto. Exemplo do próprio Kevinny.
 */
export const HISTORIA_EXAMPLE = 'teve 85 anos, nasceu em…, foi professora, amava a igreja';

/** Mensagem da família: carinho, não currículo. */
export const MENSAGEM_EXAMPLE = 'sua doçura fica para sempre em nossos corações';

/** Ordem de coleta do card (sem voz, que tem pergunta própria). */
const ORDEM_BASE: ReadonlyArray<keyof CardData> = [
  'nome',
  'nascimento',
  'falecimento',
  'cidade',
  'velorio',
  'sepultamento',
  'mensagem',
];

/**
 * Exemplo do próximo campo a coletar.
 *
 * C4 do parecer do PR #14: a reserva do servidor só vale quando o `state` é um
 * **prefixo puro** da ordem de coleta (nome → nascimento → … → mensagem). Se o
 * agente pulou ou perguntou fora de ordem (ex.: cidade antes de nascimento), o
 * servidor não tem como saber o que ele acabou de perguntar — e mostrar
 * "15/05/1950" sob uma pergunta de cidade seria pior do que não mostrar nada.
 * Nesse caso: `undefined` (sem exemplo; se o agente quiser, manda o `example`
 * dele). Também `undefined` quando o card já está completo.
 */
export function exampleForNextField(progress: Partial<CardData> | undefined): string | undefined {
  const preenchido = ORDEM_BASE.map((campo) => {
    const valor = progress?.[campo];
    return typeof valor === 'string' && valor.trim() !== '';
  });
  const primeiroFaltando = preenchido.indexOf(false);
  if (primeiroFaltando === -1) return undefined;                 // card completo
  if (preenchido.slice(primeiroFaltando + 1).some(Boolean)) return undefined; // fora de ordem: não arrisca
  const campo = ORDEM_BASE[primeiroFaltando]!;
  return campo === 'mensagem' ? MENSAGEM_EXAMPLE : FIELD_EXAMPLES[String(campo)];
}

/** Campos que ainda faltam (para o teste/prova de que o exemplo acompanha a pergunta). */
export function missingFields(progress: Partial<CardData> | undefined): string[] {
  const faltam: string[] = [];
  for (const campo of ORDEM_BASE) {
    const valor = progress?.[campo];
    if (typeof valor !== 'string' || valor.trim() === '') faltam.push(String(campo));
  }
  return faltam;
}
