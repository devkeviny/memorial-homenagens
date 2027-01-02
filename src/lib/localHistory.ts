/**
 * C5/SPEC 007 (t_823c80d7): histórico permanente do visitante no navegador.
 *
 * O sessionStorage da aba (`memorial_conversation_v1`) morria com a aba; o
 * histórico do servidor expira em 7 dias. O que o visitante criou NAQUELE
 * navegador passa a viver em localStorage, sem TTL:
 *  - conversa (transcript completo) → `memorial_device_conversation_v1`;
 *  - metadados das gerações (jobs) → `memorial_device_history_v1`.
 *
 * O device-id (`memorial_device_v1`, deviceId.ts) fica FORA destes registros
 * por padrão — ele só reforça que os dados são do MESMO navegador. Sem
 * localStorage (modo anônimo restritivo), tudo degrada ao comportamento de
 * antes do C5: nada é salvo, nada quebra.
 *
 * Volume: só referências e texto (os bytes de áudio moram na Cache API,
 * audioCache.ts) — 40 balões e dezenas de linhas cabem com folga em
 * localStorage; sem IndexedDB nesta rodada (YAGNI).
 */

const CONVERSATION_KEY = 'memorial_device_conversation_v1';
const HISTORY_KEY = 'memorial_device_history_v1';

/** Tetos (o transcript do chat vivo usa 40 — aqui guardamos a conversa toda). */
const MAX_TRANSCRIPT_ITEMS = 400;
const MAX_HISTORY_ROWS = 100;

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null | undefined;

function storageAvailable(storage: StorageLike): storage is Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  if (!storage) return false;
  try {
    const probe = '__memorial_probe__';
    storage.setItem(probe, probe);
    storage.removeItem(probe);
    return true;
  } catch {
    return false;
  }
}

function readJson(storage: Pick<Storage, 'getItem'>, key: string): unknown {
  try {
    const raw = storage.getItem(key);
    return raw ? JSON.parse(raw) : undefined;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Conversa (transcript completo)
// ---------------------------------------------------------------------------

/**
 * Salva a conversa do dispositivo (best-effort). `messages` deve ser o
 * transcript serializável da tela (mesmo shape do sessionStorage vivo).
 */
export function saveDeviceConversation(storage: StorageLike, messages: unknown): void {
  if (!storageAvailable(storage)) return;
  try {
    if (!Array.isArray(messages)) return;
    const usable = messages.filter(Boolean);
    if (usable.length === 0) return;
    const payload = JSON.stringify(usable.slice(-MAX_TRANSCRIPT_ITEMS));
    storage.setItem(CONVERSATION_KEY, payload);
  } catch {
    /* quota/storage bloqueado: conversa vive só na tela */
  }
}

/** Lê a conversa persistida; `undefined` quando não há conversa no dispositivo. */
export function readDeviceConversation(storage: StorageLike): unknown[] | undefined {
  if (!storageAvailable(storage)) return undefined;
  const parsed = readJson(storage, CONVERSATION_KEY);
  return Array.isArray(parsed) && parsed.length > 0 ? (parsed as unknown[]) : undefined;
}

/** Conversa some quando o servidor provou que a sessão dela não existe mais. */
export function clearDeviceConversation(storage: StorageLike): void {
  if (!storage) return;
  try { storage.removeItem(CONVERSATION_KEY); } catch { /* sem storage */ }
}

// ---------------------------------------------------------------------------
// Metadados das gerações (linhas do histórico)
// ---------------------------------------------------------------------------

export interface DeviceHistoryRow {
  /** job_id canônico do memorial-api (dedup com o servidor). */
  job_id: string;
  status: 'done' | 'failed';
  /** Referência do artefato de áudio (URL relativa canônica, não bytes). */
  artifact_url: string | null;
  /** Referência da arte em imagem: código do template + dados para re-render. */
  arte?: {
    template_id: string;
    ratio: '3:4' | '9:16';
  };
  name?: string;
  title?: string;
  duration_s?: number | null;
  engine_used?: string | null;
  created_at?: string;
  error?: string | null;
}

/**
 * Consolida as linhas no histórico do dispositivo (dedupe por job_id, a nova
 * vence) — assim tanto faz o chamador passar o conjunto completo quando um
 * job acabou de ser gerado: o registro anterior nunca é perdido.
 */
export function saveDeviceHistory(storage: StorageLike, rows: DeviceHistoryRow[]): void {
  if (!storageAvailable(storage)) return;
  try {
    if (!Array.isArray(rows)) return;
    const previous = readDeviceHistory(storage);
    // Nada a guardar e nada guardado: não cria a chave (um dispositivo novo
    // não ganha um histórico vazio — e a ausência dela é o sinal honesto de
    // "este navegador ainda não gerou nada").
    if (rows.length === 0 && previous.length === 0) return;
    const byId = new Map<string, DeviceHistoryRow>();
    for (const row of previous) byId.set(row.job_id, row);
    for (const row of rows) {
      if (!row || typeof row.job_id !== 'string') continue;
      byId.set(row.job_id, row);
    }
    // Mais recente primeiro (`created_at` desc, empate = ordem de inserção).
    const list = [...byId.values()]
      .sort((a, b) => ((b.created_at ?? '') < (a.created_at ?? '') ? -1 : (b.created_at ?? '') > (a.created_at ?? '') ? 1 : 0))
      .slice(0, MAX_HISTORY_ROWS);
    storage.setItem(HISTORY_KEY, JSON.stringify(list));
  } catch {
    /* quota: histórico local é complementar — a experiência não depende dele */
  }
}

/** Linhas do histórico permanente (mais recentes primeiro). */
export function readDeviceHistory(storage: StorageLike): DeviceHistoryRow[] {
  if (!storageAvailable(storage)) return [];
  const parsed = readJson(storage, HISTORY_KEY);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((row): row is DeviceHistoryRow =>
    Boolean(row) && typeof (row as DeviceHistoryRow).job_id === 'string',
  );
}

/** Mescla o histórico do servidor com o que já estava no dispositivo. */
export function mergeDeviceHistory(serverRows: DeviceHistoryRow[], localRows: DeviceHistoryRow[]): DeviceHistoryRow[] {
  const byId = new Map<string, DeviceHistoryRow>();
  for (const row of localRows) if (row?.job_id) byId.set(row.job_id, row);
  for (const row of serverRows) if (row?.job_id) byId.set(row.job_id, row);
  return [...byId.values()].sort((a, b) =>
    ((b.created_at ?? '') < (a.created_at ?? '') ? -1 : (b.created_at ?? '') > (a.created_at ?? '') ? 1 : 0));
}

// ---------------------------------------------------------------------------
// Código da arte (C5 / pedido Kevinny: "as imagens não precisa salvar a
// imagem em si, apenas o código")
// ---------------------------------------------------------------------------

const ARTE_KEY = 'memorial_device_arte_v1';

/** Código de re-render da arte em imagem: template + textos, NUNCA os pixels. */
export interface DeviceArte {
  templateId: string;
  ratio: '3:4' | '9:16';
  nome: string;
  datas: string;
  mensagem: string;
  cerimonia: string;
  /**
   * SPEC 008: ajuste de foto dentro da caixa (zoom/posição), como o CONFIG
   * dos templates da Muse. Campos opcionais — código antigo lê sem eles.
   * A FOTO em si continua fora do storage (só o ajuste, nunca os pixels).
   */
  fotoZoom?: number;
  fotoPosX?: number;
  fotoPosY?: number;
}

function limitarFraming(valor: unknown, padrao: number, min: number, max: number): number | undefined {
  if (typeof valor !== 'number' || !Number.isFinite(valor)) return undefined;
  return Math.min(max, Math.max(min, Math.round(valor * 100) / 100));
}

/** Guarda o código da última arte baixada (a imagem é re-renderizada sob demanda). */
export function saveDeviceArte(storage: StorageLike, arte: DeviceArte): void {
  if (!storageAvailable(storage)) return;
  try {
    if (!arte || typeof arte.templateId !== 'string' || !arte.templateId) return;
    if (arte.ratio !== '3:4' && arte.ratio !== '9:16') return;
    storage.setItem(ARTE_KEY, JSON.stringify({
      templateId: arte.templateId,
      ratio: arte.ratio,
      nome: typeof arte.nome === 'string' ? arte.nome : '',
      datas: typeof arte.datas === 'string' ? arte.datas : '',
      mensagem: typeof arte.mensagem === 'string' ? arte.mensagem : '',
      cerimonia: typeof arte.cerimonia === 'string' ? arte.cerimonia : '',
      // SPEC 008: framing da foto (opcional; zoom 1–3, posição 0–100).
      fotoZoom: limitarFraming(arte.fotoZoom, 1, 1, 3),
      fotoPosX: limitarFraming(arte.fotoPosX, 50, 0, 100),
      fotoPosY: limitarFraming(arte.fotoPosY, 50, 0, 100),
    }));
  } catch {
    /* quota/storage bloqueado: a arte já saiu pela tela */
  }
}

/** Código da última arte (campos vazios para re-render quando o visitante volta). */
export function readDeviceArte(storage: StorageLike): DeviceArte | undefined {
  if (!storageAvailable(storage)) return undefined;
  const parsed = readJson(storage, ARTE_KEY) as Partial<DeviceArte> | undefined;
  if (!parsed || typeof parsed.templateId !== 'string' || !parsed.templateId) return undefined;
  if (parsed.ratio !== '3:4' && parsed.ratio !== '9:16') return undefined;
  return {
    templateId: parsed.templateId,
    ratio: parsed.ratio,
    nome: typeof parsed.nome === 'string' ? parsed.nome : '',
    datas: typeof parsed.datas === 'string' ? parsed.datas : '',
    mensagem: typeof parsed.mensagem === 'string' ? parsed.mensagem : '',
    cerimonia: typeof parsed.cerimonia === 'string' ? parsed.cerimonia : '',
    fotoZoom: limitarFraming(parsed.fotoZoom, 1, 1, 3),
    fotoPosX: limitarFraming(parsed.fotoPosX, 50, 0, 100),
    fotoPosY: limitarFraming(parsed.fotoPosY, 50, 0, 100),
  };
}
