import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { coverDrawSize, coverFraction } from './cropMath.ts';

/**
 * B1 / P1-9 da re-auditoria: o recorte da foto tem de sair em "cover".
 * Antes: paisagem 1600×900 → conteúdo 784×440 num canvas 800×800 (faixas);
 * retrato 900×1200 → 588×784. Agora: cobre o quadro inteiro.
 */

const OUT = 800; // canvas do recorte 1:1 (aspectRatio = 1)

test('cover: paisagem 1600×900 preenche o canvas 800×800 sem faixas', () => {
  const { drawW, drawH, baseScale } = coverDrawSize(1600, 900, OUT, OUT);
  assert.equal(Math.round(baseScale * 1000) / 1000, 0.889, 'baseScale = max(800/1600, 800/900)');
  assert.ok(drawW >= OUT && drawH >= OUT, `desenho ${drawW}×${drawH} precisa cobrir ${OUT}×${OUT}`);
  assert.equal(Math.round((drawW / drawH) * 1000) / 1000, Math.round((1600 / 900) * 1000) / 1000, 'proporção original preservada');
  assert.equal(coverFraction(drawW, drawH, OUT, OUT), 1, 'cobertura de 100% do canvas');
});

test('cover: retrato 900×1200 preenche o canvas 800×800 sem faixas', () => {
  const { drawW, drawH, baseScale } = coverDrawSize(900, 1200, OUT, OUT);
  assert.equal(Math.round(baseScale * 1000) / 1000, 0.889);
  assert.ok(drawW >= OUT && drawH >= OUT, `desenho ${drawW}×${drawH} precisa cobrir ${OUT}×${OUT}`);
  assert.equal(coverFraction(drawW, drawH, OUT, OUT), 1);
  assert.ok(drawH > drawW, 'retrato continua mais alto que largo');
});

test('cover: quadrada e foto pequena (upscale) também cobrem tudo', () => {
  for (const [nw, nh] of [[1000, 1000], [400, 300], [640, 480], [300, 1200]]) {
    const { drawW, drawH } = coverDrawSize(nw, nh, OUT, OUT);
    assert.ok(coverFraction(drawW, drawH, OUT, OUT) >= 0.99, `${nw}×${nh} cobriu menos que 99%`);
  }
  const tiny = coverDrawSize(200, 100, OUT, OUT);
  assert.ok(tiny.baseScale > 1, 'foto pequena é ampliada em vez de virar faixa');
});

test('cover: o cálculo antigo (contain) reprovaria — é o bug que a auditoria mediu', () => {
  // Reprodução do bug: img.width/height já vinham em "contain" (caixa 280×280).
  const box = 280;
  const containW = 280; // 1600×900 em contain dentro de 280×280
  const containH = Math.round((900 / 1600) * box);
  const ratio = OUT / box;
  const oldDrawW = containW * ratio;
  const oldDrawH = containH * ratio;
  assert.ok(coverFraction(oldDrawW, oldDrawH, OUT, OUT) < 0.99, 'o cálculo antigo deixava faixas (documenta o bug)');
  // E o novo cobre:
  const fixed = coverDrawSize(1600, 900, OUT, OUT);
  assert.ok(coverFraction(fixed.drawW, fixed.drawH, OUT, OUT) >= 0.99);
});

test('cover: pixels reais — área não-fundo cobre ≥99% do canvas 800×800 (PIL)', () => {
  const cases = [[1600, 900], [900, 1200], [1000, 1000]];
  const script = `
import sys, json
from PIL import Image

out = 800
results = []
for nw, nh, drawW, drawH in json.loads(sys.argv[1]):
    src = Image.new("RGB", (nw, nh), (190, 40, 60))
    canvas = Image.new("RGB", (out, out), (12, 12, 15))  # #0C0C0F, igual ao modal
    resized = src.resize((max(1, round(drawW)), max(1, round(drawH))), Image.LANCZOS)
    canvas.paste(resized, ((out - resized.width) // 2, (out - resized.height) // 2))
    pixels = list(canvas.getdata())
    covered = sum(1 for r, g, b in pixels if (r, g, b) != (12, 12, 15))
    results.append({"source": f"{nw}x{nh}", "draw": f"{round(drawW)}x{round(drawH)}", "coverage": covered / len(pixels)})
print(json.dumps(results))
`;
  const payload = cases.map(([nw, nh]) => {
    const { drawW, drawH } = coverDrawSize(nw, nh, OUT, OUT);
    return [nw, nh, drawW, drawH];
  });
  const raw = execFileSync('python3', ['-c', script, JSON.stringify(payload)], { encoding: 'utf8' });
  const results = JSON.parse(raw);
  for (const entry of results) {
    assert.ok(entry.coverage >= 0.99, `${entry.source} (desenho ${entry.draw}) cobriu ${Math.round(entry.coverage * 100)}% do canvas`);
  }
  assert.equal(results.length, cases.length);
});
