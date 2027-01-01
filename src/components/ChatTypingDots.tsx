/**
 * Três pontinhos pulsando em onda — o indicador de espera do chat, no estilo
 * WhatsApp (SPEC 007 — RF6, ciclo C4).
 *
 * Regra do RF6: o mesmo indicador vale para TODOS os estados de espera do chat
 * (agente respondendo, carregando a abertura, buscando o áudio, preparando a
 * vinheta, renderizando a arte). Ele é CSS puro (`chat-typing-dot` em
 * index.css): só `transform` e `opacity` — nada de layout/reflow, nada de rAF
 * por quadro. Com `prefers-reduced-motion: reduce` os pontos ficam parados
 * (`animation: none` na media query) — e o rótulo textual continua lá, então a
 * informação não depende da animação.
 */
export type ChatTypingDotsProps = {
  /** Frase acessível (o que leitor de tela anuncia). */
  label: string;
  /** Texto visível ao lado dos pontos; por padrão o próprio `label`. */
  visibleLabel?: string;
  /** Classe extra para o container (opcional). */
  className?: string;
  /** Tamanho dos pontos: `sm` (em linha, junto ao texto) ou `md` (bolha). */
  size?: 'sm' | 'md';
  /** Cor dos pontos (classes Tailwind, ex.: `bg-secondary`). */
  dotClassName?: string;
};

export function ChatTypingDots({ label, visibleLabel, className = '', size = 'sm', dotClassName = 'bg-secondary' }: ChatTypingDotsProps) {
  const dotSize = size === 'md' ? 'w-2 h-2' : 'w-1.5 h-1.5';
  return (
    <span role="status" aria-live="polite" aria-label={label} className={`flex items-center gap-2 ${className}`}>
      {visibleLabel ? <span className="text-[13px] text-secondary">{visibleLabel}</span> : null}
      <span className="flex items-end gap-0.5 h-3" aria-hidden="true" data-typing-dots>
        {[0, 1, 2].map(dot => (
          <span key={dot} className={`chat-typing-dot ${dotSize} rounded-full ${dotClassName}`} />
        ))}
      </span>
    </span>
  );
}
