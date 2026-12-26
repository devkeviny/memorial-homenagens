import { useEffect, useRef, useState } from 'react';
import { Play, Pause, Mic } from 'lucide-react';
import { motion, useReducedMotion } from 'framer-motion';
import { CHAT_PALETTE, VOICE_NOTE, analyzeAudio } from '../lib/chatShell';
import { CHAT_RECORDING_LABEL, formatAudioSeconds } from '../lib/whatsappChat';

/**
 * Nota de voz do agente (26/dez/2026): bolha PRÓPRIA, como a nota de voz do
 * WhatsApp — tocar/pausar, tempo, progresso e waveform da amplitude REAL do
 * áudio (não barras decorativas). O texto é uma mensagem; a voz é a seguinte.
 *
 * O áudio não toca sozinho: a pessoa aperta. Enquanto o servidor gera, a
 * bolha mostra "gravando áudio…" e vira nota quando fica pronta. Se a fala
 * falhar, a bolha some e o texto da mensagem anterior continua lá.
 */

export type VoiceNoteState = {
  key: string;
  status: 'pending' | 'ready' | 'unavailable';
  url?: string;
  durationS?: number;
  reason?: string;
};

type Props = {
  state: VoiceNoteState;
  /** Baixa os bytes autenticados do artefato (a sessão dona). */
  fetchBytes: (url: string) => Promise<Blob>;
  /** Só uma nota toca por vez: id da nota tocando no chat. */
  playingId: string | null;
  onPlayingChange: (id: string | null) => void;
  onDuration?: (seconds: number) => void;
  /** Chamado quando a nota não pode tocar (o chat avisa honestamente). */
  onUnavailable: (motivo: string) => void;
  id: string;
};

/** Alturas fixas usadas até a waveform real chegar (e se a decodificação falhar). */
const FALLBACK = new Array(VOICE_NOTE.barras).fill(0).map((_, i) => 0.25 + 0.55 * Math.abs(Math.sin(i * 0.9 + 0.4)));

export function VoiceNote({ state, fetchBytes, playingId, onPlayingChange, onDuration, onUnavailable, id }: Props) {
  const tocando = playingId === id;
  const reduz = useReducedMotion() ?? false;
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const urlRef = useRef<string | null>(null);
  const bytesCache = useRef<Blob | null>(null);
  const [progresso, setProgresso] = useState(0); // 0..1
  const [duracao, setDuracao] = useState<number | null>(state.durationS ?? null);
  const [waveform, setWaveform] = useState<number[] | null>(null);
  const [carregando, setCarregando] = useState(false);

  // baixa e decodifica a waveform UMA vez, quando a nota fica pronta
  useEffect(() => {
    if (state.status !== 'ready' || !state.url || waveform) return;
    let cancelado = false;
    void (async () => {
      try {
        const bytes = await fetchBytes(state.url!);
        if (cancelado) return;
        bytesCache.current = bytes;
        const buffer = await bytes.arrayBuffer();
        // UMA decodificação para amplitude e duração (B1 do parecer do PR #16).
        const analise = await analyzeAudio(buffer, VOICE_NOTE.barras);
        if (cancelado) return;
        if (analise.amplitude) setWaveform(analise.amplitude);
        // duração real sem precisar tocar (a nota nasce com o tempo certo)
        if (duracao === null && analise.duracao !== null) {
          setDuracao(analise.duracao);
          onDuration?.(analise.duracao);
        }
      } catch {
        /* a nota continua tocando sem waveform; nada de erro para o visitante */
      }
    })();
    return () => { cancelado = true; };
  }, [state.status, state.url, waveform, fetchBytes]);

  useEffect(() => () => {
    // unmount: libera o objeto de áudio e para o som
    audioRef.current?.pause();
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
  }, []);

  const alternar = async () => {
    if (tocando) {
      audioRef.current?.pause();
      onPlayingChange(null);
      return;
    }
    setCarregando(true);
    try {
      let bytes = bytesCache.current;
      if (!bytes) {
        bytes = await fetchBytes(state.url!);
        bytesCache.current = bytes;
      }
      if (!audioRef.current) {
        const url = URL.createObjectURL(bytes);
        urlRef.current = url;
        const elemento = new Audio(url);
        elemento.ontimeupdate = () => {
          if (elemento.duration && Number.isFinite(elemento.duration)) {
            setDuracao(elemento.duration);
            onDuration?.(elemento.duration);
          }
          setProgresso(elemento.duration ? elemento.currentTime / elemento.duration : 0);
        };
        elemento.onended = () => { onPlayingChange(null); setProgresso(0); };
        elemento.onerror = () => onUnavailable('não foi possível tocar a voz');
        elemento.onloadedmetadata = () => {
          if (Number.isFinite(elemento.duration)) { setDuracao(elemento.duration); onDuration?.(elemento.duration); }
        };
        audioRef.current = elemento;
      }
      await audioRef.current.play();
      onPlayingChange(id);
    } catch {
      onUnavailable('não foi possível tocar a voz');
    } finally {
      setCarregando(false);
    }
  };

  // --- estados da bolha -----------------------------------------------------
  if (state.status === 'pending') {
    return (
      <div className={`flex items-center gap-2 px-3 py-2 rounded-2xl rounded-tl-sm ${CHAT_PALETTE.agente}`} data-voice-note="pending" role="status">
        <Mic className="w-4 h-4 animate-pulse text-secondary" aria-hidden="true" />
        <span className="text-[13px] text-secondary">{CHAT_RECORDING_LABEL}</span>
      </div>
    );
  }
  if (state.status === 'unavailable') return null;

  const barras = waveform ?? FALLBACK;
  const tocada = Math.round(progresso * barras.length);

  return (
    <div
      className={`flex items-center gap-2.5 px-3 py-2 rounded-2xl rounded-tl-sm ${CHAT_PALETTE.agente}`}
      data-voice-note="ready"
      data-waveform-source={waveform ? 'audio' : 'fallback'}
      data-progress={progresso.toFixed(3)}
    >
      <button
        type="button"
        onClick={() => { void alternar(); }}
        aria-label={tocando ? 'Pausar a nota de voz' : 'Ouvir a nota de voz'}
        aria-pressed={tocando}
        disabled={carregando}
        data-voice-play
        className={`relative isolate w-11 h-11 -ml-1 flex items-center justify-center rounded-full shrink-0 ${CHAT_PALETTE.acento} ${CHAT_PALETTE.foco}`}
      >
        {/* Alvo de toque de 44 px; o círculo desenhado segue com 40 px (desenho da bolha inalterado).
            `isolate` (isolation: isolate) é obrigatório: sem contexto de empilhamento o `-z-10` do
            span cairia atrás do fundo da bolha e o disco não seria pintado (R1/B4 do parecer do PR #16). */}
        <span aria-hidden="true" className="absolute inset-[2px] rounded-full bg-surface-elevated -z-10" />
        {tocando ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
      </button>
      <div className="flex flex-col gap-1 min-w-0 flex-1">
        <span className="flex items-center gap-[2px] h-[22px]" aria-hidden="true" data-audio-waveform={tocando ? 'playing' : 'idle'}>
          {barras.map((altura, i) => (
            <motion.span
              key={i}
              className="w-[3px] rounded-full"
              style={{ height: `${VOICE_NOTE.alturaMin + altura * VOICE_NOTE.alturaMax}px` }}
              initial={false}
              animate={{ backgroundColor: i < tocada ? 'var(--accent-wine)' : 'var(--text-muted)' }}
              transition={reduz ? { duration: 0 } : { duration: 0.12 }}
            />
          ))}
        </span>
        <div className="flex items-center justify-between text-[12px] text-secondary tabular-nums">
          <span data-voice-current>{tocando ? formatAudioSeconds(progresso * (duracao ?? 0)) : (duracao ? formatAudioSeconds(duracao) : 'Ouvir')}</span>
          <span className="flex items-center gap-1"><Mic className="w-3 h-3" aria-hidden="true" />nota de voz</span>
        </div>
        {/* Seek de verdade (teclado/leitor de tela); visualmente o progresso é a waveform pintada. */}
        <input
          type="range"
          min={0}
          max={1000}
          value={Math.round(progresso * 1000)}
          aria-label="Posição da nota de voz"
          onChange={e => {
            const alvo = audioRef.current;
            if (!alvo || !alvo.duration) return;
            alvo.currentTime = (Number(e.target.value) / 1000) * alvo.duration;
            setProgresso(Number(e.target.value) / 1000);
          }}
          className="sr-only"
        />
      </div>
    </div>
  );
}
