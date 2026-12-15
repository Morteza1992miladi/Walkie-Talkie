import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  AudioLines,
  BellRing,
  Camera,
  CheckCircle2,
  Clock,
  Crosshair,
  Eye,
  EyeOff,
  FilePlus2,
  Film,
  Flashlight,
  Globe,
  ImagePlus,
  Lock,
  Maximize2,
  Mic,
  PhoneCall,
  PhoneOff,
  Plus,
  Power,
  Radar,
  Radio,
  RefreshCw,
  Send,
  Settings,
  ShieldCheck,
  Square,
  Sun,
  User,
  Users,
  Video,
  VideoOff,
  Volume2,
  Wifi,
  WifiOff,
  Wind,
  X,
  Zap,
  ZoomIn,
} from 'lucide-react';
import type {
  AudioQuality,
  AudioSettings,
  CallCameraInfo,
  CameraResolutionPreset,
  CameraSettings,
  ChannelMessage,
  FlashMode,
  IncomingTransferPreview,
  LensMode,
  PeerInfo,
  RadarPeer,
  TorchPattern,
  TransportMode,
  TrustedContact,
} from '../types/intercom';
import type { TranslationDict } from '../i18n/translations';
import type { MobileCopy } from '../i18n/mobileCopy';
import { RadarPanel } from './RadarPanel';
import { CameraMediaPanel } from './CameraMediaPanel';
import { formatDuration } from './HistoryTabPanel';
import {
  compressFileToDataUrl,
  compressVideoFrameToDataUrl,
} from '../utils/imageCompress';
import {
  acquireHardwareLensStream,
  applyLiveLensConstraints,
  estimateVideoBrightness,
  focusCameraAtPoint,
  getDesiredResolution,
  isHardwareTorchDimmingSupported,
  releaseStandaloneTorch,
  setStandaloneHardwareTorch,
  setTrackTorch,
} from '../utils/cameraLens';
import { getCustomServerUrl, resolveApiUrl } from '../utils/serverUrl';
import { ensureOnlineRelayConnected, isAnyMqttRelayOpen } from '../utils/mqttSignaling';
import { normalizeAsciiDigits } from '../utils/normalizeInput';

const TORCH_PATTERN_STEPS: Record<
  Exclude<TorchPattern, 'steady'>,
  Array<{ on: boolean; ms: number }>
> = {
  'slow-blink': [
    { on: true, ms: 700 },
    { on: false, ms: 1100 },
  ],
  'continuous-blink': [
    { on: true, ms: 200 },
    { on: false, ms: 200 },
  ],
  'ultra-strobe': [
    { on: true, ms: 32 },
    { on: false, ms: 32 },
  ],
  'double-pause': [
    { on: true, ms: 180 },
    { on: false, ms: 160 },
    { on: true, ms: 180 },
    { on: false, ms: 1050 },
  ],
  'triple-pause': [
    { on: true, ms: 160 },
    { on: false, ms: 140 },
    { on: true, ms: 160 },
    { on: false, ms: 140 },
    { on: true, ms: 160 },
    { on: false, ms: 1150 },
  ],
  sos: [
    { on: true, ms: 160 },
    { on: false, ms: 140 },
    { on: true, ms: 160 },
    { on: false, ms: 140 },
    { on: true, ms: 160 },
    { on: false, ms: 360 },
    { on: true, ms: 460 },
    { on: false, ms: 160 },
    { on: true, ms: 460 },
    { on: false, ms: 160 },
    { on: true, ms: 460 },
    { on: false, ms: 360 },
    { on: true, ms: 160 },
    { on: false, ms: 140 },
    { on: true, ms: 160 },
    { on: false, ms: 140 },
    { on: true, ms: 160 },
    { on: false, ms: 1200 },
  ],
};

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
  incomingTransfers: IncomingTransferPreview[];
  onCancelUpload: () => void;
  onTypingPreview: (text: string, targetPeerId?: string) => void;
  audioSettings: AudioSettings;
  onUpdateAudioSettings: (patch: Partial<AudioSettings>) => void;
  cameraSettings: CameraSettings;
  onUpdateCameraSettings: (patch: Partial<CameraSettings>) => void;
  offlineConnected: boolean;
  isVideoCallActive: boolean;
  callFacingMode: 'environment' | 'user';
  onSetCallFacingMode: (facing: 'environment' | 'user') => void;
  localVideoStream: MediaStream | null;
  remoteVideoStreams: Record<string, MediaStream>;
  remoteVideoFrames: Record<string, string>;
  callCameraInfo: CallCameraInfo | null;
  onToggleVideoCall: () => Promise<void>;
  onFlipCallCamera: () => Promise<void>;
  onToggleOpenMic: () => void;
  onToggleVox: () => void;
  onConnect: (code: string, pass: string, mode: TransportMode) => Promise<boolean>;
  onDisconnect: () => void;
  onStartTalking: () => Promise<void>;
  onStopTalking: () => void;
  messages: ChannelMessage[];
  onSendText: (text: string, targetPeerId?: string) => Promise<void>;
  onSendStatus: (statusCode: string, label: string, targetPeerId?: string) => Promise<void>;
  onSendSos: () => Promise<void>;
  onSendQuickPhoto: (imageDataUrl: string, caption?: string, targetPeerId?: string) => Promise<void>;
  onSendQuickLargeMedia: (
    file: Blob,
    fileName: string,
    kind: 'video' | 'photo' | 'audio' | 'file',
    caption?: string,
    targetPeerId?: string,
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
  incomingTransfers,
  onCancelUpload,
  onTypingPreview,
  audioSettings,
  onUpdateAudioSettings,
  cameraSettings,
  onUpdateCameraSettings,
  offlineConnected,
  isVideoCallActive,
  callFacingMode,
  onSetCallFacingMode,
  localVideoStream,
  remoteVideoStreams,
  remoteVideoFrames,
  callCameraInfo,
  onToggleVideoCall,
  onFlipCallCamera,
  onToggleOpenMic,
  onToggleVox,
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
  const [hotspotSubTab, setHotspotSubTab] = useState<'direct' | 'lan-group'>('direct');
  const [internetStatus, setInternetStatus] = useState<'checking' | 'online' | 'offline'>(() =>
    typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'checking',
  );
  const [lanIpHint, setLanIpHint] = useState<string | null>(null);
  const [lanPeerCount, setLanPeerCount] = useState<number>(0);
  const [torchActive, setTorchActive] = useState(false);
  const [torchManualHold, setTorchManualHold] = useState(false);
  const [torchBeamLit, setTorchBeamLit] = useState(false);
  const [torchBrightness, setTorchBrightness] = useState(100);
  const [torchPattern, setTorchPattern] = useState<TorchPattern>('steady');
  const [torchError, setTorchError] = useState<string | null>(null);
  const [quickMediaBusy, setQuickMediaBusy] = useState(false);
  const [mediaSendError, setMediaSendError] = useState<string | null>(null);
  const [ringSentId, setRingSentId] = useState<string | null>(null);
  const [selectedTargetPeerId, setSelectedTargetPeerId] = useState<string>('all');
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
  const [cameraModalIntent, setCameraModalIntent] = useState<'camera' | 'video'>('camera');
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
  const [camResolutionInfo, setCamResolutionInfo] = useState<{ width: number; height: number } | null>(null);
  const [camActiveLabel, setCamActiveLabel] = useState('');
  const [camZoomRange, setCamZoomRange] = useState<{ min: number; max: number; applied: number }>({
    min: 1,
    max: 5,
    applied: 1,
  });
  const [rearCameras, setRearCameras] = useState<MediaDeviceInfo[]>([]);
  const [activeDeviceId, setActiveDeviceId] = useState('');
  const [flashTriggering, setFlashTriggering] = useState(false);
  const [focusReticle, setFocusReticle] = useState<{
    xPct: number;
    yPct: number;
    key: number;
    locked: boolean;
  } | null>(null);
  const [callFocusReticle, setCallFocusReticle] = useState<{
    xPct: number;
    yPct: number;
    key: number;
    locked: boolean;
  } | null>(null);

  const quickPhotoInputRef = useRef<HTMLInputElement | null>(null);
  const quickVideoInputRef = useRef<HTMLInputElement | null>(null);
  const quickFileInputRef = useRef<HTMLInputElement | null>(null);
  const camVideoRef = useRef<HTMLVideoElement | null>(null);
  const camStreamRef = useRef<MediaStream | null>(null);
  const camRecorderRef = useRef<MediaRecorder | null>(null);
  const camRecordTimerRef = useRef<number | null>(null);
  const capturedVideoUrlRef = useRef<string | null>(null);
  const camCropRafRef = useRef<number | null>(null);
  const camCropStreamRef = useRef<MediaStream | null>(null);
  const camCropVideoRef = useRef<HTMLVideoElement | null>(null);
  const liveDigitalCropZoomRef = useRef<number>(1);
  const focusTimerRef = useRef<number | null>(null);
  const callFocusTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (channelCode) setInputChannel(channelCode);
  }, [channelCode]);

  useEffect(() => {
    if (passcode) setInputPass(passcode);
  }, [passcode]);

  useEffect(() => {
    if (selectedTargetPeerId !== 'all' && !peers.some((p) => p.peerId === selectedTargetPeerId)) {
      setSelectedTargetPeerId('all');
    }
  }, [peers, selectedTargetPeerId]);

  const activeTargetPeerId = selectedTargetPeerId === 'all' ? undefined : selectedTargetPeerId;
  const activeTargetPeerName = activeTargetPeerId
    ? peers.find((p) => p.peerId === activeTargetPeerId)?.deviceName
    : undefined;

  const checkInternetConnectivity = useCallback(async () => {
    const isNativeCapacitor =
      typeof window !== 'undefined' &&
      (window.location.protocol === 'capacitor:' ||
        (window.location.hostname === 'localhost' && !window.location.port) ||
        Boolean((window as unknown as { WaveLinkNative?: unknown }).WaveLinkNative));
    const hasCustomServer = Boolean(getCustomServerUrl());

    // On native Capacitor APK without a custom WaveLink server, never probe local https://localhost/api/health (which returns 404)
    if (isNativeCapacitor && !hasCustomServer) {
      ensureOnlineRelayConnected();
      if (isAnyMqttRelayOpen()) {
        setInternetStatus('online');
        return;
      }
      setInternetStatus('checking');
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 7500);
      try {
        await Promise.any([
          fetch('https://relay.primal.net', {
            mode: 'no-cors',
            cache: 'no-store',
            signal: controller.signal,
          }),
          fetch('https://nos.lol', {
            mode: 'no-cors',
            cache: 'no-store',
            signal: controller.signal,
          }),
          fetch('https://public.cloud.shiftr.io', {
            mode: 'no-cors',
            cache: 'no-store',
            signal: controller.signal,
          }),
        ]);
        setInternetStatus('online');
      } catch {
        setInternetStatus(
          isAnyMqttRelayOpen() || (typeof navigator !== 'undefined' && navigator.onLine)
            ? 'online'
            : 'offline',
        );
      } finally {
        clearTimeout(timeoutId);
      }
      return;
    }

    setInternetStatus('checking');
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 7500);
    try {
      const resp = await fetch(resolveApiUrl('/api/health'), {
        cache: 'no-store',
        signal: controller.signal,
      });
      if (resp.ok) {
        setInternetStatus('online');
      } else if (resp.status === 404 && !hasCustomServer) {
        setInternetStatus(
          isAnyMqttRelayOpen() || (typeof navigator !== 'undefined' && navigator.onLine)
            ? 'online'
            : 'offline',
        );
      } else {
        setInternetStatus('offline');
      }
    } catch {
      setInternetStatus(
        isAnyMqttRelayOpen() || (typeof navigator !== 'undefined' && navigator.onLine)
          ? 'online'
          : 'offline',
      );
    } finally {
      clearTimeout(timeoutId);
    }
  }, []);

  const refreshLanNetworkStatus = useCallback(() => {
    try {
      const nativeBridge = (window as unknown as {
        WaveLinkNative?: { getLanStatusJson?: () => string };
      }).WaveLinkNative;
      if (nativeBridge?.getLanStatusJson) {
        const parsed = JSON.parse(nativeBridge.getLanStatusJson()) as {
          knownPeers?: number;
          tcpPeers?: number;
          targets?: string[];
        };
        const count = Math.max(Number(parsed.knownPeers || 0), Number(parsed.tcpPeers || 0));
        setLanPeerCount(count);
        if (Array.isArray(parsed.targets) && parsed.targets.length > 0) {
          setLanIpHint(parsed.targets[0]);
        }
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void checkInternetConnectivity();
    const onOnline = () => void checkInternetConnectivity();
    const onOffline = () => setInternetStatus('offline');
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [checkInternetConnectivity]);

  useEffect(() => {
    if (internetStatus !== 'online' && (isAnyMqttRelayOpen() || radarPeers.some((p) => p.source === 'mqtt-radar'))) {
      setInternetStatus('online');
    }
  }, [internetStatus, radarPeers]);

  // Flashlight Dark-Signaling & Pattern Sequencer
  const torchActiveTrackRef = useRef<MediaStreamTrack | null>(null);
  torchActiveTrackRef.current =
    (cameraModalOpen && cameraFacing === 'environment'
      ? camStreamRef.current?.getVideoTracks()[0]
      : null) ??
    (isVideoCallActive && callFacingMode === 'environment'
      ? localVideoStream?.getVideoTracks()[0]
      : null) ??
    null;

  useEffect(() => {
    let cancelled = false;
    let timerId: number | null = null;
    const activeTrack = torchActiveTrackRef.current;

    const sleep = (ms: number) =>
      new Promise<void>((resolve) => {
        timerId = window.setTimeout(resolve, Math.max(1, ms));
      });

    const runAdaptivePwmSteady = async () => {
      setTorchError(null);
      setTorchBeamLit(true);
      const ok = await setStandaloneHardwareTorch(true, torchBrightness, torchActiveTrackRef.current);
      if (cancelled) return;
      if (!ok) {
        if (!torchManualHold) setTorchActive(false);
        setTorchBeamLit(false);
        setTorchError(mobileCopy.torchUnsupportedHint);
        return;
      }

      if (isHardwareTorchDimmingSupported(torchActiveTrackRef.current) || torchBrightness >= 96) {
        return;
      }

      // Physical LED PWM duty-cycle dimmer for Android < 13 & boolean-only flash drivers
      const ratio = Math.max(0.1, Math.min(1, torchBrightness / 100));
      const duty = Math.max(0.08, Math.min(0.92, Math.pow(ratio, 1.35)));
      const hasNative = Boolean(
        (window as unknown as { WaveLinkNative?: { setTorch?: unknown } }).WaveLinkNative?.setTorch,
      );
      let cycleMs = hasNative ? 36 : 72;

      while (!cancelled) {
        const tOffStart = performance.now();
        await setStandaloneHardwareTorch(false, 0, torchActiveTrackRef.current);
        const offToggleCost = performance.now() - tOffStart;
        if (cancelled) break;

        if (!hasNative && offToggleCost > 16) {
          cycleMs = Math.min(120, Math.max(cycleMs, Math.round(offToggleCost * 3.6)));
        }

        const offDuration = Math.max(6, Math.round(cycleMs * (1 - duty)) - offToggleCost);
        await sleep(offDuration);
        if (cancelled) break;

        const tOnStart = performance.now();
        await setStandaloneHardwareTorch(true, torchBrightness, torchActiveTrackRef.current);
        const onToggleCost = performance.now() - tOnStart;
        if (cancelled) break;

        const onDuration = Math.max(4, Math.round(cycleMs * duty) - onToggleCost);
        await sleep(onDuration);
      }
    };

    if (torchManualHold) {
      void runAdaptivePwmSteady();
      return () => {
        cancelled = true;
        if (timerId !== null) clearTimeout(timerId);
      };
    }

    if (!torchActive) {
      setTorchBeamLit(false);
      if (activeTrack) {
        void setStandaloneHardwareTorch(false, 0, activeTrack);
      } else {
        void releaseStandaloneTorch();
      }
      return () => {
        cancelled = true;
      };
    }

    setTorchError(null);
    if (torchPattern === 'steady') {
      void runAdaptivePwmSteady();
      return () => {
        cancelled = true;
        if (timerId !== null) clearTimeout(timerId);
      };
    }

    const steps = TORCH_PATTERN_STEPS[torchPattern];
    let stepIndex = 0;

    const runStep = async () => {
      if (cancelled) return;
      const step = steps[stepIndex];
      const hwDim = isHardwareTorchDimmingSupported(torchActiveTrackRef.current);
      const ratio = Math.max(0.1, Math.min(1, torchBrightness / 100));
      const duty = Math.max(0.12, Math.min(1, Math.pow(ratio, 1.35)));

      setTorchBeamLit(step.on);
      const ok = await setStandaloneHardwareTorch(step.on, torchBrightness, torchActiveTrackRef.current);
      if (cancelled) return;
      if (step.on && !ok) {
        setTorchActive(false);
        setTorchBeamLit(false);
        setTorchError(mobileCopy.torchUnsupportedHint);
        return;
      }

      let waitMs = step.ms;
      if (step.on && !hwDim && torchBrightness < 96 && torchPattern !== 'ultra-strobe') {
        // Modulate ON pulse duration when hardware analog torch level isn't supported
        waitMs = Math.max(12, Math.round(step.ms * duty));
      }
      stepIndex = (stepIndex + 1) % steps.length;
      timerId = window.setTimeout(() => {
        void runStep();
      }, waitMs);
    };

    void runStep();

    return () => {
      cancelled = true;
      if (timerId !== null) clearTimeout(timerId);
    };
  }, [
    mobileCopy.torchUnsupportedHint,
    torchActive,
    torchBrightness,
    torchManualHold,
    torchPattern,
  ]);

  useEffect(() => {
    return () => {
      void releaseStandaloneTorch();
    };
  }, []);

  // Distinct mode switching: Internet mode focuses on Cloud Room; Hotspot mode opens Wi-Fi / Radar Deck
  useEffect(() => {
    if (mode === 'hotspot') {
      setRadarExpanded(true);
      refreshLanNetworkStatus();
    } else {
      setRadarExpanded(false);
      void checkInternetConnectivity();
    }
  }, [checkInternetConnectivity, mode, refreshLanNetworkStatus]);

  const effectiveZoom = useMemo(() => {
    if (cameraSettings.lensMode === 'wide') {
      return camZoomRange.min < 0.99 ? camZoomRange.min : 1.0;
    }
    return cameraSettings.zoomLevel;
  }, [camZoomRange.min, cameraSettings.lensMode, cameraSettings.zoomLevel]);

  useEffect(() => {
    const appliedHw = Math.max(1, camZoomRange.applied || 1);
    liveDigitalCropZoomRef.current =
      cameraSettings.lensMode === 'wide' ? 1 : Math.max(1, effectiveZoom / appliedHw);
  }, [camZoomRange.applied, cameraSettings.lensMode, effectiveZoom]);

  const activeFlashMode: FlashMode =
    cameraSettings.flashMode ?? (cameraSettings.torchEnabled ? 'always-on' : 'off');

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

  const stopCropPipeline = useCallback(() => {
    if (camCropRafRef.current !== null) {
      cancelAnimationFrame(camCropRafRef.current);
      camCropRafRef.current = null;
    }
    if (camCropStreamRef.current) {
      for (const tr of camCropStreamRef.current.getTracks()) {
        tr.stop();
      }
      camCropStreamRef.current = null;
    }
    if (camCropVideoRef.current) {
      camCropVideoRef.current.srcObject = null;
      camCropVideoRef.current = null;
    }
  }, []);

  const stopCameraTracks = useCallback(() => {
    stopRecordingTimer();
    stopCropPipeline();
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
      const vt = camStreamRef.current.getVideoTracks()[0];
      void setTrackTorch(vt, false);
      for (const track of camStreamRef.current.getTracks()) {
        track.stop();
      }
      camStreamRef.current = null;
    }
    if (camVideoRef.current) {
      camVideoRef.current.srcObject = null;
    }
    setCamResolutionInfo(null);
    setCamActiveLabel('');
    setCameraStreamActive(false);
  }, [stopCropPipeline]);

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
          torchEnabled: facing === 'environment' && activeFlashMode === 'always-on',
          preferTorch: facing === 'environment' && activeFlashMode === 'always-on',
          resolutionPreset: activeRes,
          customRearDeviceId: customId,
          purpose: 'capture',
          withAudio: false,
        });
        camStreamRef.current = res.stream;
        setCameraStreamActive(true);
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
      activeFlashMode,
      activeResolutionPreset,
      cameraSettings.customRearDeviceId,
      cameraSettings.lensMode,
      cameraSettings.zoomLevel,
      revokeVideoPreview,
      stopCameraTracks,
      t.media.cameraDenied,
    ],
  );

  // Live lens, zoom, and 4-mode LED flash constraints inside Camera & Video Modal (including Auto low-light detection)
  useEffect(() => {
    if (!cameraModalOpen || !cameraStreamActive || !camStreamRef.current) return;
    const track = camStreamRef.current.getVideoTracks()[0];
    if (!track) return;

    const isRear = cameraFacing === 'environment';
    const wantTorchNow =
      isRear &&
      (activeFlashMode === 'always-on' || (activeFlashMode === 'on-capture' && isRecordingVideo));

    void applyLiveLensConstraints(track, {
      lensMode: cameraSettings.lensMode,
      zoomLevel: effectiveZoom,
      torchEnabled: wantTorchNow,
      resolutionPreset: activeResolutionPreset,
      purpose: 'capture',
    }).then((info) => {
      setCamResolutionInfo({ width: info.actualWidth, height: info.actualHeight });
      setCamZoomRange({
        min: info.minZoom,
        max: Math.max(info.maxZoom, 5),
        applied: info.appliedZoom,
      });
    });

    if (isRear && activeFlashMode === 'auto') {
      let autoTorchOn = false;
      const timer = window.setInterval(() => {
        const luma = estimateVideoBrightness(camVideoRef.current);
        const curTrack = camStreamRef.current?.getVideoTracks()[0];
        if (!autoTorchOn && luma < 78) {
          autoTorchOn = true;
          void setTrackTorch(curTrack, true);
        } else if (autoTorchOn && luma > 116) {
          autoTorchOn = false;
          void setTrackTorch(curTrack, false);
        }
      }, 1100);
      return () => {
        clearInterval(timer);
        if (!isRecordingVideo) {
          void setTrackTorch(camStreamRef.current?.getVideoTracks()[0], false);
        }
      };
    }
  }, [
    activeFlashMode,
    activeResolutionPreset,
    cameraFacing,
    cameraModalOpen,
    cameraStreamActive,
    cameraSettings.lensMode,
    effectiveZoom,
    isRecordingVideo,
  ]);

  useEffect(() => {
    return () => {
      stopRecordingTimer();
      stopCropPipeline();
      if (focusTimerRef.current !== null) clearTimeout(focusTimerRef.current);
      if (callFocusTimerRef.current !== null) clearTimeout(callFocusTimerRef.current);
      revokeVideoPreview();
      if (camStreamRef.current) {
        const vt = camStreamRef.current.getVideoTracks()[0];
        void setTrackTorch(vt, false);
        for (const track of camStreamRef.current.getTracks()) track.stop();
      }
    };
  }, [revokeVideoPreview, stopCropPipeline]);

  const handleSelectFlashMode = (nextMode: FlashMode) => {
    onUpdateCameraSettings({
      flashMode: nextMode,
      torchEnabled: nextMode === 'always-on',
    });
  };

  const handleSelectLensMode = (nextLens: LensMode) => {
    const nextZoom = 1.0;
    onUpdateCameraSettings({ lensMode: nextLens, zoomLevel: nextZoom, customRearDeviceId: undefined });
    // Always switch to Rear Main Cameras whenever Wide or Macro is selected (they live on the rear array)
    if (nextLens !== 'standard' && callFacingMode !== 'environment') {
      onSetCallFacingMode('environment');
    }
    if (cameraModalOpen && cameraStreamActive && !isRecordingVideo) {
      const targetFacing: 'environment' | 'user' = nextLens !== 'standard' ? 'environment' : cameraFacing;
      if (targetFacing !== cameraFacing) setCameraFacing(targetFacing);
      void startCameraStream(targetFacing, nextLens, undefined, '');
    }
  };

  const handleToggleWideLens = () => {
    const nextLens: LensMode = cameraSettings.lensMode === 'wide' ? 'standard' : 'wide';
    handleSelectLensMode(nextLens);
  };

  const handleToggleMacroLens = () => {
    const nextLens: LensMode = cameraSettings.lensMode === 'macro' ? 'standard' : 'macro';
    handleSelectLensMode(nextLens);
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
    if (!camVideoRef.current || flashTriggering) return;
    setFlashTriggering(true);
    const track = camStreamRef.current?.getVideoTracks()[0];
    let firedPulseTorch = false;
    try {
      if (cameraFacing === 'environment') {
        if (activeFlashMode === 'on-capture') {
          firedPulseTorch = await setTrackTorch(track, true);
        } else if (activeFlashMode === 'auto') {
          const luma = estimateVideoBrightness(camVideoRef.current);
          if (luma < 84) {
            firedPulseTorch = await setTrackTorch(track, true);
          }
        }
        if (firedPulseTorch) {
          await new Promise((r) => setTimeout(r, 320));
        }
      }

      const appliedHwZoom = Math.max(1, camZoomRange.applied || 1);
      const digitalCropZoom =
        cameraSettings.lensMode === 'wide' ? 1 : Math.max(1, effectiveZoom / appliedHwZoom);
      const desired = getDesiredResolution(activeResolutionPreset, 'capture');
      const captureDim = activeResolutionPreset === '4k' ? desired.maxCaptureDim : Math.min(1600, desired.maxCaptureDim);
      const dataUrl = await compressVideoFrameToDataUrl(
        camVideoRef.current,
        captureDim,
        0.84,
        digitalCropZoom,
      );
      if (firedPulseTorch) {
        await setTrackTorch(track, false);
      }
      setCapturedPhoto(dataUrl);
      revokeVideoPreview();
      stopCameraTracks();
    } catch {
      if (firedPulseTorch) {
        await setTrackTorch(track, false);
      }
      setCameraError(t.media.cameraDenied);
    } finally {
      setFlashTriggering(false);
    }
  };

  const handleStartQuickVideoRecording = async () => {
    setCameraError(null);
    try {
      const torchAtStart =
        cameraFacing === 'environment' &&
        (activeFlashMode === 'always-on' || activeFlashMode === 'on-capture');
      const res = await acquireHardwareLensStream({
        facing: cameraFacing,
        lensMode: cameraSettings.lensMode,
        zoomLevel: cameraSettings.zoomLevel,
        torchEnabled: torchAtStart,
        preferTorch: cameraFacing === 'environment' && activeFlashMode === 'always-on',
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
      setCamResolutionInfo({ width: res.actualWidth, height: res.actualHeight });
      setCamActiveLabel(res.activeLabel);
      setActiveDeviceId(res.activeDeviceId);
      setRearCameras(res.rearCameras);
      setCamZoomRange({
        min: res.minZoom,
        max: Math.max(res.maxZoom, 5),
        applied: res.appliedZoom,
      });
      if (camVideoRef.current) {
        camVideoRef.current.srcObject = res.stream;
        void camVideoRef.current.play().catch(() => {});
      }

      const initialDigitalCrop =
        cameraSettings.lensMode === 'wide' ? 1 : Math.max(1, effectiveZoom / Math.max(1, res.appliedZoom || 1));
      liveDigitalCropZoomRef.current = initialDigitalCrop;

      let recordStream: MediaStream = res.stream;
      if (initialDigitalCrop > 1.15) {
        try {
          const srcVideo = document.createElement('video');
          srcVideo.muted = true;
          srcVideo.playsInline = true;
          srcVideo.srcObject = res.stream;
          camCropVideoRef.current = srcVideo;
          await srcVideo.play().catch(() => {});

          const outW = Math.min(1920, Math.max(640, res.actualWidth || 1280));
          const outH = Math.min(1080, Math.max(480, res.actualHeight || 720));
          const cropCanvas = document.createElement('canvas');
          cropCanvas.width = outW;
          cropCanvas.height = outH;
          const ctx = cropCanvas.getContext('2d');
          if (ctx && typeof cropCanvas.captureStream === 'function') {
            const drawMacroFrame = () => {
              if (!camCropVideoRef.current) return;
              if (srcVideo.readyState >= 2 && srcVideo.videoWidth > 0 && srcVideo.videoHeight > 0) {
                const zoomFactor = Math.max(1, liveDigitalCropZoomRef.current);
                const sw = srcVideo.videoWidth / zoomFactor;
                const sh = srcVideo.videoHeight / zoomFactor;
                const sx = (srcVideo.videoWidth - sw) / 2;
                const sy = (srcVideo.videoHeight - sh) / 2;
                ctx.drawImage(srcVideo, sx, sy, sw, sh, 0, 0, outW, outH);
              }
              camCropRafRef.current = requestAnimationFrame(drawMacroFrame);
            };
            drawMacroFrame();
            const croppedStream = cropCanvas.captureStream(30);
            for (const audioTrack of res.stream.getAudioTracks()) {
              croppedStream.addTrack(audioTrack);
            }
            camCropStreamRef.current = croppedStream;
            recordStream = croppedStream;
          }
        } catch {
          stopCropPipeline();
          recordStream = res.stream;
        }
      }

      const chunks: BlobPart[] = [];
      const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus')
        ? 'video/webm;codecs=vp8,opus'
        : MediaRecorder.isTypeSupported('video/webm')
          ? 'video/webm'
          : MediaRecorder.isTypeSupported('video/mp4')
            ? 'video/mp4'
            : '';
      const bps =
        activeResolutionPreset === '4k'
          ? 6_000_000
          : activeResolutionPreset === '1080p' || cameraSettings.highResVideo
            ? 3_200_000
            : 1_800_000;
      const recorder = mimeType
        ? new MediaRecorder(recordStream, { mimeType, videoBitsPerSecond: bps })
        : new MediaRecorder(recordStream, { videoBitsPerSecond: bps });
      camRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };
      recorder.onstop = () => {
        stopRecordingTimer();
        stopCropPipeline();
        setIsRecordingVideo(false);
        const outMime = recorder.mimeType || 'video/webm';
        const ext = outMime.includes('mp4') ? 'mp4' : 'webm';
        const blob = new Blob(chunks, { type: outMime });
        revokeVideoPreview();
        const url = URL.createObjectURL(blob);
        capturedVideoUrlRef.current = url;
        setCapturedVideoUrl(url);
        setCapturedVideoBlob(blob);
        setCapturedVideoName(`wavelink-${Date.now()}.${ext}`);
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
      stopCropPipeline();
      setCameraError(t.media.cameraDenied);
    }
  };

  const handleStopQuickVideoRecording = () => {
    if (camRecorderRef.current && camRecorderRef.current.state === 'recording') {
      camRecorderRef.current.stop();
    }
  };

  const handleSendCapturedFromModal = async () => {
    if (!capturedPhoto && !capturedVideoBlob) return;
    if (!isLinkReady) {
      setCameraError(t.radio.connectFirstHint);
      return;
    }
    setQuickMediaBusy(true);
    setCameraError(null);
    setMediaSendError(null);
    try {
      const cap = quickCaption.trim() || undefined;
      if (capturedPhoto) {
        await onSendQuickPhoto(capturedPhoto, cap, activeTargetPeerId);
      } else if (capturedVideoBlob) {
        await onSendQuickLargeMedia(
          capturedVideoBlob,
          capturedVideoName,
          'video',
          cap,
          activeTargetPeerId,
        );
      }
      closeCameraModal();
    } catch {
      setCameraError(mobileCopy.videoTooLarge);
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
  const appliedModalHwZoom = Math.max(1, camZoomRange.applied || 1);
  const cssModalPreviewScale =
    cameraSettings.lensMode === 'wide' ? 1 : Math.max(1, effectiveZoom / appliedModalHwZoom);
  const appliedCallHwZoom = Math.max(1, callCameraInfo?.zoom || 1);
  const cssCallPreviewScale =
    cameraSettings.lensMode === 'wide'
      ? 1
      : Math.max(1, (cameraSettings.zoomLevel || 1) / appliedCallHwZoom);

  const triggerViewfinderFocus = useCallback(
    async (
      normX: number,
      normY: number,
      track: MediaStreamTrack | undefined | null,
      cssScale: number,
      target: 'modal' | 'call',
    ) => {
      const clampedX = Math.max(0.06, Math.min(0.94, normX));
      const clampedY = Math.max(0.06, Math.min(0.94, normY));
      const scale = Math.max(1, cssScale);
      const sensorX = Math.max(0.05, Math.min(0.95, 0.5 + (clampedX - 0.5) / scale));
      const sensorY = Math.max(0.05, Math.min(0.95, 0.5 + (clampedY - 0.5) / scale));

      const setReticle = target === 'modal' ? setFocusReticle : setCallFocusReticle;
      const timerRef = target === 'modal' ? focusTimerRef : callFocusTimerRef;
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
      }

      const key = Date.now();
      setReticle({
        xPct: Math.round(clampedX * 100),
        yPct: Math.round(clampedY * 100),
        key,
        locked: false,
      });

      await focusCameraAtPoint(track, sensorX, sensorY, cameraSettings.lensMode);
      setReticle((prev) => (prev && prev.key === key ? { ...prev, locked: true } : prev));
      timerRef.current = window.setTimeout(() => {
        setReticle((prev) => (prev && prev.key === key ? null : prev));
      }, 1500);
    },
    [cameraSettings.lensMode],
  );

  const handleTapFocusRect = useCallback(
    (
      e: React.MouseEvent<HTMLDivElement>,
      track: MediaStreamTrack | undefined | null,
      cssScale: number,
      target: 'modal' | 'call',
    ) => {
      const rect = e.currentTarget.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const normX = (e.clientX - rect.left) / rect.width;
      const normY = (e.clientY - rect.top) / rect.height;
      void triggerViewfinderFocus(normX, normY, track, cssScale, target);
    },
    [triggerViewfinderFocus],
  );

  const handleSubmitConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    await onConnect(normalizeAsciiDigits(inputChannel), normalizeAsciiDigits(inputPass).trim(), mode);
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
    if (!isLinkReady) {
      setMediaSendError(t.radio.connectFirstHint);
      e.target.value = '';
      return;
    }
    setMediaSendError(null);
    setQuickMediaBusy(true);
    try {
      const dataUrl = await compressFileToDataUrl(file, 1280, 0.78);
      await onSendQuickPhoto(dataUrl, undefined, activeTargetPeerId);
    } catch {
      setMediaSendError(mobileCopy.videoTooLarge);
    } finally {
      setQuickMediaBusy(false);
      e.target.value = '';
    }
  };

  const handleQuickVideoPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!isLinkReady) {
      setMediaSendError(t.radio.connectFirstHint);
      e.target.value = '';
      return;
    }
    setMediaSendError(null);
    setQuickMediaBusy(true);
    try {
      await onSendQuickLargeMedia(
        file,
        file.name || `video-${Date.now()}.mp4`,
        'video',
        undefined,
        activeTargetPeerId,
      );
    } catch {
      setMediaSendError(mobileCopy.videoTooLarge);
    } finally {
      setQuickMediaBusy(false);
      e.target.value = '';
    }
  };

  const handleQuickMusicFilePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!isLinkReady) {
      setMediaSendError(t.radio.connectFirstHint);
      e.target.value = '';
      return;
    }
    const lowerName = file.name.toLowerCase();
    const isAudio =
      file.type.startsWith('audio/') ||
      /\.(mp3|wav|ogg|m4a|aac|flac|opus)$/.test(lowerName);
    const isImage = file.type.startsWith('image/');
    const isVideo = file.type.startsWith('video/');
    const detectedKind: 'audio' | 'photo' | 'video' | 'file' = isAudio
      ? 'audio'
      : isImage
        ? 'photo'
        : isVideo
          ? 'video'
          : 'file';

    setMediaSendError(null);
    setQuickMediaBusy(true);
    try {
      await onSendQuickLargeMedia(
        file,
        file.name || `file-${Date.now()}`,
        detectedKind,
        undefined,
        activeTargetPeerId,
      );
    } catch {
      setMediaSendError(mobileCopy.videoTooLarge);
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

  const bezelTicks = Array.from({ length: 24 }, (_, idx) => idx * 15);

  return (
    <div className="flex flex-col gap-2.5">
      {/* Compact Two Tactile Hardware Mode Cards Pulled High */}
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => onSelectMode('internet')}
          className={`min-w-0 overflow-hidden min-h-[54px] px-2.5 py-2 rounded-2xl border text-start flex items-center gap-2 transition-all duration-150 active:scale-[0.98] ${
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
          className={`min-w-0 overflow-hidden min-h-[54px] px-2.5 py-2 rounded-2xl border text-start flex items-center gap-2 transition-all duration-150 active:scale-[0.98] ${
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

      {/* Distinct Connection Panels: Internet Mode vs Wi-Fi / Hotspot Mode */}
      {!isLinkReady ? (
        mode === 'internet' ? (
          <div className="flex flex-col gap-2.5">
            <form
              onSubmit={handleSubmitConnect}
              className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-3.5 flex flex-col gap-2.5"
            >
              {/* Internet Requirement Header + Live Reachability */}
              <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-100 dark:border-slate-800">
                <div className="flex items-center gap-2 min-w-0">
                  <Globe className="w-4 h-4 text-orange-600 shrink-0" />
                  <span className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                    {mobileCopy.internetMenuTitle}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void checkInternetConnectivity()}
                  className="min-h-[32px] px-2.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-[11px] font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1 whitespace-nowrap shrink-0"
                >
                  <RefreshCw className={`w-3 h-3 ${internetStatus === 'checking' ? 'animate-spin' : ''}`} />
                  <span>{mobileCopy.internetCheckBtn}</span>
                </button>
              </div>

              {internetStatus === 'offline' ? (
                <div className="rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 p-2.5 flex flex-col gap-2">
                  <div className="flex items-start gap-2 text-xs font-bold text-red-700 dark:text-red-300">
                    <WifiOff className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{mobileCopy.internetOfflineStatus}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onSelectMode('hotspot');
                      onRescanRadar();
                    }}
                    className="self-start min-h-[36px] px-3 py-1 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-[11px] font-bold flex items-center gap-1.5"
                  >
                    <Wifi className="w-3.5 h-3.5 text-emerald-400 dark:text-emerald-600" />
                    <span>{mobileCopy.internetSwitchHotspotBtn}</span>
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-2 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span>{mobileCopy.internetOnlineStatus}</span>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <label className="flex flex-col gap-1 min-w-0">
                  <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 truncate">
                    {mobileCopy.internetChannelLabel}
                  </span>
                  <input
                    type="text"
                    value={inputChannel}
                    onChange={(e) => setInputChannel(normalizeAsciiDigits(e.target.value).toUpperCase())}
                    placeholder={t.connection.channelPlaceholder}
                    required
                    className="w-full min-w-0 min-h-[40px] px-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-xs font-semibold text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-orange-600"
                  />
                </label>
                <label className="flex flex-col gap-1 min-w-0">
                  <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 truncate">
                    {mobileCopy.internetPassLabel}
                  </span>
                  <div className="relative flex items-center min-w-0">
                    <input
                      type={showPass ? 'text' : 'password'}
                      value={inputPass}
                      onChange={(e) => setInputPass(normalizeAsciiDigits(e.target.value))}
                      placeholder={t.connection.passcodePlaceholder}
                      required
                      minLength={4}
                      className="w-full min-w-0 min-h-[40px] px-2.5 pe-9 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-orange-600"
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
                  className="flex-1 min-h-[42px] px-3 py-1.5 rounded-xl bg-orange-600 hover:bg-orange-700 active:scale-[0.98] disabled:opacity-50 text-white font-bold text-xs flex items-center justify-center gap-1.5 transition-all whitespace-nowrap shrink-0"
                >
                  <Globe className="w-3.5 h-3.5" />
                  <span>
                    {connectionState === 'connecting' ? t.connection.connecting : mobileCopy.internetConnectBtn}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const next = !radarExpanded;
                    setRadarExpanded(next);
                    if (next) onRescanRadar();
                  }}
                  className={`min-h-[42px] px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                    radarExpanded
                      ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200'
                  }`}
                >
                  <Users className="w-3.5 h-3.5 text-orange-500" />
                  <span>
                    {mobileCopy.internetOnlinePeersBtn}
                    {radarPeers.length > 0 ? ` (${radarPeers.length})` : ''}
                  </span>
                </button>
              </div>
            </form>

            {radarExpanded ? (
              <RadarPanel
                t={t}
                mobileCopy={mobileCopy}
                mode="internet"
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
          </div>
        ) : (
          <div className="flex flex-col gap-2.5">
            {/* Dedicated Local Wi-Fi & Hotspot Workspace (Zero Internet Required) */}
            <div className="bg-slate-900 text-white rounded-2xl border border-slate-700 p-3.5 flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Wifi className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span className="text-xs font-bold text-white truncate">
                    {mobileCopy.hotspotMenuTitle}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onOpenWifiSettings();
                    refreshLanNetworkStatus();
                  }}
                  className="min-h-[36px] px-3 py-1 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <Settings className="w-3.5 h-3.5" />
                  <span>{mobileCopy.radarOpenWifiBtn}</span>
                </button>
              </div>

              <p className="text-[11px] leading-relaxed text-slate-300">
                {mobileCopy.hotspotWifiRule}
              </p>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-emerald-300 border-t border-slate-800 pt-2">
                <span className="flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span>{mobileCopy.hotspotLanReadyStatus}</span>
                </span>
                {(lanIpHint || lanPeerCount > 0) ? (
                  <span className="font-mono text-[10px] text-slate-300">
                    {lanIpHint ? `${lanIpHint} · ` : ''}
                    {lanPeerCount} LAN
                  </span>
                ) : null}
              </div>

              {/* 2-Tab Wi-Fi Switcher: Radar & Direct Hotspot Pair vs Local Wi-Fi LAN Group */}
              <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-slate-950 border border-slate-800">
                <button
                  type="button"
                  onClick={() => {
                    setHotspotSubTab('direct');
                    onRescanRadar();
                    refreshLanNetworkStatus();
                  }}
                  className={`min-h-[38px] px-2.5 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
                    hotspotSubTab === 'direct'
                      ? 'bg-orange-600 text-white shadow-sm'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  <Radar className="w-3.5 h-3.5" />
                  <span className="truncate">{mobileCopy.hotspotTabDirect}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setHotspotSubTab('lan-group')}
                  className={`min-h-[38px] px-2.5 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
                    hotspotSubTab === 'lan-group'
                      ? 'bg-orange-600 text-white shadow-sm'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  <Wifi className="w-3.5 h-3.5" />
                  <span className="truncate">{mobileCopy.hotspotTabLanGroup}</span>
                </button>
              </div>

              {hotspotSubTab === 'lan-group' ? (
                <form onSubmit={handleSubmitConnect} className="flex flex-col gap-2.5 pt-1">
                  <div className="grid grid-cols-2 gap-2">
                    <label className="flex flex-col gap-1 min-w-0">
                      <span className="text-[11px] font-semibold text-slate-300 truncate">
                        {mobileCopy.hotspotLanGroupLabel}
                      </span>
                      <input
                        type="text"
                        value={inputChannel}
                        onChange={(e) => setInputChannel(normalizeAsciiDigits(e.target.value).toUpperCase())}
                        placeholder="WIFI-01"
                        required
                        className="w-full min-w-0 min-h-[40px] px-2.5 rounded-xl bg-slate-950 border border-slate-700 font-mono text-xs font-semibold text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                      />
                    </label>
                    <label className="flex flex-col gap-1 min-w-0">
                      <span className="text-[11px] font-semibold text-slate-300 truncate">
                        {mobileCopy.hotspotLanPinLabel}
                      </span>
                      <div className="relative flex items-center min-w-0">
                        <input
                          type={showPass ? 'text' : 'password'}
                          value={inputPass}
                          onChange={(e) => setInputPass(normalizeAsciiDigits(e.target.value))}
                          placeholder={t.connection.passcodePlaceholder}
                          required
                          minLength={4}
                          className="w-full min-w-0 min-h-[40px] px-2.5 pe-9 rounded-xl bg-slate-950 border border-slate-700 font-mono text-xs text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPass((v) => !v)}
                          className="absolute end-0.5 min-h-[34px] min-w-[34px] flex items-center justify-center text-slate-400 hover:text-white"
                          aria-label="Toggle passcode visibility"
                        >
                          {showPass ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                        </button>
                      </div>
                    </label>
                  </div>

                  {errorMessage ? (
                    <div className="text-[11px] font-medium text-red-300 bg-red-950/60 rounded-xl px-2.5 py-1.5 border border-red-800/70">
                      {errorMessage}
                    </div>
                  ) : null}

                  <button
                    type="submit"
                    disabled={connectionState === 'connecting'}
                    className="w-full min-h-[42px] px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 active:scale-[0.98] disabled:opacity-60 text-white font-bold text-xs flex items-center justify-center gap-1.5 transition-all"
                  >
                    <Wifi className="w-4 h-4" />
                    <span>
                      {connectionState === 'connecting' ? t.connection.connecting : mobileCopy.hotspotConnectLanBtn}
                    </span>
                  </button>
                </form>
              ) : null}
            </div>

            {hotspotSubTab === 'direct' ? (
              <RadarPanel
                t={t}
                mobileCopy={mobileCopy}
                mode="hotspot"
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
          </div>
        )
      ) : (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 px-3.5 py-2.5 flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              {avatarDataUrl ? (
                <img
                  src={avatarDataUrl}
                  alt={deviceName}
                  className="w-10 h-10 rounded-full object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                />
              ) : (
                <div className="w-10 h-10 rounded-full bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-600 dark:text-slate-300 shrink-0">
                  <User className="w-4 h-4" />
                </div>
              )}
              <div className="flex flex-col min-w-0">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                  <span className="font-mono font-bold text-xs text-slate-900 dark:text-slate-100 truncate">
                    {offlineConnected ? 'HOTSPOT-P2P' : channelCode}
                  </span>
                  <span aria-hidden="true" className="text-slate-400">·</span>
                  <span className="inline-flex items-center gap-1 font-mono text-[11px] font-bold text-orange-600 tabular-nums shrink-0">
                    <Clock className="w-3 h-3" />
                    {formatDuration(sessionElapsedSec)}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  <span className="truncate max-w-[140px] sm:max-w-none">{deviceName}</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {mode === 'hotspot' || offlineConnected ? 'Wi-Fi / Hotspot' : 'Internet'}
                  </span>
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
                        ? 'bg-orange-600 text-white shadow-sm'
                        : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700'
                    }`}
                  >
                    <Maximize2 className="w-3 h-3" />
                    <span>{mobileCopy.lensWide}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSelectLensMode('standard')}
                    className={`min-h-[34px] px-2.5 rounded-lg text-[11px] font-bold flex items-center gap-1 transition-colors whitespace-nowrap ${
                      cameraSettings.lensMode === 'standard'
                        ? 'bg-orange-600 text-white shadow-sm'
                        : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700'
                    }`}
                  >
                    <span>{mobileCopy.lensStandard}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleToggleMacroLens}
                    className={`min-h-[34px] px-2.5 rounded-lg text-[11px] font-bold flex items-center gap-1 transition-colors whitespace-nowrap ${
                      cameraSettings.lensMode === 'macro'
                        ? 'bg-orange-600 text-white shadow-sm'
                        : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700'
                    }`}
                  >
                    <ZoomIn className="w-3 h-3" />
                    <span>{mobileCopy.lensMacro}</span>
                  </button>
                  {callFacingMode === 'environment' && callCameraInfo && callCameraInfo.rearCameras.length > 1 ? (
                    <button
                      type="button"
                      onClick={() => {
                        const list = callCameraInfo.rearCameras;
                        const currIdx = list.findIndex((c) => c.deviceId === callCameraInfo.activeDeviceId);
                        const nextId = list[(currIdx + 1) % list.length].deviceId;
                        onUpdateCameraSettings({ customRearDeviceId: nextId });
                      }}
                      className="min-h-[34px] px-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-[10px] font-bold whitespace-nowrap"
                      title={callCameraInfo.label || 'Rear Sensor'}
                    >
                      {t.dir === 'rtl'
                        ? `سنسور (${Math.max(1, callCameraInfo.rearCameras.findIndex((c) => c.deviceId === callCameraInfo.activeDeviceId) + 1)}/${callCameraInfo.rearCameras.length})`
                        : `Sensor (${Math.max(1, callCameraInfo.rearCameras.findIndex((c) => c.deviceId === callCameraInfo.activeDeviceId) + 1)}/${callCameraInfo.rearCameras.length})`}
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

          {/* Rear Camera LED / Flash Bar during Live Call (Works on Standard, Wide & Macro!) */}
          {isVideoCallActive && callFacingMode === 'environment' ? (
            <div className="flex flex-wrap items-center justify-between gap-2 px-2 py-1.5 rounded-xl bg-slate-900 border border-slate-800">
              <span className="text-[11px] font-bold text-amber-400 flex items-center gap-1.5 whitespace-nowrap">
                <Flashlight className="w-3.5 h-3.5" />
                <span>{mobileCopy.flashModeTitle}</span>
              </span>
              <div className="grid grid-cols-3 gap-1">
                {(
                  [
                    ['off', mobileCopy.flashOff],
                    ['auto', mobileCopy.flashAuto],
                    ['always-on', mobileCopy.flashAlwaysOn],
                  ] as Array<[FlashMode, string]>
                ).map(([fKey, label]) => (
                  <button
                    key={fKey}
                    type="button"
                    onClick={() => handleSelectFlashMode(fKey)}
                    className={`min-h-[30px] px-2.5 rounded-lg text-[10px] font-bold whitespace-nowrap transition-colors ${
                      activeFlashMode === fKey
                        ? 'bg-amber-500 text-slate-950 shadow-sm'
                        : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          <div
            onClick={(e) => {
              if (localVideoStream && remoteEntries.length === 0 && remoteFrameEntries.length === 0) {
                handleTapFocusRect(e, localVideoStream.getVideoTracks()[0], cssCallPreviewScale, 'call');
              }
            }}
            className={`relative rounded-2xl overflow-hidden bg-slate-900 min-h-[220px] flex items-center justify-center ${
              localVideoStream && remoteEntries.length === 0 && remoteFrameEntries.length === 0
                ? 'cursor-crosshair'
                : ''
            }`}
          >
            {remoteEntries.length > 0 ? (
              <div className="grid grid-cols-1 gap-2 w-full">
                {remoteEntries.map(([peerId, stream]) => (
                  <StreamVideo
                    key={peerId}
                    stream={stream}
                    muted={false}
                    className="w-full max-h-[300px] object-contain rounded-xl"
                  />
                ))}
              </div>
            ) : remoteFrameEntries.length > 0 ? (
              <img
                src={remoteFrameEntries[0][1]}
                alt="Remote live video"
                className="w-full max-h-[300px] object-contain"
              />
            ) : localVideoStream ? (
              <div className="w-full max-h-[280px] overflow-hidden flex items-center justify-center">
                <div
                  style={{ transform: `scale(${cssCallPreviewScale})`, transformOrigin: 'center center' }}
                  className="w-full transition-transform duration-150"
                >
                  <StreamVideo
                    stream={localVideoStream}
                    muted
                    className={`w-full max-h-[280px] opacity-90 ${
                      cameraSettings.lensMode === 'wide' || cameraSettings.lensMode === 'macro'
                        ? 'object-contain'
                        : 'object-cover'
                    }`}
                  />
                </div>
              </div>
            ) : null}

            {localVideoStream && remoteEntries.length === 0 && remoteFrameEntries.length === 0 ? (
              <>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void triggerViewfinderFocus(
                      0.5,
                      0.5,
                      localVideoStream.getVideoTracks()[0],
                      cssCallPreviewScale,
                      'call',
                    );
                  }}
                  className="absolute bottom-2.5 start-2.5 z-10 px-2.5 py-1 rounded-lg bg-black/70 hover:bg-black/85 border border-white/20 text-white text-[11px] font-bold flex items-center gap-1"
                >
                  <Crosshair className="w-3.5 h-3.5 text-amber-400" />
                  <span>{mobileCopy.focusCenterBtn}</span>
                </button>
                {callFocusReticle ? (
                  <div
                    key={callFocusReticle.key}
                    style={{
                      left: `${callFocusReticle.xPct}%`,
                      top: `${callFocusReticle.yPct}%`,
                      transform: 'translate(-50%, -50%)',
                    }}
                    className={`pointer-events-none absolute z-20 w-14 h-14 rounded-lg border-2 transition-all duration-200 flex items-center justify-center ${
                      callFocusReticle.locked
                        ? 'border-emerald-400 scale-90 shadow-[0_0_12px_rgba(52,211,153,0.75)]'
                        : 'border-amber-400 scale-110 shadow-[0_0_12px_rgba(251,191,36,0.75)]'
                    }`}
                  >
                    <span
                      className={`w-2 h-2 rounded-full ${
                        callFocusReticle.locked ? 'bg-emerald-400' : 'bg-amber-400 animate-ping'
                      }`}
                    />
                  </div>
                ) : null}
              </>
            ) : null}

            {localVideoStream && (remoteEntries.length > 0 || remoteFrameEntries.length > 0) ? (
              <div
                onClick={(e) => {
                  e.stopPropagation();
                  handleTapFocusRect(e, localVideoStream.getVideoTracks()[0], cssCallPreviewScale, 'call');
                }}
                className="absolute bottom-2.5 end-2.5 w-24 h-32 rounded-xl overflow-hidden border-2 border-white/80 shadow-lg bg-black cursor-crosshair"
              >
                <StreamVideo
                  stream={localVideoStream}
                  muted
                  className={`w-full h-full ${
                    cameraSettings.lensMode === 'wide' || cameraSettings.lensMode === 'macro'
                      ? 'object-contain'
                      : 'object-cover'
                  }`}
                />
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      {/* Ergonomic Handset Transceiver Deck */}
      <section className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-3 sm:p-5 flex flex-col items-center gap-3.5">
        {/* Acoustic Grille Status + Pocket Lock + Quick Camera */}
        <div className="w-full flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 font-bold text-slate-800 dark:text-slate-200 min-w-0">
            <Radio
              className={`w-4 h-4 shrink-0 ${
                isTalking || audioSettings.openMic
                  ? 'text-orange-600'
                  : audioSettings.voxEnabled
                    ? 'text-amber-500 animate-pulse'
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
                  : audioSettings.voxEnabled
                    ? isTalking
                      ? mobileCopy.voxSpeaking
                      : mobileCopy.voxListening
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
                    : audioSettings.voxEnabled
                      ? 'bg-amber-500/70'
                      : 'bg-slate-700'
              }`}
              style={{ height: `${Math.max(12, level)}%` }}
            />
          ))}
        </div>

        {/* Thumb-Zone Call Deck: [Phone Call + VOX Auto-Voice] — [PTT Dial] — [Video Call + Wide / Macro Lenses] */}
        <div className="w-full flex items-center justify-center gap-1 sm:gap-4 py-1">
          {/* Side Action 1: Stacked One-Tap Bidirectional Phone Call + Auto Voice (VOX) */}
          <div className="w-[60px] min-[380px]:w-[68px] sm:w-[86px] flex flex-col gap-1.5 shrink-0">
            <button
              type="button"
              disabled={!isLinkReady}
              onClick={() => {
                triggerHaptic(30);
                onToggleOpenMic();
              }}
              className={`w-full min-h-[44px] px-1.5 py-1.5 rounded-xl border flex flex-col items-center justify-center gap-0.5 text-center transition-all active:scale-95 disabled:opacity-40 ${
                audioSettings.openMic
                  ? 'bg-emerald-600 border-emerald-400 text-white shadow-lg shadow-emerald-600/30'
                  : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              <PhoneCall className="w-4 h-4 shrink-0" />
              <span className="text-[9.5px] sm:text-[10.5px] font-bold leading-tight truncate max-w-full">
                {audioSettings.openMic ? mobileCopy.phoneCallActive : mobileCopy.phoneCallLabel}
              </span>
            </button>

            <button
              type="button"
              disabled={!isLinkReady}
              onClick={() => {
                triggerHaptic(25);
                onToggleVox();
              }}
              className={`w-full min-h-[44px] px-1.5 py-1.5 rounded-xl border flex flex-col items-center justify-center gap-0.5 text-center transition-all active:scale-95 disabled:opacity-40 ${
                audioSettings.voxEnabled && isTalking
                  ? 'bg-orange-600 border-orange-400 text-white shadow-lg shadow-orange-600/30'
                  : audioSettings.voxEnabled
                    ? 'bg-amber-500 border-amber-300 text-slate-950 shadow-md shadow-amber-500/25'
                    : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              <AudioLines className={`w-4 h-4 shrink-0 ${audioSettings.voxEnabled ? 'animate-pulse' : ''}`} />
              <span className="text-[9.5px] sm:text-[10.5px] font-bold leading-tight truncate max-w-full">
                {mobileCopy.voxLabel}
              </span>
            </button>
          </div>

          {/* Center: Machined Concentric PTT Dial */}
          <div className="relative w-[96px] h-[96px] min-[380px]:w-[108px] min-[380px]:h-[108px] sm:w-40 sm:h-40 flex items-center justify-center shrink-0">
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
                      : audioSettings.voxEnabled
                        ? 'stroke-amber-400'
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
              onPointerDown={(e) => {
                if (isLinkReady && !audioSettings.openMic) {
                  try {
                    e.currentTarget.setPointerCapture(e.pointerId);
                  } catch {
                    // ignore unsupported pointer capture
                  }
                  triggerHaptic(25);
                  void onStartTalking();
                }
              }}
              onPointerUp={(e) => {
                try {
                  if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                    e.currentTarget.releasePointerCapture(e.pointerId);
                  }
                } catch {
                  // ignore
                }
                if (!audioSettings.openMic) {
                  triggerHaptic([12, 24]);
                  onStopTalking();
                }
              }}
              onPointerCancel={() => {
                if (!audioSettings.openMic) {
                  onStopTalking();
                }
              }}
              onLostPointerCapture={() => {
                if (!audioSettings.openMic) {
                  onStopTalking();
                }
              }}
              className={`relative w-[82px] h-[82px] min-[380px]:w-[92px] min-[380px]:h-[92px] sm:w-[132px] sm:h-[132px] rounded-full flex flex-col items-center justify-center gap-1 select-none touch-none transition-transform duration-150 border-4 ${
                !isLinkReady
                  ? 'bg-slate-200 dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-slate-400 cursor-not-allowed'
                  : audioSettings.openMic
                    ? 'bg-emerald-600 border-emerald-300 text-white shadow-2xl shadow-emerald-600/30'
                    : isTalking
                      ? 'bg-orange-600 border-orange-300 dark:border-orange-400 text-white scale-95 shadow-2xl shadow-orange-600/35'
                      : audioSettings.voxEnabled
                        ? 'bg-slate-900 dark:bg-slate-100 border-amber-400 text-white dark:text-slate-900 hover:scale-[1.02] active:scale-95 shadow-xl'
                        : 'bg-slate-900 dark:bg-slate-100 border-slate-700 dark:border-slate-300 text-white dark:text-slate-900 hover:scale-[1.02] active:scale-95 shadow-xl'
              }`}
            >
              <Mic className="w-6 h-6 sm:w-9 sm:h-9" />
              <span className="text-[9.5px] sm:text-[11px] font-bold px-1.5 text-center leading-tight">
                {audioSettings.openMic
                  ? mobileCopy.phoneCallActive
                  : isTalking
                    ? t.radio.transmitting
                    : audioSettings.voxEnabled
                      ? mobileCopy.voxLabel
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
              className={`w-[50px] min-[380px]:w-[56px] sm:w-[74px] min-h-[94px] px-1 py-2 rounded-2xl border flex flex-col items-center justify-center gap-1.5 text-center transition-all active:scale-95 disabled:opacity-40 ${
                isVideoCallActive
                  ? 'bg-orange-600 border-orange-400 text-white shadow-lg shadow-orange-600/30'
                  : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              {isVideoCallActive ? <VideoOff className="w-5 h-5 sm:w-6 sm:h-6 shrink-0" /> : <Video className="w-5 h-5 sm:w-6 sm:h-6 shrink-0" />}
              <span className="text-[9.5px] sm:text-[11px] font-bold leading-tight">
                {isVideoCallActive ? mobileCopy.videoCallStop : mobileCopy.videoCallStart}
              </span>
            </button>

            <div className="flex flex-col gap-1 justify-between min-h-[94px]">
              <button
                type="button"
                onClick={() => {
                  triggerHaptic(15);
                  handleToggleWideLens();
                }}
                className={`min-h-[29px] w-[50px] min-[380px]:w-[56px] sm:w-[80px] px-1 py-0.5 rounded-lg border text-[9.5px] sm:text-[10px] font-bold flex items-center justify-center gap-0.5 leading-tight transition-all active:scale-95 ${
                  cameraSettings.lensMode === 'wide'
                    ? 'bg-orange-600 border-orange-400 text-white shadow-sm'
                    : 'bg-white dark:bg-slate-800 border-slate-300 dark:border-slate-600 text-slate-900 dark:text-slate-100 hover:border-orange-500'
                }`}
              >
                <Maximize2 className="w-3 h-3 shrink-0" />
                <span className="truncate">{mobileCopy.lensWide}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  triggerHaptic(15);
                  handleSelectLensMode('standard');
                }}
                className={`min-h-[29px] w-[50px] min-[380px]:w-[56px] sm:w-[80px] px-1 py-0.5 rounded-lg border text-[9.5px] sm:text-[10px] font-bold flex items-center justify-center gap-0.5 leading-tight transition-all active:scale-95 ${
                  cameraSettings.lensMode === 'standard'
                    ? 'bg-orange-600 border-orange-400 text-white shadow-sm'
                    : 'bg-white dark:bg-slate-800 border-slate-300 dark:border-slate-600 text-slate-900 dark:text-slate-100 hover:border-orange-500'
                }`}
              >
                <span className="truncate">{mobileCopy.lensStandard}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  triggerHaptic(15);
                  handleToggleMacroLens();
                }}
                className={`min-h-[29px] w-[50px] min-[380px]:w-[56px] sm:w-[80px] px-1 py-0.5 rounded-lg border text-[9.5px] sm:text-[10px] font-bold flex items-center justify-center gap-0.5 leading-tight transition-all active:scale-95 ${
                  cameraSettings.lensMode === 'macro'
                    ? 'bg-orange-600 border-orange-400 text-white shadow-sm'
                    : 'bg-white dark:bg-slate-800 border-slate-300 dark:border-slate-600 text-slate-900 dark:text-slate-100 hover:border-orange-500'
                }`}
              >
                <ZoomIn className="w-3 h-3 shrink-0" />
                <span className="truncate">{mobileCopy.lensMacro}</span>
              </button>
            </div>
          </div>
        </div>

        {/* Recipient Selector (Individual Peer OR Broadcast to All) + Media Actions + Encrypted Feed — ABOVE Flashlight */}
        <div className="w-full flex flex-col gap-2.5">
          {peers.length > 0 ? (
            <div className="w-full rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700/70 p-2.5 flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2 text-[11px] font-bold text-slate-600 dark:text-slate-300">
                <span className="flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5 text-orange-600" />
                  <span>{mobileCopy.recipientLabel}</span>
                </span>
                {activeTargetPeerName ? (
                  <span className="text-orange-600 dark:text-orange-400 truncate">
                    {mobileCopy.privateToBadge}: {activeTargetPeerName}
                  </span>
                ) : (
                  <span className="text-emerald-700 dark:text-emerald-400">
                    {mobileCopy.sendToAllBtn} ({peers.length})
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                <button
                  type="button"
                  onClick={() => setSelectedTargetPeerId('all')}
                  className={`min-h-[38px] px-3 py-1 rounded-xl text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-all ${
                    selectedTargetPeerId === 'all'
                      ? 'bg-orange-600 text-white shadow-sm'
                      : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                  }`}
                >
                  <Users className="w-3.5 h-3.5" />
                  <span>
                    {mobileCopy.sendToAllBtn} ({peers.length})
                  </span>
                </button>
                {peers.map((peer) => {
                  const isSel = selectedTargetPeerId === peer.peerId;
                  return (
                    <button
                      key={peer.peerId}
                      type="button"
                      onClick={() => setSelectedTargetPeerId(peer.peerId)}
                      className={`min-h-[38px] px-2.5 py-1 rounded-xl text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-all ${
                        isSel
                          ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 shadow-sm'
                          : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                      }`}
                    >
                      {peer.avatarDataUrl ? (
                        <img
                          src={peer.avatarDataUrl}
                          alt={peer.deviceName}
                          className="w-7 h-7 rounded-full object-cover border border-slate-300 dark:border-slate-600 shrink-0"
                        />
                      ) : (
                        <User className="w-4 h-4 text-orange-500 shrink-0" />
                      )}
                      <span className="max-w-[120px] truncate">{peer.deviceName}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          <div className="w-full grid grid-cols-2 sm:grid-cols-4 gap-2">
            <button
              type="button"
              onClick={() => {
                setMediaSendError(null);
                setCameraModalIntent('camera');
                void startCameraStream(cameraFacing);
              }}
              className="min-h-[44px] px-2.5 py-2 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-bold text-xs flex items-center justify-center gap-1.5 transition-all active:scale-95 whitespace-nowrap"
            >
              <Camera className="w-4 h-4 text-orange-500 shrink-0" />
              <span className="truncate">{mobileCopy.quickCamera}</span>
            </button>
            <button
              type="button"
              disabled={quickMediaBusy}
              onClick={() => {
                if (!isLinkReady) {
                  setMediaSendError(t.radio.connectFirstHint);
                  return;
                }
                setMediaSendError(null);
                quickPhotoInputRef.current?.click();
              }}
              className="min-h-[44px] px-2.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-50 text-slate-900 dark:text-slate-100 font-bold text-xs flex items-center justify-center gap-1.5 transition-all active:scale-95 whitespace-nowrap"
            >
              <ImagePlus className="w-4 h-4 text-orange-600 shrink-0" />
              <span className="truncate">{t.media.uploadPhoto}</span>
            </button>
            <button
              type="button"
              disabled={quickMediaBusy}
              onClick={() => {
                setMediaSendError(null);
                setCameraModalIntent('video');
                const rearFacing: 'environment' | 'user' = 'environment';
                setCameraFacing(rearFacing);
                void startCameraStream(rearFacing);
              }}
              className="min-h-[44px] px-2.5 py-2 rounded-xl bg-orange-600 hover:bg-orange-700 disabled:opacity-50 text-white font-bold text-xs flex items-center justify-center gap-1.5 transition-all active:scale-95 whitespace-nowrap shadow-sm"
            >
              <Film className="w-4 h-4 shrink-0" />
              <span className="truncate">{mobileCopy.sendVideoBtn}</span>
            </button>
            <button
              type="button"
              disabled={quickMediaBusy}
              onClick={() => {
                if (!isLinkReady) {
                  setMediaSendError(t.radio.connectFirstHint);
                  return;
                }
                setMediaSendError(null);
                quickFileInputRef.current?.click();
              }}
              className="min-h-[44px] px-2.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-50 text-slate-900 dark:text-slate-100 font-bold text-xs flex items-center justify-center gap-1.5 transition-all active:scale-95 whitespace-nowrap"
            >
              <FilePlus2 className="w-4 h-4 text-orange-600 shrink-0" />
              <span className="truncate">{mobileCopy.sendMusicFileBtn}</span>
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
              accept="video/*,.mp4,.mov,.webm,.mkv,.3gp"
              className="hidden"
              onChange={handleQuickVideoPick}
            />
            <input
              ref={quickFileInputRef}
              type="file"
              accept="audio/*,.mp3,.wav,.ogg,.m4a,.aac,.flac,.pdf,.zip,.rar,.doc,.docx,.txt,.apk,*/*"
              className="hidden"
              onChange={handleQuickMusicFilePick}
            />
          </div>

          {uploadProgress !== null ? (
            <div className="w-full rounded-xl bg-orange-50 dark:bg-orange-950/30 border border-orange-200 dark:border-orange-900/50 px-3 py-2 flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2 text-[11px] font-bold text-orange-700 dark:text-orange-400">
                <span className="truncate">{mobileCopy.uploadingMediaProgress}</span>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="font-mono tabular-nums">{uploadProgress}%</span>
                  <button
                    type="button"
                    onClick={onCancelUpload}
                    className="min-h-[30px] px-2.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-[11px] font-bold flex items-center gap-1 whitespace-nowrap"
                  >
                    <X className="w-3.5 h-3.5" />
                    <span>{mobileCopy.cancelUploadBtn}</span>
                  </button>
                </div>
              </div>
              <div className="h-1.5 w-full bg-orange-200 dark:bg-slate-800 rounded-full overflow-hidden">
                <div
                  className="h-full bg-orange-600 transition-all duration-150"
                  style={{ width: `${uploadProgress}%` }}
                />
              </div>
            </div>
          ) : null}

          {mediaSendError ? (
            <div className="w-full text-[11px] font-semibold text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900/50 rounded-xl px-3 py-1.5 flex items-center justify-between gap-2">
              <span>{mediaSendError}</span>
              <button
                type="button"
                onClick={() => setMediaSendError(null)}
                className="text-amber-600 dark:text-amber-400"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : null}
        </div>

        {/* Full Encrypted Text Message Composer + Live Receiver Previews + Feed Right Inside Radio Tab */}
        <CameraMediaPanel
          embedded
          t={t}
          mobileCopy={mobileCopy}
          isConnected={isLinkReady}
          messages={messages}
          incomingTransfers={incomingTransfers}
          uploadProgress={uploadProgress}
          onCancelUpload={onCancelUpload}
          onTypingPreview={(txt) => onTypingPreview(txt, activeTargetPeerId)}
          targetBadgeLabel={activeTargetPeerName}
          onSendText={(text) => onSendText(text, activeTargetPeerId)}
        />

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
                    onClick={() => void onSendStatus('custom', label, activeTargetPeerId)}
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

        {/* Dedicated Flashlight Dark-Signaling & Pattern Deck BELOW Photo/Video/Text Card */}
        <div className="w-full rounded-2xl bg-slate-900 dark:bg-slate-950 text-white border border-slate-700 dark:border-slate-800 p-3 flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <div
                className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 transition-all ${
                  torchBeamLit
                    ? `bg-amber-400 text-slate-950 shadow-md shadow-amber-400/50 ${
                        torchBrightness >= 80
                          ? 'opacity-100'
                          : torchBrightness >= 50
                            ? 'opacity-75'
                            : 'opacity-45'
                      }`
                    : 'bg-slate-800 text-amber-400'
                }`}
              >
                <Flashlight className="w-4 h-4" />
              </div>
              <span className="text-xs font-bold text-white truncate">
                {mobileCopy.torchPanelTitle}
              </span>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => {
                  triggerHaptic(18);
                  setTorchError(null);
                  if (torchActive && torchPattern === 'ultra-strobe') {
                    setTorchActive(false);
                  } else {
                    setTorchPattern('ultra-strobe');
                    setTorchActive(true);
                  }
                }}
                aria-label={mobileCopy.torchPatternUltraStrobe}
                title={mobileCopy.torchPatternUltraStrobe}
                className={`min-h-[36px] min-w-[36px] px-2 rounded-xl flex items-center justify-center transition-all active:scale-95 shrink-0 ${
                  torchActive && torchPattern === 'ultra-strobe'
                    ? 'bg-amber-400 text-slate-950 ring-2 ring-amber-200 animate-pulse'
                    : 'bg-slate-800 hover:bg-slate-700 text-amber-400 border border-slate-700'
                }`}
              >
                <Zap className="w-4 h-4" />
              </button>
              <button
                type="button"
                onPointerDown={() => {
                  triggerHaptic(18);
                  setTorchManualHold(true);
                }}
                onPointerUp={() => setTorchManualHold(false)}
                onPointerLeave={() => setTorchManualHold(false)}
                onPointerCancel={() => setTorchManualHold(false)}
                className={`min-h-[36px] px-2.5 py-1 rounded-xl text-[11px] font-bold select-none touch-none transition-colors whitespace-nowrap ${
                  torchManualHold
                    ? 'bg-amber-400 text-slate-950'
                    : 'bg-slate-800 hover:bg-slate-700 text-amber-300 border border-slate-700'
                }`}
              >
                {mobileCopy.torchManualSignalBtn}
              </button>
              <button
                type="button"
                onClick={() => {
                  triggerHaptic(22);
                  setTorchError(null);
                  setTorchActive((prev) => !prev);
                }}
                className={`min-h-[36px] px-3 py-1 rounded-xl text-[11px] font-bold flex items-center gap-1.5 transition-all active:scale-95 whitespace-nowrap ${
                  torchActive
                    ? 'bg-red-600 hover:bg-red-500 text-white'
                    : 'bg-amber-500 hover:bg-amber-400 text-slate-950'
                }`}
              >
                <Power className="w-3.5 h-3.5" />
                <span>{torchActive ? mobileCopy.torchOffBtn : mobileCopy.torchOnBtn}</span>
              </button>
            </div>
          </div>

          {/* Torch Brightness Slider (10% to 100%) */}
          <div className="flex items-center gap-2.5">
            <Sun className="w-4 h-4 text-amber-400 shrink-0" />
            <span className="text-[11px] font-semibold text-slate-300 whitespace-nowrap">
              {mobileCopy.torchBrightnessLabel}
            </span>
            <input
              type="range"
              min={10}
              max={100}
              step={5}
              value={torchBrightness}
              onChange={(e) => setTorchBrightness(Number(e.target.value))}
              className="flex-1 accent-amber-400"
            />
            <span className="font-mono text-xs font-bold text-amber-400 w-10 text-end tabular-nums">
              {torchBrightness}%
            </span>
          </div>

          {/* Signaling Patterns: Steady, Spaced Blink, Fast Strobe, Ultra-Fast Strobe, 2-Blink, 3-Blink, SOS */}
          <div className="grid grid-cols-3 gap-1.5">
            {(
              [
                ['steady', mobileCopy.torchPatternSteady],
                ['slow-blink', mobileCopy.torchPatternSlow],
                ['continuous-blink', mobileCopy.torchPatternContinuous],
                ['ultra-strobe', mobileCopy.torchPatternUltraStrobe],
                ['double-pause', mobileCopy.torchPatternDouble],
                ['triple-pause', mobileCopy.torchPatternTriple],
                ['sos', mobileCopy.torchPatternSos],
              ] as Array<[TorchPattern, string]>
            ).map(([patKey, label]) => {
              const selected = torchPattern === patKey;
              return (
                <button
                  key={patKey}
                  type="button"
                  onClick={() => {
                    triggerHaptic(15);
                    setTorchError(null);
                    setTorchPattern(patKey);
                    setTorchActive(true);
                  }}
                  className={`min-h-[36px] px-2 py-1 rounded-xl text-[11px] font-bold transition-all active:scale-95 truncate ${
                    patKey === 'sos' ? 'col-span-3' : ''
                  } ${
                    selected && torchActive
                      ? 'bg-amber-400 text-slate-950 shadow-sm'
                      : selected
                        ? 'bg-slate-700 text-amber-300 border border-amber-500/60'
                        : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700/80'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>

          {torchError ? (
            <p className="text-[11px] text-amber-300 bg-amber-950/50 border border-amber-800/70 rounded-xl px-2.5 py-1.5">
              {torchError}
            </p>
          ) : null}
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
                      className="w-11 h-11 rounded-full object-cover border-2 border-slate-200 dark:border-slate-700 shrink-0"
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
                  {cameraModalIntent === 'video' ? (
                    <Film className="w-4 h-4 text-orange-600" />
                  ) : (
                    <Camera className="w-4 h-4 text-orange-600" />
                  )}
                  <span>
                    {cameraModalIntent === 'video'
                      ? mobileCopy.instantVideoRecordOption
                      : t.media.liveCamera}
                  </span>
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
                    {!isRecordingVideo && cameraFacing === 'environment' && rearCameras.length > 1 ? (
                      <button
                        type="button"
                        onClick={handleCycleRearSensor}
                        className="min-h-[38px] px-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-[11px] font-bold whitespace-nowrap"
                        title={camActiveLabel || 'Rear Sensor'}
                      >
                        {t.dir === 'rtl'
                          ? `سنسور (${Math.max(1, rearCameras.findIndex((c) => c.deviceId === activeDeviceId) + 1)}/${rearCameras.length})`
                          : `Lens (${Math.max(1, rearCameras.findIndex((c) => c.deviceId === activeDeviceId) + 1)}/${rearCameras.length})`}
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

            {activeTargetPeerName ? (
              <div className="px-3 py-1.5 rounded-xl bg-orange-50 dark:bg-orange-950/40 border border-orange-200 dark:border-orange-900/50 text-xs font-bold text-orange-800 dark:text-orange-300 flex items-center justify-between gap-2">
                <span>
                  {mobileCopy.recipientLabel} {activeTargetPeerName}
                </span>
                <span className="text-[11px] opacity-80">{mobileCopy.privateToBadge}</span>
              </div>
            ) : null}

            {cameraModalIntent === 'video' && !isRecordingVideo ? (
              <div className="flex items-center justify-between gap-2 rounded-xl bg-slate-100 dark:bg-slate-800 px-3 py-2">
                <span className="text-[11px] font-bold text-slate-700 dark:text-slate-200 truncate">
                  {mobileCopy.instantVideoRecordOption}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    closeCameraModal();
                    if (!isLinkReady) {
                      setMediaSendError(t.radio.connectFirstHint);
                      return;
                    }
                    quickVideoInputRef.current?.click();
                  }}
                  className="min-h-[34px] px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 text-[11px] font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <Film className="w-3.5 h-3.5 text-orange-600" />
                  <span>{mobileCopy.pickVideoGalleryOption}</span>
                </button>
              </div>
            ) : null}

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
                  disabled={isRecordingVideo}
                  onClick={() => handleSelectLensMode(lensKey)}
                  className={`min-h-[38px] px-2 rounded-lg text-xs font-bold whitespace-nowrap transition-all ${
                    cameraSettings.lensMode === lensKey
                      ? 'bg-orange-600 text-white shadow-sm'
                      : 'text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700/70'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* Direct 1-tap physical rear sensor buttons when device exposes multiple rear cameras */}
            {cameraFacing === 'environment' && rearCameras.length > 1 && !isRecordingVideo ? (
              <div className="flex flex-wrap items-center gap-1.5 px-2 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700">
                <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 me-1">
                  {mobileCopy.sensorSelectLabel}:
                </span>
                {rearCameras.map((cam, idx) => {
                  const selected = cam.deviceId === activeDeviceId;
                  return (
                    <button
                      key={cam.deviceId || idx}
                      type="button"
                      onClick={() => {
                        onUpdateCameraSettings({ customRearDeviceId: cam.deviceId });
                        void startCameraStream(
                          'environment',
                          cameraSettings.lensMode,
                          activeResolutionPreset,
                          cam.deviceId,
                        );
                      }}
                      title={cam.label || `Sensor ${idx + 1}`}
                      className={`min-h-[30px] px-2.5 rounded-lg text-[11px] font-mono font-bold transition-colors ${
                        selected
                          ? 'bg-emerald-600 text-white'
                          : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                      }`}
                    >
                      S{idx + 1}
                    </button>
                  );
                })}
              </div>
            ) : null}

            {/* 4-Mode LED / Flash Selector for Rear Cameras (Standard, Wide & Macro) */}
            {cameraFacing === 'environment' ? (
              <div className="flex flex-col gap-1.5 p-2 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700">
                <div className="flex items-center justify-between text-[11px] font-bold text-slate-700 dark:text-slate-200">
                  <span className="flex items-center gap-1.5">
                    <Flashlight className="w-3.5 h-3.5 text-amber-500" />
                    <span>{mobileCopy.flashModeTitle}</span>
                  </span>
                  <span className="text-[10px] font-mono text-amber-600 dark:text-amber-400">
                    {activeFlashMode === 'off'
                      ? mobileCopy.flashOff
                      : activeFlashMode === 'auto'
                        ? mobileCopy.flashAuto
                        : activeFlashMode === 'on-capture'
                          ? mobileCopy.flashOnCapture
                          : mobileCopy.flashAlwaysOn}
                  </span>
                </div>
                <div className="grid grid-cols-4 gap-1">
                  {(
                    [
                      ['off', mobileCopy.flashOff],
                      ['auto', mobileCopy.flashAuto],
                      ['on-capture', mobileCopy.flashOnCapture],
                      ['always-on', mobileCopy.flashAlwaysOn],
                    ] as Array<[FlashMode, string]>
                  ).map(([fKey, fLabel]) => (
                    <button
                      key={fKey}
                      type="button"
                      onClick={() => handleSelectFlashMode(fKey)}
                      className={`min-h-[34px] px-1.5 rounded-lg text-[10px] font-bold whitespace-nowrap transition-all ${
                        activeFlashMode === fKey
                          ? 'bg-amber-500 text-slate-950 shadow-sm'
                          : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      {fLabel}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {/* Real Resolution Switcher: 720p / 1080p / 4K */}
            <div className="flex flex-col gap-1">
              <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300 px-0.5">
                {mobileCopy.videoQualityLabel}
              </span>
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
            </div>

            {(cameraSettings.lensMode === 'macro' || cameraStreamActive) ? (
              <div className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700">
                <span className="text-xs font-semibold text-slate-600 dark:text-slate-300 whitespace-nowrap">
                  {mobileCopy.cameraZoomLabel}
                </span>
                <input
                  type="range"
                  min={camZoomRange.min}
                  max={Math.max(8.0, camZoomRange.max)}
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
                <div
                  onClick={(e) =>
                    handleTapFocusRect(
                      e,
                      camStreamRef.current?.getVideoTracks()[0],
                      cssModalPreviewScale,
                      'modal',
                    )
                  }
                  className="relative overflow-hidden max-h-[300px] cursor-crosshair select-none"
                >
                  <video
                    ref={camVideoRef}
                    autoPlay
                    playsInline
                    muted
                    style={{
                      transform: `scale(${cssModalPreviewScale})`,
                      transformOrigin: 'center center',
                    }}
                    className={`w-full max-h-[300px] block transition-transform duration-150 ${
                      cameraSettings.lensMode === 'wide' || cameraSettings.lensMode === 'macro'
                        ? 'object-contain'
                        : 'object-cover'
                    }`}
                  />
                  {focusReticle ? (
                    <div
                      key={focusReticle.key}
                      style={{
                        left: `${focusReticle.xPct}%`,
                        top: `${focusReticle.yPct}%`,
                        transform: 'translate(-50%, -50%)',
                      }}
                      className={`pointer-events-none absolute z-20 w-16 h-16 rounded-lg border-2 transition-all duration-200 flex items-center justify-center ${
                        focusReticle.locked
                          ? 'border-emerald-400 scale-90 shadow-[0_0_14px_rgba(52,211,153,0.8)]'
                          : 'border-amber-400 scale-110 shadow-[0_0_14px_rgba(251,191,36,0.8)]'
                      }`}
                    >
                      <span
                        className={`w-2 h-2 rounded-full ${
                          focusReticle.locked ? 'bg-emerald-400' : 'bg-amber-400 animate-ping'
                        }`}
                      />
                    </div>
                  ) : null}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void triggerViewfinderFocus(
                        0.5,
                        0.5,
                        camStreamRef.current?.getVideoTracks()[0],
                        cssModalPreviewScale,
                        'modal',
                      );
                    }}
                    className="absolute bottom-2.5 start-2.5 z-10 px-2.5 py-1 rounded-lg bg-black/70 hover:bg-black/85 border border-white/20 text-white text-[11px] font-bold flex items-center gap-1"
                  >
                    <Crosshair className="w-3.5 h-3.5 text-amber-400" />
                    <span>{mobileCopy.focusCenterBtn}</span>
                  </button>
                  <div className="pointer-events-none absolute bottom-2.5 end-2.5 z-10 px-2 py-1 rounded-md bg-black/60 text-[10px] font-medium text-slate-200">
                    {mobileCopy.tapToFocusHint}
                  </div>
                </div>
                {camActiveLabel ? (
                  <div className="pointer-events-none absolute top-3 end-3 px-2 py-0.5 rounded-md bg-black/65 text-[10px] font-mono text-slate-200 max-w-[160px] truncate">
                    {camActiveLabel}
                  </div>
                ) : null}
                {isRecordingVideo ? (
                  <div className="pointer-events-none absolute top-3 start-3 px-2.5 py-1 rounded-lg bg-red-600 text-white font-mono text-xs font-bold flex items-center gap-1.5 tabular-nums">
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
                      {cameraModalIntent === 'camera' ? (
                        <button
                          type="button"
                          disabled={flashTriggering}
                          onClick={() => void handleCaptureQuickPhoto()}
                          className="min-h-[46px] px-4 py-2 rounded-xl bg-orange-600 hover:bg-orange-500 disabled:opacity-60 text-white font-bold text-xs sm:text-sm flex items-center gap-2 shadow-lg whitespace-nowrap"
                        >
                          <Camera className="w-4 h-4" />
                          <span>{t.media.captureSend}</span>
                        </button>
                      ) : null}
                      <button
                        type="button"
                        disabled={flashTriggering}
                        onClick={() => void handleStartQuickVideoRecording()}
                        className={`min-h-[46px] px-4 py-2 rounded-xl font-bold text-xs sm:text-sm flex items-center gap-2 shadow-lg whitespace-nowrap ${
                          cameraModalIntent === 'video'
                            ? 'bg-red-600 hover:bg-red-500 text-white'
                            : 'bg-slate-900 border border-white/25 text-white'
                        }`}
                      >
                        <Video className={`w-4 h-4 ${cameraModalIntent === 'video' ? 'text-white' : 'text-red-400'}`} />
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
