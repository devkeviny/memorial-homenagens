#!/usr/bin/env node
/**
 * E2E REAL em PRODUÇÃO do C4 (SPEC 007 RF6) — 390×844, contra
 * https://memorial-homenagens.vercel.app (frontend) e
 * https://memorial-api.kevinny.tech (API).
 *
 * Prova, no ar:
 *  1. Abertura pronta (RF1) com balão + choices visíveis no 1º paint.
 *  2. Clique em um choice → bolha "processando…" com os 3 pontos em onda
 *     (animação CSS rodando no compositor).
 *  3. Resposta do agente entra animada e assenta.
 *  4. prefers-reduced-motion: reduce desliga a onda (animation-name: none).
 *  5. O viewport não tem overflow horizontal (380/390 px).
 * Salva screenshots em evidence/c4/prod-*.png e relatório JSON.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const { chromium } = await import(
  '/opt/data/profiles/coder/home/.npm/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs'
);
const BASE = process.env.BASE_URL || 'https://memorial-homenagens.vercel.app';
const OUT = process.env.OUT_DIR || join(process.cwd(), 'evidence', 'c4');
const CHROMIUM = '/opt/hermes/tools/chromium-1254/chrome-linux-arm64/chrome';
mkdirSync(OUT, { recursive: true });

const resultado = { base: BASE, quando: new Date().toISOString(), passos: {}, erros: [] };
const check = (nome, ok, detalhe) => {
  resultado.passos[nome] = { ok, ...detalhe };
  if (!ok) resultado.erros.push(nome);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${nome}`, detalhe ? JSON.stringify(detalhe) : '');
};

const browser = await chromium.launch({ executablePath: CHROMIUM, headless: true, args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, reducedMotion: 'no-preference' });
const page = await ctx.newPage();
const consoleErrors = [];
page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200)); });

// 1) abertura
const t0 = Date.now();
await page.goto(`${BASE}/#/chat`, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('[data-choice]', { state: 'visible', timeout: 30000 });
const aberturaMs = Date.now() - t0;
await page.screenshot({ path: join(OUT, 'prod-01-abertura.png') });
const choices = await page.locator('[data-choice]').count();
const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
check('abertura_pronta', choices >= 4, { choices, aberturaMs, overflowPx: overflow });

// 2) clique em um choice → indicador
await page.route('**/api/memorial/chat', async route => { await new Promise(r => setTimeout(r, 2500)); await route.continue(); });
await page.locator('[data-choice]').first().click();
await page.waitForSelector('[data-typing-indicator="agent"]', { timeout: 20000 });
const anim = await page.evaluate(() => {
  const dot = document.querySelector('.chat-typing-dot');
  const bubble = document.querySelector('[data-typing-bubble]');
  if (!dot) return { dot: null };
  const cs = getComputedStyle(dot);
  return {
    animationName: cs.animationName,
    animationDuration: cs.animationDuration,
    dotCount: document.querySelectorAll('[data-typing-dots] .chat-typing-dot').length,
    bubbleAnimation: bubble ? getComputedStyle(bubble).animationName : null,
    ariaLabel: document.querySelector('[data-typing-indicator] [role="status"]')?.getAttribute('aria-label') ?? null,
  };
});
await page.screenshot({ path: join(OUT, 'prod-02-indicador.png') });
check('indicador_animado', anim.animationName === 'chat-typing-dot' && anim.dotCount === 3, anim);

// 3) resposta do agente
await page.waitForTimeout(4000);
const msgs = await page.locator('[data-typing-indicator]').count();
await page.screenshot({ path: join(OUT, 'prod-03-resposta.png') });
const fala = await page.evaluate(() => document.body.innerText.length);
check('resposta_do_agente', fala > 200, { textoNaTela: fala, indicadorAindaVisivel: msgs });

// 4) reduced motion
const ctxRm = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
const pR = await ctxRm.newPage();
await pR.goto(`${BASE}/#/chat`, { waitUntil: 'domcontentloaded' });
await pR.waitForSelector('[data-choice]', { state: 'visible', timeout: 30000 });
await pR.route('**/api/memorial/chat', async route => { await new Promise(r => setTimeout(r, 2000)); await route.continue(); });
await pR.locator('[data-choice]').first().click();
await pR.waitForSelector('[data-typing-indicator="agent"]', { timeout: 20000 });
const animRm = await pR.evaluate(() => {
  const dot = document.querySelector('.chat-typing-dot');
  if (!dot) return { dot: null };
  const cs = getComputedStyle(dot);
  return { animationName: cs.animationName };
});
await pR.screenshot({ path: join(OUT, 'prod-04-reduced-motion.png') });
check('reduced_motion_desliga', animRm.animationName === 'none', animRm);
await ctxRm.close();

check('sem_overflow_horizontal', overflow <= 0, { overflowPx: overflow });
check('sem_erros_de_console', consoleErrors.length === 0, { erros: consoleErrors.slice(0, 5) });

resultado.ok = resultado.erros.length === 0;
await browser.close();
writeFileSync(join(OUT, 'e2e_prod_resultado.json'), JSON.stringify(resultado, null, 2));
console.log(resultado.ok ? 'E2E PROD VERDE' : `E2E PROD FALHOU: ${resultado.erros.join(', ')}`);
process.exit(resultado.ok ? 0 : 1);
