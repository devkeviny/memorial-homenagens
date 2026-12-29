import React, { useState, useEffect, useCallback } from 'react';
import { ScreenId } from './types';
import { Sidebar } from './components/Sidebar';
import { MobileHeader } from './components/MobileHeader';
import { PixModal, FloatingPixButton } from './components/PixModal';

// Screens
import { HomeScreen } from './screens/HomeScreen';
import { ArtesSubmenuScreen } from './screens/ArtesSubmenuScreen';
import { TemplatesArtesScreen } from './screens/TemplatesArtesScreen';
import { ChatScreen } from './screens/ChatScreen';
import { EditorPerfilScreen } from './screens/EditorPerfilScreen';
import { HistoricoScreen } from './screens/HistoricoScreen';
import { LoginLeveScreen } from './screens/LoginLeveScreen';
import { SobreScreen } from './screens/SobreScreen';
import { PrivacidadeScreen } from './screens/PrivacidadeScreen';

const VALID_SCREENS: Record<string, ScreenId> = {
  '': 'home',
  'home': 'home',
  'inicio': 'home',
  'artes-submenu': 'artes-submenu',
  'postagens': 'artes-submenu',
  'criar-postagens': 'artes-submenu',
  'templates-artes': 'templates-artes',
  'templates': 'templates-artes',
  'templates-customizar': 'templates-artes',
  'chat': 'chat',
  'vinheta': 'chat',
  'criar-vinheta': 'chat',
  'editor-perfil': 'editor-perfil',
  'foto-perfil': 'editor-perfil',
  'foto-perfil-ajuste': 'editor-perfil',
  'foto-perfil-customizar': 'editor-perfil',
  'historico': 'historico',
  'meu-historico': 'historico',
  'login': 'login',
  'entrar': 'login',
  'sobre': 'sobre',
  'privacidade': 'privacidade',
};

const SCREEN_HASH_MAP: Record<ScreenId, string> = {
  'home': 'home',
  'artes-submenu': 'postagens',
  'templates-artes': 'templates',
  'chat': 'chat',
  'editor-perfil': 'foto-perfil',
  'historico': 'historico',
  'login': 'entrar',
  'sobre': 'sobre',
  'privacidade': 'privacidade',
};

function getScreenFromHash(): ScreenId {
  if (typeof window === 'undefined') return 'home';
  const raw = window.location.hash.replace(/^#\/?/, '').toLowerCase().trim();
  return VALID_SCREENS[raw] || 'home';
}

export const App: React.FC = () => {
  const [currentScreen, setCurrentScreen] = useState<ScreenId>(() => getScreenFromHash());
  const [isPixOpen, setIsPixOpen] = useState(false);

  // Sync state with browser back/forward buttons (Popstate & Hashchange)
  useEffect(() => {
    const handlePopState = () => {
      const screen = getScreenFromHash();
      setCurrentScreen(screen);
    };

    window.addEventListener('popstate', handlePopState);
    window.addEventListener('hashchange', handlePopState);

    // Initial check: if there is no hash, initialize with #home so back button works predictably
    if (!window.location.hash || window.location.hash === '#/') {
      window.history.replaceState({ screen: 'home' }, '', '#home');
    }

    return () => {
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('hashchange', handlePopState);
    };
  }, []);

  const handleNavigate = useCallback((screen: ScreenId) => {
    setCurrentScreen(screen);
    const targetHash = `#${SCREEN_HASH_MAP[screen] || screen}`;
    if (window.location.hash !== targetHash) {
      window.location.hash = targetHash;
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  /** Telas com barra fixa de ação: o pill flutuante do PIX não aparece nelas (P0-2).
      Sobre também fica de fora (RF4, SPEC 007): a página já tem o convite PIX no
      card de contribuição — dois botões para a mesma ação era duplicação. */
  const showPixPill = currentScreen !== 'chat'
    && currentScreen !== 'templates-artes'
    && currentScreen !== 'editor-perfil'
    && currentScreen !== 'sobre';

  return (
    <div className="flex flex-col md:flex-row min-h-dvh md:h-screen md:max-h-screen bg-floral-solemn text-primary font-sans antialiased selection:bg-red-800 selection:text-white md:overflow-hidden">
      {/* Mobile Top Header (Sticky with 48x48 hamburger and full screen menu) */}
      <MobileHeader
        currentScreen={currentScreen}
        onNavigate={handleNavigate}
        onOpenPix={() => setIsPixOpen(true)}
      />

      {/* Desktop Persistent Sidebar (Fixed on left, dove logo, luminous indicator) */}
      <Sidebar
        currentScreen={currentScreen}
        onNavigate={handleNavigate}
        onOpenPix={() => setIsPixOpen(true)}
      />

      {/* Main Screen Content Body */}
      <main className={`flex-1 flex flex-col min-h-0 md:h-full overflow-x-hidden overflow-y-auto scrollbar-none ${showPixPill ? 'pb-[152px] md:pb-0' : ''}`}>
        {currentScreen === 'home' && (
          <HomeScreen
            onNavigate={handleNavigate}
            onOpenPix={() => setIsPixOpen(true)}
          />
        )}

        {currentScreen === 'artes-submenu' && (
          <ArtesSubmenuScreen onNavigate={handleNavigate} />
        )}

        {currentScreen === 'templates-artes' && (
          <TemplatesArtesScreen onNavigate={handleNavigate} />
        )}

        {currentScreen === 'chat' && (
          <ChatScreen
            onNavigate={handleNavigate}
            onOpenPix={() => setIsPixOpen(true)}
          />
        )}

        {currentScreen === 'editor-perfil' && (
          <EditorPerfilScreen onNavigate={handleNavigate} />
        )}

        {currentScreen === 'historico' && (
          <HistoricoScreen
            onNavigate={handleNavigate}
            onOpenPix={() => setIsPixOpen(true)}
          />
        )}

        {currentScreen === 'login' && (
          <LoginLeveScreen onNavigate={handleNavigate} />
        )}

        {currentScreen === 'sobre' && (
          <SobreScreen
            onNavigate={handleNavigate}
            onOpenPix={() => setIsPixOpen(true)}
          />
        )}

        {currentScreen === 'privacidade' && (
          <PrivacidadeScreen onNavigate={handleNavigate} />
        )}
      </main>

      {/* Pill flutuante do PIX: fica fora das telas que já têm barra fixa de ação
          (chat, modelos de arte e foto de perfil) para nunca cobrir o botão principal (P0-2).
          Onde ele aparece (especialmente no celular, 390px), o `main` reserva 152px
          = bottom-24 (96) + altura do pill (46) + folga, para não cobrir conteúdo. */}
      {showPixPill && <FloatingPixButton onOpen={() => setIsPixOpen(true)} />}

      {/* Voluntary Contribution Pix Modal */}
      <PixModal
        isOpen={isPixOpen}
        onClose={() => setIsPixOpen(false)}
      />
    </div>
  );
};

export default App;
