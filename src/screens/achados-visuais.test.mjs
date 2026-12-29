import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

/**
 * Achados "corrigir agora" da revisão visual do frontend (cartão t_b7dc6e55).
 * Um teste por item: as travas que não podem regredir.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(here, '..');
const repoRoot = path.resolve(srcRoot, '..');
const read = (rel) => readFile(path.resolve(repoRoot, rel), 'utf8');

test('1 chat mobile: contêiner usa 100dvh descontando o header de 77px; viewport com interactive-widget', async () => {
  const chat = await read('src/screens/ChatScreen.tsx');
  assert.ok(chat.includes('h-[calc(100dvh-77px)] md:h-screen'), 'contêiner do chat desconta o header de 77px em 100dvh');
  assert.equal(chat.includes('calc(100vh-4rem)'), false, 'não voltou o calc(100vh-4rem) que empurra o compositor abaixo da dobra');
  const html = await read('index.html');
  assert.match(html, /name="viewport"[^>]*interactive-widget=resizes-content/);
  assert.match(html, /body class="[^"]*min-h-dvh/);
  const app = await read('src/App.tsx');
  assert.match(app, /min-h-dvh md:h-screen md:max-h-screen/, 'wrapper na altura dinâmica do viewport');
  assert.match(app, /<main className=\{`flex-1 flex flex-col min-h-0 md:h-full/, 'main flex-1/min-h-0: a altura do chat é calculada, não soma com o header');
});

test('3 erro de rede no chat: frase em PT-BR (nunca "Failed to fetch") e "Tentar novamente" com 44px', async () => {
  const { describeNetworkError, describeError } = await import('../lib/chatState.ts');
  const msg = 'Não consegui enviar. Verifique sua conexão e tente de novo.';
  assert.equal(describeNetworkError(new TypeError('Failed to fetch')), msg);
  assert.equal(describeNetworkError(Object.assign(new Error('x'), { name: 'AbortError' })), msg);
  assert.equal(describeNetworkError(new Error('rede caiu')), null);
  assert.match(describeNetworkError(new TypeError('Failed to fetch')) ?? '', /Não consegui enviar/);
  assert.equal(/Failed to fetch/.test(describeNetworkError(new TypeError('Failed to fetch')) ?? ''), false);
  assert.match(describeError(new Error('rede caiu')), /rede caiu/, 'mensagens não-rede continuam como antes');

  const chat = await read('src/screens/ChatScreen.tsx');
  assert.match(chat, /setError\(describeNetworkError\(err\) \?\? describeError\(err\)\)/, 'o run() do chat mapeia erro de rede');
  assert.match(chat, /min-h-11[^`]*\$\{CHAT_PALETTE\.erroNaBolha\}/, '"Tentar novamente" com 44px (min-h-11)');
});

test('2 (revisto 29/dez) pill "Apoiar PIX" não cobre conteúdo em 390 e NÃO aparece em Sobre', async () => {
  const app = await read('src/App.tsx');
  // RF4 (SPEC 007): 'sobre' entrou na lista — a página já tem o convite PIX no
  // card de contribuição; dois botões para a mesma ação era duplicação.
  assert.match(app, /const showPixPill = currentScreen !== 'chat'[\s\S]*?&& currentScreen !== 'templates-artes'[\s\S]*?&& currentScreen !== 'editor-perfil'[\s\S]*?&& currentScreen !== 'sobre'/);
  assert.match(app, /&& currentScreen !== 'sobre'/, 'sobre saiu do pill (RF4: duplicação removida)');
  assert.match(app, /\{showPixPill && <FloatingPixButton/, 'pill só onde não há barra fixa de ação');
  assert.match(app, /showPixPill \? 'pb-\[152px\] md:pb-0' : ''/, 'main reserva a altura do pill (96+46+folga) no celular');
  const pix = await read('src/components/PixModal.tsx');
  assert.match(pix, /FloatingPixButton[\s\S]*bottom-24 right-4/, 'pill continua com bottom-24 (96px) no celular');
});

test('4 dark mode: nav inativa e textos auxiliares >= 4.5:1 e títulos vinho com luminância (red-400)', async () => {
  const css = await read('src/index.css');
  const dark = css.slice(css.indexOf(':root'), css.indexOf('html.light'));
  // nav inativa usa --text-secondary: #A1A1A6 (7.73:1 sobre #09090B) — zinc-400
  assert.match(dark, /--text-secondary: #A1A1A6/);
  assert.equal(/--text-muted: #71717A/.test(dark), false, '--text-muted saiu de #71717A (3.87:1) no dark');
  assert.match(dark, /--text-muted: #A1A1AA/, '--text-muted dark = zinc-400 (7.76:1)');
  assert.match(dark, /--accent-wine: #F87171/, 'títulos vinho no dark = red-400 (7.19:1, antes 3.87:1)');
  // light não muda
  const light = css.slice(css.indexOf('html.light'), css.indexOf('.font-cursive'));
  assert.match(light, /--text-muted: #71717A/, 'light mantém #71717A (4.95:1 sobre #FFFFFF)');
  assert.match(light, /--accent-wine: #991B1B/, 'light mantém o vinho escuro');
  const sidebar = await read('src/components/Sidebar.tsx');
  assert.match(sidebar, /'text-secondary hover:text-primary hover:bg-surface-elevated'/, 'nav inativa usa --text-secondary');
});

test('5 formulários com nome acessível: label htmlFor+id nos campos e aria-label nos ranges e no file', async () => {
  const templates = await read('src/screens/TemplatesArtesScreen.tsx');
  for (const id of ['templates-nome', 'templates-datas', 'templates-mensagem', 'templates-cerimonia']) {
    assert.match(templates, new RegExp(`htmlFor="${id}"`), `label com htmlFor=${id}`);
    assert.match(templates, new RegExp(`id="${id}"`), `campo com id=${id}`);
  }
  const perfil = await read('src/screens/EditorPerfilScreen.tsx');
  for (const id of ['perfil-selo', 'perfil-nome', 'perfil-datas']) {
    assert.match(perfil, new RegExp(`htmlFor="${id}"`), `label com htmlFor=${id}`);
    assert.match(perfil, new RegExp(`id="${id}"`), `campo com id=${id}`);
  }
  for (const label of ['Zoom da imagem', 'Mover horizontal', 'Mover vertical']) {
    assert.match(perfil, new RegExp(`type="range"\\s+aria-label="${label}"`), `range com aria-label="${label}"`);
  }
  assert.match(perfil, /type="file"[\s\S]{0,200}aria-label="Escolher foto do ente querido/, 'input file com aria-label');
});

test('6 cartões de modelo alcançáveis por teclado: raiz <button type="button"> com aria-pressed', async () => {
  const templates = await read('src/screens/TemplatesArtesScreen.tsx');
  assert.match(templates, /<button\n?\s+key=\{tmpl\.id\}\s+type="button"\s+onClick=\{\(\) => setSelectedTemplate\(tmpl\)\}/s, 'raiz do cartão de arte é button');
  assert.match(templates, /aria-pressed=\{isSelected\}\s+aria-label=\{\`\$\{tmpl\.label\}/, 'aria-pressed + aria-label no cartão de arte');
  const perfil = await read('src/screens/EditorPerfilScreen.tsx');
  assert.match(perfil, /<button\n?\s+key=\{f\.id\}\s+type="button"\s+onClick=\{\(\) => setFrame\(f\.id\)\}/s, 'raiz do cartão de moldura é button');
  assert.match(perfil, /aria-pressed=\{isSelected\}\s+aria-label=\{\`\$\{f\.name\}/, 'aria-pressed + aria-label no cartão de moldura');
});

test('7 modal PIX é <dialog> com showModal (ESC, clique-fora, foco) e menu mobile é role=dialog com trap', async () => {
  const pix = await read('src/components/PixModal.tsx');
  assert.match(pix, /<dialog\s+ref=\{dialogRef\}/);
  assert.match(pix, /dialog\.showModal\(\)/, 'dialog nativo: foco, ESC e inerte por trás');
  assert.match(pix, /e\.target === dialogRef\.current/, 'clique-fora (backdrop) fecha');
  assert.match(pix, /openerRef\.current\?\.focus\(\)/, 'foco volta ao botão que abriu');
  assert.match(pix, /aria-label="Apoie este Memorial — PIX"/);

  const header = await read('src/components/MobileHeader.tsx');
  assert.match(header, /role="dialog"\s+aria-modal="true"\s+aria-label="Menu de navegação do Memorial"/);
  assert.match(header, /aria-expanded=\{isOpen\}\s+aria-controls="menu-mobile-fullscreen"/, '"Abrir Menu" com aria-expanded/aria-controls');
  assert.match(header, /event\.key === 'Escape'/, 'ESC fecha o menu');
  assert.match(header, /menuButtonRef\.current\?\.focus\(\)/, 'foco volta ao Abrir Menu');
  assert.match(header, /event\.key !== 'Tab' \|\| !overlay\) return;/, 'focus trap no Tab');
});

test('8 um único botão de download: sem foto fica disabled com texto honesto', async () => {
  const perfil = await read('src/screens/EditorPerfilScreen.tsx');
  assert.match(perfil, /onClick=\{handleDownload\}\s+disabled=\{!imageSrc\}/, 'download único, disabled sem foto');
  assert.match(perfil, /imageSrc \? 'Baixar Foto Pronta \(PNG 1080px\)' : 'Carregue uma foto para baixar'/, 'texto honesto sem foto');
  assert.equal(/Baixar a foto<\/span>/.test(perfil), false, 'segundo botão de download saiu');
  assert.equal(/handleSaveToHistory/.test(perfil), false, 'handler morto removido');
});

test('9 rótulos do seletor de tema não truncam: sem truncate, grid-cols-3', async () => {
  const toggle = await read('src/components/ThemeToggle.tsx');
  assert.equal(/truncate/.test(toggle), false, 'truncate saiu dos rótulos Sistema/Escuro/Claro');
  assert.match(toggle, /whitespace-nowrap">\{label\}/);
  assert.match(toggle, /grid grid-cols-3 gap-1 p-1/, 'radiogroup em 3 colunas iguais');
});

test('10 (revisto 29/dez) "Limpar cópia local" saiu do Histórico — decisão do Kevinny (RF4)', async () => {
  const hist = await read('src/screens/HistoricoScreen.tsx');
  // O botão e o diálogo de confirmação foram REMOVIDOS junto com a cópia local.
  assert.equal(/Limpar cópia local|window\.confirm\(/.test(hist), false, 'nada disso pode voltar');
  // Contraste do item 10 continua valendo para o que restou: nenhum window.confirm nativo.
  assert.equal(/window\.confirm\(/.test(hist), false, 'window.confirm nativo continua proibido');
});
