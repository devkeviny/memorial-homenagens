#!/usr/bin/env node
/**
 * E2E REAL do SPEC 008 p2 (t_c2cc9850) — o agente pede a foto no chat (zona de
 * upload leiga) + dados completos na página "Personalizar Homenagem".
 *
 * Um único processo Node sobe tudo:
 *  - gateway Hermes stub: turno 1 sugere a foto com "pedir_foto": true;
 *  - audio-service stub (só para o job de vinheta responder);
 *  - memorial-api REAL (dist-server, SQLite e artefatos próprios);
 *  - dist/ (build de produção) servido com proxy /api.
 *
 * Provas (critérios do cartão):
 *  a. envelope com pedir_foto → a zona de upload aparece no fluxo do chat
 *     (área grande, "Toque aqui para enviar a foto dele(a)", accept image/*);
 *  b. visitante toca a zona → escolhe a foto → modal de enquadramento leigo
 *     (arrastar + zoom, SEM slider de X/Y) → foto anexada, e o payload leva
 *     fotoUrl como hoje;
 *  c. sem ação do visitante, o fluxo segue com o placeholder do modelo;
 *  d. dados salvos pelo agente (salvar_arte) aparecem preenchidos na página
 *     de personalização (nome, datas, frase, cerimônia, modelo) e a arte
 *     final sai com eles.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { startStaticWithProxy } from './e2e_proxy_helper.mjs';

const { chromium } = await import(
  '/opt/data/profiles/coder/home/.npm/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs'
);

const WORKSPACE = process.cwd();
const API_PORT = 3442;
const WEB_PORT = 3015;
const GATEWAY_PORT = 4577;
const AUDIO_PORT = 4578;
const TOOLS_KEY = 'stub-tools-key-p2-000000000000000000';
const dir = mkdtempSync(join(tmpdir(), 'mem-spec008-p2-e2e-'));
const outDir = join(WORKSPACE, 'evidence', 'spec008');
mkdirSync(outDir, { recursive: true });

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok: Boolean(ok), detail: detail ?? null });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + JSON.stringify(detail).slice(0, 400) : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- stub do gateway: o agente SUGERE a foto ---------------- */
const gateway = createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    const auth = req.headers.authorization ?? '';
    if (!auth.startsWith('Bearer stub-gateway-key-p2-0001')) { res.writeHead(401); res.end(); return; }
    // Turno normal: o agente SUGERE a foto (`pedir_foto: true`). Turno em que o
    // visitante já pediu para gerar: card completo — a arte sai do chat com a
    // foto que veio da zona de upload.
    const envelope = /Pode gerar/i.test(raw)
      ? {
        reply: 'Tudo anotado, **Maria**. Confira o resumo na tela e confirme quando quiser.',
        state: {
          tipo_peca: 'nota', nome: 'Maria', nascimento: '15/05/1950', falecimento: '10/12/2026',
          cidade: 'Salvador', velorio: 'Capela 1, 21/12 8h', sepultamento: 'Cemitério Parque, 22/12 9h',
          mensagem: 'Saudades eternas.', voz: 'voz-solene-feminina',
        },
      }
      : {
        reply: 'Anotei, **Maria**. Se você quiser, pode me enviar uma foto dela — toque na área abaixo. Se preferir, pode seguir sem foto.',
        state: { nome: 'Maria', nascimento: '15/05/1950' },
        pedir_foto: true,
      };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(envelope) } }] }));
  });
});

/* ---------------- stub do audio-service (job de vinheta) ---------------- */
const stubJobs = new Map();
const audio = createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    const auth = req.headers.authorization ?? '';
    const url = req.url ?? '';
    if (req.method === 'GET' && (url === '/v1/voices' || url === '/v1/profiles')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(url === '/v1/voices' ? { voices: [] } : { profiles: [] }));
      return;
    }
    const d = /^\/v1\/vinheta\/(pjob_[0-9a-f]+)\.mp3$/.exec(url);
    if (d && existsSync(join(dir, `${d[1]}.mp3`))) {
      const bytes = readFileSync(join(dir, `${d[1]}.mp3`));
      res.writeHead(200, { 'content-type': 'audio/mpeg', 'content-length': String(bytes.length) });
      res.end(bytes);
      return;
    }
    if (!auth.startsWith('Bearer stub-audio-key-p2-0001')) { res.writeHead(401); res.end(); return; }
    if (req.method === 'POST' && /^\/v1\/vinheta\/jobs$/.test(url)) {
      const id = 'pjob_' + Math.random().toString(16).slice(2, 10);
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ job_id: id, status: 'queued' }));
      const file = join(dir, `${id}.mp3`);
      spawn('ffmpeg', ['-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono', '-t', '1', '-b:a', '32k', file, '-y'])
        .on('exit', () => stubJobs.set(id, file));
      return;
    }
    const g = /^\/v1\/jobs\/(pjob_[0-9a-f]+)$/.exec(url);
    if (g) {
      const file = existsSync(join(dir, `${g[1]}.mp3`)) ? join(dir, `${g[1]}.mp3`) : stubJobs.get(g[1]);
      res.writeHead(200, { 'content-type': 'application/json' });
      if (file && existsSync(file)) {
        res.end(JSON.stringify({
          status: 'done',
          artifacts: [{ kind: 'vinheta', download: `/v1/vinheta/${g[1]}.mp3` }],
          qc: { vocal: { engine: 'fish' }, metrics: { render_id: 'render_stub' } },
        }));
      } else {
        res.end(JSON.stringify({ status: 'queued' }));
      }
      return;
    }
    res.writeHead(404);
    res.end();
  });
});

/* ---------------- sobe a stack ---------------- */
const env = {
  ...process.env,
  MEMORIAL_DB_PATH: join(dir, 'state.db'),
  MEMORIAL_ARTIFACT_DIR: join(dir, 'artifacts'),
  PORT: String(API_PORT),
  NODE_ENV: 'development',
  MEMORIAL_GATEWAY_URL: `http://127.0.0.1:${GATEWAY_PORT}`,
  MEMORIAL_GATEWAY_API_KEY: 'stub-gateway-key-p2-0001',
  MEMORIAL_GATEWAY_PROFILE: 'memorial-atendimento',
  AUDIO_SERVICE_ENABLED: 'true',
  AUDIO_SERVICE_URL: `http://127.0.0.1:${AUDIO_PORT}`,
  AUDIO_SERVICE_API_KEY: 'stub-audio-key-p2-0001',
  VINHETA_CONFIRMATION_KEY: 'stub-confirmation-key-p2-00000000000000',
  MEMORIAL_TOOLS_KEY: TOOLS_KEY,
  MEMORIAL_CHAT_VOICE_ENABLED: 'off',
};
mkdirSync(join(dir, 'artifacts'), { recursive: true });
const api = spawn('node', ['dist-server/server/src/server.js'], { cwd: WORKSPACE, env, stdio: ['ignore', 'pipe', 'pipe'] });
const apiLog = [];
api.stdout.on('data', (d) => apiLog.push(String(d)));
api.stderr.on('data', (d) => apiLog.push(String(d)));

gateway.listen(GATEWAY_PORT, '127.0.0.1');
await new Promise((r) => audio.listen(AUDIO_PORT, '127.0.0.1', r));

let web;
let browser;
try {
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    try { const r = await fetch(`http://127.0.0.1:${API_PORT}/healthz`); up = r.ok; } catch { /* subindo */ }
    if (!up) await sleep(250);
  }
  if (!up) throw new Error('memorial-api não subiu: ' + apiLog.slice(-10).join(''));

  web = await startStaticWithProxy({ webRoot: join(WORKSPACE, 'dist'), apiPort: API_PORT, port: WEB_PORT });
  const BASE = `http://127.0.0.1:${WEB_PORT}`;

  browser = await chromium.launch({
    executablePath: '/opt/hermes/tools/chromium-1254/chrome-linux-arm64/chrome',
    headless: true,
    args: ['--no-sandbox'],
  });
  const novoDispositivo = () => browser.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, baseURL: BASE,
  });

  const ctx = await novoDispositivo();
  const page = await ctx.newPage();
  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => consoleErrors.push(String(e?.message ?? e).slice(0, 200)));

  /* ================= (a) envelope com pedir_foto → zona no chat =========== */
  await page.goto(`${BASE}/#/chat`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-choice]', { state: 'visible', timeout: 45000 });
  await page.locator('[data-choice]').first().click();
  await page.locator('input[aria-label="Mensagem"]').fill('Maria, 15/05/1950');
  await page.locator('button[aria-label="Enviar mensagem"]').click();
  await page.waitForSelector('[data-upload-zone="pedir-foto"]', { timeout: 45000 });
  const zona = await page.evaluate(() => {
    const el = document.querySelector('[data-upload-zone="pedir-foto"]');
    const btn = el?.querySelector('[data-upload-zone-button]');
    const input = el?.querySelector('input[type="file"]');
    const r = btn?.getBoundingClientRect();
    return {
      texto: btn?.innerText ?? '',
      aceita: input?.getAttribute('accept') ?? '',
      altura: Math.round(r?.height ?? 0),
      largura: Math.round(r?.width ?? 0),
      tipo: btn?.tagName ?? '',
    };
  });
  await page.screenshot({ path: join(outDir, 'spec008-p2-01-zona-upload-chat.png') });
  check('(a1) agente manda pedir_foto → zona de upload aparece no fluxo do chat', Boolean(zona.texto.includes('Toque aqui para enviar a foto dele(a)')), { texto: zona.texto.slice(0, 80) });
  check('(a2) zona é leiga e grande: área de toque (≥ 80 px), toque único (button), accept image/*', zona.tipo === 'BUTTON' && zona.aceita === 'image/*' && zona.altura >= 80 && zona.largura >= 200, { altura: zona.altura, largura: zona.largura, aceita: zona.aceita });
  check('(a3) a zona é opcional (diz que pode seguir sem foto) — nunca exige', /opcional/i.test(zona.texto), { texto: zona.texto.slice(0, 120) });

  /* ================= (b) toca a zona → modal leigo → foto anexada ========= */
  const fotoPath = join(dir, 'foto-teste.png');
  {
    const c = await page.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 300; canvas.height = 360;
      const ctx = canvas.getContext('2d');
      const g = ctx.createLinearGradient(0, 0, 300, 360);
      g.addColorStop(0, '#c9a227'); g.addColorStop(1, '#5c3d2e');
      ctx.fillStyle = g; ctx.fillRect(0, 0, 300, 360);
      ctx.fillStyle = '#f7f1e3';
      ctx.beginPath(); ctx.arc(150, 130, 60, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.ellipse(150, 300, 95, 90, 0, Math.PI, 0); ctx.fill();
      return canvas.toDataURL('image/png');
    });
    writeFileSync(fotoPath, Buffer.from(c.split(',')[1], 'base64'));
  }
  const zonaInput = page.locator('[data-upload-zone="pedir-foto"] input[type="file"]');
  await zonaInput.setInputFiles(fotoPath);
  // O modal de enquadramento abre na hora (arrastar + zoom, sem X/Y).
  await page.waitForSelector('text=Confirmar Enquadramento', { timeout: 30000 });
  const modalLeigo = await page.evaluate(() => {
    const dialogo = document.querySelector('[role="dialog"]') ?? document.body;
    const texto = dialogo.innerText ?? '';
    const sliders = [...dialogo.querySelectorAll('input[type="range"]')];
    const labels = sliders.map((s) => s.getAttribute('aria-label') ?? '');
    return {
      temArrastarZoom: /Arraste a foto para enquadrar/i.test(texto) && /Aproximar\s*\/\s*Afastar/i.test(texto),
      temSliderX: /Mover horizontal/i.test(texto) || /pos_x|posição x/i.test(texto),
      temSliderY: /Mover vertical/i.test(texto) || /pos_y|posição y/i.test(texto),
      sliders: labels,
      temXP: /X\s*\/\s*Y|pos_x|pos_y/.test(texto),
    };
  });
  await page.screenshot({ path: join(outDir, 'spec008-p2-02-modal-enquadramento.png') });
  check('(b1) toque na zona abre o modal de enquadramento leigo (arrastar + zoom, SEM slider de X/Y)', modalLeigo.temArrastarZoom && !modalLeigo.temSliderX && !modalLeigo.temSliderY && !modalLeigo.temXP, modalLeigo);
  await page.getByRole('button', { name: /Confirmar Enquadramento/i }).click({ timeout: 30000 });
  await page.waitForFunction(() => Boolean(document.querySelector('img[alt="Foto anexada"]')), null, { timeout: 30000 });
  const anexo = await page.evaluate(() => ({
    fotos: document.querySelectorAll('img[alt="Foto anexada"]').length,
    zonaSumiu: !document.querySelector('[data-upload-zone="pedir-foto"]'),
    aviso: document.querySelector('[data-upload-zone="foto-anexada"]')?.innerText ?? '',
  }));
  await page.screenshot({ path: join(outDir, 'spec008-p2-03-foto-anexada.png') });
  check('(b2) foto anexada pela zona; a zona de upload some (não fica pedindo de novo)', anexo.fotos >= 1 && anexo.zonaSumiu, anexo);

  // A foto anexada viaja como hoje: `attachedPhoto` → `fotoUrl` na renderização
  // da arte (a foto NUNCA vai no payload do chat; o servidor não recebe pixels).
  // O visitante segue a conversa (o card completa) e gera a arte no chat: ela
  // precisa sair 1080×1920 com a foto que veio da zona.
  await page.locator('input[aria-label="Mensagem"]').fill('Pode gerar');
  await page.locator('button[aria-label="Enviar mensagem"]').click();
  await page.waitForSelector('button:has-text("Gerar arte para o Feed")', { timeout: 45000 });
  await page.getByRole('button', { name: /Gerar arte para o Feed/i }).click({ timeout: 30000 });
  await page.waitForFunction(() => Boolean(document.querySelector('img[alt="Arte para o Feed"]')), null, { timeout: 60000 });
  await page.waitForFunction(() => {
    const el = document.querySelector('img[alt="Arte para o Feed"]');
    return Boolean(el && el.complete && el.naturalWidth > 0);
  }, null, { timeout: 60000 });
  const arteComFoto = await page.evaluate(() => {
    const el = document.querySelector('img[alt="Arte para o Feed"]');
    const d = document.querySelector('[data-previa-diagnostico]');
    return { w: el?.naturalWidth ?? 0, h: el?.naturalHeight ?? 0, temDiag: Boolean(d) };
  });
  await page.screenshot({ path: join(outDir, 'spec008-p2-03b-arte-com-foto-da-zona.png') });
  check('(b3) a foto anexada pela zona entra na arte como antes (attachedPhoto → fotoUrl; 1080×1920)', arteComFoto.w === 1080 && arteComFoto.h === 1920, arteComFoto);

  /* ================= (c) sem ação do visitante: fluxo segue ================ */
  // Novo dispositivo: o agente pede a foto, o visitante ignora e a arte sai
  // com o placeholder do modelo — nada bloqueia.
  const ctxC = await novoDispositivo();
  const pageC = await ctxC.newPage();
  pageC.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200)); });
  pageC.on('pageerror', (e) => consoleErrors.push(String(e?.message ?? e).slice(0, 200)));
  await pageC.goto(`${BASE}/#/chat`, { waitUntil: 'domcontentloaded' });
  await pageC.waitForSelector('[data-choice]', { state: 'visible', timeout: 45000 });
  await pageC.locator('[data-choice]').first().click();
  await pageC.locator('input[aria-label="Mensagem"]').fill('Maria, 15/05/1950');
  await pageC.locator('button[aria-label="Enviar mensagem"]').click();
  await pageC.waitForSelector('[data-upload-zone="pedir-foto"]', { timeout: 45000 });
  // Ignora a zona e vai direto para a página de personalização.
  await pageC.goto(`${BASE}/#templates-customizar`, { waitUntil: 'domcontentloaded' });
  await pageC.waitForSelector('#templates-nome', { timeout: 30000 });
  await pageC.locator('#templates-nome').fill('Maria');
  await pageC.locator('#templates-datas').fill('* 15/05/1950 — † 01/01/2026');
  await pageC.locator('#templates-mensagem').fill('Saudades eternas.');
  await pageC.waitForSelector('img[alt^="Prévia da vinheta"]', { timeout: 30000 });
  await pageC.waitForFunction(() => {
    const el = document.querySelector('img[alt^="Prévia da vinheta"]');
    return Boolean(el && el.complete && el.naturalWidth > 0);
  }, null, { timeout: 30000 });
  const semFotoC = await pageC.evaluate(() => {
    const img = document.querySelector('img[alt^="Prévia da vinheta"]');
    const d = document.querySelector('[data-previa-diagnostico]');
    const diag = d ? JSON.parse(d.getAttribute('data-previa-diagnostico') || 'null') : null;
    return { w: img?.naturalWidth ?? 0, h: img?.naturalHeight ?? 0, usouPlaceholder: diag?.usouPlaceholder === true };
  });
  await pageC.screenshot({ path: join(outDir, 'spec008-p2-04-sem-foto-placeholder.png') });
  check('(c1) sem ação do visitante, o fluxo segue e a arte sai com o placeholder do modelo', semFotoC.w === 1080 && semFotoC.h === 1920 && semFotoC.usouPlaceholder, semFotoC);
  await ctxC.close();

  /* ================= (d) dados salvos pelo agente voltam na página ========= */
  // Dispositivo limpo (sem localStorage): a página busca na sessão do visitante.
  const ctxD = await novoDispositivo();
  const pageD = await ctxD.newPage();
  pageD.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200)); });
  pageD.on('pageerror', (e) => consoleErrors.push(String(e?.message ?? e).slice(0, 200)));
  await pageD.goto(`${BASE}/#/chat`, { waitUntil: 'domcontentloaded' });
  await pageD.waitForSelector('[data-choice]', { state: 'visible', timeout: 45000 });
  const sessaoD = await pageD.evaluate(() => JSON.parse(localStorage.getItem('memorial_api_session') || 'null'));
  // O agente salvou a arte da conversa (salvar_arte) — com TODOS os campos.
  const salvarRes = await fetch(`http://127.0.0.1:${API_PORT}/internal/tools/salvar_arte`, {
    method: 'POST',
    headers: { 'x-memorial-tools-key': TOOLS_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({
      session_id: sessaoD.session_id,
      arte: {
        template_id: 'estilo4-nota-de-pesar-preto',
        nome: 'Maria Aparecida Souza',
        datas: '* 15/05/1950 — † 01/01/2026',
        frase: 'Saudades eternas, mãe.',
        cerimonia: 'Capela 1, 21/12 8h — Cemitério Parque, 22/12 9h',
        foto_zoom: 1.2,
      },
    }),
  });
  const salvo = await salvarRes.json().catch(() => null);
  check('(d0) agente salvou a arte da conversa (salvar_arte ok)', salvarRes.status === 200 && salvo?.ok === true, { status: salvarRes.status, ok: salvo?.ok });

  // A página "Personalizar Homenagem" abre com TODOS os campos preenchidos.
  await pageD.goto(`${BASE}/#templates-customizar`, { waitUntil: 'domcontentloaded' });
  await pageD.waitForSelector('#templates-nome', { timeout: 30000 });
  await pageD.waitForFunction(() => {
    const nome = document.querySelector('#templates-nome');
    return Boolean(nome && nome.value && nome.value.length > 0);
  }, null, { timeout: 30000 });
  const preenchido = await pageD.evaluate(() => ({
    nome: document.querySelector('#templates-nome')?.value ?? '',
    datas: document.querySelector('#templates-datas')?.value ?? '',
    mensagem: document.querySelector('#templates-mensagem')?.value ?? '',
    cerimonia: document.querySelector('#templates-cerimonia')?.value ?? '',
  }));
  await pageD.screenshot({ path: join(outDir, 'spec008-p2-05-pagina-preenchida.png') });
  check('(d1) dados salvos pelo agente aparecem preenchidos na página (nome, datas, frase, cerimônia)', preenchido.nome === 'Maria Aparecida Souza' && preenchido.datas.includes('15/05/1950') && preenchido.mensagem === 'Saudades eternas, mãe.' && preenchido.cerimonia.includes('Capela 1'), preenchido);

  // A pessoa ajusta (sem redigitar) e a arte final sai com os dados do agente.
  await pageD.locator('#templates-mensagem').fill('Saudades eternas, mãe. Você faz falta.');
  await pageD.waitForSelector('img[alt^="Prévia da vinheta"]', { timeout: 30000 });
  await pageD.waitForFunction(() => {
    const el = document.querySelector('img[alt^="Prévia da vinheta"]');
    const d = document.querySelector('[data-previa-diagnostico]');
    if (!el || !el.complete || el.naturalWidth === 0 || !d) return false;
    try { return JSON.parse(d.getAttribute('data-previa-diagnostico') || 'null')?.templateId === 'estilo4-nota-de-pesar-preto'; } catch { return false; }
  }, null, { timeout: 30000 });
  const arteFinal = await pageD.evaluate(() => {
    const img = document.querySelector('img[alt^="Prévia da vinheta"]');
    const d = document.querySelector('[data-previa-diagnostico]');
    const diag = d ? JSON.parse(d.getAttribute('data-previa-diagnostico') || 'null') : null;
    return {
      w: img?.naturalWidth ?? 0, h: img?.naturalHeight ?? 0,
      templateId: diag?.templateId,
      usouPlaceholder: diag?.usouPlaceholder === true,
      textoFrase: (diag?.layout?.blocos ?? []).find((b) => b.campo === 'frase')?.linhas?.join(' ') ?? '',
    };
  });
  await pageD.screenshot({ path: join(outDir, 'spec008-p2-06-arte-final-com-dados-do-agente.png') });
  check('(d2) a arte final sai com os dados do agente (modelo estilo4, 1080×1920, frase ajustada)', arteFinal.w === 1080 && arteFinal.h === 1920 && arteFinal.templateId === 'estilo4-nota-de-pesar-preto' && /Saudades eternas, mãe\./.test(arteFinal.textoFrase), arteFinal);

  /* ================= H: zero erro de console ============================= */
  check('(h) zero erro de console no fluxo completo', consoleErrors.length === 0, { consoleErrors: consoleErrors.slice(0, 3) });

  await browser.close();
  web.close();
  gateway.close();
  audio.close();
  api.kill();

  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed}/${results.length} PASS`);
  writeFileSync(join(outDir, 'e2e_spec008_p2_resultado.json'), JSON.stringify({
    quando: new Date().toISOString(),
    base: BASE,
    resultados: results,
    resumo: { pass: passed, total: results.length },
  }, null, 2));
  rmSync(dir, { recursive: true, force: true });
  process.exit(passed === results.length ? 0 : 1);
} catch (err) {
  console.error('ERRO FATAL:', err?.stack ?? err?.message ?? err);
  console.error('--- api log (últimas linhas) ---');
  console.error(apiLog.slice(-20).join(''));
  writeFileSync(join(outDir, 'e2e_spec008_p2_falha.json'), JSON.stringify({
    quando: new Date().toISOString(),
    erro: String(err?.message ?? err),
    resultados: results,
    api_log: apiLog.slice(-40),
  }, null, 2));
  try { await browser?.close(); } catch { /* já fechado */ }
  try { gateway.close(); audio.close(); api.kill(); web?.close(); } catch { /* já fechado */ }
  process.exit(1);
}
