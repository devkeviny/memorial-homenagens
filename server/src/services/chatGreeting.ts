/**
 * Abertura do atendimento (25/dez/2026).
 *
 * O agente abre a conversa dizendo, de forma sucinta, o que pode fazer. O
 * texto vive no servidor para que a fala (áudio) seja sempre a mesma coisa que
 * o visitante lê — e para que o chat nunca peça síntese de texto arbitrário.
 *
 * `**negrito**` é a marcação que o chat renderiza (mesma do mockup inicial).
 */
export const CHAT_GREETING =
  'Olá. Meus sentimentos pela sua perda. Eu preparo com você a **vinheta narrada** da homenagem: ' +
  'recolho os dados da cerimônia, você confere tudo antes de gerar e eu cuido da **narração** e da **trilha**. ' +
  'As artes em imagem ficam na área de Postagens.';

/** Atalhos de escolha oferecidos na abertura (rótulo → mensagem enviada). */
export const CHAT_CHOICES: ReadonlyArray<{ id: string; label: string; message: string }> = [
  { id: 'comecar', label: 'Começar a homenagem', message: 'Quero começar a homenagem.' },
  { id: 'acervo', label: 'Escolher uma música do acervo', message: 'Quero escolher uma música do acervo.' },
  { id: 'musica', label: 'Tenho o nome de uma música', message: 'Quero uma música específica.' },
];
