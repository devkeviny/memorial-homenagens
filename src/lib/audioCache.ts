/**
 * C5/SPEC 007 (t_823c80d7): áudio salvo no navegador.
 *
 * Pedido do Kevinny (31/dez/2026): "fique salvo os audios no navegador". Os
 * bytes das vinhetas (e falas do agente) baixados com sucesso são guardados
 * na Cache API (`caches.open('memorial-audio-v1')`) — a reprodução volta a
 * funcionar SEM o servidor (inclusive depois de o TTL de 7 dias apagar o
 * artefato de lá), e o replay fica local (alvo p50 < 100 ms).
 *
 * A URL canônica do servidor continua o FALLBACK: cache faltando (navegador
 * sem contexto seguro, Cache API indisponível, armazenamento cheio) degrada
 * para a baixa autenticada de sempre — nenhum fluxo depende do cache.
 *
 * Chave do cache: a URL relativa canônica do artefato
 * (`/api/memorial/artifacts/artifact_<32hex>`), já validada por
 * `memorialApi.validateArtifactUrl` — nunca um blob: ou data: da aba.
 */

const CACHE_NAME = 'memorial-audio-v1';
/** Padrão do padrão de URL aceito no cache (mesma validação do cliente de API). */
const ARTIFACT_URL_RE = /^\/api\/memorial\/artifacts\/artifact_[0-9a-f]{32}$/;

export const AUDIO_CACHE_NAME = CACHE_NAME;

/**
 * Cache aberto por global de `caches` (uma vez por página). `undefined` = sem
 * Cache API (HTTP puro, browsers exóticos): as chamadas seguem direto ao
 * servidor. A chave é o próprio objeto `caches` para que ambientes de teste
 * que trocam a implementação não herdem o cache do caso anterior.
 */
const openCaches = new WeakMap<object, Promise<Cache>>();

function openCache(): Promise<Cache> | undefined {
  try {
    if (typeof caches === 'undefined' || typeof caches.open !== 'function') return undefined;
    const scope = caches as unknown as object;
    let pending = openCaches.get(scope);
    if (!pending) {
      pending = caches.open(CACHE_NAME);
      openCaches.set(scope, pending);
    }
    return pending;
  } catch {
    return undefined;
  }
}

/** Só artefato canônico entra no cache — blob:/data: da aba nunca. */
export function isCacheableArtifactUrl(url: string): boolean {
  return typeof url === 'string' && ARTIFACT_URL_RE.test(url);
}

/**
 * Lê os bytes do cache (resposta armazenada com o content-type original).
 * Sem cache/sem entrada → `undefined` (o chamador cai para a rede).
 */
export async function readCachedAudio(url: string): Promise<Blob | undefined> {
  if (!isCacheableArtifactUrl(url)) return undefined;
  const cache = await Promise.resolve(openCache()).catch(() => undefined);
  if (!cache) return undefined;
  try {
    const response = await cache.match(url);
    if (!response) return undefined;
    const blob = await response.blob();
    return blob && blob.size > 0 ? blob : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Guarda os bytes do áudio no cache (best-effort: quota cheia ou storage
 * bloqueado NÃO falham o fluxo — a reprodução segue pela rede).
 */
export async function storeCachedAudio(url: string, bytes: Blob): Promise<void> {
  if (!isCacheableArtifactUrl(url)) return;
  const cache = await Promise.resolve(openCache()).catch(() => undefined);
  if (!cache) return;
  try {
    // Content-type original preservado: o `<audio>` e o download confiam nele.
    await cache.put(url, new Response(bytes, { headers: { 'content-type': bytes.type || 'audio/mpeg' } }));
  } catch {
    /* quota/storage bloqueado: reprodução segue pelo servidor */
  }
}

/**
 * Fluxo completo para quem reproduce áudio: cache local primeiro, rede depois.
 * `fetch` é a baixa autenticada de sempre (`api.fetchArtifactBytes`).
 * Toda baixa de rede bem-sucedida é guardada para o próximo replay.
 */
export async function cachedAudioBytes(url: string, fetch: (artifactUrl: string) => Promise<Blob>): Promise<Blob> {
  const cached = await readCachedAudio(url);
  if (cached) return cached;
  const bytes = await fetch(url);
  // Não espera a gravação: o replay de HOJE não paga o custo do cache.
  void storeCachedAudio(url, bytes);
  return bytes;
}

/** Espaço ocupado pelo cache de áudio (diagnóstico; ~0 quando indisponível). */
export async function audioCacheFootprint(): Promise<{ entries: number; bytes: number }> {
  const cache = await Promise.resolve(openCache()).catch(() => undefined);
  if (!cache) return { entries: 0, bytes: 0 };
  try {
    const keys = await cache.keys();
    let bytes = 0;
    for (const request of keys) {
      const response = await cache.match(request).catch(() => undefined);
      if (response) bytes += (await response.blob()).size;
    }
    return { entries: keys.length, bytes };
  } catch {
    return { entries: 0, bytes: 0 };
  }
}
