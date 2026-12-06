import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  ImagePlus,
  Lock,
  RefreshCw,
  Send,
  ShieldAlert,
  X,
  ZoomIn,
} from 'lucide-react';
import type { ChannelMessage } from '../types/intercom';
import type { TranslationDict } from '../i18n/translations';
import { compressFileToDataUrl, compressVideoFrameToDataUrl } from '../utils/imageCompress';

interface CameraMediaPanelProps {
  t: TranslationDict;
  isConnected: boolean;
  messages: ChannelMessage[];
  onSendPhoto: (imageDataUrl: string, caption?: string) => Promise<void>;
  onSendText: (text: string) => Promise<void>;
}

export function CameraMediaPanel({
  t,
  isConnected,
  messages,
  onSendPhoto,
  onSendText,
}: CameraMediaPanelProps) {
  const [cameraOpen, setCameraOpen] = useState(false);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [capturedPhoto, setCapturedPhoto] = useState<string | null>(null);
  const [caption, setCaption] = useState('');
  const [textInput, setTextInput] = useState('');
  const [sendingPhoto, setSendingPhoto] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraOpen(false);
  }, []);

  const startCamera = useCallback(
    async (mode: 'environment' | 'user') => {
      stopCamera();
      setCameraError(null);
      setCapturedPhoto(null);
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: mode },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });
        streamRef.current = stream;
        setCameraOpen(true);
        requestAnimationFrame(() => {
          if (videoRef.current) {
            videoRef.current.srcObject = stream;
            void videoRef.current.play().catch(() => {});
          }
        });
      } catch {
        setCameraError(t.media.cameraDenied);
        setCameraOpen(false);
      }
    },
    [stopCamera, t.media.cameraDenied],
  );

  useEffect(() => {
    return () => {
      if (streamRef.current) {
        for (const track of streamRef.current.getTracks()) track.stop();
      }
    };
  }, []);

  const handleFlipCamera = () => {
    const next = facingMode === 'environment' ? 'user' : 'environment';
    setFacingMode(next);
    if (cameraOpen) {
      void startCamera(next);
    }
  };

  const handleCapture = async () => {
    if (!videoRef.current) return;
    try {
      const dataUrl = await compressVideoFrameToDataUrl(videoRef.current, 1280, 0.78);
      setCapturedPhoto(dataUrl);
      stopCamera();
    } catch {
      setCameraError(t.media.cameraDenied);
    }
  };

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await compressFileToDataUrl(file, 1280, 0.78);
      setCapturedPhoto(dataUrl);
      setCameraError(null);
    } catch {
      setCameraError(t.media.cameraDenied);
    } finally {
      e.target.value = '';
    }
  };

  const handleSendCaptured = async () => {
    if (!capturedPhoto || !isConnected) return;
    setSendingPhoto(true);
    try {
      await onSendPhoto(capturedPhoto, caption.trim() || undefined);
      setCapturedPhoto(null);
      setCaption('');
    } finally {
      setSendingPhoto(false);
    }
  };

  const handleSendText = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = textInput.trim();
    if (!cleaned || !isConnected) return;
    setTextInput('');
    await onSendText(cleaned);
  };

  return (
    <div className="flex flex-col gap-4">
      {/* Live Camera & Photo Capture Card */}
      <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
            {t.media.liveCamera}
          </h2>
          <div className="flex items-center gap-2">
            {cameraOpen ? (
              <>
                <button
                  type="button"
                  onClick={handleFlipCamera}
                  className="min-h-[44px] px-3 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold flex items-center gap-1.5 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors whitespace-nowrap shrink-0"
                >
                  <RefreshCw className="w-4 h-4" />
                  <span>{t.media.switchCamera}</span>
                </button>
                <button
                  type="button"
                  onClick={stopCamera}
                  className="min-h-[44px] min-w-[44px] rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center justify-center hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors"
                  aria-label={t.media.closeCamera}
                >
                  <X className="w-5 h-5" />
                </button>
              </>
            ) : null}
          </div>
        </div>

        {!cameraOpen && !capturedPhoto ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => void startCamera(facingMode)}
              className="min-h-[48px] px-4 py-3 rounded-xl bg-orange-600 hover:bg-orange-700 active:scale-[0.98] text-white font-semibold text-sm flex items-center justify-center gap-2 transition-all whitespace-nowrap shrink-0"
            >
              <Camera className="w-5 h-5" />
              <span>{t.media.openCamera}</span>
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="min-h-[48px] px-4 py-3 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 active:scale-[0.98] text-slate-900 dark:text-slate-100 font-semibold text-sm flex items-center justify-center gap-2 transition-all whitespace-nowrap shrink-0"
            >
              <ImagePlus className="w-5 h-5" />
              <span>{t.media.uploadPhoto}</span>
            </button>
          </div>
        ) : null}

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={handleFileSelect}
        />

        {cameraError ? (
          <p className="text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/40 rounded-xl px-3 py-2 border border-red-200 dark:border-red-900/50">
            {cameraError}
          </p>
        ) : null}

        {cameraOpen ? (
          <div className="relative rounded-xl overflow-hidden bg-slate-950 border border-slate-800">
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className="w-full max-h-[320px] object-cover block"
            />
            <div className="p-3 bg-gradient-to-t from-black/85 via-black/45 to-transparent flex items-center justify-center">
              <button
                type="button"
                onClick={() => void handleCapture()}
                className="min-h-[48px] px-6 py-2.5 rounded-xl bg-orange-600 hover:bg-orange-500 active:scale-[0.97] text-white font-bold text-sm flex items-center gap-2 shadow-lg transition-all whitespace-nowrap shrink-0"
              >
                <Camera className="w-5 h-5" />
                <span>{t.media.captureSend}</span>
              </button>
            </div>
          </div>
        ) : null}

        {capturedPhoto ? (
          <div className="flex flex-col gap-3">
            <div className="relative rounded-xl overflow-hidden bg-slate-950 border border-slate-200 dark:border-slate-800">
              <img
                src={capturedPhoto}
                alt="Captured preview"
                className="w-full max-h-[280px] object-contain block mx-auto"
              />
            </div>
            <input
              type="text"
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              placeholder={t.media.captionPlaceholder}
              maxLength={120}
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-orange-600"
            />
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => {
                  setCapturedPhoto(null);
                  void startCamera(facingMode);
                }}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 font-semibold text-sm hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors"
              >
                {t.media.retake}
              </button>
              <button
                type="button"
                disabled={!isConnected || sendingPhoto}
                onClick={() => void handleSendCaptured()}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-orange-600 hover:bg-orange-700 disabled:opacity-50 text-white font-semibold text-sm flex items-center justify-center gap-2 transition-colors"
              >
                <Send className="w-4 h-4" />
                <span>{t.media.sendPhoto}</span>
              </button>
            </div>
            {!isConnected ? (
              <p className="text-xs text-amber-700 dark:text-amber-400">
                {t.radio.connectFirstHint}
              </p>
            ) : null}
          </div>
        ) : null}
      </section>

      {/* Text Message Composer + Encrypted Channel Feed */}
      <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col gap-3">
        <form onSubmit={handleSendText} className="flex items-center gap-2">
          <input
            type="text"
            value={textInput}
            onChange={(e) => setTextInput(e.target.value)}
            placeholder={t.media.messagePlaceholder}
            maxLength={400}
            className="flex-1 min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-orange-600"
          />
          <button
            type="submit"
            disabled={!isConnected || !textInput.trim()}
            className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 disabled:opacity-40 font-semibold text-sm flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
          >
            <Send className="w-4 h-4" />
            <span>{t.media.sendText}</span>
          </button>
        </form>

        <div className="flex flex-col gap-2.5 max-h-[420px] overflow-y-auto pt-1">
          {messages.length === 0 ? (
            <p className="text-sm text-slate-500 dark:text-slate-400 py-8 text-center">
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
                  <div className="flex items-center gap-1.5 min-w-0">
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
                    {msg.encrypted ? <Lock className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" /> : null}
                    <span>{msg.transport === 'webrtc' ? 'P2P' : msg.transport === 'hotspot-qr' ? 'Wi-Fi' : 'Relay'}</span>
                  </div>
                </div>

                {msg.kind === 'sos' ? (
                  <div className="flex items-center gap-2 text-red-700 dark:text-red-300 font-bold text-sm">
                    <ShieldAlert className="w-5 h-5 shrink-0" />
                    <span>{t.media.sosBanner} {msg.senderName}</span>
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
                      <span className="absolute bottom-2 right-2 p-1.5 rounded-lg bg-black/70 text-white opacity-90">
                        <ZoomIn className="w-4 h-4" />
                      </span>
                    </button>
                    {msg.caption ? (
                      <p className="text-xs text-slate-700 dark:text-slate-300">{msg.caption}</p>
                    ) : null}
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
          <button
            type="button"
            onClick={() => setLightboxImage(null)}
            className="absolute top-4 right-4 min-h-[44px] min-w-[44px] rounded-xl bg-white/15 text-white flex items-center justify-center"
            aria-label="Close"
          >
            <X className="w-6 h-6" />
          </button>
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
