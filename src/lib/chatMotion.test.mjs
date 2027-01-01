import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHAT_EASE, CHAT_MOTION, choiceDelaySeconds, msToSeconds } from './chatMotion.ts';

/** RF6 (SPEC 007, C4): tokens de movimento do chat — números puros. */

test('entrada do balão cabe no alvo do RF6 (150–250 ms) e anima só transform/opacity', () => {
  assert.ok(CHAT_MOTION.bubble.durationMs >= 150 && CHAT_MOTION.bubble.durationMs <= 250);
  assert.equal(CHAT_MOTION.bubble.durationMs, 200);
  assert.equal(CHAT_MOTION.bubble.offsetY, 10);
  assert.equal(CHAT_MOTION.bubble.scale, 0.98);
  assert.deepEqual(CHAT_EASE, [0.22, 1, 0.36, 1]);
  assert.equal(msToSeconds(200), 0.2);
});

test('choices: cascata curta com teto e press/hover sutis', () => {
  assert.equal(CHAT_MOTION.choice.durationMs, 160);
  assert.equal(CHAT_MOTION.choice.staggerMs, 35);
  assert.equal(CHAT_MOTION.choice.hoverLift, -1);
  assert.equal(CHAT_MOTION.choice.pressScale, 0.97);
  // cascata por posição, com teto na 3ª posição
  assert.equal(choiceDelaySeconds(0), 0);
  assert.equal(choiceDelaySeconds(1), 0.035);
  assert.equal(choiceDelaySeconds(2), 0.07);
  assert.equal(choiceDelaySeconds(3), 0.105);
  assert.equal(choiceDelaySeconds(8), 0.105, 'teto: lista grande não vira espera');
  assert.equal(choiceDelaySeconds(-2), 0, 'posição inválida não atrasa');
  // último botão de uma lista de 4 entra em < 300 ms no total
  const ultimo = choiceDelaySeconds(3) * 1000 + CHAT_MOTION.choice.durationMs;
  assert.ok(ultimo < 300, `entrada total de ${ultimo} ms dentro do orçamento`);
});

test('indicador: três pontos, ciclo de 1,2 s e onda de 150 ms', () => {
  assert.equal(CHAT_MOTION.indicator.dots, 3);
  assert.equal(CHAT_MOTION.indicator.cycleMs, 1200);
  assert.equal(CHAT_MOTION.indicator.staggerMs, 150);
  assert.ok(CHAT_MOTION.indicator.liftPx > 0 && CHAT_MOTION.indicator.liftPx <= 4, 'pulso discreto (só transform)');
});
