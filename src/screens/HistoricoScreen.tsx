import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { Radio, Download, Play, Pause, RefreshCw, Loader2, Database as DbIcon, Smartphone } from 'lucide-react';
import { ScreenId } from '../types';
import { MemorialApi } from '../lib/memorialApi';
import { UserAuth } from '../lib/userAuth';
import { formatDuration, jobView, describeError, JobView } from '../lib/chatState';
import { asciiFilename } from '../lib/ux';
import { cachedAudioBytes } from '../lib/audioCache';
import { mergeDeviceHistory, readDeviceHistory, saveDeviceHistory, DeviceHistoryRow } from '../lib/localHistory';
import { VoltarInicio } from '../components/VoltarInicio';

interface HistoricoScreenProps {
  onNavigate: (screen: ScreenId) => void;
  onOpenPix: () => void;
}

type RowSource = 'server' | 'cache';
export type UserSessionState = 'logged_in' | 'anonymous';

interface HistoryRow extends JobView {
  name: string;
  order: number;
  /** C3: título próprio da linha (vazio = sem título do usuário). */
  userTitle?: string;
}

const STATUS_TONE: Record<string, string> = {
  done: 'text-primary',
  failed: 'text-red-700 dark:text-red-400',
};

/** Linha da tela → registro do histórico permanente do dispositivo. */
function toDeviceRows(rows: HistoryRow[]): DeviceHistoryRow[] {
  return rows.map((row) => ({
    job_id: row.jobId,
    status: row.status === 'failed' ? 'failed' : 'done',
    artifact_url: row.artifactUrl,
    name: row.name,
    title: row.userTitle,
    duration_s: row.durationSeconds,
    engine_used: row.engineUsed,
    error: row.error,
  }));
}

/** Registro do dispositivo → linha da tela (sem servidor, o local é a fonte). */
function fromDeviceRow(row: DeviceHistoryRow, order: number): HistoryRow {
  return {
    jobId: row.job_id,
    status: row.status,
    statusLabel: row.status === 'failed' ? 'Falha na geração' : 'Vinheta pronta',
    error: row.error ?? null,
    durationSeconds: row.duration_s ?? null,
    duckMeasuredDb: null,
    lufs: null,
    engineUsed: row.engine_used ?? null,
    artifactUrl: row.artifact_url,
    adjustmentOf: null,
    name: row.name ?? 'Homenagem',
    order,
    userTitle: row.title,
  };
}

export const HistoricoScreen: React.FC<HistoricoScreenProps> = ({ onNavigate }) => {
  const apiRef = useRef<MemorialApi | null>(null);
  const getApi = useCallback(() => (apiRef.current ??= new MemorialApi()), []);
  const userAuthRef = useRef<UserAuth | null>(null);
  const getUserAuth = useCallback(() => (userAuthRef.current ??= new UserAuth()), []);

  const [rows, setRows] = useState<HistoryRow[]>([]);
  const [source, setSource] = useState<RowSource | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState('');
  // C3: sessão do usuário (login leve). `null` = ainda hidratando do storage.
  const [userSession, setUserSession] = useState<{ user_id: string; email: string | null } | null | undefined>(undefined);
  const [userEmail, setUserEmail] = useState('');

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
    const userAuth = getUserAuth();
    try {
      // C3/SPEC 007: logado → histórico por usuário (Supabase, todas as
      // sessões); anônimo → histórico da sessão corrente (fallback de sempre).
      const session = userAuth.hasSession() ? userAuth.getSession() : null;
      setUserSession(session ? { user_id: session.user_id, email: session.email } : null);
      let history: Awaited<ReturnType<typeof api.getHistory>>;
      let userTitleFor: (jobId: string) => string | undefined = () => undefined;
      if (session && !userAuth.isExpired()) {
        const vinhetas = await api.getUserHistory(session.access_token);
        history = vinhetas;
        userTitleFor = (jobId) => vinhetas.find((job) => job.job_id === jobId && (job as { user_title?: string }).user_title !== undefined)
          ? (vinhetas.find((job) => job.job_id === jobId) as { user_title?: string }).user_title
          : undefined;
        setSource('server');
      } else {
        if (userAuth.hasSession() && userAuth.isExpired()) {
          // Sessão de usuário expirada no dispositivo: volta a anônima (o
          // histórico remoto continua de pé — nada é apagado no Supabase).
          userAuth.endLocalSession();
          setUserSession(null);
        }
        history = await api.getHistory();
        setSource('server');
      }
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
        userTitle: userTitleFor(job.job_id),
      }));
      setRows(mapped);
      // C5/SPEC 007: o que o servidor entregou entra no histórico PERMANENTE
      // do dispositivo (sem TTL para o próprio visitante). Se o servidor
      // estiver fora (ou o TTL de 7 dias já apagou), o que o visitante criou
      // naquele navegador ainda aparece — as referências locais completam a
      // resposta do servidor (dedupe por job_id; servidor ganha quando diverge).
      try { saveDeviceHistory(window.localStorage, toDeviceRows(mapped)); } catch { /* storage bloqueado */ }
    } catch (err) {
      // C5: sem servidor, a resposta vem do dispositivo (histórico permanente).
      const local = readDeviceHistory(window.localStorage);
      if (local.length > 0) {
        setRows(local.map((row, index) => ({ ...fromDeviceRow(row, index), name: row.name ?? 'Homenagem' })));
        setSource('cache');
        setError('');
        return;
      }
      setRows([]);
      setSource(null);
      // RF4 (SPEC 007): a "cópia local" deixou de ser prometida ao usuário
      // (decisão do Kevinny) — a fonte é o servidor, e a mensagem diz isso.
      setError(`${describeError(err)}`);
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, [getApi, getUserAuth]);

  useEffect(() => { void loadFromServer(false); }, [loadFromServer]);

  const ensureAudio = useCallback(async (row: HistoryRow): Promise<{ url: string; bytes: Blob } | null> => {
    if (!row.artifactUrl) return null;
    const existing = audioCacheRef.current[row.jobId];
    if (existing) return existing;
    setAudioBusyId(row.jobId);
    setAudioError('');
    try {
      // C5/SPEC 007: o áudio fica salvo no navegador (Cache API) — replay sem
      // servidor. Cache faltando = baixa autenticada de sempre (fallback).
      const bytes = await cachedAudioBytes(row.artifactUrl, url => getApi().fetchArtifactBytes(url));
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
  const badge = useMemo(() => {
    if (userSession) return { label: 'Histórico da conta', tone: 'text-secondary' };
    if (source === 'server') return { label: 'Minhas homenagens', tone: 'text-secondary' };
    if (source === 'cache') return { label: 'Neste navegador', tone: 'text-secondary' };
    return { label: 'Sem dados', tone: 'text-secondary' };
  }, [userSession, source]);

  // C5/SPEC 007 (pedido do Kevinny): SEM login no fluxo visível. O visitante
  // abre e conversa; o histórico é dele por estar no MESMO navegador
  // (device-id + localStorage). A rota `#entrar` (C3) segue no código como
  // opção futura, mas nada na UI principal a inicia — por isso não há mais
  // botões "Entrar"/"Sair" aqui.

  return (
    <div className="flex flex-col w-full h-full min-h-[calc(100vh-120px)] md:min-h-[calc(100vh-80px)] px-4 sm:px-8 lg:px-12 py-6 max-w-5xl mx-auto font-sans animate-fadeIn">
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 mb-6 pb-6 border-b border-hairline">
        <div className="min-w-0">
          <div className="mb-3">
            <VoltarInicio onNavigate={() => onNavigate('home')} />
          </div>
          {/* RF4 (SPEC 007): badges do H1 quebram de forma controlada < 360px —
              `min-w-0` no título (o texto encolhe antes de empurrar o badge) e
              `truncate` para nunca estourar a linha. */}
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl sm:text-3xl font-extrabold text-primary tracking-tight font-sans min-w-0 truncate">
              Meu Histórico de Homenagens
            </h1>
            <span className="shrink-0 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-surface-elevated border border-hairline text-secondary font-sans">
              {rows.length} {rows.length === 1 ? 'geração' : 'gerações'}
            </span>
            <span className={`shrink-0 inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[13px] font-bold bg-surface-elevated border border-hairline font-sans ${badge.tone}`}>
              {source === 'cache' ? <Smartphone className="w-3 h-3" /> : <DbIcon className="w-3 h-3" />}
              <span>{badge.label}</span>
            </span>
          </div>
          <p className="text-xs sm:text-sm text-secondary mt-1 font-sans">
            {userSession
              ? `Homenagens da sua conta (${userSession.email ?? 'e-mail'}).`
              : 'Suas homenagens ficam guardadas neste navegador. O áudio também — dá para ouvir de novo mesmo depois de fechar a aba.'}
          </p>
        </div>

        <div className="flex items-center gap-2 self-end sm:self-auto">
          <button
            onClick={() => void loadFromServer(true)}
            disabled={isRefreshing}
            className="min-h-11 flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold text-secondary hover:text-primary btn-tactile transition-colors cursor-pointer font-sans disabled:opacity-50"
            title="Buscar minhas homenagens"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
            <span>{isRefreshing ? 'Consultando...' : 'Atualizar'}</span>
          </button>
        </div>
      </div>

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
                          <span className="px-2 py-0.5 rounded-full text-[13px] font-bold bg-surface-elevated border border-hairline text-secondary">Salva neste navegador</span>
                        )}
                      </div>
                      <h3 className="text-lg sm:text-xl font-bold text-primary font-sans">{row.userTitle || row.name}</h3>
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
    </div>
  );
};
