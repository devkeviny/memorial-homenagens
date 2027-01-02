import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

/**
 * Correções da auditoria adversária de UX (T2.6 — parecer do Reviewer).
 * Um teste por item P0/P1: os textos que o visitante lê e as travas de
 * acessibilidade que não podem regredir.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(here, '..');
const read = (rel) => readFile(path.resolve(srcRoot, rel), 'utf8');

async function walk(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await walk(full));
    else if (/\.(ts|tsx)$/.test(entry.name)) files.push(full);
  }
  return files;
}

test('P0-1 privacidade: Home e tela Privacidade dizem a verdade (servidor, 7 dias, áudio privado)', async () => {
  const home = await read('screens/HomeScreen.tsx');
  assert.equal(home.includes('Privacidade total'), false, 'Home ainda promete "Privacidade total"');
  assert.equal(home.includes('no seu próprio navegador'), false, 'Home ainda diz que os dados ficam no navegador');
  assert.match(home, /7 dias/);
  assert.match(home, /Nada é vendido a terceiros/);

  const priv = await read('screens/PrivacidadeScreen.tsx');
  assert.equal(priv.includes('LocalStorage'), false, 'Privacidade ainda cita LocalStorage');
  assert.equal(priv.includes('Armazenamento Local no Dispositivo'), false, 'título antigo de armazenamento local');
  assert.match(priv, /ficam guardados no nosso servidor/);
  assert.match(priv, /por 7 dias/);
  assert.match(priv, /áudio é privado/i);
  assert.match(priv, /não vende, não aluga e não repassa/);
  assert.match(priv, /LGPD/);
});

test('P0-2 PIX não cobre CTA: pill acima do rodapé, fora das telas com barra fixa, conteúdo com folga', async () => {
  const app = await read('App.tsx');
  for (const screen of ['templates-artes', 'editor-perfil', 'chat']) {
    assert.ok(app.includes(`currentScreen !== '${screen}'`), `pill do PIX deveria ficar fora de ${screen}`);
  }
  const pix = await read('components/PixModal.tsx');
  assert.match(pix, /bottom-24/);
  assert.match(pix, /min-h-11/);
  for (const [file, needle] of [
    ['screens/TemplatesArtesScreen.tsx', 'pb-[96px]'],
    ['screens/EditorPerfilScreen.tsx', 'pb-[96px]'],
    ['screens/HomeScreen.tsx', 'pb-[88px]'],
  ]) {
    assert.ok((await read(file)).includes(needle), `${file} deveria reservar ${needle} para o rodapé/pill`);
  }
});

test('P0-3 confirmar música (409) tem saída: reidrata o resumo e mostra "Música:"', async () => {
  const chat = await read('screens/ChatScreen.tsx');
  assert.ok(chat.includes('isVersionConflict('), 'deveria detectar 409 de versão');
  assert.ok(chat.includes('refreshFromServer'), 'deveria reidratar do estado atual');
  assert.ok(chat.includes('VERSION_CONFLICT_NOTICE'), 'deveria avisar em linguagem de gente');
  assert.ok(chat.includes('const refreshFromServer = useCallback'), 'helper de reidratação');
  // A música aparece no resumo assim que o servidor devolve o card atualizado.
  assert.match(chat, /Música: <\/span>\{card\.musica\.titulo/);
  // Nada de "Recarregue os dados antes de salvar de novo" na cara do visitante.
  const chatState = await read('lib/chatState.ts');
  assert.equal(chatState.includes('Recarregue os dados antes de salvar de novo'), false);
});

test('P0-5 (revisto 25/dez) o chat abre com escolhas de verdade e a ação da imagem de volta', async () => {
  const chat = await read('screens/ChatScreen.tsx');
  // Ordem do Kevinny (25/dez/2026): o botão da música saiu (a escolha agora é
  // conversa). E2 do parecer do PR #9: a ação da imagem VOLTA ao chat — com os
  // dados prontos abre Postagens, sem eles avisa e oferece o botão de abrir.
  assert.equal(chat.includes('Eu quero a música'), false, 'botão antigo "Eu quero a música" ainda está no chat');
  assert.equal(chat.includes('MUSIC_ACTION_LABEL'), false);
  assert.ok(chat.includes("data-action=\"quero-imagem\""), 'a ação da imagem precisa estar no chat');
  // N1 do parecer r2: FORA do bloco das escolhas — o botão não pode sumir na
  // primeira mensagem, quando passa a abrir Postagens com o card.
  const imgBtn = chat.indexOf('data-action="quero-imagem"');
  // 25/dez/2026: os botões agora vivem presos a cada mensagem (pergunta fechada),
  // não numa fileira global que sumia no primeiro envio.
  const choicesBlock = chat.indexOf('data-choices-for=');
  assert.ok(imgBtn > 0 && choicesBlock > 0, 'ação da imagem e botões de resposta por mensagem existem');
  assert.equal(/\{choices\.length > 0 && \(/.test(chat), false, 'não voltou a fileira global de escolhas');
  const imgBlock = chat.slice(imgBtn - 900, imgBtn + 60);
  assert.equal(imgBlock.includes('data-choices-for='), false, 'o botão da imagem não está dentro do bloco de botões da mensagem');
  // renderiza SEMPRE: nada de `{card && ...}` nem `{!card && ...}` em volta
  const before = imgBlock.slice(0, imgBlock.lastIndexOf('<button'));
  assert.equal(/\{\s*!?\s*card\s*&&/.test(before), false, 'o botão da imagem não é condicional ao card (vale antes e depois dele)');
  assert.ok(chat.includes('const requestImage = () => {'), 'handler da ação da imagem');
  assert.ok(chat.includes("onNavigate('artes-submenu')"), 'a ação da imagem abre Postagens');
  assert.ok(chat.includes('IMAGE_ACTION_NOTICE'), 'sem dados, avisa em vez de abrir vazio');
  assert.ok(chat.includes("data-action=\"abrir-postagens\""), 'botão honesto de abrir Postagens');
  // As escolhas vêm do servidor (abertura) e mandam mensagem real pelo chat.
  // SPEC 007 RF1 (29/dez/2026): a abertura é PRONTA (no 1º paint, sem rede) e
  // a confirmação do servidor anexa a fala na greeting que já está na tela.
  assert.ok(chat.includes('getGreeting()'), 'abertura deve vir do servidor');
  assert.ok(chat.includes("useState<Message[]>(() => mensagemInicial())"), 'a greeting pronta nasce no 1º paint, sem esperar rede');
  assert.ok(chat.includes('data-choices-for='), 'botões por mensagem (pergunta fechada)');
  assert.ok(chat.includes('aria-label="Escolhas do atendimento"'));
  assert.match(chat, /const chooseOnMessage = \(messageId: number, choice: ChatChoice\) => \{[\s\S]{0,220}sendText\(choice\.label\)/, 'C3: clique envia o rótulo');
});

test('correção descartada (PR #20, rodada 2): o aviso vem em campo separado e vira nota discreta, nunca o texto do agente', async () => {
  const chat = await read('screens/ChatScreen.tsx');
  const shell = await read('lib/chatShell.ts');
  // O servidor manda o aviso em `correct_notice`, fora do `reply` do agente.
  assert.ok(chat.includes('readCorrectNotice('), 'o aviso é lido do campo separado `correct_notice`');
  assert.equal(/append\('assistant',\s*[^)]*correct_notice/.test(chat), false, 'o aviso nunca entra no texto do balão do agente');
  // Nota discreta: centrada, sem o peso visual de um erro, mas anunciada ao leitor de tela.
  assert.ok(chat.includes('<SystemNotice kind="info" text={correctNotice} />'), 'nota discreta como aviso de sistema (kind info)');
  assert.match(chat, /role=\{kind === 'error' \? 'alert' : 'status'\}/, 'a nota é anunciada (role status), sem peso de alerta');
  assert.ok(chat.includes('data-system-notice={kind}'), 'a nota carrega o marcador do aviso de sistema');
  assert.ok(chat.includes('role="status"'), 'avisos do sistema têm role status');
  assert.ok(shell.includes('aviso:'), 'paleta do site para a nota');
  // A nota aparece UMA vez, logo abaixo da resposta do agente, e some quando a
  // próxima mensagem é enviada.
  assert.match(chat, /const \[correctNotice, setCorrectNotice\] = useState<string \| null>\(null\);/, 'estado da nota');
  assert.match(chat, /setCorrectNotice\(readCorrectNotice\(result\) \?\? null\);/, 'a nota vem da resposta do turno (campo `correct_notice` validado pela função)');
  assert.match(chat, /if \(view\.reply\) \{[\s\S]{0,1600}setCorrectNotice/, 'a nota é setada depois que o balão do agente é exibido');
  assert.ok(chat.includes('setCorrectNotice(null)'), 'a nota some quando a próxima mensagem é enviada');
  assert.ok(chat.includes("import { renderVinheta } from '../lib/vinhetaRender'"), 'sanidade: imports da tela');
});

test('B4 (parecer PR #9) a fala espera até ~3 min, trata 429 e reconcilia ao recarregar', async () => {
  const chat = await read('screens/ChatScreen.tsx');
  const attempts = Number((chat.match(/const REPLY_AUDIO_MAX_ATTEMPTS = (\d+)/) ?? [])[1]);
  const waitMs = Number((chat.match(/const REPLY_AUDIO_POLL_MS = (\d+)/) ?? [])[1]);
  assert.ok(attempts > 0 && waitMs > 0, 'as constantes da janela de espera existem');
  assert.ok(attempts * waitMs >= 120_000, `janela de espera da fala: ${attempts * waitMs} ms (era 21 s)`);
  // R1 do parecer r3: resposta definitiva do servidor para a espera na hora —
  // 429 (limite), 404 (chave alheia/fala expirada) e 403 (artefato de outra
  // sessão). Antes só o 429 era tratado e 404/403 repetiam por ~3 min.
  assert.ok(chat.includes('isTerminalAudioStatus(status)'), 'o cliente usa o predicado dos status definitivos (429/404/403, provado em whatsappChat.test.mjs)');
  const pollFn = chat.slice(chat.indexOf('const pollReplyAudio'), chat.indexOf('const pollReplyAudio') + 2200);
  assert.ok(/if \(isTerminalAudioStatus\(status\)\) \{[\s\S]{0,160}return;/.test(pollFn), 'resposta definitiva deixa o balão sem áudio e sai do laço na hora');
  assert.ok(pollFn.includes('updateMessageAudio(messageId, { status: \'unavailable\' });'), 'resposta definitiva deixa o balão sem áudio (unavailable)');
  // a chave do áudio volta com a transcrição e o servidor é consultado de novo
  assert.ok(chat.includes('function restoreMessageAudio'), 'a chave do áudio é restaurada do sessionStorage');
  assert.ok(chat.includes('reconcilePendingAudio'), 'a fala pendente é reconciliada ao recarregar');
  assert.ok(chat.includes("message?.audio?.status === 'pending' || message?.audio?.status === 'ready'"), 'pending E ready restaurados são reconciliados com o servidor');
  // R2 do parecer r3: a transcrição não prova posse (a url gravada é relativa,
  // vale para chave alheia). O que prova é a reconciliação com o servidor, e o
  // teste daqui por diante checa isso — não um nome de variável.
  const restoreFnR2 = chat.slice(chat.indexOf('function restoreMessageAudio'), chat.indexOf('function restoreMessageAudio') + 1800);
  assert.equal(restoreFnR2.includes('provenReady'), false, 'nada de heurística de "posse provada" pela transcrição');
  assert.ok(restoreFnR2.includes('a posse') || restoreFnR2.includes('posse é a RECONCILIAÇÃO'), 'o comentário aponta a reconciliação como prova de posse');
  assert.ok(restoreFnR2.includes('status: status === \'ready\' && !temUrlServidor ? \'pending\' : status'), 'ready sem url só normaliza para pending (não é prova de posse)');
  assert.ok(chat.includes('R1 do parecer r3'), 'a consulta é quem recusa chave alheia (404/403), não a transcrição');
  const restoreFn = chat.slice(chat.indexOf('function restoreMessageAudio'), chat.indexOf('function restoreMessageAudio') + 600);
  assert.match(restoreFn, /\^chataudio_\[a-f0-9\]\{32\}\$/, 'a chave restaurada é validada antes de usar');
});

test('botões de resposta por mensagem, exemplo discreto e bola de áudio (25/dez/2026)', async () => {
  const chat = await read('screens/ChatScreen.tsx');
  // botões presos à mensagem do agente, desabilitados enquanto o chat trabalha
  assert.ok(chat.includes('data-choices-for={message.id}'), 'grupo de botões por mensagem');
  assert.ok(chat.includes('data-choice={choice.id}'), 'cada botão carrega o id da escolha');
  assert.match(chat, /disabled=\{busy\}[\s\S]{0,200}onClick=\{\(\) => chooseOnMessage\(message\.id, choice\)\}/, 'clicar envia a message da escolha');
  assert.ok(chat.includes('markChoicesUsed(messageId)'), 'botões usados são desabilitados/limpos');
  assert.equal(/setChoices\(/.test(chat), false, 'sumiu a fileira global de escolhas');
  // exemplo discreto acima da entrada, marcado e sem botão de enviar
  assert.ok(chat.includes('data-example-hint'), 'dica do exemplo');
  assert.ok(chat.includes('readAgentExample('), 'exemplo validado antes de mostrar');
  const hint = chat.slice(chat.indexOf('data-example-hint'), chat.indexOf('data-example-hint') + 500);
  assert.equal(hint.includes('onClick'), false, 'o exemplo nunca é enviado ao clicar');
  assert.ok(chat.includes('const [example, setExample] = useState<string | undefined>(undefined);'));
  // C1: trava síncrona do clique (ref) — o busy só vira true no re-render
  assert.ok(chat.includes('const choiceLock = useRef(false);'), 'trava síncrona do clique');
  assert.match(chat, /if \(busy \|\| choiceLock\.current\) return;\s*\n\s*choiceLock\.current = true;/, 'primeiro toque fecha a porta');
  assert.match(chat, /finally \{ setBusy\(false\); choiceLock\.current = false; \}/, 'trava reabre ao fim do turno');
  // C2 (26/dez/2026): anel de foco visível (só teclado) com token do site
  const posBotao = chat.indexOf('data-choice={choice.id}');
  const botao = chat.slice(posBotao - 1200, posBotao);
  assert.ok(botao.includes('CHAT_PALETTE.foco'), 'botão de escolha aplica o anel de foco do site');
  assert.match(chat, /aria-label="Mensagem"[\s\S]{0,400}CHAT_PALETTE\.foco/, 'campo de entrada aplica o anel de foco do site');
  const shell = await read('lib/chatShell.ts');
  assert.ok(shell.includes('focus-visible:ring-2') && shell.includes('focus-visible:ring-offset-2'), 'o anel do site tem ring e offset');

  // nota de voz: componente próprio, waveform REAL do áudio (não barras fixas), reduced-motion
  const voice = await read('components/VoiceNote.tsx');
  assert.ok(chat.includes('<VoiceNote'), 'a fala do agente é uma nota de voz em bolha própria');
  assert.ok(voice.includes('analyzeAudio('), 'waveform e duração tiradas da amplitude real do áudio, numa única decodificação');
  assert.ok(voice.includes('data-waveform-source='), 'expõe se a waveform veio do áudio');
  assert.ok(voice.includes('useReducedMotion()'), 'reduzir movimento é respeitado');
  assert.ok(chat.includes('useReducedMotion()'), 'reduzir movimento respeitado na tela');
  assert.match(chat, /initial=\{reduzirMovimento \? false : \{ opacity: 0, y: 10, scale: 0\.98 \}\}/, 'entrada do balão animada (desligável)');
  // aviso do sistema centrado e sem animação letra a letra
  assert.ok(chat.includes('function SystemNotice('), 'aviso do sistema centralizado');
  assert.equal(/<BlurText|import BlurText/.test(chat), false, 'sem BlurText renderizado no chat (letras soltas)');
  // falha de envio: bolha fica com "Tentar novamente"
  assert.ok(chat.includes('data-retry') && chat.includes('retryMessage('), 'estado de erro com reenvio');
  // A1 (parecer do PR #16): o link fica DENTRO da bolha do visitante, cujo fundo é
  // `--btn-action-bg` (invertido em relação ao site). Vermelho de `erro` dava
  // 2,89:1 (dark) e 2,76:1 (light). Aqui vale a cor do texto da própria bolha.
  const shellPaleta = await read('lib/chatShell.ts');
  const erroNaBolha = /erroNaBolha: '([^']+)'/.exec(shellPaleta)?.[1] ?? '';
  assert.ok(chat.includes('CHAT_PALETTE.erroNaBolha'), 'link "Tentar novamente" usa a cor do texto da bolha');
  assert.ok(erroNaBolha.includes('text-[var(--btn-action-text)]'), 'cor = --btn-action-text (19,9 / 17,72 medidos)');
  assert.ok(erroNaBolha.includes('underline'), 'lê como link');
  assert.equal(/red-\d/.test(erroNaBolha), false, 'nenhum vermelho dentro da bolha');
  const trechoRetry = chat.slice(chat.indexOf('data-retry') - 220, chat.indexOf('data-retry'));
  assert.equal(trechoRetry.includes('CHAT_PALETTE.erro}'), false, 'o link não usa mais CHAT_PALETTE.erro (vermelho)');
  // B3 (parecer do PR #16): alvo de toque do "Ouvir" >= 44x44.
  assert.match(voice, /data-voice-play[\s\S]{0,160}className=\{`relative isolate w-11 h-11 /, 'botão "Ouvir" com alvo de 44×44 px (w-11 h-11)');
  assert.equal(/w-10 h-10/.test(voice), false, 'alvo de 40×40 saiu');
  // O desenho da bolha não muda: o círculo pintado continua com 40 px dentro do alvo de 44.
  assert.match(voice, /<span aria-hidden="true" className="absolute inset-\[2px\] rounded-full bg-surface-elevated -z-10" \/>/, 'círculo desenhado de 40 px preservado dentro do alvo');
  // R1/B4 (parecer do PR #16, rodada 2): o `-z-10` do span só é pintado acima do fundo da
  // bolha se o botão criar contexto de empilhamento. Sem `isolate` (isolation: isolate) o
  // disco caía atrás da bolha e ficava 0/16 no anel r=18 (dark e light); com `isolate`, 16/16.
  assert.match(voice, /data-voice-play[\s\S]{0,160}className=\{`relative isolate w-11 h-11 /, 'botão cria contexto de empilhamento (isolate) para o disco de 40 px ser pintado');
  const botaoOuvir = /<button[\s\S]*?data-voice-play[\s\S]*?>/m.exec(voice)?.[0] ?? '';
  assert.ok(botaoOuvir.length > 0, 'botão "Ouvir" localizado para a checagem de empilhamento');
  assert.match(botaoOuvir, /isolate/, 'botão "Ouvir" com `isolate` (o `-z-10` do círculo depende disso para pintar)');
  // B2 (parecer do PR #16): variável morta removida.
  assert.equal(chat.includes('vozPendente'), false, 'vozPendente (calculada e nunca usada) removida');
  // B1 (parecer do PR #16): uma única decodificação por nota.
  assert.equal(/audioDuration\(|computeWaveform\(/.test(voice), false, 'VoiceNote não decodifica o áudio duas vezes');
  // O1 (parecer do PR #16, decisão do Kevinny 26/dez/2026): fonte do WhatsApp (Roboto)
  // no chat; o site continua com a fonte dele.
  const css = await read('index.css');
  const chatFont = /export const CHAT_FONT = '([^']+)'/.exec(shell)?.[1];
  assert.equal(chatFont, 'font-chat', 'CHAT_FONT aponta para a utilidade da fonte do chat');
  assert.match(css, /@font-face \{[^}]*font-family: 'Roboto'[^}]*\}/, 'Roboto declarada com @font-face');
  assert.match(css, /@font-face \{[^}]*font-display: swap/, 'font-display: swap (texto aparece antes da fonte)');
  assert.match(css, /src: url\('\/fonts\/roboto-latin-var\.woff2'\)/, 'fonte AUTOHOSPEDADA em public/fonts (sem Google Fonts para o chat)');
  assert.doesNotMatch(css, /@font-face \{[^}]*src: url\('https?:/, 'nenhuma @font-face remota');
  assert.match(css, /@utility font-chat \{\s*font-family: 'Roboto'/, 'utilidade font-chat usa Roboto');
  // Pesos que o chat usa (normal/semibold/bold) ficam dentro da faixa do arquivo variável.
  assert.match(css, /font-weight: 400 700;/, 'um único arquivo variável cobre 400–700 (normal, medium, bold)');
  // O contêiner RAIZ da tela (que envolve cabeçalho, lista e barra de digitação)
  // carrega a fonte; não só a lista de mensagens.
  assert.ok(chat.includes('overflow-hidden ${CHAT_FONT}`}>'), 'contêiner raiz do chat usa CHAT_FONT (tela toda)');
  assert.equal(/overflow-hidden font-sans`/.test(chat), false, 'o contêiner raiz do chat não usa mais a fonte do site');
  // Fora do chat, o site continua com Plus Jakarta Sans / Inter.
  const siteCss = css.slice(css.indexOf('@layer base'));
  assert.match(siteCss, /--font-sans: 'Plus Jakarta Sans', 'Inter'/, 'fonte do site preservada fora do chat');
  const fontsDir = path.resolve(srcRoot, '..', 'public', 'fonts');
  const fontFiles = (await readdir(fontsDir)).filter((f) => f.endsWith('.woff2'));
  assert.deepEqual(fontFiles, ['roboto-latin-var.woff2'], 'um único arquivo de fonte (latin, variável)');
  assert.ok((await readdir(fontsDir)).includes('Roboto-LICENSE.txt'), 'licença da fonte junto dos arquivos');
  // paleta: nenhum hexadecimal do WhatsApp sobrou no chat
  for (const hex of ['#0b141a', '#202c33', '#005c4b', '#d9fdd3', '#efeae2', '#00a884', '#075e54']) {
    assert.equal(chat.includes(hex), false, `cor do WhatsApp (${hex}) saiu do chat`);
  }
});

test('P0-6 reload/voltar no meio da conversa: transcrição volta e há aviso de retomada', async () => {
  const chat = await read('screens/ChatScreen.tsx');
  assert.ok(chat.includes('TRANSCRIPT_KEY'));
  assert.ok(chat.includes('restoreTranscript'));
  assert.ok(chat.includes('resumeNotice(collectedFieldLabels'));
  assert.ok(chat.includes('Retomamos seu atendimento'));
});

test('P1-1 cabeçalho usa status humano e não fica preso em "generating"', async () => {
  const chat = await read('screens/ChatScreen.tsx');
  assert.ok(chat.includes('humanStatus(status, job?.status)'));
  assert.equal(chat.includes('{status ? ` · ${status}` : \'\'}'), false, 'status cru no cabeçalho');
  // C3 (29/dez): o ramo 'done' agora também salva no histórico da conta
  // (best-effort) — o setStatus('done') continua sendo a primeira ação.
  assert.match(chat, /if \(next\.status === 'done'\) \{\s*\n\s*setStatus\('done'\);/);
});

test('P1-2 jargão técnico escondido em "Detalhes técnicos"; rótulos humanos', async () => {
  const chat = await read('screens/ChatScreen.tsx');
  assert.ok(chat.includes('Detalhes técnicos'));
  assert.ok(chat.includes('<details'));
  // Identificador do job, motor, duck e LUFS só dentro de <details>.
  const detailsBlock = chat.slice(chat.indexOf('<details'), chat.indexOf('</details>'));
  for (const tech of ['job.jobId', 'engineUsed', 'duckMeasuredDb', 'lufs']) {
    assert.ok(detailsBlock.includes(tech), `${tech} deveria ficar dentro de Detalhes técnicos`);
  }
  // Rótulos que ficam na cara do visitante.
  for (const human of ['Criar minha vinheta', 'Corrigir dados', 'Gerar arte para o Feed', 'Gerar arte para os Stories', 'Ouvir', 'Baixar']) {
    assert.ok(chat.includes(human), `rótulo humano ausente: ${human}`);
  }
  for (const jargon of ['Job mem_', 'Job {job.jobId', 'margem 150 px', '1080×1440', '1080×1920', 'Confirmar e solicitar geração']) {
    assert.equal(chat.includes(jargon), false, `jargão ainda visível: ${jargon}`);
  }
  const hist = await read('screens/HistoricoScreen.tsx');
  for (const jargon of ['memorial-api', 'Histórico do servidor', 'job {row.jobId}', 'LUFS {row.lufs}', 'duck {row.duckMeasuredDb}']) {
    assert.equal(hist.includes(jargon), false, `jargão ainda visível no histórico: ${jargon}`);
  }
  assert.ok(hist.includes('Detalhes técnicos'));
});

test('P1-3 voz é seleção com rótulo humano — nunca input de texto com slug', async () => {
  const chat = await read('screens/ChatScreen.tsx');
  assert.equal(chat.includes("{ key: 'voz'"), false, '"voz" não pode ser campo de texto livre');
  assert.ok(chat.includes('role="radiogroup"'));
  assert.ok(chat.includes("label: 'Feminina'") && chat.includes("label: 'Masculina'"));
  assert.ok(chat.includes('voiceGenderLabel(card.voz)'));
  assert.equal(chat.includes('voz-solene-'), false, 'slug de voz não pode aparecer no ChatScreen');
});

test('P1-4 datas com máscara, exemplo e erro junto ao campo', async () => {
  const chat = await read('screens/ChatScreen.tsx');
  assert.ok(chat.includes('maskDateBR(event.target.value)'));
  assert.ok(chat.includes("placeholder={isDate ? 'ex.: 05/05/1945' : undefined}"));
  assert.ok(chat.includes('dateFieldError('));
  assert.ok(chat.includes('aria-invalid'));
  assert.ok(chat.includes('inputMode={isDate ? \'numeric\' : undefined}'));
});

test('P1-5 acompanhamento automático por padrão (20 × 5 s), botões técnicos no detalhe', async () => {
  const chat = await read('screens/ChatScreen.tsx');
  assert.ok(chat.includes('const POLL_INTERVAL_MS = 5000;'));
  assert.ok(chat.includes('const POLL_MAX_ATTEMPTS = 20;'));
  assert.ok(chat.includes('setAutoPoll(true); // acompanha sozinho por padrão (20 consultas × 5 s)'));
  assert.ok(chat.includes('Estamos preparando sua homenagem'));
  assert.equal(chat.includes('Use “Consultar andamento” ou ative o acompanhamento'), false);
});

test('P1-6 painel de voz não contradiz o resumo', async () => {
  const chat = await read('screens/ChatScreen.tsx');
  assert.equal(chat.includes('o catálogo não tem voz homologada'), false);
  assert.equal(chat.includes('nenhum perfil de voz será usado'), false);
  assert.match(chat, /A narração será feita com a nossa locução padrão, na voz/);
  const voiceSel = await read('lib/voiceSelection.ts');
  assert.equal(/homologad|Fish/.test(voiceSel.split('reason:')[1] ?? ''), false, 'motivo de bloqueio não pode citar jargão');
});

test('P1-7 Postagens herdam os dados do atendimento (editáveis, sem redigitar)', async () => {
  const templates = await read('screens/TemplatesArtesScreen.tsx');
  assert.ok(templates.includes("import { MemorialApi } from '../lib/memorialApi'"));
  assert.ok(templates.includes('api.hasSession()'));
  // SPEC 008 p2 (02/01/2027): o prefill vem do card OU do progresso do agente
  // (`artesPrefillDaSessao` — dentro dela o `artesPrefill` de sempre).
  assert.ok(templates.includes('artesPrefillDaSessao(state)'));
  assert.ok(templates.includes('setPrefilled(true)'));
  assert.ok(templates.includes('Preenchemos com os dados que você já contou no atendimento'));
  // Nada de nome/data falsos pré-preenchidos na arte.
  for (const fake of ["useState('João da Silva')", "useState('* 15/04/1954  † 20/11/2026')", "useState(\n    'Combati o bom combate"]) {
    assert.equal(templates.includes(fake), false, `conteúdo fantasma ainda nos campos: ${fake}`);
  }
  // Os campos começam vazios (o exemplo só aparece como placeholder).
  for (const empty of ["useState('')", 'const [nome, setNome] = useState(\'\')']) {
    assert.ok(templates.includes(empty), `campo deveria começar vazio: ${empty}`);
  }
});

test('P1-8 barra de digitação do chat não tem PIX', async () => {
  const chat = await read('screens/ChatScreen.tsx');
  const formBlock = chat.slice(chat.indexOf('<form'), chat.indexOf('</form>'));
  assert.equal(formBlock.includes('Doe Pix'), false, 'PIX não pode ficar na barra de digitação');
  assert.equal(formBlock.includes('onOpenPix'), false, 'PIX não pode ficar na barra de digitação');
  assert.ok(formBlock.includes('aria-label="Mensagem"'));
});

test('P1-9 recorte da foto usa a caixa real do template (SPEC 008 p1); avatar/chat seguem 1:1', async () => {
  assert.ok((await read('screens/ChatScreen.tsx')).includes('aspectRatio={1}'));
  const templates = await read('screens/TemplatesArtesScreen.tsx');
  // SPEC 008 p1 (Kevinny 02/01/2027): a personalização recorta na proporção
  // REAL da caixa do template e a moldura tem a forma/raio da caixa.
  assert.ok(templates.includes('aspectRatio={template.foto.largura / template.foto.altura}'), 'aspectRatio vem da caixa do template');
  assert.ok(templates.includes('frameShape={template.foto}'), 'moldura com a forma/raio da caixa do template');
  assert.equal(templates.includes('aspectRatio={1}'), false, 'personalização não recorta mais quadrado fixo');
  assert.equal(templates.includes('aspectRatio={selectedTemplate.ratio'), false);
});

test('P1-10 alvos de toque com pelo menos 44 px nas ações principais', async () => {
  const chat = await read('screens/ChatScreen.tsx');
  assert.ok(chat.includes('w-11 h-11 flex items-center justify-center rounded-xl btn-tactile text-secondary shrink-0'), 'voltar do chat');
  assert.ok(chat.includes('w-11 h-11 flex items-center justify-center rounded-full btn-tactile shrink-0'), 'microfone/enviar');
  assert.ok(chat.includes('min-h-11 flex items-center gap-2 px-4 py-2 rounded-xl btn-tactile text-primary text-sm font-semibold'), 'anexar foto');
  assert.ok(chat.includes('min-h-11 px-4 py-2 rounded-xl btn-tactile-white text-sm font-semibold'), 'gerar artes');
  const theme = await read('components/ThemeToggle.tsx');
  assert.ok(theme.includes('min-w-11 min-h-11'));
  assert.ok(theme.includes('min-h-11 flex items-center justify-center gap-1.5'));
  const sidebar = await read('components/Sidebar.tsx');
  assert.ok(sidebar.includes('min-h-11 flex items-center gap-4 px-4 py-3 rounded-full'));
});

test('B1 recorte em cover: usa dimensões naturais e cobre o quadro (sem faixas pretas)', async () => {
  const modal = await read('components/ImageTouchModal.tsx');
  assert.match(modal, /import\s*\{[^}]*coverDrawSize[^}]*\}\s*from '\.\.\/lib\/cropMath'/, 'matemática de cover do cropMath');
  assert.ok(modal.includes('img.naturalWidth || img.width'));
  assert.ok(modal.includes('coverDrawSize(naturalWidth, naturalHeight, outWidth, outHeight)'));
  // O cálculo antigo (tamanho de layout em "contain") não pode voltar.
  assert.equal(modal.includes('img.width * ratioX'), false, 'voltou a usar o tamanho de layout (contain)');
  assert.equal(modal.includes('img.height * ratioY'), false, 'voltou a usar o tamanho de layout (contain)');
  // O zoom/arrasto do visitante continua entrando depois da escala base.
  const block = modal.slice(modal.indexOf('const naturalWidth = img.naturalWidth'), modal.indexOf('ctx.restore();'));
  assert.ok(block.indexOf('ctx.scale(scale, scale)') > block.indexOf('coverDrawSize('), 'scale do usuário depois do cover');
});

test('N1 data inválida não chega ao servidor (sem 422 de texto cru)', async () => {
  const chat = await read('screens/ChatScreen.tsx');
  const save = chat.slice(chat.indexOf('const saveEditing = () => {'), chat.indexOf('const voiceMode'));
  assert.ok(save.includes('dateFieldError(String(draft.nascimento'), 'saveEditing deveria checar a data de nascimento');
  assert.ok(save.includes('dateFieldError(String(draft.falecimento'), 'saveEditing deveria checar a data de falecimento');
  assert.ok(save.indexOf('const badDate =') < save.indexOf('patchData('), 'a checagem tem de vir antes do PATCH');
  assert.ok(save.includes('if (badDate) {'), 'retorno cedo com a mensagem do campo');
});

test('N2 recuperação de 409 não mistura mensagens contraditórias', async () => {
  const chat = await read('screens/ChatScreen.tsx');
  assert.equal(chat.includes('${VERSION_CONFLICT_NOTICE} Já iniciamos o áudio'), false, 'aviso duplicado/contraditório');
  assert.ok(chat.includes('Atualizamos seus dados e já iniciamos o áudio — ouça e baixe quando ficar pronto.'));
  // O aviso "confira e confirme de novo" continua existindo só para o caso em que a geração NÃO saiu.
  assert.ok(chat.includes("setNotice(VERSION_CONFLICT_NOTICE);"));
});

test('N6 sem resquício de Supabase nos tipos do ambiente', async () => {
  const viteEnv = await read('vite-env.d.ts');
  assert.equal(/VITE_SUPABASE/i.test(viteEnv), false, 'vite-env.d.ts ainda declara variáveis do Supabase');
});

test('P2 nome de arquivo baixado é ASCII e o modal de recorte é um diálogo acessível', async () => {
  for (const file of ['screens/ChatScreen.tsx', 'screens/HistoricoScreen.tsx', 'screens/EditorPerfilScreen.tsx', 'screens/TemplatesArtesScreen.tsx']) {
    const source = await read(file);
    assert.ok(source.includes('asciiFilename('), `${file} deveria usar asciiFilename`);
    assert.equal(/\.download = `[^`]*toLowerCase\(\)\.replace/.test(source), false, `${file} ainda monta nome com acento/regex`);
  }
  const modal = await read('components/ImageTouchModal.tsx');
  assert.ok(modal.includes('role="dialog"'));
  assert.ok(modal.includes('aria-modal="true"'));
  assert.ok(modal.includes("event.key === 'Escape'"));
  assert.ok(modal.includes("event.key !== 'Tab'"), 'trap de foco');
});

test('P2 textos de 10–12 px fora do conteúdo portante (chrome da UI em 13 px)', async () => {
  const files = await walk(srcRoot);
  const offenders = [];
  for (const file of files) {
    if (file.includes('canvasHelper')) continue; // arte desenhada no canvas não conta
    const source = await readFile(file, 'utf8');
    const matches = source.match(/text-\[(?:9|10|11)px\]/g);
    if (matches) offenders.push(`${path.relative(srcRoot, file)}: ${matches.length}`);
  }
  // Só o preview das artes (que imita o PNG) pode manter texto miúdo.
  const remaining = offenders.map((entry) => entry.split(':')[0]).sort();
  for (const file of remaining) {
    assert.ok(
      file === 'screens/TemplatesArtesScreen.tsx' || file === 'screens/EditorPerfilScreen.tsx',
      `${file} ainda usa texto de 9–11 px fora do preview da arte`,
    );
  }
  assert.ok(remaining.length <= 2, `texto miúdo demais fora do preview: ${JSON.stringify(offenders)}`);
});
