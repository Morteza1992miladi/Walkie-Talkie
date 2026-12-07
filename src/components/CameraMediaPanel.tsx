import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Download,
  File as FileIcon,
  FileAudio,
  Film,
  Image as ImageIcon,
  Lock,
  MessageSquareText,
  Send,
  ShieldAlert,
  User,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { ChannelMessage, IncomingTransferPreview } from '../types/intercom';
import type { TranslationDict } from '../i18n/translations';
import type { MobileCopy } from '../i18n/mobileCopy';
import { downloadMediaDataUrl } from '../utils/imageCompress';

interface CameraMediaPanelProps {
  t: TranslationDict;
  mobileCopy: MobileCopy;
  isConnected: boolean;
  messages: ChannelMessage[];
  incomingTransfers?: IncomingTransferPreview[];
  uploadProgress: number | null;
  onCancelUpload?: () => void;
  onTypingPreview?: (text: string) => void;
  targetBadgeLabel?: string;
  onSendText: (text: string) => Promise<void>;
  embedded?: boolean;
}

function formatFileSizeLabel(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function CameraMediaPanel({
  t,
  mobileCopy,
  isConnected,
  messages,
  incomingTransfers = [],
  uploadProgress,
  onCancelUpload,
  onTypingPreview,
  targetBadgeLabel,
  onSendText,
  embedded = false,
}: CameraMediaPanelProps) {
  const [textInput, setTextInput] = useState('');
  const [lightboxMedia, setLightboxMedia] = useState<{
    url: string;
    title?: string;
    isAvatar?: boolean;
  } | null>(null);
  const [lightboxZoom, setLightboxZoom] = useState<number>(1);
  const [downloadedId, setDownloadedId] = useState<string | null>(null);
  const lastPreviewSentAtRef = useRef<number>(0);

  useEffect(() => {
    if (!lightboxMedia) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLightboxMedia(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxMedia]);

  const openLightbox = (url: string, title?: string, isAvatar = false) => {
    setLightboxZoom(1);
    setLightboxMedia({ url, title, isAvatar });
  };

  const handleInputChange = (val: string) => {
    setTextInput(val);
    if (!isConnected || !onTypingPreview) return;
    const now = Date.now();
    if (!val.trim()) {
      lastPreviewSentAtRef.current = 0;
      onTypingPreview('');
      return;
    }
    if (now - lastPreviewSentAtRef.current >= 420) {
      lastPreviewSentAtRef.current = now;
      onTypingPreview(val);
    }
  };

  const handleSendText = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = textInput.trim();
    if (!cleaned || !isConnected) return;
    setTextInput('');
    lastPreviewSentAtRef.current = 0;
    onTypingPreview?.('');
    await onSendText(cleaned);
  };

  const handleDownload = async (
    id: string,
    mediaUrl: string,
    prefix: string,
    preferredName?: string,
  ) => {
    try {
      await downloadMediaDataUrl(mediaUrl, `${prefix}-${id.slice(0, 8)}`, preferredName);
      setDownloadedId(id);
      setTimeout(() => setDownloadedId(null), 1800);
    } catch {
      // ignore
    }
  };

  return (
    <div className={embedded ? 'w-full flex flex-col gap-2' : 'flex flex-col gap-4'}>
      {/* Text Message Composer + Live Incoming Transfer Previews + Encrypted Channel Feed */}
      <section
        className={
          embedded
            ? 'bg-slate-50 dark:bg-slate-800/70 rounded-2xl border border-slate-200 dark:border-slate-700/70 p-2.5 flex flex-col gap-2'
            : 'bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col gap-3'
        }
      >
        <form onSubmit={handleSendText} className="flex items-center gap-1.5">
          <input
            type="text"
            value={textInput}
            onChange={(e) => handleInputChange(e.target.value)}
            placeholder={
              targetBadgeLabel
                ? `${t.media.messagePlaceholder} (${targetBadgeLabel})`
                : t.media.messagePlaceholder
            }
            maxLength={400}
            className={`flex-1 min-w-0 px-3 rounded-xl border text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-orange-600 ${
              embedded
                ? 'min-h-[40px] py-1.5 bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-xs'
                : 'min-h-[44px] py-2 bg-slate-50 dark:bg-slate-800/80 border-slate-200 dark:border-slate-700 text-sm'
            }`}
          />
          <button
            type="submit"
            disabled={!isConnected || !textInput.trim()}
            className={`rounded-xl bg-orange-600 hover:bg-orange-700 text-white disabled:opacity-40 font-bold flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
              embedded ? 'min-h-[40px] px-3 py-1.5 text-xs' : 'min-h-[44px] px-4 py-2 text-sm'
            }`}
          >
            <Send className={embedded ? 'w-3.5 h-3.5' : 'w-4 h-4'} />
            <span>{t.media.sendText}</span>
          </button>
        </form>

        {uploadProgress !== null ? (
          <div className="flex flex-col gap-1.5 rounded-xl bg-orange-50 dark:bg-orange-950/30 border border-orange-200 dark:border-orange-900/50 px-2.5 py-2">
            <div className="flex items-center justify-between gap-2 text-xs text-orange-800 dark:text-orange-300">
              <span className="font-semibold truncate">{mobileCopy.uploadingMediaProgress}</span>
              <div className="flex items-center gap-2 shrink-0">
                <span className="font-mono font-bold tabular-nums">{uploadProgress}%</span>
                {onCancelUpload ? (
                  <button
                    type="button"
                    onClick={onCancelUpload}
                    className="min-h-[30px] px-2.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-[11px] font-bold flex items-center gap-1 whitespace-nowrap"
                  >
                    <X className="w-3.5 h-3.5" />
                    <span>{mobileCopy.cancelUploadBtn}</span>
                  </button>
                ) : null}
              </div>
            </div>
            <div className="w-full h-2 rounded-full bg-orange-200 dark:bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-orange-600 transition-all duration-150"
                style={{ width: `${uploadProgress}%` }}
              />
            </div>
          </div>
        ) : null}

        {/* Live Receiver Previews while sender is typing or streaming media */}
        {incomingTransfers.length > 0 ? (
          <div className="flex flex-col gap-2">
            {incomingTransfers.map((item) => (
              <div
                key={item.transferId}
                className="rounded-xl border border-amber-300 dark:border-amber-700/70 bg-amber-50/90 dark:bg-amber-950/35 p-2.5 flex items-start gap-2.5"
              >
                {item.thumbnailDataUrl ? (
                  <img
                    src={item.thumbnailDataUrl}
                    alt={item.fileName || 'Incoming preview'}
                    className="w-12 h-12 rounded-lg object-cover border border-amber-300 dark:border-amber-700 shrink-0 bg-black"
                  />
                ) : (
                  <div className="w-10 h-10 rounded-lg bg-amber-100 dark:bg-amber-900/50 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0">
                    {item.kind === 'video' ? (
                      <Film className="w-5 h-5" />
                    ) : item.kind === 'photo' ? (
                      <ImageIcon className="w-5 h-5" />
                    ) : item.kind === 'audio' ? (
                      <FileAudio className="w-5 h-5" />
                    ) : item.kind === 'file' ? (
                      <FileIcon className="w-5 h-5" />
                    ) : (
                      <MessageSquareText className="w-5 h-5" />
                    )}
                  </div>
                )}

                <div className="min-w-0 flex-1 flex flex-col gap-1">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      {item.senderAvatar ? (
                        <img
                          src={item.senderAvatar}
                          alt={item.senderName}
                          className="w-8 h-8 rounded-full object-cover border border-amber-300 dark:border-amber-700 shrink-0"
                        />
                      ) : null}
                      <span className="font-bold text-slate-900 dark:text-slate-100 truncate">
                        {item.senderName}
                      </span>
                      <span className="text-[11px] font-semibold text-amber-800 dark:text-amber-300 whitespace-nowrap">
                        {item.kind === 'text'
                          ? mobileCopy.typingPreviewLabel
                          : mobileCopy.incomingPreviewLabel}
                      </span>
                      {item.isPrivate ? (
                        <span className="text-[10px] font-bold text-orange-700 dark:text-orange-400 whitespace-nowrap">
                          · {mobileCopy.privateToBadge}
                        </span>
                      ) : null}
                    </div>
                    {item.kind !== 'text' ? (
                      <span className="font-mono text-[11px] font-bold text-amber-800 dark:text-amber-300 tabular-nums shrink-0">
                        {item.percent}%
                      </span>
                    ) : null}
                  </div>

                  {item.kind === 'text' && item.previewText ? (
                    <p className="text-xs text-slate-700 dark:text-slate-200 italic break-words">
                      “{item.previewText}”
                    </p>
                  ) : (
                    <>
                      <div className="text-[11px] font-medium text-slate-700 dark:text-slate-300 truncate">
                        {item.fileName || item.kind}
                        {item.fileSize ? ` · ${formatFileSizeLabel(item.fileSize)}` : ''}
                      </div>
                      <div className="w-full h-1.5 rounded-full bg-amber-200 dark:bg-slate-800 overflow-hidden">
                        <div
                          className="h-full bg-amber-500 transition-all duration-150"
                          style={{ width: `${Math.max(4, item.percent)}%` }}
                        />
                      </div>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        ) : null}

        <div
          className={`flex flex-col gap-2 overflow-y-auto pt-1 ${
            embedded ? 'max-h-[270px]' : 'max-h-[540px]'
          }`}
        >
          {messages.length === 0 ? (
            <p
              className={`text-slate-500 dark:text-slate-400 text-center ${
                embedded ? 'text-xs py-3' : 'text-sm py-10'
              }`}
            >
              {t.media.emptyFeed}
            </p>
          ) : (
            [...messages].reverse().map((msg) => (
              <article
                key={msg.id}
                className={`rounded-xl p-3 border ${
                  msg.kind === 'sos'
                    ? 'bg-red-50 dark:bg-red-950/40 border-red-300 dark:border-red-800'
                    : msg.isSelf
                      ? 'bg-slate-50 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700'
                      : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800'
                }`}
              >
                <div className="flex items-start justify-between gap-2 text-xs text-slate-500 dark:text-slate-400 mb-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    {msg.senderAvatar ? (
                      <button
                        type="button"
                        onClick={() => openLightbox(msg.senderAvatar!, msg.senderName, true)}
                        className="relative group w-11 h-11 sm:w-12 sm:h-12 rounded-full overflow-hidden border-2 border-orange-500/45 dark:border-orange-400/50 shadow-sm shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 transition-transform active:scale-95"
                        aria-label={msg.senderName}
                      >
                        <img
                          src={msg.senderAvatar}
                          alt={msg.senderName}
                          className="w-full h-full object-cover"
                        />
                      </button>
                    ) : (
                      <span className="w-11 h-11 sm:w-12 sm:h-12 rounded-full bg-slate-200 dark:bg-slate-700 flex items-center justify-center shrink-0">
                        <User className="w-5 h-5 text-slate-600 dark:text-slate-300" />
                      </span>
                    )}
                    <div className="min-w-0 flex flex-col">
                      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                        <span className="font-bold text-sm text-slate-900 dark:text-slate-100 truncate max-w-[160px] sm:max-w-none">
                          {msg.senderName}
                        </span>
                        {msg.targetPeerId ? (
                          <span className="text-[10px] font-bold text-orange-700 dark:text-orange-400 truncate">
                            → {msg.targetPeerName || mobileCopy.privateToBadge}
                          </span>
                        ) : null}
                      </div>
                      <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                        {new Date(msg.timestamp).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                        })}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0 font-mono pt-1">
                    {msg.encrypted ? (
                      <Lock className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                    ) : null}
                    <span>
                      {msg.transport === 'webrtc'
                        ? 'P2P'
                        : msg.transport === 'hotspot-qr'
                          ? 'Wi-Fi'
                          : 'Relay'}
                    </span>
                  </div>
                </div>

                {msg.kind === 'sos' ? (
                  <div className="flex items-center gap-2 text-red-700 dark:text-red-300 font-bold text-sm">
                    <ShieldAlert className="w-5 h-5 shrink-0" />
                    <span>
                      {t.media.sosBanner} {msg.senderName}
                    </span>
                  </div>
                ) : null}

                {msg.kind === 'status' && msg.statusCode ? (
                  <p className="text-sm font-semibold text-orange-700 dark:text-orange-400">
                    {msg.text}
                  </p>
                ) : null}

                {msg.kind === 'text' && msg.text ? (
                  <p className="text-sm text-slate-800 dark:text-slate-200 whitespace-pre-wrap break-words">
                    {msg.text}
                  </p>
                ) : null}

                {msg.kind === 'photo' && msg.imageDataUrl ? (
                  <div className="mt-1.5 flex flex-col gap-1.5">
                    <button
                      type="button"
                      onClick={() => openLightbox(msg.imageDataUrl!, msg.caption || msg.senderName, false)}
                      className="relative group w-full rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 text-start cursor-zoom-in focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-600"
                    >
                      <img
                        src={msg.imageDataUrl}
                        alt={msg.caption || 'Field photo'}
                        className="w-full max-h-[260px] object-cover block"
                      />
                      <span className="absolute bottom-2 end-2 p-2 rounded-lg bg-black/70 text-white opacity-95 shadow-sm">
                        <ZoomIn className="w-4 h-4" />
                      </span>
                    </button>
                    <div className="flex items-center justify-between gap-2">
                      {msg.caption ? (
                        <p className="text-xs text-slate-700 dark:text-slate-300 flex-1">
                          {msg.caption}
                        </p>
                      ) : (
                        <span />
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          void handleDownload(msg.id, msg.imageDataUrl!, 'wavelink-photo', msg.fileName)
                        }
                        className="min-h-[34px] px-3 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5 shrink-0"
                      >
                        {downloadedId === msg.id ? (
                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                        ) : (
                          <Download className="w-3.5 h-3.5" />
                        )}
                        <span>
                          {downloadedId === msg.id
                            ? mobileCopy.downloadedToast
                            : mobileCopy.downloadMedia}
                        </span>
                      </button>
                    </div>
                  </div>
                ) : null}

                {msg.kind === 'video' && msg.videoDataUrl ? (
                  <div className="mt-1 flex flex-col gap-1.5">
                    <video
                      src={msg.videoDataUrl}
                      controls
                      playsInline
                      preload="metadata"
                      className="w-full max-h-[260px] rounded-lg bg-black border border-slate-200 dark:border-slate-700 block"
                    />
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-xs text-slate-700 dark:text-slate-300 flex-1 min-w-0 truncate">
                        {msg.caption || msg.fileName || ''}
                        {msg.fileSize ? ` · ${formatFileSizeLabel(msg.fileSize)}` : ''}
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          void handleDownload(msg.id, msg.videoDataUrl!, 'wavelink-video', msg.fileName)
                        }
                        className="min-h-[34px] px-3 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5 shrink-0"
                      >
                        {downloadedId === msg.id ? (
                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                        ) : (
                          <Download className="w-3.5 h-3.5" />
                        )}
                        <span>
                          {downloadedId === msg.id
                            ? mobileCopy.downloadedToast
                            : mobileCopy.downloadMedia}
                        </span>
                      </button>
                    </div>
                  </div>
                ) : null}

                {msg.kind === 'audio' && msg.audioDataUrl ? (
                  <div className="mt-1 flex flex-col gap-1.5">
                    <audio
                      src={msg.audioDataUrl}
                      controls
                      preload="metadata"
                      className="w-full"
                    />
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300 min-w-0">
                        <FileAudio className="w-4 h-4 text-orange-600 shrink-0" />
                        <span className="truncate">
                          {msg.fileName || 'audio'}
                          {msg.fileSize ? ` · ${formatFileSizeLabel(msg.fileSize)}` : ''}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          void handleDownload(msg.id, msg.audioDataUrl!, 'wavelink-audio', msg.fileName)
                        }
                        className="min-h-[34px] px-3 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5 shrink-0"
                      >
                        {downloadedId === msg.id ? (
                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                        ) : (
                          <Download className="w-3.5 h-3.5" />
                        )}
                        <span>
                          {downloadedId === msg.id
                            ? mobileCopy.downloadedToast
                            : mobileCopy.downloadMedia}
                        </span>
                      </button>
                    </div>
                  </div>
                ) : null}

                {msg.kind === 'file' && msg.fileDataUrl ? (
                  <div className="mt-1 flex items-center justify-between gap-2 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 px-3 py-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <FileIcon className="w-5 h-5 text-orange-600 shrink-0" />
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                          {msg.fileName || 'file'}
                        </div>
                        {msg.fileSize ? (
                          <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                            {formatFileSizeLabel(msg.fileSize)}
                          </div>
                        ) : null}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        void handleDownload(msg.id, msg.fileDataUrl!, 'wavelink-file', msg.fileName)
                      }
                      className="min-h-[34px] px-3 py-1 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-bold flex items-center gap-1.5 shrink-0"
                    >
                      {downloadedId === msg.id ? (
                        <Check className="w-3.5 h-3.5" />
                      ) : (
                        <Download className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {downloadedId === msg.id
                          ? mobileCopy.downloadedToast
                          : mobileCopy.downloadMedia}
                      </span>
                    </button>
                  </div>
                ) : null}
              </article>
            ))
          )}
        </div>
      </section>

      {lightboxMedia ? (
        <div
          className="fixed inset-0 z-[80] bg-black/95 flex flex-col pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(0.75rem,env(safe-area-inset-bottom))]"
          onClick={() => setLightboxMedia(null)}
        >
          <div
            className="flex items-center justify-between gap-2 px-4 py-2 shrink-0"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="text-white text-sm font-bold truncate min-w-0">
              {lightboxMedia.title || ''}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setLightboxZoom((z) => (z >= 2.5 ? 1 : Number((z + 0.75).toFixed(2))))}
                className="min-h-[42px] min-w-[42px] px-2.5 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-bold flex items-center justify-center gap-1"
                aria-label="Zoom"
              >
                {lightboxZoom > 1 ? <ZoomOut className="w-4 h-4" /> : <ZoomIn className="w-4 h-4" />}
                <span className="font-mono">{lightboxZoom}x</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  void handleDownload('lightbox', lightboxMedia.url, 'wavelink-photo')
                }
                className="min-h-[42px] px-3.5 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-bold flex items-center gap-1.5"
              >
                <Download className="w-4 h-4" />
                <span className="hidden sm:inline">{mobileCopy.downloadMedia}</span>
              </button>
              <button
                type="button"
                onClick={() => setLightboxMedia(null)}
                className="min-h-[42px] min-w-[42px] rounded-xl bg-white/15 hover:bg-white/25 text-white flex items-center justify-center"
                aria-label="Close"
              >
                <X className="w-6 h-6" />
              </button>
            </div>
          </div>
          <div className="flex-1 overflow-auto grid place-items-center p-3 sm:p-6">
            <img
              src={lightboxMedia.url}
              alt={lightboxMedia.title || 'Full resolution preview'}
              onClick={(e) => {
                e.stopPropagation();
                setLightboxZoom((z) => (z > 1 ? 1 : 2));
              }}
              style={
                lightboxZoom > 1
                  ? lightboxMedia.isAvatar
                    ? {
                        width: `${Math.round(300 * lightboxZoom)}px`,
                        height: `${Math.round(300 * lightboxZoom)}px`,
                        maxWidth: 'none',
                        maxHeight: 'none',
                      }
                    : {
                        width: `${Math.round(92 * lightboxZoom)}vw`,
                        maxWidth: 'none',
                        maxHeight: 'none',
                      }
                  : undefined
              }
              className={`object-contain transition-all duration-200 ${
                lightboxZoom > 1 ? 'cursor-zoom-out' : 'cursor-zoom-in'
              } ${
                lightboxMedia.isAvatar
                  ? lightboxZoom === 1
                    ? 'w-[min(82vw,340px)] h-[min(82vw,340px)] rounded-3xl border-2 border-white/25 shadow-2xl'
                    : 'rounded-3xl border-2 border-white/25 shadow-2xl'
                  : lightboxZoom === 1
                    ? 'min-w-[min(88vw,340px)] max-w-[95vw] max-h-[82vh] rounded-xl shadow-2xl'
                    : 'rounded-xl shadow-2xl'
              }`}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}
