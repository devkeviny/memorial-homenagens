import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coverPosPct, coverRect, clampZoom } from './cropMath.ts';

test('coverPosPct: offset 0 (centrado) = 50%', () => {
  assert.equal(coverPosPct(0, 1000, 500), 50);
});

test('coverPosPct: extremos do arrasto mapeiam 0% e 100%', () => {
  const desl = 1000 - 500;
  assert.equal(coverPosPct(desl / 2, 1000, 500), 0);
  assert.equal(coverPosPct(-desl / 2, 1000, 500), 100);
});

test('coverPosPct: roundtrip exato com coverRect (posX → dx → offset → posX)', () => {
  for (const posX of [0, 25, 50, 75, 100]) {
    const natural = 2000, box = { x: 0, y: 0, largura: 662, altura: 944 };
    const rect = coverRect(natural, 3000, box, { zoom: 1.3, posX, posY: 50 });
    // offset do modal: dx relativo ao centro do desenho
    const offset = rect.dx + (rect.width - box.largura) / 2;
    const volta = coverPosPct(offset, rect.width, box.largura);
    assert.ok(Math.abs(volta - posX) < 0.5, { posX, volta });
  }
});

test('coverPosPct: sem folga possível (zoom 1) → 50%', () => {
  assert.equal(coverPosPct(123, 500, 500), 50);
});
