import React from 'react';
import { Lock, EyeOff, Database, ShieldCheck } from 'lucide-react';
import { ScreenId } from '../types';
import { VoltarInicio } from '../components/VoltarInicio';

interface PrivacidadeScreenProps {
  onNavigate: (screen: ScreenId) => void;
}

export const PrivacidadeScreen: React.FC<PrivacidadeScreenProps> = ({ onNavigate }) => {
  return (
    <div className="flex flex-col w-full max-w-4xl mx-auto px-4 sm:px-8 lg:px-12 py-6 sm:py-10 animate-fade-in select-none font-sans">
      {/* Back Button — padrão único de navegação (RF4, SPEC 007) */}
      <div className="mb-6">
        <VoltarInicio onNavigate={() => onNavigate('home')} />
      </div>

      {/* Header */}
      <div className="mb-8">
        <h1 className="text-2xl sm:text-4xl font-bold text-primary font-sans tracking-tight mb-2">
          Privacidade & Respeito aos Dados
        </h1>
        <p className="text-sm sm:text-base text-secondary font-sans">
          Entenda como tratamos com máxima reverência e discrição as memórias do seu ente querido.
        </p>
      </div>

      {/* Content Cards — o desenho real: dados no nosso servidor, 7 dias, áudio privado */}
      <div className="space-y-5 text-secondary text-sm sm:text-base leading-relaxed">
        <div className="p-6 sm:p-8 rounded-2xl bg-surface border border-hairline card-tactile">
          <div className="flex items-center gap-3 mb-3 text-accent-wine font-bold font-sans text-base sm:text-lg">
            <Lock className="w-5 h-5" />
            <span>1. Onde ficam seus dados</span>
          </div>
          <p className="font-sans text-primary">
            O que você escreve no atendimento (nomes, datas, mensagens), a música escolhida e o áudio da homenagem ficam guardados no nosso servidor, ligados a um código de atendimento só seu — é assim que você reencontra e baixa o áudio depois, mesmo trocando de aparelho. No seu aparelho fica apenas uma cópia de conveniência da conversa e da lista, usada só quando não conseguimos responder; ela pode ser apagada por você a qualquer momento em “Meu Histórico”.
          </p>
        </div>

        <div className="p-6 sm:p-8 rounded-2xl bg-surface border border-hairline card-tactile">
          <div className="flex items-center gap-3 mb-3 text-accent-wine font-bold font-sans text-base sm:text-lg">
            <Database className="w-5 h-5" />
            <span>2. Por quanto tempo guardamos</span>
          </div>
          <p className="font-sans text-primary">
            Guardamos seus dados e o áudio por 7 dias. Passado esse prazo, tudo é apagado automaticamente, sem você precisar pedir. Se quiser, você também pode baixar o áudio e as artes para guardar com a sua família.
          </p>
        </div>

        <div className="p-6 sm:p-8 rounded-2xl bg-surface border border-hairline card-tactile">
          <div className="flex items-center gap-3 mb-3 text-accent-wine font-bold font-sans text-base sm:text-lg">
            <EyeOff className="w-5 h-5" />
            <span>3. Quem pode ver</span>
          </div>
          <p className="font-sans text-primary">
            Seu áudio é privado: só quem está com o código do seu atendimento consegue ouvi-lo. O Memorial Homenagens & Vinhetas Fúnebres não vende, não aluga e não repassa informações, fotos, áudios ou mensagens de luto a empresas de publicidade ou bancos de dados externos.
          </p>
        </div>

        <div className="p-6 sm:p-8 rounded-2xl bg-surface border border-hairline card-tactile">
          <div className="flex items-center gap-3 mb-3 text-accent-wine font-bold font-sans text-base sm:text-lg">
            <ShieldCheck className="w-5 h-5" />
            <span>4. Conformidade com a LGPD</span>
          </div>
          <p className="font-sans text-primary">
            Operamos em estrita observância à Lei Geral de Proteção de Dados (Lei nº 13.709/2018), resguardando o direito à intimidade, honra e memória dos cidadãos homenageados e de seus familiares.
          </p>
        </div>
      </div>
    </div>
  );
};
