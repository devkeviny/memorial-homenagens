#!/usr/bin/env node
/**
 * E2E de PRODUÇÃO do SPEC 008 — site publicado (memorial-homenagens.vercel.app)
 * + memorial-api real (memorial-api.kevinny.tech). Sem stubs.
 *
 * Prova, no ar:
 *  P1  site 200 + healthz 200
 *  P2  galeria: 6 modelos, todos 9:16, 6 imagens de prova com naturalWidth > 0
 *  P3  prévia real 1080×1920 (PNG do render) sem foto → placeholder
 *  P4  frase longa encolhe e o texto DESENHADO == DIGITADO (B3 r3)
 *  P5  6 modelos: prévia 1080×1920, zona cabe, blocos com texto, capturas
 *      distintas (sha256 únicos), pixels de texto em TODOS os blocos
 *      (inclui estilo6), zero perda da frase longa nos 6
 *  P6  arte: POST /sessions → PUT /arte 200 → GET /arte devolve o mesmo código;
 *      sem token 401; token de outra sessão 403
 *  P7  bundle publicado: JS servido contém os 6 slugs de modelo e prova.png
 *  P8  zero erro de console
 */
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const { chromium } = await import(
  '/opt/data/profiles/coder/home/.npm/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs'
);
const BASE = 'https://memorial-homenagens.vercel.app';
const API = 'https://memorial-api.kevinny.tech';
const outDir = process.env.EVIDENCE_DIR || join(process.cwd(), 'evidence', 'spec008', 'deploy');
mkdirSync(outDir, { recursive: true });

const FRASE_LONGA_B3 = 'Saudades eternas. Sua luz continua guiando nossos passos todos os dias. ' +
  'Obrigado por tudo o que você nos ensinou, pelo carinho de cada manhã e pela força ' +
  'que sempre encontramos em sua presença. Descanse em paz.';
const normalizar = (t) => t.replace(/\s+/g, ' ').trim();

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok: Boolean(ok), detail: detail ?? null });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + JSON.stringify(detail).slice(0, 400) : ''}`);
};

const resumo = { quando: new Date().toISOString(), base: BASE, api: API, resultados: results };

// ---------- P1: status HTTP ----------
const siteRes = await fetch(BASE, { redirect: 'manual' });
const healthRes = await fetch(`${API}/healthz`);
check('P1: site 200 e healthz 200', siteRes.status === 200 && healthRes.status === 200, {
  site: siteRes.status, healthz: healthRes.status,
});

// ---------- P7: bundle publicado ----------
const html = await (await fetch(BASE)).text();
const jsName = html.match(/assets\/(index-[A-Za-z0-9_-]+\.js)/)?.[1];
const jsText = jsName ? await (await fetch(`${BASE}/assets/${jsName}`)).text() : '';
const slugs = ['estilo1-classico-dourado', 'estilo2-foto-inteira-pb', 'estilo3-luto-moderno',
  'estilo4-nota-de-pesar-preto', 'estilo5-nuvem-suave', 'estilo6-lirio-lateral'];
check('P7: bundle publicado contém os 6 slugs de modelo e o caminho prova.png',
  Boolean(jsName) && slugs.every((s) => jsText.includes(s)) && jsText.includes('prova.png'),
  { js: jsName, sha256: createHash('sha256').update(jsText).digest('hex').slice(0, 16),
    faltando: slugs.filter((s) => !jsText.includes(s)) });

// ---------- P6: arte PUT/GET na API real ----------
const callApi = async (method, path, body, token) => {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const r = await fetch(API + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  let json = null;
  try { json = await r.json(); } catch { /* corpo vazio */ }
  return { status: r.status, json };
};
const s1 = await callApi('POST', '/api/memorial/sessions', {});
const sid = s1.json?.session_id; const tok = s1.json?.session_token;
const artePayload = {
  template_id: 'estilo6-lirio-lateral', nome: 'Maria de Teste', datas: '1940 — 2027',
  frase: 'Saudade eterna', foto_zoom: 1.2, foto_pos_x: 0.5, foto_pos_y: 0.4,
};
const put = await callApi('PUT', `/api/memorial/sessions/${sid}/arte`, { arte: artePayload }, tok);
const get = await callApi('GET', `/api/memorial/sessions/${sid}/arte`, undefined, tok);
const semTok = await callApi('GET', `/api/memorial/sessions/${sid}/arte`);
const s2 = await callApi('POST', '/api/memorial/sessions', {});
const outra = await callApi('GET', `/api/memorial/sessions/${sid}/arte`, undefined, s2.json?.session_token);
const salvo = get.json?.arte ?? {};
const mesmoCodigo = salvo.template_id === artePayload.template_id && salvo.nome === artePayload.nome
  && salvo.datas === artePayload.datas && salvo.frase === artePayload.frase
  && salvo.foto_zoom === 1.2 && salvo.foto_pos_x === 0.5 && salvo.foto_pos_y === 0.4;
check('P6a: PUT /arte 200 e GET /arte devolve o MESMO código (persistido)', s1.status === 201 && put.status === 200 && put.json?.persistido === true && get.status === 200 && mesmoCodigo, {
  session_created: s1.status, put: put.status, get: get.status, persistido: put.json?.persistido, mesmoCodigo,
});
check('P6b: sem token 401 e sessão alheia 403', semTok.status === 401 && outra.status === 403, {
  sem_token: semTok.status, sessao_alheia: outra.status,
});

// ---------- browser ----------
const browser = await chromium.launch({
  executablePath: '/opt/hermes/tools/chromium-1254/chrome-linux-arm64/chrome',
  headless: true,
  args: ['--no-sandbox'],
});
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const page = await ctx.newPage();
const consoleErrors = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200)); });

try {
  // ---------- P2: galeria ----------
  const t0 = Date.now();
  await page.goto(`${BASE}/#/templates`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('button[aria-pressed]', { timeout: 30000 });
  const aberturaMs = Date.now() - t0;
  const cartoes = await page.locator('button[aria-pressed]').count();
  const nomesCartoes = await page.locator('button[aria-pressed]').evaluateAll((els) =>
    els.map((el) => el.getAttribute('aria-label') ?? ''));
  await page.screenshot({ path: join(outDir, 'prod-spec008-01-galeria.png') });
  await page.evaluate(async () => {
    for (const img of document.querySelectorAll('button[aria-pressed] img')) {
      img.scrollIntoView({ block: 'nearest' });
      await new Promise((r) => setTimeout(r, 50));
    }
    window.scrollTo(0, 0);
  });
  await page.waitForFunction(() =>
    [...document.querySelectorAll('button[aria-pressed] img')]
      .every((el) => el instanceof HTMLImageElement && el.complete && el.naturalWidth > 0),
  { timeout: 20000 }).catch(() => {});
  const galeriaProvas = await page.evaluate(() =>
    [...document.querySelectorAll('button[aria-pressed] img')].map((el) => ({
      src: (el.getAttribute('src') ?? '').split('/').slice(-2).join('/'),
      carregou: el instanceof HTMLImageElement && el.complete && el.naturalWidth > 0,
      w: el.naturalWidth ?? 0, h: el.naturalHeight ?? 0,
    })));
  await page.screenshot({ path: join(outDir, 'prod-spec008-01b-galeria-carregada.png') });
  check('P2a: galeria mostra os 6 modelos, todos 9:16',
    cartoes === 6 && nomesCartoes.every((n) => n.includes('9:16')),
    { cartoes, aberturaMs, nomes: nomesCartoes.map((n) => n.split(' (')[0]) });
  check('P2b: as 6 imagens de prova carregaram (naturalWidth > 0 — nenhum cartão em branco)',
    galeriaProvas.length === 6 && galeriaProvas.every((p) => p.carregou && p.w === 1080 && p.h === 1920),
    { provas: galeriaProvas });

  // ---------- P3/P4: personalizar (sem foto) e frase longa ----------
  await page.getByRole('button', { name: /Avançar para Personalizar/i }).click();
  await page.waitForSelector('#templates-nome', { timeout: 30000 });
  await page.locator('#templates-nome').fill('Ana Maria Souza');
  await page.locator('#templates-datas').fill('* 01/01/1950 — † 01/01/2020');
  await page.locator('#templates-mensagem').fill('Saudades eternas. Sua luz continua guiando nossos passos todos os dias.');
  await page.waitForSelector('img[alt^="Prévia da vinheta"]', { timeout: 30000 });
  await page.waitForFunction(() => {
    const el = document.querySelector('img[alt^="Prévia da vinheta"]');
    return Boolean(el && el.complete && el.naturalWidth > 0);
  }, null, { timeout: 30000 });
  const previa = await page.evaluate(() => {
    const img = document.querySelector('img[alt^="Prévia da vinheta"]');
    const diagEl = document.querySelector('[data-previa-diagnostico]');
    const diag = diagEl ? JSON.parse(diagEl.getAttribute('data-previa-diagnostico') || 'null') : null;
    return { naturalWidth: img?.naturalWidth ?? 0, naturalHeight: img?.naturalHeight ?? 0, diagnostico: diag };
  });
  await page.screenshot({ path: join(outDir, 'prod-spec008-02-personalizar-sem-foto.png') });
  check('P3: prévia real 1080×1920 e sem foto o placeholder do modelo é usado',
    previa.naturalWidth === 1080 && previa.naturalHeight === 1920 && previa.diagnostico?.usouPlaceholder === true,
    { w: previa.naturalWidth, h: previa.naturalHeight, usouPlaceholder: previa.diagnostico?.usouPlaceholder });

  const antesLongo = await page.evaluate(() => {
    const el = document.querySelector('[data-previa-diagnostico]');
    return el ? JSON.parse(el.getAttribute('data-previa-diagnostico') || 'null') : null;
  });
  await page.locator('#templates-mensagem').fill(FRASE_LONGA_B3);
  const fraseDigitada = await page.locator('#templates-mensagem').inputValue();
  await page.waitForFunction((antes) => {
    const el = document.querySelector('[data-previa-diagnostico]');
    const d = el ? JSON.parse(el.getAttribute('data-previa-diagnostico') || 'null') : null;
    return d && d.layout && JSON.stringify(d.layout.blocos) !== antes;
  }, JSON.stringify(antesLongo?.layout?.blocos ?? []), { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(600);
  const depoisLongo = await page.evaluate(() => {
    const el = document.querySelector('[data-previa-diagnostico]');
    return el ? JSON.parse(el.getAttribute('data-previa-diagnostico') || 'null') : null;
  });
  const blocoFraseAntes = antesLongo?.layout?.blocos?.find((b) => b.campo === 'frase');
  const blocoFraseDepois = depoisLongo?.layout?.blocos?.find((b) => b.campo === 'frase');
  const encolheu = Boolean(blocoFraseAntes && blocoFraseDepois && blocoFraseDepois.tamanho < blocoFraseAntes.tamanho);
  const fraseDesenhada = normalizar((blocoFraseDepois?.linhas ?? []).join(' '));
  const textoPreservado = fraseDesenhada === normalizar(fraseDigitada);
  await page.screenshot({ path: join(outDir, 'prod-spec008-03-texto-longo.png') });
  check('P4a: frase longa encolhe a fonte sem estourar',
    encolheu && depoisLongo?.layout?.cabe === true && depoisLongo?.layout?.estourou === false,
    { antes: blocoFraseAntes ? { px: blocoFraseAntes.tamanho, linhas: blocoFraseAntes.linhas.length } : null,
      depois: blocoFraseDepois ? { px: blocoFraseDepois.tamanho, linhas: blocoFraseDepois.linhas.length } : null,
      cabe: depoisLongo?.layout?.cabe, estourou: depoisLongo?.layout?.estourou });
  check('P4b (r3): texto DESENHADO preserva o DIGITADO (zero perda)', textoPreservado,
    { digitadoChars: [...fraseDigitada].length, desenhadoChars: [...fraseDesenhada].length });

  // ---------- P5: os 6 modelos, frase longa, pixels e capturas ----------
  await page.getByRole('button', { name: /Voltar aos Modelos/i }).click();
  await page.waitForSelector('button[aria-pressed]', { timeout: 30000 });
  const previas = [];
  for (let i = 0; i < 6; i++) {
    const cartao = page.locator('button[aria-pressed]').nth(i);
    const esperado = await cartao.getAttribute('data-modelo');
    await cartao.click();
    await cartao.dblclick();
    await page.waitForSelector('#templates-nome', { timeout: 30000 });
    await page.locator('#templates-nome').fill('Ana Maria Souza');
    await page.locator('#templates-datas').fill('* 01/01/1950 — † 01/01/2020');
    await page.locator('#templates-mensagem').fill(FRASE_LONGA_B3);
    const fraseEsperadaNorm = normalizar(FRASE_LONGA_B3);
    await page.waitForFunction(({ id, frase }) => {
      const el = document.querySelector('img[alt^="Prévia da vinheta"]');
      const d = document.querySelector('[data-previa-diagnostico]');
      if (!el || !el.complete || el.naturalWidth === 0 || !d) return false;
      try {
        const diag = JSON.parse(d.getAttribute('data-previa-diagnostico') || 'null');
        if (diag?.templateId !== id) return false;
        const bloco = (diag?.layout?.blocos ?? []).find((b) => b.campo === 'frase');
        return Boolean(bloco) && bloco.linhas.join(' ').replace(/\s+/g, ' ').trim() === frase;
      } catch { return false; }
    }, { id: esperado, frase: fraseEsperadaNorm }, { timeout: 30000 });
    const info = await page.evaluate(() => {
      const img = document.querySelector('img[alt^="Prévia da vinheta"]');
      const diagEl = document.querySelector('[data-previa-diagnostico]');
      const d = diagEl ? JSON.parse(diagEl.getAttribute('data-previa-diagnostico') || 'null') : null;
      let pixelsTexto = null;
      if (img && d?.layout?.blocos && img.complete && img.naturalWidth > 0) {
        const cv = document.createElement('canvas');
        cv.width = img.naturalWidth; cv.height = img.naturalHeight;
        const c = cv.getContext('2d', { willReadFrequently: true });
        c.drawImage(img, 0, 0);
        const rgb = (hex) => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
        const porBloco = {};
        for (const b of d.layout.blocos) {
          const [r, g, bl] = rgb(b.cor);
          const x0 = Math.max(0, Math.floor(d.zona.x));
          const y0 = Math.max(0, Math.floor(b.y));
          const w = Math.min(cv.width - x0, Math.ceil(d.zona.largura));
          const h = Math.min(cv.height - y0, Math.ceil(b.altura));
          const data = c.getImageData(x0, y0, Math.max(1, w), Math.max(1, h)).data;
          let n = 0;
          for (let k = 0; k < data.length; k += 4) {
            if (Math.abs(data[k] - r) <= 10 && Math.abs(data[k + 1] - g) <= 10 && Math.abs(data[k + 2] - bl) <= 10) n += 1;
          }
          porBloco[b.campo] = n;
        }
        pixelsTexto = porBloco;
      }
      return { w: img?.naturalWidth ?? 0, h: img?.naturalHeight ?? 0, templateId: d?.templateId,
        zona: d?.zona, layout: d?.layout ?? null, pixelsTexto, dataUrl: img ? img.src : null };
    });
    const pngBase64 = info.dataUrl?.split(',')[1] ?? '';
    const pngFile = join(outDir, `prod-spec008-06-modelo-${i + 1}-${esperado}.png`);
    writeFileSync(pngFile, Buffer.from(pngBase64, 'base64'));
    previas.push({ ...info, dataUrl: undefined, pngFile });
    await page.evaluate(() => {
      document.querySelector('img[alt^="Prévia da vinheta"]')?.scrollIntoView({ block: 'center' });
    });
    await page.waitForTimeout(150);
    await page.screenshot({ path: join(outDir, `prod-spec008-07-tela-modelo-${i + 1}.png`) });
    await page.getByRole('button', { name: /Voltar aos Modelos/i }).click();
    await page.waitForSelector('button[aria-pressed]', { timeout: 30000 });
  }
  const hashesModelos = previas.map((p) => createHash('sha256').update(readFileSync(p.pngFile)).digest('hex'));
  const digitadaNorm = normalizar(FRASE_LONGA_B3);
  check('P5a: os 6 modelos renderizam 1080×1920 com zona, cabe=true e sem estouro',
    previas.length === 6 && previas.every((p) => p.w === 1080 && p.h === 1920 && p.templateId && p.zona
      && p.layout?.cabe === true && p.layout?.estourou === false),
    { modelos: previas.map((p) => ({ id: p.templateId, w: p.w, h: p.h, cabe: p.layout?.cabe })) });
  check('P5b: capturas por modelo são distintas (sha256 únicos)', new Set(hashesModelos).size === 6,
    { hashes: hashesModelos.map((h) => h.slice(0, 12)) });
  check('P5c: pixels de texto em TODOS os blocos (nome/datas/frase — inclui estilo6)',
    previas.every((p) => {
      const px = p.pixelsTexto ?? {};
      const campos = (p.layout?.blocos ?? []).map((b) => b.campo);
      return campos.length >= 3 && campos.every((c) => (px[c] ?? 0) > 50);
    }),
    { pixels: previas.map((p) => ({ id: p.templateId, px: p.pixelsTexto })) });
  check('P5d (r3): frase longa — zero perda nos 6 modelos',
    previas.every((p) => {
      const bloco = (p.layout?.blocos ?? []).find((b) => b.campo === 'frase');
      return bloco && normalizar(bloco.linhas.join(' ')) === digitadaNorm;
    }),
    { digitadaChars: [...digitadaNorm].length,
      porModelo: previas.map((p) => {
        const bloco = (p.layout?.blocos ?? []).find((b) => b.campo === 'frase');
        const desenhada = normalizar((bloco?.linhas ?? []).join(' '));
        return { id: p.templateId, px: bloco?.tamanho, linhas: bloco?.linhas.length,
          chars: [...desenhada].length, perda: [...digitadaNorm].length - [...desenhada].length };
      }) });

  // ---------- P8 ----------
  check('P8: zero erro de console na navegação completa', consoleErrors.length === 0,
    { consoleErrors: consoleErrors.slice(0, 3) });

  const passed = results.filter((r) => r.ok).length;
  resumo.resumo = { pass: passed, total: results.length };
  resumo.abertura_ms = aberturaMs;
  writeFileSync(join(outDir, 'e2e_spec008_prod_resultado.json'), JSON.stringify(resumo, null, 2));
  console.log(`\n${passed}/${results.length} PASS`);
  await browser.close();
  process.exit(passed === results.length ? 0 : 1);
} catch (err) {
  console.error('ERRO FATAL:', err?.stack ?? err?.message ?? err);
  resumo.erro = String(err?.message ?? err);
  writeFileSync(join(outDir, 'e2e_spec008_prod_resultado.json'), JSON.stringify(resumo, null, 2));
  try { await browser.close(); } catch { /* já fechado */ }
  process.exit(1);
}
