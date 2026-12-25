/**
 * Geometria do recorte de foto (P1-9 / B1 da re-auditoria).
 *
 * O modal mostra a imagem em "contain" (cabe inteira na caixa), mas o recorte
 * precisa sair em "cover": a foto tem de cobrir o quadro inteiro, sem faixas
 * pretas dentro da moldura circular da arte. Para isso usamos as dimensões
 * NATURAIS da imagem, não o tamanho de layout.
 */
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
