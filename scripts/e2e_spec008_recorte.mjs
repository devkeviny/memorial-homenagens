#!/usr/bin/env node
/**
 * E2E do SPEC 008 p1 (t_42fd732b) — recorte da foto SEMPRE preenchendo a
 * caixa, sem folga (queixa do Kevinny, 02/01/2027) e sem eixo X/Y na tela
 * (adição do operador no cartão).
 *
 * Stack REAL: memorial-api de produção (dist-server), dist/ servido com
 * proxy /api e Chromium de verdade — nada de mocks da UI.
 *
 * Fluxo por modelo (o caminho do visitante leigo):
 *  abrir #templates → escolher modelo → Personalizar → anexar foto →
 *  (modal de recorte abre) conferir moldura real → ARRASTAR dentro da
 *  moldura (clamp: sem folga) → Aproximar (zoom) → Voltar ao enquadramento
 *  inicial → Confirmar Enquadramento → prévia renderiza preenchendo a caixa.
 *
 * Provas (por modelo — estilo1 oval 662×944 e estilo2 foto inteira 1080×1920):
 *  A1. Modal abre com a proporção REAL da caixa do template (data-box-ratio).
 *  A2. Preview da foto em COVER: `data-preview-foto` maior ou igual à moldura
 *      em ambos os eixos (cobre 100% — folga = 0). Testado com foto RETRATO
 *      e PAISAGEM (a que abria faixa preta no código antigo).
 *  A3. Moldura tracejada com a forma do template (oval no estilo1; raio
 *      proporcional do estilo3 no que couber — aqui retângulo do estilo2).
 *  B.  Zoom: slider min=1 (Aproximar só para dentro); "Afastar" em zoom 1
 *      NÃO abre folga (fica em 1).
 *  C.  Clamp do arrasto: puxar a foto além da borda NÃO abre folga — o
 *      preview continua cobrindo a moldura inteira depois do arrasto.
 *  D.  Confirmar Enquadramento → a prévia da arte (mesmo render do download)
 *      mostra a FOTO na caixa: nenhum pixel de fundo dentro da caixa
 *      (estilo1: cor #f7f1e3 não pode aparecer dentro da elipse;
 *      estilo2: #111111 não pode aparecer no topo inteiro) e
 *      diagnostico.usouPlaceholder === false.
 *  E.  Código da arte salvo no dispositivo (memorial_device_arte_v1) guarda
 *      template + textos + framing — e NUNCA a imagem (nenhum data:image).
 *  F.  A tela não tem eixo X/Y: nenhum "Mover horizontal/vertical",
 *      "posX/posY" ou slider com rótulo técnico visível ao visitante.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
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
const dir = mkdtempSync(join(tmpdir(), 'mem-spec008-p1-e2e-'));
const outDir = join(WORKSPACE, 'evidence', 'spec008-p1');
mkdirSync(outDir, { recursive: true });

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok: Boolean(ok), detail: detail ?? null });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + JSON.stringify(detail).slice(0, 400) : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Sem gateway/audio: a personalização direta (#templates) não precisa deles
// e o servidor fica com as portas de atendimento desligadas (falha fechada).
const env = {
  ...process.env,
  MEMORIAL_DB_PATH: join(dir, 'state.db'),
  MEMORIAL_ARTIFACT_DIR: join(dir, 'artifacts'),
  PORT: String(API_PORT),
  NODE_ENV: 'development',
  MEMORIAL_CHAT_VOICE_ENABLED: 'off',
};
delete env.MEMORIAL_GATEWAY_URL;
delete env.AUDIO_SERVICE_ENABLED;
mkdirSync(join(dir, 'artifacts'), { recursive: true });
const api = spawn('node', ['dist-server/server/src/server.js'], { cwd: WORKSPACE, env, stdio: ['ignore', 'pipe', 'pipe'] });
const apiLog = [];
api.stdout.on('data', (d) => apiLog.push(String(d)));
api.stderr.on('data', (d) => apiLog.push(String(d)));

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

  /** Fotos de teste com cores CHAVE, para provar "sem folga" por pixel:
   *  o centro é uma cor única e o fundo (borda) é outra — se aparecer a
   *  cor de FUNDO do canvas dentro da caixa, sobrou folga. */
  async function gerarFoto(caminho, largura, altura) {
    const ctx0 = await browser.newContext({ viewport: { width: 400, height: 400 } });
    const p0 = await ctx0.newPage();
    const dataUrl = await p0.evaluate(([w, h]) => {
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      const g = c.getContext('2d');
      g.fillStyle = '#2050c8'; g.fillRect(0, 0, w, h);          // fundo azul
      g.fillStyle = '#e8b400';                                   // círculo amarelo no centro
      g.beginPath(); g.ellipse(w / 2, h / 2, Math.min(w, h) * 0.3, Math.min(w, h) * 0.3, 0, 0, Math.PI * 2); g.fill();
      return c.toDataURL('image/png');
    }, [largura, altura]);
    await ctx0.close();
    writeFileSync(caminho, Buffer.from(dataUrl.split(',')[1], 'base64'));
  }
  const fotoRetrato = join(dir, 'foto-retrato.png');
  const fotoPaisagem = join(dir, 'foto-paisagem.png');
  await gerarFoto(fotoRetrato, 600, 750);
  await gerarFoto(fotoPaisagem, 1600, 900);

  /* ===================== caso A: estilo1 (oval 662×944) ===================== */
  async function fluxoRecorte({ modeloId, foto, captura, formaEsperada, corDeFora, propEsperada, yMaxAmostra = null }) {
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, baseURL: BASE,
    });
    const page = await ctx.newPage();
    const consoleErrors = [];
    page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200)); });
    page.on('pageerror', (e) => consoleErrors.push(String(e?.message ?? e).slice(0, 200)));

    await page.goto(`${BASE}/#templates`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('button[aria-pressed]', { timeout: 30000 });

    // Escolhe o modelo e vai para a personalização.
    await page.locator(`button[data-modelo="${modeloId}"]`).click();
    await page.locator(`button[data-modelo="${modeloId}"]`).dblclick();
    await page.waitForSelector('#templates-nome', { timeout: 30000 });
    await page.locator('#templates-nome').fill('Ana Maria Souza');
    await page.locator('#templates-datas').fill('* 01/01/1950 — † 01/01/2020');
    await page.locator('#templates-mensagem').fill('Saudades eternas.');

    // Anexa a foto (input oculto da tela de personalização).
    await page.locator('input[type="file"][aria-label="Carregar foto da pessoa homenageada"]')
      .setInputFiles(foto);

    // ---- o modal de recorte abre com a moldura real do template -----------
    await page.waitForSelector('[data-moldura-foto]', { timeout: 30000 });
    await page.waitForSelector('[data-preview-foto]', { timeout: 30000 });
    // espera o tamanho natural da foto chegar (o preview em cover depende dele)
    await page.waitForFunction(() => {
      const img = document.querySelector('[data-preview-foto]');
      return Boolean(img && img.complete && img.naturalWidth > 0);
    }, null, { timeout: 30000 });

    const moldura = await page.evaluate(() => {
      const molduraEl = document.querySelector('[data-moldura-foto]');
      const previewEl = document.querySelector('[data-preview-foto]');
      const bordaEl = document.querySelector('[data-moldura-borda]');
      const mr = molduraEl.getBoundingClientRect();
      const pr = previewEl.getBoundingClientRect();
      const comp = getComputedStyle(previewEl);
      return {
        boxRatio: Number(molduraEl.getAttribute('data-box-ratio')),
        moldura: { x: mr.x, y: mr.y, w: mr.width, h: mr.height },
        preview: { x: pr.x, y: pr.y, w: pr.width, h: pr.height },
        previewStyle: { objectFit: comp.objectFit, maxWidth: comp.maxWidth, maxHeight: comp.maxHeight },
        bordaRaio: bordaEl ? getComputedStyle(bordaEl).borderRadius : null,
        visivel: previewEl.complete && previewEl.naturalWidth > 0,
      };
    });
    await page.screenshot({ path: join(outDir, captura + '-1-modal.png') });

    // A1: proporção real da caixa do template na moldura.
    check(`A1 ${modeloId}: modal abre com a proporção REAL da caixa (${propEsperada})`,
      Math.abs(moldura.boxRatio - propEsperada) < 0.001
      && Math.abs(moldura.moldura.w / moldura.moldura.h - propEsperada) < 0.01,
      { boxRatio: moldura.boxRatio, moldura: moldura.moldura });

    // A2: preview em COVER cobre a moldura inteira (sem folga) — foto retrato.
    const cobre = moldura.preview.w >= moldura.moldura.w - 0.5
      && moldura.preview.h >= moldura.moldura.h - 0.5;
    check(`A2 ${modeloId}: preview da foto em COVER cobre a moldura inteira (sem folga)`, cobre && moldura.visivel, {
      preview: moldura.preview, moldura: moldura.moldura, objectFit: moldura.previewStyle.objectFit,
    });
    check(`A2b ${modeloId}: preview nunca usa contain`, moldura.previewStyle.objectFit !== 'contain'
      && moldura.previewStyle.maxWidth === 'none' && moldura.previewStyle.maxHeight === 'none', moldura.previewStyle);

    // A3: forma/raio da moldura = caixa do template.
    check(`A3 ${modeloId}: moldura com a forma/raio reais da caixa (esperado ${formaEsperada})`,
      moldura.bordaRaio === formaEsperada, { bordaRaio: moldura.bordaRaio });

    // ---- B: zoom leigo — mínimo 1, "Afastar" não abre folga ---------------
    const zoomAntes = await page.evaluate(() => {
      const img = document.querySelector('[data-preview-foto]');
      const r = img.getBoundingClientRect();
      const m = document.querySelector('[data-moldura-foto]').getBoundingClientRect();
      return { w: r.width, h: r.height, boxW: m.width, boxH: m.height };
    });
    await page.getByRole('button', { name: 'Afastar', exact: true }).click();
    await page.waitForTimeout(250);
    const zoomDepois = await page.evaluate(() => {
      const img = document.querySelector('[data-preview-foto]');
      const r = img.getBoundingClientRect();
      const m = document.querySelector('[data-moldura-foto]').getBoundingClientRect();
      const slider = document.querySelector('input[type="range"][aria-label="Aproximar / Afastar"]');
      return { w: r.width, h: r.height, boxW: m.width, boxH: m.height, min: slider ? slider.min : null };
    });
    check(`B1 ${modeloId}: slider de zoom tem min=1 (só aproxima)`, zoomDepois.min === '1', { min: zoomDepois.min });
    check(`B2 ${modeloId}: "Afastar" em zoom 1 NÃO abre folga (fica coberto)`,
      zoomDepois.w >= zoomDepois.boxW - 0.5 && zoomDepois.h >= zoomDepois.boxH - 0.5
      && zoomDepois.w <= zoomAntes.w + 0.5, { antes: zoomAntes, depois: zoomDepois });

    // ---- C: clamp do arrasto — puxar além da borda não abre folga ---------
    const mBox = await page.locator('[data-moldura-foto]').boundingBox();
    const centro = { x: mBox.x + mBox.width / 2, y: mBox.y + mBox.height / 2 };
    await page.mouse.move(centro.x, centro.y);
    await page.mouse.down();
    // puxa 300px para a direita (além do clamp em zoom 1) e solta
    await page.mouse.move(centro.x + 300, centro.y + 60, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(200);
    const aposArrasto = await page.evaluate(() => {
      const img = document.querySelector('[data-preview-foto]');
      const r = img.getBoundingClientRect();
      const m = document.querySelector('[data-moldura-foto]').getBoundingClientRect();
      return {
        preview: { x: r.x, y: r.y, w: r.width, h: r.height },
        moldura: { x: m.x, y: m.y, w: m.width, h: m.height },
        cobre: r.x <= m.x + 0.5 && r.y <= m.y + 0.5
          && r.x + r.width >= m.x + m.width - 0.5
          && r.y + r.height >= m.y + m.height - 0.5,
      };
    });
    check(`C1 ${modeloId}: arrasto além da borda é CLAMPADO (preview ainda cobre a moldura)`, aposArrasto.cobre, aposArrasto);
    // sem folga também depois do zoom para dentro e volta ao inicial
    await page.getByRole('button', { name: 'Aproximar', exact: true }).click();
    await page.getByRole('button', { name: 'Aproximar', exact: true }).click();
    await page.getByRole('button', { name: 'Voltar ao enquadramento inicial' }).click();
    await page.waitForTimeout(200);
    const aposReset = await page.evaluate(() => {
      const img = document.querySelector('[data-preview-foto]');
      const r = img.getBoundingClientRect();
      const m = document.querySelector('[data-moldura-foto]').getBoundingClientRect();
      return r.x <= m.x + 0.5 && r.y <= m.y + 0.5
        && r.x + r.width >= m.x + m.width - 0.5
        && r.y + r.height >= m.y + m.height - 0.5;
    });
    check(`C2 ${modeloId}: zoom para dentro e "Voltar ao enquadramento inicial" mantêm a moldura coberta`, aposReset, {});

    // ---- D: confirmar → prévia com a FOTO preenchendo a caixa -------------
    await page.getByRole('button', { name: /Confirmar Enquadramento/i }).click();
    await page.waitForSelector('[data-moldura-foto]', { state: 'detached', timeout: 30000 });
    await page.waitForFunction(() => Boolean(document.querySelector('img[alt^="Foto Selecionada"]')), null, { timeout: 30000 });
    // a prévia real tem debounce de 450 ms + render: espera o diagnóstico
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-previa-diagnostico]');
      if (!el) return false;
      try { const d = JSON.parse(el.getAttribute('data-previa-diagnostico') || 'null'); return d && d.usouPlaceholder === false; }
      catch { return false; }
    }, null, { timeout: 30000 });
    await page.waitForFunction(() => {
      const el = document.querySelector('img[alt^="Prévia da vinheta"]');
      return Boolean(el && el.complete && el.naturalWidth > 0);
    }, null, { timeout: 30000 });

    const provaPix = await page.evaluate(([corDeFora, formaEsperada, yMaxAmostra]) => {
      const img = document.querySelector('img[alt^="Prévia da vinheta"]');
      const diagEl = document.querySelector('[data-previa-diagnostico]');
      const d = diagEl ? JSON.parse(diagEl.getAttribute('data-previa-diagnostico') || 'null') : null;
      const cv = document.createElement('canvas');
      cv.width = img.naturalWidth; cv.height = img.naturalHeight;
      const c = cv.getContext('2d', { willReadFrequently: true });
      c.drawImage(img, 0, 0);
      const fb = d.fotoBox;
      const [rOut, gOut, bOut] = [parseInt(corDeFora.slice(1, 3), 16), parseInt(corDeFora.slice(3, 5), 16), parseInt(corDeFora.slice(5, 7), 16)];
      // amostra a grade de pontos DENTRO da caixa (forma aplicada pelo próprio
      // teste: oval amostra só pontos dentro da elipse; retângulo amostra tudo)
      let amostrados = 0, folga = 0;
      for (let gy = 0; gy < 60; gy++) {
        for (let gx = 0; gx < 60; gx++) {
          const fx = (gx + 0.5) / 60, fy = (gy + 0.5) / 60;
          if (formaEsperada === '50%') {
            // elipse: descarta pontos fora (a borda do overlay cobre ali)
            const dx = fx - 0.5, dy = fy - 0.5;
            if (dx * dx + dy * dy > 0.23 * 0.23) continue;
          } else if (formaEsperada !== '0px') {
            continue;
          }
          const x = fb.x + Math.min(fb.largura - 1, Math.floor(fx * fb.largura));
          const y = fb.y + Math.min(fb.altura - 1, Math.floor(fy * fb.altura));
          if (yMaxAmostra !== null && y > yMaxAmostra) continue;
          const p = c.getImageData(x, y, 1, 1).data;
          amostrados++;
          if (Math.abs(p[0] - rOut) <= 12 && Math.abs(p[1] - gOut) <= 12 && Math.abs(p[2] - bOut) <= 12) folga++;
        }
      }
      return { templateId: d.templateId, usouPlaceholder: d.usouPlaceholder, amostrados, folga, frac: folga / Math.max(1, amostrados) };
    }, [corDeFora, formaEsperada, yMaxAmostra]);
    await page.screenshot({ path: join(outDir, captura + '-2-tela.png') });
    const pngPrev = await page.evaluate(() => document.querySelector('img[alt^="Prévia da vinheta"]').src.split(',')[1]);
    writeFileSync(join(outDir, captura + '-2-previa.png'), Buffer.from(pngPrev, 'base64'));

    check(`D1 ${modeloId}: prévia usa a FOTO (usouPlaceholder=false) e render 1080×1920`,
      provaPix.usouPlaceholder === false
      && (await page.evaluate(() => {
        const el = document.querySelector('img[alt^="Prévia da vinheta"]');
        return el.naturalWidth === 1080 && el.naturalHeight === 1920;
      })), provaPix);
    check(`D2 ${modeloId}: prévia preenche a caixa SEM FOLGA (0 pixels de fundo dentro da caixa)`,
      provaPix.amostrados > 200 && provaPix.folga === 0, provaPix);

    // ---- E: código salvo no dispositivo, nunca a imagem -------------------
    const dispositivo = await page.evaluate(() => {
      const arte = JSON.parse(localStorage.getItem('memorial_device_arte_v1') || 'null');
      let dataImage = false;
      for (let i = 0; i < localStorage.length; i++) {
        if (/data:image/i.test(localStorage.getItem(localStorage.key(i)) ?? '')) dataImage = true;
      }
      return { arte, dataImage };
    });
    // Dispara o download para salvar o código (handleDownloadArt).
    await page.getByRole('button', { name: /Baixar Arte Pronta/i }).click({ timeout: 30000 });
    await page.waitForSelector('text=Arte baixada com sucesso', { timeout: 30000 }).catch(() => {});
    const salvo = await page.evaluate(() => JSON.parse(localStorage.getItem('memorial_device_arte_v1') || 'null'));
    check(`E1 ${modeloId}: código da arte salvo no dispositivo (template + framing) — e NENHUMA imagem`,
      Boolean(salvo?.templateId === modeloId) && typeof salvo?.fotoZoom === 'number' && !dispositivo.dataImage,
      { templateId: salvo?.templateId, fotoZoom: salvo?.fotoZoom, dataImage: dispositivo.dataImage });

    // ---- F2: enquadramento único na REABERTURA (decisão Sage, c355+c358) ---
    // Com fotoZoom=1.3 na tela (confirmado pelo modal), reabrir o modal mostra
    // o slider JÁ em 1.3 — e nada de multiplicar modal × tela: probe 1.6 no
    // modal não pode virar 2.08 na arte (o zoom do modal É o da arte final).
    {
      // Passo 1: confirma o modal em 1.3 — a tela passa a ter fotoZoom=1.3.
      await page.getByRole('button', { name: 'Enquadrar a foto' }).click();
      await page.waitForSelector('[data-moldura-foto]', { timeout: 30000 });
      await page.waitForFunction(() => {
        const img = document.querySelector('[data-preview-foto]');
        return Boolean(img && img.complete && img.naturalWidth > 0);
      }, null, { timeout: 30000 });
      await page.evaluate(() => {
        const slider = document.querySelector('input[type="range"][aria-label="Aproximar / Afastar"]');
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(slider, '1.3');
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        slider.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await page.waitForTimeout(250);
      await page.getByRole('button', { name: /Confirmar Enquadramento/i }).click();
      await page.waitForSelector('[data-moldura-foto]', { state: 'detached', timeout: 30000 });

      // Passo 2: reabre o modal — ele tem que abrir JÁ no enquadramento da tela.
      await page.waitForSelector('img[alt="Foto Selecionada"]', { timeout: 30000 });
      await page.getByRole('button', { name: 'Enquadrar a foto' }).click();
      await page.waitForSelector('[data-moldura-foto]', { timeout: 30000 });
      await page.waitForFunction(() => {
        const img = document.querySelector('[data-preview-foto]');
        return Boolean(img && img.complete && img.naturalWidth > 0);
      }, null, { timeout: 30000 });

      // O slider do modal já nasce em 1.3 (sem compor com a tela).
      const sliderNovo = await page.evaluate(() => {
        const slider = document.querySelector('input[type="range"][aria-label="Aproximar / Afastar"]');
        const img = document.querySelector('[data-preview-foto]');
        const m = document.querySelector('[data-moldura-foto]').getBoundingClientRect();
        const r = img.getBoundingClientRect();
        return { value: slider ? Number(slider.value) : null, w: r.width, h: r.height, boxW: m.width, boxH: m.height };
      });
      const razaoAbertura = sliderNovo.w * sliderNovo.h / (sliderNovo.boxW * sliderNovo.boxH);
      check(`F2a ${modeloId}: modal REABERTO já abre no enquadramento atual (slider=1.3, preview cobre > 1× a caixa)`,
        sliderNovo.value !== null && Math.abs(sliderNovo.value - 1.3) < 0.01 && razaoAbertura > 1.28, sliderNovo);

      // Probe: aproximar até 1.6 no modal. O zoom da ARTE tem que ser 1.6
      // (zoom único) — e NUNCA 2.08 (1.6 × 1.3 do código antigo).
      await page.evaluate(() => {
        const slider = document.querySelector('input[type="range"][aria-label="Aproximar / Afastar"]');
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(slider, '1.6');
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        slider.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await page.waitForTimeout(250);
      const probeArte = await page.evaluate(() => {
        const img = document.querySelector('[data-preview-foto]');
        const m = document.querySelector('[data-moldura-foto]').getBoundingClientRect();
        const r = img.getBoundingClientRect();
        return { area: (r.width * r.height) / (m.width * m.height) };
      });
      await page.screenshot({ path: join(outDir, captura + '-3-modal-reaberto.png') });
      // O zoom no modal (1.6) NÃO compõe com o da tela (1.3): área ≈ 1.6², não 2.08².
      check(`F2b ${modeloId}: zoom do modal É o da arte final (probe 1.6 NÃO vira 2.08)`,
        Math.abs(probeArte.area - 1.6 * 1.6) < 0.06 && probeArte.area < 2.08 * 2.08 - 0.5, probeArte);

      // Confirma: a prévia da arte passa a usar o zoom do modal (1.6).
      await page.getByRole('button', { name: /Confirmar Enquadramento/i }).click();
      await page.waitForSelector('[data-moldura-foto]', { state: 'detached', timeout: 30000 });
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-previa-diagnostico]');
        if (!el) return false;
        try {
          const d = JSON.parse(el.getAttribute('data-previa-diagnostico') || 'null');
          return d && d.usouPlaceholder === false && Math.abs(d.framing.zoom - 1.6) < 0.01;
        } catch { return false; }
      }, null, { timeout: 30000 });
      const framingFinal = await page.evaluate(() => {
        const d = JSON.parse(document.querySelector('[data-previa-diagnostico]').getAttribute('data-previa-diagnostico'));
        return d.framing;
      });
      check(`F2c ${modeloId}: após Confirmar, a arte usa o zoom do modal (1.6 — zoom único, sem compor)`,
        Math.abs(framingFinal.zoom - 1.6) < 0.01 && framingFinal.zoom < 2.08, framingFinal);

      // Reabre pelo botão "Enquadrar a foto": o modal tem que abrir em 1.6.
      await page.waitForSelector('img[alt="Foto Selecionada"]', { timeout: 30000 });
      await page.getByRole('button', { name: 'Enquadrar a foto' }).click();
      await page.waitForSelector('[data-moldura-foto]', { timeout: 30000 });
      const sliderReaberto = await page.evaluate(() => {
        const slider = document.querySelector('input[type="range"][aria-label="Aproximar / Afastar"]');
        return slider ? Number(slider.value) : null;
      });
      check(`F2d ${modeloId}: botão "Enquadrar a foto" reabre o modal no enquadramento vigente (1.6)`,
        sliderReaberto !== null && Math.abs(sliderReaberto - 1.6) < 0.01, { sliderReaberto });
      await page.getByRole('button', { name: 'Cancelar' }).click();
      await page.waitForSelector('[data-moldura-foto]', { state: 'detached', timeout: 30000 });
    }

    // ---- F: nenhum eixo X/Y visível ---------------------------------------
    const eixos = await page.evaluate(() => {
      const txt = document.body.innerText;
      const labels = [...document.querySelectorAll('input[type="range"]')].map((s) => s.getAttribute('aria-label') ?? '');
      return {
        temEixo: /mover horizontal|mover vertical|eixo x|eixo y|posx|posy/i.test(txt),
        labels,
      };
    });
    check(`F1 ${modeloId}: nenhum controle de eixo X/Y na tela (só arrastar + Aproximar/Afastar)`,
      !eixos.temEixo && eixos.labels.every((l) => /aproximar/i.test(l) || l === ''), eixos);

    check(`H2 ${modeloId}: zero erro de console no fluxo de recorte`, consoleErrors.length === 0, { consoleErrors: consoleErrors.slice(0, 3) });

    await ctx.close();
    return { boxRatio: moldura.boxRatio, provaPix };
  }

  await fluxoRecorte({
    modeloId: 'estilo1-classico-dourado',
    foto: fotoRetrato,
    captura: 'spec008p1-estilo1',
    formaEsperada: '50%',
    corDeFora: '#f7f1e3',
    propEsperada: 662 / 944,
  });

  // Mesmo fluxo com foto PAISAGEM (a que abria faixa no código antigo) no
  // estilo2 (foto inteira 1080×1920) — proporção bem diferente da oval.
  await fluxoRecorte({
    modeloId: 'estilo2-foto-inteira-pb',
    foto: fotoPaisagem,
    captura: 'spec008p1-estilo2',
    formaEsperada: '0px',
    corDeFora: '#111111',
    propEsperada: 1080 / 1920,
    // O overlay do estilo2 tem gradiente escuro LEGÍTIMO na base (escurece a
    // foto perto da zona de texto — ver `medida_alpha` do template.json:
    // alpha 0 até y≈1044). Amostrar a base confundiria arte com folga.
    yMaxAmostra: 1044,
  });

  await browser.close();
  web.close();
  api.kill();

  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed}/${results.length} PASS`);
  writeFileSync(join(outDir, 'e2e_spec008_p1_resultado.json'), JSON.stringify({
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
  writeFileSync(join(outDir, 'e2e_spec008_p1_falha.json'), JSON.stringify({
    quando: new Date().toISOString(),
    erro: String(err?.message ?? err),
    resultados: results,
    api_log: apiLog.slice(-40),
  }, null, 2));
  try { await browser?.close(); } catch { /* já fechado */ }
  try { api.kill(); web?.close(); } catch { /* já fechado */ }
  process.exit(1);
}
