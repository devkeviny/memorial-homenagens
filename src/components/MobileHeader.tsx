import React, { useEffect, useRef, useState } from 'react';
import { Menu, X, Home, Mic, Image, History, Info, Shield, Heart } from 'lucide-react';
import { ScreenId } from '../types';
import { ThemeToggle } from './ThemeToggle';

interface MobileHeaderProps {
  currentScreen: ScreenId;
  onNavigate: (screen: ScreenId, mode?: 'vinheta' | 'artes') => void;
  onOpenPix: () => void;
}

export const MobileHeader: React.FC<MobileHeaderProps> = ({ currentScreen, onNavigate, onOpenPix }) => {
  const [isOpen, setIsOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);

  const navItems = [
    { id: 'home' as ScreenId, label: 'Início', icon: Home },
    { id: 'chat' as ScreenId, label: 'Criar Vinheta', icon: Mic },
    { id: 'artes-submenu' as ScreenId, label: 'Criar Postagens', icon: Image },
    { id: 'historico' as ScreenId, label: 'Meu Histórico', icon: History },
    { id: 'sobre' as ScreenId, label: 'Sobre o Projeto', icon: Info },
    { id: 'privacidade' as ScreenId, label: 'Privacidade', icon: Shield },
  ];

  const handleSelect = (id: ScreenId) => {
    onNavigate(id);
    closeMenu();
  };

  /** Item 7 da revisão: o menu fullscreen é um diálogo de verdade —
      foco entra nele, Tab fica contido, ESC e clique-fora fecham,
      e o foco volta ao botão "Abrir Menu". */
  const closeMenu = () => {
    setIsOpen(false);
    menuButtonRef.current?.focus();
  };

  useEffect(() => {
    if (!isOpen) return;
    const overlay = overlayRef.current;
    if (overlay) {
      const focusable = overlay.querySelector<HTMLElement>('button, a[href], input, [tabindex]:not([tabindex="-1"])');
      focusable?.focus();
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeMenu();
        return;
      }
      if (event.key !== 'Tab' || !overlay) return;
      // Focus trap: o Tab fica contido no menu.
      const focusables = Array.from(
        overlay.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], input:not([disabled]), [tabindex]:not([tabindex="-1"])')
      ).filter((el) => el.offsetParent !== null);
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (event.shiftKey && (active === first || !overlay.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  return (
    <>
      {/* Topbar Clean Mobile */}
      <header className="md:hidden sticky top-0 z-40 flex items-center justify-between px-5 py-3.5 bg-surface/90 border-b border-hairline backdrop-blur-xl">
        <div
          onClick={() => handleSelect('home')}
          className="flex items-center gap-3 cursor-pointer"
        >
          <div className="w-9 h-9 rounded-xl bg-surface-elevated border border-hairline flex items-center justify-center p-1.5 shadow-sm card-tactile">
            <img
              src="/assets/dove-red-flower.svg"
              alt="Logo Memorial"
              className="w-full h-full object-contain"
            />
          </div>
          <span className="text-sm font-bold tracking-tight text-primary font-sans">
            Memorial
          </span>
        </div>

        {/* 48x48px Hamburger Button */}
        <button
          ref={menuButtonRef}
          onClick={() => setIsOpen(true)}
          className="w-12 h-12 flex items-center justify-center rounded-xl bg-surface-elevated border border-hairline text-primary btn-tactile active:scale-95 transition-transform"
          aria-label="Abrir Menu"
          aria-expanded={isOpen}
          aria-controls="menu-mobile-fullscreen"
          aria-haspopup="dialog"
        >
          <Menu className="w-6 h-6 text-primary" />
        </button>
      </header>

      {/* Fullscreen Mobile Menu Overlay — diálogo modal (item 7) */}
      {isOpen && (
        <div
          ref={overlayRef}
          id="menu-mobile-fullscreen"
          role="dialog"
          aria-modal="true"
          aria-label="Menu de navegação do Memorial"
          onClick={(e) => {
            // Clique-fora (na própria camada de fundo) fecha o menu.
            if (e.target === overlayRef.current) closeMenu();
          }}
          className="fixed inset-0 z-50 flex flex-col justify-between p-6 bg-surface/98 backdrop-blur-2xl text-primary animate-fadeIn overflow-y-auto"
        >
          {/* Top Row with Large X Button */}
          <div className="flex items-center justify-between pb-4 border-b border-hairline">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-surface-elevated border border-hairline flex items-center justify-center p-2 card-tactile">
                <img
                  src="/assets/dove-red-flower.svg"
                  alt="Logo Memorial"
                  className="w-full h-full object-contain"
                />
              </div>
              <div>
                <h2 className="text-base font-bold font-sans text-primary">Memorial</h2>
                <p className="text-xs text-secondary font-sans">Homenagens Solenes</p>
              </div>
            </div>

            {/* Large X Close Button (min 48x48px) */}
            <button
              onClick={closeMenu}
              className="w-12 h-12 flex items-center justify-center rounded-xl btn-tactile text-primary active:scale-90 transition-all hover:text-red-500"
              aria-label="Fechar Menu"
            >
              <X className="w-7 h-7" />
            </button>
          </div>

          {/* Theme Selector at the top of fullscreen menu (Requisito Inegociável 1) */}
          <div className="pt-4 pb-2">
            <span className="block text-[13px] font-bold text-muted uppercase tracking-wider mb-1.5 px-1 font-sans">
              Aparência do Memorial
            </span>
            <ThemeToggle />
          </div>

          {/* Navigation Items (Large Touch Area) */}
          <nav className="flex flex-col gap-2 my-auto py-4">
            {navItems.map((item) => {
              const isActive = currentScreen === item.id;
              const Icon = item.icon;

              return (
                <button
                  key={item.id}
                  onClick={() => handleSelect(item.id)}
                  aria-current={isActive ? 'page' : undefined}
                  className={`flex items-center gap-4 py-3.5 px-5 rounded-full text-base font-semibold tracking-wide transition-all font-sans ${
                    isActive
                      ? 'btn-menu-active-clean font-bold text-primary pl-7'
                      : 'text-secondary hover:text-primary hover:bg-surface-elevated'
                  }`}
                >
                  <Icon className={`w-5 h-5 shrink-0 ${isActive ? 'stroke-[2.2]' : 'text-muted'}`} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Bottom Actions */}
          <div className="flex flex-col gap-3 pt-4 border-t border-hairline">
            <button
              onClick={() => {
                closeMenu();
                onOpenPix();
              }}
              className="flex items-center justify-center gap-2.5 w-full py-3.5 rounded-xl btn-tactile text-primary text-sm font-semibold font-sans hover:text-red-500"
            >
              <Heart className="w-4 h-4 text-red-500 fill-red-500/30" />
              <span>Contribuir via PIX</span>
            </button>
            <p className="text-center text-[13px] text-muted font-sans">
              Serviço 100% gratuito e mantido com acolhimento pela comunidade
            </p>
          </div>
        </div>
      )}
    </>
  );
};
