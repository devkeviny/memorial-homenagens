/**
 * Abertura do atendimento — cópia CLIENTE da fonte primária do servidor
 * (SPEC 007 RF1, 29/dez/2026).
 *
 * `server/src/services/chatGreeting.ts` é a autoridade. Esta cópia existe para
 * que a abertura seja renderizada no PRIMEIRO paint (alvo < 500 ms), sem
 * esperar nenhuma chamada de rede. O servidor confirma a mesma greeting em
 * `/chat/greeting` (e gera a fala); qualquer divergência entre os dois lados
 * é pega pelo teste `chatGreetingParity.test.mjs`, que compara os arquivos.
 *
 * `**negrito**` é a marcação que o chat renderiza.
 */
export const CHAT_GREETING =
  'Olá. Meus sentimentos pela sua perda. Eu preparo com você a **vinheta narrada** da homenagem: ' +
  'recolho os dados da cerimônia, você confere tudo antes de gerar e eu cuido da **narração** e da **trilha**. ' +
  'As artes em imagem ficam na área de Postagens.';

/** Botões da abertura: rótulos leigos obrigatórios (SPEC 007 RF1). */
export const CHAT_CHOICES: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'vinheta', label: 'Criar a vinheta' },
  { id: 'acervo', label: 'Escolher uma música do acervo' },
  { id: 'musica', label: 'Tenho o nome de uma música' },
  { id: 'imagem', label: 'Quero uma imagem para postar' },
];
