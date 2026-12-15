import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AudioSettings,
  CallCameraInfo,
  CallHistoryEntry,
  CameraSettings,
  ChannelMessage,
  IncomingCallInvite,
  IncomingTransferPreview,
  LensMode,
  PeerInfo,
  RadarPeer,
  TransportMode,
  TrustedContact,
} from '../types/intercom';
import { decryptPayload, encryptPayload } from '../utils/crypto';
import {
  attachRemoteAudioBoost,
  createVoxDetectorState,
  decodeMuLawToFloat32,
  encodeMuLawBuffer,
  getAudioContext,
  getPcmAudioDestination,
  playCallInviteRingtone,
  playPttStartCue,
  playRogerBeep,
  playSosAlertSound,
  preferHighQualityOpus,
  startSilentKeepAliveAudio,
  stepVoxDetector,
  stopSilentKeepAliveAudio,
  unlockAudioPlayback,
  type RemoteAudioBoostHandle,
} from '../utils/audioEngine';
import { getCustomServerUrl, resolveApiUrl, resolveWsUrl } from '../utils/serverUrl';
import { decodeCompactSignal, encodeCompactSignal } from '../utils/compactSdp';
import {
  deriveChannelTopic,
  ensureOnlineRelayConnected,
  ServerlessMqttSignaling,
} from '../utils/mqttSignaling';
import { normalizeChannelCodeInput, normalizePasscodeInput } from '../utils/normalizeInput';
import {
  arrayBufferToBase64,
  base64ToUint8Array,
  compressVideoFrameToDataUrl,
} from '../utils/imageCompress';
import {
  acquireHardwareLensStream,
  applyLiveLensConstraints,
  estimateVideoBrightness,
  setTrackTorch,
} from '../utils/cameraLens';

function shortTag(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return ((h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0'));
}

interface UseIntercomOptions {
  deviceName: string;
  avatarDataUrl?: string;
  authToken: string | null;
  audioSettings: AudioSettings;
  cameraSettings?: CameraSettings;
  onIncomingSos?: (senderName: string) => void;
}

interface PendingChunkBuffer {
  total: number;
  parts: string[];
  received: number;
}

interface LargeMediaTransferBuffer {
  transferId: string;
  senderId: string;
  senderName: string;
  senderAvatar?: string;
  targetPeerId?: string;
  kind: 'video' | 'photo' | 'audio' | 'file';
  mimeType: string;
  fileName: string;
  fileSize: number;
  caption?: string;
  thumbnailDataUrl?: string;
  totalChunks: number;
  parts: Array<Uint8Array<ArrayBuffer> | null>;
  receivedCount: number;
  transport: ChannelMessage['transport'];
  timestamp: number;
}

async function extractQuickMediaThumbnail(
  file: Blob,
  kind: 'video' | 'photo' | 'audio' | 'file',
): Promise<string | undefined> {
  if (kind !== 'video' && kind !== 'photo') return undefined;
  let objUrl = '';
  try {
    objUrl = URL.createObjectURL(file);
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;

    if (kind === 'photo') {
      const img = new Image();
      await new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(() => reject(new Error('timeout')), 1800);
        img.onload = () => {
          clearTimeout(timer);
          resolve();
        };
        img.onerror = () => {
          clearTimeout(timer);
          reject(new Error('img'));
        };
        img.src = objUrl;
      });
      const scale = Math.min(1, 180 / Math.max(img.width || 180, img.height || 180));
      canvas.width = Math.max(48, Math.round((img.width || 180) * scale));
      canvas.height = Math.max(48, Math.round((img.height || 180) * scale));
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', 0.6);
    }

    const vid = document.createElement('video');
    vid.muted = true;
    vid.playsInline = true;
    vid.preload = 'metadata';
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('timeout')), 2200);
      vid.onloadeddata = () => {
        clearTimeout(timer);
        resolve();
      };
      vid.onerror = () => {
        clearTimeout(timer);
        reject(new Error('vid'));
      };
      vid.src = objUrl;
    });
    const vw = vid.videoWidth || 320;
    const vh = vid.videoHeight || 240;
    const scale = Math.min(1, 200 / Math.max(vw, vh));
    canvas.width = Math.max(64, Math.round(vw * scale));
    canvas.height = Math.max(48, Math.round(vh * scale));
    ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.6);
  } catch {
    return undefined;
  } finally {
    if (objUrl) URL.revokeObjectURL(objUrl);
  }
}

interface SavedSession {
  channelCode: string;
  passcode: string;
  mode: TransportMode;
}

const SESSION_STORAGE_KEY = 'wavelink_active_session';
const RADAR_ID_STORAGE_KEY = 'wavelink_radar_id';
const TRUSTED_CONTACTS_KEY = 'wavelink_trusted_contacts';
const HISTORY_STORAGE_KEY = 'wavelink_history';

const STUN_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:global.stun.twilio.com:3478' },
  { urls: 'stun:stun.stunprotocol.org:3478' },
];

const DATA_CHUNK_SIZE = 10_000;
const RELAY_SINGLE_FRAME_MAX = 14_000;
const LARGE_MEDIA_CHUNK_BYTES = 32 * 1024; // 32KB binary slice safe for WebRTC & Express WS

function isNativeCapacitorOrigin(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.location.protocol === 'capacitor:') return true;
  if (window.location.hostname === 'localhost' && !window.location.port) return true;
  if (Boolean((window as unknown as { WaveLinkNative?: unknown }).WaveLinkNative)) return true;
  return false;
}

function getNativeBridge() {
  return (
    window as unknown as {
      WaveLinkNative?: {
        startBackgroundService?: (channel: string) => void;
        stopBackgroundService?: () => void;
        openWifiSettings?: () => void;
        broadcastLanRadar?: (json: string) => void;
        scanLanRadar?: (json: string) => void;
        getLanStatusJson?: () => string;
        showCallNotification?: (callerName: string, channelCode: string) => void;
        showCallNotificationWithStyle?: (callerName: string, channelCode: string, alertStyle: string) => void;
      };
    }
  ).WaveLinkNative;
}

function getOrCreateRadarId(): string {
  try {
    const existing = localStorage.getItem(RADAR_ID_STORAGE_KEY);
    if (existing && existing.length >= 6) return existing;
    const created = `wl-${Math.random().toString(36).slice(2, 8)}${Date.now().toString(36).slice(-4)}`;
    localStorage.setItem(RADAR_ID_STORAGE_KEY, created);
    return created;
  } catch {
    return `wl-${Math.random().toString(36).slice(2, 10)}`;
  }
}

function loadTrustedContacts(): TrustedContact[] {
  try {
    const raw = localStorage.getItem(TRUSTED_CONTACTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as TrustedContact[]) : [];
  } catch {
    return [];
  }
}

function saveTrustedContacts(list: TrustedContact[]): void {
  try {
    localStorage.setItem(TRUSTED_CONTACTS_KEY, JSON.stringify(list.slice(0, 40)));
  } catch {
    // ignore storage quota
  }
}

function loadHistory(): CallHistoryEntry[] {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as CallHistoryEntry[]) : [];
  } catch {
    return [];
  }
}

function saveHistory(list: CallHistoryEntry[]): void {
  try {
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(list.slice(0, 80)));
  } catch {
    // ignore storage quota
  }
}

export function useIntercom({
  deviceName,
  avatarDataUrl,
  authToken,
  audioSettings,
  cameraSettings,
  onIncomingSos,
}: UseIntercomOptions) {
  const [myRadarId] = useState<string>(() => getOrCreateRadarId());
  const [mode, setMode] = useState<TransportMode>('internet');
  const [connectionState, setConnectionState] = useState<'disconnected' | 'connecting' | 'connected'>('disconnected');
  const [channelCode, setChannelCode] = useState<string>('TOWER-01');
  const [passcode, setPasscode] = useState<string>('');
  const [myPeerId, setMyPeerId] = useState<string | null>(null);
  const [peers, setPeers] = useState<PeerInfo[]>([]);
  const [messages, setMessages] = useState<ChannelMessage[]>([]);
  const [rttMs, setRttMs] = useState<number | null>(null);
  const [isTalking, setIsTalking] = useState<boolean>(false);
  const [micError, setMicError] = useState<string | null>(null);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [spectrum, setSpectrum] = useState<number[]>(new Array(16).fill(4));
  const [receivingFrom, setReceivingFrom] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [incomingTransfers, setIncomingTransfers] = useState<IncomingTransferPreview[]>([]);

  // Live Radar, Trusted Contacts & Call Requests
  const [radarPeers, setRadarPeers] = useState<RadarPeer[]>([]);
  const [trustedContacts, setTrustedContacts] = useState<TrustedContact[]>(() => loadTrustedContacts());
  const [incomingCallInvite, setIncomingCallInvite] = useState<IncomingCallInvite | null>(null);

  // Live Call Duration & Session History
  const [sessionElapsedSec, setSessionElapsedSec] = useState<number>(0);
  const [sessionMaxPeers, setSessionMaxPeers] = useState<number>(1);
  const [historyEntries, setHistoryEntries] = useState<CallHistoryEntry[]>(() => loadHistory());

  // Live Video Call state
  const [isVideoCallActive, setIsVideoCallActive] = useState<boolean>(false);
  const [callFacingMode, setCallFacingMode] = useState<'environment' | 'user'>('user');
  const [localVideoStream, setLocalVideoStream] = useState<MediaStream | null>(null);
  const [remoteVideoStreams, setRemoteVideoStreams] = useState<Record<string, MediaStream>>({});
  const [remoteVideoFrames, setRemoteVideoFrames] = useState<Record<string, string>>({});
  const [callCameraInfo, setCallCameraInfo] = useState<CallCameraInfo | null>(null);

  // Offline Zero-Internet Hotspot QR Direct state
  const [offlineRole, setOfflineRole] = useState<'none' | 'host' | 'guest'>('none');
  const [offlineOfferCode, setOfflineOfferCode] = useState<string>('');
  const [offlineAnswerCode, setOfflineAnswerCode] = useState<string>('');
  const [offlineConnected, setOfflineConnected] = useState<boolean>(false);
  const [offlineGenerating, setOfflineGenerating] = useState<boolean>(false);

  const connectionSeqRef = useRef<number>(0);
  const shouldStayConnectedRef = useRef<boolean>(false);
  const reconnectTimerRef = useRef<number | null>(null);
  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const mqttRef = useRef<ServerlessMqttSignaling | null>(null);
  const radarWsRef = useRef<WebSocket | null>(null);
  const radarMqttRef = useRef<ServerlessMqttSignaling | null>(null);
  const inboxMqttRef = useRef<ServerlessMqttSignaling | null>(null);
  const radarMapRef = useRef<Map<string, RadarPeer>>(new Map());
  const lanHotspotActiveRef = useRef<boolean>(false);
  const lanSeenRoomsRef = useRef<Map<string, { passTag: string; seenAt: number }>>(new Map());

  const peerLastSeenRef = useRef<Map<string, number>>(new Map());
  const myPeerIdRef = useRef<string | null>(null);
  const channelRef = useRef<{ code: string; pass: string; mode: TransportMode }>({
    code: 'TOWER-01',
    pass: '',
    mode: 'internet',
  });
  const deviceNameRef = useRef<string>(deviceName);
  const avatarRef = useRef<string | undefined>(avatarDataUrl);
  const audioSettingsRef = useRef<AudioSettings>(audioSettings);
  const cameraSettingsRef = useRef<CameraSettings | undefined>(cameraSettings);
  const isTalkingRef = useRef<boolean>(false);

  // Active session tracking for Call History & Duration
  const activeSessionIdRef = useRef<string | null>(null);
  const activeSessionStartRef = useRef<number | null>(null);
  const activeSessionHadVideoRef = useRef<boolean>(false);
  const activeParticipantsMapRef = useRef<Map<string, { name: string; avatarDataUrl?: string }>>(new Map());

  const localStreamRef = useRef<MediaStream | null>(null);
  const localVideoStreamRef = useRef<MediaStream | null>(null);
  const videoFallbackTimerRef = useRef<number | null>(null);
  const videoFallbackElRef = useRef<HTMLVideoElement | null>(null);
  const callCameraLockRef = useRef<Promise<void>>(Promise.resolve());
  const skipNextLiveSwitchRef = useRef<boolean>(false);

  const peerConnectionsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const dataChannelsRef = useRef<Map<string, RTCDataChannel>>(new Map());
  const pendingIceRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const peerSourceRef = useRef<Map<string, 'ws' | 'mqtt' | 'lan'>>(new Map());
  const seenSignalIdsRef = useRef<Set<string>>(new Set());
  const remoteAudiosRef = useRef<Map<string, HTMLAudioElement>>(new Map());
  const remoteAudioHostRef = useRef<HTMLDivElement | null>(null);
  const remoteBoostersRef = useRef<Map<string, RemoteAudioBoostHandle>>(new Map());
  const chunkBuffersRef = useRef<Map<string, PendingChunkBuffer>>(new Map());
  const largeMediaBuffersRef = useRef<Map<string, LargeMediaTransferBuffer>>(new Map());
  const activeUploadCancelRef = useRef<{ id: string; cancelled: boolean } | null>(null);
  const previewExpiryTimersRef = useRef<Map<string, number>>(new Map());

  const offlinePcRef = useRef<RTCPeerConnection | null>(null);
  const offlineDcRef = useRef<RTCDataChannel | null>(null);

  const pcmProcessorRef = useRef<ScriptProcessorNode | null>(null);
  const pcmSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const pcmAccumRef = useRef<number[]>([]);
  const nextPcmPlayTimeRef = useRef<number>(0);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const spectrumRafRef = useRef<number | null>(null);
  const pingIntervalRef = useRef<number | null>(null);
  const talkingPeersRef = useRef<Map<string, string>>(new Map());
  const micPromiseRef = useRef<Promise<MediaStream | null> | null>(null);
  const talkWantRef = useRef<boolean>(false);
  const manualPttHeldRef = useRef<boolean>(false);
  const voxMonitorTrackRef = useRef<MediaStreamTrack | null>(null);
  const voxSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const voxAnalyserRef = useRef<AnalyserNode | null>(null);
  const voxLoopTimerRef = useRef<number | null>(null);
  const voxStateRef = useRef(createVoxDetectorState());

  const rememberSignalId = useCallback((id: string): boolean => {
    if (!id) return true;
    const set = seenSignalIdsRef.current;
    if (set.has(id)) return false;
    set.add(id);
    if (set.size > 400) {
      const oldest = set.values().next().value;
      if (oldest) set.delete(oldest);
    }
    return true;
  }, []);

  // Unlock browser AudioContext & retry paused remote <audio> playback on any user gesture
  useEffect(() => {
    const resumePlayback = () => {
      unlockAudioPlayback();
      for (const audioEl of remoteAudiosRef.current.values()) {
        if (audioEl.srcObject && audioEl.paused) {
          void audioEl.play().catch(() => {});
        }
      }
    };
    window.addEventListener('pointerdown', resumePlayback, { passive: true });
    window.addEventListener('touchstart', resumePlayback, { passive: true });
    window.addEventListener('keydown', resumePlayback, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', resumePlayback);
      window.removeEventListener('touchstart', resumePlayback);
      window.removeEventListener('keydown', resumePlayback);
      if (remoteAudioHostRef.current) {
        remoteAudioHostRef.current.remove();
        remoteAudioHostRef.current = null;
      }
    };
  }, []);

  const upsertTrustedContact = useCallback(
    (entry: {
      radarId?: string;
      deviceName: string;
      avatarDataUrl?: string;
      channelCode: string;
      passcode: string;
      mode: TransportMode;
    }) => {
      if (!entry.channelCode || !entry.passcode) return;
      const key = entry.radarId || `${entry.channelCode}::${entry.deviceName.trim().toLowerCase()}`;
      setTrustedContacts((prev) => {
        const filtered = prev.filter(
          (c) =>
            c.id !== key &&
            !(c.channelCode === entry.channelCode && c.deviceName.toLowerCase() === entry.deviceName.toLowerCase()),
        );
        const updated: TrustedContact[] = [
          {
            id: key,
            radarId: entry.radarId,
            deviceName: entry.deviceName,
            avatarDataUrl: entry.avatarDataUrl,
            channelCode: entry.channelCode,
            passcode: entry.passcode,
            mode: entry.mode,
            lastConnectedAt: Date.now(),
          },
          ...filtered,
        ].slice(0, 40);
        saveTrustedContacts(updated);
        return updated;
      });
    },
    [],
  );

  const removeTrustedContact = useCallback((id: string) => {
    setTrustedContacts((prev) => {
      const next = prev.filter((c) => c.id !== id);
      saveTrustedContacts(next);
      return next;
    });
  }, []);

  const commitActiveSessionToHistory = useCallback((endNow = true) => {
    const sid = activeSessionIdRef.current;
    const startedAt = activeSessionStartRef.current;
    if (!sid || !startedAt) return;
    const endedAt = Date.now();
    const durationSec = Math.max(1, Math.round((endedAt - startedAt) / 1000));
    const participants = Array.from(activeParticipantsMapRef.current.values());
    const maxTotalParticipants = Math.max(1 + participants.length, 1);
    const entry: CallHistoryEntry = {
      id: sid,
      channelCode: channelRef.current.code || 'HOTSPOT-QR',
      mode: channelRef.current.mode,
      participants:
        participants.length > 0
          ? participants
          : [{ name: channelRef.current.code || 'Channel' }],
      maxTotalParticipants,
      sessionType: maxTotalParticipants >= 3 ? 'group' : 'one-to-one',
      startedAt,
      endedAt,
      durationSec,
      hadVideo: activeSessionHadVideoRef.current,
    };
    setHistoryEntries((prev) => {
      const next = [entry, ...prev.filter((h) => h.id !== sid)].slice(0, 80);
      saveHistory(next);
      return next;
    });
    if (endNow) {
      activeSessionIdRef.current = null;
      activeSessionStartRef.current = null;
      activeSessionHadVideoRef.current = false;
      activeParticipantsMapRef.current.clear();
      setSessionElapsedSec(0);
      setSessionMaxPeers(1);
    }
  }, []);

  const clearHistory = useCallback(() => {
    setHistoryEntries([]);
    saveHistory([]);
  }, []);

  const mergeRadarPeer = useCallback((peer: RadarPeer) => {
    if (!peer.radarId || peer.radarId === myRadarId) return;
    const existing = radarMapRef.current.get(peer.radarId);
    radarMapRef.current.set(peer.radarId, {
      ...peer,
      avatarDataUrl: peer.avatarDataUrl || existing?.avatarDataUrl,
      online: true,
      lastSeen: Date.now(),
    });
    setRadarPeers(Array.from(radarMapRef.current.values()));
  }, [myRadarId]);

  const handleIncomingRing = useCallback((ring: {
    id?: string;
    fromRadarId?: string;
    fromName?: string;
    fromAvatar?: string;
    channelCode?: string;
    passcode?: string;
    mode?: TransportMode;
  }) => {
    if (!ring.fromRadarId || ring.fromRadarId === myRadarId || !ring.channelCode) return;
    const ringKey = ring.id || `${ring.fromRadarId}:${ring.channelCode}`;
    if (!rememberSignalId(`ring:${ringKey}`)) return;
    const cachedRadarPeer = radarMapRef.current.get(ring.fromRadarId);
    const invite: IncomingCallInvite = {
      id: ringKey,
      fromRadarId: ring.fromRadarId,
      fromName: ring.fromName || cachedRadarPeer?.deviceName || 'Partner',
      fromAvatar: ring.fromAvatar || cachedRadarPeer?.avatarDataUrl,
      channelCode: ring.channelCode,
      passcode: ring.passcode,
      mode: ring.mode === 'hotspot' ? 'hotspot' : 'internet',
      receivedAt: Date.now(),
    };
    setIncomingCallInvite(invite);

    const {
      callAlertTone = 'gentle',
      callAlertVolume = 0.35,
      callAlertVibrate = true,
    } = audioSettingsRef.current;

    playCallInviteRingtone(callAlertTone, callAlertVolume);
    try {
      if (callAlertVibrate && callAlertTone !== 'silent') {
        navigator.vibrate?.(callAlertTone === 'classic' ? [180, 90, 180] : [75]);
      }
      const nativeBridge = getNativeBridge();
      if (nativeBridge?.showCallNotificationWithStyle) {
        nativeBridge.showCallNotificationWithStyle(invite.fromName, invite.channelCode, callAlertTone);
      } else {
        nativeBridge?.showCallNotification?.(invite.fromName, invite.channelCode);
      }

      if ('Notification' in window && Notification.permission === 'granted') {
        const title = `WaveLink · ${invite.fromName}`;
        const options: NotificationOptions = {
          body: invite.channelCode,
          icon: invite.fromAvatar || '/pwa-192x192.png',
          tag: `ring-${invite.fromRadarId}`,
          silent: callAlertTone === 'silent',
        };
        if (document.visibilityState !== 'visible' && 'serviceWorker' in navigator) {
          void navigator.serviceWorker.ready
            .then((reg) => reg.showNotification(title, options))
            .catch(() => {
              new Notification(title, options);
            });
        } else {
          new Notification(title, options);
        }
      }
    } catch {
      // ignore notification errors
    }
  }, [myRadarId, rememberSignalId]);

  const publishMqttEnvelope = useCallback(
    async (inner: Record<string, unknown>, options?: { fastOnly?: boolean }) => {
      const mqtt = mqttRef.current;
      const pid = myPeerIdRef.current;
      if (!mqtt || !pid) return;
      const { code, pass } = channelRef.current;
      const isHello = inner.type === 'presence:hello';
      const isLightRealtime =
        inner.type === 'media:chunk' ||
        inner.type === 'audio:pcm' ||
        inner.type === 'video:frame' ||
        inner.type === 'rtt:self';
      const compactAvatar =
        isHello && avatarRef.current && avatarRef.current.length <= 16_000
          ? avatarRef.current
          : undefined;
      const enc = await encryptPayload(
        code,
        pass,
        JSON.stringify({
          ...inner,
          fromPeerId: pid,
          ...(isLightRealtime
            ? {}
            : {
                fromRadarId: myRadarId,
                deviceName: deviceNameRef.current,
                ...(compactAvatar ? { avatarDataUrl: compactAvatar } : {}),
              }),
        }),
      );
      mqtt.publish(JSON.stringify({ from: pid, iv: enc.iv, ciphertext: enc.ciphertext }), options);
    },
    [myRadarId],
  );

  const publishLanRoomEnvelope = useCallback(
    async (inner: Record<string, unknown>) => {
      const bridge = getNativeBridge();
      const pid = myPeerIdRef.current;
      if (!bridge?.broadcastLanRadar || !pid) return;
      const { code, pass } = channelRef.current;
      if (!code || !pass) return;
      const isHello = inner.type === 'presence:hello';
      const isMediaChunk = inner.type === 'media:chunk' || inner.type === 'audio:pcm' || inner.type === 'video:frame';
      const enc = await encryptPayload(
        code,
        pass,
        JSON.stringify({
          ...inner,
          fromPeerId: pid,
          ...(isMediaChunk
            ? {}
            : {
                fromRadarId: myRadarId,
                deviceName: deviceNameRef.current,
                ...(isHello && avatarRef.current ? { avatarDataUrl: avatarRef.current } : {}),
              }),
        }),
      );
      bridge.broadcastLanRadar(
        JSON.stringify({
          type: 'LAN_ROOM',
          roomTag: shortTag(`R:${code}`),
          passTag: shortTag(`P:${code}:${pass}`),
          from: pid,
          iv: enc.iv,
          ciphertext: enc.ciphertext,
        }),
      );
    },
    [myRadarId],
  );

  const shouldMirrorToMqtt = useCallback((msg: Record<string, unknown>): boolean => {
    if (!mqttRef.current) return false;
    if (wsRef.current?.readyState !== WebSocket.OPEN) return true;
    const targetPeerId = typeof msg.targetPeerId === 'string' ? msg.targetPeerId : '';
    if (targetPeerId) {
      return peerSourceRef.current.get(targetPeerId) === 'mqtt';
    }
    if (peerSourceRef.current.size === 0) return true;
    for (const src of peerSourceRef.current.values()) {
      if (src === 'mqtt') return true;
    }
    return false;
  }, []);

  const sendSignal = useCallback(
    (msg: Record<string, unknown>, options?: { fastOnly?: boolean }) => {
      const wsOpen = wsRef.current?.readyState === WebSocket.OPEN;
      if (wsOpen && wsRef.current) {
        wsRef.current.send(JSON.stringify(msg));
      }
      if (lanHotspotActiveRef.current) {
        void publishLanRoomEnvelope(msg);
      }
      if (shouldMirrorToMqtt(msg)) {
        void publishMqttEnvelope(msg, options);
      }
    },
    [publishLanRoomEnvelope, publishMqttEnvelope, shouldMirrorToMqtt],
  );

  const sendSignalAsync = useCallback(
    async (msg: Record<string, unknown>) => {
      const wsOpen = wsRef.current?.readyState === WebSocket.OPEN;
      if (wsOpen && wsRef.current) {
        while (wsRef.current && wsRef.current.bufferedAmount > 512 * 1024) {
          await new Promise((r) => setTimeout(r, 25));
        }
        if (wsRef.current?.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify(msg));
        }
      }
      if (lanHotspotActiveRef.current) {
        await publishLanRoomEnvelope(msg);
      }
      if (shouldMirrorToMqtt(msg)) {
        await publishMqttEnvelope(msg);
      }
    },
    [publishLanRoomEnvelope, publishMqttEnvelope, shouldMirrorToMqtt],
  );

  useEffect(() => {
    deviceNameRef.current = deviceName;
    avatarRef.current = avatarDataUrl;
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({ type: 'peer:update', deviceName, avatarDataUrl, mode }),
      );
    } else if (mqttRef.current) {
      void publishMqttEnvelope({ type: 'presence:ping', mode });
    }
    if (radarWsRef.current?.readyState === WebSocket.OPEN) {
      radarWsRef.current.send(
        JSON.stringify({
          type: 'radar:update',
          deviceName,
          avatarDataUrl,
          mode,
          channelHint: channelCode,
        }),
      );
    }
    const compactAvatar =
      avatarDataUrl && avatarDataUrl.length <= 18_000 ? avatarDataUrl : undefined;
    if (radarMqttRef.current) {
      radarMqttRef.current.publish(
        JSON.stringify({
          type: 'PRESENCE',
          radarId: myRadarId,
          deviceName,
          ...(compactAvatar ? { avatarDataUrl: compactAvatar } : {}),
          mode,
          channelHint: channelCode,
          wantReply: false,
          t: Date.now(),
        }),
      );
    }
  }, [avatarDataUrl, channelCode, deviceName, mode, myRadarId, publishMqttEnvelope]);

  useEffect(() => {
    audioSettingsRef.current = audioSettings;
    if (localStreamRef.current) {
      for (const track of localStreamRef.current.getAudioTracks()) {
        track.enabled = isTalkingRef.current || audioSettings.openMic;
      }
    }
    const clampedElVol = Math.min(1, Math.max(0.1, audioSettings.speakerGain));
    for (const audioEl of remoteAudiosRef.current.values()) {
      audioEl.volume = clampedElVol;
    }
    for (const booster of remoteBoostersRef.current.values()) {
      booster.updateGain(audioSettings.speakerGain);
    }
  }, [audioSettings]);

  useEffect(() => {
    cameraSettingsRef.current = cameraSettings;
  }, [cameraSettings]);

  // Live Call Duration Timer + History Snapshot & Peer Auto-Save
  useEffect(() => {
    const isLinkReady = connectionState === 'connected' || offlineConnected;
    if (!isLinkReady) return;

    if (!activeSessionIdRef.current) {
      activeSessionIdRef.current = `sess-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      activeSessionStartRef.current = Date.now();
      activeSessionHadVideoRef.current = isVideoCallActive;
    }

    const timer = window.setInterval(() => {
      if (activeSessionStartRef.current) {
        const secs = Math.max(0, Math.floor((Date.now() - activeSessionStartRef.current) / 1000));
        setSessionElapsedSec(secs);
        if (secs > 0 && secs % 15 === 0) {
          commitActiveSessionToHistory(false);
        }
      }
    }, 1000);

    return () => clearInterval(timer);
  }, [commitActiveSessionToHistory, connectionState, isVideoCallActive, offlineConnected]);

  // Record participants + auto-save to Trusted Contacts for 1-Tap passwordless reconnect
  useEffect(() => {
    const isLinkReady = connectionState === 'connected' || offlineConnected;
    if (!isLinkReady) return;

    if (isVideoCallActive || Object.keys(remoteVideoStreams).length > 0) {
      activeSessionHadVideoRef.current = true;
    }

    for (const p of peers) {
      activeParticipantsMapRef.current.set(p.peerId, {
        name: p.deviceName,
        avatarDataUrl: p.avatarDataUrl,
      });
      if (channelRef.current.code && channelRef.current.pass) {
        upsertTrustedContact({
          deviceName: p.deviceName,
          avatarDataUrl: p.avatarDataUrl,
          channelCode: channelRef.current.code,
          passcode: channelRef.current.pass,
          mode: channelRef.current.mode,
        });
      }
    }
    if (offlineConnected && activeParticipantsMapRef.current.size === 0) {
      activeParticipantsMapRef.current.set('offline-peer', { name: 'Wi-Fi Hotspot Peer' });
    }
    setSessionMaxPeers((prev) => Math.max(prev, 1 + activeParticipantsMapRef.current.size));
  }, [connectionState, isVideoCallActive, offlineConnected, peers, remoteVideoStreams, upsertTrustedContact]);

  // Real-time Radar Presence + LAN UDP Bridge + Call Invite Ring Listener
  useEffect(() => {
    const win = window as unknown as {
      __wavelinkOnLanRadarPacket?: (rawJson: string) => void;
    };

    win.__wavelinkOnLanRadarPacket = (rawJson: string) => {
      try {
        const pkt = JSON.parse(rawJson) as Record<string, unknown>;
        if (pkt.type === 'PRESENCE' && typeof pkt.radarId === 'string') {
          mergeRadarPeer({
            radarId: pkt.radarId,
            deviceName: String(pkt.deviceName || 'LAN Device'),
            avatarDataUrl: typeof pkt.avatarDataUrl === 'string' ? pkt.avatarDataUrl : undefined,
            mode: 'hotspot',
            source: 'lan-udp',
            channelHint: typeof pkt.channelHint === 'string' ? pkt.channelHint : undefined,
            online: true,
            lastSeen: Date.now(),
          });
        } else if (pkt.type === 'RING' && (!pkt.targetRadarId || pkt.targetRadarId === myRadarId)) {
          handleIncomingRing({
            id: typeof pkt.id === 'string' ? pkt.id : undefined,
            fromRadarId: typeof pkt.fromRadarId === 'string' ? pkt.fromRadarId : undefined,
            fromName: typeof pkt.fromName === 'string' ? pkt.fromName : undefined,
            fromAvatar: typeof pkt.fromAvatar === 'string' ? pkt.fromAvatar : undefined,
            channelCode: typeof pkt.channelCode === 'string' ? pkt.channelCode : undefined,
            passcode: typeof pkt.passcode === 'string' ? pkt.passcode : undefined,
            mode: 'hotspot',
          });
        } else if (
          pkt.type === 'LAN_ROOM' &&
          typeof pkt.roomTag === 'string' &&
          typeof pkt.passTag === 'string'
        ) {
          lanSeenRoomsRef.current.set(pkt.roomTag, {
            passTag: pkt.passTag,
            seenAt: Date.now(),
          });
          if (lanHotspotActiveRef.current && lanRoomMessageHandlerRef.current) {
            void lanRoomMessageHandlerRef.current(pkt);
          }
        }
      } catch {
        // ignore malformed LAN packet
      }
    };

    const hasCustomServer = Boolean(getCustomServerUrl());
    const useServerRadar = !isNativeCapacitorOrigin() || hasCustomServer;

    if (useServerRadar) {
      const wsUrl = resolveWsUrl(
        `/ws?radar=1&id=${encodeURIComponent(myRadarId)}&name=${encodeURIComponent(deviceNameRef.current)}&mode=${mode}`,
      );
      const rws = new WebSocket(wsUrl);
      radarWsRef.current = rws;

      rws.onopen = () => {
        rws.send(
          JSON.stringify({
            type: 'radar:update',
            deviceName: deviceNameRef.current,
            avatarDataUrl: avatarRef.current,
            mode,
            channelHint: channelRef.current.code,
          }),
        );
      };

      rws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
          if (msg.type === 'radar:peers' && Array.isArray(msg.peers)) {
            const now = Date.now();
            const previousAvatars = new Map<string, string>();
            for (const [k, v] of radarMapRef.current.entries()) {
              if (v.avatarDataUrl) previousAvatars.set(k, v.avatarDataUrl);
              if (v.source === 'ws-radar') radarMapRef.current.delete(k);
            }
            for (const rawPeer of msg.peers as RadarPeer[]) {
              if (rawPeer.radarId && rawPeer.radarId !== myRadarId) {
                const existing = radarMapRef.current.get(rawPeer.radarId);
                radarMapRef.current.set(rawPeer.radarId, {
                  ...rawPeer,
                  avatarDataUrl: rawPeer.avatarDataUrl || existing?.avatarDataUrl || previousAvatars.get(rawPeer.radarId),
                  source: 'ws-radar',
                  online: true,
                  lastSeen: now,
                });
              }
            }
            setRadarPeers(Array.from(radarMapRef.current.values()));
          } else if (msg.type === 'radar:ring') {
            handleIncomingRing(msg as unknown as Parameters<typeof handleIncomingRing>[0]);
          }
        } catch {
          // ignore
        }
      };

      rws.onerror = () => {
        // fallback cleanly
      };
    }

    const getCompactRadarAvatar = (): string | undefined => {
      const av = avatarRef.current;
      return av && av.length <= 18_000 ? av : undefined;
    };

    if (!hasCustomServer) {
      const lastPingBackRef = new Map<string, number>();
      // Global Radar topic + Personal Call Inbox topic over Multi-Broker WSS MQTT (cross-connects APK + Web/PWA browsers globally)
      const radarMqtt = new ServerlessMqttSignaling({
        topic: 'wavelink/v2/global-radar',
        clientId: `wlr-${myRadarId.slice(0, 12)}`,
        onConnected: () => {
          const av = getCompactRadarAvatar();
          radarMqtt.publish(
            JSON.stringify({
              type: 'PRESENCE',
              radarId: myRadarId,
              deviceName: deviceNameRef.current,
              ...(av ? { avatarDataUrl: av } : {}),
              mode,
              channelHint: channelRef.current.code,
              wantReply: true,
              t: Date.now(),
            }),
          );
        },
        onMessage: (raw) => {
          try {
            const p = JSON.parse(raw) as Record<string, unknown>;
            if (p.type === 'PRESENCE' && typeof p.radarId === 'string' && p.radarId !== myRadarId) {
              const existing = radarMapRef.current.get(p.radarId);
              const wasUnknownOrStale = !existing || Date.now() - existing.lastSeen > 8000;
              mergeRadarPeer({
                radarId: p.radarId,
                deviceName: String(p.deviceName || 'WaveLink Unit'),
                avatarDataUrl: typeof p.avatarDataUrl === 'string' ? p.avatarDataUrl : undefined,
                mode: p.mode === 'hotspot' ? 'hotspot' : 'internet',
                source: 'mqtt-radar',
                channelHint: typeof p.channelHint === 'string' ? p.channelHint : undefined,
                online: true,
                lastSeen: Date.now(),
              });
              const now = Date.now();
              const lastReply = lastPingBackRef.get(p.radarId) ?? 0;
              if ((p.wantReply === true || wasUnknownOrStale) && now - lastReply > 1500) {
                lastPingBackRef.set(p.radarId, now);
                const av = getCompactRadarAvatar();
                radarMqtt.publish(
                  JSON.stringify({
                    type: 'PRESENCE',
                    radarId: myRadarId,
                    deviceName: deviceNameRef.current,
                    ...(av ? { avatarDataUrl: av } : {}),
                    mode,
                    channelHint: channelRef.current.code,
                    wantReply: false,
                    t: now,
                  }),
                );
              }
            }
          } catch {
            // ignore
          }
        },
        onError: () => {},
      });
      radarMqttRef.current = radarMqtt;
      radarMqtt.connect();

      const inboxMqtt = new ServerlessMqttSignaling({
        topic: `wavelink/v2/inbox/${myRadarId}`,
        clientId: `wli-${myRadarId.slice(0, 12)}`,
        onConnected: () => {},
        onMessage: (raw) => {
          try {
            const ring = JSON.parse(raw) as Record<string, unknown>;
            if (ring.type === 'RING') {
              handleIncomingRing(ring as unknown as Parameters<typeof handleIncomingRing>[0]);
            }
          } catch {
            // ignore
          }
        },
        onError: () => {},
      });
      inboxMqttRef.current = inboxMqtt;
      inboxMqtt.connect();
    }

    let heartbeatCount = 0;
    const emitPresenceScan = (activeSweep: boolean) => {
      const includeAvatar = activeSweep || heartbeatCount % 4 === 0;
      const av = includeAvatar ? getCompactRadarAvatar() : undefined;
      const payload = JSON.stringify({
        type: 'PRESENCE',
        radarId: myRadarId,
        deviceName: deviceNameRef.current,
        ...(av ? { avatarDataUrl: av } : {}),
        mode,
        channelHint: channelRef.current.code,
        wantReply: activeSweep,
        t: Date.now(),
      });
      try {
        if (activeSweep && getNativeBridge()?.scanLanRadar) {
          getNativeBridge()?.scanLanRadar?.(payload);
        } else {
          getNativeBridge()?.broadcastLanRadar?.(payload);
        }
      } catch {
        // non-native
      }
      radarMqttRef.current?.publish(payload);
    };

    // Immediate sweep on mount / mode switch so Radar discovers online & Hotspot/LAN peers right away
    emitPresenceScan(true);

    const heartbeat = window.setInterval(() => {
      heartbeatCount += 1;
      emitPresenceScan(false);

      // Prune peers unseen for > 35s
      const cutoff = Date.now() - 35_000;
      let changed = false;
      for (const [k, v] of radarMapRef.current.entries()) {
        if (v.lastSeen < cutoff && v.source !== 'ws-radar') {
          radarMapRef.current.delete(k);
          changed = true;
        }
      }
      if (changed) setRadarPeers(Array.from(radarMapRef.current.values()));
    }, 3500);

    return () => {
      clearInterval(heartbeat);
      delete win.__wavelinkOnLanRadarPacket;
      radarWsRef.current?.close();
      radarWsRef.current = null;
      radarMqttRef.current?.close();
      radarMqttRef.current = null;
      inboxMqttRef.current?.close();
      inboxMqttRef.current = null;
    };
  }, [handleIncomingRing, mergeRadarPeer, mode, myRadarId]);

  const rescanRadar = useCallback(() => {
    ensureOnlineRelayConnected();
    if ('Notification' in window && Notification.permission === 'default') {
      void Notification.requestPermission().catch(() => {});
    }
    const av = avatarRef.current && avatarRef.current.length <= 18_000 ? avatarRef.current : undefined;
    const payload = JSON.stringify({
      type: 'PRESENCE',
      radarId: myRadarId,
      deviceName: deviceNameRef.current,
      ...(av ? { avatarDataUrl: av } : {}),
      mode,
      channelHint: channelRef.current.code,
      wantReply: true,
      t: Date.now(),
    });
    try {
      if (getNativeBridge()?.scanLanRadar) {
        getNativeBridge()?.scanLanRadar?.(payload);
      } else {
        getNativeBridge()?.broadcastLanRadar?.(payload);
      }
    } catch {
      // non-native
    }
    radarMqttRef.current?.publish(payload);
    window.setTimeout(() => {
      radarMqttRef.current?.publish(
        JSON.stringify({
          type: 'PRESENCE',
          radarId: myRadarId,
          deviceName: deviceNameRef.current,
          ...(av ? { avatarDataUrl: av } : {}),
          mode,
          channelHint: channelRef.current.code,
          wantReply: true,
          t: Date.now(),
        }),
      );
    }, 650);
    if (radarWsRef.current?.readyState === WebSocket.OPEN) {
      radarWsRef.current.send(
        JSON.stringify({
          type: 'radar:update',
          deviceName: deviceNameRef.current,
          avatarDataUrl: avatarRef.current,
          mode,
          channelHint: channelRef.current.code,
        }),
      );
    }
  }, [mode, myRadarId]);

  const sendCallRequest = useCallback(
    async (target: {
      radarId?: string;
      deviceName: string;
      channelCode?: string;
      passcode?: string;
      mode?: TransportMode;
    }) => {
      const targetChannel = target.channelCode || channelRef.current.code || 'TOWER-01';
      const targetPass = target.passcode || '';
      const targetMode = target.mode || mode;
      if ('Notification' in window && Notification.permission === 'default') {
        void Notification.requestPermission().catch(() => {});
      }

      const ringId = `ring-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const av = avatarRef.current && avatarRef.current.length <= 18_000 ? avatarRef.current : undefined;

      // 1. Broadcast over Android LAN UDP if native
      try {
        getNativeBridge()?.broadcastLanRadar?.(
          JSON.stringify({
            type: 'RING',
            id: ringId,
            targetRadarId: target.radarId,
            fromRadarId: myRadarId,
            fromName: deviceNameRef.current,
            ...(av ? { fromAvatar: av } : {}),
            channelCode: targetChannel,
            passcode: targetPass || undefined,
            mode: targetMode,
          }),
        );
      } catch {
        // ignore
      }

      // 2. Relay via Radar WS
      if (target.radarId && radarWsRef.current?.readyState === WebSocket.OPEN) {
        radarWsRef.current.send(
          JSON.stringify({
            type: 'radar:ring',
            id: ringId,
            targetRadarId: target.radarId,
            channelCode: targetChannel,
            passcode: targetPass || undefined,
            mode: targetMode,
          }),
        );
      }

      // 3. Always publish to target's global MQTT inbox too so Web & APK peers ring reliably
      if (target.radarId) {
        const oneShot = new ServerlessMqttSignaling({
          topic: `wavelink/v2/inbox/${target.radarId}`,
          clientId: `wlr-ring-${Math.random().toString(36).slice(2, 7)}`,
          onConnected: () => {
            oneShot.publish(
              JSON.stringify({
                type: 'RING',
                id: ringId,
                fromRadarId: myRadarId,
                fromName: deviceNameRef.current,
                ...(av ? { fromAvatar: av } : {}),
                channelCode: targetChannel,
                passcode: targetPass || undefined,
                mode: targetMode,
              }),
            );
            setTimeout(() => oneShot.close(), 600);
          },
          onMessage: () => {},
          onError: () => oneShot.close(),
        });
        oneShot.connect();
      }
    },
    [mode, myRadarId],
  );

  const acquireBackgroundProtections = useCallback((channelLabel: string) => {
    startSilentKeepAliveAudio(channelLabel);
    try {
      getNativeBridge()?.startBackgroundService?.(channelLabel);
    } catch {
      // Non-native browser
    }
    if ('Notification' in window && Notification.permission === 'default') {
      void Notification.requestPermission().catch(() => {});
    }
    if ('wakeLock' in navigator && !wakeLockRef.current) {
      void (
        navigator as unknown as {
          wakeLock: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
        }
      ).wakeLock
        .request('screen')
        .then((lock) => {
          wakeLockRef.current = lock;
        })
        .catch(() => {});
    }
  }, []);

  const releaseBackgroundProtections = useCallback(() => {
    stopSilentKeepAliveAudio();
    try {
      getNativeBridge()?.stopBackgroundService?.();
    } catch {
      // Non-native browser
    }
    if (wakeLockRef.current) {
      void wakeLockRef.current.release().catch(() => {});
      wakeLockRef.current = null;
    }
  }, []);

  const stopSpectrumLoop = useCallback(() => {
    if (spectrumRafRef.current !== null) {
      cancelAnimationFrame(spectrumRafRef.current);
      spectrumRafRef.current = null;
    }
    setSpectrum(new Array(16).fill(4));
  }, []);

  const startSpectrumLoop = useCallback(() => {
    if (!analyserRef.current) return;
    const analyser = analyserRef.current;
    const buffer = new Uint8Array(analyser.frequencyBinCount);

    const tick = () => {
      analyser.getByteFrequencyData(buffer);
      const bars: number[] = [];
      const step = Math.max(1, Math.floor(buffer.length / 16));
      for (let i = 0; i < 16; i++) {
        const val = buffer[i * step] ?? 0;
        bars.push(Math.max(4, Math.min(100, Math.round((val / 255) * 100))));
      }
      setSpectrum(bars);
      spectrumRafRef.current = requestAnimationFrame(tick);
    };
    if (spectrumRafRef.current === null) {
      spectrumRafRef.current = requestAnimationFrame(tick);
    }
  }, []);

  const ensureLocalMic = useCallback(async (): Promise<MediaStream | null> => {
    if (localStreamRef.current && localStreamRef.current.getAudioTracks().some((t) => t.readyState === 'live')) {
      return localStreamRef.current;
    }
    if (micPromiseRef.current) {
      return micPromiseRef.current;
    }
    const pending = (async (): Promise<MediaStream | null> => {
      try {
        const settings = audioSettingsRef.current;
        const stream = await Promise.race([
          navigator.mediaDevices.getUserMedia({
            audio: {
              echoCancellation: settings.echoCancellation,
              noiseSuppression: settings.noiseSuppression,
              autoGainControl: settings.autoGainControl,
              channelCount: 1,
              sampleRate: 48000,
            },
            video: false,
          }),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 6000)),
        ]);
        if (!stream) {
          setMicError('MIC_DENIED');
          return null;
        }

        for (const track of stream.getAudioTracks()) {
          track.enabled = isTalkingRef.current || settings.openMic;
        }

        localStreamRef.current = stream;
        setMicError(null);

        try {
          const ctx = getAudioContext();
          const source = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 64;
          source.connect(analyser);
          analyserRef.current = analyser;
        } catch {
          // Spectrum optional
        }

        const bindTrackToPeerConnection = (pc: RTCPeerConnection) => {
          const senders = pc.getSenders();
          const transceivers = pc.getTransceivers();
          for (const track of stream.getAudioTracks()) {
            if (senders.some((s) => s.track?.id === track.id)) continue;
            const audioTransceiver = transceivers.find(
              (tr) =>
                tr.receiver?.track?.kind === 'audio' ||
                tr.sender?.track?.kind === 'audio' ||
                (!tr.sender?.track && String(tr.currentDirection) !== 'stopped' && tr.direction !== 'inactive'),
            );
            if (audioTransceiver) {
              void audioTransceiver.sender.replaceTrack(track).catch(() => {
                try {
                  pc.addTrack(track, stream);
                } catch {
                  // ignore
                }
              });
            } else {
              pc.addTrack(track, stream);
            }
          }
        };

        for (const pc of peerConnectionsRef.current.values()) {
          bindTrackToPeerConnection(pc);
        }
        if (offlinePcRef.current) {
          bindTrackToPeerConnection(offlinePcRef.current);
        }
        return stream;
      } catch {
        setMicError('MIC_DENIED');
        return null;
      } finally {
        micPromiseRef.current = null;
      }
    })();
    micPromiseRef.current = pending;
    return pending;
  }, []);

  const ensureAudioHost = useCallback(() => {
    if (!remoteAudioHostRef.current && typeof document !== 'undefined') {
      const host = document.createElement('div');
      host.setAttribute('aria-hidden', 'true');
      host.style.display = 'none';
      document.body.appendChild(host);
      remoteAudioHostRef.current = host;
    }
    return remoteAudioHostRef.current;
  }, []);

  const attachRemoteStream = useCallback((peerId: string, stream: MediaStream) => {
    if (stream.getAudioTracks().length > 0) {
      unlockAudioPlayback();
      let audioEl = remoteAudiosRef.current.get(peerId);
      if (!audioEl) {
        audioEl = document.createElement('audio');
        audioEl.autoplay = true;
        audioEl.setAttribute('playsinline', 'true');
        const host = ensureAudioHost();
        if (host) {
          host.appendChild(audioEl);
        }
        remoteAudiosRef.current.set(peerId, audioEl);
      }
      audioEl.srcObject = stream;
      audioEl.muted = false;
      audioEl.volume = Math.min(1, Math.max(0.1, audioSettingsRef.current.speakerGain));
      void audioEl.play().catch(() => {});

      remoteBoostersRef.current.get(peerId)?.destroy();
      const booster = attachRemoteAudioBoost(stream, audioSettingsRef.current.speakerGain);
      if (booster) {
        remoteBoostersRef.current.set(peerId, booster);
      }
    }

    if (stream.getVideoTracks().length > 0) {
      setRemoteVideoStreams((prev) => ({ ...prev, [peerId]: stream }));
      for (const vt of stream.getVideoTracks()) {
        vt.onended = () => {
          setRemoteVideoStreams((prev) => {
            const next = { ...prev };
            delete next[peerId];
            return next;
          });
        };
      }
    }
  }, [ensureAudioHost]);

  const handleIncomingEncryptedPayload = useCallback(
    async (
      payload: {
        id: string;
        fromPeerId: string;
        targetPeerId?: string;
        deviceName: string;
        avatarDataUrl?: string;
        kind: ChannelMessage['kind'];
        iv: string;
        ciphertext: string;
        timestamp: number;
      },
      transport: ChannelMessage['transport'],
    ) => {
      if (payload.targetPeerId && payload.targetPeerId !== myPeerIdRef.current) return;
      if (!rememberSignalId(`msg:${payload.id}`)) return;
      const { code, pass } = channelRef.current;
      const decryptedJson = await decryptPayload(code || 'OFFLINE', pass || 'HOTSPOT', payload.iv, payload.ciphertext);
      if (!decryptedJson) return;

      try {
        const parsed = JSON.parse(decryptedJson) as {
          text?: string;
          imageDataUrl?: string;
          videoDataUrl?: string;
          audioDataUrl?: string;
          fileDataUrl?: string;
          fileName?: string;
          fileSize?: number;
          caption?: string;
          statusCode?: string;
          avatarDataUrl?: string;
          targetPeerId?: string;
          targetPeerName?: string;
        };

        const effectiveTargetId = parsed.targetPeerId || payload.targetPeerId;
        if (effectiveTargetId && effectiveTargetId !== myPeerIdRef.current) return;

        const msg: ChannelMessage = {
          id: payload.id,
          kind: payload.kind,
          senderId: payload.fromPeerId,
          senderName: payload.deviceName,
          senderAvatar: payload.avatarDataUrl ?? parsed.avatarDataUrl,
          targetPeerId: effectiveTargetId,
          targetPeerName: parsed.targetPeerName,
          timestamp: payload.timestamp || Date.now(),
          isSelf: false,
          text: parsed.text,
          imageDataUrl: parsed.imageDataUrl,
          videoDataUrl: parsed.videoDataUrl,
          audioDataUrl: parsed.audioDataUrl,
          fileDataUrl: parsed.fileDataUrl,
          fileName: parsed.fileName,
          fileSize: parsed.fileSize,
          caption: parsed.caption,
          statusCode: parsed.statusCode,
          encrypted: !payload.iv.startsWith('plain:'),
          transport,
        };

        setMessages((prev) => {
          if (prev.some((m) => m.id === msg.id)) return prev;
          return [...prev, msg];
        });

        // Clear any live typing preview from this sender
        if (payload.kind === 'text') {
          setIncomingTransfers((prev) =>
            prev.filter((item) => !(item.senderId === payload.fromPeerId && item.kind === 'text')),
          );
        }

        if (payload.kind === 'sos') {
          playSosAlertSound();
          onIncomingSos?.(payload.deviceName);
        }
      } catch {
        // Ignore malformed decrypted payload
      }
    },
    [onIncomingSos, rememberSignalId],
  );

  const upsertIncomingPreview = useCallback((entry: IncomingTransferPreview, expireMs = 0) => {
    const existingTimer = previewExpiryTimersRef.current.get(entry.transferId);
    if (existingTimer) {
      clearTimeout(existingTimer);
      previewExpiryTimersRef.current.delete(entry.transferId);
    }
    setIncomingTransfers((prev) => {
      const idx = prev.findIndex((p) => p.transferId === entry.transferId);
      if (idx === -1) return [entry, ...prev].slice(0, 6);
      const copy = [...prev];
      copy[idx] = { ...copy[idx], ...entry };
      return copy;
    });
    if (expireMs > 0) {
      const tid = window.setTimeout(() => {
        previewExpiryTimersRef.current.delete(entry.transferId);
        setIncomingTransfers((prev) => prev.filter((p) => p.transferId !== entry.transferId));
      }, expireMs);
      previewExpiryTimersRef.current.set(entry.transferId, tid);
    }
  }, []);

  const removeIncomingPreview = useCallback((transferId: string) => {
    const existingTimer = previewExpiryTimersRef.current.get(transferId);
    if (existingTimer) {
      clearTimeout(existingTimer);
      previewExpiryTimersRef.current.delete(transferId);
    }
    setIncomingTransfers((prev) => prev.filter((p) => p.transferId !== transferId));
  }, []);

  const handleLargeMediaFrame = useCallback(
    async (frame: Record<string, unknown>, fallbackPeerId: string, fallbackName: string, transport: ChannelMessage['transport']) => {
      const targetPeerId = typeof frame.targetPeerId === 'string' && frame.targetPeerId ? frame.targetPeerId : undefined;
      if (targetPeerId && targetPeerId !== myPeerIdRef.current) return;

      const transferId = String(frame.transferId ?? '');
      if (!transferId) return;
      const { code, pass } = channelRef.current;

      if (frame.type === 'transfer:preview') {
        const active = frame.active !== false;
        if (!active) {
          removeIncomingPreview(transferId);
          return;
        }
        const previewKindRaw = String(frame.kind ?? 'text');
        const previewKind: IncomingTransferPreview['kind'] =
          previewKindRaw === 'photo' ||
          previewKindRaw === 'video' ||
          previewKindRaw === 'audio' ||
          previewKindRaw === 'file'
            ? previewKindRaw
            : 'text';
        upsertIncomingPreview(
          {
            transferId,
            senderId: String(frame.fromPeerId ?? fallbackPeerId),
            senderName: String(frame.deviceName ?? fallbackName),
            senderAvatar: typeof frame.avatarDataUrl === 'string' ? frame.avatarDataUrl : undefined,
            kind: previewKind,
            fileName: typeof frame.fileName === 'string' ? frame.fileName : undefined,
            fileSize: typeof frame.fileSize === 'number' ? frame.fileSize : undefined,
            thumbnailDataUrl: typeof frame.thumbnailDataUrl === 'string' ? frame.thumbnailDataUrl : undefined,
            previewText: typeof frame.previewText === 'string' ? frame.previewText.slice(0, 120) : undefined,
            percent: Number(frame.percent ?? 0),
            receivedChunks: 0,
            totalChunks: Number(frame.totalChunks ?? 1),
            isPrivate: Boolean(targetPeerId),
            startedAt: Date.now(),
          },
          previewKind === 'text' ? 5000 : 18000,
        );
        return;
      }

      if (frame.type === 'media:chunk-cancel') {
        largeMediaBuffersRef.current.delete(transferId);
        removeIncomingPreview(transferId);
        return;
      }

      if (frame.type === 'media:chunk-start') {
        const rawKind = String(frame.kind ?? 'video');
        const mediaKind: 'video' | 'photo' | 'audio' | 'file' =
          rawKind === 'photo' || rawKind === 'audio' || rawKind === 'file' ? rawKind : 'video';
        const totalChunks = Math.max(1, Number(frame.totalChunks ?? 1));
        const senderId = String(frame.fromPeerId ?? fallbackPeerId);
        const senderName = String(frame.deviceName ?? fallbackName);
        const senderAvatar = typeof frame.avatarDataUrl === 'string' ? frame.avatarDataUrl : undefined;
        const fileName = String(frame.fileName ?? `wavelink-media-${Date.now()}`);
        const fileSize = Number(frame.fileSize ?? 0);
        const caption = typeof frame.caption === 'string' ? frame.caption : undefined;
        const thumbnailDataUrl = typeof frame.thumbnailDataUrl === 'string' ? frame.thumbnailDataUrl : undefined;

        largeMediaBuffersRef.current.set(transferId, {
          transferId,
          senderId,
          senderName,
          senderAvatar,
          targetPeerId,
          kind: mediaKind,
          mimeType: String(frame.mimeType ?? 'application/octet-stream'),
          fileName,
          fileSize,
          caption,
          thumbnailDataUrl,
          totalChunks,
          parts: new Array(totalChunks).fill(null),
          receivedCount: 0,
          transport,
          timestamp: Date.now(),
        });

        upsertIncomingPreview(
          {
            transferId,
            senderId,
            senderName,
            senderAvatar,
            kind: mediaKind,
            fileName,
            fileSize,
            thumbnailDataUrl,
            previewText: caption,
            percent: 1,
            receivedChunks: 0,
            totalChunks,
            isPrivate: Boolean(targetPeerId),
            startedAt: Date.now(),
          },
          60_000,
        );
        return;
      }

      if (frame.type === 'media:chunk') {
        const buf = largeMediaBuffersRef.current.get(transferId);
        if (!buf) return;
        const idx = Number(frame.index ?? -1);
        if (idx < 0 || idx >= buf.totalChunks) return;
        const iv = String(frame.iv ?? '');
        const cipher = String(frame.data ?? '');
        const plainB64 = await decryptPayload(code || 'OFFLINE', pass || 'HOTSPOT', iv, cipher);
        if (!plainB64) return;
        if (!buf.parts[idx]) {
          buf.parts[idx] = base64ToUint8Array(plainB64);
          buf.receivedCount += 1;
        }
        const pct = Math.min(99, Math.round((buf.receivedCount / buf.totalChunks) * 100));
        if (buf.receivedCount < buf.totalChunks) {
          upsertIncomingPreview(
            {
              transferId,
              senderId: buf.senderId,
              senderName: buf.senderName,
              senderAvatar: buf.senderAvatar,
              kind: buf.kind,
              fileName: buf.fileName,
              fileSize: buf.fileSize,
              thumbnailDataUrl: buf.thumbnailDataUrl,
              previewText: buf.caption,
              percent: pct,
              receivedChunks: buf.receivedCount,
              totalChunks: buf.totalChunks,
              isPrivate: Boolean(buf.targetPeerId),
              startedAt: buf.timestamp,
            },
            60_000,
          );
          return;
        }

        if (buf.receivedCount === buf.totalChunks) {
          largeMediaBuffersRef.current.delete(transferId);
          removeIncomingPreview(transferId);
          const validParts = buf.parts.filter((p): p is Uint8Array<ArrayBuffer> => Boolean(p));
          const blob = new Blob(validParts, { type: buf.mimeType });
          const blobUrl = URL.createObjectURL(blob);
          const msg: ChannelMessage = {
            id: transferId,
            kind: buf.kind,
            senderId: buf.senderId,
            senderName: buf.senderName,
            senderAvatar: buf.senderAvatar,
            targetPeerId: buf.targetPeerId,
            targetPeerName: buf.targetPeerId ? deviceNameRef.current : undefined,
            timestamp: buf.timestamp,
            isSelf: false,
            imageDataUrl: buf.kind === 'photo' ? blobUrl : undefined,
            videoDataUrl: buf.kind === 'video' ? blobUrl : undefined,
            audioDataUrl: buf.kind === 'audio' ? blobUrl : undefined,
            fileDataUrl: buf.kind === 'file' ? blobUrl : undefined,
            fileName: buf.fileName,
            fileSize: buf.fileSize || blob.size,
            caption: buf.caption,
            encrypted: true,
            transport: buf.transport,
          };
          setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
        }
      }
    },
    [removeIncomingPreview, upsertIncomingPreview],
  );

  const playPcmAudioChunk = useCallback((base64Data: string, sampleRate: number, codec = 'pcm16') => {
    try {
      const { ctx, destination } = getPcmAudioDestination(audioSettingsRef.current.speakerGain);
      if (ctx.state === 'suspended') {
        void ctx.resume();
      }
      const binary = atob(base64Data);
      if (binary.length === 0) return;

      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }

      let samples: Float32Array<ArrayBuffer>;
      if (codec === 'ulaw') {
        samples = decodeMuLawToFloat32(bytes);
      } else {
        const len = Math.floor(bytes.length / 2);
        if (len === 0) return;
        const int16 = new Int16Array(bytes.buffer, 0, len);
        samples = new Float32Array(new ArrayBuffer(len * 4));
        for (let i = 0; i < len; i++) {
          samples[i] = int16[i] / 32768;
        }
      }

      if (samples.length === 0) return;
      const buffer = ctx.createBuffer(1, samples.length, sampleRate || 12000);
      buffer.getChannelData(0).set(samples);

      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(destination);

      // Tight jitter window (220ms max queue) prevents lag buildup on weak cellular links
      if (nextPcmPlayTimeRef.current > ctx.currentTime + 0.22) {
        nextPcmPlayTimeRef.current = ctx.currentTime + 0.015;
      }
      const startAt = Math.max(ctx.currentTime + 0.012, nextPcmPlayTimeRef.current);
      source.start(startAt);
      nextPcmPlayTimeRef.current = startAt + buffer.duration;
    } catch {
      // Ignore playback error before gesture
    }
  }, []);

  const wireDataChannel = useCallback(
    (dc: RTCDataChannel, remotePeerId: string, remoteName: string, transport: ChannelMessage['transport']) => {
      dc.onmessage = (event) => {
        if (typeof event.data !== 'string') return;
        try {
          const frame = JSON.parse(event.data) as Record<string, unknown>;
          if (
            frame.type === 'media:chunk-start' ||
            frame.type === 'media:chunk' ||
            frame.type === 'media:chunk-end' ||
            frame.type === 'media:chunk-cancel' ||
            frame.type === 'transfer:preview'
          ) {
            void handleLargeMediaFrame(frame, remotePeerId, remoteName, transport);
            return;
          }

          if (frame.type === 'chunk') {
            const chunkId = String(frame.chunkId);
            const index = Number(frame.index);
            const total = Number(frame.total);
            const data = String(frame.data);
            let buf = chunkBuffersRef.current.get(chunkId);
            if (!buf) {
              buf = { total, parts: new Array(total).fill(''), received: 0 };
              chunkBuffersRef.current.set(chunkId, buf);
            }
            if (!buf.parts[index]) {
              buf.parts[index] = data;
              buf.received += 1;
            }
            if (buf.received === buf.total) {
              chunkBuffersRef.current.delete(chunkId);
              const fullJson = buf.parts.join('');
              const fullPayload = JSON.parse(fullJson) as Record<string, unknown>;
              if (
                fullPayload.type === 'media:chunk-start' ||
                fullPayload.type === 'media:chunk' ||
                fullPayload.type === 'media:chunk-end'
              ) {
                void handleLargeMediaFrame(fullPayload, remotePeerId, remoteName, transport);
                return;
              }
              void handleIncomingEncryptedPayload(
                {
                  id: String(fullPayload.id ?? chunkId),
                  fromPeerId: remotePeerId,
                  deviceName: String(fullPayload.deviceName ?? remoteName),
                  avatarDataUrl:
                    typeof fullPayload.avatarDataUrl === 'string'
                      ? fullPayload.avatarDataUrl
                      : undefined,
                  kind: fullPayload.kind as ChannelMessage['kind'],
                  iv: String(fullPayload.iv ?? ''),
                  ciphertext: String(fullPayload.ciphertext ?? ''),
                  timestamp: Number(fullPayload.timestamp ?? Date.now()),
                },
                transport,
              );
            }
            return;
          }

          if (frame.type === 'msg:encrypted') {
            void handleIncomingEncryptedPayload(
              {
                id: String(frame.id),
                fromPeerId: remotePeerId,
                targetPeerId: typeof frame.targetPeerId === 'string' ? frame.targetPeerId : undefined,
                deviceName: String(frame.deviceName ?? remoteName),
                avatarDataUrl: typeof frame.avatarDataUrl === 'string' ? frame.avatarDataUrl : undefined,
                kind: frame.kind as ChannelMessage['kind'],
                iv: String(frame.iv),
                ciphertext: String(frame.ciphertext),
                timestamp: Number(frame.timestamp ?? Date.now()),
              },
              transport,
            );
          } else if (frame.type === 'audio:pcm') {
            const pc = peerConnectionsRef.current.get(remotePeerId);
            if (!pc || pc.connectionState !== 'connected') {
              playPcmAudioChunk(
                String(frame.data ?? ''),
                Number(frame.rate ?? 12000),
                String(frame.codec ?? 'pcm16'),
              );
            }
          } else if (frame.type === 'ptt:state') {
            const talking = Boolean(frame.talking);
            const speakerName = String(frame.deviceName ?? remoteName);
            if (talking) {
              talkingPeersRef.current.set(remotePeerId, speakerName);
              setReceivingFrom(speakerName);
            } else {
              talkingPeersRef.current.delete(remotePeerId);
              const nextSpeaker = talkingPeersRef.current.values().next().value ?? null;
              setReceivingFrom(nextSpeaker);
            }
            setPeers((prev) =>
              prev.map((p) => (p.peerId === remotePeerId ? { ...p, talking } : p)),
            );
          }
        } catch {
          // Ignore malformed frame
        }
      };
    },
    [handleIncomingEncryptedPayload, handleLargeMediaFrame, playPcmAudioChunk],
  );

  const applyHighBitrateVideoParams = (pc: RTCPeerConnection) => {
    for (const sender of pc.getSenders()) {
      if (sender.track?.kind === 'video') {
        try {
          const params = sender.getParameters();
          if (!params.encodings || params.encodings.length === 0) {
            params.encodings = [{}];
          }
          params.encodings[0].maxBitrate = 1_800_000;
          params.encodings[0].maxFramerate = 30;
          void sender.setParameters(params).catch(() => {});
        } catch {
          // ignore unsupported setParameters
        }
      }
    }
  };

  const renegotiatePeer = useCallback(
    async (pc: RTCPeerConnection, remotePeerId: string) => {
      try {
        if (pc.signalingState !== 'stable') return;
        const offer = await pc.createOffer();
        offer.sdp = preferHighQualityOpus(offer.sdp ?? '', audioSettingsRef.current.audioQuality);
        try {
          await pc.setLocalDescription(offer);
        } catch {
          await pc.setLocalDescription();
        }
        applyHighBitrateVideoParams(pc);
        sendSignal({
          type: 'rtc:offer',
          targetPeerId: remotePeerId,
          payload: pc.localDescription,
        });
      } catch {
        // Ignore transient renegotiation failure
      }
    },
    [sendSignal],
  );

  const createPeerConnection = useCallback(
    async (remotePeerId: string, remoteName: string, initiator: boolean) => {
      if (peerConnectionsRef.current.has(remotePeerId)) {
        return peerConnectionsRef.current.get(remotePeerId)!;
      }

      const activeMode = channelRef.current.mode;
      const pc = new RTCPeerConnection({
        iceServers: activeMode === 'hotspot' ? [] : STUN_SERVERS,
        iceCandidatePoolSize: activeMode === 'hotspot' ? 0 : 2,
      });
      peerConnectionsRef.current.set(remotePeerId, pc);

      const stream = localStreamRef.current ?? (await ensureLocalMic());
      if (stream && stream.getAudioTracks().length > 0) {
        for (const track of stream.getAudioTracks()) {
          pc.addTrack(track, stream);
        }
      } else {
        pc.addTransceiver('audio', { direction: 'sendrecv' });
      }

      if (localVideoStreamRef.current) {
        for (const vt of localVideoStreamRef.current.getVideoTracks()) {
          pc.addTrack(vt, localVideoStreamRef.current);
        }
      }

      pc.onicecandidate = (e) => {
        if (e.candidate) {
          sendSignal({
            type: 'rtc:ice',
            targetPeerId: remotePeerId,
            payload: e.candidate,
          });
        }
      };

      pc.ontrack = (e) => {
        const [remoteStream] = e.streams;
        if (remoteStream) {
          attachRemoteStream(remotePeerId, remoteStream);
        } else if (e.track) {
          attachRemoteStream(remotePeerId, new MediaStream([e.track]));
        }
      };

      let iceRestartAttempts = 0;
      pc.oniceconnectionstatechange = () => {
        if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
          iceRestartAttempts = 0;
        } else if (pc.iceConnectionState === 'failed' && iceRestartAttempts < 2 && pc.signalingState === 'stable') {
          iceRestartAttempts += 1;
          try {
            pc.restartIce();
            if (initiator) {
              void renegotiatePeer(pc, remotePeerId);
            }
          } catch {
            // ignore
          }
        }
      };

      pc.onconnectionstatechange = () => {
        setPeers((prev) =>
          prev.map((p) =>
            p.peerId === remotePeerId
              ? {
                  ...p,
                  p2pState: pc.connectionState,
                  iceType:
                    pc.connectionState === 'connected'
                      ? activeMode === 'hotspot'
                        ? 'local-lan'
                        : 'p2p-stun'
                      : 'ws-relay',
                }
              : p,
          ),
        );
      };

      if (initiator) {
        const dc = pc.createDataChannel('wavelink-data', { ordered: true });
        dataChannelsRef.current.set(remotePeerId, dc);
        wireDataChannel(dc, remotePeerId, remoteName, 'webrtc');

        const offer = await pc.createOffer();
        offer.sdp = preferHighQualityOpus(offer.sdp ?? '', audioSettingsRef.current.audioQuality);
        try {
          await pc.setLocalDescription(offer);
        } catch {
          await pc.setLocalDescription();
        }
        applyHighBitrateVideoParams(pc);
        sendSignal({
          type: 'rtc:offer',
          targetPeerId: remotePeerId,
          payload: pc.localDescription ?? offer,
        });
      } else {
        pc.ondatachannel = (e) => {
          dataChannelsRef.current.set(remotePeerId, e.channel);
          wireDataChannel(e.channel, remotePeerId, remoteName, 'webrtc');
        };
      }

      return pc;
    },
    [attachRemoteStream, ensureLocalMic, sendSignal, wireDataChannel],
  );

  const playWsAudioChunk = useCallback(async (base64Data: string, mimeType: string) => {
    try {
      const binary = atob(base64Data);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      const blob = new Blob([bytes], { type: mimeType || 'audio/webm' });
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      audio.volume = Math.min(1, Math.max(0.1, audioSettingsRef.current.speakerGain));
      audio.onended = () => URL.revokeObjectURL(url);
      await audio.play();
    } catch {
      // Ignore playback error before gesture
    }
  }, []);

  const cleanupPeer = useCallback((leftId: string) => {
    peerConnectionsRef.current.get(leftId)?.close();
    peerConnectionsRef.current.delete(leftId);
    dataChannelsRef.current.delete(leftId);
    pendingIceRef.current.delete(leftId);
    peerLastSeenRef.current.delete(leftId);
    peerSourceRef.current.delete(leftId);
    talkingPeersRef.current.delete(leftId);
    setReceivingFrom(talkingPeersRef.current.values().next().value ?? null);
    remoteBoostersRef.current.get(leftId)?.destroy();
    remoteBoostersRef.current.delete(leftId);
    const audio = remoteAudiosRef.current.get(leftId);
    if (audio) {
      audio.pause();
      audio.srcObject = null;
      audio.remove();
      remoteAudiosRef.current.delete(leftId);
    }
    setRemoteVideoStreams((prev) => {
      if (!(leftId in prev)) return prev;
      const next = { ...prev };
      delete next[leftId];
      return next;
    });
    setRemoteVideoFrames((prev) => {
      if (!(leftId in prev)) return prev;
      const next = { ...prev };
      delete next[leftId];
      return next;
    });
    setPeers((prev) => prev.filter((p) => p.peerId !== leftId));
  }, []);

  const stopLocalVideo = useCallback(async () => {
    if (videoFallbackTimerRef.current !== null) {
      clearInterval(videoFallbackTimerRef.current);
      videoFallbackTimerRef.current = null;
    }
    if (videoFallbackElRef.current) {
      videoFallbackElRef.current.srcObject = null;
      videoFallbackElRef.current = null;
    }
    if (localVideoStreamRef.current) {
      for (const track of localVideoStreamRef.current.getTracks()) {
        track.stop();
      }
      localVideoStreamRef.current = null;
    }
    setLocalVideoStream(null);
    setCallCameraInfo(null);
    setIsVideoCallActive(false);

    for (const [remoteId, pc] of peerConnectionsRef.current.entries()) {
      for (const sender of pc.getSenders()) {
        if (sender.track?.kind === 'video') {
          try {
            pc.removeTrack(sender);
          } catch {
            // ignore
          }
        }
      }
      await renegotiatePeer(pc, remoteId);
    }
    sendSignal({ type: 'video:state', active: false });
  }, [renegotiatePeer, sendSignal]);

  const teardownTransportOnly = useCallback(() => {
    connectionSeqRef.current += 1;
    if (reconnectTimerRef.current !== null) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (lanHotspotActiveRef.current && myPeerIdRef.current) {
      void publishLanRoomEnvelope({ type: 'presence:bye' });
    }
    lanHotspotActiveRef.current = false;
    if (mqttRef.current && myPeerIdRef.current) {
      void publishMqttEnvelope({ type: 'presence:bye' });
    }
    if (pingIntervalRef.current) {
      clearInterval(pingIntervalRef.current);
      pingIntervalRef.current = null;
    }
    if (pcmProcessorRef.current) {
      pcmProcessorRef.current.disconnect();
      pcmProcessorRef.current.onaudioprocess = null;
      pcmProcessorRef.current = null;
    }
    if (pcmSourceRef.current) {
      pcmSourceRef.current.disconnect();
      pcmSourceRef.current = null;
    }
    pcmAccumRef.current = [];
    stopSpectrumLoop();
    wsRef.current?.close();
    wsRef.current = null;
    mqttRef.current?.close();
    mqttRef.current = null;
    peerLastSeenRef.current.clear();

    for (const pc of peerConnectionsRef.current.values()) {
      pc.close();
    }
    peerConnectionsRef.current.clear();
    dataChannelsRef.current.clear();
    pendingIceRef.current.clear();
    peerSourceRef.current.clear();

    for (const booster of remoteBoostersRef.current.values()) {
      booster.destroy();
    }
    remoteBoostersRef.current.clear();

    for (const audio of remoteAudiosRef.current.values()) {
      audio.pause();
      audio.srcObject = null;
      audio.remove();
    }
    remoteAudiosRef.current.clear();
    setRemoteVideoStreams({});
    setRemoteVideoFrames({});

    if (videoFallbackTimerRef.current !== null) {
      clearInterval(videoFallbackTimerRef.current);
      videoFallbackTimerRef.current = null;
    }
    if (localVideoStreamRef.current) {
      for (const t of localVideoStreamRef.current.getTracks()) t.stop();
      localVideoStreamRef.current = null;
    }
    setLocalVideoStream(null);
    setCallCameraInfo(null);
    setIsVideoCallActive(false);

    if (voxLoopTimerRef.current !== null) {
      clearInterval(voxLoopTimerRef.current);
      voxLoopTimerRef.current = null;
    }
    if (voxSourceRef.current) {
      try {
        voxSourceRef.current.disconnect();
      } catch {
        // ignore
      }
      voxSourceRef.current = null;
    }
    voxAnalyserRef.current = null;
    if (voxMonitorTrackRef.current) {
      voxMonitorTrackRef.current.stop();
      voxMonitorTrackRef.current = null;
    }

    if (localStreamRef.current) {
      for (const t of localStreamRef.current.getTracks()) t.stop();
      localStreamRef.current = null;
    }

    talkWantRef.current = false;
    manualPttHeldRef.current = false;
    isTalkingRef.current = false;
    talkingPeersRef.current.clear();
    setIsTalking(false);
    setReceivingFrom(null);
    setMyPeerId(null);
    myPeerIdRef.current = null;
    setPeers([]);
    setRttMs(null);
  }, [publishLanRoomEnvelope, publishMqttEnvelope, stopSpectrumLoop]);

  const disconnect = useCallback(() => {
    commitActiveSessionToHistory(true);
    shouldStayConnectedRef.current = false;
    try {
      localStorage.removeItem(SESSION_STORAGE_KEY);
    } catch {
      // ignore
    }
    releaseBackgroundProtections();
    teardownTransportOnly();
    setConnectionState('disconnected');
  }, [commitActiveSessionToHistory, releaseBackgroundProtections, teardownTransportOnly]);

  const handleSignalingMessage = useCallback(
    async (msg: Record<string, unknown>, transport: 'ws-relay' | 'webrtc') => {
      const type = msg.type;
      const pid = myPeerIdRef.current;

      if (type === 'rtc:offer') {
        if (msg.targetPeerId && msg.targetPeerId !== pid) return;
        const fromPeerId = String(msg.fromPeerId);
        const payload = msg.payload as RTCSessionDescriptionInit;
        const pc = await createPeerConnection(fromPeerId, String(msg.deviceName ?? 'Unit'), false);

        const polite = (pid ?? '') > fromPeerId;
        if (pc.signalingState !== 'stable') {
          if (!polite) return;
          await pc.setLocalDescription({ type: 'rollback' }).catch(() => {});
        }

        await pc.setRemoteDescription(new RTCSessionDescription(payload));
        const queued = pendingIceRef.current.get(fromPeerId) ?? [];
        for (const c of queued) {
          await pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
        }
        pendingIceRef.current.delete(fromPeerId);

        const answer = await pc.createAnswer();
        answer.sdp = preferHighQualityOpus(answer.sdp ?? '', audioSettingsRef.current.audioQuality);
        try {
          await pc.setLocalDescription(answer);
        } catch {
          await pc.setLocalDescription();
        }
        applyHighBitrateVideoParams(pc);
        sendSignal({
          type: 'rtc:answer',
          targetPeerId: fromPeerId,
          payload: pc.localDescription ?? answer,
        });
        return;
      }

      if (type === 'rtc:answer') {
        if (msg.targetPeerId && msg.targetPeerId !== pid) return;
        const fromPeerId = String(msg.fromPeerId);
        const payload = msg.payload as RTCSessionDescriptionInit;
        const pc = peerConnectionsRef.current.get(fromPeerId);
        if (!pc || pc.signalingState !== 'have-local-offer') return;
        await pc.setRemoteDescription(new RTCSessionDescription(payload));
        const queued = pendingIceRef.current.get(fromPeerId) ?? [];
        for (const c of queued) {
          await pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
        }
        pendingIceRef.current.delete(fromPeerId);
        return;
      }

      if (type === 'rtc:ice') {
        if (msg.targetPeerId && msg.targetPeerId !== pid) return;
        const fromPeerId = String(msg.fromPeerId);
        const candidate = msg.payload as RTCIceCandidateInit;
        const pc = peerConnectionsRef.current.get(fromPeerId);
        if (pc && pc.remoteDescription) {
          await pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
        } else {
          const list = pendingIceRef.current.get(fromPeerId) ?? [];
          list.push(candidate);
          pendingIceRef.current.set(fromPeerId, list);
        }
        return;
      }

      if (type === 'ptt:state') {
        const senderId = String(msg.peerId ?? msg.fromPeerId);
        const talking = Boolean(msg.talking);
        const senderName = String(msg.deviceName ?? 'Unit');
        if (talking) {
          talkingPeersRef.current.set(senderId, senderName);
          setReceivingFrom(senderName);
        } else {
          talkingPeersRef.current.delete(senderId);
          setReceivingFrom(talkingPeersRef.current.values().next().value ?? null);
        }
        setPeers((prev) => prev.map((p) => (p.peerId === senderId ? { ...p, talking } : p)));
        return;
      }

      if (type === 'video:state') {
        const senderId = String(msg.peerId ?? msg.fromPeerId);
        const active = Boolean(msg.active);
        setPeers((prev) => prev.map((p) => (p.peerId === senderId ? { ...p, videoActive: active } : p)));
        if (!active) {
          setRemoteVideoStreams((prev) => {
            if (!(senderId in prev)) return prev;
            const next = { ...prev };
            delete next[senderId];
            return next;
          });
          setRemoteVideoFrames((prev) => {
            if (!(senderId in prev)) return prev;
            const next = { ...prev };
            delete next[senderId];
            return next;
          });
        }
        return;
      }

      if (type === 'video:frame') {
        const fromPeerId = String(msg.fromPeerId);
        const pc = peerConnectionsRef.current.get(fromPeerId);
        if (!pc || pc.connectionState !== 'connected') {
          setRemoteVideoFrames((prev) => ({ ...prev, [fromPeerId]: String(msg.data) }));
        }
        return;
      }

      if (type === 'audio:pcm') {
        const fromPeerId = String(msg.fromPeerId);
        const pc = peerConnectionsRef.current.get(fromPeerId);
        if (!pc || pc.connectionState !== 'connected') {
          playPcmAudioChunk(
            String(msg.data ?? ''),
            Number(msg.rate ?? 12000),
            String(msg.codec ?? 'pcm16'),
          );
        }
        return;
      }

      if (type === 'audio:chunk') {
        const fromPeerId = String(msg.fromPeerId);
        const pc = peerConnectionsRef.current.get(fromPeerId);
        if (!pc || pc.connectionState !== 'connected') {
          void playWsAudioChunk(String(msg.data), String(msg.mimeType ?? 'audio/webm'));
        }
        return;
      }

      if (type === 'chunk') {
        const targetPeerId = typeof msg.targetPeerId === 'string' && msg.targetPeerId ? msg.targetPeerId : undefined;
        if (targetPeerId && targetPeerId !== myPeerIdRef.current) return;
        const chunkId = String(msg.chunkId ?? '');
        const index = Number(msg.index ?? -1);
        const total = Number(msg.total ?? 0);
        const data = String(msg.data ?? '');
        if (!chunkId || index < 0 || total <= 0 || index >= total) return;
        let buf = chunkBuffersRef.current.get(chunkId);
        if (!buf) {
          buf = { total, parts: new Array(total).fill(''), received: 0 };
          chunkBuffersRef.current.set(chunkId, buf);
        }
        if (!buf.parts[index]) {
          buf.parts[index] = data;
          buf.received += 1;
        }
        if (buf.received === buf.total) {
          chunkBuffersRef.current.delete(chunkId);
          try {
            const fullJson = buf.parts.join('');
            const fullPayload = JSON.parse(fullJson) as Record<string, unknown>;
            if (
              fullPayload.type === 'media:chunk-start' ||
              fullPayload.type === 'media:chunk' ||
              fullPayload.type === 'media:chunk-end'
            ) {
              await handleLargeMediaFrame(
                fullPayload,
                String(msg.fromPeerId ?? 'peer'),
                String(msg.deviceName ?? 'Unit'),
                transport,
              );
              return;
            }
            void handleIncomingEncryptedPayload(
              {
                id: String(fullPayload.id ?? chunkId),
                fromPeerId: String(msg.fromPeerId ?? 'peer'),
                targetPeerId: typeof fullPayload.targetPeerId === 'string' ? fullPayload.targetPeerId : targetPeerId,
                deviceName: String(fullPayload.deviceName ?? msg.deviceName ?? 'Unit'),
                avatarDataUrl:
                  typeof fullPayload.avatarDataUrl === 'string'
                    ? fullPayload.avatarDataUrl
                    : typeof msg.avatarDataUrl === 'string'
                      ? msg.avatarDataUrl
                      : undefined,
                kind: fullPayload.kind as ChannelMessage['kind'],
                iv: String(fullPayload.iv ?? ''),
                ciphertext: String(fullPayload.ciphertext ?? ''),
                timestamp: Number(fullPayload.timestamp ?? Date.now()),
              },
              transport,
            );
          } catch {
            // ignore corrupt reassembled chunk
          }
        }
        return;
      }

      if (
        type === 'media:chunk-start' ||
        type === 'media:chunk' ||
        type === 'media:chunk-end' ||
        type === 'media:chunk-cancel' ||
        type === 'transfer:preview'
      ) {
        await handleLargeMediaFrame(
          msg,
          String(msg.fromPeerId ?? 'peer'),
          String(msg.deviceName ?? 'Unit'),
          transport,
        );
        return;
      }

      if (type === 'msg:encrypted') {
        void handleIncomingEncryptedPayload(
          msg as unknown as {
            id: string;
            fromPeerId: string;
            targetPeerId?: string;
            deviceName: string;
            avatarDataUrl?: string;
            kind: ChannelMessage['kind'];
            iv: string;
            ciphertext: string;
            timestamp: number;
          },
          transport,
        );
      }
    },
    [createPeerConnection, handleIncomingEncryptedPayload, handleLargeMediaFrame, playPcmAudioChunk, playWsAudioChunk, sendSignal],
  );

  const attachMqttBridge = useCallback(
    async (
      cleanedCode: string,
      targetPasscode: string,
      targetMode: TransportMode,
      seq: number,
      pid: string,
      asPrimary: boolean,
    ): Promise<boolean> => {
      try {
        const topic = await deriveChannelTopic(cleanedCode, targetPasscode);
        if (seq !== connectionSeqRef.current) return false;

        return await new Promise<boolean>((resolve) => {
          let settled = false;
          let mqttPingTimer: number | null = null;
          let lastHelloAt = 0;
          const connectTimeoutId = asPrimary
            ? window.setTimeout(() => {
                if (!settled) {
                  settled = true;
                  setConnectError('GENERIC');
                  setConnectionState('disconnected');
                  resolve(false);
                }
              }, 12_000)
            : null;
          const client = new ServerlessMqttSignaling({
            topic,
            clientId: `wl-${pid.slice(0, 12)}-${Math.random().toString(36).slice(2, 6)}`,
            onConnected: () => {
              if (seq !== connectionSeqRef.current) {
                if (connectTimeoutId !== null) clearTimeout(connectTimeoutId);
                if (mqttPingTimer !== null) clearInterval(mqttPingTimer);
                client.close();
                if (!settled) {
                  settled = true;
                  resolve(false);
                }
                return;
              }
              if (!settled) {
                settled = true;
                if (connectTimeoutId !== null) clearTimeout(connectTimeoutId);
                resolve(true);
              }
              if (asPrimary) {
                setConnectionState('connected');
                setConnectError(null);
                acquireBackgroundProtections(cleanedCode);
              }
              const now = Date.now();
              const isFirstHello = lastHelloAt === 0;
              if (now - lastHelloAt > 40) {
                lastHelloAt = now;
                // Announce immediately whenever a broker or Port-443 relay finishes connecting/subscribing
                const sendDiscoveryPair = () => {
                  if (seq !== connectionSeqRef.current || mqttRef.current !== client) return;
                  void publishMqttEnvelope({ type: 'presence:hello', mode: targetMode });
                  if (avatarRef.current) {
                    // Also send compact ping (<350B, no avatar) so 4KB-capped HTTPS relays discover immediately
                    window.setTimeout(() => {
                      if (seq === connectionSeqRef.current && mqttRef.current === client) {
                        void publishMqttEnvelope({ type: 'presence:ping', mode: targetMode });
                      }
                    }, 100);
                  }
                };
                sendDiscoveryPair();
                void publishMqttEnvelope({ type: 'rtt:self', t: performance.now() });
                if (isFirstHello) {
                  window.setTimeout(sendDiscoveryPair, 450);
                  window.setTimeout(sendDiscoveryPair, 1300);
                  window.setTimeout(sendDiscoveryPair, 2600);
                }
              }

              if (mqttPingTimer !== null) clearInterval(mqttPingTimer);
              mqttPingTimer = window.setInterval(() => {
                if (seq !== connectionSeqRef.current || mqttRef.current !== client) {
                  if (mqttPingTimer !== null) clearInterval(mqttPingTimer);
                  return;
                }
                void publishMqttEnvelope({ type: 'presence:ping', mode: targetMode });
                if (asPrimary) {
                  void publishMqttEnvelope({ type: 'rtt:self', t: performance.now() });
                }
                const cutoffNow = Date.now();
                for (const [remoteId, lastSeen] of peerLastSeenRef.current.entries()) {
                  if (peerSourceRef.current.get(remoteId) === 'mqtt' && cutoffNow - lastSeen > 22_000) {
                    cleanupPeer(remoteId);
                  }
                }
              }, 3500);
            },
            onMessage: async (rawEnvelope) => {
              if (seq !== connectionSeqRef.current) return;
              let env: { from?: string; iv?: string; ciphertext?: string };
              try {
                env = JSON.parse(rawEnvelope) as { from?: string; iv?: string; ciphertext?: string };
              } catch {
                return;
              }
              if (!env.iv || !env.ciphertext) return;

              const decrypted = await decryptPayload(cleanedCode, targetPasscode, env.iv, env.ciphertext);
              if (!decrypted) return;

              let inner: Record<string, unknown>;
              try {
                inner = JSON.parse(decrypted) as Record<string, unknown>;
              } catch {
                return;
              }

              if (env.from === pid) {
                if (asPrimary && inner.type === 'rtt:self') {
                  const sent = Number(inner.t);
                  if (!Number.isNaN(sent)) {
                    setRttMs(Math.max(1, Math.round(performance.now() - sent)));
                  }
                }
                return;
              }

              const remoteId = String(inner.fromPeerId ?? env.from ?? '');
              if (!remoteId) return;
              const remoteName = String(inner.deviceName ?? 'Unit');
              const remoteAvatar = typeof inner.avatarDataUrl === 'string' ? inner.avatarDataUrl : undefined;
              const remoteMode = inner.mode === 'hotspot' ? 'hotspot' : 'internet';
              const wasKnownPeer = peerLastSeenRef.current.has(remoteId);
              peerLastSeenRef.current.set(remoteId, Date.now());
              if (!peerSourceRef.current.has(remoteId)) {
                peerSourceRef.current.set(remoteId, 'mqtt');
              }

              if (inner.type === 'presence:hello' || inner.type === 'presence:ping') {
                setPeers((prev) => {
                  const existing = prev.find((p) => p.peerId === remoteId);
                  if (existing) {
                    return prev.map((p) =>
                      p.peerId === remoteId
                        ? {
                            ...p,
                            deviceName: remoteName,
                            avatarDataUrl: remoteAvatar ?? p.avatarDataUrl,
                            mode: remoteMode,
                          }
                        : p,
                    );
                  }
                  return [
                    ...prev,
                    {
                      peerId: remoteId,
                      deviceName: remoteName,
                      avatarDataUrl: remoteAvatar,
                      mode: remoteMode,
                      talking: false,
                      joinedAt: Date.now(),
                      status: 'standby',
                      iceType: 'connecting',
                    },
                  ];
                });

                if (inner.type === 'presence:hello' || !wasKnownPeer) {
                  void publishMqttEnvelope({ type: 'presence:ping', mode: targetMode });
                }
                if (!wasKnownPeer || !peerConnectionsRef.current.has(remoteId)) {
                  const initiator = pid < remoteId;
                  void createPeerConnection(remoteId, remoteName, initiator);
                }
                return;
              }

              if (inner.type === 'presence:bye') {
                cleanupPeer(remoteId);
                return;
              }

              // Auto-register peer if offer/message arrives before hello
              setPeers((prev) => {
                if (prev.some((p) => p.peerId === remoteId)) return prev;
                return [
                  ...prev,
                  {
                    peerId: remoteId,
                    deviceName: remoteName,
                    avatarDataUrl: remoteAvatar,
                    mode: remoteMode,
                    talking: false,
                    joinedAt: Date.now(),
                    status: 'standby',
                    iceType: 'connecting',
                  },
                ];
              });
              if (!peerConnectionsRef.current.has(remoteId) && inner.type !== 'rtc:offer') {
                void createPeerConnection(remoteId, remoteName, pid < remoteId);
              }

              await handleSignalingMessage(inner, 'ws-relay');
            },
            onError: () => {
              if (seq !== connectionSeqRef.current) return;
              if (!settled) {
                settled = true;
                if (connectTimeoutId !== null) clearTimeout(connectTimeoutId);
                if (asPrimary) {
                  setConnectError('GENERIC');
                  setConnectionState('disconnected');
                }
                resolve(false);
              }
            },
          });

          mqttRef.current = client;
          client.connect();
          if (!asPrimary) {
            settled = true;
            if (connectTimeoutId !== null) clearTimeout(connectTimeoutId);
            resolve(true);
          }
        });
      } catch {
        if (asPrimary && seq === connectionSeqRef.current) {
          setConnectError('GENERIC');
          setConnectionState('disconnected');
        }
        return false;
      }
    },
    [
      acquireBackgroundProtections,
      cleanupPeer,
      createPeerConnection,
      handleSignalingMessage,
      publishMqttEnvelope,
    ],
  );

  const connectServerlessWss = useCallback(
    async (
      cleanedCode: string,
      targetPasscode: string,
      targetMode: TransportMode,
      seq: number,
    ): Promise<boolean> => {
      // Request microphone in parallel so Android permission dialog never stalls joining the online room
      void ensureLocalMic();
      if (seq !== connectionSeqRef.current) return false;
      const pid =
        myPeerIdRef.current ||
        (crypto.randomUUID
          ? crypto.randomUUID()
          : `wl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
      myPeerIdRef.current = pid;
      setMyPeerId(pid);
      return attachMqttBridge(cleanedCode, targetPasscode, targetMode, seq, pid, true);
    },
    [attachMqttBridge, ensureLocalMic],
  );

  const lanRoomMessageHandlerRef = useRef<((pkt: Record<string, unknown>) => Promise<void>) | null>(null);

  const connectHotspotLan = useCallback(
    async (cleanedCode: string, targetPasscode: string, seq: number): Promise<boolean> => {
      const expectedRoomTag = shortTag(`R:${cleanedCode}`);
      const expectedPassTag = shortTag(`P:${cleanedCode}:${targetPasscode}`);
      const existingLanRoom = lanSeenRoomsRef.current.get(expectedRoomTag);
      if (
        existingLanRoom &&
        Date.now() - existingLanRoom.seenAt < 20_000 &&
        existingLanRoom.passTag !== expectedPassTag
      ) {
        shouldStayConnectedRef.current = false;
        setConnectError('WRONG_PASSCODE');
        setConnectionState('disconnected');
        return false;
      }

      await ensureLocalMic();
      if (seq !== connectionSeqRef.current) return false;

      const pid = myRadarId;
      myPeerIdRef.current = pid;
      setMyPeerId(pid);
      lanHotspotActiveRef.current = true;

      lanRoomMessageHandlerRef.current = async (pkt: Record<string, unknown>) => {
        if (seq !== connectionSeqRef.current || !lanHotspotActiveRef.current) return;
        if (pkt.roomTag !== expectedRoomTag || pkt.passTag !== expectedPassTag) return;
        if (typeof pkt.iv !== 'string' || typeof pkt.ciphertext !== 'string') return;
        const decrypted = await decryptPayload(cleanedCode, targetPasscode, pkt.iv, pkt.ciphertext);
        if (!decrypted) return;

        let inner: Record<string, unknown>;
        try {
          inner = JSON.parse(decrypted) as Record<string, unknown>;
        } catch {
          return;
        }
        const remoteId = String(inner.fromPeerId ?? pkt.from ?? '');
        if (!remoteId || remoteId === pid) return;
        const remoteName = String(inner.deviceName ?? 'Hotspot Peer');
        const remoteAvatar = typeof inner.avatarDataUrl === 'string' ? inner.avatarDataUrl : undefined;
        const wasKnownLanPeer = peerLastSeenRef.current.has(remoteId);
        peerLastSeenRef.current.set(remoteId, Date.now());

        if (inner.type === 'presence:hello' || inner.type === 'presence:ping') {
          setPeers((prev) => {
            const existing = prev.find((p) => p.peerId === remoteId);
            if (existing) {
              return prev.map((p) =>
                p.peerId === remoteId
                  ? {
                      ...p,
                      deviceName: remoteName,
                      avatarDataUrl: remoteAvatar ?? p.avatarDataUrl,
                      mode: 'hotspot',
                    }
                  : p,
              );
            }
            return [
              ...prev,
              {
                peerId: remoteId,
                deviceName: remoteName,
                avatarDataUrl: remoteAvatar,
                mode: 'hotspot',
                talking: false,
                joinedAt: Date.now(),
                status: 'standby',
                iceType: 'local-lan',
              },
            ];
          });

          if (inner.type === 'presence:hello' || !wasKnownLanPeer) {
            void publishLanRoomEnvelope({ type: 'presence:ping', mode: 'hotspot' });
          }
          if (!wasKnownLanPeer || !peerConnectionsRef.current.has(remoteId)) {
            const initiator = pid < remoteId;
            void createPeerConnection(remoteId, remoteName, initiator);
          }
          return;
        }

        if (inner.type === 'presence:bye') {
          cleanupPeer(remoteId);
          return;
        }

        // Auto-register peer if data/offer arrived before hello
        setPeers((prev) => {
          if (prev.some((p) => p.peerId === remoteId)) return prev;
          return [
            ...prev,
            {
              peerId: remoteId,
              deviceName: remoteName,
              avatarDataUrl: remoteAvatar,
              mode: 'hotspot',
              talking: false,
              joinedAt: Date.now(),
              status: 'standby',
              iceType: 'local-lan',
            },
          ];
        });
        if (!peerConnectionsRef.current.has(remoteId) && inner.type !== 'rtc:offer') {
          void createPeerConnection(remoteId, remoteName, pid < remoteId);
        }

        await handleSignalingMessage(inner, 'webrtc');
      };

      setConnectionState('connected');
      setConnectError(null);
      setRttMs(4);
      acquireBackgroundProtections(cleanedCode);

      // Active TCP/UDP LAN subnet sweep + 3-packet hello burst so Hotspot Host (Wi-Fi client OFF) and Guests link immediately
      try {
        getNativeBridge()?.scanLanRadar?.(
          JSON.stringify({
            type: 'PRESENCE',
            radarId: myRadarId,
            deviceName: deviceNameRef.current,
            mode: 'hotspot',
            channelHint: cleanedCode,
          }),
        );
      } catch {
        // non-native
      }
      void publishLanRoomEnvelope({ type: 'presence:hello', mode: 'hotspot' });
      window.setTimeout(() => {
        if (seq === connectionSeqRef.current && lanHotspotActiveRef.current) {
          void publishLanRoomEnvelope({ type: 'presence:hello', mode: 'hotspot' });
        }
      }, 350);
      window.setTimeout(() => {
        if (seq === connectionSeqRef.current && lanHotspotActiveRef.current) {
          void publishLanRoomEnvelope({ type: 'presence:hello', mode: 'hotspot' });
        }
      }, 900);

      if (pingIntervalRef.current) clearInterval(pingIntervalRef.current);
      pingIntervalRef.current = window.setInterval(() => {
        if (seq !== connectionSeqRef.current || !lanHotspotActiveRef.current) return;
        void publishLanRoomEnvelope({ type: 'presence:ping', mode: 'hotspot' });
        const now = Date.now();
        for (const [remoteId, lastSeen] of peerLastSeenRef.current.entries()) {
          if (now - lastSeen > 18_000) {
            cleanupPeer(remoteId);
          }
        }
      }, 2500);

      return true;
    },
    [
      acquireBackgroundProtections,
      cleanupPeer,
      createPeerConnection,
      ensureLocalMic,
      handleSignalingMessage,
      myRadarId,
      publishLanRoomEnvelope,
    ],
  );

  const connectRef = useRef<
    ((code: string, pass: string, targetMode: TransportMode) => Promise<boolean>) | null
  >(null);

  const openServerWebSocket = useCallback(
    async (
      cleanedCode: string,
      targetPasscode: string,
      targetMode: TransportMode,
      seq: number,
      hasCustomServer: boolean,
      preferredPeerId?: string,
    ): Promise<'ok' | 'auth_error' | 'fallback_mqtt' | 'cancelled'> => {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (authToken) headers.Authorization = `Bearer ${authToken}`;

      const joinAbort = new AbortController();
      const joinTimer = window.setTimeout(() => joinAbort.abort(), 5000);
      let res: Response;
      try {
        res = await fetch(resolveApiUrl('/api/channels/join'), {
          method: 'POST',
          headers,
          signal: joinAbort.signal,
          body: JSON.stringify({
            channelCode: cleanedCode,
            passcode: targetPasscode,
            deviceName: deviceNameRef.current,
            avatarDataUrl: avatarRef.current,
            mode: targetMode,
            ...(preferredPeerId ? { preferredPeerId } : {}),
          }),
        });
      } catch {
        clearTimeout(joinTimer);
        if (seq !== connectionSeqRef.current) return 'cancelled';
        if (!hasCustomServer) {
          return 'fallback_mqtt';
        }
        shouldStayConnectedRef.current = false;
        setConnectionState('disconnected');
        setConnectError('GENERIC');
        return 'auth_error';
      }
      clearTimeout(joinTimer);

      if (seq !== connectionSeqRef.current) return 'cancelled';

      if (res.status === 404 && !hasCustomServer) {
        return 'fallback_mqtt';
      }

      let data: {
        error?: string;
        roomToken?: string;
        peerId?: string;
        channelCode?: string;
      } = {};
      try {
        data = (await res.json()) as typeof data;
      } catch {
        if (!hasCustomServer) {
          return 'fallback_mqtt';
        }
        shouldStayConnectedRef.current = false;
        setConnectionState('disconnected');
        setConnectError('GENERIC');
        return 'auth_error';
      }

      if (!res.ok || !data.roomToken) {
        if (res.status === 404 && !hasCustomServer) {
          return 'fallback_mqtt';
        }
        shouldStayConnectedRef.current = false;
        try {
          localStorage.removeItem(SESSION_STORAGE_KEY);
        } catch {
          // ignore
        }
        setConnectionState('disconnected');
        setConnectError(data.error ?? 'GENERIC');
        return 'auth_error';
      }

      if (data.peerId) {
        myPeerIdRef.current = data.peerId;
        setMyPeerId(data.peerId);
      }

      // Start multi-relay serverless bridge immediately in parallel when no custom server is forced
      if (!hasCustomServer && targetMode === 'internet' && !mqttRef.current && myPeerIdRef.current) {
        void attachMqttBridge(cleanedCode, targetPasscode, targetMode, seq, myPeerIdRef.current, false);
      }

      const ws = new WebSocket(resolveWsUrl(`/ws?token=${encodeURIComponent(data.roomToken)}`));
      wsRef.current = ws;
      let wsOpenedOnce = false;
      const promoteFallbackBridge = () => {
        wsRef.current = null;
        if (mqttRef.current?.isOpen()) {
          setConnectionState('connected');
          setConnectError(null);
          acquireBackgroundProtections(cleanedCode);
        } else {
          mqttRef.current?.close();
          mqttRef.current = null;
          void attachMqttBridge(
            cleanedCode,
            targetPasscode,
            targetMode,
            seq,
            myPeerIdRef.current || `wl-${Date.now().toString(36)}`,
            true,
          );
        }
      };
      const wsHandshakeWatchdog = !hasCustomServer
        ? window.setTimeout(() => {
            if (seq === connectionSeqRef.current && wsRef.current === ws && !wsOpenedOnce) {
              try {
                ws.close();
              } catch {
                // ignore
              }
              promoteFallbackBridge();
            }
          }, 3500)
        : null;

      ws.onopen = () => {
        wsOpenedOnce = true;
        if (wsHandshakeWatchdog !== null) clearTimeout(wsHandshakeWatchdog);
        if (seq !== connectionSeqRef.current || wsRef.current !== ws) {
          ws.close();
          return;
        }
        setConnectionState('connected');
        setConnectError(null);
        acquireBackgroundProtections(cleanedCode);
        if (pingIntervalRef.current) clearInterval(pingIntervalRef.current);
        pingIntervalRef.current = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping', t: performance.now() }));
          }
        }, 4000);
        ws.send(JSON.stringify({ type: 'ping', t: performance.now() }));

        if (!hasCustomServer && targetMode === 'internet' && !mqttRef.current && myPeerIdRef.current) {
          void attachMqttBridge(cleanedCode, targetPasscode, targetMode, seq, myPeerIdRef.current, false);
        }
      };

      ws.onmessage = async (event) => {
        if (seq !== connectionSeqRef.current || wsRef.current !== ws) return;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(String(event.data)) as Record<string, unknown>;
        } catch {
          return;
        }

        const type = msg.type;
        if (type === 'pong') {
          const sent = Number(msg.t);
          if (!Number.isNaN(sent)) {
            setRttMs(Math.max(1, Math.round(performance.now() - sent)));
          }
          return;
        }

        if (type === 'room:init') {
          const pid = String(msg.peerId);
          myPeerIdRef.current = pid;
          setMyPeerId(pid);
          const list = (msg.peers as PeerInfo[]) ?? [];
          const others = list.filter((p) => p.peerId !== pid);
          for (const other of others) {
            peerSourceRef.current.set(other.peerId, 'ws');
          }
          setPeers((prev) => {
            const merged = new Map<string, PeerInfo>();
            for (const p of prev) {
              if (peerSourceRef.current.get(p.peerId) === 'mqtt') merged.set(p.peerId, p);
            }
            for (const other of others) {
              const existing = prev.find((x) => x.peerId === other.peerId);
              merged.set(other.peerId, {
                ...other,
                iceType: existing?.iceType ?? 'connecting',
                p2pState: existing?.p2pState,
              });
            }
            return Array.from(merged.values());
          });
          for (const other of others) {
            const initiator = pid < other.peerId;
            void createPeerConnection(other.peerId, other.deviceName, initiator);
          }
          return;
        }

        if (type === 'peer:joined') {
          const peer = msg.peer as PeerInfo;
          if (!peer || peer.peerId === myPeerIdRef.current) return;
          peerSourceRef.current.set(peer.peerId, 'ws');
          setPeers((prev) => {
            if (prev.some((p) => p.peerId === peer.peerId)) return prev;
            return [...prev, { ...peer, iceType: 'connecting' }];
          });
          const initiator = (myPeerIdRef.current ?? '') < peer.peerId;
          void createPeerConnection(peer.peerId, peer.deviceName, initiator);
          return;
        }

        if (type === 'peer:updated') {
          const peer = msg.peer as PeerInfo;
          setPeers((prev) => prev.map((p) => (p.peerId === peer.peerId ? { ...p, ...peer } : p)));
          return;
        }

        if (type === 'peer:left') {
          cleanupPeer(String(msg.peerId));
          return;
        }

        await handleSignalingMessage(msg, 'ws-relay');
      };

      ws.onclose = () => {
        if (wsHandshakeWatchdog !== null) clearTimeout(wsHandshakeWatchdog);
        if (seq !== connectionSeqRef.current || wsRef.current !== ws) return;
        if (!wsOpenedOnce && !hasCustomServer) {
          promoteFallbackBridge();
          return;
        }
        if (shouldStayConnectedRef.current) {
          // Keep UI connected if MQTT/relay bridge is open, otherwise show brief reconnecting and preserve peerId/WebRTC!
          if (!mqttRef.current?.isOpen()) {
            setConnectionState('connecting');
          }
          if (reconnectTimerRef.current === null) {
            reconnectTimerRef.current = window.setTimeout(() => {
              reconnectTimerRef.current = null;
              if (seq !== connectionSeqRef.current || !shouldStayConnectedRef.current) return;
              const { code, pass, mode: m } = channelRef.current;
              void openServerWebSocket(
                code,
                pass,
                m,
                seq,
                hasCustomServer,
                myPeerIdRef.current ?? undefined,
              ).catch(() => {
                if (seq === connectionSeqRef.current && shouldStayConnectedRef.current) {
                  void connectRef.current?.(code, pass, m);
                }
              });
            }, 1500);
          }
        } else {
          setConnectionState('disconnected');
        }
      };

      ws.onerror = () => {
        if (seq !== connectionSeqRef.current || wsRef.current !== ws) return;
        if (!shouldStayConnectedRef.current) {
          setConnectError('GENERIC');
          setConnectionState('disconnected');
        }
      };

      return 'ok';
    },
    [
      acquireBackgroundProtections,
      attachMqttBridge,
      authToken,
      cleanupPeer,
      createPeerConnection,
      handleSignalingMessage,
    ],
  );

  const connect = useCallback(
    async (targetChannelCode: string, targetPasscode: string, targetMode: TransportMode) => {
      unlockAudioPlayback();
      if (activeSessionStartRef.current) {
        commitActiveSessionToHistory(true);
      }
      teardownTransportOnly();
      const seq = connectionSeqRef.current;
      setConnectError(null);
      setConnectionState('connecting');

      const cleanedCode = normalizeChannelCodeInput(targetChannelCode);
      const cleanedPass = normalizePasscodeInput(targetPasscode);
      if (cleanedCode.length < 2) {
        shouldStayConnectedRef.current = false;
        setConnectionState('disconnected');
        setConnectError('INVALID_CHANNEL');
        return false;
      }
      if (cleanedPass.length < 4 || cleanedPass.length > 64) {
        shouldStayConnectedRef.current = false;
        setConnectionState('disconnected');
        setConnectError('INVALID_PASSCODE');
        return false;
      }

      channelRef.current = { code: cleanedCode, pass: cleanedPass, mode: targetMode };
      setChannelCode(cleanedCode);
      setPasscode(cleanedPass);
      setMode(targetMode);
      shouldStayConnectedRef.current = true;
      try {
        localStorage.setItem(
          SESSION_STORAGE_KEY,
          JSON.stringify({ channelCode: cleanedCode, passcode: cleanedPass, mode: targetMode } satisfies SavedSession),
        );
      } catch {
        // ignore
      }

      const hasCustomServer = Boolean(getCustomServerUrl());
      const hasNativeLan = Boolean(getNativeBridge()?.broadcastLanRadar);

      // 1. Offline Hotspot Mode on Android APK -> Direct LAN Hub (zero internet dependency)
      if (targetMode === 'hotspot' && hasNativeLan && !hasCustomServer) {
        return connectHotspotLan(cleanedCode, cleanedPass, seq);
      }

      // 2. Native Capacitor APK without custom server -> Unified Multi-Relay Hub + WebRTC
      if (!hasCustomServer && isNativeCapacitorOrigin()) {
        const ok = await connectServerlessWss(cleanedCode, cleanedPass, targetMode, seq);
        if (!ok && seq === connectionSeqRef.current) {
          shouldStayConnectedRef.current = false;
        }
        return ok;
      }

      // 3. Web / PWA / Custom Server -> First-party Express WebSocket + background MQTT/Nostr bridge
      try {
        void ensureLocalMic();
        if (seq !== connectionSeqRef.current) return false;

        const outcome = await openServerWebSocket(
          cleanedCode,
          cleanedPass,
          targetMode,
          seq,
          hasCustomServer,
        );
        if (outcome === 'ok') return true;
        if (outcome === 'fallback_mqtt') {
          return connectServerlessWss(cleanedCode, cleanedPass, targetMode, seq);
        }
        return false;
      } catch {
        if (seq !== connectionSeqRef.current) return false;
        if (!hasCustomServer) {
          return connectServerlessWss(cleanedCode, cleanedPass, targetMode, seq);
        }
        setConnectError('GENERIC');
        setConnectionState('disconnected');
        return false;
      }
    },
    [
      commitActiveSessionToHistory,
      connectHotspotLan,
      connectServerlessWss,
      ensureLocalMic,
      openServerWebSocket,
      teardownTransportOnly,
    ],
  );

  useEffect(() => {
    connectRef.current = connect;
  }, [connect]);

  // 1-Tap Reconnect for Trusted Contact (Zero Password Typing!)
  const connectTrustedContact = useCallback(
    async (contact: TrustedContact) => {
      return connect(contact.channelCode, contact.passcode, contact.mode);
    },
    [connect],
  );

  const acceptCallInvite = useCallback(async (passcodeOverride?: string): Promise<{ joined: boolean; needsPasscode: boolean }> => {
    const invite = incomingCallInvite;
    if (!invite) return { joined: false, needsPasscode: false };
    const matchingTrusted = trustedContacts.find(
      (c) => c.channelCode === invite.channelCode || c.radarId === invite.fromRadarId,
    );
    const cleanOverride = passcodeOverride ? normalizePasscodeInput(passcodeOverride) : '';
    const passToUse = cleanOverride || invite.passcode || matchingTrusted?.passcode || '';
    if (passToUse.length >= 4) {
      const ok = await connect(invite.channelCode, passToUse, invite.mode);
      if (ok) {
        setIncomingCallInvite(null);
      }
      return { joined: ok, needsPasscode: !ok };
    }
    setChannelCode(invite.channelCode);
    setMode(invite.mode);
    return { joined: false, needsPasscode: true };
  }, [connect, incomingCallInvite, trustedContacts]);

  const dismissCallInvite = useCallback(() => {
    setIncomingCallInvite(null);
  }, []);

  // Auto-restore active channel session on mount unless user explicitly disconnected
  useEffect(() => {
    try {
      const raw = localStorage.getItem(SESSION_STORAGE_KEY);
      if (raw) {
        const saved = JSON.parse(raw) as Partial<SavedSession>;
        if (saved.channelCode && saved.passcode && saved.mode) {
          setChannelCode(saved.channelCode);
          setPasscode(saved.passcode);
          setMode(saved.mode);
          void connectRef.current?.(saved.channelCode, saved.passcode, saved.mode);
        }
      }
    } catch {
      // Ignore invalid saved session
    }
  }, []);

  // Save active history on pagehide/beforeunload & auto-heal on foreground return
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'visible' && shouldStayConnectedRef.current) {
        try {
          const ctx = getAudioContext();
          if (ctx.state === 'suspended') void ctx.resume();
        } catch {
          // ignore
        }
        acquireBackgroundProtections(channelRef.current.code);
        if (mqttRef.current) {
          mqttRef.current.ensureConnected();
        } else if (wsRef.current && wsRef.current.readyState !== WebSocket.OPEN && wsRef.current.readyState !== WebSocket.CONNECTING) {
          const { code, pass, mode: m } = channelRef.current;
          void connectRef.current?.(code, pass, m);
        }
      }
    };
    const onPageHide = () => {
      if (activeSessionStartRef.current) {
        commitActiveSessionToHistory(false);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [acquireBackgroundProtections, commitActiveSessionToHistory]);

  const acquireLensStream = useCallback(
    async (
      facing: 'user' | 'environment',
      lens: LensMode = 'standard',
      zoom = 1.0,
      overrideDeviceId?: string,
    ) => {
      const cfg = cameraSettingsRef.current;
      const flashMode = cfg?.flashMode ?? (cfg?.torchEnabled ? 'always-on' : 'off');
      const torchActive = facing === 'environment' && flashMode === 'always-on';
      return acquireHardwareLensStream({
        facing,
        lensMode: lens,
        zoomLevel: zoom,
        torchEnabled: torchActive,
        preferTorch: torchActive,
        resolutionPreset: cfg?.resolutionPreset ?? (cfg?.highResVideo ? '1080p' : '720p'),
        customRearDeviceId: overrideDeviceId !== undefined ? (overrideDeviceId || undefined) : cfg?.customRearDeviceId,
        purpose: 'call',
        withAudio: false,
      });
    },
    [],
  );

  const releaseActiveLocalVideo = useCallback(async () => {
    if (videoFallbackElRef.current) {
      videoFallbackElRef.current.srcObject = null;
    }
    if (localVideoStreamRef.current) {
      for (const oldTrack of localVideoStreamRef.current.getTracks()) {
        oldTrack.stop();
      }
      localVideoStreamRef.current = null;
      setLocalVideoStream(null);
      // Android Camera2 HAL needs a brief gap to release a physical rear sensor before opening Ultra-Wide / Macro
      await new Promise((r) => setTimeout(r, 160));
    }
  }, []);

  const updateCallCameraTelemetry = useCallback((res: Awaited<ReturnType<typeof acquireHardwareLensStream>>) => {
    setCallCameraInfo({
      width: res.actualWidth,
      height: res.actualHeight,
      zoom: res.appliedZoom,
      label: res.activeLabel,
      activeDeviceId: res.activeDeviceId,
      torchSupported: res.torchSupported,
      minZoom: res.minZoom,
      maxZoom: res.maxZoom,
      rearCameras: res.rearCameras.map((c) => ({ deviceId: c.deviceId, label: c.label })),
    });
  }, []);

  const toggleVideoCall = useCallback(async () => {
    if (isVideoCallActive) {
      await stopLocalVideo();
      return;
    }

    try {
      const activeLens = cameraSettingsRef.current?.lensMode ?? 'standard';
      const activeZoom = cameraSettingsRef.current?.zoomLevel ?? 1.0;
      const res = await acquireLensStream(callFacingMode, activeLens, activeZoom);
      const stream = res.stream;
      localVideoStreamRef.current = stream;
      setLocalVideoStream(stream);
      updateCallCameraTelemetry(res);
      skipNextLiveSwitchRef.current = true;
      setIsVideoCallActive(true);
      activeSessionHadVideoRef.current = true;

      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack) {
        for (const [remoteId, pc] of peerConnectionsRef.current.entries()) {
          const existingVideoSender = pc.getSenders().find((s) => s.track?.kind === 'video');
          if (existingVideoSender) {
            await existingVideoSender.replaceTrack(videoTrack);
            applyHighBitrateVideoParams(pc);
          } else {
            pc.addTrack(videoTrack, stream);
            await renegotiatePeer(pc, remoteId);
          }
        }
        if (offlinePcRef.current) {
          const pc = offlinePcRef.current;
          const existing = pc.getSenders().find((s) => s.track?.kind === 'video');
          if (existing) {
            await existing.replaceTrack(videoTrack);
          } else {
            pc.addTrack(videoTrack, stream);
          }
        }
      }

      sendSignal({ type: 'video:state', active: true });

      const previewEl = document.createElement('video');
      previewEl.muted = true;
      previewEl.playsInline = true;
      previewEl.srcObject = stream;
      void previewEl.play().catch(() => {});
      videoFallbackElRef.current = previewEl;

      videoFallbackTimerRef.current = window.setInterval(async () => {
        if (!localVideoStreamRef.current) return;
        const anyWithoutP2P =
          peers.length > 0 &&
          Array.from(peerConnectionsRef.current.values()).some((pc) => pc.connectionState !== 'connected');
        if (!anyWithoutP2P) return;
        try {
          if (previewEl.readyState >= 2) {
            const lm = cameraSettingsRef.current?.lensMode ?? 'standard';
            const lz = lm === 'wide' ? 1 : (cameraSettingsRef.current?.zoomLevel ?? 1);
            const frameUrl = await compressVideoFrameToDataUrl(previewEl, 640, 0.75, lz);
            sendSignal({ type: 'video:frame', data: frameUrl });
          }
        } catch {
          // ignore frame capture error
        }
      }, 240);
    } catch {
      setMicError('CAM_DENIED');
    }
  }, [acquireLensStream, callFacingMode, isVideoCallActive, peers.length, renegotiatePeer, sendSignal, stopLocalVideo, updateCallCameraTelemetry]);

  const flipCallCamera = useCallback(async () => {
    setCallFacingMode((prev) => (prev === 'user' ? 'environment' : 'user'));
  }, []);

  // Serialized live switch for Wide / Macro / Front-Rear / Resolution / Rear-Sensor during active video call
  useEffect(() => {
    if (!isVideoCallActive || !cameraSettings) return;
    if (skipNextLiveSwitchRef.current) {
      skipNextLiveSwitchRef.current = false;
      return;
    }
    let cancelled = false;
    callCameraLockRef.current = callCameraLockRef.current.then(async () => {
      if (cancelled) return;
      try {
        await releaseActiveLocalVideo();
        if (cancelled) return;
        const res = await acquireLensStream(
          callFacingMode,
          cameraSettings.lensMode,
          cameraSettings.zoomLevel,
          cameraSettings.customRearDeviceId ?? '',
        );
        const nextStream = res.stream;
        if (cancelled) {
          for (const tr of nextStream.getTracks()) tr.stop();
          return;
        }
        const newTrack = nextStream.getVideoTracks()[0];
        if (!newTrack) return;
        localVideoStreamRef.current = nextStream;
        setLocalVideoStream(nextStream);
        updateCallCameraTelemetry(res);
        if (videoFallbackElRef.current) {
          videoFallbackElRef.current.srcObject = nextStream;
          void videoFallbackElRef.current.play().catch(() => {});
        }
        for (const pc of peerConnectionsRef.current.values()) {
          const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
          if (sender) {
            await sender.replaceTrack(newTrack);
            applyHighBitrateVideoParams(pc);
          }
        }
        if (offlinePcRef.current) {
          const sender = offlinePcRef.current.getSenders().find((s) => s.track?.kind === 'video');
          if (sender) {
            await sender.replaceTrack(newTrack);
          }
        }
      } catch {
        // ignore if camera HAL busy
      }
    });
    return () => {
      cancelled = true;
    };
  }, [
    acquireLensStream,
    callFacingMode,
    cameraSettings?.lensMode,
    cameraSettings?.resolutionPreset,
    cameraSettings?.customRearDeviceId,
    isVideoCallActive,
    releaseActiveLocalVideo,
    updateCallCameraTelemetry,
  ]);

  // Apply zoom/LED flash constraints live during active video call (including Auto low-light detection)
  useEffect(() => {
    if (!isVideoCallActive || !cameraSettings || !localVideoStreamRef.current) return;
    const track = localVideoStreamRef.current.getVideoTracks()[0];
    if (!track) return;

    const flashMode = cameraSettings.flashMode ?? (cameraSettings.torchEnabled ? 'always-on' : 'off');
    const isRear = callFacingMode === 'environment';
    const wantTorch = isRear && flashMode === 'always-on';

    void applyLiveLensConstraints(track, {
      lensMode: cameraSettings.lensMode,
      zoomLevel: cameraSettings.zoomLevel,
      torchEnabled: wantTorch,
      resolutionPreset: cameraSettings.resolutionPreset,
      purpose: 'call',
    }).then((info) => {
      setCallCameraInfo((prev) =>
        prev
          ? {
              ...prev,
              width: info.actualWidth || prev.width,
              height: info.actualHeight || prev.height,
              zoom: info.appliedZoom,
              torchSupported: info.torchSupported,
              minZoom: info.minZoom,
              maxZoom: info.maxZoom,
            }
          : prev,
      );
    });

    if (isRear && flashMode === 'auto') {
      let autoTorchOn = false;
      const timer = window.setInterval(() => {
        const curTrack = localVideoStreamRef.current?.getVideoTracks()[0];
        const luma = estimateVideoBrightness(videoFallbackElRef.current);
        if (!autoTorchOn && luma < 72) {
          autoTorchOn = true;
          void setTrackTorch(curTrack, true);
        } else if (autoTorchOn && luma > 118) {
          autoTorchOn = false;
          void setTrackTorch(curTrack, false);
        }
      }, 1300);
      return () => {
        clearInterval(timer);
        void setTrackTorch(localVideoStreamRef.current?.getVideoTracks()[0], false);
      };
    }
  }, [
    callFacingMode,
    cameraSettings?.zoomLevel,
    cameraSettings?.torchEnabled,
    cameraSettings?.flashMode,
    cameraSettings?.lensMode,
    isVideoCallActive,
  ]);

  const startTalking = useCallback(
    async (sourceMode: 'ptt' | 'openMic' | 'vox' = 'ptt') => {
      talkWantRef.current = true;
      if (sourceMode === 'ptt') {
        manualPttHeldRef.current = true;
      }
      const wasTalking = isTalkingRef.current;
      isTalkingRef.current = true;
      setIsTalking(true);
      if (sourceMode === 'ptt' && !wasTalking) {
        playPttStartCue();
      }

      const stream = await ensureLocalMic();
      if (!stream) {
        if (!audioSettingsRef.current.openMic) {
          talkWantRef.current = false;
          manualPttHeldRef.current = false;
          isTalkingRef.current = false;
          setIsTalking(false);
        }
        return;
      }

      // Guard against quick PTT release while waiting for mic permission / getUserMedia
      if (!talkWantRef.current && !audioSettingsRef.current.openMic) {
        for (const track of stream.getAudioTracks()) {
          track.enabled = false;
        }
        isTalkingRef.current = false;
        setIsTalking(false);
        return;
      }

      for (const track of stream.getAudioTracks()) {
        track.enabled = true;
      }
      startSpectrumLoop();

      sendSignal({ type: 'ptt:state', talking: true, peerId: myPeerIdRef.current });
      if (offlineDcRef.current?.readyState === 'open') {
        offlineDcRef.current.send(
          JSON.stringify({ type: 'ptt:state', talking: true, deviceName: deviceNameRef.current }),
        );
      }

      const hasSignaling =
        wsRef.current?.readyState === WebSocket.OPEN ||
        Boolean(mqttRef.current) ||
        lanHotspotActiveRef.current;

      if (hasSignaling && !pcmProcessorRef.current) {
        try {
          const ctx = getAudioContext();
          if (ctx.state === 'suspended') {
            await ctx.resume();
          }
          if (!talkWantRef.current && !audioSettingsRef.current.openMic) return;

          const source = ctx.createMediaStreamSource(stream);
          // 1024 frames (~21ms @ 48kHz) + 80ms batch + 8-bit mu-law cuts latency & relay bandwidth >50%
          const processor = ctx.createScriptProcessor(1024, 1, 1);
          const q = audioSettingsRef.current.audioQuality;
          const targetRate = q === 'ultra' ? 16000 : q === 'standard' ? 8000 : 12000;
          const batchSamples = Math.round(targetRate * 0.08);
          const ratio = Math.max(1, ctx.sampleRate / targetRate);
          pcmAccumRef.current = [];

          const flushMuLawPacket = (samples: number[]) => {
            if (samples.length === 0) return;
            const ulaw = encodeMuLawBuffer(samples);
            let bin = '';
            for (let i = 0; i < ulaw.length; i++) bin += String.fromCharCode(ulaw[i]);
            const payload = {
              type: 'audio:pcm',
              codec: 'ulaw',
              rate: targetRate,
              data: btoa(bin),
            };
            let needRelay = false;
            for (const [peerId, pc] of peerConnectionsRef.current.entries()) {
              const mediaReady =
                pc.connectionState === 'connected' &&
                (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed');
              if (!mediaReady) {
                const dc = dataChannelsRef.current.get(peerId);
                if (dc?.readyState === 'open' && dc.bufferedAmount < 64_000) {
                  try {
                    dc.send(JSON.stringify(payload));
                    continue;
                  } catch {
                    // fall back to relay
                  }
                }
                needRelay = true;
              }
            }
            if (needRelay) {
              sendSignal(payload, { fastOnly: true });
            }
          };

          processor.onaudioprocess = (ev) => {
            if (!isTalkingRef.current && !audioSettingsRef.current.openMic) return;
            if (peerConnectionsRef.current.size === 0) return;

            const input = ev.inputBuffer.getChannelData(0);
            const outLen = Math.floor(input.length / ratio);
            for (let i = 0; i < outLen; i++) {
              const s = Math.max(-1, Math.min(1, input[Math.floor(i * ratio)] ?? 0));
              pcmAccumRef.current.push(s);
            }

            if (pcmAccumRef.current.length >= batchSamples) {
              const chunk = pcmAccumRef.current.splice(0, batchSamples);
              flushMuLawPacket(chunk);
            }
          };

          const silentGain = ctx.createGain();
          silentGain.gain.value = 0;
          source.connect(processor);
          processor.connect(silentGain);
          silentGain.connect(ctx.destination);
          pcmSourceRef.current = source;
          pcmProcessorRef.current = processor;
        } catch {
          // Fallback PCM stream optional
        }
      }
    },
    [ensureLocalMic, sendSignal, startSpectrumLoop],
  );

  const stopTalking = useCallback(
    (options?: { silent?: boolean }) => {
      talkWantRef.current = false;
      manualPttHeldRef.current = false;
      if (!isTalkingRef.current) {
        setIsTalking(false);
        return;
      }
      isTalkingRef.current = false;
      setIsTalking(false);

      if (audioSettingsRef.current.rogerBeep && !options?.silent) {
        playRogerBeep();
      }

      if (localStreamRef.current && !audioSettingsRef.current.openMic) {
        for (const track of localStreamRef.current.getAudioTracks()) {
          track.enabled = false;
        }
      }
      if (!audioSettingsRef.current.openMic) {
        stopSpectrumLoop();
        if (pcmProcessorRef.current) {
          pcmProcessorRef.current.disconnect();
          pcmProcessorRef.current.onaudioprocess = null;
          pcmProcessorRef.current = null;
        }
        if (pcmSourceRef.current) {
          pcmSourceRef.current.disconnect();
          pcmSourceRef.current = null;
        }
        pcmAccumRef.current = [];
      }

      sendSignal({ type: 'ptt:state', talking: false, peerId: myPeerIdRef.current });
      if (offlineDcRef.current?.readyState === 'open') {
        offlineDcRef.current.send(
          JSON.stringify({ type: 'ptt:state', talking: false, deviceName: deviceNameRef.current }),
        );
      }
    },
    [sendSignal, stopSpectrumLoop],
  );

  useEffect(() => {
    const isLinkReady = connectionState === 'connected' || offlineConnected;
    if (!isLinkReady) return;
    if (audioSettings.openMic) {
      void startTalking('openMic');
    } else if (!audioSettings.voxEnabled && isTalkingRef.current) {
      stopTalking();
    } else if (!audioSettings.voxEnabled && talkWantRef.current) {
      talkWantRef.current = false;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audioSettings.openMic, audioSettings.voxEnabled, connectionState, offlineConnected]);

  // Voice-Activated Transmission (VOX): monitors a cloned local mic track cleanly without leaking audio when idle
  useEffect(() => {
    const isLinkReady = connectionState === 'connected' || offlineConnected;
    const voxActive = isLinkReady && Boolean(audioSettings.voxEnabled) && !audioSettings.openMic;

    if (!voxActive) {
      if (voxLoopTimerRef.current !== null) {
        clearInterval(voxLoopTimerRef.current);
        voxLoopTimerRef.current = null;
      }
      if (voxSourceRef.current) {
        try {
          voxSourceRef.current.disconnect();
        } catch {
          // ignore
        }
        voxSourceRef.current = null;
      }
      voxAnalyserRef.current = null;
      if (voxMonitorTrackRef.current) {
        voxMonitorTrackRef.current.stop();
        voxMonitorTrackRef.current = null;
      }
      voxStateRef.current = createVoxDetectorState();
      return;
    }

    let cancelled = false;
    voxStateRef.current = createVoxDetectorState();

    const initVox = async () => {
      const baseStream = await ensureLocalMic();
      if (cancelled || !baseStream) return;
      const baseTrack = baseStream.getAudioTracks()[0];
      if (!baseTrack) return;

      const monitorTrack = baseTrack.clone();
      monitorTrack.enabled = true;
      voxMonitorTrackRef.current = monitorTrack;
      const monitorStream = new MediaStream([monitorTrack]);

      try {
        const ctx = getAudioContext();
        if (ctx.state === 'suspended') {
          void ctx.resume().catch(() => {});
        }
        const source = ctx.createMediaStreamSource(monitorStream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        voxSourceRef.current = source;
        voxAnalyserRef.current = analyser;

        const timeData = new Float32Array(analyser.fftSize);
        let wasSpeaking = false;

        voxLoopTimerRef.current = window.setInterval(() => {
          if (cancelled || !voxAnalyserRef.current) return;
          voxAnalyserRef.current.getFloatTimeDomainData(timeData);
          let sumSq = 0;
          for (let i = 0; i < timeData.length; i++) {
            const v = timeData[i];
            sumSq += v * v;
          }
          const rms = Math.sqrt(sumSq / timeData.length);
          const speaking = stepVoxDetector(voxStateRef.current, rms, Date.now(), 950);
          if (speaking && !wasSpeaking) {
            wasSpeaking = true;
            void startTalking('vox');
          } else if (!speaking && wasSpeaking) {
            wasSpeaking = false;
            if (!manualPttHeldRef.current) {
              stopTalking({ silent: true });
            }
          }
        }, 35);
      } catch {
        // Ignore VOX analyser init error
      }
    };

    void initVox();

    return () => {
      cancelled = true;
      if (voxLoopTimerRef.current !== null) {
        clearInterval(voxLoopTimerRef.current);
        voxLoopTimerRef.current = null;
      }
      if (voxSourceRef.current) {
        try {
          voxSourceRef.current.disconnect();
        } catch {
          // ignore
        }
        voxSourceRef.current = null;
      }
      voxAnalyserRef.current = null;
      if (voxMonitorTrackRef.current) {
        voxMonitorTrackRef.current.stop();
        voxMonitorTrackRef.current = null;
      }
      if (isTalkingRef.current && !manualPttHeldRef.current && !audioSettingsRef.current.openMic) {
        stopTalking({ silent: true });
      }
    };
  }, [audioSettings.openMic, audioSettings.voxEnabled, connectionState, ensureLocalMic, offlineConnected, startTalking, stopTalking]);

  const sendTransferPreview = useCallback(
    (preview: {
      transferId: string;
      kind: 'text' | 'photo' | 'video' | 'audio' | 'file';
      active: boolean;
      previewText?: string;
      fileName?: string;
      fileSize?: number;
      targetPeerId?: string;
    }) => {
      const resolvedTarget =
        preview.targetPeerId && preview.targetPeerId !== 'all' ? preview.targetPeerId : undefined;
      const packet: Record<string, unknown> = {
        type: 'transfer:preview',
        transferId: preview.transferId,
        kind: preview.kind,
        active: preview.active,
        previewText: preview.previewText,
        fileName: preview.fileName,
        fileSize: preview.fileSize,
        targetPeerId: resolvedTarget,
        deviceName: deviceNameRef.current,
        avatarDataUrl: avatarRef.current,
      };
      const serialized = JSON.stringify(packet);
      let deliveredDc = false;
      if (resolvedTarget) {
        const dc = dataChannelsRef.current.get(resolvedTarget);
        if (dc?.readyState === 'open') {
          try {
            dc.send(serialized);
            deliveredDc = true;
          } catch {
            // fallback below
          }
        }
      } else {
        if (offlineDcRef.current?.readyState === 'open') {
          try {
            offlineDcRef.current.send(serialized);
            deliveredDc = true;
          } catch {
            // ignore
          }
        }
        for (const peer of peers) {
          const dc = dataChannelsRef.current.get(peer.peerId);
          if (dc?.readyState === 'open') {
            try {
              dc.send(serialized);
              deliveredDc = true;
            } catch {
              // ignore
            }
          }
        }
      }
      if (!deliveredDc || !resolvedTarget) {
        sendSignal(packet);
      }
    },
    [peers, sendSignal],
  );

  const sendMessage = useCallback(
    async (payload: {
      kind: ChannelMessage['kind'];
      text?: string;
      imageDataUrl?: string;
      videoDataUrl?: string;
      audioDataUrl?: string;
      fileDataUrl?: string;
      fileName?: string;
      fileSize?: number;
      caption?: string;
      statusCode?: string;
      targetPeerId?: string;
    }) => {
      const id = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
      const timestamp = Date.now();
      const { code, pass } = channelRef.current;
      const targetPeerId =
        payload.targetPeerId && payload.targetPeerId !== 'all' ? payload.targetPeerId : undefined;
      const targetPeerObj = targetPeerId ? peers.find((p) => p.peerId === targetPeerId) : undefined;
      const targetPeerName = targetPeerObj?.deviceName;

      const plaintext = JSON.stringify({
        text: payload.text,
        imageDataUrl: payload.imageDataUrl,
        videoDataUrl: payload.videoDataUrl,
        audioDataUrl: payload.audioDataUrl,
        fileDataUrl: payload.fileDataUrl,
        fileName: payload.fileName,
        fileSize: payload.fileSize,
        caption: payload.caption,
        statusCode: payload.statusCode,
        avatarDataUrl: avatarRef.current,
        targetPeerId,
        targetPeerName,
      });

      const encrypted = await encryptPayload(code || 'OFFLINE', pass || 'HOTSPOT', plaintext);

      let sentOverWebRtc = false;
      const sendOverDc = (dc: RTCDataChannel) => {
        const envelope = JSON.stringify({
          type: 'msg:encrypted',
          id,
          kind: payload.kind,
          targetPeerId,
          deviceName: deviceNameRef.current,
          avatarDataUrl: avatarRef.current,
          iv: encrypted.iv,
          ciphertext: encrypted.ciphertext,
          timestamp,
        });

        if (envelope.length <= DATA_CHUNK_SIZE) {
          dc.send(envelope);
        } else {
          const total = Math.ceil(envelope.length / DATA_CHUNK_SIZE);
          for (let i = 0; i < total; i++) {
            dc.send(
              JSON.stringify({
                type: 'chunk',
                chunkId: id,
                index: i,
                total,
                data: envelope.slice(i * DATA_CHUNK_SIZE, (i + 1) * DATA_CHUNK_SIZE),
              }),
            );
          }
        }
      };

      const relayEnvelope = async (signalObj: Record<string, unknown>) => {
        const serialized = JSON.stringify(signalObj);
        if (serialized.length <= RELAY_SINGLE_FRAME_MAX) {
          sendSignal(signalObj);
          return;
        }
        // Auto-chunk photos & large payloads over signaling relays so weak 2G/3G or MQTT brokers never drop them
        const total = Math.ceil(serialized.length / DATA_CHUNK_SIZE);
        for (let i = 0; i < total; i++) {
          await sendSignalAsync({
            type: 'chunk',
            chunkId: id,
            index: i,
            total,
            targetPeerId,
            data: serialized.slice(i * DATA_CHUNK_SIZE, (i + 1) * DATA_CHUNK_SIZE),
          });
          if (total > 2) {
            setUploadProgress(Math.round(((i + 1) / total) * 100));
            await new Promise((r) => setTimeout(r, 40));
          }
        }
        if (total > 2) {
          setTimeout(() => setUploadProgress(null), 350);
        }
      };

      if (targetPeerId) {
        const dc = dataChannelsRef.current.get(targetPeerId);
        if (dc && dc.readyState === 'open') {
          sendOverDc(dc);
          sentOverWebRtc = true;
        } else {
          await relayEnvelope({
            type: 'msg:encrypted',
            id,
            kind: payload.kind,
            targetPeerId,
            iv: encrypted.iv,
            ciphertext: encrypted.ciphertext,
            timestamp,
          });
        }
      } else {
        if (offlineDcRef.current?.readyState === 'open') {
          sendOverDc(offlineDcRef.current);
          sentOverWebRtc = true;
        }

        let missingDcPeers = false;
        for (const peer of peers) {
          const dc = dataChannelsRef.current.get(peer.peerId);
          if (dc && dc.readyState === 'open') {
            sendOverDc(dc);
            sentOverWebRtc = true;
          } else {
            missingDcPeers = true;
          }
        }

        if (missingDcPeers || peers.length === 0) {
          await relayEnvelope({
            type: 'msg:encrypted',
            id,
            kind: payload.kind,
            iv: encrypted.iv,
            ciphertext: encrypted.ciphertext,
            timestamp,
          });
        }
      }

      const localMsg: ChannelMessage = {
        id,
        kind: payload.kind,
        senderId: myPeerIdRef.current ?? 'self',
        senderName: deviceNameRef.current,
        senderAvatar: avatarRef.current,
        targetPeerId,
        targetPeerName,
        timestamp,
        isSelf: true,
        text: payload.text,
        imageDataUrl: payload.imageDataUrl,
        videoDataUrl: payload.videoDataUrl,
        audioDataUrl: payload.audioDataUrl,
        fileDataUrl: payload.fileDataUrl,
        fileName: payload.fileName,
        fileSize: payload.fileSize,
        caption: payload.caption,
        statusCode: payload.statusCode,
        encrypted: encrypted.aes,
        transport: offlineConnected ? 'hotspot-qr' : sentOverWebRtc ? 'webrtc' : 'ws-relay',
      };

      setMessages((prev) => [...prev, localMsg]);
      return localMsg;
    },
    [offlineConnected, peers, sendSignal, sendSignalAsync],
  );

  const cancelLargeMediaTransfer = useCallback(() => {
    const active = activeUploadCancelRef.current;
    if (!active) return;
    active.cancelled = true;
    setUploadProgress(null);
  }, []);

  // Unlimited-Size Cancelable Chunked Video / Photo / Audio / File Streaming (with Receiver Live Preview & Target Routing)
  const sendLargeMediaFile = useCallback(
    async (
      file: Blob,
      fileName: string,
      kind: 'video' | 'photo' | 'audio' | 'file',
      caption?: string,
      rawTargetPeerId?: string,
    ) => {
      const transferId = crypto.randomUUID ? crypto.randomUUID() : `vid-${Date.now()}-${Math.random()}`;
      const mimeType = file.type || (kind === 'video' ? 'video/mp4' : kind === 'audio' ? 'audio/mpeg' : kind === 'photo' ? 'image/jpeg' : 'application/octet-stream');
      const { code, pass } = channelRef.current;
      const targetPeerId =
        rawTargetPeerId && rawTargetPeerId !== 'all' ? rawTargetPeerId : undefined;
      const targetPeerName = targetPeerId
        ? peers.find((p) => p.peerId === targetPeerId)?.deviceName
        : undefined;

      activeUploadCancelRef.current = { id: transferId, cancelled: false };
      setUploadProgress(1);

      const thumbnailDataUrl = await extractQuickMediaThumbnail(file, kind);
      if (activeUploadCancelRef.current?.id === transferId && activeUploadCancelRef.current.cancelled) {
        activeUploadCancelRef.current = null;
        setUploadProgress(null);
        return undefined;
      }

      const activeDcs: RTCDataChannel[] = [];
      if (targetPeerId) {
        const dc = dataChannelsRef.current.get(targetPeerId);
        if (dc?.readyState === 'open') activeDcs.push(dc);
      } else {
        if (offlineDcRef.current?.readyState === 'open') activeDcs.push(offlineDcRef.current);
        for (const peer of peers) {
          const dc = dataChannelsRef.current.get(peer.peerId);
          if (dc?.readyState === 'open') activeDcs.push(dc);
        }
      }

      const hasWsOpen = wsRef.current?.readyState === WebSocket.OPEN;
      const hasMqttRelay =
        Boolean(mqttRef.current) &&
        (!hasWsOpen || Array.from(peerSourceRef.current.values()).some((s) => s === 'mqtt'));
      const expectedDcCount = targetPeerId ? 1 : Math.max(1, peers.length);
      const hasRelayFallback =
        activeDcs.length < expectedDcCount ||
        (!offlineConnected && activeDcs.length === 0);
      const chunkSize = hasMqttRelay ? 8 * 1024 : hasRelayFallback ? 14 * 1024 : LARGE_MEDIA_CHUNK_BYTES;
      const chunkDelayMs = hasMqttRelay ? 55 : hasRelayFallback ? 22 : 5;
      const totalChunks = Math.max(1, Math.ceil(file.size / chunkSize));

      const startPacket = {
        type: 'media:chunk-start',
        transferId,
        targetPeerId,
        kind,
        mimeType,
        fileName,
        fileSize: file.size,
        caption,
        thumbnailDataUrl,
        totalChunks,
        deviceName: deviceNameRef.current,
        avatarDataUrl: avatarRef.current,
      };

      const dispatchJson = async (frameJson: string) => {
        for (const dc of activeDcs) {
          if (dc.readyState !== 'open') continue;
          try {
            while (dc.bufferedAmount > 1024 * 1024 && dc.readyState === 'open') {
              await new Promise((r) => setTimeout(r, 30));
            }
            if (dc.readyState !== 'open') continue;
            if (frameJson.length <= 48_000) {
              dc.send(frameJson);
            } else {
              const subSize = 40_000;
              const totalSubs = Math.ceil(frameJson.length / subSize);
              const subId = `${transferId}-sub-${Math.random().toString(36).slice(2, 7)}`;
              for (let s = 0; s < totalSubs; s++) {
                const subData = frameJson.slice(s * subSize, (s + 1) * subSize);
                dc.send(
                  JSON.stringify({
                    type: 'chunk',
                    chunkId: subId,
                    index: s,
                    total: totalSubs,
                    data: subData,
                  }),
                );
              }
            }
          } catch {
            // Relay fallback or remaining channels handle delivery
          }
        }
      };

      const isCancelled = () =>
        !activeUploadCancelRef.current ||
        activeUploadCancelRef.current.id !== transferId ||
        activeUploadCancelRef.current.cancelled;

      try {
        await dispatchJson(JSON.stringify(startPacket));
        if (hasRelayFallback) {
          await sendSignalAsync(startPacket);
        }

        for (let idx = 0; idx < totalChunks; idx++) {
          if (isCancelled()) {
            const cancelPkt = { type: 'media:chunk-cancel', transferId, targetPeerId };
            await dispatchJson(JSON.stringify(cancelPkt));
            if (hasRelayFallback) {
              await sendSignalAsync(cancelPkt);
            }
            return undefined;
          }

          const start = idx * chunkSize;
          const end = Math.min(file.size, start + chunkSize);
          const sliceBuf = await file.slice(start, end).arrayBuffer();
          const b64 = arrayBufferToBase64(sliceBuf);
          const enc = await encryptPayload(code || 'OFFLINE', pass || 'HOTSPOT', b64);

          if (isCancelled()) {
            const cancelPkt = { type: 'media:chunk-cancel', transferId, targetPeerId };
            await dispatchJson(JSON.stringify(cancelPkt));
            if (hasRelayFallback) {
              await sendSignalAsync(cancelPkt);
            }
            return undefined;
          }

          const chunkPacket = {
            type: 'media:chunk',
            transferId,
            targetPeerId,
            index: idx,
            iv: enc.iv,
            data: enc.ciphertext,
          };
          const serialized = JSON.stringify(chunkPacket);
          await dispatchJson(serialized);
          if (hasRelayFallback) {
            await sendSignalAsync(chunkPacket);
          }

          setUploadProgress(Math.round(((idx + 1) / totalChunks) * 100));
          await new Promise((r) => setTimeout(r, chunkDelayMs));
        }

        if (isCancelled()) {
          const cancelPkt = { type: 'media:chunk-cancel', transferId, targetPeerId };
          await dispatchJson(JSON.stringify(cancelPkt));
          if (hasRelayFallback) {
            await sendSignalAsync(cancelPkt);
          }
          return undefined;
        }

        const endPacket = { type: 'media:chunk-end', transferId, targetPeerId };
        await dispatchJson(JSON.stringify(endPacket));
        if (hasRelayFallback) {
          await sendSignalAsync(endPacket);
        }

        const localObjectUrl = URL.createObjectURL(file);
        const localMsg: ChannelMessage = {
          id: transferId,
          kind,
          senderId: myPeerIdRef.current ?? 'self',
          senderName: deviceNameRef.current,
          senderAvatar: avatarRef.current,
          targetPeerId,
          targetPeerName,
          timestamp: Date.now(),
          isSelf: true,
          imageDataUrl: kind === 'photo' ? localObjectUrl : undefined,
          videoDataUrl: kind === 'video' ? localObjectUrl : undefined,
          audioDataUrl: kind === 'audio' ? localObjectUrl : undefined,
          fileDataUrl: kind === 'file' ? localObjectUrl : undefined,
          fileName,
          fileSize: file.size,
          caption,
          encrypted: true,
          transport: offlineConnected ? 'hotspot-qr' : activeDcs.length > 0 ? 'webrtc' : 'ws-relay',
        };
        setMessages((prev) => [...prev, localMsg]);
        return localMsg;
      } finally {
        if (activeUploadCancelRef.current?.id === transferId) {
          activeUploadCancelRef.current = null;
        }
        setTimeout(() => setUploadProgress(null), 400);
      }
    },
    [offlineConnected, peers, sendSignalAsync],
  );

  const openSystemWifiSettings = useCallback(() => {
    try {
      getNativeBridge()?.openWifiSettings?.();
    } catch {
      // Browser cannot directly invoke Android system panel
    }
  }, []);

  // Zero-Internet Offline Hotspot Direct QR / Short Code P2P Pairing
  const closeOfflineDirect = useCallback(() => {
    if (offlineConnected) {
      commitActiveSessionToHistory(true);
    }
    offlineDcRef.current?.close();
    offlineDcRef.current = null;
    offlinePcRef.current?.close();
    offlinePcRef.current = null;
    setOfflineRole('none');
    setOfflineOfferCode('');
    setOfflineAnswerCode('');
    setOfflineConnected(false);
    setOfflineGenerating(false);
  }, [commitActiveSessionToHistory, offlineConnected]);

  const waitForIceGathering = (pc: RTCPeerConnection, maxWaitMs = 900): Promise<void> => {
    if (pc.iceGatheringState === 'complete') return Promise.resolve();
    return new Promise((resolve) => {
      let fastTimer: number | null = null;
      const maxTimer = window.setTimeout(() => {
        cleanup();
        resolve();
      }, maxWaitMs);

      const onCandidate = (ev: RTCPeerConnectionIceEvent) => {
        if (!ev.candidate) {
          cleanup();
          resolve();
        } else if (ev.candidate.candidate.includes(' typ host ') && fastTimer === null) {
          fastTimer = window.setTimeout(() => {
            cleanup();
            resolve();
          }, 250);
        }
      };

      const onState = () => {
        if (pc.iceGatheringState === 'complete') {
          cleanup();
          resolve();
        }
      };

      function cleanup() {
        clearTimeout(maxTimer);
        if (fastTimer !== null) clearTimeout(fastTimer);
        pc.removeEventListener('icecandidate', onCandidate);
        pc.removeEventListener('icegatheringstatechange', onState);
      }

      pc.addEventListener('icecandidate', onCandidate);
      pc.addEventListener('icegatheringstatechange', onState);
    });
  };

  const startOfflineHost = useCallback(async () => {
    closeOfflineDirect();
    setOfflineRole('host');
    setOfflineGenerating(true);
    setMode('hotspot');
    channelRef.current = { code: 'HOTSPOT-QR', pass: passcode || 'HOTSPOT', mode: 'hotspot' };

    try {
      const pc = new RTCPeerConnection({ iceServers: [] });
      offlinePcRef.current = pc;

      const stream = await ensureLocalMic();
      if (stream && stream.getAudioTracks().length > 0) {
        for (const track of stream.getAudioTracks()) pc.addTrack(track, stream);
      } else {
        pc.addTransceiver('audio', { direction: 'sendrecv' });
      }
      pc.ontrack = (e) => {
        if (e.streams[0]) attachRemoteStream('offline-peer', e.streams[0]);
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'connected') {
          setOfflineConnected(true);
          acquireBackgroundProtections('HOTSPOT-QR');
        }
        if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed' || pc.connectionState === 'closed') {
          setOfflineConnected(false);
        }
      };

      const dc = pc.createDataChannel('wavelink-data', { ordered: true });
      offlineDcRef.current = dc;
      dc.onopen = () => {
        setOfflineConnected(true);
        acquireBackgroundProtections('HOTSPOT-QR');
      };
      dc.onclose = () => setOfflineConnected(false);
      wireDataChannel(dc, 'offline-peer', 'Hotspot Peer', 'hotspot-qr');

      const offer = await pc.createOffer();
      const tunedSdp = preferHighQualityOpus(offer.sdp ?? '', audioSettingsRef.current.audioQuality);
      try {
        await pc.setLocalDescription({ type: offer.type, sdp: tunedSdp });
      } catch {
        await pc.setLocalDescription(offer);
      }
      await waitForIceGathering(pc, 900);

      const encoded = await encodeCompactSignal({
        t: 'offer',
        n: deviceNameRef.current,
        sdp: pc.localDescription ?? offer,
      });
      setOfflineOfferCode(encoded);
      return encoded;
    } finally {
      setOfflineGenerating(false);
    }
  }, [acquireBackgroundProtections, attachRemoteStream, closeOfflineDirect, ensureLocalMic, passcode, wireDataChannel]);

  const joinOfflineHost = useCallback(
    async (offerCode: string) => {
      closeOfflineDirect();
      setOfflineRole('guest');
      setOfflineGenerating(true);
      setMode('hotspot');
      channelRef.current = { code: 'HOTSPOT-QR', pass: passcode || 'HOTSPOT', mode: 'hotspot' };

      try {
        const parsed = await decodeCompactSignal(offerCode);
        if (parsed.t !== 'offer' || !parsed.sdp) throw new Error('INVALID_OFFER');

        const pc = new RTCPeerConnection({ iceServers: [] });
        offlinePcRef.current = pc;

        const stream = await ensureLocalMic();
        if (stream && stream.getAudioTracks().length > 0) {
          for (const track of stream.getAudioTracks()) pc.addTrack(track, stream);
        } else {
          pc.addTransceiver('audio', { direction: 'sendrecv' });
        }
        pc.ontrack = (e) => {
          if (e.streams[0]) attachRemoteStream('offline-host', e.streams[0]);
        };
        pc.onconnectionstatechange = () => {
          if (pc.connectionState === 'connected') {
            setOfflineConnected(true);
            acquireBackgroundProtections('HOTSPOT-QR');
          }
          if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed' || pc.connectionState === 'closed') {
            setOfflineConnected(false);
          }
        };
        pc.ondatachannel = (e) => {
          offlineDcRef.current = e.channel;
          e.channel.onopen = () => {
            setOfflineConnected(true);
            acquireBackgroundProtections('HOTSPOT-QR');
          };
          e.channel.onclose = () => setOfflineConnected(false);
          wireDataChannel(e.channel, 'offline-host', parsed.n || 'Host', 'hotspot-qr');
        };

        await pc.setRemoteDescription(new RTCSessionDescription(parsed.sdp));
        const answer = await pc.createAnswer();
        const tunedSdp = preferHighQualityOpus(answer.sdp ?? '', audioSettingsRef.current.audioQuality);
        try {
          await pc.setLocalDescription({ type: answer.type, sdp: tunedSdp });
        } catch {
          await pc.setLocalDescription(answer);
        }
        await waitForIceGathering(pc, 900);

        const encoded = await encodeCompactSignal({
          t: 'answer',
          n: deviceNameRef.current,
          sdp: pc.localDescription ?? answer,
        });
        setOfflineAnswerCode(encoded);
        return encoded;
      } finally {
        setOfflineGenerating(false);
      }
    },
    [acquireBackgroundProtections, attachRemoteStream, closeOfflineDirect, ensureLocalMic, passcode, wireDataChannel],
  );

  const completeOfflineHost = useCallback(async (answerCode: string) => {
    const pc = offlinePcRef.current;
    if (!pc) throw new Error('NO_HOST_PC');
    const parsed = await decodeCompactSignal(answerCode);
    if (parsed.t !== 'answer' || !parsed.sdp) throw new Error('INVALID_ANSWER');
    await pc.setRemoteDescription(new RTCSessionDescription(parsed.sdp));
  }, []);

  useEffect(() => {
    return () => {
      teardownTransportOnly();
      closeOfflineDirect();
    };
  }, [closeOfflineDirect, teardownTransportOnly]);

  return {
    myRadarId,
    mode,
    setMode,
    connectionState,
    channelCode,
    setChannelCode,
    passcode,
    setPasscode,
    myPeerId,
    peers,
    messages,
    rttMs,
    isTalking,
    micError,
    connectError,
    spectrum,
    receivingFrom,
    uploadProgress,
    incomingTransfers,
    connect,
    disconnect,
    startTalking,
    stopTalking,
    sendMessage,
    sendLargeMediaFile,
    cancelLargeMediaTransfer,
    sendTransferPreview,
    // Radar, Trusted Contacts & Call Requests
    radarPeers,
    rescanRadar,
    trustedContacts,
    removeTrustedContact,
    connectTrustedContact,
    sendCallRequest,
    incomingCallInvite,
    acceptCallInvite,
    dismissCallInvite,
    // Call Duration & History
    sessionElapsedSec,
    sessionMaxPeers,
    historyEntries,
    clearHistory,
    // Video call
    isVideoCallActive,
    callFacingMode,
    setCallFacingMode,
    localVideoStream,
    remoteVideoStreams,
    remoteVideoFrames,
    callCameraInfo,
    toggleVideoCall,
    flipCallCamera,
    // Offline hotspot direct QR & System Wi-Fi opener
    openSystemWifiSettings,
    offlineRole,
    offlineOfferCode,
    offlineAnswerCode,
    offlineConnected,
    offlineGenerating,
    startOfflineHost,
    joinOfflineHost,
    completeOfflineHost,
    closeOfflineDirect,
  };
}
