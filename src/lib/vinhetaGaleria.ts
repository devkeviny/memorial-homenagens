/**
 * SPEC 008 — catálogo de modelos da galeria de artes.
 *
 * A tela `TemplatesArtesScreen` mostra os 6 estilos da Muse (todos 9:16,
 * 1080×1920). Os textos/rótulos vêm do `template.json`; as cores e os fundos
 * vêm do CSS de cada `index.html` (pacote fechado — não são inventados aqui).
 */
import {
  VINHETA_TEMPLATES,
  vinhetaAssetUrl,
  vinhetaTemplatePorId,
  type VinhetaTemplate,
} from './vinhetaTemplates';

export interface VinhetaModelo {
  id: string;
  nome: string;
  /** Rótulo curto em caixa alta (usado nos cartões e no nome do arquivo). */
  label: string;
  tag: string;
  ratio: '9:16';
  descricao: string;
  rotuloPadrao: string;
  /** Frase padrão do template (prévia de texto). */
  quote: string;
  themeColor: string;
  accentText: string;
  fundo: string;
  overlaySrc: string;
  placeholderSrc: string;
  template: VinhetaTemplate;
}

interface VisualExtra {
  fundo: string;
  apoio: string;
  descricao: string;
}

/** Fundo/cores de apoio do CSS de cada estilo. */
const VISUAL: Record<string, VisualExtra> = {
  'estilo1-classico-dourado': {
    fundo: '#f7f1e3',
    apoio: '#97814f',
    descricao: 'Foto oval, filete dourado e tipografia clássica sobre papel creme.',
  },
  'estilo2-foto-inteira-pb': {
    fundo: '#111111',
    apoio: '#e8e8e8',
    descricao: 'Foto inteira em preto e branco, com os textos sobre o degradê escuro.',
  },
  'estilo3-luto-moderno': {
    fundo: '#ececec',
    apoio: '#555555',
    descricao: 'Luto moderno, sem rótulo: só o nome, as datas e a mensagem.',
  },
  'estilo4-nota-de-pesar-preto': {
    fundo: '#0a0a0a',
    apoio: '#cfcfcf',
    descricao: 'Nota de pesar em fundo preto, foto oval e título em destaque.',
  },
  'estilo5-nuvem-suave': {
    fundo: '#f6f1e7',
    apoio: '#8a7a5c',
    descricao: 'Foto no topo em nuvem suave, textos longos abaixo.',
  },
  'estilo6-lirio-lateral': {
    fundo: '#f7f1e3',
    apoio: '#8a7a5c',
    descricao: 'Foto lateral com máscara suave e lírio; textos à direita.',
  },
};

function campoTexto(template: VinhetaTemplate, campo: 'rotulo' | 'nome' | 'datas' | 'frase') {
  return template.textos.find((texto) => texto.campo === campo);
}

export function modeloDe(template: VinhetaTemplate): VinhetaModelo {
  const visual = VISUAL[template.id] ?? { fundo: '#f7f1e3', apoio: '#97814f', descricao: template.nome };
  const rotulo = campoTexto(template, 'rotulo');
  const nome = campoTexto(template, 'nome');
  const frase = campoTexto(template, 'frase');
  return {
    id: template.id,
    nome: template.nome,
    label: template.nome.toUpperCase(),
    tag: '9:16',
    ratio: '9:16',
    descricao: visual.descricao,
    // estilo3 esconde o rótulo (`display:none`) — a prévia usa o nome do estilo.
    rotuloPadrao: rotulo ? rotulo.padrao : template.nome.toUpperCase(),
    quote: frase ? frase.padrao : '',
    themeColor: rotulo ? rotulo.cor : visual.apoio,
    accentText: (rotulo ? rotulo.padrao : template.nome).toUpperCase(),
    fundo: visual.fundo,
    overlaySrc: vinhetaAssetUrl(template.id, 'overlay'),
    placeholderSrc: vinhetaAssetUrl(template.id, 'placeholder'),
    template,
  };
}

export const VINHETA_MODELOS: VinhetaModelo[] = VINHETA_TEMPLATES.map(modeloDe);

export function vinhetaModeloPorId(id: string): VinhetaModelo | undefined {
  const template = vinhetaTemplatePorId(id);
  return template ? modeloDe(template) : undefined;
}

/** Textos padrão do template (usados como exemplo só na prévia). */
export function exemploDoModelo(modelo: VinhetaModelo) {
  const pegar = (campo: 'rotulo' | 'nome' | 'datas' | 'frase') => campoTexto(modelo.template, campo);
  const nome = pegar('nome');
  const datas = pegar('datas');
  const frase = pegar('frase');
  return {
    nome: nome?.padrao ?? '',
    datas: datas?.padrao ?? '',
    frase: frase?.padrao ?? '',
  };
}
