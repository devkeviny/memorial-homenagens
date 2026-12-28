import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SqliteSessionStore } from '../src/store/sqliteStore.js';
import { AtendimentoService } from '../src/services/atendimentoService.js';
import type { AtendimentoPort } from '../src/services/atendimentoService.js';
import type { CardData } from '../src/types.js';

// ---------------------------------------------------------------------------
// t_ec7fd73c (28/dez/2026) — 409 version_conflict no turno de busca de música.
//
// Cenário real do E2E: o visitante pede uma música; o agente chama a ferramenta
// confirmar_musica NO MEIO do turno (via internal/tools) — setMusicSelection
// grava a escolha e sobe data_version quando o card já existe — e só DEPOIS o
// salvamento end-of-turn (saveChatTurn) chega com a versão lida ANTES da
// ferramenta. Antes da correção: 409 version_conflict após ~207 s (2 tentativas
// do adapter de 120 s), o visitante via erro embora a música ficasse gravada.
//
// Prova em duas camadas (store e serviço), nos dois sentidos da ferramenta:
// card existente (sobe data_version) e sem card (só progresso da conversa).
// ---------------------------------------------------------------------------

const baseData: CardData = {
  nome: 'João da Silva',
  nascimento: '15/04/1954',
  falecimento: '20/11/2026',
  cidade: 'São Paulo/SP',
  velorio: 'Capela Municipal da Paz, às 9h',
  sepultamento: 'Cemitério da Paz, às 16h',
  mensagem: 'Sua memória permanecerá viva em cada coração que tocou.',
  voz: 'voz-solene-masculina',
};

const musica = {
  fonte: 'youtube' as const,
  youtube_url: 'https://www.youtube.com/watch?v=abc123',
  titulo: 'Ave Maria — Schubert',
  canal: 'Canal Solene',
};

function tempStore(t: { after: (fn: () => void) => void }): SqliteSessionStore {
  const dir = mkdtempSync(join(tmpdir(), 'memorial-test-'));
  const store = new SqliteSessionStore(join(dir, 'memorial.db'));
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return store;
}

test('ferramenta de música no meio do turno não derruba o salvamento end-of-turn (card existente)', (t) => {
  const store = tempStore(t);
  const { session, session_token } = store.createSession();
  // Card já existente (turno anterior coletou tudo): versão 1.
  store.saveChatTurn(session.session_id, session_token, 0, 'dados completos', 'anotado', baseData, baseData, undefined);
  const antes = store.getSession(session.session_id)!;
  assert.equal(antes.data_version, 1);
  assert.equal(antes.status, 'awaiting_confirmation');

  // MEIO do turno: o agente confirma a música pela ferramenta → data_version sobe para 2.
  store.setMusicSelectionBySession(session.session_id, musica);
  const meio = store.getSession(session.session_id)!;
  assert.equal(meio.data_version, 2);
  assert.deepEqual(meio.data?.musica, musica);

  // END-OF-TURN: salvamento com a versão e o progresso lidos ANTES da ferramenta.
  // Deve gravar a resposta do turno, PRESERVAR a música e NÃO subir a versão de novo.
  const depois = store.saveChatTurn(
    session.session_id,
    session_token,
    antes.data_version, // versão congelada do início do turno (1)
    'quero essa música',
    'Registrada a Ave Maria; está no seu card.',
    baseData, // card remontado pelo modelo, SEM a música (o guard descarta musica)
    baseData, // progresso do modelo, SEM a música
    antes.data ?? baseData, // expectedProgress lido antes da ferramenta (sem música)
  );
  assert.equal(depois.data_version, 2, 'a música do meio do turno não pode subir a versão duas vezes');
  assert.deepEqual(depois.data?.musica, musica, 'a música confirmada no meio do turno deve sobreviver ao salvamento');
  const chat = store.listChat(session.session_id, session_token);
  assert.equal(chat[chat.length - 1].content, 'Registrada a Ave Maria; está no seu card.');
  // O turno do visitante foi gravado: nada de resposta perdida.
  assert.equal(chat[chat.length - 2].content, 'quero essa música');
  assert.equal(chat[chat.length - 2].role, 'user');
});

test('ferramenta de música sem card (progresso da conversa) também não derruba o turno', (t) => {
  const store = tempStore(t);
  const { session, session_token } = store.createSession();
  // Sem card ainda (coleta em andamento): a ferramenta grava a música no progresso.
  store.saveChatTurn(session.session_id, session_token, 0, 'meu pai se chamava João', 'Sinto muito pela perda…', undefined, { nome: 'João da Silva' }, undefined);
  const antes = store.getSession(session.session_id)!;
  assert.equal(antes.data_version, 0);

  // MEIO do turno: confirmar_musica sem card → vai para memorial_chat_progress.
  store.setMusicSelectionBySession(session.session_id, musica);
  const progressoMeio = store.getChatProgress(session.session_id, session_token);
  assert.deepEqual(progressoMeio.musica, musica);

  // END-OF-TURN: progresso do modelo NÃO traz música; o salvamento deve aceitar
  // (única divergência = a própria ferramenta) e preservá-la.
  const depois = store.saveChatTurn(
    session.session_id,
    session_token,
    antes.data_version,
    'é essa mesma',
    'Ótimo, registrei a trilha.',
    undefined,
    { nome: 'João da Silva' },
    { nome: 'João da Silva' }, // progresso de antes da ferramenta (sem música)
  );
  assert.equal(depois.data_version, 0);
  const progresso = store.getChatProgress(session.session_id, session_token);
  assert.deepEqual(progresso.musica, musica, 'a música no progresso da conversa deve sobreviver ao salvamento');
  assert.equal(progresso.nome, 'João da Silva');
});

test('mudança em paralelo que NÃO é a música continua em 409', (t) => {
  const store = tempStore(t);
  const { session, session_token } = store.createSession();
  store.saveChatTurn(session.session_id, session_token, 0, 'dados', 'anotado', baseData, baseData, undefined);
  const antes = store.getSession(session.session_id)!;
  // Outro caminho (PATCH do visitante, confirmar_musica de outro turno…) edita
  // o card no meio do turno SEM ser pela ferramenta deste turno.
  store.updateCardData(session.session_id, session_token, { ...baseData, mensagem: 'Editada por outra via' }, antes.data_version);
  const meio = store.getSession(session.session_id)!;
  assert.equal(meio.data_version, 2);
  assert.throws(
    () =>
      store.saveChatTurn(
        session.session_id,
        session_token,
        antes.data_version,
        'mensagem do turno',
        'resposta',
        baseData,
        baseData,
        antes.data,
      ),
    (e: unknown) => (e as { code?: string }).code === 'version_conflict',
  );
});

test('E2E do serviço: turno com confirmar_musica no meio responde sem 409 e sem retries', async (t) => {
  const store = tempStore(t);
  const { session, session_token } = store.createSession();
  // Card existente do turno anterior.
  store.saveChatTurn(session.session_id, session_token, 0, 'dados completos', 'anotado', baseData, baseData, undefined);
  const antes = store.getSession(session.session_id)!;

  // Adapter que SIMULA o agente real do perfil: durante `respond` (o meio do
  // turno), a ferramenta confirmar_musica grava a escolha via internal/tools —
  // exatamente como no E2E do bug (t_ec7fd73c).
  const adapter: AtendimentoPort = {
    async respond() {
      store.setMusicSelectionBySession(session.session_id, musica);
      return {
        reply: 'Achei a Ave Maria e registrei no seu card. É essa mesma?',
        state: { nome: baseData.nome },
      };
    },
  };
  const service = new AtendimentoService(store, adapter);
  const inicio = Date.now();
  const resultado = await service.chat(session.session_id, session_token, 'quero a Ave Maria');
  const decorridoMs = Date.now() - inicio;
  assert.equal(resultado.reply, 'Achei a Ave Maria e registrei no seu card. É essa mesma?');
  assert.equal(resultado.data_version, antes.data_version + 1, 'só a subida da ferramenta: sem conflito e sem versão extra');
  assert.deepEqual(resultado.confirmation_card?.data.musica, musica, 'a música confirmada entra no card devolvido ao visitante');
  assert.ok(decorridoMs < 5000, `o turno não pode queimar retries de ~207 s: levou ${decorridoMs} ms`);
});
