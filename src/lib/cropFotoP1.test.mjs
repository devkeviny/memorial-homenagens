import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  ZOOM_MIN,
  ZOOM_MAX,
  aspectSeguro,
  caixaAspect,
  clampOffset,
  clampZoom,
  coverDisplaySize,
  coverFraction,
  coverRect,
  cropOutputSize,
  frameBorderRadius,
  frameBoxSize,
} from './cropMath.ts';

/**
 * SPEC 008 p1 (queixa do Kevinny, 02/01/2027): "o espaço onde vai a foto deve
 * fazer com que sempre a foto preencha o espaço, sem folga".
 *
 * Cobre: preview em zoom 1 cobre 100% da moldura (foto retrato E paisagem),
 * zoom mínimo 1, clamp do arrasto, proporção/forma/raio vindo do template e
 * export na proporção da caixa.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');
const read = (rel) => readFile(path.resolve(repoRoot, rel), 'utf8');

/** Caixas reais dos 6 templates (specs/008 / src/data/vinhetaTemplates.json). */
const CAIXAS = {
  estilo1: { largura: 662, altura: 944, forma: 'oval', raio: '50%' },
  estilo2: { largura: 1080, altura: 1920, forma: 'foto inteira (canvas todo, gradiente escuro na base)', raio: '0' },
  estilo3: { largura: 650, altura: 970, forma: 'retângulo arredondado', raio: '56px' },
  estilo4: { largura: 567, altura: 756, forma: 'oval', raio: '50%' },
  estilo5: { largura: 1080, altura: 1190, forma: 'máscara suave irregular (nuvem) no topo', raio: '0' },
  estilo6: { largura: 856, altura: 1237, forma: 'máscara suave irregular lateral (foto à esquerda)', raio: '0' },
};

const FOTOS = {
  retrato: [600, 750],
  retratoAlto: [900, 1600],
  paisagem: [1600, 900],
  quadrada: [1000, 1000],
  pequena: [200, 150],
};

test('zoom mínimo é 1 (só aproxima; nunca encolhe abaixo da cobertura)', async () => {
  assert.equal(ZOOM_MIN, 1);
  assert.equal(clampZoom(0.6), 1);
  assert.equal(clampZoom(0), 1);
  assert.equal(clampZoom(-2), 1);
  assert.equal(clampZoom(1), 1);
  assert.equal(clampZoom(1.5), 1.5);
  assert.equal(clampZoom(99), ZOOM_MAX);
  const modal = await await_modal();
  assert.match(modal, /min=\{ZOOM_MIN\}/, 'slider usa ZOOM_MIN');
  assert.equal(modal.includes('min="0.6"'), false, 'slider não pode voltar a 0.6');
  assert.equal(/prev \* factor,\s*0\.8/.test(modal), false, 'pinça não pode voltar a 0.8');
});

function await_modal() {
  return readFile(path.resolve(repoRoot, 'src/components/ImageTouchModal.tsx'), 'utf8');
}

test('preview em zoom 1 cobre 100% da moldura — foto retrato e paisagem, em todas as caixas', () => {
  for (const [nomeCaixa, caixa] of Object.entries(CAIXAS)) {
    const box = frameBoxSize(caixaAspect(caixa));
    for (const [nomeFoto, [nw, nh]] of Object.entries(FOTOS)) {
      const d = coverDisplaySize(nw, nh, box.width, box.height, 1);
      assert.ok(d.width >= box.width - 1e-6 && d.height >= box.height - 1e-6,
        `${nomeFoto} ${nw}×${nh} não cobre a moldura ${nomeCaixa} (${d.width}×${d.height} < ${box.width}×${box.height})`);
      assert.ok(coverFraction(d.width, d.height, box.width, box.height) >= 0.999999,
        `${nomeFoto} deixou folga em ${nomeCaixa}`);
    }
  }
});

test('preview em zoom 1 cobre 100% da moldura — caixa quadrada (avatar/chat) também', () => {
  for (const [nw, nh] of Object.values(FOTOS)) {
    const d = coverDisplaySize(nw, nh, 280, 280, 1);
    assert.ok(coverFraction(d.width, d.height, 280, 280) >= 0.999999, `${nw}×${nh} deixou folga no quadrado`);
  }
});

test('preview em cover: o modal nunca usa objectFit contain nem maxHeight/maxWidth 100%', async () => {
  const modal = await await_modal();
  assert.equal(modal.includes("objectFit: 'contain'"), false, 'preview voltou para contain');
  assert.equal(/maxHeight:\s*'100%'/.test(modal), false, 'preview voltou a se limitar à moldura (contain)');
  assert.equal(/maxWidth:\s*'100%'/.test(modal), false, 'preview voltou a se limitar à moldura (contain)');
  assert.ok(modal.includes('coverDisplaySize('), 'preview usa a matemática de cover');
});

test('clamp do arrasto: bordas nunca entram na moldura em nenhum zoom', () => {
  const caixa = CAIXAS.estilo1;
  const box = frameBoxSize(caixaAspect(caixa));
  for (const [nw, nh] of Object.values(FOTOS)) {
    for (const zoom of [1, 1.2, 1.5, 2, 3]) {
      const d = coverDisplaySize(nw, nh, box.width, box.height, zoom);
      // Puxões exagerados: a imagem não pode sair do lugar além da sobra.
      const c = clampOffset(99999, -99999, d.width, d.height, box.width, box.height);
      assert.ok(Math.abs(c.x) <= (d.width - box.width) / 2 + 1e-9);
      assert.ok(Math.abs(c.y) <= (d.height - box.height) / 2 + 1e-9);
      // Em zoom 1 a sobra é zero (ou quase) no eixo mais apertado.
      if (zoom === 1) {
        const sobraMin = Math.min(d.width - box.width, d.height - box.height);
        assert.ok(sobraMin < 1e-6, 'em zoom 1 a foto encosta na moldura no eixo mais apertado');
      }
      // Offset dentro do clamp não muda.
      const dentro = clampOffset(c.x, c.y, d.width, d.height, box.width, box.height);
      assert.deepEqual(dentro, c);
    }
  }
});

test('clamp do arrasto: zoom 1 em caixa larga (estilo5) trava o eixo horizontal', () => {
  const box = frameBoxSize(caixaAspect(CAIXAS.estilo5)); // 1080×1190
  const d = coverDisplaySize(600, 750, box.width, box.height, 1);
  const c = clampOffset(200, 0, d.width, d.height, box.width, box.height);
  assert.equal(c.x, 0, 'sem sobra horizontal no zoom 1');
  assert.ok(c.y <= (d.height - box.height) / 2 + 1e-9);
});

test('coverRect: mesma matemática do render — cobre sempre a caixa em zoom 1', () => {
  const template = { largura: 662, altura: 944 };
  for (const [nw, nh] of Object.values(FOTOS)) {
    for (const posX of [0, 25, 50, 75, 100]) {
      for (const posY of [0, 50, 100]) {
        const r = coverRect(nw, nh, { x: 209, y: 251, ...template }, { zoom: 1, posX, posY });
        assert.ok(r.cobre, `${nw}×${nh} pos ${posX}/${posY} deixou folga`);
        assert.ok(r.cobertura >= 0.999999);
        assert.ok(r.dx <= 209 + 1e-6 && r.dy <= 251 + 1e-6, 'borda esquerda/topo dentro da caixa');
        assert.ok(r.dx + r.width >= 209 + template.largura - 1e-6, 'borda direita cobre');
        assert.ok(r.dy + r.height >= 251 + template.altura - 1e-6, 'borda inferior cobre');
      }
    }
  }
});

test('coverRect: zoom < 1 é clampado para 1 (não abre folga)', () => {
  const r = coverRect(1600, 900, { x: 0, y: 0, largura: 1080, altura: 1920 }, { zoom: 0.6, posX: 50, posY: 50 });
  assert.ok(r.cobre, 'zoom 0.6 não pode abrir folga');
  const r1 = coverRect(1600, 900, { x: 0, y: 0, largura: 1080, altura: 1920 }, { zoom: 1, posX: 50, posY: 50 });
  assert.equal(r.width, r1.width);
  assert.equal(r.height, r1.height);
});

test('coverRect: zoom > 1 aproxima dentro da caixa (sem vazar)', () => {
  const caixa = { x: 215, y: 487, largura: 650, altura: 970 };
  const r = coverRect(600, 750, caixa, { zoom: 2, posX: 50, posY: 50 });
  assert.ok(r.cobre);
  const base = coverRect(600, 750, caixa, { zoom: 1, posX: 50, posY: 50 });
  assert.ok(Math.abs(r.width - base.width * 2) < 1e-6);
  assert.ok(r.dx <= caixa.x + 1e-6 && r.dy <= caixa.y + 1e-6);
});

test('aspectRatio vem da caixa real do template (6 caixas, nenhuma quadrada fixa)', async () => {
  for (const [nome, caixa] of Object.entries(CAIXAS)) {
    const ar = caixaAspect(caixa);
    assert.ok(ar > 0 && ar < 1, `${nome} é retrato (largura/altura < 1)`);
    assert.equal(aspectSeguro(ar), ar);
    const box = frameBoxSize(ar);
    // Proporção exata: largura/altura da moldura == proporção da caixa.
    assert.ok(Math.abs(box.width / box.height - ar) < 1e-9, `${nome}: moldura fora de proporção`);
    assert.ok(box.width <= 280 + 1e-9 && box.height <= 320 + 1e-9, `${nome}: moldura maior que o viewport`);
  }
  const screen = await read('src/screens/TemplatesArtesScreen.tsx');
  assert.ok(screen.includes('aspectRatio={template.foto.largura / template.foto.altura}'));
  assert.ok(screen.includes('frameShape={template.foto}'));
});

test('moldura com a forma/raio reais: oval nos estilos 1 e 4, raio 56px no 3, retângulo nos demais', () => {
  const b1 = frameBoxSize(caixaAspect(CAIXAS.estilo1));
  assert.equal(frameBorderRadius(CAIXAS.estilo1, b1.width), '50%');
  const b4 = frameBoxSize(caixaAspect(CAIXAS.estilo4));
  assert.equal(frameBorderRadius(CAIXAS.estilo4, b4.width), '50%');
  const b3 = frameBoxSize(caixaAspect(CAIXAS.estilo3));
  const raio3 = frameBorderRadius(CAIXAS.estilo3, b3.width);
  assert.match(raio3, /^\d+(\.\d+)?px$/);
  assert.ok(Math.abs(parseFloat(raio3) - 56 * (b3.width / 650)) < 0.01, 'raio 56px proporcional à caixa exibida');
  for (const nome of ['estilo2', 'estilo5', 'estilo6']) {
    const b = frameBoxSize(caixaAspect(CAIXAS[nome]));
    assert.equal(frameBorderRadius(CAIXAS[nome], b.width), '0px', `${nome} é retângulo`);
  }
  // Sem caixa (avatar/chat) cai no raio padrão da UI.
  assert.equal(frameBorderRadius(null, 280), '12px');
});

test('export na proporção da caixa do template (não mais quadrado 800×800)', async () => {
  const esperado = {
    estilo1: [800, 1141],
    estilo2: [800, 1422],
    estilo3: [800, 1194],
    estilo4: [800, 1067],
    estilo5: [800, 881],
    estilo6: [800, 1156],
  };
  for (const [nome, [w, h]] of Object.entries(esperado)) {
    const out = cropOutputSize(caixaAspect(CAIXAS[nome]));
    assert.equal(out.width, w, `${nome} largura do export`);
    assert.equal(out.height, h, `${nome} altura do export`);
    assert.ok(Math.abs(out.width / out.height - caixaAspect(CAIXAS[nome])) < 0.002, `${nome} export fora de proporção`);
  }
  const modal = await await_modal();
  assert.ok(modal.includes('cropOutputSize(ratio)'), 'export usa cropOutputSize (proporção da caixa)');
  assert.equal(modal.includes('Math.round(800 / aspectRatio)'), false, 'fórmula antiga quadrada removida');
});

test('aspectSeguro: nunca 0, NaN ou negativo', () => {
  assert.equal(aspectSeguro(0), 1);
  assert.equal(aspectSeguro(NaN), 1);
  assert.equal(aspectSeguro(-3), 1);
  assert.equal(aspectSeguro(Infinity), 1);
  assert.equal(aspectSeguro(0.7), 0.7);
  assert.deepEqual(cropOutputSize(0), { width: 800, height: 800 });
});

test('render continua em cover pela MESMA matemática (coverRect) — proteção sem recorte duplo', async () => {
  const render = await read('src/lib/vinhetaRender.ts');
  assert.ok(render.includes("import { coverRect } from './cropMath'"));
  assert.ok(render.includes('coverRect(larguraNatural, alturaNatural, { x, y, largura, altura }, framing)'));
  // Caixa do template intacta (arte fechada).
  const json = JSON.parse(await read('src/data/vinhetaTemplates.json'));
  const porId = Object.fromEntries(json.templates.map((t) => [t.id, t.foto]));
  assert.deepEqual([porId['estilo1-classico-dourado'].largura, porId['estilo1-classico-dourado'].altura], [662, 944]);
  assert.equal(porId['estilo1-classico-dourado'].forma, 'oval');
  assert.deepEqual([porId['estilo2-foto-inteira-pb'].largura, porId['estilo2-foto-inteira-pb'].altura], [1080, 1920]);
  assert.deepEqual([porId['estilo3-luto-moderno'].largura, porId['estilo3-luto-moderno'].altura], [650, 970]);
  assert.equal(porId['estilo3-luto-moderno'].raio, '56px');
  assert.deepEqual([porId['estilo4-nota-de-pesar-preto'].largura, porId['estilo4-nota-de-pesar-preto'].altura], [567, 756]);
  assert.deepEqual([porId['estilo5-nuvem-suave'].largura, porId['estilo5-nuvem-suave'].altura], [1080, 1190]);
  assert.deepEqual([porId['estilo6-lirio-lateral'].largura, porId['estilo6-lirio-lateral'].altura], [856, 1237]);
});
