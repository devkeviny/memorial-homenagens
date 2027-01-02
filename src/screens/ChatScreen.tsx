import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft, CheckCircle2, Heart, Send, Mic, MicOff, ImagePlus, RefreshCw, Play, Pause, Download, Loader2, X,
  Lightbulb, AlertCircle,
} from 'lucide-react';

import { ScreenId } from '../types';
import { MemorialApi, MemorialCard, MemorialResponse, MemorialJob, VoicesResponse } from '../lib/memorialApi';
import { UserAuth } from '../lib/userAuth';
import {
  describeError, describeNetworkError, formatDuration, hydrateSession, jobView, nextPollDecision, readChatResponse, JobView,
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
import { renderVinheta } from '../lib/vinhetaRender';
import { VINHETA_MODELOS } from '../lib/vinhetaGaleria';
import { saveDeviceArte } from '../lib/localHistory';
import {
  CHAT_RECORDING_LABEL, CHAT_TYPING_LABEL, CHAT_WRITING_LABEL, formatChatTime,
  isTerminalAudioStatus, parseBold, readAgentExample, readChatChoices, readCorrectNotice, readPedirFoto, readReplyAudio,
  type ChatChoice, type ReplyAudioStatus, type ReplyAudioView,
} from '../lib/whatsappChat';
import { DynamicOrb } from '../components/DynamicOrb';
import { LinkPreviewCard } from '../components/LinkPreviewCard';
import { extrairYoutubeUrl, resolverPreview, youtubeVideoId, type LinkPreviewData } from '../lib/linkPreview';
import { motion, useReducedMotion } from 'framer-motion';
import { CHAT_EASE, CHAT_MOTION, choiceDelaySeconds, msToSeconds } from '../lib/chatMotion';
import { ChatTypingDots } from '../components/ChatTypingDots';
import { VoiceNote } from '../components/VoiceNote';
import { CHAT_PALETTE, CHAT_FONT } from '../lib/chatShell';
import { ImageTouchModal } from '../components/ImageTouchModal';
import { CHAT_CHOICES, CHAT_GREETING } from '../lib/chatGreeting';
import { cachedAudioBytes } from '../lib/audioCache';
import { readDeviceConversation, saveDeviceConversation, saveDeviceHistory } from '../lib/localHistory';

interface ChatScreenProps { onNavigate: (screen: ScreenId) => void; onOpenPix: () => void }

/** Fala da resposta do agente presa ao balão (25/dez/2026). */
type MessageAudio = {
  key: string;
  status: ReplyAudioStatus;
  url?: string;
  playing?: boolean;
  busy?: boolean;
  durationS?: number;
  /** Motivo quando não há fala (ex.: 'rate_limited') — o balão diz a verdade. */
  reason?: string;
};
type Message = {
  id: number;
  sender: 'user' | 'assistant';
  text: string;
  at: number;
  audio?: MessageAudio;
  /** Botões de resposta desta mensagem (pergunta fechada) — 25/dez/2026. */
  choices?: ChatChoice[];
  /** Envio falhou: a bolha fica, com estado de erro e "Tentar novamente" (26/dez/2026). */
  failed?: boolean;
  /** Prévia de link estilo WhatsApp (28/dez/2026): YouTube citado na mensagem. */
  linkPreview?: LinkPreviewData;
  /**
   * RF2 (SPEC 007, 29/dez/2026): a hora do VISITANTE só aparece quando a
   * mensagem FOI de fato — `undefined` enquanto o turno está no ar (o
   * `at` nasce com o clique; exibir esse horário antes do servidor responder
   * promete um envio que pode falhar). Hora de bolha do agente é sempre
   * exibida: a resposta do servidor já é um fato.
   */
  sentAt?: number;
};

/** Traduz o `reply_audio` do servidor para o estado do balão. */
function audioStateFrom(view: ReplyAudioView | null | undefined): MessageAudio | undefined {
  if (!view || !view.audio_key) return undefined;
  if (view.status === 'ready' && view.url) return { key: view.audio_key, status: 'ready', url: view.url };
  return {
    key: view.audio_key,
    status: view.status === 'pending' ? 'pending' : 'unavailable',
    ...(view.reason ? { reason: view.reason } : {}),
  };
}

/**
 * Áudio do balão retomado do sessionStorage (B4 do parecer do PR #9): a chave
 * e a url relativa do servidor voltam junto; a object URL da aba anterior não.
 * Quem tem a chave reconcilia com o servidor antes de tocar.
 */
function restoreMessageAudio(value: unknown): MessageAudio | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const audio = value as { key?: unknown; status?: unknown; url?: unknown; reason?: unknown };
  if (typeof audio.key !== 'string' || !/^chataudio_[a-f0-9]{32}$/.test(audio.key)) return undefined;
  const status: ReplyAudioStatus = audio.status === 'ready' || audio.status === 'pending' || audio.status === 'unavailable'
    ? audio.status : 'pending';
  // R2 do parecer r3: a transcrição NÃO é prova de nada — a url gravada é a
  // relativa do servidor (`/api/memorial/artifacts/...`), que vale igual para
  // chave alheia. Quem prova a posse é a RECONCILIAÇÃO: `reconcilePendingAudio`
  // consulta o servidor para `ready` e `pending` e só então o balão ganha
  // player (chave alheia ou fala expirada volta 404/403 e vira `unavailable` —
  // ver R1 em `pollReplyAudio`). Aqui só se normaliza um `ready` sem url, que
  // não teria por onde tocar.
  const temUrlServidor = typeof audio.url === 'string' && audio.url !== '';
  return {
    key: audio.key,
    status: status === 'ready' && !temUrlServidor ? 'pending' : status,
    ...(typeof audio.reason === 'string' ? { reason: audio.reason } : {}),
  };
}

/** Campos de texto do card. Datas e voz têm controle próprio (máscara e seleção). */
const TIPO_PECA_LABEL: Record<string, string> = {
  nota: 'Nota de falecimento',
  aviso_horario: 'Aviso de mudança de horário',
  aviso_sepultamento: 'Aviso de sepultamento',
};
const fields: { key: keyof MemorialCard; label: string }[] = [
  { key: 'nome', label: 'Nome' }, { key: 'apelido', label: 'Apelido (opcional)' }, { key: 'nascimento', label: 'Nascimento' },
  { key: 'falecimento', label: 'Falecimento' }, { key: 'cidade', label: 'Cidade' },
  { key: 'velorio', label: 'Velório' }, { key: 'sepultamento', label: 'Sepultamento' },
  { key: 'mensagem', label: 'Mensagem' },
];
const DATE_KEYS: ReadonlySet<string> = new Set(['nascimento', 'falecimento']);
/**
 * Transcrição da conversa (retomada honesta após reload/voltar).
 *
 * C5/SPEC 007 (t_823c80d7): a conversa passa a viver no DISPOSITIVO —
 * localStorage (`memorial_device_conversation_v1`) em vez do sessionStorage
 * da aba. Fechar o navegador não apaga mais a conversa: o histórico é
 * permanente para o próprio visitante. O nome `TRANSCRIPT_KEY` permanece por
 * paridade com a retomada que já funcionava; o storage vem injetado (e o
 * sessionStorage da aba é apagado na migração — nada fica duplicado).
 */
const TRANSCRIPT_KEY = 'memorial_device_conversation_v1';
/** Chave legada da conversa por ABA (C1–C4): apagada uma única vez na migração. */
const LEGACY_TRANSCRIPT_KEY = 'memorial_conversation_v1';
const POLL_READABLE_CAP = 20;
const AUTO_POLL_HUMAN_NOTICE = 'Estamos preparando sua homenagem — leva cerca de 1 minuto. Você pode fechar esta tela que continuamos por aqui.';

/**
 * Aviso do sistema (26/dez/2026): centrado, como um aviso discreto do WhatsApp.
 * O texto entra INTEIRO, sem animação letra a letra (o BlurText do título do
 * cabeçalho deixava pedaços de letra soltos à esquerda do aviso de retomada).
 * `role="status"` para leitor de tela; sem `motion`.
 */
function SystemNotice({ kind, text }: { kind: 'info' | 'error'; text: string }) {
  return (
    <div className="flex justify-center px-3 py-1.5" data-system-notice={kind}>
      <p
        role={kind === 'error' ? 'alert' : 'status'}
        className={`max-w-[90%] text-center text-[12.5px] leading-snug px-3 py-1.5 rounded-lg ${kind === 'error' ? `bg-red-950/60 text-red-200 border border-red-900 dark:bg-red-950/60 dark:text-red-200 ${CHAT_PALETTE.erro}` : CHAT_PALETTE.aviso}`}
        data-system-notice-text
      >
        {text}
      </p>
    </div>
  );
}

/** Ação da imagem no chat (E2 do parecer): rótulo e aviso honesto. */
const IMAGE_ACTION_LABEL = 'Eu quero a imagem';
const IMAGE_ACTION_NOTICE =
  'As artes em imagem ficam na área de Postagens do site, e usam os dados que você já informou aqui. '
  + 'Assim que os dados do atendimento estiverem completos, elas saem prontas para baixar.';
/** Janela de espera da fala do agente (B4): ~3 min, não 21 s. */
const REPLY_AUDIO_MAX_ATTEMPTS = 90;
const REPLY_AUDIO_POLL_MS = 2000;
const POLL_INTERVAL_MS = 5000;
const POLL_MAX_ATTEMPTS = 20;

/**
 * Casca do chat no estilo WhatsApp (ordem do Kevinny, 25/dez/2026).
 * As duas ações rápidas antigas (música/imagem) saíram: o agente abre a
 * conversa dizendo o que faz e oferece escolhas de verdade
 * (`CHAT_CHOICES` vindas do servidor), sem botão que não corresponde ao fluxo.
 */
// Paleta do SITE (26/dez/2026): "estilo WhatsApp" é comportamento, não cor.
const BUBBLE_ASSISTANT = `rounded-2xl rounded-tl-sm ${CHAT_PALETTE.agente}`;
const BUBBLE_USER = `rounded-2xl rounded-tr-sm ${CHAT_PALETTE.visitante}`;
const BUBBLE_META_USER = 'text-[12px] opacity-70';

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

/**
 * Onde a conversa do dispositivo mora (C5): localStorage, com migração única
 * do sessionStorage da aba (chave legada). Storage indisponível → `undefined`
 * e a conversa vive só na tela (nada quebra).
 */
function transcriptArea(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined {
  try {
    if (typeof window === 'undefined') return undefined;
    const area = window.localStorage;
    try {
      const legacy = window.sessionStorage.getItem(LEGACY_TRANSCRIPT_KEY);
      if (legacy) {
        if (!area.getItem(TRANSCRIPT_KEY)) area.setItem(TRANSCRIPT_KEY, legacy);
        window.sessionStorage.removeItem(LEGACY_TRANSCRIPT_KEY);
      }
    } catch { /* sessionStorage bloqueado: segue só com o localStorage */ }
    return area;
  } catch {
    return undefined;
  }
}

/**
 * Primeira mensagem da tela (SPEC 007 RF1): a transcrição do dispositivo,
 * quando existe e é válida (reload ou retorno no mesmo navegador); senão a
 * greeting PRONTA do servidor, já no primeiro paint — sem rede, sem LLM.
 */
const GREETING_ID = 1;
function mensagemInicial(): Message[] {
  try {
    const saved = readDeviceConversation(transcriptArea());
    if (saved && saved.length > 0) return [];
  } catch { /* storage indisponível: segue com a greeting */ }
  return [{
    id: GREETING_ID,
    sender: 'assistant',
    text: CHAT_GREETING,
    at: Date.now(),
    choices: CHAT_CHOICES.map((choice) => ({ id: choice.id, label: choice.label })),
  }];
}

export const ChatScreen: React.FC<ChatScreenProps> = ({ onNavigate, onOpenPix }) => {
  const apiRef = useRef<MemorialApi | null>(null);
  const getApi = () => (apiRef.current ??= new MemorialApi());

  /**
   * Estado inicial (SPEC 007 RF1, 29/dez/2026): a abertura PRONTA do servidor
   * já nasce no primeiro paint — sem esperar nenhuma chamada de rede. Se há
   * transcrição desta aba (reload no meio do atendimento), ela entra no lugar
   * e a greeting não se repete. O servidor só é procurado depois, para a fala
   * da mesma greeting e para a hidratação.
   */
  const [messages, setMessages] = useState<Message[]>(() => mensagemInicial());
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
  /**
   * Zona de upload no fluxo do chat (SPEC 008 p2, 02/01/2027): o agente SUGERIU
   * a foto (`pedir_foto: true` no envelope) e o visitante toca nela para enviar
   * — área grande, toque único, `accept="image/*"`. Some quando a foto é
   * anexada; sem a marca do agente, nada aparece (comportamento de antes).
   */
  const [pedirFoto, setPedirFoto] = useState(false);
  const photoZoneInputRef = useRef<HTMLInputElement | null>(null);
  const [artFeed, setArtFeed] = useState<string | null>(null);
  const [artStory, setArtStory] = useState<string | null>(null);
  const [artBusy, setArtBusy] = useState(false);
  const [artError, setArtError] = useState('');

  const [dictation, setDictation] = useState<DictationState>(() => initialDictationState());
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  /** Texto do campo no instante em que o ditado começou; o segmento ditado o substitui. */
  const dictationBaseRef = useRef('');

  /** Exemplo discreto da pergunta atual (nunca é enviado) — 25/dez/2026. */
  const [example, setExample] = useState<string | undefined>(undefined);
  /**
   * Correção descartada (26/dez/2026): o servidor avisou que a correção pedida
   * NÃO entrou. Vai como nota discreta abaixo da resposta — nunca dentro do
   * balão do agente, para o visitante não ler "Corrigi" como fato.
   */
  const [correctNotice, setCorrectNotice] = useState<string | null>(null);
  /** prefers-reduced-motion: sem animação de bola de áudio nem de entrada. */
  const reduzirMovimento = useReducedMotion() ?? false;
  const [imageHint, setImageHint] = useState(false);
  const [playingMessageId, setPlayingMessageId] = useState<number | null>(null);

  const nextId = useRef(1);
  /**
   * Ids que já estavam na tela no 1º paint (a greeting pronta do servidor):
   * eles NÃO animam — o RF1 promete a abertura pronta já no primeiro quadro e
   * um fade de 200 ms atrasaria a leitura (alvo de abertura p50 < 100 ms).
   * Quem CHEGA depois — bolha do visitante, resposta do agente — entra com
   * slide+fade curto (RF6/C4).
   */
  const aberturaIds = useRef<Set<number> | null>(null);
  if (aberturaIds.current === null) aberturaIds.current = new Set(messages.map(m => m.id));
  /**
   * C1 do parecer do PR #14: trava SÍNCRONA do clique em botão de escolha. O
   * `busy` só vira true depois do re-render — dois toques com 120 ms mandavam a
   * resposta duas vezes. O ref fecha a porta no primeiro toque e só reabre no
   * `finally` do turno.
   */
  const choiceLock = useRef(false);
  /** Cache de candidatos da busca de música por vídeo (para a prévia do link colado pelo visitante). */
  const previewCache = useRef(new Map<string, { title: string; url: string; thumbnail?: string; uploader?: string; duration_s?: number; id: string }>());
  const append = useCallback((sender: Message['sender'], text: string, audio?: MessageAudio, choices?: ChatChoice[], linkPreview?: LinkPreviewData): number => {
    const id = ++nextId.current;
    setMessages(previous => [...previous, {
      id, sender, text, at: Date.now(),
      // RF2 (SPEC 007): mensagem do VISITANTE nasce SEM hora de envio —
      // ela só é fato quando o servidor confirma o turno (ver `markSent`).
      ...(sender === 'user' ? {} : { sentAt: Date.now() }),
      ...(audio ? { audio } : {}),
      ...(choices && choices.length > 0 ? { choices } : {}),
      ...(linkPreview ? { linkPreview } : {}),
    }]);
    return id;
  }, []);

  /** RF2 (SPEC 007): o turno do visitante foi aceito pelo servidor — hora vira fato. */
  const markSent = useCallback((messageId: number) => {
    setMessages(previous => previous.map(m => (
      m.id === messageId && m.sender === 'user' && m.sentAt === undefined ? { ...m, sentAt: Date.now() } : m
    )));
  }, []);

  /**
   * Prévia do link colado pelo VISITANTE (28/dez/2026): append de praxe, e a
   * prévia entra na mensagem existente quando a busca devolve o candidato.
   * Falha silenciosa — a mensagem fica com o link cru (degradação suave).
   */
  const attachVisitorPreview = useCallback((messageId: number, text: string) => {
    const url = extrairYoutubeUrl(text);
    if (!url) return;
    const id = youtubeVideoId(url);
    void resolverPreview(text, previewCache.current, async termo => {
      try {
        const resposta = await getApi().searchMusic(termo);
        const primeiro = resposta.candidates.find(c => !id || c.id === id || youtubeVideoId(c.url) === id) ?? resposta.candidates[0];
        return primeiro ? { ...primeiro } : undefined;
      } catch { return undefined; }
    }).then(preview => {
      if (!preview) return;
      setMessages(previous => previous.map(m => (m.id === messageId && !m.linkPreview ? { ...m, linkPreview: preview } : m)));
    }).catch(() => { /* degradação suave: fica o link */ });
  }, []);

  /** Marca os botões daquela mensagem como usados (não dá para clicar de novo). */
  const markChoicesUsed = useCallback((messageId: number) => {
    setMessages(previous => previous.map(message => (message.id === messageId ? { ...message, choices: undefined } : message)));
  }, []);

  const updateMessageAudio = useCallback((id: number, patch: Partial<MessageAudio>) => {
    setMessages(previous => previous.map(message => (
      message.id === id && message.audio ? { ...message, audio: { ...message.audio, ...patch } } : message
    )));
  }, []);

  /**
   * A fala do agente chega depois do texto: "gravando áudio…" até ficar pronta.
   *
   * B4 do parecer do PR #9: o cliente desistia em 21 s (30 × 700 ms), menos do
   * que a síntese pode levar (o servidor espera até ~20 s por tentativa, e a
   * fala pode entrar numa fila). A janela agora é de ~3 min, e uma recusa por
   * limite (429) encerra na hora — insistir ali só piora o limite.
   */
  const pollReplyAudio = useCallback(async (key: string, messageId: number) => {
    for (let attempt = 0; attempt < REPLY_AUDIO_MAX_ATTEMPTS; attempt += 1) {
      try {
        const view = await getApi().getChatAudio(key);
        if (view.status === 'ready' && view.url) { updateMessageAudio(messageId, { status: 'ready', url: view.url }); return; }
        if (view.status === 'unavailable') {
          updateMessageAudio(messageId, { status: 'unavailable', reason: view.reason });
          return;
        }
      } catch (error) {
        // R1 do parecer r3: respostas definitivas do servidor param na hora.
        // 429 = recusa por limite (insistir piora); 404 = chave que não é desta
        // sessão ou fala expirada (7 dias); 403 = artefato de outra sessão.
        // Antes só o 429 era tratado e 404/403 repetiam a cada 2 s por ~3 min
        // com "gravando áudio…" na tela.
        const status = error && typeof error === 'object' && 'status' in error ? (error as { status?: number }).status : undefined;
        if (isTerminalAudioStatus(status)) {
          updateMessageAudio(messageId, { status: 'unavailable' });
          return;
        }
        /* rede instável (5xx/timeout/sem rede): tenta de novo até o teto */
      }
      await new Promise(resolve => setTimeout(resolve, REPLY_AUDIO_POLL_MS));
    }
    updateMessageAudio(messageId, { status: 'unavailable' });
  }, [updateMessageAudio]);

  /**
   * Abertura (SPEC 007 RF1): o texto e os botões já estão na tela desde o
   * primeiro paint (`mensagemInicial`). Esta chamada só CONFIRMA com o
   * servidor e traz a fala (áudio) da mesma greeting — nunca acrescenta uma
   * segunda saudação. Se o servidor cair, a abertura pronta já basta.
   * RF2 (parcial): enquanto isso, o indicador "processando…" fica visível.
   */
  const greetingLoaded = useRef(false);
  const [greetingLoading, setGreetingLoading] = useState(false);
  const loadGreeting = useCallback(async () => {
    if (greetingLoaded.current) return;
    greetingLoaded.current = true;
    setGreetingLoading(true);
    try {
      const greeting = await getApi().getGreeting();
      const audio = audioStateFrom(greeting.reply_audio);
      // A greeting pronta tem id fixo (GREETING_ID): a fala entra nela.
      const id = GREETING_ID;
      if (audio) {
        // A fala entra na greeting que já está na tela (mesmo texto do servidor).
        setMessages(previous => previous.map((m) => (m.id === id ? { ...m, text: greeting.reply, choices: greeting.choices.length > 0 ? greeting.choices : m.choices, audio } : m)));
        if (audio.status === 'pending') void pollReplyAudio(audio.key, id);
      }
    } catch {
      greetingLoaded.current = false;
    } finally {
      setGreetingLoading(false);
    }
  }, [pollReplyAudio]);

  /** Outra tela/navegação: para a nota de voz que estiver tocando. */
  const stopReplyAudio = useCallback(() => { setPlayingMessageId(null); }, []);

  // Guarda a conversa no DISPOSITIVO (C5/SPEC 007): fechar a aba ou o
  // navegador não apaga mais a conversa — o visitante reencontra o que já
  // conversou ao voltar pelo mesmo navegador (o servidor mantém o progresso).
  // SPEC 007 RF3: a abertura pronta SOZINHA não é conversa — gravá-la faria o
  // reload seguinte dizer "Retomamos sua conversa" para quem só abriu o chat.
  useEffect(() => {
    if (messages.length === 0) return;
    if (!messages.some((m) => m.sender === 'user')) return;
    const area = transcriptArea();
    if (!area) return;
    try {
      const last = messages[messages.length - 1];
      if (last) saveDeviceConversation(area, messages.slice(-40));
    } catch { /* storage lotado/bloqueado: a conversa vive só na tela */ }
  }, [messages]);

  const restoreTranscript = useCallback(() => {
    try {
      const parsed = readDeviceConversation(transcriptArea());
      if (!parsed) return 0;
      const restored: Message[] = [];
      for (const item of parsed) {
        if (!item || typeof item !== 'object') continue;
        const record = item as { sender?: unknown; text?: unknown; at?: unknown; sentAt?: unknown; audio?: unknown };
        if ((record.sender !== 'user' && record.sender !== 'assistant') || typeof record.text !== 'string') continue;
        // Balões retomados guardam o horário original; sem ele, o momento atual.
        const at = typeof record.at === 'number' && Number.isFinite(record.at) ? record.at : Date.now();
        // RF2: a hora de envio volta como fato gravado (o balão retomado já foi).
        const sentAt = typeof record.sentAt === 'number' && Number.isFinite(record.sentAt)
          ? record.sentAt
          : record.sender === 'user' ? at : Date.now();
        // B4: a chave do áudio volta junto — o áudio reconcilia ao recarregar.
        const audio = restoreMessageAudio(record.audio);
        restored.push({ id: ++nextId.current, sender: record.sender, text: record.text, at, sentAt, ...(audio ? { audio } : {}) });
      }
      if (restored.length > 0) {
        // RF3 (SPEC 007): um transcript que só tem a abertura (sem nenhuma
        // mensagem do visitante) não é conversa retomável — devolve 0 para a
        // tela seguir com a greeting pronta e sem aviso falso de retomada.
        if (!restored.some((m) => m.sender === 'user')) return 0;
        setMessages(restored);
        return restored.length;
      }
      return 0;
    } catch {
      return 0;
    }
  }, []);

  /**
   * Invalidação da transcrição (SPEC 007 RF3, 29/dez/2026): quando a sessão
   * do servidor expira (`invalid_session`), o transcript guardado NA ABA não
   * vale mais.
   *
   * C5/SPEC 007 (01/jan/2027): a conversa do VISITANTE agora é permanente no
   * navegador (localStorage do dispositivo, sem TTL de 7 dias) — o que ele
   * criou naquele navegador fica. A expiração do servidor não apaga mais a
   * conversa do dispositivo; só a chave legada do sessionStorage da aba é
   * limpa (ela pertencia à sessão morta). A hidratação do card continua
   * vindo do servidor (o progresso de 7 dias é dele).
   */
  const invalidateTranscript = useCallback(() => {
    try { window.sessionStorage.removeItem(TRANSCRIPT_KEY); } catch { /* aba sem storage */ }
    try { window.sessionStorage.removeItem(LEGACY_TRANSCRIPT_KEY); } catch { /* aba sem storage */ }
  }, []);

  /** `invalid_session` em qualquer ponto do código (erro do servidor). */
  const isInvalidSession = (err: unknown): boolean =>
    err !== null && typeof err === 'object'
    && 'code' in err && (err as { code?: unknown }).code === 'invalid_session';

  /**
   * Retomada (B4): balão cuja fala ficou `pending` volta a ser consultado no
   * servidor — o áudio pode ter ficado pronto enquanto a página recarregava.
   */
  const reconcilePendingAudio = useCallback(() => {
    let restored: Message[] = [];
    try {
      const parsed = readDeviceConversation(transcriptArea());
      if (parsed) restored = parsed as Message[];
    } catch { return; }
    const pending = restored.filter(
      message => (message?.audio?.status === 'pending' || message?.audio?.status === 'ready')
        && typeof message.audio.key === 'string',
    );
    if (pending.length === 0) return;
    setMessages(previous => {
      for (const message of previous) {
        const match = pending.find(item => item.audio?.key === message.audio?.key);
        if (match?.audio?.key) void pollReplyAudio(match.audio.key, message.id);
      }
      return previous;
    });
  }, [pollReplyAudio]);

  const releaseAudio = useCallback(() => {
    if (audioRef.current) { audioRef.current.pause(); audioRef.current = null; }
    if (objectUrlRef.current) { URL.revokeObjectURL(objectUrlRef.current); objectUrlRef.current = null; }
    setPlaying(false);
    setAudioUrl(null);
    setAudioBytes(null);
  }, []);

  useEffect(() => () => {
    releaseAudio();
    stopReplyAudio();
    recognitionRef.current?.abort?.();
    recognitionRef.current = null;
  }, [releaseAudio, stopReplyAudio]);

  const loadAudioFromArtifact = useCallback(async (artifactUrl: string) => {
    setAudioBusy(true);
    setAudioError('');
    try {
      // C5/SPEC 007: cache do dispositivo primeiro; a baixa autenticada
      // continua sendo o fallback quando o cache falta.
      const bytes = await cachedAudioBytes(artifactUrl, url => getApi().fetchArtifactBytes(url));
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
      // C5/SPEC 007: a conversa do DISPOSITIVO volta ANTES de qualquer rede —
      // mesmo sem sessão do servidor (token perdido ou TTL de 7 dias vencido),
      // o que o visitante conversou naquele navegador continua na tela.
      const restored = restoreTranscript();
      let hasConversation = restored > 0;
      if (restored > 0) {
        // B4: o recarregamento não perde a fala que estava sendo gerada.
        reconcilePendingAudio();
      }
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
          hasConversation = restored > 0 || Boolean(hydrated.card);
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
          // C5/SPEC 007: a transcrição do DISPOSITIVO sobrevive à sessão — o
          // servidor pode ter perdido a sessão (TTL 7 dias) sem perder o que
          // o visitante conversou naquele navegador.
          if (!cancelled) {
            if (isInvalidSession(err)) {
              // C5: a conversa do DISPOSITIVO é permanente — a sessão morta
              // não a apaga. A tela mostra o que o visitante criou naquele
              // navegador e a PRÓXIMA mensagem cria uma sessão nova.
              setMessages(mensagemInicial());
            } else {
              setError(describeError(err));
            }
          }
        }
      }
      if (!cancelled) {
        setHydrating(false);
        // Sem conversa retomada: o agente abre dizendo o que pode fazer.
        if (!hasConversation) void loadGreeting();
      }
    };
    void bootstrap();
    return () => { cancelled = true; };
  }, [invalidateTranscript, loadAudioFromArtifact, loadGreeting]);

  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError('');
    try { await action(); }
    catch (err) {
      // RF3 (nota da revisão do C1, t_e586b00a): a sessão pode morrer no MEIO
      // da conversa — não só no bootstrap. Nesse caso a transcrição local
      // também é da sessão morta e morre com ela, aqui e agora; esperar o
      // próximo reload faria o recarregamento seguinte prometer "Retomamos
      // sua conversa" para uma conversa que o servidor já não conhece.
      if (isInvalidSession(err)) invalidateTranscript();
      setError(describeNetworkError(err) ?? describeError(err));
    }
    finally { setBusy(false); choiceLock.current = false; }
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

  const deliver = async (text: string, userMessageId: number) => {
    const result = await getApi().sendChat(text) as MemorialResponse;
    // RF2 (SPEC 007): o servidor ACEITOU o turno — só agora a hora do balão
    // do visitante aparece (antes disso, o envio ainda pode falhar).
    markSent(userMessageId);
    const view = applyResponse(result);
    if (view.reply) {
      const audio = audioStateFrom(readReplyAudio(result.reply_audio));
      // Botões (pergunta fechada) e exemplo discreto vêm junto da resposta.
      const replyChoices = readChatChoices((result as { choices?: unknown }).choices);
      // Prévia estilo WhatsApp (28/dez/2026): se a resposta traz URL do YouTube
      // (agente mandando o candidato da busca), resolve título/canal/thumbnail
      // pelo payload da MESMA busca — não pelo scraping do link.
      const linkPreview = extrairYoutubeUrl(view.reply)
        ? await resolverPreview(view.reply, previewCache.current, async termo => {
            try {
              const resposta = await getApi().searchMusic(termo);
              const id = youtubeVideoId(termo);
              const primeiro = resposta.candidates.find(c => !id || c.id === id || youtubeVideoId(c.url) === id) ?? resposta.candidates[0];
              return primeiro ? { ...primeiro } : undefined;
            } catch { return undefined; }
          })
        : undefined;
      const id = append('assistant', view.reply, audio, replyChoices, linkPreview);
      if (audio?.status === 'pending') void pollReplyAudio(audio.key, id);
      setExample(readAgentExample((result as { example?: unknown }).example));
      // Nota discreta quando a correção pedida não pôde ser aplicada (o `reply`
      // do agente pode dizer "Corrigi"). Sem aviso no envelope → sem nota.
      // (dentro do if da resposta: a nota vem depois que o balão é exibido)
      setCorrectNotice(readCorrectNotice(result) ?? null);
      // O agente SUGERIU a foto? A zona de upload abre no fluxo (some quando a
      // foto já está anexada). Sem a marca no envelope → nenhuma zona.
      setPedirFoto(readPedirFoto(result));
    }
  };

  const sendText = (raw: string) => {
    const text = raw.trim();
    if (!text || busy) return;
    const userMessageId = append('user', text);
    // Prévia estilo WhatsApp para o link que o VISITANTE colou (28/dez/2026).
    if (extrairYoutubeUrl(text)) attachVisitorPreview(userMessageId, text);
    setInput('');
    setExample(undefined);
    setCorrectNotice(null);
    // Novo turno: o pedido de foto é do turno anterior — o agente pede de novo
    // se ainda quiser a foto (a zona não fica pendurada na conversa).
    setPedirFoto(false);
    void run(async () => {
      try {
        await deliver(text, userMessageId);
      } catch (err) {
        // Como no WhatsApp: a bolha do visitante FICA, com erro e reenvio.
        setMessages(previous => previous.map(m => (m.id === userMessageId ? { ...m, failed: true } : m)));
        throw err;
      }
    });
  };

  /** "Tentar novamente": limpa o erro e reenvia a MESMA mensagem. */
  const retryMessage = (message: Message) => {
    if (busy) return;
    setMessages(previous => previous.map(m => (m.id === message.id ? { ...m, failed: false } : m)));
    setError('');
    void run(async () => {
      try {
        await deliver(message.text, message.id);
      } catch {
        setMessages(previous => previous.map(m => (m.id === message.id ? { ...m, failed: true } : m)));
      }
    });
  };

  /** Clique num botão: vale como se a pessoa tivesse digitado aquela mensagem. */
  const chooseOnMessage = (messageId: number, choice: ChatChoice) => {
    if (busy || choiceLock.current) return;
    choiceLock.current = true;
    markChoicesUsed(messageId);
    // C3 (decisão da Sage): o clique envia o RÓTULO — o que o visitante leu.
    sendText(choice.label);
  };

  const send = () => sendText(input);

  /**
   * E2 do parecer do PR #9: a ação "Eu quero a imagem" volta ao chat. Com os
   * dados já coletados ela abre Postagens (que herda o card pelo estado da
   * sessão); sem eles, o chat diz a verdade e oferece o botão de abrir.
   */
  const requestImage = () => {
    if (card) { onNavigate('artes-submenu'); return; }
    setImageHint(true);
    setNotice(IMAGE_ACTION_NOTICE);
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
    // C5/SPEC 007: a geração entra no histórico PERMANENTE do dispositivo
    // (referência do áudio + dados do card; sem bytes aqui) — mesmo que a
    // sessão do servidor expire em 7 dias, o que o visitante criou naquele
    // navegador continua no histórico. Best-effort: storage cheio/bloqueado
    // não atrapalha a experiência.
    if (next.status === 'done' || next.status === 'failed') {
      try {
        saveDeviceHistory(window.localStorage, [{
          job_id: next.jobId,
          status: next.status === 'failed' ? 'failed' : 'done',
          artifact_url: next.artifactUrl,
          name: card?.nome?.trim() || undefined,
          duration_s: next.durationSeconds,
          engine_used: next.engineUsed,
          error: next.error,
          created_at: new Date().toISOString(),
        }]);
      } catch { /* storage bloqueado: o histórico do servidor segue como fonte */ }
    }
    if (next.status === 'done') {
      setStatus('done');
      // C3/SPEC 007 (RF5): usuário logado → a vinheta concluída entra no
      // histórico da conta (Supabase). Sem login, nada muda (fallback anônimo).
      // Falha aqui NÃO bloqueia a experiência: o áudio já está na tela.
      const auth = new UserAuth();
      if (auth.hasSession() && !auth.isExpired() && next.artifactUrl) {
        const session = auth.getSession()!;
        const api = new MemorialApi();
        api.getSessionToken()
          .then((sessionToken) => api.saveUserVinheta(session.access_token, {
            job_id: next.jobId,
            session_token: sessionToken,
            artifact_url: next.artifactUrl ?? null,
            duration_ms: next.durationSeconds !== null ? Math.round(next.durationSeconds * 1000) : null,
            metadata: { engine_used: next.engineUsed, duck_measured_db: next.duckMeasuredDb, lufs: next.lufs },
          }))
          .catch(() => { /* best-effort: o histórico da sessão anônima continua fonte imediata */ });
      }
    } else if (next.status === 'failed') setStatus('failed');
    if (next.artifactUrl) {
      void loadAudioFromArtifact(next.artifactUrl);
    }
  }, [loadAudioFromArtifact, card]);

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
      // SPEC 008: a arte sai sempre na formatação retrato (9:16) com um dos 6 modelos da Muse.
      // A foto é OPCIONAL — sem foto, entra o espaço reservado do modelo.
      const modelo = VINHETA_MODELOS.find(m => m.id === (ratio === '3:4' ? 'estilo1-classico-dourado' : 'estilo6-lirio-lateral')) ?? VINHETA_MODELOS[0];
      try {
        const { dataUrl } = await renderVinheta({
          templateId: modelo.template.id,
          dados: {
            nome: card.nome,
            datas: [card.nascimento, card.falecimento].filter(Boolean).join(' — '),
            frase: card.mensagem,
          },
          fotoUrl: attachedPhoto,
        });
        if (ratio === '3:4') setArtFeed(dataUrl); else setArtStory(dataUrl);
        saveDeviceArte(window.localStorage, {
          templateId: modelo.template.id,
          ratio: '9:16',
          nome: card.nome,
          datas: [card.nascimento, card.falecimento].filter(Boolean).join(' — '),
          mensagem: card.mensagem,
          cerimonia: [card.velorio, card.sepultamento].filter(Boolean).join(' • '),
        });
        // SPEC 008: o MESMO código vai para o registro da conversa no
        // servidor (tabela `homenagens.artes`). A foto nunca vai — e a
        // falha de rede não desqualifica a arte que já está na tela.
        void getApi().saveArte({
          template_id: modelo.template.id,
          nome: card.nome,
          datas: [card.nascimento, card.falecimento].filter(Boolean).join(' — '),
          frase: card.mensagem,
        }).catch(() => undefined);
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
    <div className={`flex flex-col w-full h-[calc(100dvh-77px)] md:h-screen bg-transparent relative overflow-hidden ${CHAT_FONT}`}>
      <div className="w-full flex items-center justify-between px-4 sm:px-8 py-3.5 bg-surface/85 border-b border-hairline backdrop-blur-xl z-20">
        <div className="flex items-center gap-3">
          <button onClick={() => onNavigate('home')} className="w-11 h-11 flex items-center justify-center rounded-xl btn-tactile text-secondary shrink-0" aria-label="Voltar ao início"><ArrowLeft className="w-5 h-5 text-accent-wine" /></button>
          <div>
            <h1 className="text-base sm:text-lg font-bold text-primary">Atendimento Solene</h1>
            <p className="text-[13px] sm:text-sm text-secondary">Por mensagem{humanStatus(status, job?.status) ? ` · ${humanStatus(status, job?.status)}` : ''}</p>
          </div>
        </div>
      </div>

      <div
        className={`flex-1 overflow-y-auto px-3 sm:px-8 py-5 space-y-2 max-w-4xl w-full mx-auto ${CHAT_PALETTE.fundo} ${CHAT_FONT}`}
        data-chat-shell="site"
      >
        {hydrating && (
          <SystemNotice kind="info" text="Verificando se há um atendimento em andamento…" />
        )}
        {notice && <SystemNotice kind="info" text={notice} />}

        {messages.map(message => {
          const isUser = message.sender === 'user';
          const tocando = playingMessageId === message.id;
          /* Abertura (RF1): o balão que já nasceu no 1º paint aparece INTEIRO —
             entrada instantânea, sem fade — para a leitura não atrasar.
             Os balões seguintes (visitante, agente) entram com slide+fade. */
          const ehAbertura = aberturaIds.current?.has(message.id) ?? false;
          return (
            <motion.div
              key={message.id}
              initial={reduzirMovimento ? false : { opacity: 0, y: 10, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              transition={ehAbertura ? { duration: 0 } : { duration: msToSeconds(CHAT_MOTION.bubble.durationMs), ease: CHAT_EASE }}
              className={`flex flex-col ${isUser ? 'items-end' : 'items-start'} px-1`}
              data-failed={message.failed ? 'true' : undefined}
              data-message-id={message.id}
            >
              <div className={`relative max-w-[85%] sm:max-w-[75%] px-3 py-2 ${isUser ? BUBBLE_USER : BUBBLE_ASSISTANT}`}>
                <div className="text-[15px] leading-[1.38] whitespace-pre-wrap break-words">
                  {parseBold(message.text).map((segment, part) => (
                    segment.bold
                      ? <strong key={part} className="font-semibold">{segment.text}</strong>
                      : <React.Fragment key={part}>{segment.text}</React.Fragment>
                  ))}
                </div>

                {/* Prévia de link estilo WhatsApp (28/dez/2026): card com thumbnail
                    grande, título e canal — do payload da busca, nunca de scraping. */}
                {message.linkPreview && <LinkPreviewCard preview={message.linkPreview} lado={message.sender} />}

                {/* Hora + estado do envio (✓✓ enviado, ! não enviado — como no WhatsApp) */}
                <div className="flex items-center justify-end gap-1 mt-0.5">
                  {isUser && message.failed && (
                    <button
                      type="button"
                      onClick={() => retryMessage(message)}
                      className={`inline-flex items-center gap-1 min-h-11 px-2 -mx-2 text-[12px] ${CHAT_PALETTE.erroNaBolha}`}
                      data-retry
                    >
                      <AlertCircle className="w-3.5 h-3.5" /> Tentar novamente
                    </button>
                  )}
                  <span className={`${BUBBLE_META_USER} tabular-nums`} data-sent-time>{message.sentAt !== undefined ? formatChatTime(message.sentAt) : ''}</span>
                </div>
              </div>

              {/* Fala do agente: bolha PRÓPRIA, como nota de voz (texto é uma mensagem, voz é a
                  seguinte) — RF2 (SPEC 007): gap próprio entre o balão de texto e a nota, que
                  nunca cola como continuação do texto. */}
              {!isUser && message.audio && (
                <div className="pt-1.5" data-voice-note-gap>
                  <VoiceNote
                    id={`${message.id}`}
                    state={{ key: message.audio.key, status: message.audio.status, url: message.audio.url, durationS: message.audio.durationS, reason: message.audio.reason }}
                    fetchBytes={url => cachedAudioBytes(url, artifactUrl => getApi().fetchArtifactBytes(artifactUrl))}
                    playingId={playingMessageId === message.id ? `${message.id}` : null}
                    onPlayingChange={id => setPlayingMessageId(id ? Number(id) : null)}
                    onDuration={s => updateMessageAudio(message.id, { durationS: s })}
                    />
                </div>
              )}

              {/* Botões de resposta da mensagem (pergunta fechada): clicar envia a
                  mensagem da opção, como se a pessoa tivesse digitado. */}
              {!isUser && message.choices && message.choices.length > 0 && (
                <div
                  className="flex flex-wrap gap-2 pt-1.5 max-w-[92%] sm:max-w-[75%]"
                  role="group"
                  aria-label="Escolhas do atendimento"
                  data-choices-for={message.id}
                >
                  {message.choices.map((choice, index) => (
                    <motion.button
                      key={choice.id}
                      type="button"
                      /* RF6/C4: entrada em cascata curta (só transform+opacity) e
                         hover/press sutis. Na abertura (1º paint) o botão já
                         nasce inteiro — a promessa do RF1 é o primeiro quadro
                         com o texto e os botões prontos. */
                      initial={reduzirMovimento || ehAbertura ? false : { opacity: 0, y: CHAT_MOTION.choice.offsetY }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={reduzirMovimento || ehAbertura ? { duration: 0 } : {
                        duration: msToSeconds(CHAT_MOTION.choice.durationMs),
                        ease: CHAT_EASE,
                        delay: choiceDelaySeconds(index),
                      }}
                      whileHover={reduzirMovimento || busy ? undefined : { y: CHAT_MOTION.choice.hoverLift }}
                      whileTap={reduzirMovimento ? undefined : { scale: CHAT_MOTION.choice.pressScale }}
                      disabled={busy} onClick={() => chooseOnMessage(message.id, choice)}
                      className={`min-h-11 px-4 py-2.5 rounded-full text-[15px] font-semibold border border-hairline transition-colors disabled:opacity-50 ${CHAT_PALETTE.agente} ${CHAT_PALETTE.foco}`}
                      data-choice={choice.id}
                    >
                      {choice.label}
                    </motion.button>
                  ))}
                </div>
              )}
            </motion.div>
          );
        })}

        {/* Correção descartada: nota discreta colada na resposta do agente que
            diz "Corrigi" — o visitante lê as duas juntas e sabe que nada mudou. */}
        {correctNotice && <SystemNotice kind="info" text={correctNotice} />}

        {/* Zona de upload no fluxo do chat (SPEC 008 p2, 02/01/2027): aparece
            SÓ quando o agente sugere a foto (`pedir_foto: true` no envelope).
            Toque único — a área inteira abre o escolhedor de imagem; a foto
            passa pelo mesmo modal de enquadramento (arrastar + zoom, sem X/Y)
            e viaja como o "Anexar foto" de sempre. Opcional: o visitante pode
            ignorar e o fluxo segue com o espaço reservado do modelo. Some
            quando a foto já está anexada. */}
        {pedirFoto && !attachedPhoto && !card && (
          <div className="px-1" data-upload-zone="pedir-foto">
            <input
              ref={photoZoneInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={onPhotoSelected}
              aria-label="Enviar foto dele(a)"
            />
            <button
              type="button"
              onClick={() => photoZoneInputRef.current?.click()}
              className={`w-full max-w-[92%] sm:max-w-[75%] min-h-28 py-4 px-4 rounded-2xl border-2 border-dashed border-hairline flex flex-col items-center justify-center gap-1.5 text-center transition-colors ${CHAT_PALETTE.agente} ${CHAT_PALETTE.foco}`}
              data-upload-zone-button
            >
              <ImagePlus className="w-7 h-7 text-accent-wine" aria-hidden="true" />
              <span className="text-[15px] font-semibold text-primary">Toque aqui para enviar a foto dele(a)</span>
              <span className="text-[13px] text-secondary">É opcional — se preferir, pode seguir sem foto.</span>
            </button>
          </div>
        )}
        {pedirFoto && attachedPhoto && !card && (
          <div className="px-1" data-upload-zone="foto-anexada">
            <span className="flex items-center gap-2 text-[13px] text-secondary">
              <img src={attachedPhoto} alt="Foto anexada" className="w-11 h-11 rounded-full object-cover border border-hairline" />
              Foto recebida — vai aparecer na homenagem.
              <button
                type="button"
                onClick={() => setAttachedPhoto(null)}
                className="w-11 h-11 flex items-center justify-center rounded-xl btn-tactile"
                aria-label="Remover foto"
              >
                <X className="w-4 h-4" />
              </button>
            </span>
          </div>
        )}

        {/*
          E2 do parecer do PR #9 + N1 do parecer r2: a ação da imagem vive FORA
          do bloco das escolhas (que é limpo no envio da primeira mensagem) e
          renderiza SEMPRE — depois do card é justamente quando ela abre
          Postagens com os dados coletados.
        */}
        <div className="px-1 pt-1" role="group" aria-label="Artes em imagem">
          <button
            type="button"
            data-action="quero-imagem"
            onClick={requestImage}
            className={`min-h-11 px-4 py-2.5 rounded-full text-sm font-semibold border border-hairline transition-colors ${CHAT_PALETTE.agente} ${CHAT_PALETTE.foco}`}
          >
            {IMAGE_ACTION_LABEL}
          </button>
        </div>

        {imageHint && (
          <div className="px-1">
            <p className="text-[13px] text-secondary">{IMAGE_ACTION_NOTICE}</p>
            <button
              type="button"
              data-action="abrir-postagens"
              onClick={() => onNavigate('artes-submenu')}
              className="mt-2 min-h-11 px-4 py-2.5 rounded-full border border-hairline text-sm font-semibold text-primary"
            >
              Abrir Postagens (imagens)
            </button>
          </div>
        )}

        {/* "processando…" enquanto o AGENTE responde OU a abertura carrega (RF2,
            SPEC 007). Enquanto a voz gera, quem avisa é a própria nota ("gravando
            áudio…") — sem duplicar o aviso. Pontos no padrão do WhatsApp/Telegram
            pedido pelo Kevinny (28/12): aparece o 1º, depois o 1º+2º, depois os
            3 — e o ciclo recomeça. */}
        {(busy || greetingLoading) && (
          <div className="flex justify-start px-1" data-typing-indicator="agent">
            <div
              className={`px-3 py-2 ${BUBBLE_ASSISTANT} flex items-center gap-2 chat-typing-bubble`}
              data-typing-bubble
            >
              {/* RF6 (SPEC 007, C4): os três pontos pulsando em onda são o mesmo
                  indicador de TODOS os estados de espera do chat (compõem
                  ChatTypingDots, CSS puro, `chat-typing-dot` em index.css).
                  `aria-label` é a frase que o RF6 nomeia; o texto visível segue
                  curto (CHAT_TYPING_LABEL). */}
              <ChatTypingDots label={CHAT_WRITING_LABEL} visibleLabel={CHAT_TYPING_LABEL} />
            </div>
          </div>
        )}

        {card && (
          <section className="p-4 rounded-xl bg-surface-elevated border border-hairline space-y-3 text-primary card-tactile">
            <h2 className="text-xs font-semibold text-accent-wine uppercase tracking-wider">
              {editing ? 'Corrigir os dados' : card.tipo_peca && card.tipo_peca !== 'nota' ? `Confira os dados — ${TIPO_PECA_LABEL[card.tipo_peca] ?? 'Peça'}` : 'Confira os dados'}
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
            {job.status !== 'done' && job.status !== 'failed' && (
              <ChatTypingDots label="Preparando sua homenagem…" />
            )}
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
            {audioBusy && (
              <div className="text-[13px] text-secondary flex items-center gap-2">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                Carregando o áudio
                <ChatTypingDots label="Carregando o áudio…" />
              </div>
            )}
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

        {error && <SystemNotice kind="error" text={error} />}
      </div>

      {/* Ditado por voz (opcional) */}
      {dictating && (
        <div className="w-full px-4 sm:px-8 pb-2 max-w-4xl mx-auto">
          <p role="status" className="text-xs text-secondary">{dictation.message}</p>
        </div>
      )}

      <form
        onSubmit={event => { event.preventDefault(); send(); }}
        className="w-full px-4 sm:px-8 pt-2 pb-[max(0.875rem,env(safe-area-inset-bottom))] bg-surface/85 border-t border-hairline backdrop-blur-xl"
      >
        {/* Exemplo discreto da pergunta atual: só uma dica, nunca é enviado. */}
        {example && !card && (
          <p
            className="max-w-4xl mx-auto mb-2 text-[13px] leading-snug text-secondary flex items-start gap-1.5"
            data-example-hint
          >
            <Lightbulb className="w-4 h-4 mt-[1px] shrink-0 text-secondary" aria-hidden="true" />
            <span>
              <span className="text-muted">ex.:</span>{' '}
              <span className="italic">{example}</span>
            </span>
          </p>
        )}
        <div className="flex items-center gap-2 max-w-4xl mx-auto rounded-full bg-surface-elevated border border-hairline px-3 py-1.5 shadow-sm">
          <input
            value={input}
            onChange={event => setInput(event.target.value)}
            placeholder="Escreva sua mensagem..."
            aria-label="Mensagem"
            enterKeyHint="send"
            autoComplete="off"
            className={`flex-1 min-w-0 bg-transparent border-none focus:outline-none rounded-full text-primary placeholder:text-muted text-[16px] py-2 ${CHAT_PALETTE.foco}`}
          />
          {/* Item 8 (26/dez/2026): o microfone fazia DITADO do navegador (só transcreve
              para o campo, não grava nem envia áudio). O Kevinny esperava nota de voz.
              Botão morto é pior que ausente: fica escondido até o PR do áudio do
              visitante (gravar + transcrever). O código do ditado continua no lib. */}
          {false && (
            <button
              type="button"
              onClick={toggleDictation}
              aria-label={dictating ? 'Parar ditado por voz' : 'Ativar ditado por voz'}
              className={`w-11 h-11 flex items-center justify-center rounded-full btn-tactile shrink-0 ${dictating ? 'btn-tactile-white' : 'text-secondary'}`}
            >
              {dictating ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
            </button>
          )}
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
