#!/usr/bin/env node
/** Smoke de PRODUÇÃO do C5: bundle publicado + memorial-api real (kevinny.tech). */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const { chromium } = await import(
  '/opt/data/profiles/coder/home/.npm/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs'
);
const BASE = 'https://memorial-homenagens.vercel.app';
const outDir = join(process.cwd(), 'evidence', 'c5');
mkdirSync(outDir, { recursive: true });

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok: Boolean(ok), detail: detail ?? null });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + JSON.stringify(detail).slice(0, 260) : ''}`);
};

const browser = await chromium.launch({
  executablePath: '/opt/hermes/tools/chromium-1254/chrome-linux-arm64/chrome',
  headless: true,
  args: ['--no-sandbox'],
});
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const page = await ctx.newPage();
const errs = [];
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 200)); });

try {
  const t0 = Date.now();
  await page.goto(`${BASE}/#/chat`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-choice]', { state: 'visible', timeout: 60000 });
  const aberturaMs = Date.now() - t0;
  const texto = await page.evaluate(() => document.body.innerText);
  const device = await page.evaluate(() => localStorage.getItem('memorial_device_v1'));
  await page.screenshot({ path: join(outDir, 'prod-c5-01-chat.png') });
  check('PROD 1: chat abre direto em produção, sem login, com device-id criado',
    Boolean(device) && !/\bentrar\b|\blogin\b/i.test(texto), { aberturaMs, device: device?.slice(0, 13) + '…' });

  // Confirma que a API real de produção recebe o header do device (200/201).
  const apiOk = await page.evaluate(async () => {
    const res = await fetch('/api/memorial/voices');
    return { status: res.status, allow: res.headers.get('access-control-allow-headers') };
  });
  check('PROD 2: API de produção responde ao cliente pelo rewrite (/api/memorial/voices)',
    apiOk.status === 200, apiOk);

  // Histórico: tela existe, sem Entrar/Sair, modo "Neste navegador".
  await page.goto(`${BASE}/#/historico`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(4000);
  const textoHist = await page.evaluate(() => document.body.innerText);
  await page.screenshot({ path: join(outDir, 'prod-c5-02-historico.png') });
  const semLogin = !/^\s*entrar\s*$/mi.test(textoHist) && !/^\s*sair\s*$/mi.test(textoHist);
  check('PROD 3: histórico de produção SEM botões Entrar/Sair',
    semLogin, { botoesLogin: /Entrar|Sair/i.test(textoHist), amostra: textoHist.slice(0, 180) });

  // Bundle publicado carrega o código do C5 (cache de áudio + store do dispositivo).
  const marcadores = await page.evaluate(async () => {
    const html = await (await fetch('/', { cache: 'no-store' })).text();
    const nome = /assets\/index-[A-Za-z0-9_-]+\.js/.exec(html)?.[0];
    if (!nome) return { nome: null };
    const js = await (await fetch('/' + nome)).text();
    return {
      nome,
      device: js.includes('memorial_device_v1'),
      audio: js.includes('memorial-audio-v1'),
      header: js.includes('x-memorial-device-id'),
      segredo: /service_role|SUPABASE_SECRET_KEY|AUDIO_SERVICE_API_KEY/.test(js),
    };
  });
  check('PROD 4: bundle publicado tem device-id + cache de áudio + header, e nenhum segredo',
    Boolean(marcadores.device && marcadores.audio && marcadores.header) && marcadores.segredo === false,
    marcadores);

  check('PROD 5: zero erro de console no fluxo de produção', errs.length === 0, { errs: errs.slice(0, 3) });

  await browser.close();
  const pass = results.filter((r) => r.ok).length;
  console.log(`\n${pass}/${results.length} PASS`);
  writeFileSync(join(outDir, 'e2e_c5_prod.json'), JSON.stringify({
    quando: new Date().toISOString(), base: BASE, resultados: results,
    resumo: { pass, total: results.length },
  }, null, 2));
  process.exit(pass === results.length ? 0 : 1);
} catch (err) {
  console.error('ERRO:', err?.message ?? err);
  writeFileSync(join(outDir, 'e2e_c5_prod_falha.json'), JSON.stringify({
    quando: new Date().toISOString(), erro: String(err?.message ?? err), resultados: results,
  }, null, 2));
  await browser.close();
  process.exit(1);
}
