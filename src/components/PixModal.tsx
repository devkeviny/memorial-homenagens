import React, { useState, useEffect, useRef } from 'react';
import { Heart, Copy, Check, X, QrCode } from 'lucide-react';

interface PixModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const PixModal: React.FC<PixModalProps> = ({ isOpen, onClose }) => {
  const [copied, setCopied] = useState(false);
  const pixKey = 'kevinnyfonseca@gmail.com';
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  /** Foco volta ao botão que abriu o diálogo (Chamada do revisor, item 7). */
  const openerRef = useRef<HTMLElement | null>(null);

  const handleCopy = () => {
    navigator.clipboard.writeText(pixKey);
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };

  // <dialog> nativo com showModal(): foco entra no diálogo, ESC fecha,
  // clique-fora fecha e o resto da página fica inerte (item 7 da revisão).
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (isOpen) {
      openerRef.current = document.activeElement as HTMLElement | null;
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [isOpen]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handleClose = () => {
      onClose();
      openerRef.current?.focus();
    };
    dialog.addEventListener('close', handleClose);
    return () => dialog.removeEventListener('close', handleClose);
  }, [onClose]);

  return (
    <dialog
      ref={dialogRef}
      onClick={(e) => {
        // Clique-fora fecha (o clique no backdrop chega no próprio <dialog>).
        if (e.target === dialogRef.current) dialogRef.current?.close();
      }}
      className="fixed inset-0 z-50 m-auto w-[calc(100vw-2rem)] max-w-md rounded-3xl bg-surface border border-hairline text-primary shadow-2xl backdrop:bg-black/60 dark:backdrop:bg-black/85 backdrop:backdrop-blur-md"
      aria-label="Apoie este Memorial — PIX"
    >
      <div className="relative p-6 sm:p-8">
        {/* Close Button */}
        <button
          onClick={() => dialogRef.current?.close()}
          className="absolute top-5 right-5 p-2 rounded-xl text-secondary hover:text-primary btn-tactile transition-colors"
          aria-label="Fechar"
        >
          <X className="w-5 h-5" />
        </button>

        {/* Header */}
        <div className="flex items-center gap-3.5 mb-5">
          <div className="flex items-center justify-center w-12 h-12 rounded-2xl bg-surface-elevated border border-hairline shadow-sm">
            <Heart className="w-6 h-6 text-accent-wine" />
          </div>
          <div>
            <h3 className="text-xl font-bold tracking-tight text-primary font-sans">Apoie este Memorial</h3>
            <p className="text-xs text-secondary font-sans">Serviço solene, gratuito e acolhedor</p>
          </div>
        </div>

        <p className="text-sm text-secondary leading-relaxed mb-6 font-sans">
          Desenvolvido com respeito para acolher famílias em seus momentos mais delicados. Sua contribuição voluntária via PIX nos ajuda a manter a plataforma rápida, gratuita e disponível para todos.
        </p>

        {/* QR Code Card */}
        <div className="flex flex-col items-center justify-center p-6 mb-6 rounded-2xl bg-surface-elevated border border-hairline card-tactile">
          <div className="p-3 bg-white rounded-xl shadow-md mb-3 border border-zinc-200">
            <QrCode className="w-32 h-32 text-black" />
          </div>
          <span className="text-xs text-muted font-medium font-sans">Chave PIX (E-mail):</span>
          <span className="text-sm font-semibold text-primary select-all mt-1 font-mono">{pixKey}</span>
        </div>

        {/* Copy Button */}
        <button
          onClick={handleCopy}
          className={`flex items-center justify-center gap-2 w-full py-3.5 px-6 rounded-xl font-semibold text-sm transition-all cursor-pointer ${
            copied ? 'bg-emerald-600 text-white shadow-md' : 'btn-tactile-white font-bold'
          }`}
        >
          {copied ? (
            <>
              <Check className="w-4 h-4 text-white" />
              <span>Chave PIX Copiada com Sucesso!</span>
            </>
          ) : (
            <>
              <Copy className="w-4 h-4" />
              <span>Copiar Chave PIX</span>
            </>
          )}
        </button>

        <p className="text-center text-xs text-muted mt-4 font-sans">
          Qualquer valor é recebido com profundo respeito e gratidão.
        </p>
      </div>
    </dialog>
  );
};

export const FloatingPixButton: React.FC<{ onOpen: () => void }> = ({ onOpen }) => {
  return (
    <button
      onClick={onOpen}
      className="fixed bottom-24 right-4 md:bottom-6 md:right-6 z-40 min-h-11 flex items-center gap-2.5 py-3 px-5 rounded-full bg-surface-elevated border border-hairline text-primary backdrop-blur-md transition-all btn-pix-floating group cursor-pointer shadow-lg"
      title="Apoiar este memorial voluntariamente via PIX"
      aria-label="Apoiar PIX"
    >
      <div className="relative flex items-center justify-center">
        <Heart className="w-4 h-4 text-accent-wine group-hover:scale-110 transition-transform" />
      </div>
      <span className="text-[13px] font-bold tracking-wider font-sans uppercase text-primary">Apoiar PIX</span>
    </button>
  );
};
