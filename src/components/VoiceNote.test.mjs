import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createJiti } from 'jiti';
import {
  estadoDoBotaoDeVoz,
  motivoDoAudio,
  VOICE_NOTE_ERRO,
  VOICE_NOTE_TIMEOUT,
  VOICE_NOTE_ROTULO_OUVIR,
  VOICE_NOTE_ROTULO_TENTAR,
  VOICE_NOTE_ROTULO_PAUSAR,
} from '../lib/chatShell.ts';

/**
 * Botão "Ouvir a nota de voz" travado (26/dez/2026, prova em produção depois
 * do PR #21 — t_fe73412f). Em produção o botão ficava `disabled` enquanto o
 * áudio mais recente era buscado e NÃO voltava até recarregar a página.
 *
 * Dois níveis de teste: (1) a decisão pura (`estadoDoBotaoDeVoz`) cobre o
 * fluxo — download falha → botão volta a ser clicável com o motivo; (2) o
 * componente React real é renderizado via jiti + `react-dom/server` para ler o
 * HTML que o visitante veria em cada estado.
 */

const jiti = createJiti(import.meta.url, { jsx: { runtime: 'classic' } });
globalThis.React = React;
const { VoiceNote } = await jiti.import('./VoiceNote.tsx');

const URL_ARTEFATO = '/api/memorial/artifacts/artifact_0123456789abcdef0123456789abcdef';
const CHAVE = 'chataudio_0123456789abcdef0123456789abcdef';
const formatar = (s) => `${Math.floor(s)}s`;

/** Monta a nota no estado dado e devolve o HTML + o botão de play. */
function renderizar(estado, fetchBytes = async () => new Blob([new Uint8Array(1)])) {
  const html = renderToStaticMarkup(React.createElement(VoiceNote, {
    id: 'n1',
    state: estado,
    fetchBytes,
    playingId: null,
    onPlayingChange: () => {},
    onDuration: () => {},
  }));
  const botao = /<button[^>]*data-voice-play[^>]*>/.exec(html)?.[0] ?? null;
  return { html, botao };
}

// --- fluxo (decisão pura) ----------------------------------------------------

test('fluxo: pronto → baixando → falha: o botão fica clicável de novo, com o motivo e "Tentar de novo"', () => {
  const pronto = estadoDoBotaoDeVoz({ tocando: false, carregando: false, falha: null, duracaoS: null, progresso: 0, formatar });
  assert.equal(pronto.disabled, false, 'pronto: botão habilitado na hora');
  assert.equal(pronto.ariaLabel, VOICE_NOTE_ROTULO_OUVIR);

  const baixando = estadoDoBotaoDeVoz({ tocando: false, carregando: true, falha: null, duracaoS: null, progresso: 0, formatar });
  assert.equal(baixando.disabled, true, 'baixando: desabilitado só enquanto roda');

  const falhou = estadoDoBotaoDeVoz({ tocando: false, carregando: false, falha: VOICE_NOTE_ERRO, duracaoS: null, progresso: 0, formatar });
  assert.equal(falhou.disabled, false, 'falha: botão volta a ser clicável');
  assert.equal(falhou.ariaLabel, VOICE_NOTE_ROTULO_TENTAR);
  assert.equal(falhou.rotape, VOICE_NOTE_ROTULO_TENTAR);
  assert.equal(falhou.motivo, VOICE_NOTE_ERRO, 'o motivo aparece no lugar da waveform');
});

test('fluxo: com o áudio carregado o botão mostra a duração e "Pausar" ao tocar', () => {
  const comDuracao = estadoDoBotaoDeVoz({ tocando: false, carregando: false, falha: null, duracaoS: 12.7, progresso: 0, formatar });
  assert.equal(comDuracao.rotape, '12s');
  const tocando = estadoDoBotaoDeVoz({ tocando: true, carregando: false, falha: null, duracaoS: 10, progresso: 0.5, formatar });
  assert.equal(tocando.ariaLabel, VOICE_NOTE_ROTULO_PAUSAR);
  assert.equal(tocando.disabled, false, 'tocando: dá para pausar');
});

test('motivoDoAudio: timeout do artefato vira frase honesta; qualquer outro erro, frase genérica', () => {
  assert.equal(motivoDoAudio({ code: 'artifact_timeout' }), VOICE_NOTE_TIMEOUT);
  assert.equal(motivoDoAudio(new Error('rede')), VOICE_NOTE_ERRO);
  assert.equal(motivoDoAudio(undefined), VOICE_NOTE_ERRO);
  assert.equal(motivoDoAudio('x'), VOICE_NOTE_ERRO);
});

// --- componente real (HTML) ----------------------------------------------------

test('nota pronta: o botão "Ouvir" nasce HABILITADO (sem disabled)', () => {
  const { html, botao } = renderizar({ key: CHAVE, status: 'ready', url: URL_ARTEFATO });
  assert.ok(botao, 'a nota pronta tem o botão de play');
  assert.equal(/disabled/.test(botao), false, 'botão não nasce desabilitado');
  assert.ok(html.includes(`aria-label="${VOICE_NOTE_ROTULO_OUVIR}"`));
  assert.equal(html.includes(VOICE_NOTE_ROTULO_TENTAR), false, 'sem falha não se oferece "Tentar de novo"');
});

test('nota pendente: sem botão (ainda não há áudio) — é um status, não um botão morto', () => {
  const { html, botao } = renderizar({ key: CHAVE, status: 'pending' });
  assert.equal(botao, null);
  assert.ok(html.includes('data-voice-note="pending"'));
  assert.ok(html.includes('role="status"'));
});

test('sem áudio no servidor (unavailable): a nota não renderiza botão — é só texto, não um player travado', () => {
  const { html, botao } = renderizar({ key: CHAVE, status: 'unavailable', reason: 'rate_limited' });
  assert.equal(botao, null);
  assert.equal(html, '');
});
