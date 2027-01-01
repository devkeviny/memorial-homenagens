/**
 * C5/SPEC 007 (t_823c80d7): identidade anônima e duradoura do DISPOSITIVO.
 *
 * O pedido do Kevinny (31/dez/2026): "vincule de alguma forma o navegador do
 * usuário com a conversa, audios e imagens geradas" — sem login. O vínculo é
 * um UUID salvo no localStorage no primeiro acesso e reenviado a TODA chamada
 * da API pelo header `x-memorial-device-id`. Não é PII (o servidor nunca o
 * guarda: é âncora de correlação), não é cookie, e trocar de dispositivo
 * significa histórico novo — exatamente o isolamento que o ciclo exige.
 *
 * Módulo puro (roda direto no Node via type-stripping): a decisão de storage
 * vem injetada, como em memorialApi.ts.
 */

/** Chave única do device-id no localStorage. */
export const DEVICE_ID_KEY = 'memorial_device_v1';

/** Header de correlação enviado em toda requisição memorial-api. */
export const DEVICE_ID_HEADER = 'x-memorial-device-id';

/** UUID canônico v4 (o que `crypto.randomUUID()` e o navegador emitem). */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** Aceita apenas UUID v4 canônico — nunca texto livre colado no storage. */
export function isValidDeviceId(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

/** Formata 32 hex em UUID v4 canônico (nibble de versão e variante fixos). */
function formatUuidV4(hex: string): string {
  const h = hex.replace(/[^0-9a-f]/g, '').padEnd(32, '0').slice(0, 32);
  const variant = '89ab'[parseInt(h[16]!, 16) % 4];
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

function newDeviceId(random?: () => string): string {
  if (random) return formatUuidV4(random());
  const scoped = globalThis.crypto;
  if (scoped && typeof scoped.randomUUID === 'function') return scoped.randomUUID();
  // Navegador antigo sem randomUUID: monta um UUID v4 de Math.random.
  // (Colisão é irrelevante aqui: é âncora de correlação, não credencial.)
  const hex = '0123456789abcdef';
  let out = '';
  for (let i = 0; i < 32; i += 1) out += hex[Math.floor(Math.random() * 16)];
  return formatUuidV4(out);
}

/**
 * Lê (ou cria) o device-id do dispositivo. Sem storage (privacidade total,
 * modo anônimo restritivo): devolve `''` — as chamadas seguem SEM o header,
 * comportamento idêntico ao de antes do C5.
 */
export function getDeviceId(storage?: StorageLike, random?: () => string): string {
  if (!storage) return '';
  try {
    const saved = storage.getItem(DEVICE_ID_KEY);
    if (isValidDeviceId(saved)) return saved;
    // Valor estranho no storage (lixo, versão futura, dado corrompido):
    // substitui por um id canônico — nunca propagamos texto livre.
    const fresh = newDeviceId(random);
    storage.setItem(DEVICE_ID_KEY, fresh);
    return fresh;
  } catch {
    // localStorage desabilitado: nada a vincular; o fluxo segue sem header.
    return '';
  }
}

/** Só para testes: um UUID v4 de verdade a partir de uma seed determinística. */
export function deterministicDeviceId(seed: string): string {
  return newDeviceId(() => seed);
}


