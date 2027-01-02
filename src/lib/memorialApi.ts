import type { ChatChoice, ReplyAudioView } from './whatsappChat';
// C5/SPEC 007: device-id persistente do dispositivo. Import explícito do .ts
// (allowImportingTsExtensions) para o módulo rodar direto no Node via
// type-stripping — é o mesmo formato dos testes de src/lib/*.test.mjs.
import { DEVICE_ID_HEADER, getDeviceId, isValidDeviceId } from './deviceId.ts';

export class MemorialApiError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, status: number, message: string) {
    super(message);
    this.code = code;
    this.status = status;
    this.name = 'MemorialApiError';
  }
}

/**
 * Prazo para uma promise (26/dez/2026, t_fe73412f). O download de artefato
 * não tinha timeout: com a rede pendurada a promise nunca resolvia e o botão
 * "Ouvir" ficava `disabled` até recarregar a página. Cópia local da
 * `withTimeout` de `chatShell.ts` — os módulos de `lib/` não importam valor
 * entre si para os testes rodarem direto em Node.
 */
function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const prazo = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(message);
      error.name = 'TimeoutError';
      reject(error);
    }, ms);
  });
  return Promise.race([promise, prazo]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

function abortError(): Error {
  const error = new Error('Requisição cancelada');
  error.name = 'AbortError';
  return error;
}

/**
 * Fecha a espera por `promise` quando `signal` aborta — o prazo vale também
 * para promises que não aceitam signal (a criação da sessão, B4 do parecer do
 * PR #22). A promise original segue, mas ninguém mais espera por ela.
 */
function abortavel<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<T>((resolve, reject) => {
    const aoAbortar = () => reject(abortError());
    signal.addEventListener('abort', aoAbortar, { once: true });
    promise.then(
      (valor) => { signal.removeEventListener('abort', aoAbortar); resolve(valor); },
      (erro) => { signal.removeEventListener('abort', aoAbortar); reject(erro); },
    );
  });
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
type FetchLike = typeof fetch;
interface Options {
  baseUrl?: string;
  fetcher?: FetchLike;
  storage?: StorageLike;
  /** Prazo do download de artefato (áudio); sem ele um fetch pendurado deixa o botão "Ouvir" morto. */
  artifactTimeoutMs?: number;
  /**
   * C5/SPEC 007: identidade anônima do dispositivo (UUID v4 canônico).
   * Quando informado (ou lido do deviceStorage), vai em TODA chamada da API
   * no header `x-memorial-device-id` — vínculo do navegador com a sessão,
   * a conversa e os artefatos, sem login. Ausente/vazio → chamadas iguais às
   * de antes do C5 (sem header).
   */
  deviceId?: string | null;
  /** Storage do device-id; padrão: localStorage do navegador (persistente). */
  deviceStorage?: StorageLike | null;
}
export interface Session { session_id: string; session_token: string }
export type VoiceEngine = 'omnivoice' | 'fish';
export interface MusicSelection {
  fonte: 'catalogo' | 'youtube';
  catalog_id?: string;
  youtube_url?: string;
  titulo?: string;
  canal?: string;
}
export interface MemorialCard {
  nome: string;
  /** Apelido carinhoso (opcional) — usado na vinheta quando informado. */
  apelido?: string;
  /** Tipo de peça: nota (padrão), aviso de horário, aviso de sepultamento. */
  tipo_peca?: 'nota' | 'aviso_horario' | 'aviso_sepultamento';
  nascimento: string;
  falecimento: string;
  cidade: string;
  velorio: string;
  sepultamento: string;
  mensagem: string;
  voz: string;
  /** Voz homologada escolhida explicitamente; sem os três campos o modo é PT-BR padrão. */
  voice_profile_id?: string;
  voice_revision?: number;
  engine?: VoiceEngine;
  musica?: MusicSelection | null;
  [key: string]: unknown;
}
export interface ConfirmationCardPayload {
  type: 'confirmation_card';
  data: MemorialCard;
  data_version: number;
  data_hash: string;
  actions: { id: string; label: string; action: string }[];
}
export interface SessionState {
  session_id: string;
  data_version: number;
  status: string;
  data?: MemorialCard;
  /**
   * Progresso da conversa (SPEC 008 p2, 02/01/2027): o que o agente já coletou
   * no atendimento, mesmo sem card completo. A página de personalização usa
   * para preencher nome, datas, frase e cerimônia.
   */
  progress?: Record<string, unknown>;
  data_hash?: string;
  confirmed_at?: string;
  confirmation_expires_at?: string;
  receipt_id?: string | null;
  [key: string]: unknown;
}
export interface PublicVoice {
  voice_profile_id: string;
  label: string;
  voice_revision: number;
  engine: VoiceEngine;
}
export interface VoicesResponse {
  voices: PublicVoice[];
  default_mode: { mode: string; label: string };
  preselected: null;
  has_catalog: boolean;
}
export interface MemorialJobArtifact {
  artifact_id: string;
  duration_ms: number | null;
  persisted: boolean;
}
export interface MemorialJob {
  job_id: string;
  status: string;
  error?: string | null;
  duration_ms?: number | null;
  artifact_url: string | null;
  render_id?: string | null;
  engine_used?: string | null;
  adjustment_of?: string | null;
  metrics?: Record<string, unknown> | null;
  artifacts?: MemorialJobArtifact[];
  [key: string]: unknown;
}
export interface MemorialResponse {
  reply?: string;
  state?: Partial<MemorialCard>;
  status?: string;
  data_version?: number;
  confirmation_card?: ConfirmationCardPayload;
  /** Compatibilidade com respostas antigas; o contrato atual usa confirmation_card.data. */
  data?: MemorialCard;
  card?: MemorialCard;
  confirmation_token?: string;
  receipt_id?: string;
  job_id?: string;
  error?: string | null;
  /** Fala do agente no chat (25/dez/2026): pending → ready pelo polling. */
  reply_audio?: ReplyAudioView | null;
  [key: string]: unknown;
}

export interface GreetingResponse {
  reply: string;
  choices: ChatChoice[];
  example?: string;
  reply_audio: ReplyAudioView | null;
}
const STORAGE_KEY = 'memorial_api_session';
const ARTIFACT_PREFIX = '/api/memorial/artifacts/';
const VOICE_ENGINES: readonly VoiceEngine[] = ['omnivoice', 'fish'];
// Rejeição persistente por storage: um token já rejeitado nunca é reaproveitado,
// mesmo que o storage não permita remover o valor antigo (guarda contra laço 401).
const rejectedSessions = new WeakMap<StorageLike, Set<string>>();

/** Aceita apenas o formato de identificador emitido pela rota de artefatos. */
export function validateArtifactUrl(value: unknown): string {
  if (typeof value !== 'string' || !/^\/api\/memorial\/artifacts\/artifact_[0-9a-f]{32}$/.test(value)) {
    throw new MemorialApiError('invalid_artifact_url', 0, 'Endereço de artefato inválido');
  }
  return value;
}

/** Extrai apenas o id canônico; o fetch autenticado nunca usa a URL do servidor como veio. */
export function artifactIdFromUrl(value: unknown): string {
  return validateArtifactUrl(value).slice(ARTIFACT_PREFIX.length);
}

function validSession(value: unknown): value is Session {
  if (!value || typeof value !== 'object') return false;
  const s = value as Partial<Session>;
  return typeof s.session_id === 'string' && /^[a-zA-Z0-9_-]+$/.test(s.session_id)
    && typeof s.session_token === 'string' && /^\S+$/.test(s.session_token);
}

function validVoice(value: unknown): value is PublicVoice {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<PublicVoice>;
  return typeof v.voice_profile_id === 'string' && v.voice_profile_id.length > 0
    && typeof v.label === 'string'
    && typeof v.voice_revision === 'number' && Number.isInteger(v.voice_revision) && v.voice_revision >= 1
    && typeof v.engine === 'string' && (VOICE_ENGINES as readonly string[]).includes(v.engine);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * `reply_audio` do servidor (fala do agente no chat). Validação local: os
 * testes correm `.ts` direto no Node (sem bundler), então este módulo não
 * importa valores de outro .ts — só tipos (apagados na execução).
 */
function validReplyAudio(value: unknown): ReplyAudioView | null {
  if (!isRecord(value)) return null;
  const status = value.status;
  if (status !== 'pending' && status !== 'ready' && status !== 'unavailable') return null;
  const url = typeof value.url === 'string' && /^\/api\/memorial\/artifacts\/artifact_[0-9a-f]{32}$/.test(value.url)
    ? value.url
    : undefined;
  return {
    status,
    audio_key: typeof value.audio_key === 'string' ? value.audio_key : undefined,
    artifact_id: typeof value.artifact_id === 'string' ? value.artifact_id : undefined,
    url,
    engine: typeof value.engine === 'string' ? value.engine : null,
    voice: typeof value.voice === 'string' ? value.voice : null,
    reason: typeof value.reason === 'string' ? value.reason : undefined,
  };
}

function validChatChoices(value: unknown): ChatChoice[] {
  if (!Array.isArray(value)) return [];
  const choices: ChatChoice[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    if (typeof item.label !== 'string' || !item.label.trim()) continue;
    // C6: `id` é opcional no cliente (o servidor numera; se faltar, numera aqui).
    const id = typeof item.id === 'string' && item.id.trim() ? item.id : `c${choices.length + 1}`;
    choices.push({ id, label: item.label });
  }
  return choices;
}

function invalidResponse(status = 0): MemorialApiError {
  return new MemorialApiError('invalid_response', status, 'Resposta inválida');
}

/** Formato do candidato da busca de música (prévia de link estilo WhatsApp — 28/dez/2026). */
export interface MusicSearchPreview {
  query: string;
  candidates: Array<{ id: string; title: string; duration_s?: number; url: string; thumbnail?: string; uploader?: string }>;
}

function validCandidate(value: unknown): MusicSearchPreview['candidates'][number] | null {
  if (!isRecord(value) || typeof value.title !== 'string' || typeof value.url !== 'string') return null;
  return {
    id: typeof value.id === 'string' ? value.id : '',
    title: value.title,
    duration_s: typeof value.duration_s === 'number' ? value.duration_s : undefined,
    url: value.url,
    thumbnail: typeof value.thumbnail === 'string' ? value.thumbnail : undefined,
    uploader: typeof value.uploader === 'string' ? value.uploader : undefined,
  };
}

export class MemorialApi {
  private readonly baseUrl: string;
  private readonly fetcher: FetchLike;
  private readonly storage?: StorageLike;
  /** C5: identidade anônima do dispositivo (vai em toda chamada, sem login). */
  private readonly deviceId: string;
  /** Prazo do download de artefato (padrão 20 s: cobre rede lenta sem deixar o botão morto). */
  private readonly artifactTimeoutMs: number;
  private session?: Session;
  private sessionPromise?: Promise<Session>;
  /** Tokens rejeitados nesta instância (cobre o caso sem storage). */
  private readonly rejected = new Set<string>();

  constructor(options: Options = {}) {
    this.baseUrl = (options.baseUrl ?? '/api/memorial').replace(/\/+$/, '');
    this.fetcher = options.fetcher ?? globalThis.fetch.bind(globalThis);
    this.artifactTimeoutMs = options.artifactTimeoutMs ?? 20_000;
    // C5/SPEC 007: a sessão anônima passa a viver no localStorage — fechar a
    // aba não perde mais o token (o histórico de 7 dias deixava de ficar
    // órfão). `memorial_api_session` continua sendo a chave (migração suave).
    try { this.storage = options.storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined); } catch { /* storage desabilitado */ }
    // C5: device-id persistente (UUID v4 em localStorage). Sem storage → ''
    // e nenhuma chamada leva o header (fluxo idêntico ao de antes do C5).
    let deviceStorage: StorageLike | undefined;
    try {
      deviceStorage = options.deviceStorage === null
        ? undefined
        : (options.deviceStorage ?? (typeof window !== 'undefined' ? window.localStorage : undefined));
    } catch { deviceStorage = undefined; }
    const explicit = options.deviceId;
    this.deviceId = isValidDeviceId(explicit) ? explicit : (deviceStorage ? getDeviceId(deviceStorage) : '');
    try {
      const saved = this.storage?.getItem(STORAGE_KEY);
      const parsed: unknown = saved ? JSON.parse(saved) : undefined;
      const usable = validSession(parsed) && !this.isRejected(parsed.session_token);
      if (usable) this.session = parsed;
    } catch { /* fallback em memória */ }
  }

  /** Device-id desta instância (vazio quando não há storage/dispositivo). */
  getDeviceId(): string {
    return this.deviceId;
  }

  /** true quando existe sessão em memória (permite hidratar sem criar uma nova). */
  hasSession(): boolean {
    return this.session !== undefined;
  }

  /** Token já rejeitado nesta instância ou neste storage. */
  private isRejected(token: string): boolean {
    if (this.rejected.has(token)) return true;
    return Boolean(this.storage && rejectedSessions.get(this.storage)?.has(token));
  }

  private clearSession(expected?: Session): void {
    if (expected && this.session !== expected) return;
    if (expected) {
      this.rejected.add(expected.session_token);
      if (this.storage) {
        const rejected = rejectedSessions.get(this.storage) ?? new Set<string>();
        rejected.add(expected.session_token);
        rejectedSessions.set(this.storage, rejected);
      }
    }
    this.session = undefined;
    try { this.storage?.removeItem(STORAGE_KEY); } catch { /* fallback em memória */ }
  }

  private async errorFrom(response: Response): Promise<MemorialApiError> {
    let payload: unknown;
    try { payload = await response.json(); } catch { payload = undefined; }
    const error = isRecord(payload) && isRecord(payload.error) ? payload.error : undefined;
    const code = error && typeof error.code === 'string' ? error.code : 'request_failed';
    const message = error && typeof error.message === 'string' ? error.message : 'Serviço indisponível';
    return new MemorialApiError(code, response.status, message);
  }

  private async request(path: string, method: string, body?: unknown, session?: Session, signal?: AbortSignal): Promise<unknown> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (session) headers.Authorization = `Bearer ${session.session_token}`;
    // C5: toda chamada carrega o device-id do dispositivo (vínculo do
    // navegador com sessão, conversa e artefatos — sem login e sem cookie).
    if (this.deviceId) headers[DEVICE_ID_HEADER] = this.deviceId;
    const response = await this.fetcher(`${this.baseUrl}${path}`, {
      method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      ...(signal ? { signal } : {}),
    });
    if (!response.ok) {
      if (response.status === 401 && session) this.clearSession(session);
      throw await this.errorFrom(response);
    }
    let payload: unknown;
    try { payload = await response.json(); } catch { payload = undefined; }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw invalidResponse(response.status);
    return payload;
  }

  /**
   * Cria (ou reaproveita) a sessão. Concorrência: chamadas simultâneas
   * compartilham a mesma promise — nunca nascem duas sessões por engano.
   * Um token já rejeitado não é reutilizado (isRejected).
   */
  async createSession(signal?: AbortSignal): Promise<Session> {
    if (this.session && !this.isRejected(this.session.session_token)) return this.session;
    if (this.session) this.clearSession(this.session);
    if (!this.sessionPromise) {
      this.sessionPromise = (async () => {
        const response = await this.request('/sessions', 'POST', undefined, undefined, signal);
        if (signal?.aborted) throw abortError();
        if (!validSession(response)) throw invalidResponse();
        if (this.isRejected(response.session_token)) throw invalidResponse();
        this.session = response;
        try { this.storage?.setItem(STORAGE_KEY, JSON.stringify(response)); } catch { /* fallback em memória */ }
        return response;
      })();
    }
    const pending = this.sessionPromise;
    try {
      return await (signal ? abortavel(pending, signal) : pending);
    } finally {
      // Abortou (prazo estourado): a criação pendurada é esquecida, para que
      // "Tentar de novo" comece uma criação nova em vez de herdar a pendurada.
      if (this.sessionPromise === pending) this.sessionPromise = undefined;
    }
  }

  async getState(): Promise<SessionState> {
    const s = await this.createSession();
    const payload = await this.request(`/sessions/${encodeURIComponent(s.session_id)}`, 'GET', undefined, s);
    return this.parseState(payload);
  }

  private parseState(payload: unknown): SessionState {
    if (!isRecord(payload)) throw invalidResponse();
    if (typeof payload.session_id !== 'string') throw invalidResponse();
    if (typeof payload.data_version !== 'number' || !Number.isInteger(payload.data_version) || payload.data_version < 0) throw invalidResponse();
    if (typeof payload.status !== 'string') throw invalidResponse();
    if (payload.data !== undefined && payload.data !== null && !isRecord(payload.data)) throw invalidResponse();
    const state = { ...payload } as SessionState;
    return { ...state, session_id: payload.session_id, data_version: payload.data_version, status: payload.status };
  }

  async sendChat(message: string): Promise<MemorialResponse> {
    const s = await this.createSession();
    const payload = await this.request('/chat', 'POST', { session_id: s.session_id, message }, s);
    return payload as MemorialResponse;
  }

  /**
   * Abertura do atendimento (texto fixo do servidor, com negrito e escolhas) e
   * a fala do mesmo texto. Nunca manda texto nosso para síntese.
   */
  async getGreeting(): Promise<GreetingResponse> {
    const s = await this.createSession();
    const payload = await this.request('/chat/greeting', 'POST', {}, s);
    if (!isRecord(payload) || typeof payload.reply !== 'string' || payload.reply.trim() === '') throw invalidResponse();
    return {
      reply: payload.reply,
      choices: validChatChoices(payload.choices),
      reply_audio: validReplyAudio(payload.reply_audio),
    };
  }

  /** Estado da fala de uma resposta do agente (200 pronto / 202 ainda gerando). */
  async getChatAudio(audioKey: string): Promise<ReplyAudioView> {
    if (typeof audioKey !== 'string' || !/^chataudio_[a-f0-9]{32}$/.test(audioKey)) {
      throw new MemorialApiError('invalid_audio_key', 0, 'Chave de áudio inválida');
    }
    const s = await this.createSession();
    const payload = await this.request(`/chat/audio/${encodeURIComponent(audioKey)}`, 'GET', undefined, s);
    const view = validReplyAudio(payload);
    if (!view) throw invalidResponse();
    return view;
  }

  async confirm(dataVersion: number): Promise<unknown> {
    const s = await this.createSession();
    return this.request(`/sessions/${encodeURIComponent(s.session_id)}/confirm`, 'POST', { data_version: dataVersion }, s);
  }

  /** Busca de música no YouTube (mesma busca do agente) — usada para resolver a prévia de um link colado pelo visitante. */
  async searchMusic(query: string): Promise<MusicSearchPreview> {
    const s = await this.createSession();
    const payload = await this.request('/music/search', 'POST', { session_id: s.session_id, query }, s);
    // A rota /music/search responde o MusicSearchResult PLANO ({query, is_direct_url,
    // confirmation_prompt, candidates}) — sem wrapper {result: …} (contrato real provado em
    // produção no t_868e0e42; o wrapper era de uma API falsa do review da PR #32).
    if (!isRecord(payload) || !Array.isArray(payload.candidates)) throw invalidResponse();
    const candidates = (payload.candidates as unknown[]).map(validCandidate).filter((c): c is MusicSearchPreview['candidates'][number] => c !== null);
    return { query, candidates };
  }

  async patchData(data: Record<string, unknown>, dataVersion: number): Promise<SessionState> {
    const s = await this.createSession();
    const payload = await this.request(`/sessions/${encodeURIComponent(s.session_id)}/data`, 'PATCH', { data, data_version: dataVersion }, s);
    return this.parseState(payload);
  }

  async generate(confirmationToken: string, dataVersion: number): Promise<unknown> {
    const s = await this.createSession();
    return this.request('/vinheta/generate', 'POST', { session_id: s.session_id, confirmation_token: confirmationToken, data_version: dataVersion }, s);
  }

  /** Histórico da sessão atual (jobs reais persistidos no memorial-api). */
  async getHistory(): Promise<MemorialJob[]> {
    const s = await this.createSession();
    const payload = await this.request('/history', 'GET', undefined, s);
    if (!isRecord(payload) || !Array.isArray(payload.jobs)) throw invalidResponse();
    return payload.jobs.map((job) => this.parseJob(job));
  }

  /**
   * Token da sessão corrente (opaco) — usado pelo cliente para provar posse
   * do job ao salvar no histórico do usuário (C3: /user/vinhetas).
   */
  async getSessionToken(): Promise<string> {
    const s = await this.createSession();
    return s.session_token;
  }

  /**
   * C3/SPEC 007 (RF5): histórico POR USUÁRIO (Supabase). Requer o JWT do
   * usuário logado (login leve) no Authorization — não confunde com a sessão
   * anônima. O fallback anônimo continua sendo getHistory().
   */
  async getUserHistory(userAccessToken: string): Promise<MemorialJob[]> {
    if (typeof userAccessToken !== 'string' || !userAccessToken) {
      throw new MemorialApiError('user_unauthenticated', 401, 'Faça login para ver seu histórico');
    }
    const payload = await this.request('/user/history', 'GET', undefined, {
      session_id: 'user', session_token: userAccessToken,
    } as Session);
    if (!isRecord(payload) || !Array.isArray(payload.vinhetas)) throw invalidResponse();
    return payload.vinhetas.map((row) => this.parseUserVinheta(row));
  }

  /**
   * Salva no histórico do usuário uma vinheta concluída (job done da sessão
   * corrente). Idempotente no servidor; sem efeito no fallback anônimo.
   */
  async saveUserVinheta(userAccessToken: string, input: {
    job_id: string;
    session_token: string;
    title?: string;
    artifact_url?: string | null;
    duration_ms?: number | null;
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    if (typeof userAccessToken !== 'string' || !userAccessToken) {
      throw new MemorialApiError('user_unauthenticated', 401, 'Faça login para ver seu histórico');
    }
    await this.request('/user/vinhetas', 'POST', input, {
      session_id: 'user', session_token: userAccessToken,
    } as Session);
  }

  /**
   * SPEC 008: guarda o CÓDIGO da arte no Supabase, no MESMO registro da
   * conversa (tabela `homenagens` da sessão, amarrada ao device-id da sessão
   * — nunca um registro novo por arte). A foto NUNCA vai no servidor: só o
   * template + textos + framing (zoom/posição dentro da caixa).
   */
  async saveArte(arte: {
    template_id: string;
    nome: string;
    datas: string;
    frase: string;
    cerimonia?: string;
    foto_zoom?: number;
    foto_pos_x?: number;
    foto_pos_y?: number;
  }): Promise<void> {
    const s = await this.createSession();
    await this.request(`/sessions/${encodeURIComponent(s.session_id)}/arte`, 'PUT', { arte }, s);
  }

  /** Lê o código da arte salvo para a sessão corrente (ausente = null). */
  async getArte(): Promise<{ arte: Record<string, unknown> } | null> {
    const s = await this.createSession();
    const payload = await this.request(`/sessions/${encodeURIComponent(s.session_id)}/arte`, 'GET', undefined, s) as Record<string, unknown>;
    if (!payload || typeof payload !== 'object') return null;
    const arte = payload.arte;
    if (!arte || typeof arte !== 'object' || Array.isArray(arte)) return null;
    return { arte: arte as Record<string, unknown> };
  }

  /** Converte uma linha de user_vinhetas no mesmo shape de job (view do histórico). */
  private parseUserVinheta(value: unknown): MemorialJob {
    if (!isRecord(value)) throw invalidResponse();
    if (typeof value.job_id !== 'string') throw invalidResponse();
    const artifactUrl = typeof value.artifact_url === 'string' ? validateArtifactUrl(value.artifact_url) : null;
    const durationMs = typeof value.duration_ms === 'number' ? value.duration_ms : null;
    const metadata = isRecord(value.metadata) ? value.metadata : {};
    return {
      job_id: value.job_id,
      status: 'done',
      error: null,
      duration_ms: durationMs,
      artifact_url: artifactUrl,
      engine_used: typeof metadata.engine_used === 'string' ? metadata.engine_used : null,
      adjustment_of: null,
      metrics: null,
      user_title: typeof value.title === 'string' ? value.title : undefined,
      created_at: typeof value.created_at === 'string' ? value.created_at : undefined,
    } as MemorialJob;
  }

  /** Catálogo público de vozes homologadas (sem autenticação, sem pré-seleção). */
  async getVoices(): Promise<VoicesResponse> {
    const payload = await this.request('/voices', 'GET');
    if (!isRecord(payload) || !Array.isArray(payload.voices)) throw invalidResponse();
    const voices = payload.voices.map((voice) => {
      if (!validVoice(voice)) throw invalidResponse();
      return {
        voice_profile_id: voice.voice_profile_id,
        label: voice.label,
        voice_revision: voice.voice_revision,
        engine: voice.engine,
      } satisfies PublicVoice;
    });
    const defaultMode = isRecord(payload.default_mode) ? payload.default_mode : {};
    return {
      voices,
      default_mode: {
        mode: typeof defaultMode.mode === 'string' ? defaultMode.mode : 'default_pt_br',
        label: typeof defaultMode.label === 'string' ? defaultMode.label : 'Narração padrão PT-BR',
      },
      preselected: null,
      has_catalog: typeof payload.has_catalog === 'boolean' ? payload.has_catalog : voices.length > 0,
    };
  }

  /**
   * Baixa os bytes do áudio autenticado por Bearer. O token nunca vai na URL:
   * a rota é montada a partir do baseUrl + id canônico validado.
   *
   * Prazo fixo (26/dez/2026, t_fe73412f): sem ele, um GET pendurado deixava a
   * promise aberta para sempre e o botão "Ouvir" `disabled` até recarregar a
   * página. Estourado o prazo, a requisição é abortada e vira erro
   * `artifact_timeout` — quem chama decide como avisar.
   */
  async fetchArtifactBytes(artifactUrl: string): Promise<Blob> {
    const artifactId = artifactIdFromUrl(artifactUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.artifactTimeoutMs);
    // Duas garantias de prazo, independentes: o `signal` cancela a requisição
    // de verdade quando o fetcher o respeita; o `withTimeout` fecha a promise
    // mesmo quando não respeita (polyfill, fetcher injetado, corpo que chega
    // e trava). Sem a segunda, um fetch que ignora o signal deixaria o botão
    // morto — que é exatamente o bug de produção.
    const baixar = async (): Promise<Blob> => {
      // A criação da sessão entra no MESMO prazo do download (B4 do parecer do
      // PR #22): sem sessão (aba nova, ou depois de 401) um POST /sessions
      // pendurado deixava o botão "Ouvir" `disabled` sem volta.
      const s = await this.createSession(controller.signal);
      const response = await this.fetcher(`${this.baseUrl}/artifacts/${encodeURIComponent(artifactId)}`, {
        method: 'GET',
        // C5/SPEC 007: o device-id vai junto — o servidor reconhece a posse
        // do artefato por sessão ANTERIOR do mesmo navegador (a sessão nova
        // autentica, o dispositivo prova que o áudio é dele).
        headers: {
          Accept: 'audio/*, application/octet-stream',
          Authorization: `Bearer ${s.session_token}`,
          ...(this.deviceId ? { [DEVICE_ID_HEADER]: this.deviceId } : {}),
        },
        signal: controller.signal,
      });
      if (!response.ok) {
        if (response.status === 401) this.clearSession(s);
        throw await this.errorFrom(response);
      }
      const contentType = response.headers?.get?.('content-type') ?? '';
      if (contentType.includes('json')) throw invalidResponse(response.status);
      const blob = await response.blob();
      if (!blob || blob.size === 0) throw new MemorialApiError('invalid_response', response.status, 'Áudio vazio');
      return blob;
    };
    try {
      return await withTimeout(baixar(), this.artifactTimeoutMs, 'O áudio demorou demais para chegar');
    } catch (error) {
      if (controller.signal.aborted || (error instanceof Error && error.name === 'TimeoutError')) {
        throw new MemorialApiError('artifact_timeout', 0, 'O áudio demorou demais para chegar');
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  private parseJob(value: unknown): MemorialJob {
    if (!isRecord(value)) throw invalidResponse();
    if (typeof value.job_id !== 'string' || typeof value.status !== 'string') {
      throw new MemorialApiError('invalid_response', 0, 'Job inválido');
    }
    const artifact = value.artifact_url == null ? null : validateArtifactUrl(value.artifact_url);
    return { ...value, job_id: value.job_id, status: value.status, artifact_url: value.status === 'done' ? artifact : null } as MemorialJob;
  }

  async getJob(jobId: string): Promise<MemorialJob> {
    const s = await this.createSession();
    const result = await this.request(`/jobs/${encodeURIComponent(jobId)}`, 'GET', undefined, s);
    return this.parseJob(result);
  }
}
