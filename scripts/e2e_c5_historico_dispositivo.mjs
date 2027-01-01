#!/usr/bin/env node
/**
 * E2E REAL do C5 (SPEC 007) — histórico permanente do visitante no navegador.
 *
 * Um único processo Node sobe tudo que o fluxo precisa:
 *  - gateway Hermes stub (contrato real do perfil memorial-atendimento);
 *  - audio-service stub (contrato real do job de vinheta, MP3 real via ffmpeg);
 *  - memorial-api REAL (dist-server, SQLite e diretório de artefatos próprios);
 *  - dist/ (build de produção) servido com proxy /api.
 *
 * Prova item por item da aceitação do cartão t_823c80d7:
 *  A. 1º acesso → conversa direta com o agente, SEM tela de login; device-id
 *     anônimo criado no localStorage.
 *  B. Conversar → o agente coleta os dados → card de confirmação aparece.
 *  C. Confirmar → vinheta gerada de verdade (job done, MP3 no servidor);
 *     referências (job + artifact_url) salvas no dispositivo.
 *  D. Ouvir → bytes do áudio entram na Cache API do navegador.
 *  D2. Arte: baixar pelo código (template + textos) salvo no dispositivo; a
 *     imagem em si NÃO é guardada, mas é re-renderizável a partir do código.
 *  E. Fechar o navegador → voltar (mesmo perfil): conversa e histórico voltam
 *     com o servidor BLOQUEADO; replay do áudio vem do cache local (latência
 *     medida, alvo p50 < 100 ms).
 *  F. Dispositivo trocado → histórico novo, sem vazamento.
 *  G. Borda R3: nenhuma credencial de serviço no cliente.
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
const API_PORT = 3431;
const WEB_PORT = 3013;
const GATEWAY_PORT = 4565;
const AUDIO_PORT = 4566;
const dir = mkdtempSync(join(tmpdir(), 'mem-c5-e2e-'));
const outDir = join(WORKSPACE, 'evidence', 'c5');
mkdirSync(outDir, { recursive: true });

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok: Boolean(ok), detail: detail ?? null });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + JSON.stringify(detail).slice(0, 300) : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- stub do gateway (envelope do agente) ---------------- */
// Card do servidor exige nome, nascimento, falecimento, cidade, velorio,
// sepultamento, mensagem e voz (validateCardData) — antes faltava `voz` e o
// buildCard dava 422, então o card nunca aparecia.
const CARD_STATE = {
  tipo_peca: 'nota',
  nome: 'Ana',
  nascimento: '01/01/1950',
  falecimento: '01/01/2020',
  cidade: 'Salvador',
  velorio: 'Capela 1, 21/12 8h',
  sepultamento: 'Cemitério Parque, 22/12 9h',
  mensagem: 'Saudades eternas',
  voz: 'voz-solene-feminina',
};
const gateway = createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    const auth = req.headers.authorization ?? '';
    if (!auth.startsWith('Bearer stub-gateway-key-0001')) { res.writeHead(401); res.end(); return; }
    let turn = 1;
    try {
      const body = JSON.parse(raw || '{}');
      const content = String(body?.messages?.[0]?.content ?? '');
      // 1ª resposta pergunta o nome; quando o visitante responde com o nome,
      // o envelope já entrega o card completo.
      turn = /Ana/i.test(content) ? 2 : 1;
    } catch { /* turno de abertura */ }
    const envelope = turn === 1
      ? {
        reply: 'Sinto muito pela sua perda. Para preparar a homenagem, quem vamos homenagear?',
        state: { tipo_peca: 'nota' },
        choices: ['Informar dados', 'Prefiro falar'],
      }
      : {
        reply: 'Obrigado. Já tenho o que preciso — confira o resumo na tela e confirme quando quiser.',
        state: CARD_STATE,
        choices: ['Tudo certo'],
      };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(envelope) } }] }));
  });
});

/* ---------------- stub do audio-service ---------------- */
const stubJobs = new Map();
const audio = createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    const auth = req.headers.authorization ?? '';
    const url = req.url ?? '';
    // Catálogo de vozes vazio = modo padrão PT-BR: é o estado real de um
    // ambiente sem catálogo homologado e libera a confirmação (VoiceMode default).
    if (req.method === 'GET' && (url === '/v1/voices' || url === '/v1/profiles')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(url === '/v1/voices' ? { voices: [] } : { profiles: [] }));
      return;
    }
    // O download do artefato de uso único é público (URL assinada), como no
    // audio-service real — o memorial-api o busca SEM Authorization.
    const d = /^\/v1\/vinheta\/(pjob_[0-9a-f]+)\.mp3$/.exec(url);
    if (d && existsSync(join(dir, `${d[1]}.mp3`))) {
      const bytes = readFileSync(join(dir, `${d[1]}.mp3`));
      res.writeHead(200, { 'content-type': 'audio/mpeg', 'content-length': String(bytes.length) });
      res.end(bytes);
      return;
    }
    if (!auth.startsWith('Bearer stub-audio-key-0001')) { res.writeHead(401); res.end(); return; }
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
    const dLate = /^\/v1\/vinheta\/(pjob_[0-9a-f]+)\.mp3$/.exec(url);
    if (dLate && existsSync(join(dir, `${dLate[1]}.mp3`))) {
      res.writeHead(200, { 'content-type': 'audio/mpeg' });
      res.end(readFileSync(join(dir, `${dLate[1]}.mp3`)));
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
  MEMORIAL_GATEWAY_API_KEY: 'stub-gateway-key-0001',
  MEMORIAL_GATEWAY_PROFILE: 'memorial-atendimento',
  AUDIO_SERVICE_ENABLED: 'true',
  AUDIO_SERVICE_URL: `http://127.0.0.1:${AUDIO_PORT}`,
  AUDIO_SERVICE_API_KEY: 'stub-audio-key-0001',
  VINHETA_CONFIRMATION_KEY: 'stub-confirmation-key-0000000000000000',
  MEMORIAL_TOOLS_KEY: 'stub-tools-key-00000000000000000000',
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

  const dispositivoA = await novoDispositivo();
  const consoleErrors = [];
  const telaDe = (page) => page.evaluate(() => document.body.innerText);

  /* ================= A: primeiro acesso, sem login ================= */
  const page = await dispositivoA.newPage();
  // Erros de console causados pelo bloqueio deliberado da API na volta (E) não
  // são defeito — qualquer outro erro conta.
  const ruidoDeRede = (t) => /ERR_CONNECTION_REFUSED|ERR_FAILED|Failed to load resource/i.test(t);
  page.on('console', (m) => { if (m.type() === 'error' && !ruidoDeRede(m.text())) consoleErrors.push(m.text().slice(0, 200)); });
  const t0 = Date.now();
  await page.goto(`${BASE}/#/chat`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-choice]', { state: 'visible', timeout: 45000 });
  const aberturaMs = Date.now() - t0;
  const textoAbertura = await telaDe(page);
  const semLoginNaTela = !/\bentrar\b|\blogin\b|\bcadastro\b|\bmagic link\b/i.test(textoAbertura);
  const deviceIdA = await page.evaluate(() => localStorage.getItem('memorial_device_v1'));
  await page.screenshot({ path: join(outDir, 'c5-01-abertura.png') });
  check('A1: 1º acesso conversa direto, SEM login na tela', aberturaMs < 5000 && semLoginNaTela && Boolean(deviceIdA), {
    aberturaMs, deviceId: deviceIdA?.slice(0, 13) + '…', semLoginNaTela,
  });

  const headerDevice = await page.evaluate(async () => {
    const res = await fetch('/api/memorial/voices');
    return res.status;
  });
  check('A2: API responde ao cliente (CORS/allow-headers do device-id ok)', headerDevice === 200, { status: headerDevice });

  /* ================= B: conversa coleta os dados ================= */
  await page.locator('[data-choice]').first().click();
  await page.locator('input[aria-label="Mensagem"]').fill('Minha mãe, dona Ana');
  await page.locator('button[aria-label="Enviar mensagem"]').click();
  await page.waitForFunction(() => document.body.innerText.includes('confira o resumo'), null, { timeout: 45000 });
  await page.waitForFunction(() => /Confira os dados/i.test(document.body.innerText), null, { timeout: 30000 });
  const textoCard = await telaDe(page);

  await page.screenshot({ path: join(outDir, 'c5-02-card.png') });
  check('B: conversa coleta os dados e o card de confirmação aparece',
    /Confira os dados/i.test(textoCard) && textoCard.includes('Ana') && textoCard.includes('Salvador'),
    { amostra: textoCard.slice(-260) });

  /* ================= C: vinheta gerada de verdade ================= */
  const btnConfirmar = page.getByRole('button', { name: 'Criar minha vinheta' });
  await btnConfirmar.waitFor({ state: 'visible', timeout: 30000 });
  await page.waitForFunction(() => {
    const b = [...document.querySelectorAll('button')].find((el) => /Criar minha vinheta/i.test(el.textContent ?? ''));
    return Boolean(b) && !b.disabled;
  }, null, { timeout: 45000 });
  const vozModoDefault = (await telaDe(page)).includes('locução padrão');
  await btnConfirmar.click();
  const tConf = Date.now();
  await page.waitForFunction(() => /Sua homenagem está pronta/i.test(document.body.innerText), null, { timeout: 120000 });
  const geracaoMs = Date.now() - tConf;
  const jobLocal = await page.evaluate(() => ({
    historico: JSON.parse(localStorage.getItem('memorial_device_history_v1') || '[]'),
    conversa: JSON.parse(localStorage.getItem('memorial_device_conversation_v1') || '[]').length,
  }));
  await page.screenshot({ path: join(outDir, 'c5-03-vinheta.png') });
  const linhaJob = jobLocal.historico[0];
  check('C: vinheta gerada (job done) e referências salvas no dispositivo',
    jobLocal.historico.length >= 1 && Boolean(linhaJob?.artifact_url) && jobLocal.conversa >= 4,
    { geracaoMs, vozModoDefault, linha: linhaJob ? { job_id: linhaJob.job_id, status: linhaJob.status, artifact_url: linhaJob.artifact_url } : null });

  /* ================= D: áudio salvo no navegador ================= */
  await page.getByRole('button', { name: /^Ouvir$/ }).first().click();
  let cacheD = { entries: 0 };
  for (let i = 0; i < 30; i++) {
    cacheD = await page.evaluate(async () => {
      if (!('caches' in window)) return { entries: 0 };
      const c = await caches.open('memorial-audio-v1');
      const keys = await c.keys();
      let bytes = 0;
      for (const k of keys) { const r = await c.match(k); if (r) bytes += (await r.blob()).size; }
      return { entries: keys.length, bytes, url: keys[0]?.url };
    });
    if (cacheD.entries > 0) break;
    await sleep(300);
  }
  await page.screenshot({ path: join(outDir, 'c5-04-audio.png') });
  check('D: bytes do áudio guardados na Cache API do navegador', cacheD.entries > 0 && cacheD.bytes > 1000, cacheD);

  /* ================= D2: arte pelo código (sem bytes de imagem) ============ */
  await page.goto(`${BASE}/#templates`, { waitUntil: 'domcontentloaded' });
  // A galeria só seleciona o template; o customizador (com os campos de texto e
  // o botão de baixar) vive na rota #templates-customizar.
  await page.evaluate(() => { window.location.hash = 'templates-customizar'; });
  await page.waitForSelector('#templates-nome', { timeout: 30000 });
  await page.locator('#templates-nome').fill('Ana');
  await page.locator('#templates-datas').fill('1950 — 2020');
  await page.locator('#templates-mensagem').fill('Saudades eternas');
  await page.locator('#templates-cerimonia').fill('Capela 1, 21/12 8h');
  const botaoBaixar = page.getByRole('button', { name: /Baixar Arte Pronta/i }).first();
  await botaoBaixar.click({ timeout: 20000 });
  await page.waitForFunction(() => Boolean(localStorage.getItem('memorial_device_arte_v1')), null, { timeout: 45000 })
    .catch(() => {});
  await page.waitForTimeout(1000);
  const arteSalva = await page.evaluate(() => JSON.parse(localStorage.getItem('memorial_device_arte_v1') || 'null'));
  const semBytesDeImagem = await page.evaluate(() => {
    let bytes = 0;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      const v = localStorage.getItem(k) ?? '';
      if (/data:image|base64,/i.test(v)) bytes += v.length;
    }
    return bytes === 0;
  });
  await page.screenshot({ path: join(outDir, 'c5-05-arte-codigo.png') });
  check('D2: código da arte salvo no dispositivo (imagem NÃO é guardada)',
    Boolean(arteSalva?.templateId) && semBytesDeImagem,
    { templateId: arteSalva?.templateId, ratio: arteSalva?.ratio, semBytesDeImagem });

  /* ================= E: fecha o navegador e volta (mesmo perfil) =========== */
  const storageFinalA = await page.evaluate(() => ({ ...localStorage }));
  await page.close();

  const page2 = await dispositivoA.newPage();
  page2.on('console', (m) => { if (m.type() === 'error' && !ruidoDeRede(m.text())) consoleErrors.push(m.text().slice(0, 200)); });
  // Servidor FORA: a fonte passa a ser o DISPOSITIVO (regra do C5).
  await page2.route('**/api/memorial/**', (route) => route.abort('connectionrefused'));
  await page2.goto(`${BASE}/#/chat`, { waitUntil: 'domcontentloaded' });
  await page2.waitForFunction(() => document.querySelectorAll('[data-author], .chat-bubble, [data-choice]').length > 0, null, { timeout: 30000 })
    .catch(() => page2.waitForFunction(() => document.body.innerText.includes('Ana'), null, { timeout: 20000 }));
  const textoVolta = await telaDe(page2);
  const voltouConversa = textoVolta.includes('Ana') && /dona Ana|Minha mãe/i.test(textoVolta);
  const deviceVolta = await page2.evaluate(() => localStorage.getItem('memorial_device_v1'));
  await page2.screenshot({ path: join(outDir, 'c5-06-volta-conversa.png') });
  check('E1: ao voltar, a conversa do dispositivo aparece (servidor bloqueado)',
    voltouConversa && deviceVolta === deviceIdA, { deviceIgual: deviceVolta === deviceIdA, amostra: textoVolta.slice(0, 200) });

  await page2.goto(`${BASE}/#/historico`, { waitUntil: 'domcontentloaded' });
  await page2.waitForFunction(() => /Salva neste navegador|Neste navegador/i.test(document.body.innerText), null, { timeout: 30000 });
  const textoHist = await telaDe(page2);
  await page2.screenshot({ path: join(outDir, 'c5-07-historico-local.png') });
  check('E2: histórico volta do dispositivo (conversa + linha de geração), servidor fora',
    /Salva neste navegador/i.test(textoHist) && /Homenagem|Ana/i.test(textoHist),
    { amostra: textoHist.slice(0, 260) });

  // E3: replay do áudio vindo do cache local, com o servidor bloqueado.
  // A tela usa `new Audio()` (não um <audio> no DOM): a prova é o botão virar
  // "Pausar" — e, com a API bloqueada, só um hit de cache consegue tocar.
  const btnOuvir = page2.getByRole('button', { name: /Ouvir/i }).first();
  let replay = { ok: false };
  if (await btnOuvir.count()) {
    const tr = Date.now();
    await btnOuvir.click();
    const tocou = await page2.waitForFunction(
      () => /Pausar/i.test(document.body.innerText),
      null,
      { timeout: 20000 },
    ).then(() => true).catch(() => false);
    replay = { ok: tocou, ms: Date.now() - tr, erroNaTela: /Não foi possível|bloqueou/i.test(await telaDe(page2)) };
  }
  const replayCache = await page2.evaluate(async () => {
    const c = await caches.open('memorial-audio-v1');
    const keys = await c.keys();
    if (keys.length === 0) return { ok: false, amostras: [] };
    const amostras = [];
    let bytes = 0;
    for (let i = 0; i < 5; i++) {
      const t = performance.now();
      const resp = await c.match(keys[0]);
      const blob = await resp.blob();
      amostras.push(Math.round(performance.now() - t));
      bytes = blob.size;
    }
    amostras.sort((a, b) => a - b);
    return { ok: bytes > 1000, p50: amostras[2], amostras, bytes };
  });
  await page2.screenshot({ path: join(outDir, 'c5-08-replay-local.png') });
  check('E3: replay do áudio pelo cache local, com o servidor fora (p50 < 100 ms)',
    replay.ok && replayCache.ok && replayCache.p50 < 100, { replay, cache: replayCache });

  const arteNaVolta = await page2.evaluate(() => JSON.parse(localStorage.getItem('memorial_device_arte_v1') || 'null'));
  check('E4: código da arte continua no dispositivo para re-render',
    Boolean(arteNaVolta?.templateId), { templateId: arteNaVolta?.templateId, ratio: arteNaVolta?.ratio });

  /* ================= F: dispositivo trocado = histórico novo ============== */
  const dispositivoB = await novoDispositivo();
  const pageB = await dispositivoB.newPage();
  await pageB.goto(`${BASE}/#/historico`, { waitUntil: 'domcontentloaded' });
  await pageB.waitForTimeout(2500);
  const isolado = await pageB.evaluate(() => ({
    device: localStorage.getItem('memorial_device_v1'),
    conversa: localStorage.getItem('memorial_device_conversation_v1'),
    historico: localStorage.getItem('memorial_device_history_v1'),
    arte: localStorage.getItem('memorial_device_arte_v1'),
  }));
  await pageB.screenshot({ path: join(outDir, 'c5-09-dispositivo-b.png') });
  check('F: dispositivo trocado = histórico novo (sem vazamento)',
    Boolean(isolado.device) && isolado.device !== deviceIdA
      && !isolado.conversa
      && JSON.parse(isolado.historico || '[]').length === 0
      && !isolado.arte,
    { deviceB: isolado.device?.slice(0, 13) + '…', conversa: isolado.conversa?.length ?? 0, historico: isolado.historico, arte: isolado.arte });

  /* ================= G: borda R3 (sem credencial no cliente) ============== */
  const clienteLocal = JSON.stringify(storageFinalA);
  const semCredencialDeServico = !/stub-audio-key|stub-gateway-key|service_role|SUPABASE_SECRET|MEMORIAL_TOOLS_KEY/i.test(clienteLocal);
  // O bundle publicado também não pode carregar segredo de serviço (borda R3).
  const { readdirSync } = await import('node:fs');
  const assets = readdirSync(join(WORKSPACE, 'dist', 'assets')).filter((f) => f.endsWith('.js'));
  const segredoNoBundle = assets.filter((f) =>
    /stub-audio-key-0001|stub-gateway-key-0001|service_role|SUPABASE_SECRET|MEMORIAL_TOOLS_KEY|voz-solene-feminina-preview-key/i
      .test(readFileSync(join(WORKSPACE, 'dist', 'assets', f), 'utf8')),
  );
  check('G: nenhuma credencial de serviço no cliente (localStorage + bundle publicado)',
    semCredencialDeServico && assets.length > 0 && segredoNoBundle.length === 0,
    { chavesLocais: Object.keys(storageFinalA), bundlesChecados: assets.length, comSegredo: segredoNoBundle });

  /* ================= fim ================= */
  check('Zero erro de console na navegação principal', consoleErrors.length === 0, { consoleErrors: consoleErrors.slice(0, 3) });

  await browser.close();
  web.close();
  gateway.close();
  audio.close();
  api.kill();

  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed}/${results.length} PASS`);
  writeFileSync(join(outDir, 'e2e_c5_resultado.json'), JSON.stringify({
    quando: new Date().toISOString(),
    base: BASE,
    resultados: results,
    resumo: { pass: passed, total: results.length },
    replay_cache_p50_ms: replayCache.p50 ?? null,
    geracao_ms: results.find((r) => r.name.startsWith('C:'))?.detail?.geracaoMs ?? null,
  }, null, 2));
  rmSync(dir, { recursive: true, force: true });
  process.exit(passed === results.length ? 0 : 1);
} catch (err) {
  console.error('ERRO FATAL:', err?.stack ?? err?.message ?? err);
  console.error('--- api log (últimas linhas) ---');
  console.error(apiLog.slice(-20).join(''));
  writeFileSync(join(outDir, 'e2e_c5_falha.json'), JSON.stringify({
    quando: new Date().toISOString(),
    erro: String(err?.message ?? err),
    resultados: results,
    api_log: apiLog.slice(-40),
  }, null, 2));
  try { await browser?.close(); } catch { /* já fechado */ }
  try { gateway.close(); audio.close(); api.kill(); web?.close(); } catch { /* já fechado */ }
  process.exit(1);
}
