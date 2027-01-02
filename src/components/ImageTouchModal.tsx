import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { X, ZoomIn, ZoomOut, RotateCcw, Check, Move } from 'lucide-react';
import {
  ZOOM_MIN,
  ZOOM_MAX,
  aspectSeguro,
  clampOffset,
  clampZoom,
  coverDisplaySize,
  coverDrawSize,
  coverPosPct,
  cropOutputSize,
  frameBorderRadius,
  frameBoxSize,
  type FotoCaixaShape,
} from '../lib/cropMath';

interface ImageTouchModalProps {
  isOpen: boolean;
  onClose: () => void;
  imageSrc: string;
  onConfirm: (croppedDataUrl: string, framing?: { zoom: number; posX: number; posY: number }) => void;
  /** Proporção da caixa (largura/altura) — ex.: 662/944 da caixa do template. */
  aspectRatio?: number;
  /** Enquadramento atual da tela: o modal abre JÁ nele (comentário 355 —
   *  um só enquadramento: o zoom do modal É o zoom da arte final, sem compor). */
  initialFraming?: { zoom?: number; posX?: number; posY?: number };
  /** Caixa real do template (forma/raio/tamanho) para a moldura tracejada. */
  frameShape?: FotoCaixaShape | null;
  title?: string;
}

export const ImageTouchModal: React.FC<ImageTouchModalProps> = ({
  isOpen,
  onClose,
  imageSrc,
  onConfirm,
  aspectRatio = 1,
  initialFraming,
  frameShape = null,
  title = 'Ajustar Enquadramento'
}) => {
  const ratio = aspectSeguro(aspectRatio);
  const [scale, setScale] = useState(ZOOM_MIN);
  const [position, setPosition] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const dragStart = useRef({ x: 0, y: 0 });
  const lastTouchDist = useRef<number | null>(null);
  // Tamanho natural da foto: o preview em cover depende dele (mesma matemática
  // do `coverDrawSize`/`desenharFoto` do render — nunca "contain").
  const [natural, setNatural] = useState({ w: 0, h: 0 });

  const containerRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  // Moldura com a forma/raio e a proporção REAIS da caixa do template.
  const box = useMemo(() => frameBoxSize(ratio), [ratio]);
  const borderRadius = useMemo(
    () => frameBorderRadius(frameShape, box.width),
    [frameShape, box.width],
  );

  // Tamanho do desenho em cover (com o zoom do visitante, nunca < 1).
  const desenho = useMemo(() => {
    if (!natural.w || !natural.h) return null;
    return coverDisplaySize(natural.w, natural.h, box.width, box.height, scale);
  }, [natural.w, natural.h, box.width, box.height, scale]);

  const limitar = useCallback((x: number, y: number, zoom: number) => {
    if (!natural.w || !natural.h) return { x, y };
    const d = coverDisplaySize(natural.w, natural.h, box.width, box.height, zoom);
    return clampOffset(x, y, d.width, d.height, box.width, box.height);
  }, [natural.w, natural.h, box.width, box.height]);

  // Reset when image changes — abertura REINICIA no enquadramento atual da
  // tela (initialFraming, comentário 355): zoom do modal = zoom da arte.
  useEffect(() => {
    if (isOpen) {
      setScale(clampZoom(initialFraming?.zoom ?? ZOOM_MIN));
      setPosition({ x: 0, y: 0 });
      setNatural({ w: 0, h: 0 });
    }
    // posX/posY iniciais: aplicados no load da foto (posicionamento por
    // porcentagem, como coverRect do render).
  }, [isOpen, imageSrc]);

  // Foto carregou: guarda o tamanho natural (e garante a foto no centro).
  // Abertura no enquadramento da tela: aplica posX/posY como porcentagem do
  // DESLOCAMENTO disponível (mesma matemática do coverRect do render).
  useEffect(() => {
    if (!isOpen) return;
    const img = imageRef.current;
    if (img && img.complete && img.naturalWidth > 0 && (natural.w !== img.naturalWidth || natural.h !== img.naturalHeight)) {
      setNatural({ w: img.naturalWidth, h: img.naturalHeight });
      const px = Number.isFinite(initialFraming?.posX) ? Math.min(100, Math.max(0, initialFraming!.posX!)) : 50;
      const py = Number.isFinite(initialFraming?.posY) ? Math.min(100, Math.max(0, initialFraming!.posY!)) : 50;
      if (px !== 50 || py !== 50) {
        // aplica no próximo tick, quando `natural` atualizar coverDisplaySize
        requestAnimationFrame(() => {
          setPosition((p) => {
            const d = coverDisplaySize(img.naturalWidth, img.naturalHeight, box.width, box.height, scale);
            const maxX = (d.width - box.width) / 2;
            const maxY = (d.height - box.height) / 2;
            return clampOffset((px / 100) * 2 * maxX - maxX + p.x * 0, (py / 100) * 2 * maxY - maxY, d.width, d.height, box.width, box.height);
          });
        });
      }
    }
  }, [isOpen, imageSrc, natural.w, natural.h, initialFraming, box.width, box.height, scale]);

  // Acessibilidade do modal (P2): ESC fecha, foco preso dentro do diálogo.
  useEffect(() => {
    if (!isOpen) return;
    const dialog = dialogRef.current;
    const focusables = () => dialog
      ? Array.from(dialog.querySelectorAll<HTMLElement>('button, input, [href], select, textarea, [tabindex]:not([tabindex="-1"])'))
        .filter(el => !el.hasAttribute('disabled') && el.offsetParent !== null)
      : [];
    const first = focusables()[0];
    first?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const items = focusables();
      if (items.length === 0) return;
      const current = document.activeElement as HTMLElement | null;
      const index = current ? items.indexOf(current) : -1;
      const next = event.shiftKey
        ? items[(index <= 0 ? items.length : index) - 1]
        : items[(index + 1) % items.length];
      event.preventDefault();
      next?.focus();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  // Zoom sempre clampado (>= 1): ao aproximar, o arrasto é re-clampado.
  const aplicarZoom = useCallback((novo: number) => {
    setScale((prev) => {
      const z = clampZoom(novo);
      setPosition((p) => limitar(p.x, p.y, z));
      return z;
    });
  }, [limitar]);

  // Touch handlers for mobile pan & pinch-to-zoom
  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 1) {
      setIsDragging(true);
      dragStart.current = {
        x: e.touches[0].clientX - position.x,
        y: e.touches[0].clientY - position.y
      };
    } else if (e.touches.length === 2) {
      setIsDragging(false);
      const dist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      lastTouchDist.current = dist;
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length === 1 && isDragging) {
      setPosition(limitar(
        e.touches[0].clientX - dragStart.current.x,
        e.touches[0].clientY - dragStart.current.y,
        scale,
      ));
    } else if (e.touches.length === 2 && lastTouchDist.current !== null) {
      const dist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      const factor = dist / lastTouchDist.current;
      aplicarZoom(scale * factor);
      lastTouchDist.current = dist;
    }
  };

  const handleTouchEnd = () => {
    setIsDragging(false);
    lastTouchDist.current = null;
  };

  // Mouse handlers for desktop
  const handleMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    setIsDragging(true);
    dragStart.current = {
      x: e.clientX - position.x,
      y: e.clientY - position.y
    };
  };

  const handleMouseMove = useCallback((e: MouseEvent) => {
    if (!isDragging) return;
    setPosition(limitar(
      e.clientX - dragStart.current.x,
      e.clientY - dragStart.current.y,
      scale,
    ));
  }, [isDragging, limitar, scale]);

  const handleMouseUp = useCallback(() => {
    setIsDragging(false);
  }, []);

  useEffect(() => {
    if (isDragging) {
      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', handleMouseUp);
    }
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isDragging, handleMouseMove, handleMouseUp]);

  // Handle Export / Crop using Canvas — mesma proporção e mesma matemática
  // de cover do preview (e do render da arte).
  const handleApply = () => {
    if (!imageRef.current || !containerRef.current) {
      onConfirm(imageSrc);
      onClose();
      return;
    }

    const img = imageRef.current;
    const container = containerRef.current;
    const containerRect = container.getBoundingClientRect();

    // Canvas size na proporção REAL da caixa do template (ex.: 662×944).
    const out = cropOutputSize(ratio);
    const outWidth = out.width;
    const outHeight = out.height;
    const canvas = document.createElement('canvas');
    canvas.width = outWidth;
    canvas.height = outHeight;
    const ctx = canvas.getContext('2d');

    if (!ctx) {
      onConfirm(imageSrc);
      onClose();
      return;
    }

    // Fill dark background
    ctx.fillStyle = '#0C0C0F';
    ctx.fillRect(0, 0, outWidth, outHeight);

    // Transformação: as dimensões NATURAIS em modo "cover" cobrem o quadro
    // inteiro (sem faixas pretas dentro da moldura circular) e o arrasto/zoom
    // do visitante entra depois, como sempre.
    const ratioX = outWidth / containerRect.width;
    const ratioY = outHeight / containerRect.height;

    const naturalWidth = img.naturalWidth || img.width;
    const naturalHeight = img.naturalHeight || img.height;
    const { drawW, drawH } = coverDrawSize(naturalWidth, naturalHeight, outWidth, outHeight);
    // Arrasto clampado nas bordas: o export também nunca abre folga.
    const posicao = clampOffset(
      position.x * ratioX,
      position.y * ratioY,
      drawW * scale,
      drawH * scale,
      outWidth,
      outHeight,
    );

    ctx.save();
    ctx.translate(outWidth / 2, outHeight / 2);
    ctx.translate(posicao.x, posicao.y);
    ctx.scale(scale, scale);
    ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();

    const cropped = canvas.toDataURL('image/jpeg', 0.92);
    // Um só enquadramento (comentário 355): devolve TAMBÉM o framing do modal
    // — a tela adota o zoom do modal como o da arte (nada de compor modal × tela).
    onConfirm(cropped, {
      zoom: Math.round(scale * 100) / 100,
      // offset px do modal → porcentagem 0–100 no formato coverRect/foto_pos
      posX: Math.round(coverPosPct(posicao.x, drawW * scale, outWidth) * 10) / 10,
      posY: Math.round(coverPosPct(posicao.y, drawH * scale, outHeight) * 10) / 10,
    });
    onClose();
  };

  if (!isOpen) return null;

  // Preview em COVER: a foto sempre cobre a moldura inteira (nunca "contain").
  const previewStyle: React.CSSProperties = desenho
    ? {
      position: 'absolute',
      left: '50%',
      top: '50%',
      width: `${desenho.width}px`,
      height: `${desenho.height}px`,
      maxWidth: 'none',
      maxHeight: 'none',
      transform: `translate(calc(-50% + ${position.x}px), calc(-50% + ${position.y}px))`,
    }
    : {
      position: 'absolute',
      left: '50%',
      top: '50%',
      width: '100%',
      height: '100%',
      maxWidth: 'none',
      maxHeight: 'none',
      objectFit: 'cover',
      transform: `translate(calc(-50% + ${position.x}px), calc(-50% + ${position.y}px)) scale(${scale})`,
    };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 dark:bg-black/85 backdrop-blur-md animate-fadeIn select-none font-sans">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="relative w-full max-w-lg bg-surface border border-hairline rounded-3xl shadow-2xl overflow-hidden card-tactile flex flex-col max-h-[92vh]"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-hairline bg-surface-elevated">
          <div className="flex items-center space-x-2">
            <Move className="w-5 h-5 text-accent-wine" />
            <h3 className="text-base font-bold text-primary tracking-tight font-sans">{title}</h3>
          </div>
          <button
            onClick={onClose}
            aria-label="Fechar"
            className="p-1.5 text-secondary hover:text-primary rounded-xl hover:bg-surface transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Framing Instructions — texto leigo: arrastar a foto, sem eixos. */}
        <div className="px-6 py-2 bg-surface-elevated/70 border-b border-hairline flex items-center justify-between text-xs text-secondary font-sans">
          <span>Arraste a foto para enquadrar</span>
          <span className="text-accent-wine font-bold">Aproximar / Afastar</span>
        </div>

        {/* Viewport Area */}
        <div
          className="relative flex-1 bg-black flex items-center justify-center overflow-hidden min-h-[300px] select-none touch-none"
          data-viewport-recorte
          style={{ padding: 12 }}
        >
          {/* Moldura: forma/raio e proporção REAIS da caixa do template.
              A caixa de recorte (containerRef) tem exatamente box.width ×
              box.height e o mesmo aspecto do export; a borda tracejada é um
              anel por dentro (inset 0, border 3px) para não encolher a caixa
              — o offset/zoom do visitante mapeiam 1:1 no canvas do export. */}
          <div
            ref={containerRef}
            data-moldura-foto
            data-box-ratio={String(ratio)}
            className="relative overflow-hidden"
            style={{
              width: `${box.width}px`,
              height: `${box.height}px`,
              borderRadius,
              boxShadow: '0 0 25px rgba(220,38,38,0.25)',
            }}
            onMouseDown={handleMouseDown}
            onTouchStart={handleTouchStart}
            onTouchMove={handleTouchMove}
            onTouchEnd={handleTouchEnd}
          >
            <img
              ref={imageRef}
              src={imageSrc}
              alt="Ajuste"
              data-preview-foto
              draggable={false}
              onLoad={(e) => {
                const el = e.currentTarget;
                if (el.naturalWidth > 0 && el.naturalHeight > 0) {
                  setNatural({ w: el.naturalWidth, h: el.naturalHeight });
                }
              }}
              className="absolute pointer-events-none transition-transform duration-75 max-w-none"
              style={previewStyle}
            />
            <div
              aria-hidden
              data-moldura-borda
              className="pointer-events-none absolute inset-0"
              style={{
                borderRadius,
                border: '3px dashed rgba(239,68,68,0.75)',
              }}
            />
          </div>
        </div>

        {/* Zoom Controls */}
        <div className="p-4 sm:p-5 bg-surface-elevated border-t border-hairline flex flex-col space-y-3 font-sans">
          <div className="flex items-center space-x-3">
            <button
              onClick={() => aplicarZoom(scale - 0.15)}
              aria-label="Afastar"
              className="p-2 btn-tactile text-secondary hover:text-primary rounded-xl cursor-pointer"
              title="Afastar"
            >
              <ZoomOut className="w-4 h-4" />
            </button>
            <input
              type="range"
              aria-label="Aproximar / Afastar"
              min={ZOOM_MIN}
              max={ZOOM_MAX}
              step="0.05"
              value={scale}
              onChange={(e) => aplicarZoom(parseFloat(e.target.value))}
              className="flex-1 accent-red-600 cursor-pointer h-2 bg-surface rounded-lg"
            />
            <button
              onClick={() => aplicarZoom(scale + 0.15)}
              aria-label="Aproximar"
              className="p-2 btn-tactile text-secondary hover:text-primary rounded-xl cursor-pointer"
              title="Aproximar"
            >
              <ZoomIn className="w-4 h-4" />
            </button>
            <button
              onClick={() => {
                setScale(ZOOM_MIN);
                setPosition({ x: 0, y: 0 });
              }}
              aria-label="Voltar ao enquadramento inicial"
              className="p-2 btn-tactile text-secondary hover:text-primary rounded-xl cursor-pointer"
              title="Voltar ao enquadramento inicial"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
          </div>

          {/* Action Buttons */}
          <div className="flex items-center space-x-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 py-3 px-4 rounded-xl text-xs sm:text-sm font-semibold text-secondary btn-tactile hover:text-primary cursor-pointer font-sans"
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={handleApply}
              className="flex-1 py-3 px-4 rounded-xl text-xs sm:text-sm font-bold btn-tactile-white flex items-center justify-center space-x-2 cursor-pointer font-sans shadow-sm"
            >
              <Check className="w-4 h-4" />
              <span>Confirmar Enquadramento</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
