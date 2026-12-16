import React, { useState, useEffect, useRef } from 'react';
import { motion } from 'framer-motion';
import { 
  Radio, 
  Trash2, 
  Download, 
  Play, 
  Pause, 
  Volume2, 
  ArrowLeft, 
  ImageIcon, 
  LayoutGrid, 
  Calendar,
  Database as DbIcon,
  RefreshCw,
  Loader2
} from 'lucide-react';
import { ScreenId, HistoryItem } from '../types';
import { validateArtifactUrl } from '../lib/memorialApi';

interface HistoricoScreenProps {
  onNavigate: (screen: ScreenId) => void;
  onOpenPix: () => void;
}

export const HistoricoScreen: React.FC<HistoricoScreenProps> = ({ onNavigate }) => {
  const [items, setItems] = useState<HistoryItem[]>([]);
  const [playingItemId, setPlayingItemId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const loadHistory = (_isManualRefresh = false) => {
    try {
      const raw = localStorage.getItem('memorial_historico');
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      setItems(Array.isArray(parsed) ? parsed : []);
    } catch (error) {
      console.error('Erro ao carregar histórico local:', error);
      setItems([]);
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  };

  useEffect(() => { loadHistory(); }, []);

  const saveLocal = (updated: HistoryItem[]): boolean => {
    try {
      localStorage.setItem('memorial_historico', JSON.stringify(updated));
      setItems(updated);
      return true;
    } catch (error) {
      console.error('Erro ao salvar histórico local:', error);
      window.alert('Não foi possível atualizar o histórico local.');
      return false;
    }
  };

  const validAudio = (item: HistoryItem): string | null => {
    try { return validateArtifactUrl(item.audioUrl); } catch { return null; }
  };

  const handleClearHistory = async () => {
    if (window.confirm('Tem certeza de que deseja limpar todo o histórico de homenagens salvas neste dispositivo?')) {
      if (audioRef.current) {
        audioRef.current.pause();
      }
      setPlayingItemId(null);
      saveLocal([]);
    }
  };

  const handleDeleteItem = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (playingItemId === id && audioRef.current) {
      audioRef.current.pause();
      setPlayingItemId(null);
    }
    const updated = items.filter((item) => item.id !== id);
    saveLocal(updated);
  };

  // Play audio preview
  const handlePlayAudio = (item: HistoryItem) => {
    if (playingItemId === item.id) {
      if (audioRef.current) {
        audioRef.current.pause();
      }
      setPlayingItemId(null);
      return;
    }

    try {
      if (audioRef.current) {
        audioRef.current.pause();
      }

      const audioUrl = validAudio(item);
      if (!audioUrl) return;

      const audio = new Audio(audioUrl);
      audioRef.current = audio;

      audio.onended = () => {
        setPlayingItemId(null);
      };

      audio.play().then(() => {
        setPlayingItemId(item.id);
      }).catch((err) => {
        console.warn('Playback error:', err);
        setPlayingItemId(null);
      });
    } catch (err) {
      console.error('Error generating audio:', err);
      setPlayingItemId(null);
    }
  };

  const handleDownloadAudio = (item: HistoryItem) => {
    const url = validAudio(item);
    if (!url) return;
    const a = document.createElement('a');
    a.href = url;
    a.download = `${item.audioTitle || 'vinheta-solene'}.wav`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const handleDownloadImage = (dataUrl: string, filename: string) => {
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  return (
    <div className="flex flex-col w-full h-full min-h-[calc(100vh-120px)] md:min-h-[calc(100vh-80px)] px-4 sm:px-8 py-6 max-w-5xl mx-auto select-none font-sans animate-fadeIn">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 mb-6 pb-6 border-b border-hairline">
        <div>
          <button
            onClick={() => onNavigate('home')}
            className="inline-flex items-center gap-1.5 text-xs text-secondary hover:text-primary transition-colors mb-2 cursor-pointer font-sans"
          >
            <ArrowLeft className="w-3.5 h-3.5 text-accent-wine" />
            <span>Voltar ao Início</span>
          </button>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl sm:text-3xl font-extrabold text-primary tracking-tight font-sans inline-block">
              Meu Histórico de Homenagens
            </h1>
            <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-surface-elevated border border-hairline text-secondary font-sans">
              {items.length} {items.length === 1 ? 'salva' : 'salvas'}
            </span>
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-surface-elevated border border-hairline text-secondary font-sans">
              <DbIcon className="w-3 h-3" />
              <span>Armazenamento local</span>
            </span>
          </div>
          <p className="text-xs sm:text-sm text-secondary mt-1 font-sans">
            Suas homenagens salvas neste navegador.
          </p>
        </div>

        <div className="flex items-center gap-2 self-end sm:self-auto">
          <button
            onClick={() => loadHistory(true)}
            disabled={isRefreshing}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold text-secondary hover:text-primary btn-tactile transition-colors cursor-pointer font-sans disabled:opacity-50"
            title="Atualizar histórico"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
            <span>{isRefreshing ? 'Atualizando...' : 'Atualizar'}</span>
          </button>

          {items.length > 0 && (
            <button
              onClick={handleClearHistory}
              className="flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold text-secondary hover:text-red-600 dark:hover:text-red-400 btn-tactile transition-colors cursor-pointer font-sans"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Limpar Histórico</span>
            </button>
          )}
        </div>
      </div>

      {/* Main List */}
      {isLoading ? (
        <div className="flex flex-col items-center justify-center p-12 text-center rounded-3xl bg-surface border border-hairline card-tactile my-auto">
          <Loader2 className="w-8 h-8 text-accent-wine animate-spin mb-3" />
          <p className="text-sm font-bold text-primary font-sans">Carregando homenagens...</p>
          <span className="text-xs text-secondary mt-1 font-sans">Consultando armazenamento local</span>
        </div>
      ) : items.length === 0 ? (
        <div className="flex flex-col items-center justify-center p-12 text-center rounded-3xl bg-surface border border-hairline card-tactile my-auto">
          <div className="w-16 h-16 rounded-full bg-surface-elevated border border-hairline flex items-center justify-center text-accent-wine mb-4 shadow-sm">
            <Radio className="w-8 h-8" />
          </div>
          <h2 className="text-xl font-bold text-primary mb-2 font-sans">
            Nenhuma homenagem salva ainda
          </h2>
          <p className="text-xs sm:text-sm text-secondary max-w-md mb-6 leading-relaxed font-sans">
            As homenagens salvas neste navegador aparecerão aqui.
          </p>
          <button
            onClick={() => onNavigate('chat')}
            className="px-6 py-3 rounded-xl btn-tactile-white text-xs sm:text-sm font-semibold transition-all cursor-pointer font-sans"
          >
            Criar Minha Primeira Homenagem
          </button>
        </div>
      ) : (
        <div className="space-y-6">
          {items.map((item, index) => {
            const isRecent = index === 0;
            const hasAudio = item.type === 'vinheta' || Boolean(item.audioUrl);
            const audioUrl = validAudio(item);
            const hasImages = Boolean(item.artRatio34Url || item.artRatio916Url || item.previewUrl);

            return (
              <motion.div
                key={item.id}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.2, delay: index * 0.04 }}
                className={`relative flex flex-col p-5 sm:p-7 rounded-3xl bg-surface border transition-all overflow-hidden card-tactile ${
                  isRecent 
                    ? 'border-red-600/50 shadow-md' 
                    : 'border-hairline shadow-sm'
                }`}
              >
                {/* Header Row */}
                <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 pb-4 border-b border-hairline">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-surface-elevated border border-hairline flex items-center justify-center text-primary shadow-sm">
                      {item.type === 'vinheta' ? <Radio className="w-5 h-5 text-accent-wine" /> : <LayoutGrid className="w-5 h-5 text-accent-wine" />}
                    </div>

                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] font-bold tracking-wide uppercase text-accent-wine font-sans">
                          {item.type === 'vinheta' ? 'Vinheta & Postagens' : item.type === 'post-duplo' ? 'Post Duplo' : 'Foto Perfil'}
                        </span>
                        {isRecent && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-surface-elevated border border-hairline text-secondary">
                            Mais Recente
                          </span>
                        )}

                      </div>
                      <h3 className="text-lg sm:text-xl font-bold text-primary font-sans">
                        {item.name}
                      </h3>
                    </div>
                  </div>

                  <div className="flex items-center gap-3 self-end sm:self-auto text-xs text-secondary font-sans">
                    <div className="flex items-center gap-1.5">
                      <Calendar className="w-3.5 h-3.5 text-muted" />
                      <span>{item.dateStr}</span>
                    </div>

                    <button
                      onClick={(e) => handleDeleteItem(item.id, e)}
                      className="p-2 rounded-xl text-muted hover:text-red-600 dark:hover:text-red-400 hover:bg-surface-elevated transition-colors cursor-pointer"
                      title="Excluir do histórico"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* Direct Visual Media Gallery */}
                {hasImages && (
                  <div className="mt-4 pt-2">
                    <div className="flex items-center justify-between mb-3">
                      <span className="text-xs font-bold uppercase tracking-wider text-secondary flex items-center gap-1.5 font-sans">
                        <ImageIcon className="w-3.5 h-3.5 text-accent-wine" />
                        <span>Postagens Comemorativas Salvas</span>
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      {/* Feed 3:4 or preview */}
                      {(item.artRatio34Url || item.previewUrl) && (
                        <div className="p-3.5 rounded-2xl bg-surface-elevated border border-hairline flex flex-col justify-between card-tactile">
                          <div className="relative aspect-[3/4] w-full rounded-xl overflow-hidden bg-black/10 dark:bg-zinc-950 border border-hairline mb-3 card-tactile flex items-center justify-center">
                            <img
                              src={item.artRatio34Url || item.previewUrl}
                              alt={`Feed - ${item.name}`}
                              className="w-full h-full object-cover"
                            />
                            <span className="absolute top-2.5 left-2.5 px-2.5 py-1 rounded-md bg-surface/90 border border-hairline text-[10px] font-bold text-primary uppercase font-sans">
                              Feed 3:4
                            </span>
                          </div>

                          <button
                            onClick={() => handleDownloadImage(item.artRatio34Url || item.previewUrl!, `memorial-${item.name.toLowerCase().replace(/\\s+/g, '-')}-feed.png`)}
                            className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl btn-tactile text-primary text-xs font-bold transition-all cursor-pointer font-sans"
                          >
                            <Download className="w-3.5 h-3.5 text-accent-wine" />
                            <span>Baixar Feed (PNG)</span>
                          </button>
                        </div>
                      )}

                      {/* Stories 9:16 */}
                      {item.artRatio916Url && (
                        <div className="p-3.5 rounded-2xl bg-surface-elevated border border-hairline flex flex-col justify-between card-tactile">
                          <div className="relative aspect-[9/16] w-full max-h-[380px] rounded-xl overflow-hidden bg-black/10 dark:bg-zinc-950 border border-hairline mb-3 card-tactile flex items-center justify-center mx-auto">
                            <img
                              src={item.artRatio916Url}
                              alt={`Stories - ${item.name}`}
                              className="w-full h-full object-cover"
                            />
                            <span className="absolute top-2.5 left-2.5 px-2.5 py-1 rounded-md bg-surface/90 border border-hairline text-[10px] font-bold text-primary uppercase font-sans">
                              Stories 9:16 (WhatsApp)
                            </span>
                          </div>

                          <button
                            onClick={() => handleDownloadImage(item.artRatio916Url!, `memorial-${item.name.toLowerCase().replace(/\\s+/g, '-')}-stories.png`)}
                            className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl btn-tactile text-primary text-xs font-bold transition-all cursor-pointer font-sans"
                          >
                            <Download className="w-3.5 h-3.5 text-accent-wine" />
                            <span>Baixar Stories (PNG)</span>
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* Direct Audio Player */}
                {hasAudio && (
                  <div className="mt-5 p-4 sm:p-5 rounded-2xl bg-surface-elevated border border-hairline text-primary shadow-sm">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-full bg-surface border border-hairline flex items-center justify-center text-accent-wine shadow-sm shrink-0">
                          <Volume2 className="w-5 h-5" />
                        </div>
                        <div>
                          <h4 className="text-sm font-bold text-primary font-sans">
                            {item.audioTitle || `Vinheta Solene em Áudio - ${item.name}`}
                          </h4>
                          <span className="text-xs text-secondary font-sans">
                            {audioUrl ? 'Áudio salvo' : 'Áudio indisponível'}
                          </span>
                        </div>
                      </div>


                    </div>

                    {/* Equalizer Bars */}
                    <div className="flex items-center justify-between gap-1 h-9 px-3 rounded-xl bg-surface mb-3 border border-hairline">
                      {Array.from({ length: 32 }).map((_, i) => (
                        <span
                          key={i}
                          className={`w-1 rounded-full transition-all ${
                            playingItemId === item.id
                              ? 'bg-red-600'
                              : 'bg-zinc-300 dark:bg-zinc-700'
                          }`}
                          style={{
                            height: playingItemId === item.id
                              ? `${Math.max(25, Math.sin(i * 0.7) * 85 + 35)}%`
                              : `${(i % 5 + 2) * 16}%`
                          }}
                        />
                      ))}
                    </div>

                    {/* Controls Row */}
                    <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-hairline">
                      <button
                        onClick={() => handlePlayAudio(item)}
                        disabled={!audioUrl}
                        className="flex items-center gap-2 px-5 py-2.5 rounded-xl btn-tactile-white text-xs font-bold transition-all shadow-sm active:scale-95 cursor-pointer font-sans"
                      >
                        {playingItemId === item.id ? (
                          <>
                            <Pause className="w-4 h-4" />
                            <span>Pausar Homenagem</span>
                          </>
                        ) : (
                          <>
                            <Play className="w-4 h-4 fill-current" />
                            <span>Ouvir Vinheta</span>
                          </>
                        )}
                      </button>

                      <button
                        onClick={() => handleDownloadAudio(item)}
                        disabled={!audioUrl}
                        className="flex items-center gap-2 px-4 py-2.5 rounded-xl btn-tactile text-primary text-xs font-semibold transition-all cursor-pointer font-sans"
                      >
                        <Download className="w-3.5 h-3.5 text-accent-wine" />
                        <span>Baixar Áudio (.wav)</span>
                      </button>
                    </div>
                  </div>
                )}

                {/* Details Summary Card */}
                {item.details && (
                  <div className="mt-4 p-3.5 rounded-xl bg-surface-elevated border border-hairline text-xs text-secondary space-y-1.5 font-sans">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {item.details.nascimento && (
                        <div><span className="text-muted">Nascimento:</span> <span className="text-primary font-semibold">{item.details.nascimento}</span></div>
                      )}
                      {item.details.falecimento && (
                        <div><span className="text-muted">Falecimento:</span> <span className="text-primary font-semibold">{item.details.falecimento}</span></div>
                      )}
                      {item.details.velorio && (
                        <div><span className="text-muted">Velório:</span> <span className="text-primary font-semibold">{item.details.velorio}</span></div>
                      )}
                      {item.details.sepultamento && (
                        <div><span className="text-muted">Sepultamento:</span> <span className="text-primary font-semibold">{item.details.sepultamento}</span></div>
                      )}
                    </div>
                    {item.details.mensagem && (
                      <p className="italic pt-2 mt-2 border-t border-hairline text-secondary">
                        {item.details.mensagem}
                      </p>
                    )}
                  </div>
                )}
              </motion.div>
            );
          })}
        </div>
      )}
    </div>
  );
};
