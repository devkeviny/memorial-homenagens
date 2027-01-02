/**
 * Geometria do recorte de foto (P1-9 / B1 da re-auditoria; SPEC 008 p1).
 *
 * Regra do Kevinny (02/01/2027): "o espaço onde vai a foto deve fazer com que
 * sempre a foto preencha o espaço, sem folga". Então, daqui em diante:
 *
 *  - o preview do modal e o export usam a MESMA matemática de "cover" da arte
 *    (`coverDrawSize` / `coverRect` — a mesma do `desenharFoto` do render), e
 *    não mais a caixa em "contain" (que deixava faixa preta/folga dentro da
 *    moldura tracejada);
 *  - o zoom mínimo é 1 (`ZOOM_MIN`): só aproxima — nunca encolhe abaixo da
 *    cobertura total;
 *  - o arrasto é clampado (`clampOffset`): as bordas da imagem nunca entram na
 *    moldura em nenhum zoom;
 *  - a moldura usa a caixa REAL da foto do template (`caixaAspect`,
 *    `frameBoxSize`, `frameBorderRadius`): proporção, forma (oval/retângulo
 *    arredondado) e raio do `template.json`, então o visitante enquadra
 *    exatamente o espaço onde a foto vai — sem recorte duplo no render.
 */

/** Zoom mínimo do recorte: 1 = a foto já cobre a caixa inteira (sem folga). */
export const ZOOM_MIN = 1;
/** Zoom máximo (aproximação) do recorte. */
export const ZOOM_MAX = 3;

export interface CoverSize {
  /** Largura/altura em pixels do canvas de saída, já em escala cover. */
  drawW: number;
  drawH: number;
  /** Fator aplicado sobre as dimensões naturais (>= 1 quando a foto é pequena). */
  baseScale: number;
}

function positive(value: number, fallback = 1): number {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function clamp01(value: number, fallback = 0.5): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(1, Math.max(0, value));
}

/** Tamanho do desenho em "cover": cobre o canvas inteiro sem faixas. */
export function coverDrawSize(
  naturalWidth: number,
  naturalHeight: number,
  outWidth: number,
  outHeight: number,
): CoverSize {
  const nw = positive(naturalWidth);
  const nh = positive(naturalHeight);
  const ow = positive(outWidth);
  const oh = positive(outHeight);
  const baseScale = Math.max(ow / nw, oh / nh);
  return { drawW: nw * baseScale, drawH: nh * baseScale, baseScale };
}

/** Fração do canvas efetivamente coberta pelo desenho (1 = sem faixa). */
export function coverFraction(drawW: number, drawH: number, outWidth: number, outHeight: number): number {
  const ow = positive(outWidth);
  const oh = positive(outHeight);
  const coveredW = Math.min(positive(drawW), ow);
  const coveredH = Math.min(positive(drawH), oh);
  return (coveredW * coveredH) / (ow * oh);
}

/* ----------------------------- caixa do template -------------------------- */

export interface FotoCaixaShape {
  /** Forma do `template.json` (ex.: "oval", "retângulo arredondado", ...). */
  forma?: string;
  /** Raio do `template.json` (ex.: "50%", "56px", "0"). */
  raio?: string;
  /** Tamanho da caixa no canvas do template (ex.: 662×944). */
  largura: number;
  altura: number;
}

export interface TamanhoMoldura {
  width: number;
  height: number;
}

/** Proporção (largura / altura) da caixa de foto do template. */
export function caixaAspect(foto: { largura: number; altura: number }): number {
  return positive(foto.largura) / positive(foto.altura);
}

/**
 * Proporção do recorte/export para a caixa: sempre `largura/altura` do
 * template, saneada (nunca 0, NaN ou negativa).
 */
export function aspectSeguro(aspectRatio: number, fallback = 1): number {
  return positive(aspectRatio, fallback);
}

/**
 * Tamanho do canvas de export do recorte, NA MESMA proporção da caixa do
 * template (nada de recorte quadrado fixo). Ex.: estilo1 662×944 → 800×1141.
 */
export function cropOutputSize(aspectRatio: number, outWidth = 800): TamanhoMoldura {
  const ar = aspectSeguro(aspectRatio);
  const largura = Math.max(1, Math.round(positive(outWidth, 800)));
  const altura = Math.max(1, Math.round(largura / ar));
  return { width: largura, height: altura };
}

/**
 * Tamanho da moldura tracejada na tela: mesma proporção da caixa do template,
 * cabendo em `maxWidth × maxHeight` (sem arredondar — a proporção fica exata).
 */
export function frameBoxSize(aspectRatio: number, maxWidth = 280, maxHeight = 320): TamanhoMoldura {
  const ar = aspectSeguro(aspectRatio);
  const width = Math.min(maxWidth, maxHeight * ar);
  return { width, height: width / ar };
}

/**
 * `border-radius` da moldura tracejada, com a forma/raio reais da caixa do
 * template: oval → 50% (elipse); retangular → raio em px proporcional ao
 * tamanho exibido (ex.: estilo3 56px numa caixa de 650 vira ~17px na tela).
 * Sem caixa (avatar/chat) cai no raio padrão da UI.
 */
export function frameBorderRadius(
  foto: FotoCaixaShape | null | undefined,
  boxWidth: number,
  fallback = '12px',
): string {
  if (!foto) return fallback;
  const forma = String(foto.forma ?? '').trim().toLowerCase();
  const raio = String(foto.raio ?? '').trim();
  if (forma.startsWith('oval') || raio === '50%') return '50%';
  const match = /^(\d+(?:\.\d+)?)(?:px)?$/.exec(raio);
  if (!match) return fallback;
  const raioPx = Number(match[1]);
  if (!Number.isFinite(raioPx) || raioPx <= 0) return '0px';
  const largura = positive(foto.largura, 0);
  const escala = largura > 0 ? positive(boxWidth, 1) / largura : 1;
  return `${Math.round(raioPx * escala * 100) / 100}px`;
}

/* ------------------------------- zoom / arrasto --------------------------- */

/** Zoom permitido: no mínimo 1 (cobre a moldura inteira), no máximo ZOOM_MAX. */
export function clampZoom(zoom: number, min = ZOOM_MIN, max = ZOOM_MAX): number {
  const z = Number.isFinite(zoom) ? zoom : min;
  return Math.min(max, Math.max(min, z));
}

/**
 * Offset (px, a partir do centro da moldura) clampado para que as bordas do
 * desenho nunca entrem na moldura. Quando o desenho é maior que a moldura em
 * um eixo, sobra `(draw - box) / 2` de folga para cada lado; se não sobra
 * nada naquele eixo, o offset fica 0.
 */
export function clampOffset(
  x: number,
  y: number,
  drawW: number,
  drawH: number,
  boxW: number,
  boxH: number,
): { x: number; y: number } {
  const maxX = Math.max(0, (positive(drawW, 0) - positive(boxW, 0)) / 2);
  const maxY = Math.max(0, (positive(drawH, 0) - positive(boxH, 0)) / 2);
  const cx = Number.isFinite(x) ? x : 0;
  const cy = Number.isFinite(y) ? y : 0;
  return {
    x: Math.min(maxX, Math.max(-maxX, cx)),
    y: Math.min(maxY, Math.max(-maxY, cy)),
  };
}

/**
 * Tamanho (px) do desenho em cover dentro da moldura, já com o zoom do
 * visitante (que nunca fica abaixo de 1). É o mesmo `coverDrawSize`, só que
 * na escala da moldura em vez do canvas de export.
 */
export function coverDisplaySize(
  naturalWidth: number,
  naturalHeight: number,
  boxW: number,
  boxH: number,
  zoom = 1,
): { width: number; height: number; baseScale: number } {
  const { drawW, drawH, baseScale } = coverDrawSize(naturalWidth, naturalHeight, boxW, boxH);
  const z = clampZoom(zoom);
  return { width: drawW * z, height: drawH * z, baseScale: baseScale * z };
}

/* --------------------- cover com posição (mesma do render) ---------------- */

export interface FotoCaixa {
  x: number;
  y: number;
  largura: number;
  altura: number;
}

export interface FramingFoto {
  /** 1 = cobre a caixa inteira; até ZOOM_MAX = aproximação dentro da caixa. */
  zoom?: number;
  /** 0–100 (como `object-position` do CSS), horizontal. */
  posX?: number;
  /** 0–100, vertical. */
  posY?: number;
}

export interface CoverRect {
  dx: number;
  dy: number;
  width: number;
  height: number;
  /** Fração da caixa coberta pelo desenho (1 = sem folga). */
  cobertura: number;
  /** true quando o desenho cobre a caixa inteira (nenhuma folga). */
  cobre: boolean;
}

/**
 * Retângulo onde a foto é desenhada em "cover" dentro da caixa — a MESMA
 * matemática do `desenharFoto` do render (`vinhetaRender.ts`) e do preview do
 * modal. Zoom < 1 é clampado para 1: a foto nunca abre folga dentro da caixa.
 */
export function coverRect(
  naturalWidth: number,
  naturalHeight: number,
  box: FotoCaixa,
  framing: FramingFoto = {},
): CoverRect {
  const nw = positive(naturalWidth);
  const nh = positive(naturalHeight);
  const largura = positive(box.largura);
  const altura = positive(box.altura);
  const zoom = clampZoom(framing.zoom ?? 1);
  const cobertura = Math.max(largura / nw, altura / nh) * zoom;
  const width = nw * cobertura;
  const height = nh * cobertura;
  const posX = clamp01((Number.isFinite(framing.posX) ? Number(framing.posX) : 50) / 100);
  const posY = clamp01((Number.isFinite(framing.posY) ? Number(framing.posY) : 50) / 100);
  const dx = box.x + (largura - width) * posX;
  const dy = box.y + (altura - height) * posY;
  const eps = 1e-6;
  const cobre = dx <= box.x + eps
    && dy <= box.y + eps
    && dx + width >= box.x + largura - eps
    && dy + height >= box.y + altura - eps;
  return {
    dx,
    dy,
    width,
    height,
    cobertura: coverFraction(width, height, largura, altura),
    cobre,
  };
}
