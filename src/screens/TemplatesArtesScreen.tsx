import React, { useState, useRef, useEffect } from 'react';
import {
  ArrowLeft,
  Check,
  Download,
  Image as ImageIcon,
  Move,
  Eye,
  ArrowRight,
  CheckCircle2,
  Layers,
  Loader2,
  ZoomIn,
  ZoomOut
} from 'lucide-react';
import { ScreenId } from '../types';
import BlurText from '../components/BlurText/BlurText';
import { ImageTouchModal } from '../components/ImageTouchModal';
import { MemorialApi } from '../lib/memorialApi';
import { artesPrefill, artesPrefillDaSessao, arteCodigoPrefill, asciiFilename } from '../lib/ux';
import { readDeviceArte, saveDeviceArte } from '../lib/localHistory';
import {
  VINHETA_TEMPLATES,
  vinhetaTemplatePorId,
  vinhetaAssetUrl,
  type VinhetaTemplate
} from '../lib/vinhetaTemplates';
import { VINHETA_MODELOS, vinhetaModeloPorId, type VinhetaModelo } from '../lib/vinhetaGaleria';
import {
  renderVinheta,
  FRAMING_PADRAO,
  type VinhetaDiagnostico
} from '../lib/vinhetaRender';

interface TemplatesArtesScreenProps {
  onNavigate: (screen: ScreenId) => void;
  onOpenPix?: () => void;
}

export const TemplatesArtesScreen: React.FC<TemplatesArtesScreenProps> = ({
  onNavigate
}) => {
  // Navigation & View Mode ('gallery' | 'customize')
  const [viewMode, setViewMode] = useState<'gallery' | 'customize'>(() => {
    return window.location.hash.includes('customizar') ? 'customize' : 'gallery';
  });

  const [selectedTemplate, setSelectedTemplate] = useState<VinhetaModelo>(VINHETA_MODELOS[0]);

  // Form Fields — começam vazios (nada de nome/data inventados na arte)
  const [nome, setNome] = useState('');
  const [datas, setDatas] = useState('');
  const [mensagem, setMensagem] = useState('');
  const [cerimonia, setCerimonia] = useState('');
  const [prefilled, setPrefilled] = useState(false);
  // FOTO É OPCIONAL (nota do operador 01/01/2027): sem foto a arte sai igual,
  // com o placeholder do próprio modelo. Nunca bloqueia a geração.
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [rawPhotoToCrop, setRawPhotoToCrop] = useState<string | null>(null);
  // SPEC 008: ajuste da foto DENTRO da caixa (zoom/posição) — vira código,
  // nunca os pixels da imagem.
  const [fotoZoom, setFotoZoom] = useState(FRAMING_PADRAO.zoom);
  const [fotoPosX, setFotoPosX] = useState(FRAMING_PADRAO.posX);
  const [fotoPosY, setFotoPosY] = useState(FRAMING_PADRAO.posY);
  const [isGenerating, setIsGenerating] = useState(false);
  const [downloadSuccess, setDownloadSuccess] = useState(false);
  // Prévia REAL: o mesmo renderVinheta do download, atualizado com debounce.
  const [previewSrc, setPreviewSrc] = useState<string | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [diagnostico, setDiagnostico] = useState<VinhetaDiagnostico | null>(null);
  const [serverNote, setServerNote] = useState('');

  const fileInputRef = useRef<HTMLInputElement>(null);

  // Preenche os campos com os dados que o visitante já contou no atendimento (P1-7).
  // SPEC 008 p2 (02/01/2027): TODOS os campos preenchidos — pelo site (card)
  // ou pelo agente (progresso da conversa, arte salvo) — voltam preenchidos
  // num lugar só; a pessoa ajusta e gera sem redigir nada.
  useEffect(() => {
    let cancelled = false;
    const api = new MemorialApi();
    // C5/SPEC 007: "não precisa salvar a imagem em si, apenas o código" —
    // o último código de arte (template + textos + framing) fica no
    // dispositivo; os campos voltam preenchidos para re-renderizar.
    const savedArte = readDeviceArte(window.localStorage);
    if (savedArte) {
      setNome(previous => previous || savedArte.nome);
      setDatas(previous => previous || savedArte.datas);
      setMensagem(previous => previous || savedArte.mensagem);
      setCerimonia(previous => previous || savedArte.cerimonia);
      const modelo = vinhetaModeloPorId(savedArte.templateId);
      if (modelo) setSelectedTemplate(modelo);
      if (typeof savedArte.fotoZoom === 'number') setFotoZoom(savedArte.fotoZoom);
      if (typeof savedArte.fotoPosX === 'number') setFotoPosX(savedArte.fotoPosX);
      if (typeof savedArte.fotoPosY === 'number') setFotoPosY(savedArte.fotoPosY);
      setPrefilled(true);
    }
    if (!api.hasSession()) return;
    void (async () => {
      try {
        const state = await api.getState();
        if (cancelled) return;
        // Card do site OU progresso coletado pelo agente — o que houver.
        const prefill = artesPrefillDaSessao(state);
        if (prefill) {
          setNome(previous => previous || prefill.nome);
          setDatas(previous => previous || prefill.datas);
          setMensagem(previous => previous || prefill.mensagem);
          setCerimonia(previous => previous || prefill.cerimonia);
          setPrefilled(true);
        }
      } catch { /* sem atendimento aberto: o visitante digita os dados */ }
      // SPEC 008: o servidor também guarda o CÓDIGO da arte (mesmo registro
      // da conversa). Se o dispositivo não tinha código, restaura daqui —
      // e com a arte salva pelo AGENTE (salvar_arte) TODOS os campos voltam:
      // nome, datas, frase e cerimônia.
      try {
        const salvo = await api.getArte();
        if (cancelled || !salvo) return;
        const codigo = arteCodigoPrefill(salvo.arte);
        if (!codigo) return;
        const templateId = codigo.templateId && vinhetaTemplatePorId(codigo.templateId) ? codigo.templateId : '';
        setNome(previous => previous || codigo.nome);
        setDatas(previous => previous || codigo.datas);
        setMensagem(previous => previous || codigo.mensagem);
        setCerimonia(previous => previous || codigo.cerimonia);
        if (templateId) {
          const modelo = vinhetaModeloPorId(templateId);
          if (modelo) setSelectedTemplate(modelo);
        }
        if (typeof codigo.fotoZoom === 'number') setFotoZoom(codigo.fotoZoom);
        if (typeof codigo.fotoPosX === 'number') setFotoPosX(codigo.fotoPosX);
        if (typeof codigo.fotoPosY === 'number') setFotoPosY(codigo.fotoPosY);
      } catch { /* offline: o código do dispositivo basta */ }
    })();
    return () => { cancelled = true; };
  }, []);

  // Sync hash changes with viewMode for robust browser back/forward navigation
  useEffect(() => {
    const handleHash = () => {
      const hash = window.location.hash;
      if (hash === '#templates-customizar') {
        setViewMode('customize');
      } else if (hash === '#templates' || hash === '#templates-artes') {
        setViewMode('gallery');
      }
    };
    window.addEventListener('hashchange', handleHash);
    window.addEventListener('popstate', handleHash);
    return () => {
      window.removeEventListener('hashchange', handleHash);
      window.removeEventListener('popstate', handleHash);
    };
  }, []);

  const template = selectedTemplate.template;

  // Prévia real (debounce 450 ms): o mesmo renderVinheta do download —
  // inclui o auto-ajuste do texto e o placeholder quando não há foto.
  useEffect(() => {
    if (viewMode !== 'customize') return;
    let cancelled = false;
    const timer = setTimeout(() => {
      setPreviewBusy(true);
      void (async () => {
        try {
          const resultado = await renderVinheta({
            templateId: template.id,
            dados: { nome, datas, frase: mensagem },
            fotoUrl: photoUrl,
            framing: { zoom: fotoZoom, posX: fotoPosX, posY: fotoPosY },
          });
          if (cancelled) return;
          setPreviewSrc(resultado.dataUrl);
          setDiagnostico(resultado.diagnostico);
        } catch {
          if (!cancelled) { setPreviewSrc(null); setDiagnostico(null); }
        } finally {
          if (!cancelled) setPreviewBusy(false);
        }
      })();
    }, 450);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [viewMode, template.id, nome, datas, mensagem, photoUrl, fotoZoom, fotoPosX, fotoPosY]);

  const handleGoToCustomize = (modelo?: VinhetaModelo) => {
    if (modelo) {
      setSelectedTemplate(modelo);
    }
    setViewMode('customize');
    window.location.hash = 'templates-customizar';
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleBackToGallery = () => {
    setViewMode('gallery');
    window.location.hash = 'templates';
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Handle Photo selection (opcional — nunca obrigatória)
  const handlePhotoSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      const reader = new FileReader();
      reader.onload = (event) => {
        if (event.target?.result) {
          setRawPhotoToCrop(event.target.result as string);
        }
      };
      reader.readAsDataURL(e.target.files[0]);
    }
  };

  // Render the art (1080×1920), download it and persist ONLY the code.
  const handleDownloadArt = async () => {
    setIsGenerating(true);
    try {
      const resultado = await renderVinheta({
        templateId: template.id,
        dados: { nome, datas, frase: mensagem },
        fotoUrl: photoUrl,
        framing: { zoom: fotoZoom, posX: fotoPosX, posY: fotoPosY },
      });

      // C5/SPEC 007 + SPEC 008: guarda só o CÓDIGO da arte (template, textos
      // e framing), nunca a imagem — e a FOTO nunca sai do dispositivo.
      try {
        saveDeviceArte(window.localStorage, {
          templateId: template.id,
          ratio: '9:16',
          nome,
          datas,
          mensagem,
          cerimonia,
          fotoZoom,
          fotoPosX,
          fotoPosY,
        });
      } catch { /* storage bloqueado: a arte sai mesmo assim */ }

      // SPEC 008: o mesmo código vai para o Supabase (tabela `homenagens`,
      // coluna `artes`), sobre o registro da conversa. Falha de rede NÃO
      // bloqueia a arte — o visitante já tem o PNG.
      setServerNote('');
      void new MemorialApi().saveArte({
        template_id: template.id,
        nome,
        datas,
        frase: mensagem,
        ...(cerimonia ? { cerimonia } : {}),
        foto_zoom: fotoZoom,
        foto_pos_x: fotoPosX,
        foto_pos_y: fotoPosY,
      }).then(() => setServerNote(''))
        .catch(() => setServerNote('A arte está salva neste aparelho. Quando a internet voltar, sincronizamos o restante.'));

      const link = document.createElement('a');
      link.download = `homenagem-${asciiFilename(nome, 'arte')}-${template.id}.png`;
      link.href = resultado.dataUrl;
      link.click();

      setIsGenerating(false);
      setDownloadSuccess(true);
      setTimeout(() => setDownloadSuccess(false), 4000);
    } catch (err) {
      console.error('Erro ao gerar arte:', err);
      setIsGenerating(false);
    }
  };

  const templatePlaceholder = vinhetaAssetUrl(template.id, 'placeholder');

  return (
    <div className="flex flex-col w-full max-w-7xl mx-auto px-4 sm:px-8 pt-3 sm:pt-6 pb-[96px] sm:pb-[110px] animate-fadeIn font-sans">
      {/* Touch Modal for Image Cropping — a moldura usa a caixa REAL do
          template (proporção, forma e raio), então o visitante enquadra
          exatamente o espaço onde a foto vai (sem recorte duplo). */}
      <ImageTouchModal
        isOpen={Boolean(rawPhotoToCrop)}
        imageSrc={rawPhotoToCrop || ''}
        aspectRatio={template.foto.largura / template.foto.altura}
        frameShape={template.foto}
        onConfirm={(cropped) => {
          setPhotoUrl(cropped);
          setRawPhotoToCrop(null);
        }}
        onClose={() => setRawPhotoToCrop(null)}
      />

      {/* Hidden file input */}
      <input
        type="file"
        ref={fileInputRef}
        onChange={handlePhotoSelect}
        accept="image/*"
        aria-label="Carregar foto da pessoa homenageada"
        className="hidden"
      />

      {/* ========================================================================= */}
      {/* VIEW 1: GALERIA DOS 6 MODELOS (pacote fechado da Muse)                    */}
      {/* ========================================================================= */}
      {viewMode === 'gallery' ? (
        <div className="flex flex-col flex-1">
          {/* Breadcrumb Navigation Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 mb-3 sm:mb-6 pb-2 sm:pb-3 border-b border-hairline">
            <button
              onClick={() => onNavigate('artes-submenu')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl btn-tactile text-xs sm:text-sm font-medium text-secondary hover:text-primary transition-all cursor-pointer font-sans"
            >
              <ArrowLeft className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-accent-wine" />
              <span>Voltar para Formatos</span>
            </button>

            {/* Interactive Breadcrumb */}
            <nav className="flex items-center gap-1 sm:gap-2 text-xs sm:text-sm font-medium bg-surface-elevated px-2 sm:px-3 py-1 rounded-xl border border-hairline">
              <button
                type="button"
                onClick={handleBackToGallery}
                className="px-2.5 sm:px-3 py-0.5 sm:py-1 rounded-lg transition-all cursor-pointer btn-tactile-white text-xs sm:text-sm font-sans"
              >
                1. Modelos
              </button>
              <span className="text-muted">/</span>
              <button
                type="button"
                onClick={() => handleGoToCustomize()}
                className="px-2.5 sm:px-3 py-0.5 sm:py-1 rounded-lg transition-all cursor-pointer text-secondary hover:text-primary hover:bg-surface text-xs sm:text-sm font-sans"
              >
                2. Personalização
              </button>
            </nav>
          </div>

          {/* Header */}
          <div className="text-center mb-4 sm:mb-8">
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-surface-elevated border border-hairline text-secondary text-[13px] sm:text-xs font-semibold mb-2 shadow-sm font-sans">
              <Layers className="w-3 h-3 text-accent-wine" />
              <span>Modelos Solenes Oficiais</span>
            </div>

            <div className="mb-1.5">
              <BlurText
                text="Selecione o modelo que deseja"
                delay={40}
                animateBy="words"
                direction="top"
                className="text-2xl sm:text-4xl md:text-5xl font-extrabold tracking-tight text-primary font-sans inline-block"
              />
            </div>

            <p className="text-xs sm:text-sm md:text-base text-secondary max-w-xl mx-auto leading-relaxed font-sans">
              6 modelos oficiais em alta resolução (Stories, 9:16) — todos com a foto opcional
            </p>
          </div>

          {/* Galeria dos 6 modelos (2 colunas no celular, 3 no desktop) */}
          <div className="grid grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-6 lg:gap-8 mb-24">
            {VINHETA_MODELOS.map((tmpl) => {
              const isSelected = selectedTemplate.id === tmpl.id;

              return (
                <button
                  key={tmpl.id}
                  type="button"
                  onClick={() => setSelectedTemplate(tmpl)}
                  onDoubleClick={() => handleGoToCustomize(tmpl)}
                  data-modelo={tmpl.template.id}
                  aria-pressed={isSelected}
                  aria-label={`${tmpl.label} (${tmpl.tag})${isSelected ? ' — selecionado' : ''}`}
                  className={`group relative rounded-[24px] cursor-pointer text-left transition-all duration-300 select-none overflow-hidden aspect-[3/4] card-tactile ${
                    isSelected
                      ? 'border-[3px] border-accent-wine shadow-lg scale-[1.01]'
                      : 'border-[3px] border-hairline hover:border-accent-wine/40 bg-surface shadow-sm'
                  }`}
                >
                  {/* Prévia fiel: a prova oficial do próprio modelo */}
                  <img
                    src={vinhetaAssetUrl(tmpl.template.id, 'prova')}
                    alt={`Prévia do modelo ${tmpl.nome}`}
                    className="absolute inset-0 w-full h-full object-cover"
                    loading="lazy"
                  />

                  {/* Top Right Format Tag Badge */}
                  <div className="absolute top-3.5 right-3.5 z-20">
                    <span className="text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-md bg-surface/90 border border-hairline text-primary backdrop-blur-md font-sans">
                      {tmpl.tag}
                    </span>
                  </div>

                  {/* Bottom Left Discreet Uppercase Label */}
                  <div className="absolute bottom-3.5 left-3.5 z-20 max-w-[70%]">
                    <span className="inline-block px-3 py-1.5 rounded-lg bg-surface/90 backdrop-blur-md border border-hairline text-xs font-bold tracking-wider text-primary uppercase shadow-md font-sans truncate">
                      {tmpl.label}
                    </span>
                  </div>

                  {/* Top Left Selected Checkmark Badge */}
                  {isSelected && (
                    <div className="absolute top-3.5 left-3.5 z-20 w-7 h-7 rounded-full bg-red-600 border border-white/50 flex items-center justify-center shadow-md">
                      <Check className="w-4 h-4 text-white stroke-[3]" />
                    </div>
                  )}
                </button>
              );
            })}
          </div>

          {/* Sticky Bottom Action Bar with High Contrast Next Button */}
          <div className="fixed bottom-0 left-0 right-0 z-40 bg-surface/90 backdrop-blur-xl border-t border-hairline px-4 sm:px-8 py-3.5 shadow-lg transition-colors">
            <div className="max-w-7xl mx-auto flex items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <div
                  className="w-3.5 h-3.5 rounded-full"
                  style={{ backgroundColor: selectedTemplate.themeColor }}
                />
                <div className="text-xs sm:text-sm text-secondary font-sans">
                  <span>Modelo selecionado: </span>
                  <span className="font-bold text-primary">{selectedTemplate.nome}</span>
                  <span className="text-muted ml-1.5 hidden sm:inline">({selectedTemplate.tag})</span>
                </div>
              </div>

              <div className="flex items-center gap-3">
                <button
                  onClick={() => handleGoToCustomize()}
                  className="min-h-11 btn-tactile-white font-bold px-6 sm:px-8 py-3 rounded-full shadow-md flex items-center gap-2 text-sm sm:text-base cursor-pointer font-sans"
                >
                  <span>Avançar para Personalizar</span>
                  <ArrowRight className="w-4 h-4 stroke-[2.5]" />
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* ========================================================================= */
        /* VIEW 2: CUSTOMIZE & PREVIEW STAGE                                         */
        /* ========================================================================= */
        <div className="flex flex-col flex-1 animate-fadeIn">
          {/* Breadcrumb Navigation Bar */}
          <div className="flex flex-wrap items-center justify-between gap-4 mb-6 pb-3 border-b border-hairline">
            <button
              onClick={handleBackToGallery}
              className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-xl btn-tactile text-xs sm:text-sm font-medium text-secondary hover:text-primary transition-all cursor-pointer font-sans"
            >
              <ArrowLeft className="w-4 h-4 text-accent-wine" />
              <span>← Voltar aos Modelos</span>
            </button>

            {/* Interactive Breadcrumb */}
            <nav className="flex items-center gap-1.5 sm:gap-2 text-xs sm:text-sm font-medium bg-surface-elevated px-2 sm:px-3 py-1 sm:py-1.5 rounded-xl border border-hairline">
              <button
                type="button"
                onClick={handleBackToGallery}
                className="px-3 py-1 rounded-lg transition-all cursor-pointer text-secondary hover:text-primary hover:bg-surface font-sans"
              >
                1. Modelos
              </button>
              <span className="text-muted">/</span>
              <button
                type="button"
                className="px-3 py-1 rounded-lg transition-all cursor-pointer btn-tactile-white text-xs sm:text-sm font-sans"
              >
                2. Personalização
              </button>
            </nav>
          </div>

          {/* Heading */}
          <div className="mb-8">
            <h1 className="text-2xl sm:text-4xl font-extrabold text-primary tracking-tight font-sans">
              Personalizar Homenagem ({selectedTemplate.tag})
            </h1>
            <p className="mt-1 text-sm sm:text-base text-secondary font-sans">
              Preencha os dados e gere a imagem em alta resolução ({selectedTemplate.tag} · PNG). A foto é opcional.
            </p>
          </div>

          {/* 2-Column Responsive Layout: Controls & Live Preview */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start mb-16">
            {/* Left Column: Form Controls (7 cols on lg) */}
            <div className="lg:col-span-7 space-y-6">
              {/* Photo Section — OPCIONAL (nota do operador 01/01/2027) */}
              <div className="p-6 rounded-2xl bg-surface border border-hairline shadow-sm card-tactile">
                <label className="block text-sm font-bold text-primary mb-1 font-sans">
                  1. Foto da Pessoa Homenageada (Opcional)
                </label>
                <p className="text-[13px] text-secondary mb-3 font-sans">
                  Sem foto, a arte sai com o espaço reservado do modelo — nada fica pendente.
                </p>
                <div className="flex flex-wrap items-center gap-4">
                  <div className="w-20 h-20 rounded-2xl border border-hairline bg-surface-elevated overflow-hidden flex items-center justify-center">
                    {photoUrl ? (
                      <img
                        src={photoUrl}
                        alt="Foto Selecionada"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <ImageIcon className="w-8 h-8 text-secondary" />
                    )}
                  </div>

                  <div className="flex flex-col gap-2">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="px-4 py-2 rounded-xl btn-tactile text-xs sm:text-sm font-semibold text-primary transition-all flex items-center gap-2 cursor-pointer font-sans"
                      >
                        <ImageIcon className="w-4 h-4 text-accent-wine" />
                        <span>Carregar da Galeria</span>
                      </button>

                      {photoUrl && (
                        <button
                          type="button"
                          onClick={() => setRawPhotoToCrop(photoUrl)}
                          className="px-4 py-2 rounded-xl btn-tactile text-xs sm:text-sm font-semibold text-secondary hover:text-primary transition-all flex items-center gap-1.5 cursor-pointer font-sans"
                        >
                          <Move className="w-3.5 h-3.5 text-accent-wine" />
                          <span>Arrastar e enquadrar</span>
                        </button>
                      )}
                    </div>
                    <span className="text-[13px] text-muted font-sans">
                      Formatos aceitos: JPG, PNG, WebP
                    </span>
                  </div>
                </div>

                {/* Enquadramento leigo (nota do Kevinny 02/01/2027): nada de
                    "Mover horizontal/vertical". A pessoa arrasta a foto dentro
                    da moldura e aproxima/afasta — sem número de eixo na tela.
                    O código da arte segue guardando foto_pos_x/foto_pos_y. */}
                {photoUrl && (
                  <div className="mt-4 space-y-2 p-3 rounded-xl bg-surface-elevated border border-hairline">
                    <p className="text-xs font-semibold text-secondary font-sans">
                      Enquadramento da foto
                    </p>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setFotoZoom((z) => Math.max(1, Math.round((z - 0.1) * 100) / 100))}
                        aria-label="Afastar a foto"
                        className="px-4 py-2 rounded-xl btn-tactile text-xs sm:text-sm font-semibold text-primary flex items-center gap-1.5 cursor-pointer font-sans"
                      >
                        <ZoomOut className="w-4 h-4 text-accent-wine" />
                        <span>Afastar</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setFotoZoom((z) => Math.min(3, Math.round((z + 0.1) * 100) / 100))}
                        aria-label="Aproximar a foto"
                        className="px-4 py-2 rounded-xl btn-tactile text-xs sm:text-sm font-semibold text-primary flex items-center gap-1.5 cursor-pointer font-sans"
                      >
                        <ZoomIn className="w-4 h-4 text-accent-wine" />
                        <span>Aproximar</span>
                      </button>
                    </div>
                    <p className="text-[13px] text-muted font-sans">
                      Arraste a foto para enquadrar dentro da moldura.
                    </p>
                  </div>
                )}
              </div>

              {/* Text Fields */}
              <div className="p-6 rounded-2xl bg-surface border border-hairline shadow-sm card-tactile space-y-4">
                <label className="block text-sm font-bold text-primary font-sans">
                  2. Dados da Homenagem
                </label>

                {prefilled && (
                  <p role="status" className="p-3 rounded-xl bg-surface-elevated border border-hairline text-[13px] text-secondary font-sans">
                    Preenchemos com os dados que você já contou no atendimento. Pode editar à vontade aqui.
                  </p>
                )}

                <div>
                  <label htmlFor="templates-nome" className="block text-xs font-semibold text-secondary mb-1 font-sans">
                    Nome Completo
                  </label>
                  <input
                    id="templates-nome"
                    type="text"
                    value={nome}
                    onChange={(e) => setNome(e.target.value)}
                    placeholder="Nome de quem será homenageado"
                    className="w-full px-4 py-2.5 rounded-xl bg-surface-elevated border border-hairline text-primary placeholder:text-muted text-base focus:border-accent-wine focus:outline-none transition-colors font-sans"
                  />
                </div>

                <div>
                  <label htmlFor="templates-datas" className="block text-xs font-semibold text-secondary mb-1 font-sans">
                    Datas (Nascimento e Falecimento)
                  </label>
                  <input
                    id="templates-datas"
                    type="text"
                    value={datas}
                    onChange={(e) => setDatas(e.target.value)}
                    placeholder="Ex: * 15/04/1954  † 20/11/2026"
                    className="w-full px-4 py-2.5 rounded-xl bg-surface-elevated border border-hairline text-primary placeholder:text-muted text-base focus:border-accent-wine focus:outline-none transition-colors font-mono"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label htmlFor="templates-mensagem" className="block text-xs font-semibold text-secondary font-sans">
                      Mensagem de Conforto
                    </label>
                    <span className="text-[13px] text-muted font-sans">Sugestões rápidas abaixo</span>
                  </div>
                  <textarea
                    id="templates-mensagem"
                    rows={3}
                    value={mensagem}
                    onChange={(e) => setMensagem(e.target.value)}
                    className="w-full px-4 py-2.5 rounded-xl bg-surface-elevated border border-hairline text-primary placeholder:text-muted text-base focus:border-accent-wine focus:outline-none transition-colors resize-none font-sans"
                  />

                  {/* Quick message pills */}
                  <div className="flex flex-wrap gap-1.5 mt-2">
                    <button
                      type="button"
                      onClick={() =>
                        setMensagem(
                          'Combati o bom combate, acabei a carreira, guardei a fé. Sua memória viverá eternamente em nossos corações.'
                        )
                      }
                      className="px-2.5 py-1 rounded-lg bg-surface-elevated border border-hairline text-[13px] text-secondary hover:text-primary transition-colors font-sans cursor-pointer"
                    >
                      "Combati o bom combate..."
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setMensagem(
                          'Aqueles que amamos nunca morrem, apenas partem antes de nós. O amor é infinito.'
                        )
                      }
                      className="px-2.5 py-1 rounded-lg bg-surface-elevated border border-hairline text-[13px] text-secondary hover:text-primary transition-colors font-sans cursor-pointer"
                    >
                      "Aqueles que amamos..."
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setMensagem(
                          'Sua presença continuará guiando nossos passos. Descanse na paz eterna do Senhor.'
                        )
                      }
                      className="px-2.5 py-1 rounded-lg bg-surface-elevated border border-hairline text-[13px] text-secondary hover:text-primary transition-colors font-sans cursor-pointer"
                    >
                      "Descanse na paz eterna..."
                    </button>
                  </div>
                </div>

                <div>
                  <label htmlFor="templates-cerimonia" className="block text-xs font-semibold text-secondary mb-1 font-sans">
                    Cerimônia / Local (Opcional)
                  </label>
                  <input
                    id="templates-cerimonia"
                    type="text"
                    value={cerimonia}
                    onChange={(e) => setCerimonia(e.target.value)}
                    placeholder="Ex: Velório Municipal • Sala 02 — Sepultamento às 16h"
                    className="w-full px-4 py-2.5 rounded-xl bg-surface-elevated border border-hairline text-primary placeholder:text-muted text-base focus:border-accent-wine focus:outline-none transition-colors font-sans"
                  />
                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex flex-col sm:flex-row items-center gap-4 pt-2">
                <button
                  type="button"
                  onClick={handleDownloadArt}
                  disabled={isGenerating}
                  className="w-full sm:flex-1 py-4 px-6 rounded-2xl btn-tactile-white font-bold text-base flex items-center justify-center gap-2.5 shadow-md cursor-pointer font-sans"
                >
                  {isGenerating ? (
                    <>
                      <Loader2 className="w-5 h-5 animate-spin" />
                      <span>Gerando Homenagem em Alta Resolução...</span>
                    </>
                  ) : (
                    <>
                      <Download className="w-5 h-5 stroke-[2.5]" />
                      <span>Baixar Arte Pronta ({selectedTemplate.tag} — PNG)</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleBackToGallery}
                  className="w-full sm:w-auto px-6 py-4 rounded-2xl btn-tactile text-secondary hover:text-primary font-semibold text-sm transition-all font-sans cursor-pointer"
                >
                  Trocar Modelo
                </button>
              </div>

              {downloadSuccess && (
                <div className="p-4 rounded-xl bg-surface-elevated border border-hairline text-emerald-600 dark:text-emerald-400 text-xs sm:text-sm flex items-center gap-2.5 animate-fadeIn font-sans">
                  <CheckCircle2 className="w-5 h-5 flex-shrink-0" />
                  <span>
                    Arte baixada com sucesso.
                  </span>
                </div>
              )}
              {serverNote && (
                <p role="status" className="p-4 rounded-xl bg-surface-elevated border border-hairline text-xs sm:text-sm text-secondary font-sans">
                  {serverNote}
                </p>
              )}
            </div>

            {/* Right Column: Live Realistic Preview (5 cols on lg) */}
            <div className="lg:col-span-5 sticky top-8">
              <div className="p-4 sm:p-5 rounded-2xl bg-surface border border-hairline shadow-sm flex flex-col items-center card-tactile">
                <div className="w-full flex items-center justify-between mb-3 px-1">
                  <span className="text-xs font-bold text-secondary uppercase tracking-wider flex items-center gap-1.5 font-sans">
                    <Eye className="w-3.5 h-3.5 text-accent-wine" />
                    <span>Prévia em Tempo Real</span>
                  </span>
                  <span className="text-[13px] font-mono text-muted">
                    {selectedTemplate.tag}
                  </span>
                </div>

                {/* Prévia REAL: o mesmo render do download (3 camadas + auto-ajuste) */}
                <div className="relative w-full max-w-[340px] aspect-[9/16] rounded-xl overflow-hidden shadow-xl border-2 border-hairline bg-surface-elevated flex items-center justify-center">
                  {previewBusy && !previewSrc && (
                    <Loader2 className="w-6 h-6 animate-spin text-secondary" />
                  )}
                  {previewSrc && (
                    <img
                      src={previewSrc}
                      alt={`Prévia da vinheta no modelo ${template.nome}`}
                      className="w-full h-full object-contain"
                    />
                  )}
                  {!previewSrc && !previewBusy && (
                    <img
                      src={templatePlaceholder}
                      alt={`Prévia indisponível — modelo ${template.nome}`}
                      className="w-full h-full object-contain opacity-40"
                    />
                  )}
                </div>

                {/* Diagnóstico honesto do ajuste (prova do auto-ajuste no E2E). */}
                {diagnostico && (
                  <p
                    role="status"
                    className="mt-3 w-full text-[13px] text-secondary font-sans px-1"
                  >
                    {diagnostico.layout.estourou
                      ? 'O texto está muito longo para este modelo — encurte para caber com folga.'
                      : diagnostico.usouPlaceholder
                        ? 'Prévia com o espaço reservado do modelo (sem foto anexada).'
                        : 'Texto dentro da zona do modelo, com a foto na caixa.'}
                  </p>
                )}
                {diagnostico && (
                  <div
                    hidden
                    data-previa-diagnostico={JSON.stringify(diagnostico)}
                  />
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
