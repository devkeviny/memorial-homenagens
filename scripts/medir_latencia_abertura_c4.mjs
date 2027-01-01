#!/usr/bin/env node
/**
 * Medição de latência da ABERTURA do chat em PRODUÇÃO (SPEC 007 — R6/C4).
 * Alvo: p50 < 100 ms, p99 < 500 ms.
 *
 * Mede duas coisas por rodada (N=10, viewport 390×844, site real):
 *  A) `performance` do navegador: do `goto` (#/chat) até o balão da abertura
 *     + os botões de escolha estarem VISÍVEIS no DOM (RF1: abertura pronta do
 *     servidor, sem esperar LLM).
 *  B) tempo de resposta real de `POST /api/memorial/chat/greeting` (o servidor
 *     confirma a greeting) — fica de fora do alvo de abertura, mas entra no
 *     relatório como o custo de confirmação.
 */
import { writeFileSync } from 'node:fs';

const { chromium } = await import(
  '/opt/data/profiles/coder/home/.npm/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs'
);
const BASE = process.env.BASE_URL || 'https://memorial-homenagens.vercel.app';
const API = process.env.API_URL || 'https://memorial-api.kevinny.tech';
const N = Number(process.env.RUNS || 10);
const CHROMIUM = '/opt/hermes/tools/chromium-1254/chrome-linux-arm64/chrome';

const pct = (arr, p) => {
  const sorted = [...arr].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
};

const browser = await chromium.launch({ executablePath: CHROMIUM, headless: true, args: ['--no-sandbox'] });
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const page = await context.newPage();

const aberturas = [];
const greetings = [];
for (let i = 0; i < N; i++) {
  await page.goto(`${BASE}/#/chat`, { waitUntil: 'commit' });
  const t = Date.now();
  await page.waitForSelector('[data-choice]', { state: 'visible', timeout: 30000 });
  aberturas.push(Date.now() - t);
  await page.waitForTimeout(250);
}

// B) confirmação da greeting no servidor (POST), N medições independentes
for (let i = 0; i < N; i += 1) {
  // Sessão real (a rota de greeting exige o token da sessão, como o app faz).
  const sRes = await fetch(`${API}/api/memorial/sessions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  const sBody = await sRes.json().catch(() => ({}));
  const token = sBody?.session_token ?? sBody?.session?.session_token;
  if (!token) { greetings.push({ ms: 0, status: sRes.status }); continue; }
  const t = Date.now();
  const r = await fetch(`${API}/api/memorial/chat/greeting`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: '{}',
  });
  await r.arrayBuffer();
  greetings.push({ ms: Date.now() - t, status: r.status });
}

await browser.close();

const aberturaMs = aberturas;
const greetingMs = greetings.map(g => g.ms);
const relatorio = {
  medidoEm: new Date().toISOString(),
  alvo: { abertura_p50_ms: 100, abertura_p99_ms: 500 },
  rodadas: N,
  aberturaDomMs: { amostras: aberturaMs, p50: pct(aberturaMs, 50), p95: pct(aberturaMs, 95), p99: pct(aberturaMs, 99), max: Math.max(...aberturaMs), min: Math.min(...aberturaMs) },
  greetingApiMs: { amostras: greetingMs, p50: pct(greetingMs, 50), p95: pct(greetingMs, 95), p99: pct(greetingMs, 99), status: [...new Set(greetings.map(g => g.status))] },
  veredito: {
    p50_dentro_do_alvo: pct(aberturaMs, 50) < 100,
    p99_dentro_do_alvo: pct(aberturaMs, 99) < 500,
  },
};
console.log(JSON.stringify(relatorio, null, 2));
writeFileSync(process.argv[2] || 'latency_c4_prod.json', JSON.stringify(relatorio, null, 2));
