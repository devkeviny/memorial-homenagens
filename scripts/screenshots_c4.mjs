#!/usr/bin/env node
/**
 * Evidência do RF6 (SPEC 007, ciclo C4) — animações do chat em 390×844.
 *
 * Sobe o servidor de VERDADE (dist-server) num banco temporário, serve o
 * dist/ com proxy /api (mesmo helper do C3) e fotografa:
 *   01-abertura-pronta.png     abertura do chat (RF1: balões do 1º paint sem fade)
 *   02-indicador-processando.png  bolha "processando…" com os 3 pontos em onda
 *   03-choices-em-cascata.png  choices entrando (120 ms após o paint)
 *   04-choices-assentados.png  choices assentados (> 300 ms)
 *   05-reduced-motion.png      mesma tela com prefers-reduced-motion: reduce
 * Mede também a latência da abertura (até o primeiro balão do chat visível)
 * e conta quadros por segundo com o chat aberto.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startStaticWithProxy } from './e2e_proxy_helper.mjs';

const { chromium } = await import(
  '/opt/data/profiles/coder/home/.npm/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs'
);

const WORKSPACE = process.cwd();
const API_PORT = 3411;
const WEB_PORT = 3011;
const dir = mkdtempSync(join(tmpdir(), 'mem-c4-shots-'));
const outDir = join(WORKSPACE, 'evidence', 'c4');
mkdirSync(outDir, { recursive: true });

const apiLog = [];
const api = spawn('node', ['dist-server/server/src/server.js'], {
  cwd: WORKSPACE,
  env: {
    ...process.env,
    MEMORIAL_DB_PATH: join(dir, 'state.db'),
    MEMORIAL_ARTIFACT_DIR: join(dir, 'artifacts'),
    PORT: String(API_PORT),
    NODE_ENV: 'development',
    AUDIO_SERVICE_ENABLED: 'false',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
api.stdout.on('data', (d) => apiLog.push(String(d)));
api.stderr.on('data', (d) => apiLog.push(String(d)));

const web = await startStaticWithProxy({ webRoot: join(WORKSPACE, 'dist'), apiPort: API_PORT, port: WEB_PORT });
const BASE = `http://127.0.0.1:${WEB_PORT}`;

let up = false;
for (let i = 0; i < 60 && !up; i++) {
  try {
    const h = await fetch(`http://127.0.0.1:${API_PORT}/healthz`);
    up = h.ok;
  } catch {}
  if (!up) await new Promise((r) => setTimeout(r, 250));
}
if (!up) {
  console.error('api não subiu:', apiLog.join('').slice(-800));
  process.exit(1);
}

const CHROMIUM = '/opt/hermes/tools/chromium-1254/chrome-linux-arm64/chrome';
const browser = await chromium.launch({ executablePath: CHROMIUM, headless: true, args: ['--no-sandbox'] });

async function abrirChat(opts) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    ...opts,
  });
  const page = await context.newPage();
  return { context, page };
}

const { context, page } = await abrirChat({ reducedMotion: 'no-preference' });
const tGoto = Date.now();
await page.goto(`${BASE}/#/chat`, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('[data-choices-for], [data-choice]', { timeout: 30000 });
const tAbertura = Date.now() - tGoto;
console.log('abertura: primeiro balão/choices visível em', tAbertura, 'ms');

await page.screenshot({ path: join(outDir, '01-abertura-pronta.png') });

// Indicador "processando…" — aparece quando o turno começa (escolha enviada).
const temChoices = await page.locator('[data-choice]').count();
console.log('choices no primeiro balão:', temChoices);
if (temChoices > 0) {
  // Segura a resposta do turno por 2,5 s só para fotografar o indicador
  // (sem atraso artificial a bolha some antes do screenshot), depois libera.
  await page.route('**/api/memorial/chat', async (route) => {
    await new Promise((r) => setTimeout(r, 2500));
    await route.continue();
  });
  await page.locator('[data-choice]').first().click();
  await page.waitForSelector('[data-typing-indicator="agent"]', { timeout: 15000 });
  const ind = page.locator('[data-typing-indicator="agent"]');
  await ind.scrollIntoViewIfNeeded().catch(() => {});
  await page.screenshot({ path: join(outDir, '02-indicador-processando.png') });
  await ind.screenshot({ path: join(outDir, '02b-indicador-detalhe.png') }).catch(() => {});
  console.log('indicador visível após clique em choice: ok');

  // espera a resposta do agente (liberada após os 2,5 s) para fotografar o balão assentado
  await page.waitForTimeout(4500);
  await page.screenshot({ path: join(outDir, '03-resposta-do-agente.png') });

  // choices do turno seguinte (em cascata: 120 ms após aparecerem)
  const novos = await page.locator('[data-choice]').count();
  if (novos > 0) {
    await page.waitForTimeout(120);
    await page.screenshot({ path: join(outDir, '04-choices-assentados.png') });
  }

  const fps = await page.evaluate(
    () =>
      new Promise((resolve) => {
        let frames = 0;
        const inicio = performance.now();
        const conta = () => {
          frames++;
          if (performance.now() - inicio < 1000) requestAnimationFrame(conta);
          else resolve(frames);
        };
        requestAnimationFrame(conta);
      }),
  );
  console.log('FPS com o chat aberto:', fps);
}
await context.close();

// Reduced motion: a tela não anima (o indicador nasce parado, sem onda)
const rm = await abrirChat({ reducedMotion: 'reduce' });
await rm.page.goto(`${BASE}/#/chat`, { waitUntil: 'domcontentloaded' });
await rm.page.waitForSelector('[data-choice]', { timeout: 30000 });
const animRm = await rm.page.evaluate(() => {
  const dot = document.querySelector('.chat-typing-dot');
  return dot ? getComputedStyle(dot).animationName : 'sem-dot'; // esperado: 'none' quando há indicador
});
console.log('reduced-motion → animation-name do ponto (se houver indicador):', animRm);
await rm.page.screenshot({ path: join(outDir, '05-reduced-motion.png') });
await rm.context.close();

await browser.close();
web.close();
api.kill();
console.log('screenshots em', outDir);
