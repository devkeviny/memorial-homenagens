import React, { useCallback, useEffect, useState } from 'react';
import { Loader2, MailCheck, Mail } from 'lucide-react';
import { ScreenId } from '../types';
import { UserAuth, UserAuthError } from '../lib/userAuth';
import { VoltarInicio } from '../components/VoltarInicio';

interface LoginLeveScreenProps {
  onNavigate: (screen: ScreenId) => void;
}

/**
 * C3/SPEC 007 (RF5): login leve por magic link de e-mail. Sem senha, sem
 * cadastro: a pessoa informa o e-mail, recebe o link e a sessão fica
 * persistente no dispositivo (não pede login a cada visita).
 */
export const LoginLeveScreen: React.FC<LoginLeveScreenProps> = ({ onNavigate }) => {
  const authRef = React.useRef<UserAuth | null>(null);
  const getAuth = useCallback(() => (authRef.current ??= new UserAuth()), []);

  const [email, setEmail] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  // C3: troca do token_hash do link (callback do magic link) por sessão.
  const [isVerifying, setIsVerifying] = useState(false);

  useEffect(() => {
    // O Supabase redireciona para o site com ?token_hash=...&type=magiclink
    const params = new URLSearchParams(window.location.search);
    const tokenHash = params.get('token_hash');
    if (!tokenHash) return;
    const type = params.get('type') === 'signup' ? 'signup' : 'magiclink';
    setIsVerifying(true);
    setError('');
    getAuth().verify({ tokenHash, type })
      .then(() => {
        // Limpa o query (o token não volta em refresh/compartilhamento de URL).
        window.history.replaceState({}, '', window.location.pathname);
        onNavigate('historico');
      })
      .catch((err: unknown) => {
        setError(err instanceof UserAuthError ? err.message : 'Não foi possível concluir o login. Peça um novo link.');
        setIsVerifying(false);
      });
  }, [getAuth, onNavigate]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSending) return;
    setIsSending(true);
    setError('');
    try {
      await getAuth().sendMagicLink(email.trim(), {
        redirectTo: `${window.location.origin}${window.location.pathname}`,
      });
      setSent(true);
    } catch (err) {
      setError(err instanceof UserAuthError ? err.message : 'Não foi possível enviar o link agora. Tente novamente.');
    } finally {
      setIsSending(false);
    }
  };

  return (
    <div className="flex flex-col w-full h-full min-h-[calc(100vh-120px)] md:min-h-[calc(100vh-80px)] px-4 sm:px-8 lg:px-12 py-6 max-w-5xl mx-auto font-sans animate-fadeIn">
      <div className="mb-6 pb-6 border-b border-hairline">
        <div className="mb-3">
          <VoltarInicio onNavigate={() => onNavigate('historico')} />
        </div>
        <h1 className="text-2xl sm:text-3xl font-extrabold text-primary tracking-tight font-sans">
          Entrar no Meu Histórico
        </h1>
        <p className="text-xs sm:text-sm text-secondary mt-1 font-sans">
          Guarde suas homenagens na sua conta: elas ficam de pé mesmo trocando de celular ou abrindo em outro navegador.
        </p>
      </div>

      {isVerifying ? (
        <div className="flex flex-col items-center justify-center p-12 text-center rounded-3xl bg-surface border border-hairline card-tactile my-auto">
          <Loader2 className="w-8 h-8 text-accent-wine animate-spin mb-3" />
          <p className="text-sm font-bold text-primary font-sans">Concluindo seu login...</p>
          <span className="text-xs text-secondary mt-1 font-sans">Só um instante</span>
        </div>
      ) : sent ? (
        <div className="flex flex-col items-center justify-center p-12 text-center rounded-3xl bg-surface border border-hairline card-tactile my-auto">
          <div className="w-16 h-16 rounded-full bg-surface-elevated border border-hairline flex items-center justify-center text-accent-wine mb-4 shadow-sm">
            <MailCheck className="w-8 h-8" />
          </div>
          <h2 className="text-xl font-bold text-primary mb-2 font-sans">Link enviado para {email}</h2>
          <p className="text-xs sm:text-sm text-secondary max-w-md mb-6 leading-relaxed font-sans">
            Abra o e-mail e toque em <strong className="text-primary">Entrar</strong>. O link vale por pouco tempo e pode ser usado uma única vez.
          </p>
          <button
            onClick={() => onNavigate('chat')}
            className="px-6 py-3 rounded-xl btn-tactile-white text-xs sm:text-sm font-semibold transition-all cursor-pointer font-sans"
          >
            Voltar ao Atendimento
          </button>
        </div>
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-4 max-w-md mx-auto w-full my-auto p-6 rounded-3xl bg-surface border border-hairline">
          <div className="w-14 h-14 rounded-2xl bg-surface-elevated border border-hairline flex items-center justify-center text-accent-wine shadow-sm">
            <Mail className="w-7 h-7" />
          </div>
          <label htmlFor="login-email" className="text-sm font-bold text-primary font-sans">
            Seu e-mail
          </label>
          <input
            id="login-email"
            type="email"
            inputMode="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="seu@email.com"
            className="min-h-12 w-full px-4 rounded-xl bg-surface-elevated border border-hairline text-primary text-sm font-sans focus:outline-none focus:ring-2 focus:ring-accent-wine/40"
          />
          {error && <p role="alert" className="p-3 rounded-xl border border-red-300 text-red-700 bg-surface text-xs sm:text-sm">{error}</p>}
          <button
            type="submit"
            disabled={isSending || !email.trim()}
            className="min-h-12 w-full flex items-center justify-center gap-2 px-5 py-3 rounded-xl btn-tactile-white text-sm font-bold transition-all shadow-sm active:scale-95 cursor-pointer font-sans disabled:opacity-50"
          >
            {isSending && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>{isSending ? 'Enviando link...' : 'Receber link de entrada'}</span>
          </button>
          <p className="text-[13px] text-secondary leading-relaxed font-sans">
            Sem senha e sem cadastro: mandamos um link de entrada para o seu e-mail. A sessão fica guardada neste aparelho.
          </p>
        </form>
      )}
    </div>
  );
};
