/**
 * Prévia de link estilo WhatsApp (ordem do Kevinny, 28/12): quando uma mensagem
 * contém URL do YouTube, o chat mostra um card de prévia — thumbnail grande,
 * título e canal ao lado — em vez do link cru.
 *
 * Os dados da prévia vêm SEMPRE do payload da busca de música do audio-service
 * (ytdlp search devolve title/canal/thumbnail) — nunca de scraping do link no
 * cliente. Para uma mensagem do visitante (que só tem o texto), resolvemos a
 * prévia pela MESMA busca (o vídeo é o mesmo), com cache por URL na sessão.
 */

/** Formato mínimo do candidato da busca de música (espelha MusicCandidate do servidor). */
export interface PreviewCandidate {
  id: string;
  title: string;
  duration_s?: number;
  url: string;
  thumbnail?: string;
  uploader?: string;
}

/** Extrai URLs do YouTube (watch, youtu.be, shorts) de um texto de mensagem. */
export function extrairYoutubeUrl(text: string): string | null {
  const padrao = /https?:\/\/(?:www\.)?(?:youtube\.com\/(?:watch\?v=|shorts\/)|youtu\.be\/)[A-Za-z0-9_-]{6,}/i;
  const achou = text.match(padrao);
  return achou ? achou[0] : null;
}

/** v=ID / shorts/ID / youtu.be/ID → id do vídeo (para cache e comparação). */
export function youtubeVideoId(url: string): string | null {
  const m = url.match(/(?:v=|shorts\/|youtu\.be\/)([A-Za-z0-9_-]{6,})/);
  return m ? m[1] ?? null : null;
}

export interface LinkPreviewData {
  url: string;
  title: string;
  uploader?: string;
  thumbnail?: string;
  duration_s?: number;
}

/** Do candidato da busca de música para os dados da prévia. */
export function previewFromCandidate(url: string, c: PreviewCandidate): LinkPreviewData {
  return {
    url,
    title: c.title,
    uploader: c.uploader,
    thumbnail: c.thumbnail,
    duration_s: c.duration_s,
  };
}

/** Formata duração (s) como "6:16" — igual ao WhatsApp mostra. */
export function formatarDuracao(s: number | undefined): string | undefined {
  if (!s || s <= 0 || !Number.isFinite(s)) return undefined;
  const min = Math.floor(s / 60);
  const seg = Math.round(s % 60);
  return `${min}:${String(seg).padStart(2, '0')}`;
}

/**
 * Resolve a prévia de uma mensagem: se o texto traz URL do YouTube, procura o
 * candidato no cache da sessão (preenchido pelas buscas do agente) ou busca
 * pela própria URL. Devolve undefined enquanto resolve — o chat mostra o link
 * cru até a prévia chegar (degradação suave, nunca quebra a mensagem).
 */
export async function resolverPreview(
  text: string,
  cache: Map<string, PreviewCandidate>,
  buscar: (termo: string) => Promise<PreviewCandidate | undefined>,
): Promise<LinkPreviewData | undefined> {
  const url = extrairYoutubeUrl(text);
  if (!url) return undefined;
  const id = youtubeVideoId(url);
  if (id) {
    const noCache = cache.get(id);
    if (noCache) return previewFromCandidate(url, noCache);
  }
  const candidato = await buscar(url);
  if (!candidato) return undefined;
  if (id) cache.set(id, candidato);
  return previewFromCandidate(url, candidato);
}
