import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

/**
 * SPEC 008 p2 (02/01/2027, pedido do Kevinny): o agente SUGERE a foto no chat
 * e o chat abre uma zona de upload leiga no fluxo; a página "Personalizar
 * Homenagem" mostra TODOS os dados (pelo site ou pelo agente) num lugar só.
 * Estes testes leem o CÓDIGO REAL das telas — a garantia é sobre o que está
 * em produção, não sobre uma cópia.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const chat = await readFile(path.join(here, 'ChatScreen.tsx'), 'utf8');
const artes = await readFile(path.join(here, 'TemplatesArtesScreen.tsx'), 'utf8');
const modal = await readFile(path.join(here, '..', 'components', 'ImageTouchModal.tsx'), 'utf8');

test('ChatScreen: lê pedir_foto da resposta e abre a zona de upload no fluxo', () => {
  assert.match(chat, /import[\s\S]*readPedirFoto[\s\S]*from '\.\.\/lib\/whatsappChat'/);
  assert.match(chat, /setPedirFoto\(readPedirFoto\(result\)\)/, 'a marca do agente é lida da resposta');
  assert.match(chat, /const \[pedirFoto, setPedirFoto\] = useState\(false\)/, 'nasce desligada (envelope antigo = sem zona)');
  assert.match(chat, /data-upload-zone="pedir-foto"/, 'zona de upload no balão/fluxo do chat');
});

test('ChatScreen: zona é leiga — área grande, toque único, accept image/*, sem X/Y', () => {
  const zona = chat.slice(chat.indexOf('data-upload-zone="pedir-foto"') - 600, chat.indexOf('data-upload-zone="pedir-foto"') + 1400);
  assert.match(zona, /min-h-28/, 'área grande de toque');
  assert.match(zona, /accept="image\/\*"/, 'escolhe só imagem');
  assert.match(zona, /Toque aqui para enviar a foto dele\(a\)/, 'texto leigo no botão');
  assert.match(zona, /type="button"/, 'toque único abre o escolhedor');
  assert.match(zona, /onClick=\{\(\) => photoZoneInputRef\.current\?\.click\(\)\}/, 'a área inteira é clicável');
  assert.match(zona, /É opcional — se preferir, pode seguir sem foto\./, 'regra do operador 01/01: sugere, nunca exige');
  assert.match(chat, /\{pedirFoto && !attachedPhoto && !card && \(/, 'a zona some quando a foto já foi anexada');
});

test('ChatScreen: foto da zona viaja como hoje (attachedPhoto → fotoUrl no payload)', () => {
  assert.match(chat, /onChange=\{onPhotoSelected\}/, 'mesmo handler do botão "Anexar foto"');
  assert.match(chat, /fotoUrl: attachedPhoto/, 'payload inalterado: a foto nunca vai ao servidor');
  // O modal de enquadramento abre na hora ao escolher a foto (mesmo fluxo de antes).
  assert.match(chat, /ImageTouchModal[\s\S]*aspectRatio=\{1\}[\s\S]*Ajustar foto do memorial/);
  // Leigo: o chat não tem controle de X/Y (só arrastar + zoom no modal).
  assert.equal(/foto_pos_x|fotoPosX|pos_x/.test(chat), false, 'zero X/Y no chat');
  assert.equal(/type="range"/.test(chat), false, 'sem slider de posição no chat');
  assert.match(modal, /type="range"/, 'o modal tem o zoom');
  // Enquadramento único (Sage, comentários 355 + 358): o modal transporta o
  // `posX/posY` INTERNO (persistência foto_pos_x/y do código da arte), mas a
  // UI continua leiga: zero rótulo X/Y para o visitante.
  const modalLabels = [...modal.matchAll(/aria-label="([^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(
    modalLabels.filter((l) => /x|y|mover|posi/i.test(l) && !/aproximar/i.test(l)),
    [],
    'o modal não pede X/Y ao visitante (só Aproximar/Afastar e arrastar)',
  );
  assert.equal(/Mover horizontal|Mover vertical/i.test(modal), false, 'sem eixo X/Y no modal');
  assert.equal(/pos_x|pos_y/.test(modal), false, 'o modal não expõe pos_x/pos_y — só campos internos');
});

test('ChatScreen: novo turno não carrega o pedido de foto do turno anterior', () => {
  const sendText = chat.slice(chat.indexOf('const sendText'), chat.indexOf('const sendText') + 2500);
  assert.match(sendText, /setPedirFoto\(false\)/, 'o pedido é do turno; o agente pede de novo se quiser');
});

test('Personalizar Homenagem: dados do agente voltam preenchidos por TODOS os caminhos', () => {
  assert.match(artes, /artesPrefillDaSessao\(state\)/, 'progresso do agente / card do site → prefill');
  assert.match(artes, /arteCodigoPrefill\(salvo\.arte\)/, 'código salvo por salvar_arte → prefill');
  // Regressão: o retorno cedo do card incompleto escondia o arte do agente.
  assert.equal(/const card = hydrateSession\(state\)\.card;[\s\S]{0,80}if \(!card\) return;/.test(artes), false,
    'sem card completo, o arte do agente ainda precisa preencher');
  // Os 4 campos + modelo + enquadramento são restaurados do código do agente.
  const bloco = artes.slice(artes.indexOf('arteCodigoPrefill(salvo.arte)'), artes.indexOf('arteCodigoPrefill(salvo.arte)') + 1400);
  for (const campo of ['codigo.nome', 'codigo.datas', 'codigo.mensagem', 'codigo.cerimonia', 'codigo.templateId', 'codigo.fotoZoom']) {
    assert.ok(bloco.includes(campo), `campo restaurado: ${campo}`);
  }
  assert.match(artes, /setPrefilled\(true\)[\s\S]*artesPrefillDaSessao|artesPrefillDaSessao[\s\S]*setPrefilled\(true\)/);
});
