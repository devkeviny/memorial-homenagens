/**
 * SPEC 008 — tipos e layout das 6 vinhetas da Muse.
 *
 * Fonte da verdade: `src/data/vinhetaTemplates.json` (gerado por
 * `scripts/sync_muse_templates.mjs` a partir do pacote fechado da Muse) e o
 * CSS/CONFIG de `templates/estiloN/index.html`. Este módulo não desenha — só
 * descreve. O desenho (canvas + camadas) vive em `vinhetaRender.ts`.
 */
import templatesJson from '../data/vinhetaTemplates.json';

export interface VinhetaTemplateFoto {
  x: number;
  y: number;
  largura: number;
  altura: number;
  raio: string;
  forma: 'oval' | 'retangular';
  /** Descrição da máscara de alpha do overlay (informativa). */
  medida_alpha?: string;
  comportamento: string;
}

export interface VinhetaTemplateTexto {
  campo: 'rotulo' | 'nome' | 'datas' | 'frase';
  padrao: string;
  editavel: boolean;
  fonte: string;
  tamanho: string;
  cor: string;
  posicao?: string;
}

export interface VinhetaTemplate {
  id: string;
  nome: string;
  canvas: { largura: number; altura: number };
  arquivos: {
    html: string;
    overlay: string;
    prova: string;
    placeholder: string;
  };
  foto: VinhetaTemplateFoto;
  textos: VinhetaTemplateTexto[];
  config: Record<string, string | number | null>;
  zona_texto: { x: number; y: number; largura: number; altura: number; comportamento: string };
}

export interface VinhetaTemplatesRoot {
  versao: string;
  fonte: string;
  templates: VinhetaTemplate[];
}

export const VINHETA_TEMPLATES = (templatesJson as unknown as VinhetaTemplatesRoot).templates;

export const VINHETA_TEMPLATE_IDS = VINHETA_TEMPLATES.map((t) => t.id);

export function vinhetaTemplatePorId(id: string): VinhetaTemplate | undefined {
  return VINHETA_TEMPLATES.find((t) => t.id === id);
}

/** Caminho público dos assets do template (overlay/placeholder). */
export function vinhetaAssetUrl(id: string, arquivo: 'overlay' | 'placeholder' | 'prova'): string {
  const t = vinhetaTemplatePorId(id);
  if (!t) throw new Error(`template vinheta desconhecido: ${id}`);
  const nome = t.arquivos[arquivo];
  return `/assets/vinheta-templates/${id}/${nome}`;
}

/** URL de fonte vinheta (woff2 servido de `public/fonts/vinheta`). */
export function vinhetaFonteUrl(arquivo: string): string {
  return `/fonts/vinheta/${arquivo}`;
}
