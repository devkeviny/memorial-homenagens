import React, { useRef, useState } from 'react';
import { ArrowLeft, CheckCircle2, Heart, Send } from 'lucide-react';
import { ScreenId } from '../types';
import { MemorialApi, MemorialCard, MemorialResponse } from '../lib/memorialApi';
import { DynamicOrb } from '../components/DynamicOrb';
import BlurText from '../components/BlurText/BlurText';

interface ChatScreenProps { onNavigate: (screen: ScreenId) => void; onOpenPix: () => void }
type Message = { id: number; sender: 'user' | 'assistant'; text: string };
const fields: { key: keyof MemorialCard; label: string }[] = [
  { key: 'nome', label: 'Nome' }, { key: 'nascimento', label: 'Nascimento' },
  { key: 'falecimento', label: 'Falecimento' }, { key: 'cidade', label: 'Cidade' },
  { key: 'velorio', label: 'Velório' }, { key: 'sepultamento', label: 'Sepultamento' },
  { key: 'mensagem', label: 'Mensagem' }, { key: 'voz', label: 'Voz' },
];

export const ChatScreen: React.FC<ChatScreenProps> = ({ onNavigate, onOpenPix }) => {
  const api = useRef<MemorialApi | null>(null);
  const getApi = () => (api.current ??= new MemorialApi());
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [card, setCard] = useState<MemorialCard | null>(null);
  const [version, setVersion] = useState<number | null>(null);
  const [editing, setEditing] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [jobStatus, setJobStatus] = useState('');
  const nextId = useRef(0);
  const append = (sender: Message['sender'], text: string) => setMessages(previous => [...previous, { id: ++nextId.current, sender, text }]);
  const applyResponse = (result: MemorialResponse) => {
    if (typeof result.reply === 'string' && result.reply) append('assistant', result.reply);
    const data = result.card ?? result.data;
    if (data && typeof data === 'object') setCard(data);
    if (typeof result.data_version === 'number') setVersion(result.data_version);
  };
  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError('');
    try { await action(); }
    catch (err) { setError(err instanceof Error ? err.message : 'Serviço indisponível. Tente novamente.'); }
    finally { setBusy(false); }
  };
  const send = () => {
    const text = input.trim();
    if (!text || busy) return;
    void run(async () => {
      const result = await getApi().sendChat(text) as MemorialResponse;
      append('user', text); setInput(''); applyResponse(result);
    });
  };
  const save = () => {
    if (!card || version === null) return;
    void run(async () => {
      const result = await getApi().patchData({ ...card }, version) as MemorialResponse;
      applyResponse(result); setEditing(false);
    });
  };
  const confirmAndGenerate = () => {
    if (version === null) return;
    void run(async () => {
      const confirmation = await getApi().confirm(version) as MemorialResponse;
      if (typeof confirmation.confirmation_token !== 'string' || typeof confirmation.data_version !== 'number') throw new Error('Confirmação inválida. Confira os dados e tente novamente.');
      applyResponse(confirmation);
      const result = await getApi().generate(confirmation.confirmation_token, confirmation.data_version) as MemorialResponse;
      if (typeof result.job_id !== 'string') throw new Error('O serviço não retornou uma geração válida.');
      setJobId(result.job_id); setJobStatus(result.status ?? 'Solicitado');
    });
  };
  const checkJob = () => {
    if (!jobId) return;
    void run(async () => { const job = await getApi().getJob(jobId); setJobStatus(job.error ? `${job.status}: ${job.error}` : job.status); });
  };
  return (
    <div className="flex flex-col w-full h-[calc(100vh-4rem)] md:h-screen bg-transparent relative overflow-hidden font-sans">
      <div className="w-full flex items-center justify-between px-4 sm:px-8 py-3.5 bg-surface/85 border-b border-hairline backdrop-blur-xl z-20">
        <div className="flex items-center gap-3"><button onClick={() => onNavigate('home')} className="p-2 rounded-xl btn-tactile text-secondary" aria-label="Voltar ao início"><ArrowLeft className="w-5 h-5 text-accent-wine" /></button><div><BlurText text="Assistente Solene" delay={40} animateBy="words" direction="top" className="text-base sm:text-lg font-bold text-primary" /><p className="text-xs sm:text-sm text-secondary">Atendimento por mensagem</p></div></div>
        <span className="px-3 py-1.5 rounded-full bg-surface-elevated border border-hairline text-xs text-secondary">Atendimento Solene</span>
      </div>
      <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-6 space-y-6 max-w-4xl w-full mx-auto">
        <div className="p-4 sm:p-5 rounded-2xl bg-surface border border-hairline text-primary card-tactile">Olá. Meus sentimentos por sua perda. Escreva os dados da homenagem para começarmos.</div>
        {messages.map(message => <div key={message.id} className={`flex ${message.sender === 'user' ? 'justify-end' : 'justify-start'}`}><div className={`p-4 sm:p-5 max-w-[88%] rounded-2xl whitespace-pre-wrap ${message.sender === 'user' ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-950' : 'bg-surface border border-hairline text-primary card-tactile'}`}>{message.text}</div></div>)}
        {card && <section className="p-4 rounded-xl bg-surface-elevated border border-hairline space-y-3 text-primary card-tactile">
          <h2 className="text-xs font-semibold text-accent-wine uppercase tracking-wider">Confira os dados</h2>
          {fields.map(({ key, label }) => <label key={key} className="block text-sm text-secondary"><span className="font-semibold text-primary">{label}: </span>{editing ? <input className="w-full p-2 rounded-lg bg-surface border border-hairline text-primary" value={card[key] ?? ''} onChange={event => setCard({ ...card, [key]: event.target.value })} /> : (card[key] || 'Não informado')}</label>)}
          {version === null && <p className="text-sm text-secondary">A versão dos dados não está disponível para confirmação.</p>}
          <div className="flex flex-wrap gap-2 pt-2">{editing ? <button type="button" disabled={busy || version === null} onClick={save} className="px-4 py-2 rounded-xl btn-tactile-white disabled:opacity-50">Salvar alterações</button> : <><button type="button" disabled={busy || version === null} onClick={confirmAndGenerate} className="flex items-center gap-2 px-4 py-2 rounded-xl btn-tactile-white disabled:opacity-50"><CheckCircle2 className="w-4 h-4" />Confirmar e solicitar geração</button><button type="button" disabled={busy} onClick={() => setEditing(true)} className="px-4 py-2 rounded-xl btn-tactile text-secondary">Ajustar</button></>}</div>
        </section>}
        {jobId && <div className="p-4 rounded-xl bg-surface border border-hairline text-primary"><p>Geração: {jobStatus}</p><button type="button" disabled={busy} onClick={checkJob} className="mt-2 px-4 py-2 rounded-xl btn-tactile">Consultar andamento</button></div>}
        <p className="text-sm text-secondary">Entrada por voz e reprodução de áudio indisponíveis nesta tela.</p>
        {busy && <div role="status" className="p-4 rounded-2xl bg-surface border border-hairline w-fit"><DynamicOrb stage="Aguardando serviço..." /></div>}
        {error && <p role="alert" className="p-4 rounded-xl border border-red-300 text-red-700 bg-surface">{error}</p>}
      </div>
      <form onSubmit={event => { event.preventDefault(); send(); }} className="w-full px-4 sm:px-8 py-3.5 bg-surface/85 border-t border-hairline backdrop-blur-xl"><div className="flex items-center gap-3 max-w-4xl mx-auto rounded-full bg-surface-elevated border border-hairline px-3 py-1.5 shadow-sm">
        <input value={input} onChange={event => setInput(event.target.value)} placeholder="Escreva sua mensagem..." aria-label="Mensagem" className="flex-1 min-w-0 bg-transparent border-none focus:outline-none text-primary placeholder:text-muted text-base" />
        <button type="button" onClick={onOpenPix} className="flex items-center gap-1.5 px-3 py-2 rounded-full bg-surface border border-hairline text-accent-wine text-xs font-bold"><Heart className="w-3.5 h-3.5" />Doe Pix</button>
        <button type="submit" disabled={busy || !input.trim()} aria-label="Enviar mensagem" className="w-11 h-11 flex items-center justify-center rounded-full btn-tactile-white shrink-0 disabled:opacity-50"><Send className="w-5 h-5" /></button>
      </div></form>
    </div>
  );
};
