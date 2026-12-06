import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  Check,
  Download,
  Film,
  ImagePlus,
  Lock,
  RefreshCw,
  Send,
  ShieldAlert,
  Square,
  User,
  Video,
  X,
  ZoomIn,
} from 'lucide-react';
import type { ChannelMessage } from '../types/intercom';
import type { TranslationDict } from '../i18n/translations';
import type { MobileCopy } from '../i18n/mobileCopy';
import {
  compressFileToDataUrl,
  compressVideoFrameToDataUrl,
  downloadMediaDataUrl,
  fileToDataUrl,
} from '../utils/imageCompress';

interface CameraMediaPanelProps {
  t: TranslationDict;
  mobileCopy: MobileCopy;
  isConnected: boolean;
  messages: ChannelMessage[];
  onSendPhoto: (imageDataUrl: string, caption?: string) => Promise<void>;
  onSendVideo: (videoDataUrl: string, caption?: string) => Promise<void>;
  onSendText: (text: string) => Promise<void>;
}

export function CameraMediaPanel({
  t,
  mobileCopy,
  isConnected,
  messages,
  onSendPhoto,
  onSendVideo,
  onSendText,
}: CameraMediaPanelProps) {
  const [cameraOpen, setCameraOpen] = useState(false);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [capturedPhoto, setCapturedPhoto] = useState<string | null>(null);
  const [capturedVideo, setCapturedVideo] = useState<string | null>(null);
  const [isRecordingVideo, setIsRecordingVideo] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [caption, setCaption] = useState('');
  const [textInput, setTextInput] = useState('');
  const [sendingMedia, setSendingMedia] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<string | null>(null);
  const [downloadedId, setDownloadedId] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordTimerRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const videoInputRef = useRef<HTMLInputElement | null>(null);

  const stopRecordingTimer = () => {
    if (recordTimerRef.current !== null) {
      clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
  };

  const stopCamera = useCallback(() => {
    stopRecordingTimer();
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      try {
        recorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    recorderRef.current = null;
    setIsRecordingVideo(false);
    setRecordSeconds(0);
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
    async (mode: 'environment' | 'user', withAudio = false) => {
      stopCamera();
      setCameraError(null);
      setCapturedPhoto(null);
      setCapturedVideo(null);
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: mode },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: withAudio,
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
      stopRecordingTimer();
      if (streamRef.current) {
        for (const track of streamRef.current.getTracks()) track.stop();
      }
    };
  }, []);

  const handleFlipCamera = () => {
    const next = facingMode === 'environment' ? 'user' : 'environment';
    setFacingMode(next);
    if (cameraOpen && !isRecordingVideo) {
      void startCamera(next);
    }
  };

  const handleCapture = async () => {
    if (!videoRef.current) return;
    try {
      const dataUrl = await compressVideoFrameToDataUrl(videoRef.current, 1280, 0.78);
      setCapturedPhoto(dataUrl);
      setCapturedVideo(null);
      stopCamera();
    } catch {
      setCameraError(t.media.cameraDenied);
    }
  };

  const handleStartVideoRecording = async () => {
    setCameraError(null);
    try {
      // Ensure stream includes audio for recorded video clip
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: facingMode },
          width: { ideal: 640 },
          height: { ideal: 480 },
        },
        audio: true,
      });
      if (streamRef.current) {
        for (const t2 of streamRef.current.getTracks()) t2.stop();
      }
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        void videoRef.current.play().catch(() => {});
      }

      const chunks: BlobPart[] = [];
      const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus')
        ? 'video/webm;codecs=vp8,opus'
        : MediaRecorder.isTypeSupported('video/webm')
          ? 'video/webm'
          : '';
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 700_000 })
        : new MediaRecorder(stream, { videoBitsPerSecond: 700_000 });
      recorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };
      recorder.onstop = () => {
        stopRecordingTimer();
        setIsRecordingVideo(false);
        const blob = new Blob(chunks, { type: recorder.mimeType || 'video/webm' });
        if (blob.size > 10 * 1024 * 1024) {
          setCameraError(mobileCopy.videoTooLarge);
          return;
        }
        const reader = new FileReader();
        reader.onload = () => {
          setCapturedVideo(String(reader.result || ''));
          setCapturedPhoto(null);
          stopCamera();
        };
        reader.readAsDataURL(blob);
      };

      recorder.start(400);
      setIsRecordingVideo(true);
      setRecordSeconds(0);
      recordTimerRef.current = window.setInterval(() => {
        setRecordSeconds((s) => {
          if (s + 1 >= 20) {
            if (recorderRef.current?.state === 'recording') {
              recorderRef.current.stop();
            }
            return 20;
          }
          return s + 1;
        });
      }, 1000);
    } catch {
      setCameraError(t.media.cameraDenied);
    }
  };

  const handleStopVideoRecording = () => {
    if (recorderRef.current && recorderRef.current.state === 'recording') {
      recorderRef.current.stop();
    }
  };

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await compressFileToDataUrl(file, 1280, 0.78);
      setCapturedPhoto(dataUrl);
      setCapturedVideo(null);
      setCameraError(null);
    } catch {
      setCameraError(t.media.cameraDenied);
    } finally {
      e.target.value = '';
    }
  };

  const handleVideoFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      if (file.size > 10 * 1024 * 1024) {
        setCameraError(mobileCopy.videoTooLarge);
        return;
      }
      const dataUrl = await fileToDataUrl(file);
      setCapturedVideo(dataUrl);
      setCapturedPhoto(null);
      setCameraError(null);
    } catch {
      setCameraError(t.media.cameraDenied);
    } finally {
      e.target.value = '';
    }
  };

  const handleSendCaptured = async () => {
    if ((!capturedPhoto && !capturedVideo) || !isConnected) return;
    setSendingMedia(true);
    try {
      if (capturedPhoto) {
        await onSendPhoto(capturedPhoto, caption.trim() || undefined);
        setCapturedPhoto(null);
      } else if (capturedVideo) {
        await onSendVideo(capturedVideo, caption.trim() || undefined);
        setCapturedVideo(null);
      }
      setCaption('');
    } finally {
      setSendingMedia(false);
    }
  };

  const handleSendText = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = textInput.trim();
    if (!cleaned || !isConnected) return;
    setTextInput('');
    await onSendText(cleaned);
  };

  const handleDownload = async (id: string, dataUrl: string, prefix: string) => {
    try {
      await downloadMediaDataUrl(dataUrl, `${prefix}-${id.slice(0, 8)}`);
      setDownloadedId(id);
      setTimeout(() => setDownloadedId(null), 1800);
    } catch {
      // ignore
    }
  };

  return (
    <div className="flex flex-col gap-4">
      {/* Live Camera, Photo & Video Capture Card */}
      <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
            {t.media.liveCamera}
          </h2>
          <div className="flex items-center gap-2">
            {cameraOpen ? (
              <>
                {!isRecordingVideo ? (
                  <button
                    type="button"
                    onClick={handleFlipCamera}
                    className="min-h-[44px] px-3 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold flex items-center gap-1.5 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors whitespace-nowrap shrink-0"
                  >
                    <RefreshCw className="w-4 h-4" />
                    <span>{t.media.switchCamera}</span>
                  </button>
                ) : null}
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

        {!cameraOpen && !capturedPhoto && !capturedVideo ? (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <button
              type="button"
              onClick={() => void startCamera(facingMode)}
              className="min-h-[48px] px-3.5 py-3 rounded-xl bg-orange-600 hover:bg-orange-700 active:scale-[0.98] text-white font-semibold text-sm flex items-center justify-center gap-2 transition-all whitespace-nowrap shrink-0"
            >
              <Camera className="w-5 h-5" />
              <span>{t.media.openCamera}</span>
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="min-h-[48px] px-3.5 py-3 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 active:scale-[0.98] text-slate-900 dark:text-slate-100 font-semibold text-sm flex items-center justify-center gap-2 transition-all whitespace-nowrap shrink-0"
            >
              <ImagePlus className="w-5 h-5" />
              <span>{t.media.uploadPhoto}</span>
            </button>
            <button
              type="button"
              onClick={() => videoInputRef.current?.click()}
              className="min-h-[48px] px-3.5 py-3 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 active:scale-[0.98] text-slate-900 dark:text-slate-100 font-semibold text-sm flex items-center justify-center gap-2 transition-all whitespace-nowrap shrink-0"
            >
              <Film className="w-5 h-5 text-orange-600" />
              <span>{mobileCopy.uploadVideoBtn}</span>
            </button>
          </div>
        ) : null}

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={handleFileSelect}
        />
        <input
          ref={videoInputRef}
          type="file"
          accept="video/*"
          className="hidden"
          onChange={handleVideoFileSelect}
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
            {isRecordingVideo ? (
              <div className="absolute top-3 start-3 px-2.5 py-1 rounded-lg bg-red-600 text-white font-mono text-xs font-bold flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-white animate-pulse" />
                <span>00:{String(recordSeconds).padStart(2, '0')}</span>
              </div>
            ) : null}
            <div className="p-3 bg-gradient-to-t from-black/85 via-black/45 to-transparent flex items-center justify-center gap-2.5">
              {!isRecordingVideo ? (
                <>
                  <button
                    type="button"
                    onClick={() => void handleCapture()}
                    className="min-h-[48px] px-5 py-2.5 rounded-xl bg-orange-600 hover:bg-orange-500 active:scale-[0.97] text-white font-bold text-sm flex items-center gap-2 shadow-lg transition-all whitespace-nowrap shrink-0"
                  >
                    <Camera className="w-5 h-5" />
                    <span>{t.media.captureSend}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleStartVideoRecording()}
                    className="min-h-[48px] px-5 py-2.5 rounded-xl bg-slate-900 border border-white/25 hover:bg-slate-800 active:scale-[0.97] text-white font-bold text-sm flex items-center gap-2 shadow-lg transition-all whitespace-nowrap shrink-0"
                  >
                    <Video className="w-5 h-5 text-red-400" />
                    <span>{mobileCopy.recordVideoBtn}</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={handleStopVideoRecording}
                  className="min-h-[48px] px-6 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 active:scale-[0.97] text-white font-bold text-sm flex items-center gap-2 shadow-lg transition-all whitespace-nowrap shrink-0"
                >
                  <Square className="w-4 h-4 fill-white" />
                  <span>{mobileCopy.stopVideoBtn}</span>
                </button>
              )}
            </div>
          </div>
        ) : null}

        {capturedPhoto || capturedVideo ? (
          <div className="flex flex-col gap-3">
            <div className="relative rounded-xl overflow-hidden bg-slate-950 border border-slate-200 dark:border-slate-800">
              {capturedPhoto ? (
                <img
                  src={capturedPhoto}
                  alt="Captured preview"
                  className="w-full max-h-[280px] object-contain block mx-auto"
                />
              ) : (
                <video
                  src={capturedVideo!}
                  controls
                  playsInline
                  className="w-full max-h-[280px] object-contain block mx-auto"
                />
              )}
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
                  setCapturedVideo(null);
                  void startCamera(facingMode);
                }}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 font-semibold text-sm hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors"
              >
                {t.media.retake}
              </button>
              <button
                type="button"
                disabled={!isConnected || sendingMedia}
                onClick={() => void handleSendCaptured()}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-orange-600 hover:bg-orange-700 disabled:opacity-50 text-white font-semibold text-sm flex items-center justify-center gap-2 transition-colors"
              >
                <Send className="w-4 h-4" />
                <span>{capturedVideo ? mobileCopy.sendVideoBtn : t.media.sendPhoto}</span>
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

        <div className="flex flex-col gap-2.5 max-h-[440px] overflow-y-auto pt-1">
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
                      <span className="absolute bottom-2 end-2 p-1.5 rounded-lg bg-black/70 text-white opacity-90">
                        <ZoomIn className="w-4 h-4" />
                      </span>
                    </button>
                    <div className="flex items-center justify-between gap-2">
                      {msg.caption ? (
                        <p className="text-xs text-slate-700 dark:text-slate-300 flex-1">{msg.caption}</p>
                      ) : (
                        <span />
                      )}
                      <button
                        type="button"
                        onClick={() => void handleDownload(msg.id, msg.imageDataUrl!, 'wavelink-photo')}
                        className="min-h-[34px] px-3 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5 shrink-0"
                      >
                        {downloadedId === msg.id ? (
                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                        ) : (
                          <Download className="w-3.5 h-3.5" />
                        )}
                        <span>{downloadedId === msg.id ? mobileCopy.downloadedToast : mobileCopy.downloadMedia}</span>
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
                      className="w-full max-h-[260px] rounded-lg bg-black border border-slate-200 dark:border-slate-700 block"
                    />
                    <div className="flex items-center justify-between gap-2">
                      {msg.caption ? (
                        <p className="text-xs text-slate-700 dark:text-slate-300 flex-1">{msg.caption}</p>
                      ) : (
                        <span />
                      )}
                      <button
                        type="button"
                        onClick={() => void handleDownload(msg.id, msg.videoDataUrl!, 'wavelink-video')}
                        className="min-h-[34px] px-3 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5 shrink-0"
                      >
                        {downloadedId === msg.id ? (
                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                        ) : (
                          <Download className="w-3.5 h-3.5" />
                        )}
                        <span>{downloadedId === msg.id ? mobileCopy.downloadedToast : mobileCopy.downloadMedia}</span>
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
