import { useState } from 'react';
import {
  Check,
  Download,
  Lock,
  Send,
  ShieldAlert,
  User,
  X,
  ZoomIn,
} from 'lucide-react';
import type { ChannelMessage } from '../types/intercom';
import type { TranslationDict } from '../i18n/translations';
import type { MobileCopy } from '../i18n/mobileCopy';
import { downloadMediaDataUrl } from '../utils/imageCompress';

interface CameraMediaPanelProps {
  t: TranslationDict;
  mobileCopy: MobileCopy;
  isConnected: boolean;
  messages: ChannelMessage[];
  uploadProgress: number | null;
  onSendText: (text: string) => Promise<void>;
  embedded?: boolean;
}

export function CameraMediaPanel({
  t,
  mobileCopy,
  isConnected,
  messages,
  uploadProgress,
  onSendText,
  embedded = false,
}: CameraMediaPanelProps) {
  const [textInput, setTextInput] = useState('');
  const [lightboxImage, setLightboxImage] = useState<string | null>(null);
  const [downloadedId, setDownloadedId] = useState<string | null>(null);

  const handleSendText = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = textInput.trim();
    if (!cleaned || !isConnected) return;
    setTextInput('');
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
      {/* Text Message Composer + Encrypted Channel Feed */}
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
            onChange={(e) => setTextInput(e.target.value)}
            placeholder={t.media.messagePlaceholder}
            maxLength={400}
            className={`flex-1 px-3 rounded-xl border text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-orange-600 ${
              embedded
                ? 'min-h-[38px] py-1.5 bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-xs'
                : 'min-h-[44px] py-2 bg-slate-50 dark:bg-slate-800/80 border-slate-200 dark:border-slate-700 text-sm'
            }`}
          />
          <button
            type="submit"
            disabled={!isConnected || !textInput.trim()}
            className={`rounded-xl bg-orange-600 hover:bg-orange-700 text-white disabled:opacity-40 font-bold flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
              embedded ? 'min-h-[38px] px-3 py-1.5 text-xs' : 'min-h-[44px] px-4 py-2 text-sm'
            }`}
          >
            <Send className={embedded ? 'w-3.5 h-3.5' : 'w-4 h-4'} />
            <span>{t.media.sendText}</span>
          </button>
        </form>

        {uploadProgress !== null ? (
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-300">
              <span>{mobileCopy.uploadingMediaProgress}</span>
              <span className="font-mono font-bold tabular-nums">{uploadProgress}%</span>
            </div>
            <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-orange-600 transition-all duration-150"
                style={{ width: `${uploadProgress}%` }}
              />
            </div>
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
                <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400 mb-1.5">
                  <div className="flex items-center gap-2 min-w-0">
                    {msg.senderAvatar ? (
                      <img
                        src={msg.senderAvatar}
                        alt={msg.senderName}
                        className="w-6 h-6 rounded-full object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                      />
                    ) : (
                      <span className="w-6 h-6 rounded-full bg-slate-200 dark:bg-slate-700 flex items-center justify-center shrink-0">
                        <User className="w-3.5 h-3.5 text-slate-600 dark:text-slate-300" />
                      </span>
                    )}
                    <span className="font-bold text-slate-900 dark:text-slate-100 truncate">
                      {msg.senderName}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono">
                      {new Date(msg.timestamp).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      })}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0 font-mono">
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
                  <div className="mt-1 flex flex-col gap-1.5">
                    <button
                      type="button"
                      onClick={() => setLightboxImage(msg.imageDataUrl!)}
                      className="relative group rounded-lg overflow-hidden border border-slate-200 dark:border-slate-700 text-left"
                    >
                      <img
                        src={msg.imageDataUrl}
                        alt={msg.caption || 'Field photo'}
                        className="w-full max-h-[240px] object-cover block"
                      />
                      <span className="absolute bottom-2 end-2 p-1.5 rounded-lg bg-black/70 text-white opacity-90">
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
                        {msg.fileSize ? ` · ${(msg.fileSize / (1024 * 1024)).toFixed(1)} MB` : ''}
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
              </article>
            ))
          )}
        </div>
      </section>

      {lightboxImage ? (
        <div
          className="fixed inset-0 z-50 bg-black/90 flex items-center justify-center p-4"
          onClick={() => setLightboxImage(null)}
        >
          <div className="absolute top-4 end-4 flex items-center gap-2">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                void handleDownload('lightbox', lightboxImage, 'wavelink-photo');
              }}
              className="min-h-[44px] px-4 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-bold flex items-center gap-1.5"
            >
              <Download className="w-4 h-4" />
              <span>{mobileCopy.downloadMedia}</span>
            </button>
            <button
              type="button"
              onClick={() => setLightboxImage(null)}
              className="min-h-[44px] min-w-[44px] rounded-xl bg-white/15 text-white flex items-center justify-center"
              aria-label="Close"
            >
              <X className="w-6 h-6" />
            </button>
          </div>
          <img
            src={lightboxImage}
            alt="Full resolution preview"
            className="max-w-full max-h-full object-contain rounded-lg"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      ) : null}
    </div>
  );
}
