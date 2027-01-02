/**
 * SPEC 008 r2 — política do parecer (item 5): o nome nunca fica abaixo de 40 px
 * nem excede a largura da zona. Se no mínimo uma linha só não couber, o nome
 * QUEBRA em linhas (e corta por caractere se uma palavra sozinha for larga
 * demais); o excesso de ALTURA aparece em cabe/estourou — nunca clip de largura.
 *
 * Métrica sintética: cada caractere mede 0,4 × tamanho da fonte.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { montarZona } from './vinhetaLayout.ts';

const medir = (texto, fonte) => {
  const px = Number(/(\d+)px/.exec(fonte)?.[1] ?? 16);
  return [...texto].length * px * 0.4;
};

const zona = { x: 0, y: 0, largura: 800, altura: 600 };

const estilos = {
  rotulo: null,
  nome: {
    familia: 'Teste, serif', peso: 400, italico: false, tamanho: 112, cor: '#000',
    espacoEm: 0, entrelinha: 1.2, minTamanho: 40,
  },
  datas: {
    familia: 'Teste, serif', peso: 400, italico: false, tamanho: 40, cor: '#000',
    espacoEm: 0, entrelinha: 1.2, minTamanho: 20,
  },
  frase: {
    familia: 'Teste, serif', peso: 400, italico: false, tamanho: 40, cor: '#000',
    espacoEm: 0, entrelinha: 1.2, minTamanho: 22,
  },
  margemNome: 10, divisorMargemTopo: 5, divisorMargemBase: 5, fraseMargemTopo: 10, divisorAltura: 2,
};

const textos = { nome: 'Ana Maria Souza', datas: '* 01/01/1950 — † 01/01/2020', frase: 'Saudades eternas.' };
const larguraEm = (linha, tamanho) => [...linha].length * tamanho * 0.4;

/** Junta as linhas desenhadas de um campo SEM espaços (a quebra não cria texto). */
const linhaDesenhada = (b) => b.linhas.join(' ').replace(/\s+/g, ' ').trim();

test('nome curto mantém o tamanho do template (112) em uma linha', () => {
  const layout = montarZona(textos, estilos, zona, medir);
  const nome = layout.blocos.find((b) => b.campo === 'nome');
  assert.equal(nome.tamanho, 112);
  assert.equal(nome.linhas.length, 1);
  assert.ok(layout.cabe);
  assert.ok(!layout.estourou);
});

test('nome extremo: para no mínimo de 40 px, quebra em linhas e nenhuma linha passa da largura da zona', () => {
  const layout = montarZona({ ...textos, nome: 'A'.repeat(200) }, estilos, zona, medir);
  const nome = layout.blocos.find((b) => b.campo === 'nome');
  assert.equal(nome.tamanho, 40, 'para exatamente no mínimo de 40 px');
  assert.ok(nome.linhas.length > 1, `quebrou em linhas (${nome.linhas.length})`);
  assert.ok(
    nome.linhas.every((linha) => larguraEm(linha, nome.tamanho) <= zona.largura + 0.5),
    `cada linha cabe na largura da zona (máx ${Math.max(...nome.linhas.map((l) => l.length))} chars)`,
  );
  assert.ok(nome.largura <= zona.largura + 0.5, 'largura reportada ≤ zona');
  assert.equal(nome.altura, nome.linhas.length * 1.2 * 40, 'altura reflete a quebra (diagnóstico honesto)');
});

test('palavra única mais larga que a zona no mínimo: corta por caractere, sem clip de largura', () => {
  const layout = montarZona({ ...textos, nome: 'A'.repeat(400) }, estilos, zona, medir);
  const nome = layout.blocos.find((b) => b.campo === 'nome');
  assert.equal(nome.tamanho, 40);
  assert.ok(nome.linhas.length >= 2);
  assert.ok(
    nome.linhas.every((linha) => larguraEm(linha, nome.tamanho) <= zona.largura + 0.5),
    `linhas ${nome.linhas.map((l) => l.length)} chars`,
  );
});

test('nome + frase extremos: nome nunca abaixo de 40 px; estouro de altura aparece em estourou/cabe', () => {
  const layout = montarZona(
    { ...textos, nome: 'B'.repeat(600), frase: 'C'.repeat(400) },
    estilos,
    zona,
    medir,
  );
  const nome = layout.blocos.find((b) => b.campo === 'nome');
  assert.ok(nome.tamanho >= 40, `nome ${nome.tamanho} px`);
  assert.ok(layout.blocos.every((b) => b.largura <= zona.largura + 0.5), 'nenhum bloco mais largo que a zona');
  assert.equal(layout.estourou, layout.alturaTotal > zona.altura + 0.5);
  assert.equal(
    layout.cabe,
    layout.alturaTotal <= zona.altura + 0.5 && layout.blocos.every((b) => b.largura <= zona.largura + 0.5),
  );
  assert.equal(layout.estourou, true, '600+400 chars no mínimo não cabem em 600 px de altura — e isso é dito');
});

/* ===================== r3 (parecer t_b43e01c4): ZERO perda de frase ===================== */

test('r3 frase longa (a do E2E B3, 210 chars): encolhe e NUNCA perde conteúdo (teto antes do slice)', () => {
  const fraseB3 = 'Saudades eternas. Sua luz continua guiando nossos passos todos os dias. ' +
    'Obrigado por tudo o que você nos ensinou, pelo carinho de cada manhã e pela força ' +
    'que sempre encontramos em sua presença. Descanse em paz.';
  assert.equal([...fraseB3].length, 210, 'a frase de prova tem exatamente 210 chars');
  const layout = montarZona({ ...textos, frase: fraseB3 }, estilos, zona, medir);
  const frase = layout.blocos.find((b) => b.campo === 'frase');
  // O r2 perdia 28 chars aqui: o slice(0, maxLinhas) descartava linhas inteiras
  // sem esgotar o encolhimento. Normalizando espaços da quebra, o texto DESENHADO
  // precisa ser EXATAMENTE o digitado.
  assert.equal(linhaDesenhada(frase), fraseB3.trim());
  // E o encolhimento funciona: o teto exigiu encolher (não ficou no tamanho padrão).
  assert.ok(frase.tamanho < estilos.frase.tamanho, `frase encolheu para ${frase.tamanho} px`);
  assert.ok(frase.tamanho >= estilos.frase.minTamanho, `encolheu só até o mínimo (${frase.tamanho} >= ${estilos.frase.minTamanho})`);
});

test('r3 frase sintética gigante (984 chars): zero perda — encolhimento se esgota antes do teto', () => {
  const frase984 = [...Array(984)].map((_, i) => 'abcdef e'[i % 8]).join('');
  assert.equal([...frase984].length, 984);
  const layout = montarZona({ ...textos, frase: frase984 }, estilos, zona, medir);
  const frase = layout.blocos.find((b) => b.campo === 'frase');
  assert.equal(linhaDesenhada(frase), frase984.trim(), 'nenhum caractere perdido no desenho');
  assert.equal(frase.tamanho, 22, 'chegou ao mínimo de 22 px');
});

test('r3 frase curta não é afetada: mantém 1 linha no tamanho do template', () => {
  const layout = montarZona(textos, estilos, zona, medir);
  const frase = layout.blocos.find((b) => b.campo === 'frase');
  assert.equal(frase.tamanho, 40);
  assert.equal(frase.linhas.length, 1);
  assert.equal(linhaDesenhada(frase), 'Saudades eternas.');
});
