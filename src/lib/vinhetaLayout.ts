/**
 * SPEC 008 — layout da zona de texto das vinhetas da Muse.
 *
 * O CSS dos 6 templates (`templates/estiloN/index.html`) empilha os campos
 * dentro de uma caixa `overflow:hidden` e o script de referência encolhe a
 * fonte até tudo caber. Aqui a mesma regra é reproduzida em código puro, com
 * uma função de medição injetada:
 *
 *  - rótulo / nome / datas são LINHA ÚNICA (`white-space:nowrap`): encolhem
 *    até a largura da zona (mínimos 20 / 40 / 20 px);
 *  - POLÍTICA (parecer r2, item 5): o nome NUNCA fica abaixo de 40 px nem
 *    ultrapassa a largura da zona. Se no mínimo (40 px) uma linha só ainda
 *    não cabe, o nome QUEBRA em linhas (e, se uma palavra sozinha ainda for
 *    larga demais, é cortada por caractere) — o que crescer de altura é
 *    refletido no `cabe`/`estourou` (diagnóstico honesto), nunca em clip
 *    silencioso de largura;
 *  - frase quebra em linhas e para em 3 linhas (mínimo 22 px);
 *  - se o bloco ainda estoura a altura da zona, encolhe na ordem
 *    frase → nome → datas → rótulo, de 2 em 2 px;
 *  - NUNCA aumenta a fonte (texto curto mantém o tamanho do template.json).
 *
 * Módulo sem DOM e sem JSON: o renderer passa `medir` (canvas `measureText`)
 * e os testes passam uma métrica sintética — a mesma matemática nos dois.
 */

export type CampoZona = 'rotulo' | 'nome' | 'datas' | 'frase';

export interface Zona {
  x: number;
  y: number;
  largura: number;
  altura: number;
}

export interface EstiloTexto {
  /** Família CSS já resolvida (ex.: `'Great Vibes', serif`). */
  familia: string;
  peso: number;
  italico: boolean;
  /** Tamanho padrão vindo do template.json (px do canvas 1080×1920). */
  tamanho: number;
  cor: string;
  /** `letter-spacing` do CSS em em. */
  espacoEm: number;
  /** Multiplicador de `line-height`. */
  entrelinha: number;
  minTamanho: number;
  maiusculo?: boolean;
  maxLinhas?: number;
}

export interface EstiloZona {
  rotulo: EstiloTexto | null;
  nome: EstiloTexto;
  datas: EstiloTexto;
  frase: EstiloTexto;
  /** Margens/gaps do CSS (px do canvas). */
  margemNome: number;
  divisorMargemTopo: number;
  divisorMargemBase: number;
  fraseMargemTopo: number;
  divisorAltura: number;
}

export interface TextosZona {
  rotulo?: string | null;
  nome: string;
  datas: string;
  frase: string;
}

/** Mede a largura de uma linha já com `letter-spacing` aplicado. */
export type Medidor = (texto: string, fonte: string) => number;

export interface BlocoLayout {
  campo: CampoZona;
  estilo: EstiloTexto;
  tamanho: number;
  linhas: string[];
  espacoPx: number;
  fonte: string;
  /** Altura total do bloco (linhas × entrelinha). */
  altura: number;
  /** Largura da linha mais larga (inclui o letter-spacing final). */
  largura: number;
  /** y do topo do bloco dentro do canvas. */
  y: number;
  entrelinhaPx: number;
}

export interface LayoutZona {
  zona: Zona;
  blocos: BlocoLayout[];
  /** Altura ocupada pelos blocos + divisor. */
  alturaTotal: number;
  cabe: boolean;
  divisores: { y: number; altura: number } | null;
  /** Sobrou texto fora da zona? (nunca deve acontecer; o renderer clipa igual). */
  estourou: boolean;
}

export function fonteDe(estilo: EstiloTexto, tamanho: number): string {
  return `${estilo.italico ? 'italic ' : ''}${estilo.peso} ${tamanho}px ${estilo.familia}`;
}

/** Largura de uma linha: medida da fonte + `letter-spacing` por caractere. */
export function larguraLinha(texto: string, estilo: EstiloTexto, tamanho: number, medir: Medidor): number {
  const espacoPx = estilo.espacoEm * tamanho;
  return medir(texto, fonteDe(estilo, tamanho)) + [...texto].length * espacoPx;
}

function quebrarLinhas(texto: string, estilo: EstiloTexto, tamanho: number, larguraMax: number, medir: Medidor): string[] {
  const paragrafos = texto.split(/\r?\n/);
  const linhas: string[] = [];
  for (const paragrafo of paragrafos) {
    const palavras = paragrafo.split(/\s+/).filter(Boolean);
    if (palavras.length === 0) {
      linhas.push('');
      continue;
    }
    let atual = '';
    for (const palavra of palavras) {
      const candidata = atual ? `${atual} ${palavra}` : palavra;
      if (!atual || larguraLinha(candidata, estilo, tamanho, medir) <= larguraMax) {
        // Palavra sozinha maior que a zona: fica como está (a fonte encolhe depois).
        atual = candidata;
      } else {
        linhas.push(atual);
        atual = palavra;
      }
    }
    if (atual) linhas.push(atual);
  }
  return linhas.length > 0 ? linhas : [''];
}

function alturaBloco(estilo: EstiloTexto, tamanho: number, linhas: number): number {
  return linhas * estilo.entrelinha * tamanho;
}

interface CampoAjustado {
  estilo: EstiloTexto;
  tamanho: number;
  linhas: string[];
  altura: number;
  largura: number;
  espacoPx: number;
  fonte: string;
  entrelinhaPx: number;
}

/** Texto final de um campo após aplicar caixa alta do CSS. */
function textoFinalCampo(campo: CampoZona, textos: TextosZona, estilo: EstiloTexto): string {
  const bruto = campo === 'rotulo' ? (textos.rotulo ?? '') : (textos[campo] ?? '');
  const aparado = String(bruto).trim();
  return estilo.maiusculo ? aparado.toUpperCase() : aparado;
}

/** Quebra uma linha larga demais em pedaços por caractere (nunca deixa linha > largura da zona). */
function cortarLonga(linha: string, estilo: EstiloTexto, tamanho: number, larguraMax: number, medir: Medidor): string[] {
  if (larguraLinha(linha, estilo, tamanho, medir) <= larguraMax) return [linha];
  const pedacos: string[] = [];
  let pedaco = '';
  for (const caractere of [...linha]) {
    const candidato = pedaco + caractere;
    if (pedaco && larguraLinha(candidato, estilo, tamanho, medir) > larguraMax) {
      pedacos.push(pedaco);
      pedaco = caractere === ' ' ? '' : caractere;
    } else {
      pedaco = candidato;
    }
  }
  if (pedaco) pedacos.push(pedaco);
  return pedacos.length > 0 ? pedacos : [''];
}

/** Envolve por palavra e corta por caractere o que for largo demais (sem clip silencioso de largura). */
function envolverComCorte(texto: string, estilo: EstiloTexto, tamanho: number, larguraMax: number, medir: Medidor): string[] {
  const linhas = quebrarLinhas(texto, estilo, tamanho, larguraMax, medir)
    .flatMap((linha) => cortarLonga(linha, estilo, tamanho, larguraMax, medir));
  return linhas.length > 0 ? linhas : [''];
}

/**
 * Linhas efetivas de um campo num tamanho dado.
 * `permitirQuebra` só é true no mínimo do campo (política r2): em linha única o
 * campo encolhe primeiro; se nem a 40 px couber, quebra em vez de exceder a zona.
 *
 * Frase (parecer r3 / t_b43e01c4): NUNCA devolve `slice` de `maxLinhas` — o
 * texto COMPLETO volta em linhas para o loop de `ajustarCampo` contar quantas
 * linhas o teto exige e encolher a fonte (até `minTamanho`) antes de qualquer
 * descarte. Cortar aqui antes do encolhimento era a regressão do r2: com
 * `linhas.length === maxLinhas` o `fraseTetada` nunca disparava e a frase era
 * truncada em silêncio em todos os 6 modelos.
 */
function linhasPara(campo: CampoZona, textoFinal: string, estilo: EstiloTexto, tamanho: number, larguraMax: number, medir: Medidor, permitirQuebra: boolean): string[] {
  if (campo === 'frase') {
    // r3 (parecer t_b43e01c4): devolve o texto COMPLETO em linhas — sem `slice`
    // de maxLinhas (o corte antes do encolhimento escondia o estouro e truncava
    // a frase em silêncio). O loop de `ajustarCampo` conta as linhas e encolhe
    // a fonte até caber no teto (min 22 px = comportamento r1/Muse). Só no
    // mínimo (`permitirQuebra`) é que uma linha mais larga que a zona é cortada
    // por caractere — corta em MAIS linhas, nunca descarta conteúdo.
    const linhas = quebrarLinhas(textoFinal, estilo, tamanho, larguraMax, medir);
    const resultado = permitirQuebra
      ? linhas.flatMap((linha) => cortarLonga(linha, estilo, tamanho, larguraMax, medir))
      : linhas;
    return resultado.length > 0 ? resultado : [''];
  }
  if (permitirQuebra) {
    return envolverComCorte(textoFinal, estilo, tamanho, larguraMax, medir);
  }
  return [textoFinal];
}

/**
 * Ajusta um campo à largura da zona.
 * Rótulo/nome/datas são linha única (`white-space:nowrap`); frase quebra.
 */
function ajustarCampo(
  campo: CampoZona,
  textos: TextosZona,
  estilo: EstiloTexto,
  larguraMax: number,
  medir: Medidor,
): CampoAjustado {
  const textoFinal = textoFinalCampo(campo, textos, estilo);
  const maxLinhas = estilo.maxLinhas ?? (campo === 'frase' ? 3 : 1);
  let tamanho = estilo.tamanho;
  let linhas: string[];
  // Linha única: mantém 1 linha enquanto couber; se não couber no mínimo,
  // quebra (política do parecer r2 — o nome nunca é clipado na largura).
  const encolheuAte = (alvo: number) => {
    tamanho = alvo;
    linhas = linhasPara(campo, textoFinal, estilo, tamanho, larguraMax, medir, tamanho <= estilo.minTamanho);
  };
  linhas = linhasPara(campo, textoFinal, estilo, tamanho, larguraMax, medir, false);

  // 1) Encolhe até caber na largura / no teto de linhas (nunca aumenta).
  while (tamanho > estilo.minTamanho) {
    const larga = linhas.some((linha) => larguraLinha(linha, estilo, tamanho, medir) > larguraMax);
    const fraseTetada = campo === 'frase' && linhas.length > maxLinhas;
    if (!larga && !fraseTetada) break;
    encolheuAte(Math.max(estilo.minTamanho, tamanho - 2));
  }
  if (tamanho <= estilo.minTamanho && linhas.some((linha) => larguraLinha(linha, estilo, tamanho, medir) > larguraMax)) {
    // No mínimo e ainda larga: quebra/corta em vez de deixar largura maior que a zona.
    encolheuAte(estilo.minTamanho);
  }

  const largura = Math.max(...linhas.map((linha) => larguraLinha(linha, estilo, tamanho, medir)), 0);
  return {
    estilo,
    tamanho,
    linhas,
    altura: alturaBloco(estilo, tamanho, linhas.length),
    largura,
    espacoPx: estilo.espacoEm * tamanho,
    fonte: fonteDe(estilo, tamanho),
    entrelinhaPx: estilo.entrelinha * tamanho,
  };
}

function montarBlocos(
  textos: TextosZona,
  estilos: EstiloZona,
  larguraMax: number,
  medir: Medidor,
): Array<{ campo: CampoZona; ajustado: CampoAjustado; margemTopo: number }> {
  const blocos: Array<{ campo: CampoZona; ajustado: CampoAjustado; margemTopo: number }> = [];
  const rotuloTexto = (textos.rotulo ?? '').trim();
  if (estilos.rotulo && rotuloTexto) {
    blocos.push({
      campo: 'rotulo',
      ajustado: ajustarCampo('rotulo', textos, estilos.rotulo, larguraMax, medir),
      margemTopo: 0,
    });
  }
  blocos.push({
    campo: 'nome',
    ajustado: ajustarCampo('nome', textos, estilos.nome, larguraMax, medir),
    margemTopo: estilos.margemNome,
  });
  blocos.push({
    campo: 'datas',
    ajustado: ajustarCampo('datas', textos, estilos.datas, larguraMax, medir),
    margemTopo: 0,
  });
  if (textos.frase.trim()) {
    blocos.push({
      campo: 'frase',
      ajustado: ajustarCampo('frase', textos, estilos.frase, larguraMax, medir),
      margemTopo: estilos.fraseMargemTopo,
    });
  }
  return blocos;
}

function alturaComDivisor(
  blocos: Array<{ campo: CampoZona; ajustado: CampoAjustado; margemTopo: number }>,
  estilos: EstiloZona,
): number {
  const texto = blocos.reduce((total, bloco) => total + bloco.margemTopo + bloco.ajustado.altura, 0);
  return texto + estilos.divisorMargemTopo + estilos.divisorAltura + estilos.divisorMargemBase;
}

/**
 * Layout final da zona: empilha rótulo → nome → divisor → datas → frase e
 * encolhe na ordem do script de referência (frase → nome → datas → rótulo)
 * até caber na altura da zona. Encolher nunca expande: tamanho final ≤ padrão.
 */
export function montarZona(
  textos: TextosZona,
  estilos: EstiloZona,
  zona: Zona,
  medir: Medidor,
): LayoutZona {
  const larguraMax = zona.largura;
  let blocos = montarBlocos(textos, estilos, larguraMax, medir);

  const ordem: CampoZona[] = ['frase', 'nome', 'datas', 'rotulo'];
  let guarda = 0;
  while (alturaComDivisor(blocos, estilos) > zona.altura && guarda < 4000) {
    guarda += 1;
    let encolheu = false;
    for (const campo of ordem) {
      const alvo = blocos.find((bloco) => bloco.campo === campo);
      if (!alvo || alvo.ajustado.tamanho <= alvo.ajustado.estilo.minTamanho) continue;
      const novoTamanho = Math.max(alvo.ajustado.estilo.minTamanho, alvo.ajustado.tamanho - 2);
      const estilo = alvo.ajustado.estilo;
      const textoFinal = textoFinalCampo(campo, textos, estilo);
      alvo.ajustado.tamanho = novoTamanho;
      alvo.ajustado.fonte = fonteDe(estilo, novoTamanho);
      alvo.ajustado.espacoPx = estilo.espacoEm * novoTamanho;
      alvo.ajustado.entrelinhaPx = estilo.entrelinha * novoTamanho;
      alvo.ajustado.linhas = linhasPara(campo, textoFinal, estilo, novoTamanho, larguraMax, medir, novoTamanho <= estilo.minTamanho);
      alvo.ajustado.altura = alturaBloco(estilo, novoTamanho, alvo.ajustado.linhas.length);
      alvo.ajustado.largura = Math.max(
        ...alvo.ajustado.linhas.map((linha) => larguraLinha(linha, estilo, novoTamanho, medir)),
        0,
      );
      encolheu = true;
      break;
    }
    if (!encolheu) break;
  }

  // Posiciona de cima para baixo; o divisor entra entre nome e datas.
  const layout: BlocoLayout[] = [];
  let y = zona.y;
  let divisor: { y: number; altura: number } | null = null;
  for (const [indice, bloco] of blocos.entries()) {
    y += bloco.margemTopo;
    const a = bloco.ajustado;
    layout.push({
      campo: bloco.campo,
      estilo: a.estilo,
      tamanho: a.tamanho,
      linhas: a.linhas,
      espacoPx: a.espacoPx,
      fonte: a.fonte,
      altura: a.altura,
      largura: a.largura,
      y,
      entrelinhaPx: a.entrelinhaPx,
    });
    y += a.altura;
    const proximo = blocos[indice + 1];
    if (proximo?.campo === 'datas') {
      divisor = { y: y + estilos.divisorMargemTopo, altura: estilos.divisorAltura };
      y = divisor.y + estilos.divisorAltura + estilos.divisorMargemBase;
    }
  }

  const alturaTotal = y - zona.y;
  return {
    zona,
    blocos: layout,
    alturaTotal,
    cabe: alturaTotal <= zona.altura + 0.5 && layout.every((b) => b.largura <= zona.largura + 0.5),
    divisores: divisor,
    estourou: alturaTotal > zona.altura + 0.5,
  };
}
