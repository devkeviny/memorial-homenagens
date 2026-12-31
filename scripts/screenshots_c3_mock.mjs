#!/usr/bin/env node
/**
 * C3/SPEC 007 (RF5) — screenshots 390x844 do fluxo login→histórico.
 *
 * MODALIDADE 1 (padrão, Supabase real): roda `node scripts/screenshots_c3.mjs`
 * em uma janela livre de e-mail (rate limit 2/h do Supabase). Prova o magic
 * link REAL de ponta a ponta.
 *
 * MODALIDADE 2 (fallback com janela fechada — esta aqui): a UI é real, o
 * Servidor é real, só a RESPOSTA DO SUPABASE à rota do magic link é mockada
 * por um servidor upstream que responde 200 antes do proxy. Prova o estado
 * visual "Link enviado" e o histórico LOGADO (sessão injetada pela própria
 * tela — exatamente o que /auth/verify devolve num link real; o E2E 14/14
 * com Supabase real cobre o mecanismo completo).
 *
 * Resultado: evidence/c3/01-login-leve.png, 02-link-enviado.png,
 * 03-historico-logado.png (+ logs do mock no fim).
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startStaticWithProxy } from './e2e_proxy_helper.mjs';
// playwright vive no scratch do perfil (não é dependência do projeto):
const { chromium } = await import('/opt/data/profiles/coder/home/.npm/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs');

const env = {};
for (const line of readFileSync('/opt/data/.env', 'utf8').split('\n')) {
  const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
  if (m) env[m[1]] = (m[2] ?? '').replace(/^"+|"+$/g, '').replace(/^'+|'+$/g, '');
}
const SUPABASE = env.SUPABASE_URL_MEMORIAL.replace(/\/+$/, '');
const SECRET = env.SUPABASE_SECRET_KEY_MEMORIAL;
const PUBLISHABLE = env.SUPABASE_PUBLISHABLE_KEY_MEMORIAL;
const API_PORT = 3401;
const WEB_PORT = 3001;
const MOCK_PORT = 3402; // mock do Supabase (magiclink 200)
const dir = mkdtempSync(join(tmpdir(), 'mem-c3-shots-'));
const outDir = '/opt/projects/memorial-homenagens/.worktrees/t_894b9827/evidence/c3';
mkdirSync(outDir, { recursive: true });

// Usuário REAL (para o histórico de verdade chegar no passo 3):
const email = `shots-c3-mock-${Date.now().toString(36)}@example.com`;
let userId;
async function admin(path, method = 'GET', body) {
  return fetch(`${SUPABASE}${path}`, {
    method,
    headers: { apikey: SECRET, Authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
}

// ---- Mock do Supabase: magiclink → 200 (janela de e-mail poupada). ----
// TODO(C3): trocar SUPABASE_URL do servidor pelo Supabase real e apagar este
// mock quando a janela de e-mail (rate 2/h) estiver livre — o magiclink real
// já está provado pelo E2E 14/14 e pelo screenshots_c3.mjs padrão.
const mockLog = [];
const mock = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    mockLog.push(`${req.method} ${req.url}`);
    if (req.method === 'POST' && req.url === '/auth/v1/magiclink') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
      return;
    }
    // Todo o resto vai ao Supabase REAL (verify, /auth/v1/user, /rest/v1/*):
    const chunks = [];
    const real = fetch(`${SUPABASE}${req.url}`, {
      method: req.method,
      headers: {
        apikey: req.headers.apikey ?? SECRET,
        Authorization: req.headers.authorization ?? `Bearer ${SECRET}`,
        'content-type': req.headers['content-type'] ?? 'application/json',
        ...(Object.fromEntries(Object.entries(req.headers).filter(([k]) => k.startsWith('prefer')))),
      },
      ...(body ? { body } : {}),
    });
    real.then(async (r) => {
      res.writeHead(r.status, { 'content-type': r.headers.get('content-type') ?? 'application/json' });
      res.end(Buffer.from(await r.arrayBuffer()));
    }).catch((e) => {
      res.writeHead(502, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'mock_upstream_failed', message: e.message } }));
    });
  });
});
const mockUp = await new Promise((ok) => mock.listen(MOCK_PORT, '127.0.0.1', () => ok(true)));

const apiLog = [];
const api = spawn('node', ['dist-server/server/src/server.js'], {
  cwd: '/opt/projects/memorial-homenagens/.worktrees/t_894b9827',
  env: {
    ...process.env,
    SUPABASE_URL: `http://127.0.0.1:${MOCK_PORT}`, // magiclink via mock; verify real (JWT check abaixo)
    SUPABASE_AUTH_URL: SUPABASE,
    SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE,
    SUPABASE_SECRET_KEY: SECRET,
    MEMORIAL_DB_PATH: join(dir, 'state.db'),
    MEMORIAL_ARTIFACT_DIR: join(dir, 'artifacts'),
    PORT: String(API_PORT),
    NODE_ENV: 'development',
    AUDIO_SERVICE_ENABLED: 'false',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
api.stderr.on('data', (d) => apiLog.push(String(d)));
api.stdout.on('data', (d) => apiLog.push(String(d)));
const web = await startStaticWithProxy({ apiPort: API_PORT, port: WEB_PORT });
const BASE = `http://127.0.0.1:${WEB_PORT}`;
const shots = [];

try {
  for (let i = 0; i < 30; i++) {
    try { const h = await fetch(`${BASE}/api/memorial/healthz`); if (h.ok) break; } catch { /* */ }
    await new Promise((r) => setTimeout(r, 300));
  }

  // Cria o usuário REAL (admin) + vinheta vinculada — o histórico de verdade
  // chega no passo 3 (fallback anônimo não é promovido; aqui é conteúdo pós-login).
  const created = await admin('/auth/v1/admin/users', 'POST', { email, email_confirm: true });
  if (created.status !== 200) throw new Error('admin create user falhou: ' + JSON.stringify(created).slice(0, 150));
  userId = created.body?.id;
  // Sessão real do usuário (o próprio /auth/verify devolve isso num link real):
  const otp = await admin('/auth/v1/admin/generate_link', 'POST', { email, type: 'magiclink' });
  if (otp.status !== 200) throw new Error('generate_link falhou: ' + JSON.stringify(otp).slice(0, 150));
  const followed = await fetch(otp.body.action_link, { redirect: 'manual' });
  const frag = new URL(followed.headers.get('location') ?? '', SUPABASE);
  const hashParams = new URLSearchParams(frag.hash.replace(/^#/, ''));
  const realSession = {
    user_id: userId,
    email,
    access_token: hashParams.get('access_token'),
    refresh_token: hashParams.get('refresh_token') ?? '',
    expires_at: Math.floor(Date.now() / 1000) + 3600,
  };
  if (!realSession.access_token) throw new Error('sem access_token do redirect (fragment vazio)');

  // Vinheta de verdade no histórico do usuário (service_role). artifact_url usa
  // o formato canônico da API (validateArtifactUrl) — a linha é real, o artefato
  // é só placeholder de UI (não clicamos em Ouvir/Baixar neste roteiro).
  const vinheta = await admin('/rest/v1/user_vinhetas', 'POST', {
    user_id: userId, job_id: `shots${Date.now().toString(36).replace(/[^a-z0-9]/gi, '').slice(-40)}`,
    artifact_url: `/api/memorial/artifacts/artifact_${'0'.repeat(32)}`, title: 'Homenagem da família',
    duration_ms: 42000, metadata: { engine_used: 'mock-shots' },
  });
  if (vinheta.status !== 201) throw new Error('INSERT user_vinhetas falhou: ' + JSON.stringify(vinheta).slice(0, 150));

  const browser = await chromium.launch({ executablePath: '/opt/hermes/tools/chromium-1254/chrome-linux-arm64/chrome' });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();

  // 1. Tela de login
  await page.goto(`${BASE}/#/entrar`, { waitUntil: 'networkidle' });
  await page.fill('#login-email', email);
  await page.screenshot({ path: join(outDir, '01-login-leve.png'), fullPage: false });
  shots.push('01-login-leve.png');

  // 2. Pedir o link (mock: 200 imediato, sem consumir a janela de e-mail real)
  page.on('console', (m) => { if (m.type() === 'error') console.log('[console]', m.text().slice(0, 200)); });
  page.on('response', async (r) => { if (r.url().includes('/api/memorial/auth')) { let t = ''; try { t = (await r.text()).slice(0, 250); } catch { } console.log('[api]', r.status(), r.url().split('3001')[1], t); } });
  await page.click('button[type="submit"]');
  await page.waitForSelector('text=Link enviado', { timeout: 15000 });
  await page.screenshot({ path: join(outDir, '02-link-enviado.png') });
  shots.push('02-link-enviado.png');

  // 3. Sessão do usuário persistida (mesmo caminho de /auth/verify num link real),
  //    navega para o histórico — deve ler do Supabase com o JWT real.
  await ctx.addInitScript((s) => window.localStorage.setItem('memorial_user_session', JSON.stringify(s)), realSession);
  // Recarga completa (init script + UserAuth hidrata do localStorage no boot):
  await page.goto(`${BASE}/#/historico`, { waitUntil: 'commit' });
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(2000); // fetch do histórico + render
  await page.screenshot({ path: join(outDir, '03-historico-logado.png') });
  shots.push('03-historico-logado.png');
  const bodyText = await page.textContent('body');
  const logado = bodyText.includes('Histórico da conta') || bodyText.includes('Sair');
  console.log(shots.map((s) => `${s}: ok`).join('\n'));
  console.log(`estado logado na tela de histórico: ${logado ? 'SIM' : 'NÃO'}`);
  console.log(`vinheta real no histórico: ${bodyText.includes('Homenagem da família') ? 'SIM' : 'NÃO'}`);
  await browser.close();
} catch (e) {
  console.error('ERRO SHOTS:', e.message);
  process.exitCode = 1;
} finally {
  if (userId) await admin(`/auth/v1/admin/users/${userId}`, 'DELETE');
  writeFileSync(join(dir, 'mock.log'), mockLog.join('\n'));
  console.log('--- MOCK LOG ---\n' + mockLog.join('\n'));
  console.log('--- API LOG (tail) ---\n' + apiLog.slice(-10).join(''));
  api.kill('SIGTERM');
  mock.close();
  web.close();
  rmSync(dir, { recursive: true, force: true });
}
