import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BellRing,
  Camera,
  Clock,
  Eye,
  EyeOff,
  Film,
  Flashlight,
  Globe,
  ImagePlus,
  Lock,
  Maximize2,
  MessageSquare,
  Mic,
  PhoneCall,
  PhoneOff,
  Plus,
  Radar,
  Radio,
  RefreshCw,
  Send,
  ShieldCheck,
  Square,
  User,
  Users,
  Video,
  VideoOff,
  Volume2,
  Wifi,
  Wind,
  X,
  ZoomIn,
} from 'lucide-react';
import type {
  AudioQuality,
  AudioSettings,
  CallCameraInfo,
  CameraResolutionPreset,
  CameraSettings,
  ChannelMessage,
  LensMode,
  PeerInfo,
  RadarPeer,
  TransportMode,
  TrustedContact,
} from '../types/intercom';
import type { TranslationDict } from '../i18n/translations';
import type { MobileCopy } from '../i18n/mobileCopy';
import { RadarPanel } from './RadarPanel';
import { formatDuration } from './HistoryTabPanel';
import {
  compressFileToDataUrl,
  compressVideoFrameToDataUrl,
} from '../utils/imageCompress';
import {
  acquireHardwareLensStream,
  applyLiveLensConstraints,
  getDesiredResolution,
} from '../utils/cameraLens';

interface RadioTransceiverPanelProps {
  t: TranslationDict;
  mobileCopy: MobileCopy;
  mode: TransportMode;
  onSelectMode: (mode: TransportMode) => void;
  connectionState: 'disconnected' | 'connecting' | 'connected';
  channelCode: string;
  passcode: string;
  deviceName: string;
  avatarDataUrl?: string;
  peers: PeerInfo[];
  rttMs: number | null;
  sessionElapsedSec: number;
  sessionMaxPeers: number;
  isTalking: boolean;
  micError: string | null;
  connectError: string | null;
  spectrum: number[];
  receivingFrom: string | null;
  uploadProgress: number | null;
  audioSettings: AudioSettings;
  onUpdateAudioSettings: (patch: Partial<AudioSettings>) => void;
  cameraSettings: CameraSettings;
  onUpdateCameraSettings: (patch: Partial<CameraSettings>) => void;
  offlineConnected: boolean;
  isVideoCallActive: boolean;
  localVideoStream: MediaStream | null;
  remoteVideoStreams: Record<string, MediaStream>;
  remoteVideoFrames: Record<string, string>;
  callCameraInfo: CallCameraInfo | null;
  onToggleVideoCall: () => Promise<void>;
  onFlipCallCamera: () => Promise<void>;
  onToggleOpenMic: () => void;
  onConnect: (code: string, pass: string, mode: TransportMode) => Promise<boolean>;
  onDisconnect: () => void;
  onStartTalking: () => Promise<void>;
  onStopTalking: () => void;
  messages: ChannelMessage[];
  onSendText: (text: string) => Promise<void>;
  onSendStatus: (statusCode: string, label: string) => Promise<void>;
  onSendSos: () => Promise<void>;
  onSendQuickPhoto: (imageDataUrl: string, caption?: string) => Promise<void>;
  onSendQuickLargeMedia: (
    file: Blob,
    fileName: string,
    kind: 'video' | 'photo',
    caption?: string,
  ) => Promise<void>;
  onLockScreen: () => void;
  // Radar & Hotspot direct pairing props right on Screen 1
  radarPeers: RadarPeer[];
  onRescanRadar: () => void;
  trustedContacts: TrustedContact[];
  onConnectTrusted: (contact: TrustedContact) => Promise<boolean>;
  onRemoveTrusted: (id: string) => void;
  onSendCallRequest: (target: {
    radarId?: string;
    deviceName: string;
    channelCode?: string;
    passcode?: string;
    mode?: TransportMode;
  }) => Promise<void>;
  onOpenWifiSettings: () => void;
  offlineRole: 'none' | 'host' | 'guest';
  offlineOfferCode: string;
  offlineAnswerCode: string;
  offlineGenerating: boolean;
  onStartOfflineHost: () => Promise<string>;
  onJoinOfflineHost: (offerCode: string) => Promise<string>;
  onCompleteOfflineHost: (answerCode: string) => Promise<void>;
  onCloseOfflineDirect: () => void;
}

function StreamVideo({
  stream,
  muted,
  className,
}: {
  stream: MediaStream;
  muted?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (el) {
      el.srcObject = stream;
      void el.play().catch(() => {});
    }
  }, [stream]);
  return <video ref={ref} autoPlay playsInline muted={muted} className={className} />;
}

export function RadioTransceiverPanel({
  t,
  mobileCopy,
  mode,
  onSelectMode,
  connectionState,
  channelCode,
  passcode,
  deviceName,
  avatarDataUrl,
  peers,
  rttMs,
  sessionElapsedSec,
  sessionMaxPeers,
  isTalking,
  micError,
  connectError,
  spectrum,
  receivingFrom,
  uploadProgress,
  audioSettings,
  onUpdateAudioSettings,
  cameraSettings,
  onUpdateCameraSettings,
  offlineConnected,
  isVideoCallActive,
  localVideoStream,
  remoteVideoStreams,
  remoteVideoFrames,
  callCameraInfo,
  onToggleVideoCall,
  onFlipCallCamera,
  onToggleOpenMic,
  onConnect,
  onDisconnect,
  onStartTalking,
  onStopTalking,
  messages,
  onSendText,
  onSendStatus,
  onSendSos,
  onSendQuickPhoto,
  onSendQuickLargeMedia,
  onLockScreen,
  radarPeers,
  onRescanRadar,
  trustedContacts,
  onConnectTrusted,
  onRemoveTrusted,
  onSendCallRequest,
  onOpenWifiSettings,
  offlineRole,
  offlineOfferCode,
  offlineAnswerCode,
  offlineGenerating,
  onStartOfflineHost,
  onJoinOfflineHost,
  onCompleteOfflineHost,
  onCloseOfflineDirect,
}: RadioTransceiverPanelProps) {
  const [inputChannel, setInputChannel] = useState(channelCode || 'TOWER-01');
  const [inputPass, setInputPass] = useState(passcode);
  const [showPass, setShowPass] = useState(false);
  const [sosPending, setSosPending] = useState(false);
  const [radarExpanded, setRadarExpanded] = useState(mode === 'hotspot');
  const [quickMediaBusy, setQuickMediaBusy] = useState(false);
  const [ringSentId, setRingSentId] = useState<string | null>(null);
  const [quickTextInput, setQuickTextInput] = useState('');
  const [customStatuses, setCustomStatuses] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem('wavelink_custom_statuses');
      if (saved) {
        const parsed = JSON.parse(saved);
        return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
      }
    } catch {
      // ignore
    }
    return [];
  });
  const [creatingStatus, setCreatingStatus] = useState(false);
  const [newStatusDraft, setNewStatusDraft] = useState('');

  // Embedded Quick Camera & Video Capture Modal state
  const [cameraModalOpen, setCameraModalOpen] = useState(false);
  const [cameraStreamActive, setCameraStreamActive] = useState(false);
  const [cameraFacing, setCameraFacing] = useState<'environment' | 'user'>('environment');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [capturedPhoto, setCapturedPhoto] = useState<string | null>(null);
  const [capturedVideoBlob, setCapturedVideoBlob] = useState<Blob | null>(null);
  const [capturedVideoName, setCapturedVideoName] = useState<string>('wavelink-video.webm');
  const [capturedVideoUrl, setCapturedVideoUrl] = useState<string | null>(null);
  const [isRecordingVideo, setIsRecordingVideo] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [quickCaption, setQuickCaption] = useState('');
  const [hardwareZoomSupported, setHardwareZoomSupported] = useState(false);
  const [camResolutionInfo, setCamResolutionInfo] = useState<{ width: number; height: number } | null>(null);
  const [camActiveLabel, setCamActiveLabel] = useState('');
  const [camZoomRange, setCamZoomRange] = useState<{ min: number; max: number; applied: number }>({
    min: 1,
    max: 5,
    applied: 1,
  });
  const [rearCameras, setRearCameras] = useState<MediaDeviceInfo[]>([]);
  const [activeDeviceId, setActiveDeviceId] = useState('');

  const quickPhotoInputRef = useRef<HTMLInputElement | null>(null);
  const quickVideoInputRef = useRef<HTMLInputElement | null>(null);
  const camVideoRef = useRef<HTMLVideoElement | null>(null);
  const camStreamRef = useRef<MediaStream | null>(null);
  const camRecorderRef = useRef<MediaRecorder | null>(null);
  const camRecordTimerRef = useRef<number | null>(null);
  const capturedVideoUrlRef = useRef<string | null>(null);

  useEffect(() => {
    if (channelCode) setInputChannel(channelCode);
  }, [channelCode]);

  useEffect(() => {
    if (passcode) setInputPass(passcode);
  }, [passcode]);

  // Automatically expand Radar / Wi-Fi pairing panel when switching to Hotspot mode
  useEffect(() => {
    if (mode === 'hotspot') {
      setRadarExpanded(true);
    }
  }, [mode]);

  const effectiveZoom = useMemo(() => {
    if (cameraSettings.lensMode === 'macro') {
      return Math.max(2.2, cameraSettings.zoomLevel);
    }
    if (cameraSettings.lensMode === 'wide') {
      return camZoomRange.min < 0.99 ? camZoomRange.min : 1.0;
    }
    return cameraSettings.zoomLevel;
  }, [camZoomRange.min, cameraSettings.lensMode, cameraSettings.zoomLevel]);

  const activeResolutionPreset: CameraResolutionPreset =
    cameraSettings.resolutionPreset ?? (cameraSettings.highResVideo ? '1080p' : 'auto');

  const revokeVideoPreview = useCallback(() => {
    if (capturedVideoUrlRef.current) {
      URL.revokeObjectURL(capturedVideoUrlRef.current);
      capturedVideoUrlRef.current = null;
    }
    setCapturedVideoUrl(null);
    setCapturedVideoBlob(null);
  }, []);

  const stopRecordingTimer = () => {
    if (camRecordTimerRef.current !== null) {
      clearInterval(camRecordTimerRef.current);
      camRecordTimerRef.current = null;
    }
  };

  const stopCameraTracks = useCallback(() => {
    stopRecordingTimer();
    if (camRecorderRef.current && camRecorderRef.current.state !== 'inactive') {
      try {
        camRecorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    camRecorderRef.current = null;
    setIsRecordingVideo(false);
    setRecordSeconds(0);
    if (camStreamRef.current) {
      for (const track of camStreamRef.current.getTracks()) {
        track.stop();
      }
      camStreamRef.current = null;
    }
    if (camVideoRef.current) {
      camVideoRef.current.srcObject = null;
    }
    setHardwareZoomSupported(false);
    setCamResolutionInfo(null);
    setCamActiveLabel('');
    setCameraStreamActive(false);
  }, []);

  const closeCameraModal = useCallback(() => {
    stopCameraTracks();
    setCapturedPhoto(null);
    revokeVideoPreview();
    setQuickCaption('');
    setCameraError(null);
    setCameraModalOpen(false);
  }, [revokeVideoPreview, stopCameraTracks]);

  const startCameraStream = useCallback(
    async (
      facing: 'environment' | 'user',
      lensOverride?: LensMode,
      resOverride?: CameraResolutionPreset,
      deviceIdOverride?: string,
    ) => {
      stopCameraTracks();
      setCameraModalOpen(true);
      setCameraError(null);
      setCapturedPhoto(null);
      revokeVideoPreview();

      const activeLens = lensOverride ?? cameraSettings.lensMode;
      const activeRes = resOverride ?? activeResolutionPreset;
      const customId =
        deviceIdOverride !== undefined
          ? deviceIdOverride || undefined
          : lensOverride
            ? undefined
            : cameraSettings.customRearDeviceId;

      try {
        const res = await acquireHardwareLensStream({
          facing,
          lensMode: activeLens,
          zoomLevel: cameraSettings.zoomLevel,
          torchEnabled: cameraSettings.torchEnabled,
          resolutionPreset: activeRes,
          customRearDeviceId: customId,
          purpose: 'capture',
          withAudio: false,
        });
        camStreamRef.current = res.stream;
        setCameraStreamActive(true);
        setHardwareZoomSupported(res.hardwareZoomSupported);
        setCamResolutionInfo({ width: res.actualWidth, height: res.actualHeight });
        setCamActiveLabel(res.activeLabel);
        setActiveDeviceId(res.activeDeviceId);
        setRearCameras(res.rearCameras);
        setCamZoomRange({
          min: res.minZoom,
          max: Math.max(res.maxZoom, 5),
          applied: res.appliedZoom,
        });

        requestAnimationFrame(() => {
          if (camVideoRef.current) {
            camVideoRef.current.srcObject = res.stream;
            void camVideoRef.current.play().catch(() => {});
          }
        });
      } catch {
        setCameraError(t.media.cameraDenied);
        setCameraStreamActive(false);
      }
    },
    [
      activeResolutionPreset,
      cameraSettings.customRearDeviceId,
      cameraSettings.lensMode,
      cameraSettings.torchEnabled,
      cameraSettings.zoomLevel,
      revokeVideoPreview,
      stopCameraTracks,
      t.media.cameraDenied,
    ],
  );

  useEffect(() => {
    if (!cameraModalOpen || !cameraStreamActive || !camStreamRef.current) return;
    const track = camStreamRef.current.getVideoTracks()[0];
    if (track) {
      void applyLiveLensConstraints(track, {
        lensMode: cameraSettings.lensMode,
        zoomLevel: effectiveZoom,
        torchEnabled: cameraSettings.torchEnabled,
        resolutionPreset: activeResolutionPreset,
        purpose: 'capture',
      }).then((info) => {
        setHardwareZoomSupported(info.hardwareZoomSupported);
        setCamResolutionInfo({ width: info.actualWidth, height: info.actualHeight });
        setCamZoomRange({
          min: info.minZoom,
          max: Math.max(info.maxZoom, 5),
          applied: info.appliedZoom,
        });
      });
    }
  }, [
    activeResolutionPreset,
    cameraModalOpen,
    cameraStreamActive,
    cameraSettings.lensMode,
    cameraSettings.torchEnabled,
    effectiveZoom,
  ]);

  useEffect(() => {
    return () => {
      stopRecordingTimer();
      revokeVideoPreview();
      if (camStreamRef.current) {
        for (const track of camStreamRef.current.getTracks()) track.stop();
      }
    };
  }, [revokeVideoPreview]);

  const handleToggleWideLens = () => {
    const nextLens: LensMode = cameraSettings.lensMode === 'wide' ? 'standard' : 'wide';
    onUpdateCameraSettings({ lensMode: nextLens, zoomLevel: 1.0, customRearDeviceId: undefined });
    if (cameraModalOpen && cameraStreamActive && !isRecordingVideo) {
      void startCameraStream(cameraFacing, nextLens, undefined, '');
    }
  };

  const handleToggleMacroLens = () => {
    const nextLens: LensMode = cameraSettings.lensMode === 'macro' ? 'standard' : 'macro';
    onUpdateCameraSettings({
      lensMode: nextLens,
      zoomLevel: nextLens === 'macro' ? Math.max(2.2, cameraSettings.zoomLevel) : 1.0,
      customRearDeviceId: undefined,
    });
    if (cameraModalOpen && cameraStreamActive && !isRecordingVideo) {
      void startCameraStream(cameraFacing, nextLens, undefined, '');
    }
  };

  const handleSelectResolutionPreset = (preset: CameraResolutionPreset) => {
    onUpdateCameraSettings({
      resolutionPreset: preset,
      highResVideo: preset === '4k' || preset === '1080p',
    });
    if (cameraModalOpen && cameraStreamActive && !isRecordingVideo) {
      void startCameraStream(cameraFacing, cameraSettings.lensMode, preset);
    }
  };

  const handleCycleRearSensor = () => {
    if (rearCameras.length < 2 || isRecordingVideo) return;
    const currIdx = rearCameras.findIndex((c) => c.deviceId === activeDeviceId);
    const nextIdx = (currIdx + 1) % rearCameras.length;
    const nextId = rearCameras[nextIdx].deviceId;
    onUpdateCameraSettings({ customRearDeviceId: nextId });
    void startCameraStream('environment', cameraSettings.lensMode, activeResolutionPreset, nextId);
  };

  const handleFlipQuickCamera = () => {
    const next = cameraFacing === 'environment' ? 'user' : 'environment';
    setCameraFacing(next);
    if (cameraStreamActive && !isRecordingVideo) {
      void startCameraStream(next);
    }
  };

  const handleCaptureQuickPhoto = async () => {
    if (!camVideoRef.current) return;
    try {
      const digitalCropZoom = hardwareZoomSupported ? 1 : effectiveZoom;
      const desired = getDesiredResolution(activeResolutionPreset, 'capture');
      const dataUrl = await compressVideoFrameToDataUrl(
        camVideoRef.current,
        desired.maxCaptureDim,
        0.92,
        digitalCropZoom,
      );
      setCapturedPhoto(dataUrl);
      revokeVideoPreview();
      stopCameraTracks();
    } catch {
      setCameraError(t.media.cameraDenied);
    }
  };

  const handleStartQuickVideoRecording = async () => {
    setCameraError(null);
    try {
      const res = await acquireHardwareLensStream({
        facing: cameraFacing,
        lensMode: cameraSettings.lensMode,
        zoomLevel: cameraSettings.zoomLevel,
        torchEnabled: cameraSettings.torchEnabled,
        resolutionPreset: activeResolutionPreset,
        customRearDeviceId: cameraSettings.customRearDeviceId,
        purpose: 'capture',
        withAudio: true,
      });
      if (camStreamRef.current) {
        for (const tr of camStreamRef.current.getTracks()) tr.stop();
      }
      camStreamRef.current = res.stream;
      setCameraStreamActive(true);
      setHardwareZoomSupported(res.hardwareZoomSupported);
      setCamResolutionInfo({ width: res.actualWidth, height: res.actualHeight });
      setCamActiveLabel(res.activeLabel);
      setActiveDeviceId(res.activeDeviceId);
      setRearCameras(res.rearCameras);
      if (camVideoRef.current) {
        camVideoRef.current.srcObject = res.stream;
        void camVideoRef.current.play().catch(() => {});
      }

      const chunks: BlobPart[] = [];
      const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus')
        ? 'video/webm;codecs=vp8,opus'
        : MediaRecorder.isTypeSupported('video/webm')
          ? 'video/webm'
          : '';
      const bps =
        activeResolutionPreset === '4k'
          ? 6_000_000
          : activeResolutionPreset === '1080p' || cameraSettings.highResVideo
            ? 3_200_000
            : 1_800_000;
      const recorder = mimeType
        ? new MediaRecorder(res.stream, { mimeType, videoBitsPerSecond: bps })
        : new MediaRecorder(res.stream, { videoBitsPerSecond: bps });
      camRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };
      recorder.onstop = () => {
        stopRecordingTimer();
        setIsRecordingVideo(false);
        const blob = new Blob(chunks, { type: recorder.mimeType || 'video/webm' });
        revokeVideoPreview();
        const url = URL.createObjectURL(blob);
        capturedVideoUrlRef.current = url;
        setCapturedVideoUrl(url);
        setCapturedVideoBlob(blob);
        setCapturedVideoName(`wavelink-${Date.now()}.webm`);
        setCapturedPhoto(null);
        stopCameraTracks();
      };

      recorder.start(400);
      setIsRecordingVideo(true);
      setRecordSeconds(0);
      camRecordTimerRef.current = window.setInterval(() => {
        setRecordSeconds((s) => {
          if (s + 1 >= 180) {
            if (camRecorderRef.current?.state === 'recording') {
              camRecorderRef.current.stop();
            }
            return 180;
          }
          return s + 1;
        });
      }, 1000);
    } catch {
      setCameraError(t.media.cameraDenied);
    }
  };

  const handleStopQuickVideoRecording = () => {
    if (camRecorderRef.current && camRecorderRef.current.state === 'recording') {
      camRecorderRef.current.stop();
    }
  };

  const handleSendCapturedFromModal = async () => {
    if ((!capturedPhoto && !capturedVideoBlob) || !isLinkReady) return;
    setQuickMediaBusy(true);
    try {
      const cap = quickCaption.trim() || undefined;
      if (capturedPhoto) {
        await onSendQuickPhoto(capturedPhoto, cap);
      } else if (capturedVideoBlob) {
        await onSendQuickLargeMedia(capturedVideoBlob, capturedVideoName, 'video', cap);
      }
      closeCameraModal();
    } finally {
      setQuickMediaBusy(false);
    }
  };

  const isLinkReady = connectionState === 'connected' || offlineConnected;
  const remoteEntries = Object.entries(remoteVideoStreams);
  const remoteFrameEntries = Object.entries(remoteVideoFrames);
  const showVideoStage = isVideoCallActive || remoteEntries.length > 0 || remoteFrameEntries.length > 0;
  const totalParticipants = Math.max(peers.length + (offlineConnected ? 1 : 0), sessionMaxPeers);
  const isGroupCall = totalParticipants >= 2;
  const cssModalPreviewScale = hardwareZoomSupported ? 1 : effectiveZoom;

  const handleSubmitConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    await onConnect(inputChannel, inputPass, mode);
  };

  const triggerHaptic = (pattern: number | number[]) => {
    try {
      navigator.vibrate?.(pattern);
    } catch {
      // Haptics unsupported on desktop
    }
  };

  const handleQuickPhotoPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setQuickMediaBusy(true);
    try {
      const dataUrl = await compressFileToDataUrl(file, 1920, 0.9);
      await onSendQuickPhoto(dataUrl);
    } finally {
      setQuickMediaBusy(false);
      e.target.value = '';
    }
  };

  const handleQuickVideoPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setQuickMediaBusy(true);
    try {
      await onSendQuickLargeMedia(file, file.name || `video-${Date.now()}.mp4`, 'video');
    } finally {
      setQuickMediaBusy(false);
      e.target.value = '';
    }
  };

  const errorMessage = connectError
    ? t.errors[connectError as keyof typeof t.errors] ?? t.errors.GENERIC
    : null;

  const persistCustomStatuses = (next: string[]) => {
    setCustomStatuses(next);
    try {
      localStorage.setItem('wavelink_custom_statuses', JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  const handleAddCustomStatus = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newStatusDraft.trim();
    if (!trimmed) return;
    if (!customStatuses.includes(trimmed)) {
      persistCustomStatuses([trimmed, ...customStatuses]);
    }
    setNewStatusDraft('');
    setCreatingStatus(false);
  };

  const handleDeleteCustomStatus = (label: string) => {
    persistCustomStatuses(customStatuses.filter((item) => item !== label));
  };

  const handleQuickTextSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = quickTextInput.trim();
    if (!trimmed || !isLinkReady) return;
    setQuickTextInput('');
    await onSendText(trimmed);
  };

  const recentMainFeed = messages
    .filter((m) => m.kind === 'text' || m.kind === 'status' || m.kind === 'sos')
    .slice(-3);

  const bezelTicks = Array.from({ length: 24 }, (_, idx) => idx * 15);

  return (
    <div className="flex flex-col gap-2.5">
      {/* Compact Two Tactile Hardware Mode Cards Pulled High */}
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => onSelectMode('internet')}
          className={`min-h-[54px] px-2.5 py-2 rounded-2xl border text-start flex items-center gap-2 transition-all duration-150 active:scale-[0.98] ${
            mode === 'internet'
              ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-900 dark:border-slate-100 shadow-sm'
              : 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
          }`}
        >
          <div
            className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 transition-colors ${
              mode === 'internet'
                ? 'bg-orange-600 text-white shadow-inner'
                : 'bg-slate-100 dark:bg-slate-800 text-orange-600'
            }`}
          >
            <Globe className="w-4 h-4" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="font-bold text-xs leading-tight truncate">{t.modes.internetTitle}</div>
            <p
              className={`text-[10px] mt-0.5 truncate ${
                mode === 'internet'
                  ? 'text-slate-300 dark:text-slate-600'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {t.modes.internetDesc}
            </p>
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            onSelectMode('hotspot');
            setRadarExpanded(true);
            onRescanRadar();
          }}
          className={`min-h-[54px] px-2.5 py-2 rounded-2xl border text-start flex items-center gap-2 transition-all duration-150 active:scale-[0.98] ${
            mode === 'hotspot'
              ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-900 dark:border-slate-100 shadow-sm'
              : 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
          }`}
        >
          <div
            className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 transition-colors ${
              mode === 'hotspot'
                ? 'bg-orange-600 text-white shadow-inner'
                : 'bg-slate-100 dark:bg-slate-800 text-orange-600'
            }`}
          >
            <Wifi className="w-4 h-4" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="font-bold text-xs leading-tight truncate">{t.modes.hotspotTitle}</div>
            <p
              className={`text-[10px] mt-0.5 truncate ${
                mode === 'hotspot'
                  ? 'text-slate-300 dark:text-slate-600'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {t.modes.hotspotDesc}
            </p>
          </div>
        </button>
      </div>

      {/* Compact Channel + Passcode Bar OR Active Link Summary */}
      {!isLinkReady ? (
        <form
          onSubmit={handleSubmitConnect}
          className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-3 flex flex-col gap-2"
        >
          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-0.5">
              <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 truncate">
                {t.connection.channelCode}
              </span>
              <input
                type="text"
                value={inputChannel}
                onChange={(e) => setInputChannel(e.target.value.toUpperCase())}
                placeholder={t.connection.channelPlaceholder}
                required
                className="min-h-[38px] px-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-xs font-semibold text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-orange-600"
              />
            </label>
            <label className="flex flex-col gap-0.5">
              <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 truncate">
                {t.connection.passcode}
              </span>
              <div className="relative flex items-center">
                <input
                  type={showPass ? 'text' : 'password'}
                  value={inputPass}
                  onChange={(e) => setInputPass(e.target.value)}
                  placeholder={t.connection.passcodePlaceholder}
                  required
                  minLength={4}
                  className="w-full min-h-[38px] px-2.5 pe-9 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-orange-600"
                />
                <button
                  type="button"
                  onClick={() => setShowPass((v) => !v)}
                  className="absolute end-0.5 min-h-[34px] min-w-[34px] flex items-center justify-center text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                  aria-label="Toggle passcode visibility"
                >
                  {showPass ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              </div>
            </label>
          </div>

          {errorMessage ? (
            <div className="text-[11px] font-medium text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/40 rounded-xl px-2.5 py-1.5 border border-red-200 dark:border-red-900/50">
              {errorMessage}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="submit"
              disabled={connectionState === 'connecting'}
              className="flex-1 min-h-[40px] px-3 py-1.5 rounded-xl bg-orange-600 hover:bg-orange-700 active:scale-[0.98] disabled:opacity-60 text-white font-bold text-xs flex items-center justify-center gap-1.5 transition-all whitespace-nowrap shrink-0"
            >
              <Lock className="w-3.5 h-3.5" />
              <span>
                {connectionState === 'connecting' ? t.connection.connecting : t.connection.connectBtn}
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                const next = !radarExpanded;
                setRadarExpanded(next);
                if (next) onRescanRadar();
              }}
              className={`min-h-[40px] px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                radarExpanded
                  ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200'
              }`}
            >
              <Radar className="w-3.5 h-3.5 text-orange-500" />
              <span>{mobileCopy.radarTitle}</span>
            </button>
            <button
              type="button"
              onClick={onLockScreen}
              className="min-h-[40px] px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-bold flex items-center gap-1 whitespace-nowrap shrink-0"
              title={t.security.screenLock}
            >
              <Lock className="w-3.5 h-3.5 text-orange-600" />
              <span className="hidden sm:inline">{t.security.screenLock}</span>
            </button>
          </div>
        </form>
      ) : (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 px-3.5 py-2.5 flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {avatarDataUrl ? (
                <img
                  src={avatarDataUrl}
                  alt={deviceName}
                  className="w-9 h-9 rounded-full object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                />
              ) : (
                <div className="w-9 h-9 rounded-full bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-600 dark:text-slate-300 shrink-0">
                  <User className="w-4 h-4" />
                </div>
              )}
              <div className="flex flex-col min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                  <span className="font-mono font-bold text-xs text-slate-900 dark:text-slate-100 truncate">
                    {offlineConnected ? 'HOTSPOT-P2P' : channelCode}
                  </span>
                  <span aria-hidden="true" className="text-slate-400">·</span>
                  <span className="inline-flex items-center gap-1 font-mono text-[11px] font-bold text-orange-600 tabular-nums">
                    <Clock className="w-3 h-3" />
                    {formatDuration(sessionElapsedSec)}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  <span className="truncate">{deviceName}</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {isGroupCall ? mobileCopy.historyGroup : mobileCopy.historyOneToOne}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-medium">
                    <ShieldCheck className="w-3 h-3" />
                    {t.connection.e2eeActive}
                  </span>
                  {rttMs !== null ? (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">{rttMs} ms</span>
                    </>
                  ) : null}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={onLockScreen}
                className="min-h-[38px] px-2.5 py-1.5 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-semibold text-xs flex items-center gap-1 whitespace-nowrap"
                title={t.security.screenLock}
              >
                <Lock className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">{t.security.screenLock}</span>
              </button>
              <button
                type="button"
                onClick={onDisconnect}
                className="min-h-[38px] px-2.5 py-1.5 rounded-xl bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-900 font-semibold text-xs flex items-center gap-1 hover:bg-red-100 dark:hover:bg-red-900/50 transition-colors whitespace-nowrap"
              >
                <PhoneOff className="w-3.5 h-3.5" />
                <span>{t.connection.disconnectBtn}</span>
              </button>
            </div>
          </div>
          <div className="text-[10px] text-emerald-700 dark:text-emerald-400 font-medium">
            {mobileCopy.backgroundActiveBadge}
          </div>
        </div>
      )}

      {/* ShareIt-Style Live Radar & Hotspot Direct Pairing Right on Screen 1 */}
      {!isLinkReady && radarExpanded ? (
        <RadarPanel
          t={t}
          mobileCopy={mobileCopy}
          mode={mode}
          radarPeers={radarPeers}
          trustedContacts={trustedContacts}
          channelCode={inputChannel || channelCode}
          passcode={inputPass || passcode}
          connectError={connectError}
          onConnect={onConnect}
          onConnectTrusted={onConnectTrusted}
          onRemoveTrusted={onRemoveTrusted}
          onSendCallRequest={onSendCallRequest}
          onOpenWifiSettings={onOpenWifiSettings}
          onRescanRadar={onRescanRadar}
          offlineRole={offlineRole}
          offlineOfferCode={offlineOfferCode}
          offlineAnswerCode={offlineAnswerCode}
          offlineConnected={offlineConnected}
          offlineGenerating={offlineGenerating}
          onStartOfflineHost={onStartOfflineHost}
          onJoinOfflineHost={onJoinOfflineHost}
          onCompleteOfflineHost={onCompleteOfflineHost}
          onCloseOfflineDirect={onCloseOfflineDirect}
        />
      ) : null}

      {/* Online Live Video Call Stage */}
      {showVideoStage ? (
        <section className="bg-slate-950 rounded-3xl border border-slate-800 p-3 flex flex-col gap-2.5 text-white">
          <div className="flex flex-wrap items-center justify-between gap-2 px-1">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-xs font-bold flex items-center gap-1.5 text-emerald-400">
                <Video className="w-4 h-4" />
                <span>{mobileCopy.videoCallTitle}</span>
              </span>
              {callCameraInfo ? (
                <span className="font-mono text-[10px] font-bold text-emerald-300 bg-emerald-950/70 border border-emerald-800/70 px-1.5 py-0.5 rounded">
                  {callCameraInfo.width}×{callCameraInfo.height} · {callCameraInfo.zoom.toFixed(1)}x
                </span>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {isVideoCallActive ? (
                <>
                  <button
                    type="button"
                    onClick={handleToggleWideLens}
                    className={`min-h-[34px] px-2.5 rounded-lg text-[11px] font-bold flex items-center gap-1 transition-colors whitespace-nowrap ${
                      cameraSettings.lensMode === 'wide'
                        ? 'bg-orange-600 text-white'
                        : 'bg-slate-800 hover:bg-slate-700 text-slate-200'
                    }`}
                  >
                    <Maximize2 className="w-3 h-3" />
                    <span>{mobileCopy.lensWide}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleToggleMacroLens}
                    className={`min-h-[34px] px-2.5 rounded-lg text-[11px] font-bold flex items-center gap-1 transition-colors whitespace-nowrap ${
                      cameraSettings.lensMode === 'macro'
                        ? 'bg-orange-600 text-white'
                        : 'bg-slate-800 hover:bg-slate-700 text-slate-200'
                    }`}
                  >
                    <ZoomIn className="w-3 h-3" />
                    <span>{mobileCopy.lensMacro}</span>
                  </button>
                  {callCameraInfo && callCameraInfo.rearCameras.length > 1 ? (
                    <button
                      type="button"
                      onClick={() => {
                        const list = callCameraInfo.rearCameras;
                        const currIdx = list.findIndex((c) => c.deviceId === callCameraInfo.activeDeviceId);
                        const nextId = list[(currIdx + 1) % list.length].deviceId;
                        onUpdateCameraSettings({ customRearDeviceId: nextId });
                      }}
                      className="min-h-[34px] px-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[10px] font-bold whitespace-nowrap"
                      title={callCameraInfo.label || 'Rear Sensor'}
                    >
                      {t.dir === 'rtl'
                        ? `لنز (${Math.max(1, callCameraInfo.rearCameras.findIndex((c) => c.deviceId === callCameraInfo.activeDeviceId) + 1)}/${callCameraInfo.rearCameras.length})`
                        : `Lens (${Math.max(1, callCameraInfo.rearCameras.findIndex((c) => c.deviceId === callCameraInfo.activeDeviceId) + 1)}/${callCameraInfo.rearCameras.length})`}
                    </button>
                  ) : null}
                  {(['720p', '1080p', '4k'] as CameraResolutionPreset[]).map((resKey) => (
                    <button
                      key={resKey}
                      type="button"
                      onClick={() => handleSelectResolutionPreset(resKey)}
                      className={`min-h-[34px] px-2 rounded-lg text-[10px] font-mono font-bold transition-colors ${
                        activeResolutionPreset === resKey
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-800 hover:bg-slate-700 text-slate-300'
                      }`}
                    >
                      {resKey.toUpperCase()}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => void onFlipCallCamera()}
                    className="min-h-[34px] px-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] font-semibold flex items-center gap-1 whitespace-nowrap"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>{t.media.switchCamera}</span>
                  </button>
                </>
              ) : null}
              <button
                type="button"
                onClick={() => void onToggleVideoCall()}
                className="min-h-[34px] px-3 rounded-lg bg-red-600 hover:bg-red-700 text-xs font-bold flex items-center gap-1 whitespace-nowrap"
              >
                <VideoOff className="w-3.5 h-3.5" />
                <span>{mobileCopy.videoCallStop}</span>
              </button>
            </div>
          </div>

          <div className="relative rounded-2xl overflow-hidden bg-slate-900 min-h-[220px] flex items-center justify-center">
            {remoteEntries.length > 0 ? (
              <div className="grid grid-cols-1 gap-2 w-full">
                {remoteEntries.map(([peerId, stream]) => (
                  <StreamVideo
                    key={peerId}
                    stream={stream}
                    muted={false}
                    className="w-full max-h-[300px] object-cover rounded-xl"
                  />
                ))}
              </div>
            ) : remoteFrameEntries.length > 0 ? (
              <img
                src={remoteFrameEntries[0][1]}
                alt="Remote live video"
                className="w-full max-h-[300px] object-cover"
              />
            ) : localVideoStream ? (
              <StreamVideo
                stream={localVideoStream}
                muted
                className="w-full max-h-[280px] object-cover opacity-90"
              />
            ) : null}

            {localVideoStream && (remoteEntries.length > 0 || remoteFrameEntries.length > 0) ? (
              <div className="absolute bottom-2.5 end-2.5 w-24 h-32 rounded-xl overflow-hidden border-2 border-white/80 shadow-lg bg-black">
                <StreamVideo stream={localVideoStream} muted className="w-full h-full object-cover" />
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      {/* Ergonomic Handset Transceiver Deck */}
      <section className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 flex flex-col items-center gap-3.5">
        {/* Acoustic Grille Status + Pocket Lock + Quick Camera */}
        <div className="w-full flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 font-bold text-slate-800 dark:text-slate-200 min-w-0">
            <Radio
              className={`w-4 h-4 shrink-0 ${
                isTalking || audioSettings.openMic
                  ? 'text-orange-600'
                  : receivingFrom
                    ? 'text-emerald-600'
                    : 'text-slate-400'
              }`}
            />
            <span className="truncate">
              {receivingFrom
                ? `${t.radio.receivingFrom} ${receivingFrom}`
                : audioSettings.openMic
                  ? mobileCopy.phoneCallActive
                  : isTalking
                    ? t.radio.transmitting
                    : t.radio.standby}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onLockScreen}
              className="min-h-[38px] px-2.5 py-1.5 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold flex items-center gap-1 whitespace-nowrap"
            >
              <Lock className="w-3.5 h-3.5" />
              <span>{t.security.screenLock}</span>
            </button>
          </div>
        </div>

        {/* Acoustic Grille Spectrum Bar */}
        <div className="w-full h-11 bg-slate-950 rounded-2xl border border-slate-800 px-3.5 flex items-center justify-between gap-1.5 shadow-inner">
          {spectrum.map((level, idx) => (
            <div
              key={idx}
              className={`flex-1 rounded-full transition-all duration-75 ${
                isTalking || audioSettings.openMic
                  ? 'bg-orange-500'
                  : receivingFrom
                    ? 'bg-emerald-400'
                    : 'bg-slate-700'
              }`}
              style={{ height: `${Math.max(12, level)}%` }}
            />
          ))}
        </div>

        {/* Thumb-Zone Call Deck: [1-Tap Phone Call] — [PTT Dial] — [Video Call + Wide / Macro Lenses] */}
        <div className="w-full flex items-center justify-center gap-1.5 sm:gap-4 py-1">
          {/* Side Action 1: One-Tap Bidirectional Phone Call Toggle */}
          <button
            type="button"
            disabled={!isLinkReady}
            onClick={() => {
              triggerHaptic(30);
              onToggleOpenMic();
            }}
            className={`w-[60px] sm:w-[76px] min-h-[88px] px-1.5 py-2 rounded-2xl border flex flex-col items-center justify-center gap-1.5 text-center transition-all active:scale-95 disabled:opacity-40 shrink-0 ${
              audioSettings.openMic
                ? 'bg-emerald-600 border-emerald-400 text-white shadow-lg shadow-emerald-600/30'
                : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 hover:bg-slate-200 dark:hover:bg-slate-700'
            }`}
          >
            <PhoneCall className="w-5 h-5 sm:w-6 sm:h-6 shrink-0" />
            <span className="text-[10px] sm:text-[11px] font-bold leading-tight">
              {audioSettings.openMic ? mobileCopy.phoneCallActive : mobileCopy.phoneCallLabel}
            </span>
          </button>

          {/* Center: Machined Concentric PTT Dial */}
          <div className="relative w-[124px] h-[124px] sm:w-40 sm:h-40 flex items-center justify-center shrink-0">
            <svg
              viewBox="0 0 200 200"
              className="absolute inset-0 w-full h-full pointer-events-none"
              aria-hidden="true"
            >
              <circle
                cx="100"
                cy="100"
                r="95"
                fill="none"
                className="stroke-slate-200 dark:stroke-slate-800"
                strokeWidth="2"
              />
              {bezelTicks.map((deg) => (
                <line
                  key={deg}
                  x1="100"
                  y1="8"
                  x2="100"
                  y2={deg % 90 === 0 ? '18' : '14'}
                  transform={`rotate(${deg} 100 100)`}
                  className={
                    isTalking || audioSettings.openMic
                      ? 'stroke-orange-500'
                      : 'stroke-slate-300 dark:stroke-slate-700'
                  }
                  strokeWidth={deg % 90 === 0 ? '2.5' : '1.5'}
                  strokeLinecap="round"
                />
              ))}
            </svg>

            <button
              type="button"
              disabled={!isLinkReady}
              onPointerDown={() => {
                if (isLinkReady && !audioSettings.openMic) {
                  triggerHaptic(25);
                  void onStartTalking();
                }
              }}
              onPointerUp={() => {
                if (!audioSettings.openMic && isTalking) {
                  triggerHaptic([12, 24]);
                  onStopTalking();
                }
              }}
              onPointerLeave={() => {
                if (!audioSettings.openMic && isTalking) {
                  onStopTalking();
                }
              }}
              onPointerCancel={() => {
                if (!audioSettings.openMic) {
                  onStopTalking();
                }
              }}
              className={`relative w-[104px] h-[104px] sm:w-[132px] sm:h-[132px] rounded-full flex flex-col items-center justify-center gap-1 select-none touch-none transition-transform duration-150 border-4 ${
                !isLinkReady
                  ? 'bg-slate-200 dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-slate-400 cursor-not-allowed'
                  : audioSettings.openMic
                    ? 'bg-emerald-600 border-emerald-300 text-white shadow-2xl shadow-emerald-600/30'
                    : isTalking
                      ? 'bg-orange-600 border-orange-300 dark:border-orange-400 text-white scale-95 shadow-2xl shadow-orange-600/35'
                      : 'bg-slate-900 dark:bg-slate-100 border-slate-700 dark:border-slate-300 text-white dark:text-slate-900 hover:scale-[1.02] active:scale-95 shadow-xl'
              }`}
            >
              <Mic className="w-7 h-7 sm:w-9 sm:h-9" />
              <span className="text-[10px] sm:text-[11px] font-bold px-1.5 text-center leading-tight">
                {audioSettings.openMic
                  ? mobileCopy.phoneCallActive
                  : isTalking
                    ? t.radio.transmitting
                    : t.radio.holdToTalk}
              </span>
            </button>
          </div>

          {/* Side Action 2: Online Video Call + Wide & Macro Lens Toggles right beside it */}
          <div className="flex items-stretch gap-1 shrink-0">
            <button
              type="button"
              disabled={!isLinkReady}
              onClick={() => {
                triggerHaptic(30);
                void onToggleVideoCall();
              }}
              className={`w-[60px] sm:w-[74px] min-h-[88px] px-1.5 py-2 rounded-2xl border flex flex-col items-center justify-center gap-1.5 text-center transition-all active:scale-95 disabled:opacity-40 ${
                isVideoCallActive
                  ? 'bg-orange-600 border-orange-400 text-white shadow-lg shadow-orange-600/30'
                  : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              {isVideoCallActive ? <VideoOff className="w-5 h-5 sm:w-6 sm:h-6 shrink-0" /> : <Video className="w-5 h-5 sm:w-6 sm:h-6 shrink-0" />}
              <span className="text-[10px] sm:text-[11px] font-bold leading-tight">
                {isVideoCallActive ? mobileCopy.videoCallStop : mobileCopy.videoCallStart}
              </span>
            </button>

            <div className="flex flex-col gap-1 justify-between min-h-[88px]">
              <button
                type="button"
                onClick={() => {
                  triggerHaptic(15);
                  handleToggleWideLens();
                }}
                className={`min-h-[42px] w-[54px] sm:w-[72px] px-1.5 py-1 rounded-xl border text-[10px] sm:text-[11px] font-bold flex flex-col items-center justify-center gap-0.5 leading-tight transition-all active:scale-95 ${
                  cameraSettings.lensMode === 'wide'
                    ? 'bg-orange-600 border-orange-400 text-white shadow-sm'
                    : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                <Maximize2 className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate max-w-full">{mobileCopy.lensWide}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  triggerHaptic(15);
                  handleToggleMacroLens();
                }}
                className={`min-h-[42px] w-[54px] sm:w-[72px] px-1.5 py-1 rounded-xl border text-[10px] sm:text-[11px] font-bold flex flex-col items-center justify-center gap-0.5 leading-tight transition-all active:scale-95 ${
                  cameraSettings.lensMode === 'macro'
                    ? 'bg-orange-600 border-orange-400 text-white shadow-sm'
                    : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                <ZoomIn className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate max-w-full">{mobileCopy.lensMacro}</span>
              </button>
            </div>
          </div>
        </div>

        {/* Inline Audio Volume, Audio Quality & Wind Suppression Right Next to PTT / Call */}
        <div className="w-full rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700/70 p-3 flex flex-col gap-2.5">
          <div className="flex items-center gap-2.5">
            <Volume2 className="w-4 h-4 text-orange-600 shrink-0" />
            <span className="text-xs font-bold text-slate-700 dark:text-slate-200 whitespace-nowrap">
              {mobileCopy.audioVolumeLabel}
            </span>
            <input
              type="range"
              min={0.3}
              max={3.0}
              step={0.1}
              value={audioSettings.speakerGain}
              onChange={(e) => onUpdateAudioSettings({ speakerGain: Number(e.target.value) })}
              className="flex-1 accent-orange-600"
            />
            <span className="font-mono text-xs font-bold text-orange-600 w-11 text-end tabular-nums">
              {Math.round(audioSettings.speakerGain * 100)}%
            </span>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-200/70 dark:bg-slate-900 flex-1 min-w-[200px]">
              {(
                [
                  ['standard', mobileCopy.audioQualityStd],
                  ['high', mobileCopy.audioQualityHigh],
                  ['ultra', mobileCopy.audioQualityUltra],
                ] as Array<[AudioQuality, string]>
              ).map(([q, label]) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => onUpdateAudioSettings({ audioQuality: q })}
                  className={`flex-1 min-h-[34px] px-2 rounded-lg text-[11px] font-bold transition-colors whitespace-nowrap ${
                    audioSettings.audioQuality === q
                      ? 'bg-orange-600 text-white shadow-sm'
                      : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() =>
                onUpdateAudioSettings({ noiseSuppression: !audioSettings.noiseSuppression })
              }
              className={`min-h-[38px] px-2.5 py-1.5 rounded-xl text-[11px] font-bold flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors ${
                audioSettings.noiseSuppression
                  ? 'bg-emerald-600 text-white'
                  : 'bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300'
              }`}
            >
              <Wind className="w-3.5 h-3.5" />
              <span>{mobileCopy.windFilterShort}</span>
            </button>
          </div>
        </div>

        {/* Inline Encrypted Text Message Composer Right Next to Phone Call / PTT */}
        <div className="w-full rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700/70 p-2.5 flex flex-col gap-2">
          {recentMainFeed.length > 0 ? (
            <div className="flex flex-col gap-1 max-h-24 overflow-y-auto px-0.5">
              {recentMainFeed.map((m) => (
                <div
                  key={m.id}
                  className={`text-[11px] px-2 py-1 rounded-lg flex items-baseline justify-between gap-2 ${
                    m.kind === 'sos'
                      ? 'bg-red-600 text-white font-bold'
                      : m.isSelf
                        ? 'bg-orange-600/15 dark:bg-orange-500/20 text-slate-900 dark:text-slate-100'
                        : 'bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 border border-slate-200/70 dark:border-slate-700'
                  }`}
                >
                  <span className="truncate">
                    <strong className="me-1">{m.senderName}:</strong>
                    {m.text}
                  </span>
                </div>
              ))}
            </div>
          ) : null}

          <form onSubmit={(e) => void handleQuickTextSubmit(e)} className="flex items-center gap-1.5">
            <div className="relative flex-1 flex items-center">
              <MessageSquare className="w-3.5 h-3.5 text-slate-400 absolute start-2.5 pointer-events-none" />
              <input
                type="text"
                value={quickTextInput}
                onChange={(e) => setQuickTextInput(e.target.value)}
                disabled={!isLinkReady}
                placeholder={t.media.messagePlaceholder}
                maxLength={500}
                className="w-full min-h-[38px] ps-8 pe-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-slate-100 disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-orange-600"
              />
            </div>
            <button
              type="submit"
              disabled={!isLinkReady || !quickTextInput.trim()}
              className="min-h-[38px] px-3 rounded-xl bg-orange-600 hover:bg-orange-700 disabled:opacity-40 text-white text-xs font-bold flex items-center gap-1 shrink-0 whitespace-nowrap"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{t.media.sendText}</span>
            </button>
          </form>
        </div>

        {/* Direct Field Media Actions Right on Screen 1: Camera / Gallery Photo / Unlimited Video */}
        <div className="w-full grid grid-cols-3 gap-2">
          <button
            type="button"
            onClick={() => void startCameraStream(cameraFacing)}
            className="min-h-[44px] px-2.5 py-2 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-bold text-xs flex items-center justify-center gap-1.5 transition-all active:scale-95 whitespace-nowrap"
          >
            <Camera className="w-4 h-4 text-orange-500 shrink-0" />
            <span className="truncate">{mobileCopy.quickCamera}</span>
          </button>
          <button
            type="button"
            disabled={!isLinkReady || quickMediaBusy}
            onClick={() => quickPhotoInputRef.current?.click()}
            className="min-h-[44px] px-2.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-45 text-slate-900 dark:text-slate-100 font-bold text-xs flex items-center justify-center gap-1.5 transition-all active:scale-95 whitespace-nowrap"
          >
            <ImagePlus className="w-4 h-4 text-orange-600 shrink-0" />
            <span className="truncate">{t.media.uploadPhoto}</span>
          </button>
          <button
            type="button"
            disabled={!isLinkReady || quickMediaBusy}
            onClick={() => quickVideoInputRef.current?.click()}
            className="min-h-[44px] px-2.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-45 text-slate-900 dark:text-slate-100 font-bold text-xs flex items-center justify-center gap-1.5 transition-all active:scale-95 whitespace-nowrap"
          >
            <Film className="w-4 h-4 text-orange-600 shrink-0" />
            <span className="truncate">{mobileCopy.sendVideoBtn}</span>
          </button>
          <input
            ref={quickPhotoInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={handleQuickPhotoPick}
          />
          <input
            ref={quickVideoInputRef}
            type="file"
            accept="video/*"
            className="hidden"
            onChange={handleQuickVideoPick}
          />
        </div>

        {uploadProgress !== null ? (
          <div className="w-full flex flex-col gap-1">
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

        {micError ? (
          <p className="text-xs text-red-600 dark:text-red-400 text-center max-w-xs">
            {t.radio.micPermissionError}
          </p>
        ) : !isLinkReady ? (
          <p className="text-xs text-slate-500 dark:text-slate-400 text-center max-w-xs">
            {t.radio.connectFirstHint}
          </p>
        ) : null}

        {/* User-Created Deletable Field Statuses + Emergency SOS */}
        <div className="w-full pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              {t.radio.quickStatusTitle}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setCreatingStatus((v) => !v)}
                className="min-h-[38px] px-3 py-1.5 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-bold text-xs flex items-center gap-1 transition-colors whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{t.dir === 'rtl' ? 'ایجاد وضعیت' : 'Create Status'}</span>
              </button>
              {!sosPending ? (
                <button
                  type="button"
                  disabled={!isLinkReady}
                  onClick={() => setSosPending(true)}
                  className="min-h-[38px] px-3 py-1.5 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-40 text-white font-bold text-xs flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
                >
                  <AlertTriangle className="w-3.5 h-3.5" />
                  <span>{t.radio.sosButton}</span>
                </button>
              ) : (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setSosPending(false);
                      triggerHaptic([80, 40, 80]);
                      void onSendSos();
                    }}
                    className="min-h-[38px] px-3 py-1.5 rounded-xl bg-red-600 text-white font-bold text-xs"
                  >
                    {t.radio.sosConfirm}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSosPending(false)}
                    className="min-h-[38px] px-2.5 py-1.5 rounded-xl bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-xs font-semibold"
                  >
                    ✕
                  </button>
                </div>
              )}
            </div>
          </div>

          {creatingStatus ? (
            <form onSubmit={handleAddCustomStatus} className="flex items-center gap-1.5">
              <input
                type="text"
                value={newStatusDraft}
                onChange={(e) => setNewStatusDraft(e.target.value)}
                placeholder={t.dir === 'rtl' ? 'متن وضعیت دلخواه را بنویسید...' : 'Type your custom status...'}
                maxLength={60}
                autoFocus
                className="flex-1 min-h-[38px] px-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-orange-600"
              />
              <button
                type="submit"
                disabled={!newStatusDraft.trim()}
                className="min-h-[38px] px-3.5 rounded-xl bg-orange-600 hover:bg-orange-700 disabled:opacity-40 text-white text-xs font-bold whitespace-nowrap"
              >
                {t.dir === 'rtl' ? 'ذخیره' : 'Save'}
              </button>
            </form>
          ) : null}

          {customStatuses.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {customStatuses.map((label) => (
                <div
                  key={label}
                  className="inline-flex items-center rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 overflow-hidden"
                >
                  <button
                    type="button"
                    disabled={!isLinkReady}
                    onClick={() => void onSendStatus('custom', label)}
                    className="min-h-[38px] px-3 py-1.5 hover:bg-slate-200 dark:hover:bg-slate-700 active:scale-[0.97] disabled:opacity-40 text-slate-800 dark:text-slate-200 text-xs font-semibold transition-all whitespace-nowrap"
                  >
                    {label}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteCustomStatus(label)}
                    className="min-h-[38px] px-2 text-slate-400 hover:text-red-600 dark:hover:text-red-400 border-s border-slate-200 dark:border-slate-700 flex items-center justify-center"
                    aria-label={t.dir === 'rtl' ? 'حذف وضعیت' : 'Delete status'}
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-[11px] text-slate-400 dark:text-slate-500">
              {t.dir === 'rtl'
                ? 'وضعیتی ثبت نشده است. با دکمه «ایجاد وضعیت» متن دلخواه خود را بسازید.'
                : 'No custom statuses saved yet. Tap Create Status to add one.'}
            </p>
          )}
        </div>
      </section>

      {/* Connected Peers Presence List + Quick Invite when alone on channel */}
      <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col gap-2.5">
        <div className="flex items-center justify-between text-sm font-bold text-slate-900 dark:text-slate-100">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-slate-500" />
            <span>{t.connection.peersOnline}</span>
          </div>
          <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
            {peers.length + (offlineConnected ? 1 : 0)}
          </span>
        </div>

        {peers.length === 0 && !offlineConnected ? (
          <div className="flex flex-col gap-2">
            <p className="text-xs text-slate-500 dark:text-slate-400 py-1">
              {isLinkReady ? t.connection.waitingPeer : t.connection.noPeers}
            </p>
            {isLinkReady && trustedContacts.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {trustedContacts.slice(0, 4).map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => {
                      void onSendCallRequest({
                        radarId: c.radarId,
                        deviceName: c.deviceName,
                        channelCode: channelCode || c.channelCode,
                        passcode: passcode || c.passcode,
                        mode,
                      });
                      setRingSentId(c.id);
                      setTimeout(() => setRingSentId(null), 2000);
                    }}
                    className="min-h-[36px] px-3 py-1 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-orange-600 hover:text-white text-xs font-semibold flex items-center gap-1.5 transition-colors"
                  >
                    <BellRing className="w-3.5 h-3.5 text-orange-600" />
                    <span>
                      {ringSentId === c.id ? mobileCopy.radarCallReqSent : `${mobileCopy.radarSendCallReq}: ${c.deviceName}`}
                    </span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {offlineConnected ? (
              <div className="py-2.5 flex items-center justify-between text-sm">
                <div className="flex items-center gap-2.5">
                  <Wifi className="w-4 h-4 text-emerald-600" />
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    Wi-Fi Hotspot Direct
                  </span>
                </div>
                <span className="text-xs font-mono text-emerald-600 dark:text-emerald-400">
                  P2P LAN
                </span>
              </div>
            ) : null}
            {peers.map((peer) => (
              <div key={peer.peerId} className="py-2.5 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  {peer.avatarDataUrl ? (
                    <img
                      src={peer.avatarDataUrl}
                      alt={peer.deviceName}
                      className="w-8 h-8 rounded-full object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                    />
                  ) : peer.mode === 'hotspot' ? (
                    <Wifi className="w-4 h-4 text-orange-600 shrink-0" />
                  ) : (
                    <Globe className="w-4 h-4 text-orange-600 shrink-0" />
                  )}
                  <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                    {peer.deviceName}
                  </span>
                </div>
                <div className="flex items-center gap-2 text-xs shrink-0">
                  {peer.talking ? (
                    <span className="font-semibold text-orange-600">{t.radio.talkingNow}</span>
                  ) : null}
                  {peer.videoActive ? (
                    <Video className="w-3.5 h-3.5 text-emerald-500" />
                  ) : null}
                  <span className="font-mono text-slate-500 dark:text-slate-400">
                    {peer.iceType === 'local-lan'
                      ? 'LAN'
                      : peer.iceType === 'p2p-stun'
                        ? 'P2P'
                        : 'Relay'}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Embedded Live Camera & Unlimited Video Capture Modal on Screen 1 */}
      {cameraModalOpen ? (
        <div className="fixed inset-0 z-50 bg-slate-950/90 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5">
          <div className="w-full max-w-lg bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col gap-3 max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2 shrink-0">
                  <Camera className="w-4 h-4 text-orange-600" />
                  <span>{t.media.liveCamera}</span>
                </h3>
                {camResolutionInfo ? (
                  <span className="font-mono text-[11px] font-bold text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 px-2 py-0.5 rounded-md truncate">
                    {camResolutionInfo.width}×{camResolutionInfo.height} · {camZoomRange.applied.toFixed(1)}x
                  </span>
                ) : null}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {cameraStreamActive ? (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateCameraSettings({ torchEnabled: !cameraSettings.torchEnabled })
                      }
                      className={`min-h-[38px] px-2.5 rounded-xl text-xs font-semibold flex items-center gap-1 ${
                        cameraSettings.torchEnabled
                          ? 'bg-amber-500 text-slate-950'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200'
                      }`}
                    >
                      <Flashlight className="w-4 h-4" />
                    </button>
                    {!isRecordingVideo && cameraFacing === 'environment' && rearCameras.length > 1 ? (
                      <button
                        type="button"
                        onClick={handleCycleRearSensor}
                        className="min-h-[38px] px-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-[11px] font-bold whitespace-nowrap"
                        title={camActiveLabel || 'Rear Sensor'}
                      >
                        {t.dir === 'rtl'
                          ? `لنز (${rearCameras.findIndex((c) => c.deviceId === activeDeviceId) + 1}/${rearCameras.length})`
                          : `Lens (${rearCameras.findIndex((c) => c.deviceId === activeDeviceId) + 1}/${rearCameras.length})`}
                      </button>
                    ) : null}
                    {!isRecordingVideo ? (
                      <button
                        type="button"
                        onClick={handleFlipQuickCamera}
                        className="min-h-[38px] px-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold flex items-center gap-1"
                      >
                        <RefreshCw className="w-4 h-4" />
                      </button>
                    ) : null}
                  </>
                ) : null}
                <button
                  type="button"
                  onClick={closeCameraModal}
                  className="min-h-[38px] min-w-[38px] rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center justify-center"
                  aria-label={t.media.closeCamera}
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Wide / Standard / Macro lens strip */}
            <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-slate-100 dark:bg-slate-800">
              {(
                [
                  ['wide', mobileCopy.lensWide],
                  ['standard', mobileCopy.lensStandard],
                  ['macro', mobileCopy.lensMacro],
                ] as Array<[LensMode, string]>
              ).map(([lensKey, label]) => (
                <button
                  key={lensKey}
                  type="button"
                  onClick={() => {
                    const nextZoom =
                      lensKey === 'macro' ? Math.max(2.2, cameraSettings.zoomLevel) : 1.0;
                    onUpdateCameraSettings({
                      lensMode: lensKey,
                      zoomLevel: nextZoom,
                      customRearDeviceId: undefined,
                    });
                    if (cameraStreamActive && !isRecordingVideo) {
                      void startCameraStream(cameraFacing, lensKey, activeResolutionPreset, '');
                    }
                  }}
                  className={`min-h-[38px] px-2 rounded-lg text-xs font-bold whitespace-nowrap transition-all ${
                    cameraSettings.lensMode === lensKey
                      ? 'bg-orange-600 text-white shadow-sm'
                      : 'text-slate-700 dark:text-slate-300'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* Real Resolution Switcher: 720p / 1080p / 4K */}
            <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-slate-100 dark:bg-slate-800">
              {(['720p', '1080p', '4k'] as CameraResolutionPreset[]).map((resKey) => (
                <button
                  key={resKey}
                  type="button"
                  disabled={isRecordingVideo}
                  onClick={() => handleSelectResolutionPreset(resKey)}
                  className={`min-h-[34px] px-2 rounded-lg font-mono text-xs font-bold whitespace-nowrap transition-all ${
                    activeResolutionPreset === resKey
                      ? 'bg-slate-900 dark:bg-emerald-600 text-white shadow-sm'
                      : 'text-slate-700 dark:text-slate-300'
                  }`}
                >
                  {resKey === '4k' ? '4K UHD' : resKey === '1080p' ? '1080p FHD' : '720p HD'}
                </button>
              ))}
            </div>

            {(cameraSettings.lensMode === 'macro' || cameraStreamActive) ? (
              <div className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700">
                <span className="text-xs font-semibold text-slate-600 dark:text-slate-300 whitespace-nowrap">
                  {mobileCopy.cameraZoomLabel}
                </span>
                <input
                  type="range"
                  min={camZoomRange.min}
                  max={Math.min(8.0, Math.max(5.0, camZoomRange.max))}
                  step={0.1}
                  value={effectiveZoom}
                  onChange={(e) =>
                    onUpdateCameraSettings({
                      lensMode: Number(e.target.value) < 0.99 ? 'wide' : cameraSettings.lensMode,
                      zoomLevel: Number(e.target.value),
                    })
                  }
                  className="flex-1 accent-orange-600"
                />
                <span className="font-mono text-xs font-bold text-orange-600 w-10 text-end tabular-nums">
                  {effectiveZoom.toFixed(1)}x
                </span>
              </div>
            ) : null}

            {cameraError ? (
              <p className="text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/40 rounded-xl px-3 py-2">
                {cameraError}
              </p>
            ) : null}

            {cameraStreamActive ? (
              <div className="relative rounded-2xl overflow-hidden bg-black border border-slate-800">
                <div className="overflow-hidden max-h-[300px]">
                  <video
                    ref={camVideoRef}
                    autoPlay
                    playsInline
                    muted
                    style={{
                      transform: `scale(${cssModalPreviewScale})`,
                      transformOrigin: 'center center',
                    }}
                    className="w-full max-h-[300px] object-cover block transition-transform duration-150"
                  />
                </div>
                {camActiveLabel ? (
                  <div className="absolute top-3 end-3 px-2 py-0.5 rounded-md bg-black/65 text-[10px] font-mono text-slate-200 max-w-[160px] truncate">
                    {camActiveLabel}
                  </div>
                ) : null}
                {isRecordingVideo ? (
                  <div className="absolute top-3 start-3 px-2.5 py-1 rounded-lg bg-red-600 text-white font-mono text-xs font-bold flex items-center gap-1.5 tabular-nums">
                    <span className="w-2 h-2 rounded-full bg-white animate-pulse" />
                    <span>
                      {String(Math.floor(recordSeconds / 60)).padStart(2, '0')}:
                      {String(recordSeconds % 60).padStart(2, '0')}
                    </span>
                  </div>
                ) : null}
                <div className="p-3 bg-gradient-to-t from-black/85 via-black/45 to-transparent flex items-center justify-center gap-2.5">
                  {!isRecordingVideo ? (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleCaptureQuickPhoto()}
                        className="min-h-[46px] px-4 py-2 rounded-xl bg-orange-600 hover:bg-orange-500 text-white font-bold text-xs sm:text-sm flex items-center gap-2 shadow-lg whitespace-nowrap"
                      >
                        <Camera className="w-4 h-4" />
                        <span>{t.media.captureSend}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleStartQuickVideoRecording()}
                        className="min-h-[46px] px-4 py-2 rounded-xl bg-slate-900 border border-white/25 text-white font-bold text-xs sm:text-sm flex items-center gap-2 shadow-lg whitespace-nowrap"
                      >
                        <Video className="w-4 h-4 text-red-400" />
                        <span>{mobileCopy.recordVideoBtn}</span>
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={handleStopQuickVideoRecording}
                      className="min-h-[46px] px-5 py-2 rounded-xl bg-red-600 text-white font-bold text-sm flex items-center gap-2 shadow-lg"
                    >
                      <Square className="w-4 h-4 fill-white" />
                      <span>{mobileCopy.stopVideoBtn}</span>
                    </button>
                  )}
                </div>
              </div>
            ) : null}

            {capturedPhoto || capturedVideoUrl ? (
              <div className="flex flex-col gap-3">
                <div className="rounded-2xl overflow-hidden bg-slate-950 border border-slate-800">
                  {capturedPhoto ? (
                    <img
                      src={capturedPhoto}
                      alt="Captured preview"
                      className="w-full max-h-[260px] object-contain mx-auto block"
                    />
                  ) : (
                    <video
                      src={capturedVideoUrl!}
                      controls
                      playsInline
                      className="w-full max-h-[260px] object-contain mx-auto block"
                    />
                  )}
                </div>
                <input
                  type="text"
                  value={quickCaption}
                  onChange={(e) => setQuickCaption(e.target.value)}
                  placeholder={t.media.captionPlaceholder}
                  maxLength={120}
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm text-slate-900 dark:text-slate-100"
                />
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    disabled={quickMediaBusy}
                    onClick={() => void startCameraStream(cameraFacing)}
                    className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 font-semibold text-sm"
                  >
                    {t.media.retake}
                  </button>
                  <button
                    type="button"
                    disabled={!isLinkReady || quickMediaBusy}
                    onClick={() => void handleSendCapturedFromModal()}
                    className="min-h-[44px] px-4 py-2 rounded-xl bg-orange-600 hover:bg-orange-700 disabled:opacity-50 text-white font-bold text-sm flex items-center justify-center gap-2"
                  >
                    <Send className="w-4 h-4" />
                    <span>{capturedVideoBlob ? mobileCopy.sendVideoBtn : t.media.sendPhoto}</span>
                  </button>
                </div>
                {!isLinkReady ? (
                  <p className="text-xs text-amber-700 dark:text-amber-400">
                    {t.radio.connectFirstHint}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
