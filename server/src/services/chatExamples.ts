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
 * Exemplo do próximo campo a coletar. `undefined` quando o card já está
 * completo (nesse turno não há pergunta de coleta).
 */
export function exampleForNextField(progress: Partial<CardData> | undefined): string | undefined {
  if (!progress) return FIELD_EXAMPLES.nome;
  for (const campo of ORDEM_BASE) {
    const valor = progress[campo];
    if (typeof valor !== 'string' || valor.trim() === '') {
      if (campo === 'mensagem') return MENSAGEM_EXAMPLE;
      return FIELD_EXAMPLES[String(campo)];
    }
  }
  return undefined;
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
