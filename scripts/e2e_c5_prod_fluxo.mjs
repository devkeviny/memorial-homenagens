#!/usr/bin/env node
/**
 * E2E REAL de PRODUÇÃO do C5 (SPEC 007): conversa → vinheta real → cache local → volta offline.
 *
 * O agente de produção responde em ~35 s por turno (a resposta também é
 * narrada), então cada turno espera até 75 s. O objetivo é provar o ciclo C5
 * com o gateway e o audio-service REAIS, não os stubs.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const { chromium } = await import(
  '/opt/data/profiles/coder/home/.npm/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs'
);
const BASE = 'https://memorial-homenagens.vercel.app';
const outDir = join(process.cwd(), 'evidence', 'c5');
mkdirSync(outDir, { recursive: true });
const results = [];
const check = (n, ok, d) => {
  results.push({ name: n, ok: Boolean(ok), detail: d ?? null });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${n}${d ? ' — ' + JSON.stringify(d).slice(0, 300) : ''}`);
  try { writeFileSync(join(outDir, 'e2e_c5_prod_fluxo.json'), JSON.stringify({
    emAndamento: true, quando: new Date().toISOString(), base: BASE, resultados: results,
  }, null, 2)); } catch { /* best effort */ }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const txt = (p) => p.evaluate(() => document.body.innerText);
const CARD = /Confira os dados|Criar minha vinheta/i;

const browser = await chromium.launch({
  executablePath: '/opt/hermes/tools/chromium-1254/chrome-linux-arm64/chrome',
  headless: true,
  args: ['--no-sandbox'],
});
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const page = await ctx.newPage();
const errs = [];
const ruido = (t) => /Failed to load resource|ERR_|net::/i.test(t);
page.on('console', (m) => { if (m.type() === 'error' && !ruido(m.text())) errs.push(m.text().slice(0, 200)); });

/** Espera o agente terminar o turno: o texto estabiliza e some "processando…/gravando áudio…". */
async function esperarTurno(p, limiteMs = 200000) {
  const fim = Date.now() + limiteMs;
  let estavel = 0;
  let anterior = '';
  while (Date.now() < fim) {
    await sleep(3000);
    const t = await txt(p);
    if (CARD.test(t)) return 'card';
    const ocupado = /processando…|gravando áudio…|gerando/i.test(t);
    if (ocupado) { estavel = 0; anterior = t; continue; }
    if (t === anterior) estavel += 1; else { estavel = 0; anterior = t; }
    if (estavel >= 2) return 'respondeu';
  }
  return 'timeout';
}

async function enviarTexto(p, texto) {
  const campo = p.locator('input[aria-label="Mensagem"]').first();
  await campo.waitFor({ state: 'visible', timeout: 30000 });
  await campo.click();
  await campo.fill(texto);
  await p.waitForFunction(() => {
    const b = document.querySelector('button[aria-label="Enviar mensagem"]');
    return Boolean(b) && !b.disabled;
  }, null, { timeout: 15000 });
  await p.locator('button[aria-label="Enviar mensagem"]').first().click();
}

/** Clica na choice cujo rótulo casa com o regex; se não houver, envia texto. */
async function responder(p, rotulo, texto) {
  const escolhas = p.locator('[data-choice]');
  const n = await escolhas.count();
  for (let i = 0; i < n; i++) {
    const c = escolhas.nth(i);
    const label = (await c.textContent()) ?? '';
    if (rotulo.test(label)) { await c.click(); return 'clicou:' + label.trim(); }
  }
  await enviarTexto(p, texto);
  return 'enviou';
}

try {
  await page.goto(`${BASE}/#/chat`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-choice]', { state: 'visible', timeout: 60000 });
  const device = await page.evaluate(() => localStorage.getItem('memorial_device_v1'));
  const abertura = await txt(page);
  check('PROD 1: chat abre em produção, sem login, com device-id anônimo',
    Boolean(device) && !/\bentrar\b|\blogin\b|\bcadastro\b/i.test(abertura),
    { device: device?.slice(0, 13) + '…' });

  // Turno 1: "Criar a vinheta" → o agente pergunta o nome.
  await responder(page, /Criar a vinheta/i, 'Quero criar a vinheta');
  let etapa = await esperarTurno(page);
  await page.screenshot({ path: join(outDir, 'prod-c5-03-conversa.png') });
  const depoisTurno1 = await txt(page);
  check('PROD 6: agente real de produção responde à conversa',
    etapa !== 'timeout' && depoisTurno1.length > abertura.length + 80,
    { etapa, antes: abertura.length, depois: depoisTurno1.length });

  // Turnos até o card: o roteiro do atendimento é determinístico
  // (nome/datas → velório → mensagem → voz → card). Enviamos nessa ordem.
  const roteiro = [
    'O nome dela é Ana Souza, minha mãe, de Salvador. Ela nasceu em 01/01/1950 e faleceu em 01/01/2020.',
    'O velório será na Capela 1 às 8h e o sepultamento no Cemitério Parque às 9h.',
    'A mensagem: Saudades eternas, com todo nosso amor.',
    'Voz feminina, por favor.',
    'Sim, está correto. Pode seguir.',
  ];
  let cardOk = etapa === 'card';
  for (let i = 0; i < roteiro.length + 3 && !cardOk; i++) {
    const t = await txt(page);
    if (CARD.test(t)) { cardOk = true; break; }
    await responder(page, /^(feminina|masculina)$/i, roteiro[Math.min(i, roteiro.length - 1)]);
    etapa = await esperarTurno(page);
    cardOk = etapa === 'card' || CARD.test(await txt(page));
    await page.screenshot({ path: join(outDir, `prod-c5-04-turno-${i + 1}.png`) });
  }
  await page.screenshot({ path: join(outDir, 'prod-c5-04-card.png') });
  const temBotao = await page.getByRole('button', { name: /Criar minha vinheta/i }).count();
  check('PROD 7: card de confirmação aparece em produção', cardOk || temBotao > 0, { cardOk, temBotao });

  if (temBotao > 0) {
    await page.waitForFunction(() => {
      const el = [...document.querySelectorAll('button')].find((x) => /Criar minha vinheta/i.test(x.textContent ?? ''));
      return Boolean(el) && !el.disabled;
    }, null, { timeout: 60000 });
    const tg = Date.now();
    await page.getByRole('button', { name: /Criar minha vinheta/i }).first().click();
    const pronta = await page.waitForFunction(() => /Sua homenagem está pronta/i.test(document.body.innerText), null, { timeout: 300000 })
      .then(() => true).catch(() => false);
    const geracaoMs = Date.now() - tg;
    await page.screenshot({ path: join(outDir, 'prod-c5-05-vinheta.png') });
    const hist = await page.evaluate(() => JSON.parse(localStorage.getItem('memorial_device_history_v1') || '[]'));
    check('PROD 8: vinheta gerada de verdade em produção (áudio real)',
      pronta && hist.length >= 1 && Boolean(hist[0]?.artifact_url),
      { geracaoMs, job: hist[0] ? { job_id: hist[0].job_id, status: hist[0].status, artifact_url: hist[0].artifact_url } : null });

    if (pronta) {
      await page.getByRole('button', { name: /^Ouvir$/ }).first().click();
      let cache = { entries: 0 };
      for (let i = 0; i < 45; i++) {
        cache = await page.evaluate(async () => {
          const c = await caches.open('memorial-audio-v1');
          const keys = await c.keys();
          let bytes = 0;
          for (const k of keys) { const r = await c.match(k); if (r) bytes += (await r.blob()).size; }
          return { entries: keys.length, bytes };
        });
        if (cache.entries > 0) break;
        await sleep(500);
      }
      check('PROD 9: áudio real guardado na Cache API do navegador', cache.entries > 0 && cache.bytes > 10000, cache);

      // Fecha a aba e volta com a API bloqueada: replay sai do cache local.
      await page.close();
      const p2 = await ctx.newPage();
      p2.on('console', (m) => { if (m.type() === 'error' && !ruido(m.text())) errs.push(m.text().slice(0, 200)); });
      await p2.route('**/api/memorial/**', (r) => r.abort('connectionrefused'));
      await p2.goto(`${BASE}/#/historico`, { waitUntil: 'domcontentloaded' });
      await p2.waitForTimeout(6000);
      const t2 = await txt(p2);
      const ouv = p2.getByRole('button', { name: /Ouvir/i }).first();
      let replay = { ok: false };
      if (await ouv.count()) {
        const tr = Date.now();
        await ouv.click();
        replay = {
          ok: await p2.waitForFunction(() => /Pausar/i.test(document.body.innerText), null, { timeout: 25000 })
            .then(() => true).catch(() => false),
          ms: Date.now() - tr,
        };
      }
      const amostras = await p2.evaluate(async () => {
        const c = await caches.open('memorial-audio-v1');
        const keys = await c.keys();
        if (!keys.length) return null;
        const a = [];
        for (let i = 0; i < 5; i++) {
          const t = performance.now();
          const r = await c.match(keys[0]);
          await r.blob();
          a.push(Math.round(performance.now() - t));
        }
        a.sort((x, y) => x - y);
        return { p50: a[2], a };
      });
      await p2.screenshot({ path: join(outDir, 'prod-c5-06-replay.png') });
      check('PROD 10: volta com a API fora — histórico e replay do áudio pelo cache local',
        /Ana|Homenagem/i.test(t2) && replay.ok && Boolean(amostras) && amostras.p50 < 100,
        { replay, cache: amostras });
    }
  }
  check('PROD 11: zero erro de console', errs.length === 0, { errs: errs.slice(0, 3) });
  await browser.close();
  const pass = results.filter((r) => r.ok).length;
  console.log(`\n${pass}/${results.length} PASS`);
  writeFileSync(join(outDir, 'e2e_c5_prod_fluxo.json'), JSON.stringify({
    quando: new Date().toISOString(), base: BASE, device: device?.slice(0, 13) + '…',
    resultados: results, resumo: { pass, total: results.length },
  }, null, 2));
  process.exit(pass === results.length ? 0 : 1);
} catch (err) {
  console.error('ERRO:', err?.message ?? err);
  await page.screenshot({ path: join(outDir, 'prod-c5-erro.png') }).catch(() => {});
  writeFileSync(join(outDir, 'e2e_c5_prod_fluxo_falha.json'), JSON.stringify({
    quando: new Date().toISOString(), erro: String(err?.message ?? err), resultados: results,
    tela: await txt(page).catch(() => ''),
  }, null, 2));
  await browser.close();
  process.exit(1);
}
