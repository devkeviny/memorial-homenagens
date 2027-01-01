import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

/**
 * RF6 do SPEC 007 (ciclo C4) — animações estilo WhatsApp.
 * Um teste por regra do ciclo, medida sobre o código REAL da tela:
 * entrada de balão, indicador animado, choices e `prefers-reduced-motion`.
 */

const read = (rel) => readFile(new URL(rel, import.meta.url), 'utf8');

test('RF6.1 entrada do balão: slide+fade curto (150–250 ms), easing natural', async () => {
  const chat = await read('./ChatScreen.tsx');
  const motion = await read('../lib/chatMotion.ts');
  // duração vinda do token único (não espalhado na tela)
  assert.match(motion, /durationMs: 200/, 'balão com duração de 200 ms (alvo do RF6: 150–250)');
  assert.ok(motion.includes('[0.22, 1, 0.36, 1]'), 'easing natural (ease-out acentuado)');
  assert.match(chat, /initial=\{reduzirMovimento \? false : \{ opacity: 0, y: 10, scale: 0\.98 \}\}/, 'entrada slide+fade preservada');
  assert.match(chat, /transition=\{ehAbertura \? \{ duration: 0 \} : \{ duration: msToSeconds\(CHAT_MOTION\.bubble\.durationMs\), ease: CHAT_EASE \}\}/, 'duração e easing vêm dos tokens');
  // abertura pronta (RF1) não anima: primeiro paint sem fade
  assert.ok(chat.includes('const ehAbertura = aberturaIds.current?.has(message.id) ?? false;'), 'balões do 1º paint ficam fora da animação');
  assert.ok(chat.includes('aberturaIds.current = new Set(messages.map(m => m.id))'), 'o conjunto da abertura guarda os ids do 1º paint');
});

test('RF6.2 indicador "o agente está escrevendo…": 3 pontos em onda (CSS puro), sem rAF', async () => {
  const chat = await read('./ChatScreen.tsx');
  const dots = await read('../components/ChatTypingDots.tsx');
  const css = await read('../index.css');
  const motion = await read('../lib/chatMotion.ts');
  const label = await read('../lib/whatsappChat.ts');
  // frase acessível e ganchos de acessibilidade (no componente dos pontos)
  assert.ok(label.includes("CHAT_WRITING_LABEL = 'o agente está escrevendo…'"), 'rótulo acessível do indicador');
  assert.ok(chat.includes('label={CHAT_WRITING_LABEL}'), 'a bolha do turno usa a frase que o RF6 nomeia');
  assert.ok(dots.includes('role="status"'), 'role=status mantido (R4 do SPEC)');
  assert.ok(dots.includes('aria-live="polite"'), 'aria-live mantido');
  assert.ok(dots.includes('aria-label={label}'), 'o indicador anuncia a espera para leitor de tela');
  assert.ok(chat.includes('data-typing-indicator="agent"'), 'indicador mantém o gancho de teste');
  // 3 pontos vindos do token, renderizados em CSS puro (sem framer/rAF)
  assert.match(motion, /dots: 3/, 'token do RF6 fixa 3 pontos');
  assert.ok(dots.includes('{[0, 1, 2].map(dot => ('), 'três pontos no componente');
  assert.ok(dots.includes('className={`chat-typing-dot ${dotSize} rounded-full ${dotClassName}`}'), 'pontos usam a classe CSS animada');
  assert.equal(/motion\.span/.test(chat), false, 'nenhum motion.span (rAF por quadro) sobrando na tela');
  assert.equal(/motion\./.test(dots), false, 'o indicador não usa framer-motion (só CSS)');
  assert.match(css, /\.chat-typing-dot \{[\s\S]*?animation: chat-typing-dot 1\.2s cubic-bezier\(0\.22, 1, 0\.36, 1\) infinite/, 'ciclo de 1,2 s em onda');
  assert.match(css, /\.chat-typing-dot:nth-child\(2\) \{ animation-delay: 0\.15s; \}/, 'pontos defasados (onda)');
  assert.match(css, /\.chat-typing-dot:nth-child\(3\) \{ animation-delay: 0\.3s; \}/, 'terceiro ponto defasado');
  // só transform/opacity são animados (sem layout thrash)
  assert.match(css, /@keyframes chat-typing-dot \{[\s\S]*?transform: translateY\(-3px\); opacity: 1;[\s\S]*?\}/, 'animação só de transform+opacity');
  assert.match(css, /\.chat-typing-bubble \{[\s\S]*?animation: chat-typing-in 0\.15s/, 'a bolha do indicador entra em 150 ms');
  assert.ok(chat.includes('chat-typing-bubble'), 'a bolha do indicador usa a classe de entrada');
  // RF6: o mesmo indicador vale para TODOS os estados de espera
  const usos = chat.match(/<ChatTypingDots /g) ?? [];
  assert.ok(usos.length >= 3, `indicador reutilizado nos outros estados de espera (${usos.length} usos)`);
  assert.ok(chat.includes('label="Preparando sua homenagem…"'), 'espera do job usa os pontos');
  assert.ok(chat.includes('label="Carregando o áudio…"'), 'espera do áudio usa os pontos');
});

test('RF6.3 choices: entrada em cascata + hover/press sutis', async () => {
  const chat = await read('./ChatScreen.tsx');
  const motion = await read('../lib/chatMotion.ts');
  assert.match(motion, /durationMs: 160/, 'entrada do botão em 160 ms');
  assert.match(motion, /staggerMs: 35/, 'cascata de 35 ms entre botões');
  assert.match(motion, /hoverLift: -1/, 'hover sutil: 1 px para cima');
  assert.match(motion, /pressScale: 0\.97/, 'press sutil: 0.97 (igual ao :active do site)');
  assert.match(chat, /whileHover=\{reduzirMovimento \|\| busy \? undefined : \{ y: CHAT_MOTION\.choice\.hoverLift \}\}/, 'hover do botão desligado quando reduzido/ocupado');
  assert.match(chat, /whileTap=\{reduzirMovimento \? undefined : \{ scale: CHAT_MOTION\.choice\.pressScale \}\}/, 'press do botão');
  assert.match(chat, /delay: choiceDelaySeconds\(index\)/, 'cascata vem do helper (teto de 3 posições)');
  assert.match(motion, /Math\.min\(index, 3\)/, 'atraso de cascata com teto — lista grande não vira espera');
  // alvo de toque e classes não mudaram
  assert.match(chat, /data-choice=\{choice\.id\}/, 'gancho do botão preservado');
  assert.match(chat, /min-h-11 px-4 py-2\.5 rounded-full text-\[15px\] font-semibold border border-hairline/, 'alvo de 44 px e estilo intactos');
});

test('RF6.4 prefers-reduced-motion: sem animação no JS e no CSS', async () => {
  const chat = await read('./ChatScreen.tsx');
  const css = await read('../index.css');
  const voice = await read('../components/VoiceNote.tsx');
  assert.ok(chat.includes('useReducedMotion()'), 'tela consulta useReducedMotion');
  assert.ok(voice.includes('useReducedMotion()'), 'nota de voz consulta useReducedMotion');
  // media query no CSS desliga os pontos e a entrada da bolha
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\.chat-typing-dot \{[\s\S]*?animation: none;/, 'CSS desliga a onda dos pontos');
  assert.match(css, /\.chat-typing-bubble \{ animation: none; \}/, 'CSS desliga a entrada da bolha do indicador');
  // enquanto reduzido, os pontos continuam visíveis (nada some)
  assert.match(css, /opacity: 0\.6;/, 'pontos ficam visíveis (parados) quando reduzido');
});
