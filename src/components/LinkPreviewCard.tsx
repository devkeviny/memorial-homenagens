/**
 * Card de prévia de link estilo WhatsApp (ordem do Kevinny, 28/12):
 * thumbnail grande no topo, título e canal ao lado/abaixo — dentro da
 * própria bolha, como o WhatsApp mostra ao mandar um link do YouTube.
 * Sem thumbnail, cai para um card só-texto com o domínio (nunca quebra).
 */
import { motion } from 'framer-motion';
import { Music2 } from 'lucide-react';
import { formatarDuracao, type LinkPreviewData } from '../lib/linkPreview';
import { CHAT_PALETTE, CHAT_FONT } from '../lib/chatShell';

export function LinkPreviewCard({ preview, lado }: { preview: LinkPreviewData; lado: 'user' | 'assistant' }) {
  const duracao = formatarDuracao(preview.duration_s);
  const esquema = lado === 'user' ? CHAT_PALETTE.previewUsuario : CHAT_PALETTE.previewAgente;
  return (
    <motion.a
      href={preview.url}
      target="_blank"
      rel="noopener noreferrer"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.2 }}
      className="block mt-1.5 rounded-xl overflow-hidden border border-hairline bg-surface-elevated no-underline"
      data-link-preview="youtube"
      aria-label={`Prévia do vídeo: ${preview.title}`}
    >
      {preview.thumbnail ? (
        <img
          src={preview.thumbnail}
          alt=""
          loading="lazy"
          className="w-full max-h-44 object-cover"
          onError={e => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }}
        />
      ) : null}
      <div className={`px-3 py-2 ${esquema}`} style={{ fontFamily: CHAT_FONT }}>
        <div className="flex items-center gap-1.5">
          <Music2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span className="text-[13px] font-semibold uppercase tracking-wider truncate">
            {preview.uploader ?? 'YouTube'}
          </span>
          {duracao && <span className="text-[13px] tabular-nums opacity-80">· {duracao}</span>}
        </div>
        <p className="text-[13px] font-medium leading-snug mt-0.5 break-words">{preview.title}</p>
      </div>
    </motion.a>
  );
}
