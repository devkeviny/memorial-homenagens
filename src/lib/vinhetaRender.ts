/**
 * SPEC 008 — render das 6 vinhetas da Muse no navegador (canvas 1080×1920).
 *
 * Três camadas, como no `index.html` de referência:
 *   1. foto na caixa delimitada (`overflow:hidden` + `object-fit:cover`):
 *      zoom e posição são AJUSTE DENTRO DA CAIXA — nunca vazam para fora;
 *      sem foto, entra o placeholder do próprio template (a arte sai igual);
 *   2. overlay.png do template por cima (alpha da arte fechada da Muse);
 *   3. textos na zona delimitada, com auto-ajuste (`vinhetaLayout.ts`), e o
 *      desenho é clipado na zona — o que não cabsse encolhe, não transborda.
 *
 * A imagem final é gerada no cliente; o servidor guarda só o CÓDIGO da arte
 * (template + textos + framing), nunca a foto nem o PNG.
 */
import { layoutZona, estilosDoTemplate } from './vinhetaEstilos';
import { fonteDe, type LayoutZona, type Medidor } from './vinhetaLayout';
import {
  vinhetaAssetUrl,
  vinhetaFonteUrl,
  vinhetaTemplatePorId,
  type VinhetaTemplate,
} from './vinhetaTemplates';

export const VINHETA_CANVAS = { largura: 1080, altura: 1920 } as const;

export interface VinhetaFraming {
  /** 1 = foto cobrindo a caixa; até 3 = aproximação dentro da caixa. */
  zoom: number;
  /** 0–100 (como `object-position`), horizontal. */
  posX: number;
  /** 0–100, vertical. */
  posY: number;
}

export const FRAMING_PADRAO: VinhetaFraming = { zoom: 1, posX: 50, posY: 50 };

export interface VinhetaDados {
  nome: string;
  datas: string;
  frase: string;
  rotulo?: string | null;
}

export interface RenderVinhetaOptions {
  templateId: string;
  dados: VinhetaDados;
  /** Data URL / blob URL / URL da foto. Ausente → placeholder do template. */
  fotoUrl?: string | null;
  framing?: Partial<VinhetaFraming>;
  /** Elementos já carregados (testes/E2E reutilizam). */
  overlay?: CanvasImageSource | null;
  placeholder?: CanvasImageSource | null;
  foto?: CanvasImageSource | null;
  /** Canvas alvo; ausente = cria um novo 1080×1920. */
  canvas?: HTMLCanvasElement;
  /** Handler de criação de canvas (testes em Node). */
  criarCanvas?: () => HTMLCanvasElement;
}

export interface VinhetaDiagnostico {
  templateId: string;
  canvas: { largura: number; altura: number };
  usouPlaceholder: boolean;
  framing: VinhetaFraming;
  fotoBox: { x: number; y: number; largura: number; altura: number; forma: string };
  zona: { x: number; y: number; largura: number; altura: number };
  layout: {
    cabe: boolean;
    estourou: boolean;
    alturaTotal: number;
    blocos: Array<{
      campo: string;
      tamanho: number;
      linhas: string[];
      altura: number;
      largura: number;
      y: number;
      cor: string;
    }>;
  };
}

export interface RenderVinhetaResultado {
  canvas: HTMLCanvasElement;
  dataUrl: string;
  diagnostico: VinhetaDiagnostico;
}

/* ------------------------------- fontes ---------------------------------- */

interface FonteFace {
  familia: string;
  peso: string;
  estilo: 'normal' | 'italic';
  arquivo: string;
}

const FACES: FonteFace[] = [
  { familia: 'Cormorant Garamond', peso: '500', estilo: 'normal', arquivo: 'cormorant-garamond-normal-500.woff2' },
  { familia: 'Cormorant Garamond', peso: '600', estilo: 'normal', arquivo: 'cormorant-garamond-normal-500.woff2' },
  { familia: 'Cormorant Garamond', peso: '500', estilo: 'italic', arquivo: 'cormorant-garamond-italic-500.woff2' },
  { familia: 'Great Vibes', peso: '400', estilo: 'normal', arquivo: 'great-vibes-normal-400.woff2' },
  { familia: 'Montserrat', peso: '400', estilo: 'normal', arquivo: 'montserrat-normal-400.woff2' },
  { familia: 'Montserrat', peso: '500', estilo: 'normal', arquivo: 'montserrat-normal-400.woff2' },
  { familia: 'Montserrat', peso: '600', estilo: 'normal', arquivo: 'montserrat-normal-400.woff2' },
  { familia: 'Playfair Display', peso: '700', estilo: 'normal', arquivo: 'playfair-display-normal-700.woff2' },
  { familia: 'Playfair Display', peso: '800', estilo: 'normal', arquivo: 'playfair-display-normal-700.woff2' },
];

let fontesPromise: Promise<boolean> | null = null;

/**
 * Registra as fontes embutidas dos templates (offline: servidas do próprio
 * site). Falha de fonte não impede a arte — cai no serif do sistema, como o
 * fallback do CSS da Muse.
 */
export function carregarFontesVinheta(): Promise<boolean> {
  if (fontesPromise) return fontesPromise;
  fontesPromise = (async () => {
    if (typeof document === 'undefined' || typeof FontFace === 'undefined') return false;
    try {
      const faces = FACES.map((face) => new FontFace(
        face.familia,
        `url(${vinhetaFonteUrl(face.arquivo)}) format('woff2')`,
        { weight: face.peso, style: face.estilo },
      ));
      const carregadas = await Promise.all(faces.map((face) => face.load().catch(() => null)));
      let registradas = 0;
      for (const face of carregadas) {
        if (!face) continue;
        document.fonts.add(face);
        registradas += 1;
      }
      return registradas > 0;
    } catch {
      return false;
    }
  })();
  return fontesPromise;
}

/* ------------------------------- imagens --------------------------------- */

export function carregarImagem(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`imagem não carregou: ${src.slice(0, 64)}`));
    img.src = src;
  });
}

/* ------------------------------- desenho --------------------------------- */

function corDeFundo(templateId: string): string {
  switch (templateId) {
    case 'estilo1-classico-dourado':
    case 'estilo6-lirio-lateral':
      return '#f7f1e3';
    case 'estilo2-foto-inteira-pb':
      return '#111111';
    case 'estilo3-luto-moderno':
      return '#ececec';
    case 'estilo4-nota-de-pesar-preto':
      return '#0a0a0a';
    case 'estilo5-nuvem-suave':
      return '#f6f1e7';
    default:
      return '#f7f1e3';
  }
}

function filtroFoto(templateId: string): string {
  return templateId === 'estilo2-foto-inteira-pb' || templateId === 'estilo4-nota-de-pesar-preto'
    ? 'grayscale(1)'
    : 'none';
}

function coresDivisor(templateId: string): string {
  switch (templateId) {
    case 'estilo2-foto-inteira-pb':
      return '#ffffff';
    case 'estilo3-luto-moderno':
      return '#999999';
    case 'estilo4-nota-de-pesar-preto':
      return '#8f8f8f';
    default:
      return '#b39b6d';
  }
}

function sombraTexto(templateId: string): { cor: string; blur: number; dy: number } | null {
  return templateId === 'estilo2-foto-inteira-pb' ? { cor: 'rgba(0,0,0,0.55)', blur: 18, dy: 2 } : null;
}

function raioDaCaixa(template: VinhetaTemplate): number | null {
  if (template.foto.forma === 'oval') return null; // elipse: 50%
  const match = /^(\d+(?:\.\d+)?)px$/.exec(template.foto.raio.trim());
  return match ? Number(match[1]) : 0;
}

function caminhoDaCaixa(ctx: CanvasRenderingContext2D, template: VinhetaTemplate): void {
  const { x, y, largura, altura } = template.foto;
  ctx.beginPath();
  const raio = raioDaCaixa(template);
  if (raio === null) {
    ctx.ellipse(x + largura / 2, y + altura / 2, largura / 2, altura / 2, 0, 0, Math.PI * 2);
    return;
  }
  ctx.roundRect(x, y, largura, altura, raio);
}

/**
 * Desenha a foto como o `object-fit:cover` + `object-position` do CSS, com o
 * zoom aplicado por dentro da caixa. A caixa já está clipada: nada vaza.
 */
function desenharFoto(
  ctx: CanvasRenderingContext2D,
  template: VinhetaTemplate,
  imagem: CanvasImageSource,
  framing: VinhetaFraming,
): void {
  const larguraNatural = 'naturalWidth' in imagem
    ? Number((imagem as HTMLImageElement).naturalWidth) || Number((imagem as HTMLImageElement).width)
    : Number((imagem as HTMLCanvasElement).width);
  const alturaNatural = 'naturalHeight' in imagem
    ? Number((imagem as HTMLImageElement).naturalHeight) || Number((imagem as HTMLImageElement).height)
    : Number((imagem as HTMLCanvasElement).height);
  if (!larguraNatural || !alturaNatural) return;

  const { x, y, largura, altura } = template.foto;
  const cobertura = Math.max(largura / larguraNatural, altura / alturaNatural) * framing.zoom;
  const desenhoLargura = larguraNatural * cobertura;
  const desenhoAltura = alturaNatural * cobertura;
  const dx = x + (largura - desenhoLargura) * (framing.posX / 100);
  const dy = y + (altura - desenhoAltura) * (framing.posY / 100);

  ctx.save();
  caminhoDaCaixa(ctx, template);
  ctx.clip();
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(imagem, dx, dy, desenhoLargura, desenhoAltura);
  ctx.restore();
}

function desenharDivisor(
  ctx: CanvasRenderingContext2D,
  template: VinhetaTemplate,
  zona: { x: number; y: number; largura: number; altura: number },
  divisor: { y: number; altura: number },
): void {
  const cor = coresDivisor(template.id);
  const larguraTotal = Math.min(560, zona.largura * 0.9);
  const losango = 11;
  const gap = 22;
  const linhaLargura = (larguraTotal - losango - gap * 2) / 2;
  const centroX = zona.x + zona.largura / 2;
  const centroY = divisor.y + divisor.altura / 2;

  const gradiente = ctx.createLinearGradient(centroX - larguraTotal / 2, 0, centroX - larguraTotal / 2 + linhaLargura, 0);
  gradiente.addColorStop(0, 'rgba(0,0,0,0)');
  gradiente.addColorStop(1, cor);

  ctx.save();
  ctx.fillStyle = gradiente;
  ctx.fillRect(centroX - larguraTotal / 2, centroY, linhaLargura, 1);
  const gradienteDireita = ctx.createLinearGradient(centroX + larguraTotal / 2 - linhaLargura, 0, centroX + larguraTotal / 2, 0);
  gradienteDireita.addColorStop(0, cor);
  gradienteDireita.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = gradienteDireita;
  ctx.fillRect(centroX + larguraTotal / 2 - linhaLargura, centroY, linhaLargura, 1);
  ctx.translate(centroX, centroY);
  ctx.rotate(Math.PI / 4);
  ctx.fillStyle = cor;
  ctx.fillRect(-losango / 2, -losango / 2, losango, losango);
  ctx.restore();
}

function desenharTextos(
  ctx: CanvasRenderingContext2D,
  template: VinhetaTemplate,
  layout: LayoutZona,
): void {
  const zona = layout.zona;
  const sombra = sombraTexto(template.id);
  ctx.save();
  ctx.beginPath();
  ctx.rect(zona.x, zona.y, zona.largura, zona.altura);
  ctx.clip();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const centroX = zona.x + zona.largura / 2;

  for (const bloco of layout.blocos) {
    ctx.font = bloco.fonte;
    ctx.fillStyle = bloco.estilo.cor;
    if (sombra) {
      ctx.shadowColor = sombra.cor;
      ctx.shadowBlur = sombra.blur;
      ctx.shadowOffsetY = sombra.dy;
    } else {
      ctx.shadowColor = 'transparent';
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;
    }
    // Chrome ≥ 99: o letter-spacing do CSS vale também no canvas.
    const ctxComEspaco = ctx as CanvasRenderingContext2D & { letterSpacing?: string };
    if ('letterSpacing' in ctxComEspaco) ctxComEspaco.letterSpacing = `${bloco.espacoPx}px`;
    bloco.linhas.forEach((linha, indice) => {
      const y = bloco.y + indice * bloco.entrelinhaPx + bloco.entrelinhaPx / 2;
      // `text-indent: .52em` do CSS compensa o espaço final do letter-spacing.
      ctx.fillText(linha, centroX - bloco.espacoPx / 2, y);
    });
    if ('letterSpacing' in ctxComEspaco) ctxComEspaco.letterSpacing = '0px';
  }
  ctx.restore();

  if (layout.divisores) desenharDivisor(ctx, template, zona, layout.divisores);
}

/**
 * Desenha a vinheta inteira e devolve o canvas, o dataURL e o diagnóstico do
 * layout (prova de que o texto ficou dentro da zona).
 */
export async function renderVinheta(opcoes: RenderVinhetaOptions): Promise<RenderVinhetaResultado> {
  const template = vinhetaTemplatePorId(opcoes.templateId);
  if (!template) throw new Error(`template de vinheta desconhecido: ${opcoes.templateId}`);

  await carregarFontesVinheta();

  const canvas = opcoes.canvas ?? (opcoes.criarCanvas
    ? opcoes.criarCanvas()
    : document.createElement('canvas'));
  canvas.width = VINHETA_CANVAS.largura;
  canvas.height = VINHETA_CANVAS.altura;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas 2d indisponível neste navegador');

  const foto = opcoes.foto ?? (opcoes.fotoUrl ? await carregarImagem(opcoes.fotoUrl) : null);
  const placeholder = foto ? null : (opcoes.placeholder ?? await carregarImagem(vinhetaAssetUrl(template.id, 'placeholder')));
  const overlay = opcoes.overlay ?? await carregarImagem(vinhetaAssetUrl(template.id, 'overlay'));
  const framing: VinhetaFraming = { ...FRAMING_PADRAO, ...opcoes.framing };
  const usouPlaceholder = !foto;

  ctx.save();
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = corDeFundo(template.id);
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.filter = filtroFoto(template.id);
  desenharFoto(ctx, template, (foto ?? placeholder) as CanvasImageSource, framing);
  ctx.filter = 'none';
  ctx.restore();

  // Camada 2: overlay da Muse (alpha já fechado — não alterar).
  ctx.drawImage(overlay, 0, 0, canvas.width, canvas.height);

  // Camada 3: textos na zona, com auto-ajuste medido no próprio canvas.
  const medir: Medidor = (texto, fonte) => {
    ctx.font = fonte;
    return ctx.measureText(texto).width;
  };
  const layout = layoutZona(template, {
    rotulo: opcoes.dados.rotulo ?? null,
    nome: opcoes.dados.nome,
    datas: opcoes.dados.datas,
    frase: opcoes.dados.frase,
  }, medir);
  desenharTextos(ctx, template, layout);

  const diagnostico: VinhetaDiagnostico = {
    templateId: template.id,
    canvas: { largura: canvas.width, altura: canvas.height },
    usouPlaceholder,
    framing,
    fotoBox: {
      x: template.foto.x,
      y: template.foto.y,
      largura: template.foto.largura,
      altura: template.foto.altura,
      forma: template.foto.forma,
    },
    zona: layout.zona,
    layout: {
      cabe: layout.cabe,
      estourou: layout.estourou,
      alturaTotal: Math.round(layout.alturaTotal * 100) / 100,
      blocos: layout.blocos.map((bloco) => ({
        campo: bloco.campo,
        tamanho: bloco.tamanho,
        linhas: bloco.linhas,
        altura: Math.round(bloco.altura * 100) / 100,
        largura: Math.round(bloco.largura * 100) / 100,
        y: Math.round(bloco.y * 100) / 100,
        cor: bloco.estilo.cor,
      })),
    },
  };

  return { canvas, dataUrl: canvas.toDataURL('image/png'), diagnostico };
}

/** Nome do arquivo baixado (o mesmo padrão do site, sem acento). */
export function nomeArquivoVinheta(nome: string, templateId: string): string {
  const base = nome
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
    .slice(0, 60) || 'arte';
  return `homenagem-${base}-${templateId}.png`;
}

/** Fontes resolvidas de um estilo (reexport para testes de contrato). */
export { estilosDoTemplate, fonteDe };
