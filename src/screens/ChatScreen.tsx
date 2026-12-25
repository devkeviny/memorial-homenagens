import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft, CheckCircle2, Heart, Send, Mic, MicOff, ImagePlus, RefreshCw, Play, Pause, Download, Loader2, X,
} from 'lucide-react';
import { ScreenId } from '../types';
import { MemorialApi, MemorialCard, MemorialResponse, MemorialJob, VoicesResponse } from '../lib/memorialApi';
import {
  describeError, formatDuration, hydrateSession, jobView, nextPollDecision, readChatResponse, JobView,
} from '../lib/chatState';
import {
  approvedVoices, canConfirmVoice, cardVoice, voiceSelectionState, withVoiceSelection, withoutVoiceSelection, VoiceOption, VoiceMode,
} from '../lib/voiceSelection';
import {
  composeDictationText, dictationAvailable, initialDictationState, reduceDictation, DictationState, DictationEvent,
} from '../lib/dictation';
import {
  VERSION_CONFLICT_NOTICE, VOZ_FEMININA, VOZ_MASCULINA, asciiFilename, collectedFieldLabels,
  dateFieldError, humanStatus, isVersionConflict, maskDateBR, resumeNotice, voiceGenderFromVoz, voiceGenderLabel,
} from '../lib/ux';
import { renderSolemnArtAsync } from '../utils/canvasHelper';
import { DynamicOrb } from '../components/DynamicOrb';
import BlurText from '../components/BlurText/BlurText';
import { ImageTouchModal } from '../components/ImageTouchModal';

interface ChatScreenProps { onNavigate: (screen: ScreenId) => void; onOpenPix: () => void }
type Message = { id: number; sender: 'user' | 'assistant'; text: string };

/** Campos de texto do card. Datas e voz têm controle próprio (máscara e seleção). */
const fields: { key: keyof MemorialCard; label: string }[] = [
  { key: 'nome', label: 'Nome' }, { key: 'apelido', label: 'Apelido (opcional)' }, { key: 'nascimento', label: 'Nascimento' },
  { key: 'falecimento', label: 'Falecimento' }, { key: 'cidade', label: 'Cidade' },
  { key: 'velorio', label: 'Velório' }, { key: 'sepultamento', label: 'Sepultamento' },
  { key: 'mensagem', label: 'Mensagem' },
];
const DATE_KEYS: ReadonlySet<string> = new Set(['nascimento', 'falecimento']);
/** Transcrição local da conversa desta aba (retomada honesta após reload/voltar). */
const TRANSCRIPT_KEY = 'memorial_conversation_v1';
const POLL_READABLE_CAP = 20;
const AUTO_POLL_HUMAN_NOTICE = 'Estamos preparando sua homenagem — leva cerca de 1 minuto. Você pode fechar esta tela que continuamos por aqui.';

const POLL_INTERVAL_MS = 5000;
const POLL_MAX_ATTEMPTS = 20;

/** Textos exatos das duas ações rápidas do chat (ordem do Kevinny, 24/dez/2026). */
export const MUSIC_ACTION_LABEL = 'Eu quero a música';
export const IMAGE_ACTION_LABEL = 'Eu quero a imagem';
const MUSIC_ACTION_TEXT = 'Eu quero a música na homenagem.';
const IMAGE_ACTION_NOTICE = 'As artes em imagem (Feed 3:4, Stories 9:16 e foto de perfil) ficam na área de Postagens do site. Este atendimento por mensagem gera a vinheta narrada; para a imagem, abra as Postagens quando quiser.';

/** Tipos mínimos do reconhecimento de fala do navegador (ditado apenas; nada é gravado). */
interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onstart: ((event: unknown) => void) | null;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal?: boolean }> }) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: ((event: unknown) => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function speechRecognitionCtor(scope: unknown): SpeechRecognitionCtor | null {
  if (!scope || typeof scope !== 'object') return null;
  const s = scope as Record<string, unknown>;
  const ctor = s.SpeechRecognition ?? s.webkitSpeechRecognition;
  return typeof ctor === 'function' ? (ctor as SpeechRecognitionCtor) : null;
}

export const ChatScreen: React.FC<ChatScreenProps> = ({ onNavigate, onOpenPix }) => {
  const apiRef = useRef<MemorialApi | null>(null);
  const getApi = () => (apiRef.current ??= new MemorialApi());

  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [hydrating, setHydrating] = useState(true);
  const [status, setStatus] = useState<string>('');

  const [card, setCard] = useState<MemorialCard | null>(null);
  const [draft, setDraft] = useState<MemorialCard | null>(null);
  const [version, setVersion] = useState<number | null>(null);
  const [editing, setEditing] = useState(false);

  const [voices, setVoices] = useState<VoicesResponse | null>(null);
  const [voicesError, setVoicesError] = useState('');
  const [voiceBusy, setVoiceBusy] = useState(false);

  const [job, setJob] = useState<JobView | null>(null);
  const [autoPoll, setAutoPoll] = useState(false);
  const [pollAttempts, setPollAttempts] = useState(0);

  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioBytes, setAudioBytes] = useState<Blob | null>(null);
  const [audioBusy, setAudioBusy] = useState(false);
  const [audioError, setAudioError] = useState('');
  const [playing, setPlaying] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const objectUrlRef = useRef<string | null>(null);

  const [attachedPhoto, setAttachedPhoto] = useState<string | null>(null);
  const [rawPhoto, setRawPhoto] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [imageHint, setImageHint] = useState(false);
  const [artFeed, setArtFeed] = useState<string | null>(null);
  const [artStory, setArtStory] = useState<string | null>(null);
  const [artBusy, setArtBusy] = useState(false);
  const [artError, setArtError] = useState('');

  const [dictation, setDictation] = useState<DictationState>(() => initialDictationState());
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  /** Texto do campo no instante em que o ditado começou; o segmento ditado o substitui. */
  const dictationBaseRef = useRef('');

  const nextId = useRef(0);
  const append = useCallback((sender: Message['sender'], text: string) => {
    setMessages(previous => [...previous, { id: ++nextId.current, sender, text }]);
  }, []);

  // Guarda a conversa desta aba: se a página recarregar no meio do atendimento,
  // o visitante reencontra o que já conversou (o servidor mantém o progresso).
  useEffect(() => {
    if (messages.length === 0) return;
    try {
      const last = messages[messages.length - 1];
      if (last) window.sessionStorage.setItem(TRANSCRIPT_KEY, JSON.stringify(messages.slice(-40)));
    } catch { /* aba sem storage: a conversa vive só na tela */ }
  }, [messages]);

  const restoreTranscript = useCallback(() => {
    try {
      const raw = window.sessionStorage.getItem(TRANSCRIPT_KEY);
      if (!raw) return 0;
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return 0;
      const restored: Message[] = [];
      for (const item of parsed) {
        if (!item || typeof item !== 'object') continue;
        const record = item as { sender?: unknown; text?: unknown };
        if ((record.sender !== 'user' && record.sender !== 'assistant') || typeof record.text !== 'string') continue;
        restored.push({ id: ++nextId.current, sender: record.sender, text: record.text });
      }
      if (restored.length > 0) { setMessages(restored); return restored.length; }
      return 0;
    } catch {
      return 0;
    }
  }, []);

  const releaseAudio = useCallback(() => {
    if (audioRef.current) { audioRef.current.pause(); audioRef.current = null; }
    if (objectUrlRef.current) { URL.revokeObjectURL(objectUrlRef.current); objectUrlRef.current = null; }
    setPlaying(false);
    setAudioUrl(null);
    setAudioBytes(null);
  }, []);

  useEffect(() => () => {
    releaseAudio();
    recognitionRef.current?.abort?.();
    recognitionRef.current = null;
  }, [releaseAudio]);

  const loadAudioFromArtifact = useCallback(async (artifactUrl: string) => {
    setAudioBusy(true);
    setAudioError('');
    try {
      const bytes = await getApi().fetchArtifactBytes(artifactUrl);
      // Os bytes mudaram: o player antigo aponta para a URL revogada; descartar
      // antes de trocar evita tocar uma object URL já revogada.
      if (audioRef.current) { audioRef.current.pause(); audioRef.current = null; }
      setPlaying(false);
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
      const url = URL.createObjectURL(bytes);
      objectUrlRef.current = url;
      setAudioBytes(bytes);
      setAudioUrl(url);
    } catch (err) {
      releaseAudio();
      setAudioError(describeError(err));
    } finally {
      setAudioBusy(false);
    }
  }, [releaseAudio]);

  // --- Hidratação ao recarregar (estado real do memorial-api) + catálogo de vozes ---
  useEffect(() => {
    let cancelled = false;
    const bootstrap = async () => {
      const api = getApi();
      try {
        const catalog = await api.getVoices();
        if (!cancelled) { setVoices(catalog); setVoicesError(''); }
      } catch (err) {
        if (!cancelled) setVoicesError(describeError(err));
      }
      if (api.hasSession()) {
        try {
          const state = await api.getState();
          if (cancelled) return;
          const hydrated = hydrateSession(state);
          // Retomada honesta: devolve a conversa desta aba e diz o que já foi informado.
          const restored = restoreTranscript();
          if (hydrated.card) {
            setCard(hydrated.card);
            setNotice(restored > 0
              ? 'Retomamos seu atendimento: sua conversa e os dados do resumo estão de volta.'
              : resumeNotice(collectedFieldLabels(hydrated.card)));
          } else {
            const labels = collectedFieldLabels((state as { data?: unknown }).data);
            if (labels.length > 0) setNotice(resumeNotice(labels));
            else if (restored > 0) setNotice('Retomamos sua conversa de onde você parou.');
          }
          if (hydrated.version !== null) setVersion(hydrated.version);
          setStatus(hydrated.status);
          try {
            const history = await api.getHistory();
            const last = [...history].filter(item => item.status === 'done').pop() ?? history.pop();
            if (last && !cancelled) {
              const view = jobView(last);
              setJob(view);
              if (view.artifactUrl) void loadAudioFromArtifact(view.artifactUrl);
            }
          } catch { /* histórico é complementar; não inventa estado */ }
        } catch (err) {
          // Sessão expirada não é erro fatal: a próxima ação cria outra sessão.
          if (!cancelled && err instanceof Error && !('code' in err && (err as { code?: string }).code === 'invalid_session')) {
            setError(describeError(err));
          }
        }
      }
      if (!cancelled) setHydrating(false);
    };
    void bootstrap();
    return () => { cancelled = true; };
  }, [loadAudioFromArtifact]);

  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError('');
    try { await action(); }
    catch (err) { setError(describeError(err)); }
    finally { setBusy(false); }
  };

  /**
   * Reidrata o card a partir do estado atual do atendimento (o servidor já tem
   * dados mais novos, ex.: música que o atendente acabou de confirmar).
   */
  const refreshFromServer = useCallback(async (): Promise<{ version: number | null; card: MemorialCard | null }> => {
    const fresh = await getApi().getState();
    const hydrated = hydrateSession(fresh);
    if (hydrated.card) { setCard(hydrated.card); setEditing(false); setDraft(null); }
    if (hydrated.version !== null) setVersion(hydrated.version);
    setStatus(hydrated.status);
    return { version: hydrated.version, card: hydrated.card };
  }, []);

  const applyResponse = (result: MemorialResponse) => {
    const view = readChatResponse(result);
    if (view.invalidCard) {
      setError('O servidor devolveu um card de confirmação inválido. Nada foi aplicado; tente novamente.');
      return view;
    }
    if (view.card) {
      setCard(view.card);
      setEditing(false);
      setDraft(null);
      setJob(null);
      releaseAudio();
      setArtFeed(null); setArtStory(null);
    }
    if (view.version !== null) setVersion(view.version);
    if (view.status) setStatus(view.status);
    return view;
  };

  const sendText = (raw: string) => {
    const text = raw.trim();
    if (!text || busy) return;
    append('user', text);
    setInput('');
    void run(async () => {
      const result = await getApi().sendChat(text) as MemorialResponse;
      const view = applyResponse(result);
      if (view.reply) append('assistant', view.reply);
    });
  };

  const send = () => sendText(input);

  /**
   * Ação "Eu quero a música": manda o pedido real ao atendimento — o agente
   * busca no YouTube (yt-dlp) ou no acervo e só confirma com o "sim" do visitante.
   */
  const requestMusic = () => {
    if (busy) return;
    sendText(MUSIC_ACTION_TEXT);
  };

  /**
   * Ação "Eu quero a imagem": a arte em imagem é feita na área de Postagens do
   * site (o atendimento por mensagem gera a vinheta narrada). Mostra o aviso
   * honesto no próprio chat e só sai da conversa quando o visitante pedir —
   * nada de simular geração de arte aqui.
   */
  const requestImage = () => {
    if (card) {
      // Com o resumo já em mãos, a área de Postagens abre com os dados preenchidos.
      onNavigate('artes-submenu');
      return;
    }
    setImageHint(true);
  };

  const startEditing = () => {
    if (!card) return;
    setDraft({ ...card });
    setEditing(true);
    setError('');
  };

  const saveEditing = () => {
    if (!draft || version === null) return;
    // Catálogo homologado não vazio: o servidor exige voz homologada no PATCH.
    // Sem escolha explícita (inclusive sem pré-seleção), salvar aqui só daria 422.
    if (voices && voices.voices.length > 0 && cardVoice(draft) === null) {
      setError('Escolha a voz da homenagem antes de salvar os dados.');
      return;
    }
    // N1: data inválida não chega ao servidor (evita 422 com texto cru).
    const badDate = dateFieldError(String(draft.nascimento ?? '')) ?? dateFieldError(String(draft.falecimento ?? ''));
    if (badDate) {
      setError(badDate);
      return;
    }
    void run(async () => {
      try {
        const saved = await getApi().patchData({ ...draft }, version);
        setCard(saved.data ?? draft);
        setVersion(saved.data_version);
        setStatus(saved.status);
        setEditing(false);
        setDraft(null);
        // Editar dados invalida a versão anterior: geração em tela deixa de valer.
        setJob(null);
        releaseAudio();
        setArtFeed(null); setArtStory(null);
        setNotice('Dados salvos. Confira o resumo abaixo e confirme de novo para gerar o áudio.');
      } catch (err) {
        setError(describeError(err));
        if (err && typeof err === 'object' && (err as { code?: string }).code === 'version_conflict') {
          const fresh = await getApi().getState();
          const hydrated = hydrateSession(fresh);
          if (hydrated.card) setCard(hydrated.card);
          if (hydrated.version !== null) setVersion(hydrated.version);
          setStatus(hydrated.status);
          setEditing(false);
          setDraft(null);
        }
      }
    });
  };

  const voiceMode: VoiceMode = useMemo(() => {
    if (!voices) return { kind: 'blocked', reason: 'Catálogo de vozes ainda não carregado.' };
    return voiceSelectionState(voices, card);
  }, [voices, card]);

  const chooseVoice = (voice: VoiceOption) => {
    if (!card || version === null || voiceBusy) return;
    setVoiceBusy(true); setError('');
    void (async () => {
      try {
        const updated = withVoiceSelection(card, voice);
        const saved = await getApi().patchData({ ...updated }, version);
        setCard(saved.data ?? updated);
        setVersion(saved.data_version);
        setStatus(saved.status);
        setJob(null);
        releaseAudio();
        setNotice('Voz registrada. Confira o resumo abaixo e confirme de novo para gerar o áudio.');
      } catch (err) {
        setError(describeError(err));
      } finally {
        setVoiceBusy(false);
      }
    })();
  };

  const useDefaultVoice = () => {
    if (!card || version === null || voiceBusy) return;
    setVoiceBusy(true); setError('');
    void (async () => {
      try {
        const updated = withoutVoiceSelection(card);
        const saved = await getApi().patchData({ ...updated }, version);
        setCard(saved.data ?? updated);
        setVersion(saved.data_version);
        setStatus(saved.status);
        setNotice('Voz padrão registrada. Confirme de novo para gerar o áudio.');
      } catch (err) {
        setError(describeError(err));
      } finally {
        setVoiceBusy(false);
      }
    })();
  };

  const applyJob = useCallback((next: JobView) => {
    setJob(next);
    if (next.status === 'done') setStatus('done');
    else if (next.status === 'failed') setStatus('failed');
    if (next.artifactUrl) {
      void loadAudioFromArtifact(next.artifactUrl);
    }
  }, [loadAudioFromArtifact]);

  const confirmAndGenerate = (currentVersion?: number | null) => {
    const baseVersion = currentVersion ?? version;
    if (baseVersion === null || !canConfirmVoice(voiceMode)) return;
    void run(async () => {
      try {
        const confirmation = await getApi().confirm(baseVersion) as { confirmation_token?: string; data_version?: number; receipt_id?: string };
        if (typeof confirmation.confirmation_token !== 'string' || typeof confirmation.data_version !== 'number') {
          throw new Error('Não conseguimos confirmar seus dados. Confira o resumo e tente novamente.');
        }
        const result = await getApi().generate(confirmation.confirmation_token, confirmation.data_version) as MemorialResponse;
        if (typeof result.job_id !== 'string') throw new Error('Não conseguimos iniciar o áudio agora. Tente novamente em instantes.');
        setJob({
          jobId: result.job_id,
          status: typeof result.status === 'string' ? result.status : 'queued',
          statusLabel: 'Preparando o áudio',
          error: null,
          durationSeconds: null,
          duckMeasuredDb: null,
          lufs: null,
          engineUsed: null,
          artifactUrl: null,
          adjustmentOf: null,
        });
        setPollAttempts(0);
        setAutoPoll(true); // acompanha sozinho por padrão (20 consultas × 5 s)
        setStatus('generating');
        setNotice(AUTO_POLL_HUMAN_NOTICE);
      } catch (err) {
        // 409: o atendimento já confirmou algo novo (ex.: a música escolhida).
        // Reidrata o resumo, mostra a música e tenta confirmar de novo uma vez.
        if (isVersionConflict(err)) {
          const fresh = await refreshFromServer();
          setNotice(VERSION_CONFLICT_NOTICE);
          if (fresh.version !== null && fresh.version !== baseVersion) {
            const confirmation = await getApi().confirm(fresh.version) as { confirmation_token?: string; data_version?: number };
            if (typeof confirmation.confirmation_token === 'string' && typeof confirmation.data_version === 'number') {
              const result = await getApi().generate(confirmation.confirmation_token, confirmation.data_version) as MemorialResponse;
              if (typeof result.job_id === 'string') {
                setJob({
                  jobId: result.job_id,
                  status: typeof result.status === 'string' ? result.status : 'queued',
                  statusLabel: 'Preparando o áudio',
                  error: null, durationSeconds: null, duckMeasuredDb: null, lufs: null,
                  engineUsed: null, artifactUrl: null, adjustmentOf: null,
                });
                setPollAttempts(0);
                setAutoPoll(true);
                setStatus('generating');
                setNotice('Atualizamos seus dados e já iniciamos o áudio — ouça e baixe quando ficar pronto.');
                return;
              }
            }
          }
          return; // o card já está atualizado na tela; o visitante só confirma de novo
        }
        throw err;
      }
    });
  };

  const refreshJob = useCallback(async () => {
    if (!job?.jobId) return;
    const fresh = await getApi().getJob(job.jobId);
    applyJob(jobView(fresh));
  }, [job?.jobId, applyJob]);

  const checkJob = () => {
    if (!job?.jobId) return;
    void run(async () => { await refreshJob(); });
  };

  // Polling controlado: só roda quando o visitante ativa, e para sozinho.
  useEffect(() => {
    if (!autoPoll || !job?.jobId) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;
    const tick = async () => {
      try {
        const fresh: MemorialJob = await getApi().getJob(job.jobId);
        if (cancelled) return;
        applyJob(jobView(fresh));
        const attempts = pollAttempts + 1;
        setPollAttempts(attempts);
        if (nextPollDecision(fresh, attempts, POLL_MAX_ATTEMPTS) === 'stop') {
          setAutoPoll(false);
          if (fresh.status === 'done') { setNotice('Homenagem pronta. Você já pode ouvir e baixar o áudio.'); }
          else if (fresh.status === 'failed') setError('Não conseguimos gerar o áudio agora. Tente novamente em instantes.');
          else setNotice('Pausamos a espera depois de várias tentativas. Toque em “Verificar novamente” quando quiser.');
          return;
        }
        timer = setTimeout(() => { void tick(); }, POLL_INTERVAL_MS);
      } catch (err) {
        if (cancelled) return;
        setError(describeError(err));
        setAutoPoll(false);
      }
    };
    timer = setTimeout(() => { void tick(); }, POLL_INTERVAL_MS);
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [autoPoll, job?.jobId, pollAttempts, applyJob]);

  const togglePlay = () => {
    if (!audioUrl) return;
    if (!audioRef.current) {
      const audio = new Audio(audioUrl);
      audio.onended = () => setPlaying(false);
      audioRef.current = audio;
    }
    if (playing) { audioRef.current.pause(); setPlaying(false); }
    else { void audioRef.current.play().then(() => setPlaying(true)).catch(() => { setPlaying(false); setAudioError('O navegador bloqueou a reprodução. Toque novamente.'); }); }
  };

  const downloadAudio = () => {
    if (!audioUrl || !audioBytes) return;
    const extension = audioBytes.type.includes('mpeg') ? 'mp3' : 'wav';
    const anchor = document.createElement('a');
    anchor.href = audioUrl;
    anchor.download = `homenagem-${asciiFilename(card?.nome ?? 'memorial')}.${extension}`;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
  };

  // --- Foto de perfil (anexo no Chat) ---
  const onPhotoSelected = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !file.type.startsWith('image/')) {
      setError('Escolha um arquivo de imagem (JPG ou PNG) para anexar ao memorial.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => setRawPhoto(typeof reader.result === 'string' ? reader.result : null);
    reader.onerror = () => setError('Não foi possível ler a imagem escolhida.');
    reader.readAsDataURL(file);
  };

  const generateArt = (ratio: '3:4' | '9:16') => {
    if (!card || artBusy) return;
    setArtBusy(true); setArtError('');
    void (async () => {
      try {
        const dataUrl = await renderSolemnArtAsync({
          ratio,
          templateId: ratio === '3:4' ? 'gold-classic-feed' : 'candle-light-story',
          data: {
            nome: card.nome,
            nascimento: card.nascimento,
            falecimento: card.falecimento,
            velorio: card.velorio,
            sepultamento: card.sepultamento,
            mensagem: card.mensagem,
            cidade: card.cidade,
          },
          photoUrl: attachedPhoto,
        });
        if (ratio === '3:4') setArtFeed(dataUrl); else setArtStory(dataUrl);
      } catch {
        setArtError('Não foi possível renderizar a arte neste navegador.');
      } finally {
        setArtBusy(false);
      }
    })();
  };

  const downloadArt = (dataUrl: string, filename: string) => {
    const anchor = document.createElement('a');
    anchor.href = dataUrl;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
  };

  // --- Ditado por voz: só transcrição em texto; nenhum áudio sai do navegador ---
  const applyDictation = (event: DictationEvent) => setDictation(prev => reduceDictation(prev, event));

  const stopDictation = () => {
    try { recognitionRef.current?.stop(); } catch { /* já parado */ }
    recognitionRef.current = null;
    applyDictation({ type: 'stop' });
  };

  const toggleDictation = () => {
    if (dictation.phase === 'listening' || dictation.phase === 'requesting') { stopDictation(); return; }
    const Ctor = speechRecognitionCtor(typeof window !== 'undefined' ? window : undefined);
    if (!Ctor || !dictationAvailable(typeof window !== 'undefined' ? window : undefined)) {
      applyDictation({ type: 'unavailable' });
      return;
    }
    const recognition = new Ctor();
    recognition.lang = 'pt-BR';
    recognition.interimResults = true;
    recognition.continuous = false;
    // Texto-base capturado agora: cada onresult RECOMPÕE o campo (base + transcrição
    // atual), sem append — event.results é cumulativo e emite parciais e finais.
    dictationBaseRef.current = input;
    recognition.onstart = () => applyDictation({ type: 'started' });
    recognition.onresult = (event) => {
      setInput(composeDictationText(dictationBaseRef.current, event.results));
      applyDictation({ type: 'result' });
    };
    recognition.onerror = (event) => {
      recognitionRef.current = null;
      applyDictation({ type: 'error', code: event?.error });
    };
    recognition.onend = () => {
      recognitionRef.current = null;
      applyDictation({ type: 'end' });
    };
    recognitionRef.current = recognition;
    applyDictation({ type: 'start' });
    applyDictation({ type: 'permission-requested' });
    try { recognition.start(); }
    catch {
      recognitionRef.current = null;
      applyDictation({ type: 'error', code: 'aborted' });
    }
  };

  const approvedList = voices ? approvedVoices(voices.voices) : [];
  const dictating = dictation.phase === 'listening' || dictation.phase === 'requesting';
  const confirmBlocked = busy || version === null || !card || !canConfirmVoice(voiceMode);

  return (
    <div className="flex flex-col w-full h-[calc(100vh-4rem)] md:h-screen bg-transparent relative overflow-hidden font-sans">
      <div className="w-full flex items-center justify-between px-4 sm:px-8 py-3.5 bg-surface/85 border-b border-hairline backdrop-blur-xl z-20">
        <div className="flex items-center gap-3">
          <button onClick={() => onNavigate('home')} className="w-11 h-11 flex items-center justify-center rounded-xl btn-tactile text-secondary shrink-0" aria-label="Voltar ao início"><ArrowLeft className="w-5 h-5 text-accent-wine" /></button>
          <div>
            <BlurText text="Atendimento Solene" delay={40} animateBy="words" direction="top" className="text-base sm:text-lg font-bold text-primary" />
            <p className="text-[13px] sm:text-sm text-secondary">Por mensagem{humanStatus(status, job?.status) ? ` · ${humanStatus(status, job?.status)}` : ''}</p>
          </div>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-6 space-y-6 max-w-4xl w-full mx-auto">
        <div className="p-4 sm:p-5 rounded-2xl bg-surface border border-hairline text-primary card-tactile">
          Olá. Meus sentimentos por sua perda. Escreva os dados da homenagem para começarmos.
          {hydrating && <span className="block text-xs text-secondary mt-2">Verificando se há um atendimento em andamento…</span>}
        </div>

        {(
          <div className="flex flex-wrap gap-2" role="group" aria-label="Ações rápidas do atendimento">
            <button
              type="button"
              onClick={requestMusic}
              disabled={busy}
              aria-label={MUSIC_ACTION_LABEL}
              className="min-h-11 px-4 py-2.5 rounded-2xl btn-tactile-white text-sm font-bold disabled:opacity-50"
            >
              {MUSIC_ACTION_LABEL}
            </button>
            <button
              type="button"
              onClick={requestImage}
              aria-label={IMAGE_ACTION_LABEL}
              className="min-h-11 px-4 py-2.5 rounded-2xl btn-tactile text-primary text-sm font-semibold"
            >
              {IMAGE_ACTION_LABEL}
            </button>
          </div>
        )}

        {messages.map(message => (
          <div key={message.id} className={`flex ${message.sender === 'user' ? 'justify-end' : 'justify-start'}`}>
            <div className={`p-4 sm:p-5 max-w-[88%] rounded-2xl whitespace-pre-wrap ${message.sender === 'user' ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-950' : 'bg-surface border border-hairline text-primary card-tactile'}`}>{message.text}</div>
          </div>
        ))}

        {card && (
          <section className="p-4 rounded-xl bg-surface-elevated border border-hairline space-y-3 text-primary card-tactile">
            <h2 className="text-xs font-semibold text-accent-wine uppercase tracking-wider">
              {editing ? 'Corrigir os dados' : 'Confira os dados'}
            </h2>
            {fields.map(({ key, label }) => {
              const value = String(card[key] ?? '');
              const isDate = DATE_KEYS.has(String(key));
              const fieldError = editing && draft && isDate ? dateFieldError(String(draft[key] ?? '')) : null;
              return (
                <label key={String(key)} className="block text-sm text-secondary">
                  <span className="font-semibold text-primary">{label}{isDate ? ' (dia/mês/ano)' : ''}: </span>
                  {editing && draft
                    ? (
                      <>
                        <input
                          className="w-full min-h-11 p-2 rounded-lg bg-surface border border-hairline text-primary"
                          value={String(draft[key] ?? '')}
                          placeholder={isDate ? 'ex.: 05/05/1945' : undefined}
                          inputMode={isDate ? 'numeric' : undefined}
                          aria-invalid={fieldError ? true : undefined}
                          aria-label={label}
                          onChange={event => setDraft({ ...draft, [key]: isDate ? maskDateBR(event.target.value) : event.target.value })}
                        />
                        {fieldError && <span role="alert" className="block text-[13px] text-red-700 dark:text-red-400 mt-1">{fieldError}</span>}
                      </>
                    )
                    : (value || 'Não informado')}
                </label>
              );
            })}
            {/* Voz em linguagem de gente: nunca o código interno (P1-3) */}
            <div className="block text-sm text-secondary">
              <span className="font-semibold text-primary">Voz: </span>
              {editing && draft ? (
                <div className="flex flex-wrap gap-2 pt-1.5" role="radiogroup" aria-label="Voz da narração">
                  {[
                    { value: VOZ_FEMININA, label: 'Feminina' },
                    { value: VOZ_MASCULINA, label: 'Masculina' },
                  ].map(option => {
                    const active = voiceGenderFromVoz(draft.voz) === voiceGenderFromVoz(option.value);
                    return (
                      <button
                        key={option.value}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        onClick={() => setDraft({ ...draft, voz: option.value })}
                        className={`min-h-11 px-4 py-2 rounded-xl text-sm font-semibold border transition-colors ${active ? 'btn-tactile-white border-transparent' : 'btn-tactile border-hairline text-primary'}`}
                      >
                        {option.label}
                      </button>
                    );
                  })}
                </div>
              ) : (voiceGenderLabel(card.voz) || 'Padrão')}
            </div>
            {card.musica && (
              <p className="text-sm text-secondary"><span className="font-semibold text-primary">Música: </span>{card.musica.titulo ?? 'Música escolhida'}{card.musica.fonte === 'youtube' ? ' · do YouTube' : ' · do nosso acervo'}</p>
            )}
            {version === null && <p className="text-sm text-secondary">Não conseguimos preparar a confirmação agora. Recarregue a página e tente novamente.</p>}
            <div className="flex flex-wrap gap-2 pt-2">
              {editing ? (
                <>
                  <button type="button" disabled={busy || version === null} onClick={saveEditing} className="min-h-11 px-4 py-2 rounded-xl btn-tactile-white disabled:opacity-50">Salvar alterações</button>
                  <button type="button" disabled={busy} onClick={() => { setEditing(false); setDraft(null); }} className="min-h-11 px-4 py-2 rounded-xl btn-tactile text-secondary">Cancelar</button>
                </>
              ) : (
                <>
                  <button type="button" disabled={confirmBlocked} onClick={() => confirmAndGenerate()} className="min-h-11 flex items-center gap-2 px-4 py-2 rounded-xl btn-tactile-white disabled:opacity-50"><CheckCircle2 className="w-4 h-4" />Criar minha vinheta</button>
                  <button type="button" disabled={busy} onClick={startEditing} className="min-h-11 px-4 py-2 rounded-xl btn-tactile text-secondary">Corrigir dados</button>
                </>
              )}
            </div>
          </section>
        )}

        {/* Voz da homenagem: uma única história verdadeira, em linguagem de gente (P1-6/P1-2) */}
        {card && (
          <section className="p-4 rounded-xl bg-surface border border-hairline space-y-3 text-primary">
            <h2 className="text-xs font-semibold text-accent-wine uppercase tracking-wider">Voz da homenagem</h2>
            {voicesError && <p className="text-sm text-secondary">Não conseguimos carregar as vozes agora. Nenhuma voz foi escolhida por você; a confirmação fica bloqueada até elas voltarem.</p>}
            {voiceMode.kind === 'default' && (
              <p className="text-sm text-secondary">
                A narração será feita com a nossa locução padrão, na voz <span className="font-semibold text-primary">{voiceGenderLabel(card.voz) === 'Padrão' ? 'que nossa equipe escolher' : voiceGenderLabel(card.voz).toLowerCase()}</span> — exatamente a que você pediu no resumo.
              </p>
            )}
            {voiceMode.kind === 'blocked' && <p className="text-sm text-red-700 dark:text-red-400">{voiceMode.reason}</p>}
            {voiceMode.kind === 'selected' && (
              <p className="text-sm text-secondary">Voz escolhida por você: <span className="font-semibold text-primary">{voiceMode.voice.label}</span>.</p>
            )}
            {(voiceMode.kind === 'choose' || voiceMode.kind === 'selected') && (
              <div className="flex flex-wrap gap-2">
                {approvedList.map(voice => {
                  const isCurrent = voiceMode.kind === 'selected'
                    && voiceMode.voice.voice_profile_id === voice.voice_profile_id
                    && voiceMode.voice.voice_revision === voice.voice_revision;
                  return (
                    <button
                      key={`${voice.voice_profile_id}-${voice.voice_revision}`}
                      type="button"
                      disabled={busy || voiceBusy || version === null || isCurrent}
                      onClick={() => chooseVoice({ ...voice })}
                      className={`min-h-11 px-4 py-2 rounded-xl text-sm font-semibold border transition-colors disabled:opacity-60 ${isCurrent ? 'btn-tactile-white border-transparent' : 'btn-tactile border-hairline text-primary'}`}
                    >
                      {isCurrent ? 'Selecionada' : 'Escolher'} · {voice.label}
                    </button>
                  );
                })}
              </div>
            )}
            {voices && voices.voices.length === 0 && card.voice_profile_id && (
              <button type="button" disabled={busy || voiceBusy || version === null} onClick={useDefaultVoice} className="min-h-11 px-4 py-2 rounded-xl btn-tactile text-secondary text-sm font-semibold disabled:opacity-50">Usar a voz padrão</button>
            )}
          </section>
        )}

        {/* Foto + artes: rótulos humanos; medidas técnicas só em "Detalhes técnicos" */}
        {card && (
          <section className="p-4 rounded-xl bg-surface border border-hairline space-y-3 text-primary">
            <h2 className="text-xs font-semibold text-accent-wine uppercase tracking-wider">Foto e artes da homenagem</h2>
            <div className="flex flex-wrap items-center gap-3">
              <input ref={fileInputRef} type="file" accept="image/*" className="hidden" onChange={onPhotoSelected} aria-label="Anexar foto do ente querido" />
              <button type="button" onClick={() => fileInputRef.current?.click()} className="min-h-11 flex items-center gap-2 px-4 py-2 rounded-xl btn-tactile text-primary text-sm font-semibold"><ImagePlus className="w-4 h-4 text-accent-wine" />Anexar foto</button>
              {attachedPhoto && (
                <span className="flex items-center gap-2 text-[13px] text-secondary">
                  <img src={attachedPhoto} alt="Foto anexada" className="w-11 h-11 rounded-full object-cover border border-hairline" />
                  Foto anexada
                  <button type="button" onClick={() => setAttachedPhoto(null)} className="w-11 h-11 flex items-center justify-center rounded-xl btn-tactile" aria-label="Remover foto"><X className="w-4 h-4" /></button>
                </span>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={artBusy} onClick={() => generateArt('3:4')} className="min-h-11 px-4 py-2 rounded-xl btn-tactile-white text-sm font-semibold disabled:opacity-50">Gerar arte para o Feed</button>
              <button type="button" disabled={artBusy} onClick={() => generateArt('9:16')} className="min-h-11 px-4 py-2 rounded-xl btn-tactile-white text-sm font-semibold disabled:opacity-50">Gerar arte para os Stories</button>
            </div>
            {artError && <p role="alert" className="text-sm text-red-700 dark:text-red-400">{artError}</p>}
            {(artFeed || artStory) && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
                {artFeed && (
                  <div className="space-y-2">
                    <img src={artFeed} alt="Arte para o Feed" className="w-full rounded-lg border border-hairline" />
                    <button type="button" onClick={() => downloadArt(artFeed, `memorial-${asciiFilename(card.nome, 'homenagem')}-feed.png`)} className="w-full min-h-11 flex items-center justify-center gap-2 py-2 rounded-xl btn-tactile text-sm font-bold"><Download className="w-4 h-4 text-accent-wine" />Baixar arte do Feed</button>
                  </div>
                )}
                {artStory && (
                  <div className="space-y-2">
                    <img src={artStory} alt="Arte para os Stories" className="w-full rounded-lg border border-hairline" />
                    <button type="button" onClick={() => downloadArt(artStory, `memorial-${asciiFilename(card.nome, 'homenagem')}-stories.png`)} className="w-full min-h-11 flex items-center justify-center gap-2 py-2 rounded-xl btn-tactile text-sm font-bold"><Download className="w-4 h-4 text-accent-wine" />Baixar arte dos Stories</button>
                  </div>
                )}
              </div>
            )}
          </section>
        )}

        {/* Áudio: frase humana; métricas de engenharia escondidas em "Detalhes técnicos" (P1-2) */}
        {job && (
          <div className="p-4 rounded-xl bg-surface border border-hairline text-primary space-y-2">
            <p className="text-sm font-semibold">
              {job.status === 'done' ? 'Sua homenagem está pronta' : job.status === 'failed' ? 'Não conseguimos gerar o áudio' : 'Preparando sua homenagem…'}
            </p>
            <p className="text-[13px] text-secondary">
              {job.status === 'done' && job.durationSeconds ? `Duração: ${formatDuration(job.durationSeconds)}` : 'Leva cerca de 1 minuto. Pode continuar por aqui.'}
            </p>
            {job.error && <p className="text-sm text-red-700 dark:text-red-400">Não foi possível gerar agora. Tente novamente em instantes.</p>}
            <div className="flex flex-wrap gap-2 pt-1">
              {audioUrl && (
                <button type="button" onClick={togglePlay} className="min-h-11 flex items-center gap-2 px-4 py-2 rounded-xl btn-tactile-white text-sm font-bold">
                  {playing ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}{playing ? 'Pausar' : 'Ouvir'}
                </button>
              )}
              {audioUrl && (
                <button type="button" onClick={downloadAudio} className="min-h-11 flex items-center gap-2 px-4 py-2 rounded-xl btn-tactile text-sm font-semibold"><Download className="w-4 h-4 text-accent-wine" />Baixar</button>
              )}
              {!autoPoll && job.status !== 'done' && job.status !== 'failed' && (
                <button type="button" disabled={busy} onClick={() => { setPollAttempts(0); setAutoPoll(true); }} className="min-h-11 px-4 py-2 rounded-xl btn-tactile text-sm font-semibold disabled:opacity-50">Verificar novamente</button>
              )}
              {autoPoll && (
                <button type="button" onClick={() => setAutoPoll(false)} className="min-h-11 px-4 py-2 rounded-xl btn-tactile text-sm font-semibold">Parar de acompanhar</button>
              )}
            </div>
            {audioBusy && <p className="text-[13px] text-secondary flex items-center gap-2"><Loader2 className="w-3.5 h-3.5 animate-spin" />Carregando o áudio…</p>}
            {audioError && <p role="alert" className="text-sm text-red-700 dark:text-red-400">{audioError}</p>}
            <details className="pt-1">
              <summary className="min-h-11 flex items-center cursor-pointer text-[13px] text-secondary">Detalhes técnicos</summary>
              <div className="pt-2 space-y-1 text-[13px] text-secondary break-all">
                <p>Identificador: {job.jobId}</p>
                <p>Duração informada: {formatDuration(job.durationSeconds)}</p>
                {job.engineUsed && <p>Motor de voz: {job.engineUsed}</p>}
                {job.duckMeasuredDb !== null && <p>Abaixamento da trilha (duck): {job.duckMeasuredDb} dB</p>}
                {job.lufs !== null && <p>Volume médio (LUFS): {job.lufs}</p>}
                <p>Consultas de acompanhamento: {pollAttempts} de {POLL_MAX_ATTEMPTS} (a cada {POLL_INTERVAL_MS / 1000} s)</p>
                <button type="button" disabled={busy} onClick={checkJob} className="min-h-11 flex items-center gap-2 px-4 py-2 rounded-xl btn-tactile text-sm font-semibold disabled:opacity-50"><RefreshCw className="w-4 h-4" />Consultar agora</button>
              </div>
            </details>
          </div>
        )}

        {imageHint && (
          <div role="status" className="p-4 rounded-xl bg-surface border border-hairline text-secondary space-y-3">
            <p className="text-sm">{IMAGE_ACTION_NOTICE}</p>
            <button
              type="button"
              onClick={() => onNavigate('artes-submenu')}
              className="min-h-11 px-4 py-2.5 rounded-xl btn-tactile-white text-xs font-bold"
            >
              Abrir Postagens (imagens)
            </button>
          </div>
        )}
        {notice && <p role="status" className="p-3 rounded-xl bg-surface border border-hairline text-xs text-secondary">{notice}</p>}
        {busy && <div role="status" className="p-4 rounded-2xl bg-surface border border-hairline w-fit"><DynamicOrb stage="Falando com o atendimento..." /></div>}
        {error && <p role="alert" className="p-4 rounded-xl border border-red-300 text-red-700 bg-surface">{error}</p>}
      </div>

      {/* Ditado por voz (opcional) */}
      {dictating && (
        <div className="w-full px-4 sm:px-8 pb-2 max-w-4xl mx-auto">
          <p role="status" className="text-xs text-secondary">{dictation.message}</p>
        </div>
      )}

      <form onSubmit={event => { event.preventDefault(); send(); }} className="w-full px-4 sm:px-8 py-3.5 bg-surface/85 border-t border-hairline backdrop-blur-xl">
        <div className="flex items-center gap-2 max-w-4xl mx-auto rounded-full bg-surface-elevated border border-hairline px-3 py-1.5 shadow-sm">
          <input value={input} onChange={event => setInput(event.target.value)} placeholder="Escreva sua mensagem..." aria-label="Mensagem" className="flex-1 min-w-0 bg-transparent border-none focus:outline-none text-primary placeholder:text-muted text-base py-2" />
          <button
            type="button"
            onClick={toggleDictation}
            aria-label={dictating ? 'Parar ditado por voz' : 'Ativar ditado por voz'}
            title="Ditado por voz (transcreve em texto; não grava nem envia áudio)"
            className={`w-11 h-11 flex items-center justify-center rounded-full btn-tactile shrink-0 ${dictating ? 'btn-tactile-white' : 'text-secondary'}`}
          >
            {dictating ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
          </button>
          <button type="submit" disabled={busy || !input.trim()} aria-label="Enviar mensagem" className="w-11 h-11 flex items-center justify-center rounded-full btn-tactile-white shrink-0 disabled:opacity-50"><Send className="w-5 h-5" /></button>
        </div>
        {dictation.phase !== 'idle' && dictation.phase !== 'listening' && dictation.phase !== 'requesting' && (
          <p role="status" className="text-xs text-secondary max-w-4xl mx-auto mt-2">{dictation.message}</p>
        )}
      </form>

      <ImageTouchModal
        isOpen={Boolean(rawPhoto)}
        imageSrc={rawPhoto ?? ''}
        onClose={() => setRawPhoto(null)}
        onConfirm={(cropped: string) => { setAttachedPhoto(cropped); setRawPhoto(null); }}
        aspectRatio={1}
        title="Ajustar foto do memorial"
      />
    </div>
  );
};
