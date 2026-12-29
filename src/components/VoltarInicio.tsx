import React from 'react';
import { ArrowLeft } from 'lucide-react';

/**
 * Navegação "Voltar ao início" ÚNICA (SPEC 007 RF4, 29/dez/2026): um só
 * desenho no lugar dos três estilos espalhados (Histórico, Sobre,
 * Privacidade, ArtesSubmenu, Chat). Alvo de toque de 44 px (`min-h-11`),
 * mesmo espaçamento e mesmo rótulo em toda a navegação secundária.
 */
export const VoltarInicio: React.FC<{ onNavigate: () => void }> = ({ onNavigate }) => (
  <button
    type="button"
    onClick={onNavigate}
    className="min-h-11 inline-flex items-center gap-2 px-4 py-2 rounded-xl btn-tactile text-[13px] sm:text-sm font-medium text-secondary hover:text-primary transition-all active:scale-95 cursor-pointer font-sans"
    aria-label="Voltar ao início"
    data-voltar-inicio
  >
    <ArrowLeft className="w-4 h-4 text-accent-wine" />
    <span>Voltar ao início</span>
  </button>
);
