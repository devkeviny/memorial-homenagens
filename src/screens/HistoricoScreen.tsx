import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { Radio, Trash2, Download, Play, Pause, ArrowLeft, RefreshCw, Loader2, AlertTriangle, Database as DbIcon } from 'lucide-react';
import { ScreenId } from '../types';
import { MemorialApi } from '../lib/memorialApi';
import { formatDuration, jobView, describeError, JobView } from '../lib/chatState';
import { asciiFilename } from '../lib/ux';

interface HistoricoScreenProps {
  onNavigate: (screen: ScreenId) => void;
  onOpenPix: () => void;
}

type RowSource = 'server' | 'cache';

interface HistoryRow extends JobView {
  name: string;
  order: number;
}

interface CacheEnvelope {
  cachedAt: string;
  rows: HistoryRow[];
}

const CACHE_KEY = 'memorial_historico_cache_v2';

const STATUS_TONE: Record<string, string> = {
  done: 'text-primary',
  failed: 'text-red-700 dark:text-red-400',
};

function readCache(): CacheEnvelope | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const envelope = parsed as Partial<CacheEnvelope>;
    if (typeof envelope.cachedAt !== 'string' || !Array.isArray(envelope.rows)) return null;
    return {
      cachedAt: envelope.cachedAt,
      rows: envelope.rows.filter((row): row is HistoryRow => Boolean(row) && typeof row === 'object' && typeof (row as HistoryRow).jobId === 'string'),
    };
  } catch {
    return null;
  }
}

function writeCache(rows: HistoryRow[]): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ cachedAt: new Date().toISOString(), rows } satisfies CacheEnvelope));
  } catch { /* storage cheio/desabilitado: o histórico do servidor continua sendo a fonte */ }
}

function clearCache(): void {
  try { localStorage.removeItem(CACHE_KEY); } catch { /* nada a limpar */ }
}

function formatCachedAt(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return 'horário desconhecido';
  return new Date(parsed).toLocaleString('pt-BR');
}

export const HistoricoScreen: React.FC<HistoricoScreenProps> = ({ onNavigate }) => {
  const apiRef = useRef<MemorialApi | null>(null);
  const getApi = useCallback(() => (apiRef.current ??= new MemorialApi()), []);

  const [rows, setRows] = useState<HistoryRow[]>([]);
  const [source, setSource] = useState<RowSource | null>(null);
  const [cachedAt, setCachedAt] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState('');

  const [playingId, setPlayingId] = useState<string | null>(null);
  const [audioBusyId, setAudioBusyId] = useState<string | null>(null);
  const [audioError, setAudioError] = useState('');
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const objectUrlsRef = useRef<string[]>([]);
  // Cachê síncrono (ref) por job: download/play usam o mesmo bytes recém-baixado
  // sem depender do estado do React (que só atualiza no próximo render).
  const audioCacheRef = useRef<Record<string, { url: string; bytes: Blob }>>({});

  const releaseAudio = useCallback(() => {
    if (audioRef.current) { audioRef.current.pause(); audioRef.current = null; }
    for (const url of objectUrlsRef.current) URL.revokeObjectURL(url);
    objectUrlsRef.current = [];
    audioCacheRef.current = {};
    setPlayingId(null);
  }, []);

  useEffect(() => () => releaseAudio(), [releaseAudio]);

  const loadFromServer = useCallback(async (isManual: boolean) => {
    if (isManual) setIsRefreshing(true); else setIsLoading(true);
    setError('');
    const api = getApi();
    try {
      const history = await api.getHistory();
      let name = 'Homenagem';
      try {
        const state = await api.getState();
        const data = state.data as { nome?: unknown } | undefined;
        if (data && typeof data.nome === 'string' && data.nome.trim()) name = data.nome;
      } catch { /* nome é complementar; o job continua sendo exibido */ }
      const mapped: HistoryRow[] = history.map((job, index) => ({
        ...jobView(job),
        name,
        order: index,
      }));
      setRows(mapped);
      setSource('server');
      setCachedAt(null);
      writeCache(mapped);
    } catch (err) {
      const cached = readCache();
      if (cached && cached.rows.length > 0) {
        setRows(cached.rows);
        setSource('cache');
        setCachedAt(cached.cachedAt);
        setError(`Não conseguimos buscar suas homenagens agora. Mostrando a cópia guardada neste aparelho.`);
      } else {
        setRows([]);
        setSource(null);
        setCachedAt(null);
        setError(`${describeError(err)} Não há cópia guardada neste aparelho para mostrar.`);
      }
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, [getApi]);

  useEffect(() => { void loadFromServer(false); }, [loadFromServer]);

  const ensureAudio = useCallback(async (row: HistoryRow): Promise<{ url: string; bytes: Blob } | null> => {
    if (!row.artifactUrl) return null;
    const existing = audioCacheRef.current[row.jobId];
    if (existing) return existing;
    setAudioBusyId(row.jobId);
    setAudioError('');
    try {
      const bytes = await getApi().fetchArtifactBytes(row.artifactUrl);
      const url = URL.createObjectURL(bytes);
      objectUrlsRef.current.push(url);
      const entry = { url, bytes };
      audioCacheRef.current = { ...audioCacheRef.current, [row.jobId]: entry };
      return entry;
    } catch (err) {
      setAudioError(describeError(err));
      return null;
    } finally {
      setAudioBusyId(null);
    }
  }, [getApi]);

  const togglePlay = async (row: HistoryRow) => {
    if (!row.artifactUrl) return;
    if (playingId === row.jobId) {
      audioRef.current?.pause();
      setPlayingId(null);
      return;
    }
    const cached = await ensureAudio(row);
    if (!cached) return;
    if (audioRef.current) audioRef.current.pause();
    const audio = new Audio(cached.url);
    audioRef.current = audio;
    audio.onended = () => setPlayingId(null);
    try {
      await audio.play();
      setPlayingId(row.jobId);
    } catch {
      setPlayingId(null);
      setAudioError('O navegador bloqueou a reprodução. Toque novamente para ouvir.');
    }
  };

  const download = async (row: HistoryRow) => {
    if (!row.artifactUrl) return;
    const cached = await ensureAudio(row);
    if (!cached) return;
    const extension = cached.bytes.type.includes('mpeg') ? 'mp3' : 'wav';
    const anchor = document.createElement('a');
    anchor.href = cached.url;
    anchor.download = `homenagem-${asciiFilename(row.name || 'memorial')}-${row.jobId.slice(0, 8)}.${extension}`;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
  };

  /** Item 10: a confirmação sai do window.confirm nativo e vai para um
      diálogo do tema (role=dialog aria-modal, ESC e clique-fora fecham). */
  const [confirmClear, setConfirmClear] = useState(false);
  const confirmClearRef = useRef<HTMLDivElement | null>(null);
  const confirmButtonRef = useRef<HTMLButtonElement | null>(null);

  const handleClearCache = () => {
    setConfirmClear(true);
  };

  useEffect(() => {
    if (!confirmClear) return;
    confirmClearRef.current?.querySelector<HTMLElement>('button')?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setConfirmClear(false);
        confirmButtonRef.current?.focus();
        return;
      }
      if (event.key !== 'Tab' || !confirmClearRef.current) return;
      const focusables = Array.from(
        confirmClearRef.current.querySelectorAll<HTMLElement>('button:not([disabled])')
      );
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (event.shiftKey && (active === first || !confirmClearRef.current.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [confirmClear]);

  const performClearCache = () => {
    clearCache();
    if (source === 'cache') { setRows([]); setSource(null); setCachedAt(null); }
    setConfirmClear(false);
    confirmButtonRef.current?.focus();
  };

  const badge = useMemo(() => {
    if (source === 'server') return { label: 'Minhas homenagens', tone: 'text-secondary' };
    if (source === 'cache') return { label: 'Cópia guardada neste aparelho', tone: 'text-red-700 dark:text-red-400' };
    return { label: 'Sem dados', tone: 'text-secondary' };
  }, [source]);

  return (
    <div className="flex flex-col w-full h-full min-h-[calc(100vh-120px)] md:min-h-[calc(100vh-80px)] px-4 sm:px-8 py-6 max-w-5xl mx-auto font-sans animate-fadeIn">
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
              {rows.length} {rows.length === 1 ? 'geração' : 'gerações'}
            </span>
            <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[13px] font-bold bg-surface-elevated border border-hairline font-sans ${badge.tone}`}>
              <DbIcon className="w-3 h-3" />
              <span>{badge.label}</span>
            </span>
          </div>
          <p className="text-xs sm:text-sm text-secondary mt-1 font-sans">
            Suas homenagens ficam guardadas por 7 dias e depois são apagadas automaticamente. Se não conseguirmos buscá-las agora, mostramos a cópia guardada neste aparelho.
          </p>
        </div>

        <div className="flex items-center gap-2 self-end sm:self-auto">
          <button
            onClick={() => void loadFromServer(true)}
            disabled={isRefreshing}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold text-secondary hover:text-primary btn-tactile transition-colors cursor-pointer font-sans disabled:opacity-50"
            title="Buscar minhas homenagens"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
            <span>{isRefreshing ? 'Consultando...' : 'Atualizar'}</span>
          </button>
          <button
            ref={confirmButtonRef}
            onClick={handleClearCache}
            className="flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold text-secondary hover:text-red-600 dark:hover:text-red-400 btn-tactile transition-colors cursor-pointer font-sans"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Limpar cópia local</span>
          </button>
        </div>
      </div>

      {source === 'cache' && cachedAt && (
        <div role="alert" className="mb-4 p-3.5 rounded-xl border border-amber-300 bg-surface text-xs text-secondary flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
          <span>
            Cópia guardada neste aparelho em <strong className="text-primary">{formatCachedAt(cachedAt)}</strong> — pode estar desatualizada.
          </span>
        </div>
      )}
      {error && <p role="alert" className="mb-4 p-3.5 rounded-xl border border-red-300 text-red-700 bg-surface text-xs sm:text-sm">{error}</p>}
      {audioError && <p role="alert" className="mb-4 p-3.5 rounded-xl border border-red-300 text-red-700 bg-surface text-xs sm:text-sm">{audioError}</p>}

      {isLoading ? (
        <div className="flex flex-col items-center justify-center p-12 text-center rounded-3xl bg-surface border border-hairline card-tactile my-auto">
          <Loader2 className="w-8 h-8 text-accent-wine animate-spin mb-3" />
          <p className="text-sm font-bold text-primary font-sans">Carregando homenagens...</p>
          <span className="text-xs text-secondary mt-1 font-sans">Consultando o histórico da sua sessão</span>
        </div>
      ) : rows.length === 0 ? (
        <div className="flex flex-col items-center justify-center p-12 text-center rounded-3xl bg-surface border border-hairline card-tactile my-auto">
          <div className="w-16 h-16 rounded-full bg-surface-elevated border border-hairline flex items-center justify-center text-accent-wine mb-4 shadow-sm">
            <Radio className="w-8 h-8" />
          </div>
          <h2 className="text-xl font-bold text-primary mb-2 font-sans">Nenhuma homenagem gerada ainda</h2>
          <p className="text-xs sm:text-sm text-secondary max-w-md mb-6 leading-relaxed font-sans">
            Quando a homenagem for gerada no atendimento, ela aparece aqui com o áudio para ouvir e baixar.
          </p>
          <button
            onClick={() => onNavigate('chat')}
            className="px-6 py-3 rounded-xl btn-tactile-white text-xs sm:text-sm font-semibold transition-all cursor-pointer font-sans"
          >
            Criar Minha Primeira Homenagem
          </button>
        </div>
      ) : (
        <div className="space-y-5">
          {rows.map((row, index) => {
            const isPlaying = playingId === row.jobId;
            const hasAudio = Boolean(row.artifactUrl);
            return (
              <motion.div
                key={row.jobId}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.2, delay: index * 0.04 }}
                className="flex flex-col p-5 sm:p-7 rounded-3xl bg-surface border border-hairline shadow-sm card-tactile gap-4"
              >
                <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 pb-4 border-b border-hairline">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-surface-elevated border border-hairline flex items-center justify-center text-primary shadow-sm">
                      <Radio className="w-5 h-5 text-accent-wine" />
                    </div>
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[13px] font-bold tracking-wide uppercase text-accent-wine font-sans">Homenagem em áudio</span>
                        <span className="px-2 py-0.5 rounded-full text-[13px] font-bold bg-surface-elevated border border-hairline text-secondary">
                          {row.adjustmentOf ? 'Ajuste de outra geração' : 'Geração original'}
                        </span>
                        {source === 'cache' && (
                          <span className="px-2 py-0.5 rounded-full text-[13px] font-bold bg-surface-elevated border border-hairline text-red-700 dark:text-red-400">Cópia local</span>
                        )}
                      </div>
                      <h3 className="text-lg sm:text-xl font-bold text-primary font-sans">{row.name}</h3>
                      <p className="text-[13px] text-muted break-all">Homenagem em áudio</p>
                    </div>
                  </div>
                  <div className="text-xs text-secondary font-sans text-right">
                    <p className={`font-semibold ${STATUS_TONE[row.status] ?? 'text-primary'}`}>{row.statusLabel}</p>
                    <p>{formatDuration(row.durationSeconds)}</p>
                    {row.durationSeconds !== null && <p>{formatDuration(row.durationSeconds)}</p>}
                  </div>
                </div>

                {row.error && <p className="text-xs text-red-700 dark:text-red-400">Erro do serviço: {row.error}</p>}

                <div className="flex flex-wrap items-center gap-2 text-xs text-secondary">
                  <details className="w-full">
                    <summary className="min-h-11 flex items-center cursor-pointer text-[13px] text-secondary">Detalhes técnicos</summary>
                    <div className="flex flex-wrap items-center gap-2 pt-2 text-[13px] text-secondary">
                      <span className="px-2.5 py-1 rounded-full bg-surface-elevated border border-hairline break-all">Identificador: {row.jobId}</span>
                      {row.engineUsed && <span className="px-2.5 py-1 rounded-full bg-surface-elevated border border-hairline">Motor de voz: {row.engineUsed}</span>}
                      {row.duckMeasuredDb !== null && <span className="px-2.5 py-1 rounded-full bg-surface-elevated border border-hairline">Abaixamento da trilha: {row.duckMeasuredDb} dB</span>}
                      {row.lufs !== null && <span className="px-2.5 py-1 rounded-full bg-surface-elevated border border-hairline">Volume médio (LUFS): {row.lufs}</span>}
                    </div>
                  </details>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <button
                    onClick={() => void togglePlay(row)}
                    disabled={!hasAudio || audioBusyId === row.jobId}
                    className="min-h-11 flex items-center gap-2 px-5 py-2.5 rounded-xl btn-tactile-white text-sm font-bold transition-all shadow-sm active:scale-95 cursor-pointer font-sans disabled:opacity-50"
                  >
                    {audioBusyId === row.jobId ? <Loader2 className="w-4 h-4 animate-spin" /> : isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                    <span>{isPlaying ? 'Pausar' : 'Ouvir'}</span>
                  </button>
                  <button
                    onClick={() => void download(row)}
                    disabled={!hasAudio}
                    className="min-h-11 flex items-center gap-2 px-4 py-2.5 rounded-xl btn-tactile text-primary text-sm font-semibold transition-all cursor-pointer font-sans disabled:opacity-50"
                  >
                    <Download className="w-3.5 h-3.5 text-accent-wine" />
                    <span>Baixar</span>
                  </button>
                  {!hasAudio && <span className="text-[13px] text-secondary font-sans">O áudio ainda não está disponível para esta homenagem.</span>}
                </div>
              </motion.div>
            );
          })}
        </div>
      )}

      {/* Item 10: confirmação de limpeza no tema, como diálogo modal —
          nada de window.confirm nativo. */}
      {confirmClear && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 dark:bg-black/85 backdrop-blur-md animate-fadeIn"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setConfirmClear(false);
              confirmButtonRef.current?.focus();
            }
          }}
        >
          <div
            ref={confirmClearRef}
            role="dialog"
            aria-modal="true"
            aria-label="Confirmar limpeza da cópia local"
            className="w-full max-w-sm p-6 rounded-2xl bg-surface border border-hairline card-tactile text-primary shadow-2xl"
          >
            <h2 className="text-base font-bold font-sans text-primary mb-2">Limpar cópia local?</h2>
            <p className="text-sm text-secondary leading-relaxed font-sans mb-5">
              A cópia guardada neste aparelho será apagada. Suas homenagens continuam guardadas por 7 dias no servidor.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setConfirmClear(false);
                  confirmButtonRef.current?.focus();
                }}
                className="min-h-11 px-4 py-2.5 rounded-xl btn-tactile text-sm font-semibold text-secondary hover:text-primary transition-colors cursor-pointer font-sans"
              >
                Manter cópia
              </button>
              <button
                type="button"
                onClick={performClearCache}
                className="min-h-11 px-4 py-2.5 rounded-xl btn-tactile-red text-sm font-bold transition-colors cursor-pointer font-sans"
              >
                Limpar cópia
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
