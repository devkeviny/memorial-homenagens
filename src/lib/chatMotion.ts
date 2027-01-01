/**
 * Movimento do chat no estilo WhatsApp (SPEC 007 — RF6, ciclo C4).
 *
 * Números puros (testáveis sem React) numa fonte única de verdade: as
 * animações do chat só tocam `transform` e `opacity` (propriedades de
 * composição — nada que dispare layout/reflow) e cabem no orçamento de
 * 16,7 ms por quadro a 60 Hz.
 *
 * Regras que estes tokens codificam:
 * - BALÃO: entrada curta (slide + fade, 150–250 ms) com easing natural
 *   (arranca rápido, assenta suave). Nunca re-anima em re-render: a key do
 *   balão é o id da mensagem.
 * - CHOICE: entrada em cascata curta (stagger) + hover/press sutis, sem
 *   escala exagerada (o botão continua com 44 px de alvo de toque).
 * - INDICADOR: três pontos pulsando em onda (CSS puro, como no WhatsApp),
 *   ciclo de 1,2 s; sobe 3 px e nunca mexe no layout da linha.
 * - REDUZIDO (`prefers-reduced-motion`): quem anima por JS consulta
 *   `useReducedMotion`; o CSS tem guarda `@media (prefers-reduced-motion)`.
 */

/** Easing "natural": ease-out acentuado — mesma curva em JS e CSS. */
export const CHAT_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];
export const CHAT_EASE_CSS = 'cubic-bezier(0.22, 1, 0.36, 1)';

export const CHAT_MOTION = {
  bubble: {
    /** Duração da entrada do balão (alvo do RF6: 150–250 ms). */
    durationMs: 200,
    /** Deslocamento vertical inicial, em px. */
    offsetY: 10,
    /** Escala inicial (quase 1: só um "assentar", não um zoom). */
    scale: 0.98,
  },
  choice: {
    durationMs: 160,
    /** Atraso por botão, em cascata (curto: o último ainda entra em < 300 ms). */
    staggerMs: 35,
    offsetY: 6,
    /** Hover: sobe 1 px (sutil). Press: 0,97 (o mesmo do `:active` do site). */
    hoverLift: -1,
    pressScale: 0.97,
  },
  indicator: {
    /** Ciclo completo de um ponto (o CSS usa 1.2s). */
    cycleMs: 1200,
    /** Atraso entre os três pontos (o CSS usa 0.15s / 0.3s). */
    staggerMs: 150,
    dots: 3,
    /** Altura do pulso, em px (só transform). */
    liftPx: 3,
  },
} as const;

/** Converte ms em segundos para o `transition` do framer-motion. */
export function msToSeconds(ms: number): number {
  return ms / 1000;
}

/**
 * Atraso de entrada de um botão de escolha pela posição na lista.
 * Teto de 3 posições: uma lista hipotética de 10 botões não vira espera.
 */
export function choiceDelaySeconds(index: number): number {
  const posicao = Math.max(0, Math.min(index, 3));
  return msToSeconds(posicao * CHAT_MOTION.choice.staggerMs);
}
