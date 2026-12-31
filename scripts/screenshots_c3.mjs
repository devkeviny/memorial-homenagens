/**
 * Screenshots 390x844 do fluxo C3 (SPEC 007 RF5):
 * 1. tela de login leve (form do magic link)
 * 2. "link enviado" após pedir
 * 3. Meu Histórico logado (badge "Histórico da conta")
 * Sobe dist/ + memorial-api (Supabase ligado) e dirige com Playwright.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startStaticWithProxy } from './e2e_proxy_helper.mjs';
// playwright vive no scratch do perfil (não é dependência do projeto):
const { chromium } = await import('/opt/data/profiles/coder/home/.npm/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs');

const env = {};
for (const line of readFileSync('/opt/data/.env', 'utf8').split('\n')) {
  const m = /^([A-Z0-9_]+)="?(.*)"?$/.exec(line.trim());
  if (m) env[m[1]] = m[2];
}
const SUPABASE = env.SUPABASE_URL_MEMORIAL.replace(/\/+$/, '');
const SECRET = env.SUPABASE_SECRET_KEY_MEMORIAL;
const PUBLISHABLE = env.SUPABASE_PUBLISHABLE_KEY_MEMORIAL;
const API_PORT = 3401;
const WEB_PORT = 3001;
const dir = mkdtempSync(join(tmpdir(), 'mem-c3-shots-'));
const outDir = '/opt/projects/memorial-homenagens/.worktrees/t_894b9827/evidence/c3';
mkdirSync(outDir, { recursive: true });

const apiLog = [];
const api = spawn('node', ['dist-server/server/src/server.js'], {
  cwd: '/opt/projects/memorial-homenagens/.worktrees/t_894b9827',
  env: { ...process.env, SUPABASE_URL: SUPABASE, SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE, SUPABASE_SECRET_KEY: SECRET, MEMORIAL_DB_PATH: join(dir, 'state.db'), MEMORIAL_ARTIFACT_DIR: join(dir, 'artifacts'), PORT: String(API_PORT), NODE_ENV: 'development', AUDIO_SERVICE_ENABLED: 'false' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
api.stderr.on('data', (d) => apiLog.push(String(d)));
api.stdout.on('data', (d) => apiLog.push(String(d)));
const web = await startStaticWithProxy({ apiPort: API_PORT, port: WEB_PORT });
const BASE = `http://127.0.0.1:${WEB_PORT}`;
const email = `shots-c3-${Date.now().toString(36)}@example.com`;
let userId;
const shots = [];

async function admin(path, method = 'GET', body) {
  return fetch(`${SUPABASE}${path}`, {
    method,
    headers: { apikey: SECRET, Authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
}

try {
  for (let i = 0; i < 30; i++) {
    try { const h = await fetch(`${BASE}/api/memorial/healthz`); if (h.ok) break; } catch { /* */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  const browser = await chromium.launch({ executablePath: '/opt/hermes/tools/chromium-1254/chrome-linux-arm64/chrome' });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();

  // 1. Tela de login
  await page.goto(`${BASE}/#/entrar`, { waitUntil: 'networkidle' });
  await page.fill('#login-email', email);
  await page.screenshot({ path: join(outDir, '01-login-leve.png'), fullPage: false });
  shots.push('01-login-leve.png');

  // 2. Pedir o link (Supabase real envia; o rate limit default é 2/h, ok p/ 1)
  page.on('console', (m) => { if (m.type() === 'error') console.log('[console]', m.text().slice(0, 200)); });
  page.on('response', async (r) => { if (r.url().includes('/api/memorial/auth')) { let t=''; try { t = (await r.text()).slice(0, 250); } catch {} console.log('[api]', r.status(), r.url().split('3001')[1], t); } });
  await page.click('button[type="submit"]');
  try {
    await page.waitForSelector('text=Link enviado', { timeout: 15000 });
  } catch (e) {
    await page.screenshot({ path: join(outDir, '02-erro-envio.png') });
    throw e;
  }
  await page.screenshot({ path: join(outDir, '02-link-enviado.png') });
  shots.push('02-link-enviado.png');

  // 3. Trocar o link por sessão: extrai o token real (admin API) e abre no
  // contexto do navegador — o LoginLeveScreen processa ?token_hash= na carga.
  const link = await admin('/auth/v1/admin/generate_link', 'POST', { email, type: 'magiclink' });
  if (link.status !== 200) throw new Error('generate_link falhou: ' + JSON.stringify(link).slice(0, 150));
  userId = link.body.user?.id;
  const u = new URL(link.body.action_link);
  // Segue o redirect como o browser faria para obter a URL final com sessão:
  const followed = await fetch(link.body.action_link, { redirect: 'manual' });
  const loc = followed.headers.get('location') ?? '';
  const target = new URL(loc, SUPABASE);
  // A URL final tem #access_token=... — o LoginLeveScreen também aceita
  // token_hash; para provar o caminho do SITE, injetamos token_hash no query:
  const tokenHash = u.searchParams.get('token') ?? u.searchParams.get('token_hash');
  await page.goto(`${BASE}/#/entrar?token_hash=${tokenHash}&type=magiclink`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(2500); // verify + redirect para #/historico
  await page.screenshot({ path: join(outDir, '03-historico-logado.png') });
  shots.push('03-historico-logado.png');
  const bodyText = await page.textContent('body');
  const logado = bodyText.includes('Histórico da conta') || bodyText.includes('Sair');
  console.log(shots.map((s) => `${s}: ok`).join('\n'));
  console.log(`estado logado na tela de histórico: ${logado ? 'SIM' : 'NÃO'}`);
  await browser.close();
} catch (e) {
  console.error('ERRO SHOTS:', e.message);
  process.exitCode = 1;
} finally {
  if (userId) await admin(`/auth/v1/admin/users/${userId}`, 'DELETE');
  console.log('--- API LOG (tail) ---\n' + apiLog.slice(-15).join(''));
  api.kill('SIGTERM');
  web.close();
  rmSync(dir, { recursive: true, force: true });
}
