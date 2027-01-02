/**
 * SPEC 008 — conversão dos metadados do template (template.json + CSS do
 * `index.html` da Muse) para os estilos consumidos por `vinhetaLayout.ts`.
 *
 * Os números vêm dos CSS reais dos 6 templates (medidos no pacote fechado):
 * margens, letter-spacing e entrelinha são os do `index.html` de cada estilo.
 */
import type { EstiloZona, EstiloTexto, Medidor, TextosZona, Zona } from './vinhetaLayout';
import { montarZona } from './vinhetaLayout';
import type { VinhetaTemplate, VinhetaTemplateTexto } from './vinhetaTemplates';

/** Os quatro campos + as margens/gaps do CSS do estilo = `EstiloZona`. */
export type EstiloPorCampo = EstiloZona;

interface ParsedFonte {
  familia: string;
  peso: number;
  italico: boolean;
  tamanho: number;
}

/** Parseia "Cormorant Garamond italic 500" / "Great Vibes" + "39px". */
export function parseFonte(fonte: string, tamanho: string): ParsedFonte {
  const partes = fonte.trim().split(/\s+/);
  let peso = 400;
  let italico = false;
  const restantes: string[] = [];
  for (const parte of partes) {
    if (/^\d{3}$/.test(parte)) peso = Number(parte);
    else if (parte.toLowerCase() === 'italic') italico = true;
    else restantes.push(parte);
  }
  const tamanhoNum = Number(tamanho.replace('px', ''));
  return { familia: `'${restantes.join(' ')}'`, peso, italico, tamanho: tamanhoNum };
}

const ENTRELINHA_NOME = 1.25;
const ENTRELINHA_FRASE = 1.45;

const MINIMOS: Record<VinhetaTemplateTexto['campo'], number> = {
  rotulo: 20,
  nome: 40,
  datas: 20,
  frase: 22,
};

/** Letter-spacing do CSS de cada estilo (em). */
const ESPACO: Record<string, { rotulo: number; datas: number }> = {
  'estilo1-classico-dourado': { rotulo: 0.52, datas: 0.14 },
  'estilo2-foto-inteira-pb': { rotulo: 0.5, datas: 0.22 },
  'estilo3-luto-moderno': { rotulo: 0, datas: 0.24 },
  'estilo4-nota-de-pesar-preto': { rotulo: 0.03, datas: 0.24 },
  'estilo5-nuvem-suave': { rotulo: 0.52, datas: 0.14 },
  'estilo6-lirio-lateral': { rotulo: 0.44, datas: 0.12 },
};

export function estiloTexto(campo: VinhetaTemplateTexto, templateId: string, cor: string): EstiloTexto {
  const fonte = parseFonte(campo.fonte, campo.tamanho);
  const espaco = ESPACO[templateId] ?? { rotulo: 0, datas: 0 };
  return {
    familia: fonte.familia,
    peso: fonte.peso,
    italico: fonte.italico,
    tamanho: fonte.tamanho,
    cor,
    espacoEm: campo.campo === 'rotulo' ? espaco.rotulo : campo.campo === 'datas' ? espaco.datas : 0,
    entrelinha: campo.campo === 'nome' ? ENTRELINHA_NOME : campo.campo === 'frase' ? ENTRELINHA_FRASE : 1.2,
    minTamanho: MINIMOS[campo.campo],
    maiusculo: campo.campo === 'rotulo',
  };
}

/** Estilos completos de um template (a partir do template.json). */
export function estilosDoTemplate(template: VinhetaTemplate): EstiloPorCampo {
  const porCampo = new Map(template.textos.map((t) => [t.campo, t]));
  const rotulo = porCampo.get('rotulo');
  const nome = porCampo.get('nome')!;
  const datas = porCampo.get('datas')!;
  const frase = porCampo.get('frase')!;
  const nota = template.id === 'estilo3-luto-moderno' ? 24 : 32;
  return {
    rotulo: rotulo ? estiloTexto(rotulo, template.id, rotulo.cor) : null,
    nome: estiloTexto(nome, template.id, nome.cor),
    datas: estiloTexto(datas, template.id, datas.cor),
    frase: estiloTexto(frase, template.id, frase.cor),
    // Margens do CSS: nome `margin-top:6px` (10 no estilo4), divisor
    // `24px auto 28px` (20/24 no estilo3), frase `margin-top` 26/32.
    ...(template.id === 'estilo3-luto-moderno'
      ? { margemNome: 6, divisorMargemTopo: 20, divisorMargemBase: 24, fraseMargemTopo: 26, divisorAltura: 1 }
      : {
          margemNome: template.id === 'estilo4-nota-de-pesar-preto' ? 10 : 6,
          divisorMargemTopo: 24,
          divisorMargemBase: 28,
          fraseMargemTopo: nota,
          divisorAltura: 1,
        }),
  } as EstiloPorCampo;
}

/** Textos por campo com fallback para o padrão do template. */
export function textosDoTemplate(
  template: VinhetaTemplate,
  valores: Partial<Record<VinhetaTemplateTexto['campo'], string | null>> = {},
): TextosZona {
  const pegar = (campo: VinhetaTemplateTexto['campo']): string => {
    const valor = valores[campo];
    return valor === undefined || valor === null ? '' : valor;
  };
  return {
    rotulo: pegar('rotulo'),
    nome: pegar('nome'),
    datas: pegar('datas'),
    frase: pegar('frase'),
  };
}

export function zonaDoTemplate(template: VinhetaTemplate): Zona {
  return {
    x: template.zona_texto.x,
    y: template.zona_texto.y,
    largura: template.zona_texto.largura,
    altura: template.zona_texto.altura,
  };
}

/**
 * Layout da zona com os textos do visitante. `medir` vem do canvas
 * (`(t, fonte) => ctx.measureText(t).font`) — o template.json não carrega
 * métricas de fonte, então quem desenha fornece a medição real.
 */
export function layoutZona(
  template: VinhetaTemplate,
  valores: Partial<Record<VinhetaTemplateTexto['campo'], string | null>>,
  medir: Medidor,
) {
  return montarZona(textosDoTemplate(template, valores), estilosDoTemplate(template), zonaDoTemplate(template), medir);
}
