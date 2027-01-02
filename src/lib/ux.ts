/**
 * Textos e formatos para gente de verdade (correções da auditoria UX T2.6).
 * Módulo puro: tudo testável sem navegador.
 */

/** Slugs internos de voz: nunca aparecem para o visitante. */
export const VOZ_FEMININA = 'voz-solene-feminina';
export const VOZ_MASCULINA = 'voz-solene-masculina';

export type VoiceGender = 'feminina' | 'masculina' | 'padrao';

export function voiceGenderFromVoz(voz: string | undefined | null): VoiceGender {
  if (voz === VOZ_FEMININA) return 'feminina';
  if (voz === VOZ_MASCULINA) return 'masculina';
  return 'padrao';
}

export function voiceGenderLabel(voz: string | undefined | null): string {
  const gender = voiceGenderFromVoz(voz);
  if (gender === 'feminina') return 'Feminina';
  if (gender === 'masculina') return 'Masculina';
  return 'Padrão';
}

/** Status interno do atendimento em linguagem de gente. Nunca devolve o inglês. */
export function humanStatus(status: string | null | undefined, jobStatus?: string | null): string {
  if (jobStatus === 'done') return 'Homenagem pronta';
  if (jobStatus === 'failed') return 'Não conseguimos gerar o áudio';
  switch (status) {
    case 'collecting':
      return 'Coletando os dados';
    case 'awaiting_confirmation':
      return 'Confira os dados';
    case 'confirmed':
      return 'Confirmado — a seguir preparamos o áudio';
    case 'generating':
      return 'Preparando o áudio';
    case 'done':
      return 'Homenagem pronta';
    default:
      return '';
  }
}

const FIELD_LABELS: [string, string][] = [
  ['nome', 'o nome'],
  ['nascimento', 'a data de nascimento'],
  ['falecimento', 'a data de falecimento'],
  ['cidade', 'a cidade'],
  ['velorio', 'o velório'],
  ['sepultamento', 'o sepultamento'],
  ['mensagem', 'a mensagem'],
  ['voz', 'a voz'],
];

/** Campos já recolhidos no servidor, em rótulos humanos (usado no aviso de retomada). */
export function collectedFieldLabels(data: unknown): string[] {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return [];
  const record = data as Record<string, unknown>;
  const labels: string[] = [];
  for (const [key, label] of FIELD_LABELS) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) labels.push(label);
  }
  return labels;
}

/** Aviso honesto ao retomar um atendimento interrompido (reload/voltar). */
export function resumeNotice(labels: string[]): string {
  if (labels.length === 0) return 'Retomamos seu atendimento. Pode continuar de onde parou.';
  const list = labels.length === 1 ? labels[0] : `${labels.slice(0, -1).join(', ')} e ${labels[labels.length - 1]}`;
  return `Retomamos seu atendimento — você já havia informado ${list}. Pode continuar de onde parou.`;
}

/** Máscara de data: só dígitos, formata DD/MM/AAAA enquanto digita. */
export function maskDateBR(value: string): string {
  const digits = String(value ?? '').replace(/\D/g, '').slice(0, 8);
  if (digits.length <= 2) return digits;
  if (digits.length <= 4) return `${digits.slice(0, 2)}/${digits.slice(2)}`;
  return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`;
}

/** Data válida no formato DD/MM/AAAA (calendário de verdade, sem 31/02). */
export function isValidDateBR(value: string): boolean {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(value ?? '').trim());
  if (!match) return false;
  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);
  if (year < 1850 || year > 2200) return false;
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export const DATE_FIELD_ERROR = 'Data inválida — use dia/mês/ano, ex.: 05/05/1945';

/** Erros de data junto ao campo (nascimento/falecimento), só quando há algo digitado. */
export function dateFieldError(value: string | undefined | null): string | null {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  return isValidDateBR(raw) ? null : DATE_FIELD_ERROR;
}

/** Nome de arquivo baixado sem acento nem símbolos (seguro em qualquer aparelho). */
export function asciiFilename(name: string, fallback = 'memorial'): string {
  const base = String(name ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
  return base || fallback;
}

/** 409 de versão do card: o servidor já tem dados mais novos (ex.: música confirmada). */
export function isVersionConflict(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = (error as { code?: unknown }).code;
  return code === 'version_conflict' || code === 'stale_version';
}

export const VERSION_CONFLICT_NOTICE = 'Atualizamos seus dados com o que acabou de ser confirmado. Confira o card abaixo e confirme de novo.';

export interface ArtesPrefill {
  nome: string;
  datas: string;
  mensagem: string;
  cerimonia: string;
}

/**
 * Preenche a área de Postagens com os dados que o visitante já contou no
 * atendimento — ninguém deve digitar tudo de novo (P1-7).
 */
export function artesPrefill(card: {
  nome?: string | null; nascimento?: string | null; falecimento?: string | null;
  mensagem?: string | null; velorio?: string | null; sepultamento?: string | null; cidade?: string | null;
} | null | undefined): ArtesPrefill {
  const clean = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
  const nascimento = clean(card?.nascimento);
  const falecimento = clean(card?.falecimento);
  const dataParts = [nascimento ? `* ${nascimento}` : '', falecimento ? `† ${falecimento}` : ''].filter(Boolean);
  const cerimoniaParts = [clean(card?.velorio), clean(card?.sepultamento)].filter(Boolean);
  return {
    nome: clean(card?.nome),
    datas: dataParts.join('  '),
    mensagem: clean(card?.mensagem),
    cerimonia: cerimoniaParts.join(' — '),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Preenche a página "Personalizar Homenagem" com o que o atendimento já coletou
 * (SPEC 008 p2, 02/01/2027): os dados podem ter vindo pelo SITE (card) ou pelo
 * AGENTE (progresso da conversa) — num lugar só, independente do caminho.
 *
 * Fonte: `data` (card completo, quando existe) e, sem ele, `progress` (o que o
 * agente já coletou no atendimento, mesmo sem card). Tudo vazio ⇒ `null`
 * (nada a preencher; o visitante digita).
 */
export function artesPrefillDaSessao(state: { data?: unknown; progress?: unknown } | null | undefined): ArtesPrefill | null {
  const fonte = isRecord(state?.data) ? state.data : isRecord(state?.progress) ? state.progress : null;
  if (!fonte) return null;
  const prefill = artesPrefill(fonte as Parameters<typeof artesPrefill>[0]);
  const temAlgo = Boolean(prefill.nome || prefill.datas || prefill.mensagem || prefill.cerimonia);
  return temAlgo ? prefill : null;
}

export interface ArteCodigoPrefill extends ArtesPrefill {
  templateId?: string;
  fotoZoom?: number;
  fotoPosX?: number;
  fotoPosY?: number;
}

/**
 * Lê o CÓDIGO da arte gravado no servidor (`salvar_arte` / `PUT /sessions/:id/arte`)
 * para devolver TODOS os campos preenchidos na página de personalização — nome,
 * datas, frase e cerimônia — mais o modelo e o enquadramento (zoom/posição).
 *
 * Nunca pixels: o código só tem textos e números. Tolerante: campo ausente ou
 * de tipo errado fica de fora (undefined) e o que já estava preenchido fica.
 * Sem nenhum texto nem template ⇒ `null`.
 */
export function arteCodigoPrefill(arte: unknown): ArteCodigoPrefill | null {
  if (!isRecord(arte)) return null;
  const texto = (value: unknown) => (typeof value === 'string' ? value.trim() : undefined);
  const numeroFinito = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
  const out: ArteCodigoPrefill = {
    nome: texto(arte.nome) ?? '',
    datas: texto(arte.datas) ?? '',
    mensagem: texto(arte.frase) ?? '',
    cerimonia: texto(arte.cerimonia) ?? '',
  };
  const templateId = texto(arte.template_id);
  if (templateId) out.templateId = templateId;
  const fotoZoom = numeroFinito(arte.foto_zoom);
  const fotoPosX = numeroFinito(arte.foto_pos_x);
  const fotoPosY = numeroFinito(arte.foto_pos_y);
  if (fotoZoom !== undefined) out.fotoZoom = fotoZoom;
  if (fotoPosX !== undefined) out.fotoPosX = fotoPosX;
  if (fotoPosY !== undefined) out.fotoPosY = fotoPosY;
  const temAlgo = Boolean(out.nome || out.datas || out.mensagem || out.cerimonia || out.templateId);
  return temAlgo ? out : null;
}
