import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { NARRATION_VERSION } from './narration.js';

export type SessionStatus = 'collecting' | 'awaiting_confirmation' | 'confirmed' | 'generating' | 'done';
export type JobStatus = 'pending_dispatch' | 'queued' | 'running' | 'done' | 'failed';

/**
 * Motor de síntese permitido. Decisão do Estúdio (16/dez/2026): Fish Audio
 * primeiro (DECISOES-005-R3 item 5), OmniVoice como fallback automático.
 * No audio-service o Fish roda via OpenRouter (nuvem); o OmniVoice é local.
 */
export type VoiceEngine = 'omnivoice' | 'fish';

/** Escolha de música confirmada pelo visitante; entra no card e no hash. */
export interface MusicSelection {
  fonte: 'catalogo' | 'youtube';
  /** Obrigatório quando fonte='catalogo'. */
  catalog_id?: string;
  /** Obrigatório quando fonte='youtube' (URL canônica do candidato confirmado). */
  youtube_url?: string;
  /** Título exibido ao visitante na confirmação. */
  titulo?: string;
  /** Canal do candidato do YouTube (quando houver). */
  canal?: string;
}

export interface CardData {
  nome: string;
  /**
   * Apelido carinhoso (opcional — a skill usa "quando houver": blocos 2, 3 e 9
   * do roteiro). Não é exigido na coleta; vazio/ausente = não informado.
   */
  apelido?: string;
  /**
   * Tipo de peça (t_617c5124, decisão do Kevinny): 'nota' (nota de falecimento,
   * padrão), 'aviso_horario' (mudança de horário do velório) ou
   * 'aviso_sepultamento' (aviso do sepultamento para outro dia). Opcional;
   * ausente = 'nota'. Muda o roteiro (blocos) e o hash do card.
   */
  tipo_peca?: 'nota' | 'aviso_horario' | 'aviso_sepultamento';
  /** Idade direta (quando a pessoa não soube o nascimento). Só o número. */
  idade?: string;
  nascimento: string;
  falecimento: string;
  cidade: string;
  velorio: string;
  sepultamento: string;
  mensagem: string;
  /** Legado: rótulo da voz para sessões anteriores. R3 cobra a combinação explícita abaixo. */
  voz: string;
  /** Modo padrão PT-BR: nenhum voice_id é inventado. */
  voice_profile_id?: string;
  voice_revision?: number;
  engine?: VoiceEngine;
  /**
   * Música confirmada pelo visitante (catálogo ou candidato do YouTube).
   * Só entra por confirmação explícita (endpoint/tool de confirmação de
   * música) — nunca por estado livre do modelo. Faz parte do hash: trocar
   * a música invalida a confirmação anterior (CT02).
   */
  musica?: MusicSelection;
}

export interface CardAction {
  id: 'confirm_generate' | 'edit_info';
  label: string;
  action: 'generate' | 'edit';
}

export interface ConfirmationCard {
  type: 'confirmation_card';
  data: CardData;
  data_version: number;
  data_hash: string;
  actions: CardAction[];
}

export interface MemorialSession {
  session_id: string;
  data_version: number;
  status: SessionStatus;
  data?: CardData;
  /**
   * C5/SPEC 007: âncora anônima do dispositivo que criou a sessão
   * (header `x-memorial-device-id`, UUID v4, sem login e sem PII). Amarra
   * sessão/conversa/jobs/artefatos ao navegador de origem. Opcional:
   * chamadas sem o header criam sessão sem vínculo.
   */
  device_id?: string;
  /** Hash SHA-256 do token de sessão; o valor bruto nunca é persistido. */
  session_token_hash: string;
  /** Hash SHA-256 do token de confirmação ativo; undefined quando não há confirmação válida. */
  confirmation_token_hash?: string;
  confirmation_data_hash?: string;
  confirmation_data_version?: number;
  confirmation_expires_at?: string;
  confirmed_at?: string;
  /**
   * Identificador público do recibo de confirmação ativo (não é segredo):
   * é o que o agente apresenta à ferramenta gerar_vinheta. Nasce no clique
   * de confirmação e morre com ele (consumo ou mudança de dados).
   */
  confirmation_receipt_id?: string;
  /** Registro do último consumo (para replay idempotente). */
  consumed_confirmation_token_hash?: string;
  consumed_confirmation_data_version?: number;
  consumed_confirmation_data_hash?: string;
  consumed_job_id?: string;
  consumed_receipt_id?: string;
  created_at: string;
  updated_at: string;
}

export interface ArtifactMetadata {
  artifact_id: string;
  content_type: string;
  size: number;
  sha256: string;
  created_at: string;
}

export interface JobArtifact {
  artifact_id: string;
  content_type: string;
  duration_ms?: number;
}

export interface MemorialJob {
  job_id: string;
  session_id: string;
  data_version: number;
  data_hash: string;
  idempotency_key: string;
  status: JobStatus;
  provider_job_id?: string;
  created_at: string;
  updated_at: string;
  artifacts?: JobArtifact[];
  error?: string | null;
  /** Snapshot dos dados confirmados que este job renderiza (imutável). */
  data?: CardData;
  /** Overrides de apresentação aplicados (ajustes pós-confirmação). */
  overrides?: Record<string, number>;
  /** Job original quando este é um ajuste de apresentação. */
  adjustment_of?: string;
  /** render_id do audio-service (cache de render: mesmo id = mesmo áudio). */
  render_id?: string;
  /** Motor que produziu a voz (fish-v1, omnivoice, ...). */
  engine_used?: string;
  /** Métricas medidas do render (LUFS, TP, duck, duração...). */
  metrics?: Record<string, unknown>;
}

export type ApiErrorCode =
  | 'invalid_data'
  | 'invalid_session'
  | 'forbidden'
  | 'method_not_allowed'
  | 'not_found'
  | 'version_conflict'
  | 'incomplete_data'
  | 'stale_version'
  | 'confirmation_required'
  | 'stale_confirmation'
  | 'confirmation_mismatch'
  | 'job_not_found'
  | 'artifact_not_found'
  | 'audio_not_found'
  | 'audio_unavailable'
  | 'atendimento_unavailable'
  | 'music_unavailable'
  | 'music_search_failed'
  | 'music_not_found'
  | 'invalid_override'
  | 'receipt_invalid'
  | 'job_failed'
  | 'transcription_failed'
  // C3/SPEC 007 (RF5): login leve + histórico por usuário no Supabase.
  | 'auth_unavailable'
  | 'auth_send_failed'
  | 'invalid_email'
  | 'invalid_login'
  | 'user_unauthenticated'
  | 'user_history_unavailable'
  | 'user_history_write_failed'
  | 'job_not_done';

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly httpStatus: number;
  readonly details?: Record<string, unknown>;

  constructor(code: ApiErrorCode, message: string, httpStatus: number, details?: Record<string, unknown>) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }
}

const DATE_RE = /^(\d{2})\/(\d{2})\/(\d{4})$/;
const VOICE_RE = /^voz-solene-(masculina|feminina)$/;
// t_617c5124 (Kevinny, 28/12): locais genéricos não são narráveis (skill §6 pede {LOCAL} real).
const GENERIC_LOCAL_RE = /\b(cemitério local|cemiterio local|cemitério da cidade|cemiterio da cidade|cemitério daqui|no cemitério local|capela local|local usual)\b/i;
// Horário presente? 9h, 09h30, 9:30, 14h, às 9h…
const TEMPO_RE = /\b\d{1,2}\s*[h:]\s*\d{0,2}\b|\b\d{1,2}\s*h\b/i;
// Palavra de local real (nome do cemitério/capela/igreja…).
const LOCAL_RE = /\b(cemitério|cemit[eé]rio|capela|igreja|jardim|parque|memorial|jazigo|necr[óo]pole|cova|s[ãa]o\s|santa\s|santo\s)\b/i;
// «Não haverá sepultamento» / «Não haverá velório»: cerimônia ausente.
const CERIMONIA_AUSENTE_RE = /n[ãa]o haver[áa]\s+(sepultamento|vel[óo]rio)/i;
const VOICE_ENGINES: readonly VoiceEngine[] = ['omnivoice', 'fish'];
export const CONFIRMATION_TTL_MS = 15 * 60 * 1000;

export type VoiceSelection =
  | { mode: 'default_pt_br' }
  | { mode: 'catalog'; voice_profile_id: string; voice_revision: number; engine: VoiceEngine };

export type VoiceCatalogStatus = 'pendente' | 'homologado' | 'revogado';

export interface VoiceProfile {
  voice_profile_id: string;
  label: string;
  voice_revision: number;
  engine: VoiceEngine;
  status: VoiceCatalogStatus;
}

export interface PublicVoice {
  voice_profile_id: string;
  label: string;
  voice_revision: number;
  engine: VoiceEngine;
}

export interface VoiceCatalog {
  listPublicVoices(): PublicVoice[];
  getVoice(voiceProfileId: string): VoiceProfile | undefined;
  hasHomologatedVoices(): boolean;
}

/**
 * Modo explícito do card. Sem `voice_profile_id`/revisão/motor, o modo é PT-BR padrão
 * (não se inventa um voice_id). Com qualquer um dos três, todos são obrigatórios e o
 * resultado é uma seleção de catálogo.
 */
export function resolveVoiceSelection(data: CardData): VoiceSelection {
  const profile = data.voice_profile_id;
  const revision = data.voice_revision;
  const engine = data.engine;
  const hasProfile = profile !== undefined && profile !== null;
  const hasRevision = revision !== undefined && revision !== null;
  const hasEngine = engine !== undefined && engine !== null;
  if (!hasProfile && !hasRevision && !hasEngine) return { mode: 'default_pt_br' };
  if (!hasProfile || !hasRevision || !hasEngine) {
    throw new ApiError('invalid_data', 'Seleção de voz incompleta: voice_profile_id, voice_revision e engine devem ser fornecidos juntos', 422);
  }
  if (!Number.isInteger(revision) || (revision as number) < 1) {
    throw new ApiError('invalid_data', 'voice_revision deve ser inteiro >= 1', 422);
  }
  if (!VOICE_ENGINES.includes(engine as VoiceEngine)) {
    throw new ApiError('invalid_data', 'engine de voz não suportado', 422);
  }
  return {
    mode: 'catalog',
    voice_profile_id: profile,
    voice_revision: revision,
    engine,
  };
}

function toEpochDay(value: string): number {
  const [day, month, year] = value.split('/').map(Number);
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

function isValidCalendarDate(value: string): boolean {
  const match = DATE_RE.exec(value);
  if (!match) return false;
  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);
  const candidate = new Date(Date.UTC(year, month - 1, day));
  return (
    candidate.getUTCFullYear() === year &&
    candidate.getUTCMonth() === month - 1 &&
    candidate.getUTCDate() === day
  );
}

function canonicalize(value: unknown): unknown {
  if (value === undefined) return undefined;
  if (value === null || typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value instanceof Date) {
    throw new TypeError('Datas devem ser strings DD/MM/AAAA; Date não é aceito no hash canônico');
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const inner = canonicalize(record[key]);
      if (inner !== undefined) out[key] = inner;
    }
    return out;
  }
  throw new TypeError(`Tipo não suportado no hash canônico: ${typeof value}`);
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

export function hashToken(token: string): string {
  return sha256Hex(token);
}

export function validateCardData(data: unknown): asserts data is CardData {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw new ApiError('invalid_data', 'Dados do card inválidos', 422);
  }
  const record = data as Record<string, unknown>;
  const required: Array<keyof CardData> = [
    'nome',
    'falecimento',
    'cidade',
    'velorio',
    'sepultamento',
    'mensagem',
    'voz',
  ];
  for (const field of required) {
    const value = record[field];
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw new ApiError('invalid_data', `Campo obrigatório ausente ou vazio: ${field}`, 422);
    }
  }
  // t_617c5124 (complemento do Kevinny, 28/12): mínimo obrigatório SEM nascimento.
  // A skill §6 PROÍBE narrar a data de nascimento; ela só calcula a idade. Se a
  // pessoa não souber o nascimento, a idade direta no card também vale.
  const temNascimento = typeof record.nascimento === 'string' && record.nascimento.trim() !== '';
  const temIdadeDireta = typeof record.idade === 'string' && record.idade.trim() !== '';
  if (!temNascimento && !temIdadeDireta) {
    throw new ApiError('invalid_data', 'card sem idade: informe nascimento (DD/MM/AAAA) ou idade direta no campo idade', 422);
  }
  if (temIdadeDireta && !/^\d{1,3}$/.test(record.idade as string)) {
    throw new ApiError('invalid_data', 'idade deve ser só o número (ex.: 84)', 422);
  }
  if (record.apelido !== undefined) {
    if (typeof record.apelido !== 'string' || record.apelido.length > 80) {
      throw new ApiError('invalid_data', 'apelido deve ser texto (até 80 caracteres)', 422);
    }
  }
  if (record.tipo_peca !== undefined && !['nota', 'aviso_horario', 'aviso_sepultamento'].includes(record.tipo_peca as string)) {
    throw new ApiError('invalid_data', 'tipo_peca deve ser nota, aviso_horario ou aviso_sepultamento', 422);
  }
  if (temNascimento && !isValidCalendarDate(record.nascimento as string)) {
    throw new ApiError('invalid_data', 'nascimento deve ser DD/MM/AAAA válido', 422);
  }
  if (!isValidCalendarDate(record.falecimento as string)) {
    throw new ApiError('invalid_data', 'falecimento deve ser DD/MM/AAAA válido', 422);
  }
  if (temNascimento && toEpochDay(record.falecimento as string) < toEpochDay(record.nascimento as string)) {
    throw new ApiError('invalid_data', 'falecimento não pode ser anterior ao nascimento', 422);
  }
  if (!VOICE_RE.test(record.voz as string)) {
    throw new ApiError('invalid_data', 'voz deve ser voz-solene-masculina ou voz-solene-feminina', 422);
  }
  // t_617c5124 (ordem do Kevinny, 28/12): sepultamento/velório exigem LOCAL
  // REAL + HORÁRIO. Genéricos ('cemitério local', 'cemitério da cidade'…) não
  // são narráveis — a skill §6 pede {LOCAL} concreto. «Não haverá
  // sepultamento/velório» fica liberado (cerimônia ausente, roteiro omite).
  for (const campo of ['sepultamento', 'velorio'] as const) {
    const valor = record[campo] as string;
    if (CERIMONIA_AUSENTE_RE.test(valor)) continue;
    if (GENERIC_LOCAL_RE.test(valor)) {
      throw new ApiError('invalid_data', `${campo} precisa do NOME real do local (não aceitamos 'cemitério local')`, 422);
    }
    if (!TEMPO_RE.test(valor)) {
      throw new ApiError('invalid_data', `${campo} precisa de horário (ex.: 9h, 09h30, 9:30)`, 422);
    }
    if (!LOCAL_RE.test(valor)) {
      throw new ApiError('invalid_data', `${campo} precisa do NOME real do local (cemitério/capela) — horário sozinho não basta`, 422);
    }
  }
  // Valida a combinação explícita de voz (modo padrão ou catálogo). Sem catálogo,
  // o atendimento/serviço decide se o modo padrão é permitido; aqui só a forma.
  resolveVoiceSelection(data as CardData);
  validateMusicSelection((data as CardData).musica);
}

const YOUTUBE_URL_RE = /^https:\/\/(www\.)?(youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/shorts\/)[A-Za-z0-9_-]{6,}/;

/**
 * Forma da música confirmada. YouTube só entra com URL canônica + título do
 * candidato que o visitante aprovou; catálogo só com catalog_id. Misturar
 * fontes ou inventar campos é inválido (fail-closed).
 */
export function validateMusicSelection(musica: MusicSelection | undefined): void {
  if (musica === undefined || musica === null) return;
  if (typeof musica !== 'object' || Array.isArray(musica)) {
    throw new ApiError('invalid_data', 'musica inválida', 422);
  }
  const record = musica as unknown as Record<string, unknown>;
  const allowed = ['fonte', 'catalog_id', 'youtube_url', 'titulo', 'canal'];
  if (Object.keys(record).some((key) => !allowed.includes(key))) {
    throw new ApiError('invalid_data', 'musica com campos não permitidos', 422);
  }
  for (const key of ['catalog_id', 'youtube_url', 'titulo', 'canal']) {
    const value = record[key];
    if (value !== undefined && (typeof value !== 'string' || value.trim() === '' || value.length > 500)) {
      throw new ApiError('invalid_data', `musica.${key} inválido`, 422);
    }
  }
  if (musica.fonte === 'catalogo') {
    if (!musica.catalog_id) throw new ApiError('invalid_data', 'musica.catalog_id é obrigatório', 422);
    if (musica.youtube_url) throw new ApiError('invalid_data', 'musica de catálogo não aceita youtube_url', 422);
    return;
  }
  if (musica.fonte === 'youtube') {
    if (!musica.youtube_url || !YOUTUBE_URL_RE.test(musica.youtube_url)) {
      throw new ApiError('invalid_data', 'musica.youtube_url deve ser uma URL do YouTube', 422);
    }
    if (!musica.titulo) {
      throw new ApiError('invalid_data', 'musica.titulo do candidato confirmado é obrigatório', 422);
    }
    if (musica.catalog_id) throw new ApiError('invalid_data', 'musica do YouTube não aceita catalog_id', 422);
    return;
  }
  throw new ApiError('invalid_data', 'musica.fonte deve ser catalogo ou youtube', 422);
}

/**

 * Idade em anos completos calculada na DATA DO FALECIMENTO (ordem do
 * Kevinny, 25/12 — nunca pela data atual). Presupõe validateCardData:
 * nascimento ≤ falecimento, ambos DD/MM/AAAA válidos.
 */
export function idadeNaDataDoFalecimento(data: CardData): number {
  const [nDay, nMonth, nYear] = data.nascimento.split('/').map(Number);
  const [fDay, fMonth, fYear] = data.falecimento.split('/').map(Number);
  let idade = fYear - nYear;
  const antesDoAniversario =
    fMonth < nMonth || (fMonth === nMonth && fDay < nDay);
  if (antesDoAniversario) idade -= 1;
  return idade;
}

/**
 * Roteiro solene determinístico a partir dos dados confirmados — sem
 * inventar dados (spec §44). É este texto que entra no digest do recibo:
 * mudar qualquer campo muda o pedido assinado.
 *
 * Skill `vinhetas-nota-falecimento` v2.0.0, §2/§identificação tripla
 * (ordem do Kevinny, 25/12/2026):
 * - abertura: nome completo;
 * - corpo: nome (ou nome + apelido) com a idade calculada na data do
 *   falecimento — a data de nascimento NUNCA é narrada;
 * - encerramento: fecho literal com o nome completo.
 */
/**
 * Roteiro da vinheta: padrão "Nota de falecimento" (skill
 * `skill-vinhetas-nota-falecimento` v2.0.0). A implementação completa
 * (9 blocos, fecho literal, idade na data do falecimento, dados por
 * extenso) vive em `narration.ts`; este módulo reexporta.
 */
export { buildNarrationText } from './narration.js';

/**
 * Overrides de apresentação permitidos nos ajustes pós-confirmação.
 * Espelha os limites do audio-service; chave desconhecida é rejeitada,
 * valor fora da faixa é clampado e registrado em `applied`.
 */
const OVERRIDE_RANGES: Record<string, [number, number]> = {
  bed_pct: [5, 50],
  duck_db: [-36, -3],
  duck_level_db: [-36, -3],
  intro_s: [3, 10],
  outro_s: [5, 20],
  fade_out_s: [0.5, 6],
  duck_ramp_s: [0.2, 3],
  chorus_start_s: [0, 900],
  outro_start_s: [0, 900],
  chorus_duration_s: [3, 60],
};

export function sanitizeOverrides(input: unknown): Record<string, number> {
  if (input === undefined || input === null) return {};
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new ApiError('invalid_override', 'overrides deve ser um objeto', 422);
  }
  const applied: Record<string, number> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    const range = OVERRIDE_RANGES[key];
    if (!range) throw new ApiError('invalid_override', `override não permitido: ${key}`, 422);
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new ApiError('invalid_override', `override ${key} deve ser número`, 422);
    }
    applied[key] = Math.min(range[1], Math.max(range[0], value));
  }
  return applied;
}

export function newReceiptId(): string {
  return `rcpt_${randomBytes(12).toString('hex')}`;
}

export function computeDataHash(data: CardData): string {
  validateCardData(data);
  // A versão do roteiro entra no hash: mudar o texto da vinheta (25/dez/2026,
  // padrão "Nota de falecimento") invalida cards e confirmações emitidos com o
  // texto antigo — o visitante reconfere e confirma de novo, em vez de receber
  // um áudio diferente do que leu. `data_version` sobe na próxima edição.
  return sha256Hex(canonicalJson({ ...data, narration_version: NARRATION_VERSION }));
}

export function buildCard(data: CardData, dataVersion: number): ConfirmationCard {
  validateCardData(data);
  if (!Number.isInteger(dataVersion) || dataVersion < 1) {
    throw new ApiError('invalid_data', 'data_version deve ser inteiro >= 1', 422);
  }
  return {
    type: 'confirmation_card',
    data: { ...data },
    data_version: dataVersion,
    data_hash: computeDataHash(data),
    actions: [
      { id: 'confirm_generate', label: '✓ Tudo certo, gerar vinheta', action: 'generate' },
      { id: 'edit_info', label: '✎ Alterar dados', action: 'edit' },
    ],
  };
}

export function assertValidCard(value: unknown): asserts value is ConfirmationCard {
  if (value === null || typeof value !== 'object') {
    throw new ApiError('invalid_data', 'Card inválido', 422);
  }
  const card = value as Partial<ConfirmationCard>;
  if (card.type !== 'confirmation_card') {
    throw new ApiError('invalid_data', 'type do card deve ser confirmation_card', 422);
  }
  if (!Number.isInteger(card.data_version) || (card.data_version as number) < 1) {
    throw new ApiError('invalid_data', 'data_version do card inválida', 422);
  }
  validateCardData(card.data);
  const expected = computeDataHash(card.data as CardData);
  if (card.data_hash !== expected) {
    throw new ApiError('invalid_data', 'data_hash do card não confere com data', 422);
  }
  if (!Array.isArray(card.actions) || card.actions.length < 2) {
    throw new ApiError('invalid_data', 'actions do card inválidas', 422);
  }
  const hasGenerate = card.actions.some(
    (a) => a && a.id === 'confirm_generate' && a.action === 'generate',
  );
  const hasEdit = card.actions.some((a) => a && a.id === 'edit_info' && a.action === 'edit');
  if (!hasGenerate || !hasEdit) {
    throw new ApiError('invalid_data', 'actions do card inválidas', 422);
  }
}

export function newSessionId(): string {
  return `mem_sess_${randomBytes(16).toString('hex')}`;
}

export function newSessionToken(): string {
  return `mem_tok_${randomBytes(24).toString('hex')}`;
}

export function newConfirmationToken(): string {
  return `mem_ct_${randomBytes(24).toString('hex')}`;
}

export function newJobId(): string {
  return `mem_job_${randomUUID().replace(/-/g, '')}`;
}

export function computeIdempotencyKey(sessionId: string, dataVersion: number, dataHash: string): string {
  return sha256Hex(`${sessionId}:${dataVersion}:${dataHash}`);
}
