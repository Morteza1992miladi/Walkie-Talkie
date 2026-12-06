import { useCallback, useEffect, useRef, useState } from 'react';
import type { AudioSettings, ChannelMessage, PeerInfo, TransportMode } from '../types/intercom';
import { decryptPayload, encryptPayload } from '../utils/crypto';
import {
  attachRemoteAudioBoost,
  getAudioContext,
  playPttStartCue,
  playRogerBeep,
  playSosAlertSound,
  preferHighQualityOpus,
  startSilentKeepAliveAudio,
  stopSilentKeepAliveAudio,
  type RemoteAudioBoostHandle,
} from '../utils/audioEngine';
import { getCustomServerUrl, resolveApiUrl, resolveWsUrl } from '../utils/serverUrl';
import { decodeCompactSignal, encodeCompactSignal } from '../utils/compactSdp';
import { deriveChannelTopic, ServerlessMqttSignaling } from '../utils/mqttSignaling';
import { compressVideoFrameToDataUrl } from '../utils/imageCompress';

interface UseIntercomOptions {
  deviceName: string;
  avatarDataUrl?: string;
  authToken: string | null;
  audioSettings: AudioSettings;
  onIncomingSos?: (senderName: string) => void;
}

interface PendingChunkBuffer {
  total: number;
  parts: string[];
  received: number;
}

interface SavedSession {
  channelCode: string;
  passcode: string;
  mode: TransportMode;
}

const SESSION_STORAGE_KEY = 'wavelink_active_session';

const STUN_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
];

const DATA_CHUNK_SIZE = 16000;

function isNativeCapacitorOrigin(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.location.protocol === 'capacitor:') return true;
  if (window.location.hostname === 'localhost' && !window.location.port) return true;
  return false;
}

function getNativeBridge() {
  return (
    window as unknown as {
      WaveLinkNative?: {
        startBackgroundService?: (channel: string) => void;
        stopBackgroundService?: () => void;
      };
    }
  ).WaveLinkNative;
}

export function useIntercom({
  deviceName,
  avatarDataUrl,
  authToken,
  audioSettings,
  onIncomingSos,
}: UseIntercomOptions) {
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

  // Live Video Call state
  const [isVideoCallActive, setIsVideoCallActive] = useState<boolean>(false);
  const [callFacingMode, setCallFacingMode] = useState<'environment' | 'user'>('user');
  const [localVideoStream, setLocalVideoStream] = useState<MediaStream | null>(null);
  const [remoteVideoStreams, setRemoteVideoStreams] = useState<Record<string, MediaStream>>({});
  const [remoteVideoFrames, setRemoteVideoFrames] = useState<Record<string, string>>({});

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
  const isTalkingRef = useRef<boolean>(false);

  const localStreamRef = useRef<MediaStream | null>(null);
  const localVideoStreamRef = useRef<MediaStream | null>(null);
  const videoFallbackTimerRef = useRef<number | null>(null);
  const videoFallbackElRef = useRef<HTMLVideoElement | null>(null);

  const peerConnectionsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const dataChannelsRef = useRef<Map<string, RTCDataChannel>>(new Map());
  const pendingIceRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const remoteAudiosRef = useRef<Map<string, HTMLAudioElement>>(new Map());
  const remoteBoostersRef = useRef<Map<string, RemoteAudioBoostHandle>>(new Map());
  const chunkBuffersRef = useRef<Map<string, PendingChunkBuffer>>(new Map());

  const offlinePcRef = useRef<RTCPeerConnection | null>(null);
  const offlineDcRef = useRef<RTCDataChannel | null>(null);

  const pcmProcessorRef = useRef<ScriptProcessorNode | null>(null);
  const pcmSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const pcmAccumRef = useRef<number[]>([]);
  const nextPcmPlayTimeRef = useRef<number>(0);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const spectrumRafRef = useRef<number | null>(null);
  const pingIntervalRef = useRef<number | null>(null);

  const publishMqttEnvelope = useCallback(async (inner: Record<string, unknown>) => {
    const mqtt = mqttRef.current;
    const pid = myPeerIdRef.current;
    if (!mqtt || !pid) return;
    const { code, pass } = channelRef.current;
    const enc = await encryptPayload(
      code,
      pass,
      JSON.stringify({
        ...inner,
        fromPeerId: pid,
        deviceName: deviceNameRef.current,
        avatarDataUrl: avatarRef.current,
      }),
    );
    mqtt.publish(JSON.stringify({ from: pid, iv: enc.iv, ciphertext: enc.ciphertext }));
  }, []);

  const sendSignal = useCallback(
    (msg: Record<string, unknown>) => {
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify(msg));
        return;
      }
      if (mqttRef.current) {
        void publishMqttEnvelope(msg);
      }
    },
    [publishMqttEnvelope],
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
  }, [avatarDataUrl, deviceName, mode, publishMqttEnvelope]);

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

  const acquireBackgroundProtections = useCallback((channelLabel: string) => {
    startSilentKeepAliveAudio(channelLabel);
    try {
      getNativeBridge()?.startBackgroundService?.(channelLabel);
    } catch {
      // Non-native browser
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
    try {
      const settings = audioSettingsRef.current;
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: settings.echoCancellation,
          noiseSuppression: settings.noiseSuppression,
          autoGainControl: settings.autoGainControl,
          channelCount: 1,
          sampleRate: 48000,
        },
        video: false,
      });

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

      for (const pc of peerConnectionsRef.current.values()) {
        const senders = pc.getSenders();
        for (const track of stream.getAudioTracks()) {
          if (!senders.some((s) => s.track?.id === track.id)) {
            pc.addTrack(track, stream);
          }
        }
      }
      return stream;
    } catch {
      setMicError('MIC_DENIED');
      return null;
    }
  }, []);

  const attachRemoteStream = useCallback((peerId: string, stream: MediaStream) => {
    if (stream.getAudioTracks().length > 0) {
      let audioEl = remoteAudiosRef.current.get(peerId);
      if (!audioEl) {
        audioEl = document.createElement('audio');
        audioEl.autoplay = true;
        audioEl.setAttribute('playsinline', 'true');
        remoteAudiosRef.current.set(peerId, audioEl);
      }
      audioEl.srcObject = stream;
      audioEl.volume = Math.min(1, Math.max(0.1, audioSettingsRef.current.speakerGain));
      void audioEl.play().catch(() => {});

      // Attach Web Audio loudness compressor & >100% GainNode booster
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
  }, []);

  const handleIncomingEncryptedPayload = useCallback(
    async (
      payload: {
        id: string;
        fromPeerId: string;
        deviceName: string;
        avatarDataUrl?: string;
        kind: ChannelMessage['kind'];
        iv: string;
        ciphertext: string;
        timestamp: number;
      },
      transport: ChannelMessage['transport'],
    ) => {
      const { code, pass } = channelRef.current;
      const decryptedJson = await decryptPayload(code || 'OFFLINE', pass || 'HOTSPOT', payload.iv, payload.ciphertext);
      if (!decryptedJson) return;

      try {
        const parsed = JSON.parse(decryptedJson) as {
          text?: string;
          imageDataUrl?: string;
          videoDataUrl?: string;
          caption?: string;
          statusCode?: string;
          avatarDataUrl?: string;
        };

        const msg: ChannelMessage = {
          id: payload.id,
          kind: payload.kind,
          senderId: payload.fromPeerId,
          senderName: payload.deviceName,
          senderAvatar: payload.avatarDataUrl ?? parsed.avatarDataUrl,
          timestamp: payload.timestamp || Date.now(),
          isSelf: false,
          text: parsed.text,
          imageDataUrl: parsed.imageDataUrl,
          videoDataUrl: parsed.videoDataUrl,
          caption: parsed.caption,
          statusCode: parsed.statusCode,
          encrypted: !payload.iv.startsWith('plain:'),
          transport,
        };

        setMessages((prev) => {
          if (prev.some((m) => m.id === msg.id)) return prev;
          return [...prev, msg];
        });

        if (payload.kind === 'sos') {
          playSosAlertSound();
          onIncomingSos?.(payload.deviceName);
        }
      } catch {
        // Ignore malformed decrypted payload
      }
    },
    [onIncomingSos],
  );

  const wireDataChannel = useCallback(
    (dc: RTCDataChannel, remotePeerId: string, remoteName: string, transport: ChannelMessage['transport']) => {
      dc.onmessage = (event) => {
        if (typeof event.data !== 'string') return;
        try {
          const frame = JSON.parse(event.data) as Record<string, unknown>;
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
              const fullPayload = JSON.parse(fullJson) as {
                id: string;
                kind: ChannelMessage['kind'];
                iv: string;
                ciphertext: string;
                timestamp: number;
                deviceName?: string;
                avatarDataUrl?: string;
              };
              void handleIncomingEncryptedPayload(
                {
                  id: fullPayload.id,
                  fromPeerId: remotePeerId,
                  deviceName: fullPayload.deviceName ?? remoteName,
                  avatarDataUrl: fullPayload.avatarDataUrl,
                  kind: fullPayload.kind,
                  iv: fullPayload.iv,
                  ciphertext: fullPayload.ciphertext,
                  timestamp: fullPayload.timestamp,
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
                deviceName: String(frame.deviceName ?? remoteName),
                avatarDataUrl: typeof frame.avatarDataUrl === 'string' ? frame.avatarDataUrl : undefined,
                kind: frame.kind as ChannelMessage['kind'],
                iv: String(frame.iv),
                ciphertext: String(frame.ciphertext),
                timestamp: Number(frame.timestamp ?? Date.now()),
              },
              transport,
            );
          } else if (frame.type === 'ptt:state') {
            const talking = Boolean(frame.talking);
            setReceivingFrom(talking ? String(frame.deviceName ?? remoteName) : null);
          }
        } catch {
          // Ignore malformed frame
        }
      };
    },
    [handleIncomingEncryptedPayload],
  );

  const renegotiatePeer = useCallback(
    async (pc: RTCPeerConnection, remotePeerId: string) => {
      try {
        if (pc.signalingState !== 'stable') return;
        const offer = await pc.createOffer();
        offer.sdp = preferHighQualityOpus(offer.sdp ?? '');
        try {
          await pc.setLocalDescription(offer);
        } catch {
          await pc.setLocalDescription();
        }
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
        offer.sdp = preferHighQualityOpus(offer.sdp ?? '');
        try {
          await pc.setLocalDescription(offer);
        } catch {
          await pc.setLocalDescription();
        }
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

  const playPcmAudioChunk = useCallback((base64Data: string, sampleRate: number) => {
    try {
      const ctx = getAudioContext();
      if (ctx.state === 'suspended') {
        void ctx.resume();
      }
      const binary = atob(base64Data);
      const len = Math.floor(binary.length / 2);
      if (len === 0) return;

      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      const int16 = new Int16Array(bytes.buffer);
      const buffer = ctx.createBuffer(1, len, sampleRate || 16000);
      const channel = buffer.getChannelData(0);
      for (let i = 0; i < len; i++) {
        channel[i] = int16[i] / 32768;
      }

      const source = ctx.createBufferSource();
      const compressor = ctx.createDynamicsCompressor();
      const gain = ctx.createGain();
      gain.gain.value = Math.min(3.0, Math.max(0.2, audioSettingsRef.current.speakerGain));
      source.buffer = buffer;
      source.connect(compressor);
      compressor.connect(gain);
      gain.connect(ctx.destination);

      const startAt = Math.max(ctx.currentTime + 0.02, nextPcmPlayTimeRef.current);
      source.start(startAt);
      nextPcmPlayTimeRef.current = startAt + buffer.duration;
    } catch {
      // Ignore playback error before gesture
    }
  }, []);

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
    remoteBoostersRef.current.get(leftId)?.destroy();
    remoteBoostersRef.current.delete(leftId);
    const audio = remoteAudiosRef.current.get(leftId);
    if (audio) {
      audio.pause();
      audio.srcObject = null;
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

    for (const booster of remoteBoostersRef.current.values()) {
      booster.destroy();
    }
    remoteBoostersRef.current.clear();

    for (const audio of remoteAudiosRef.current.values()) {
      audio.pause();
      audio.srcObject = null;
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
    setIsVideoCallActive(false);

    if (localStreamRef.current) {
      for (const t of localStreamRef.current.getTracks()) t.stop();
      localStreamRef.current = null;
    }

    isTalkingRef.current = false;
    setIsTalking(false);
    setReceivingFrom(null);
    setMyPeerId(null);
    myPeerIdRef.current = null;
    setPeers([]);
    setRttMs(null);
  }, [publishMqttEnvelope, stopSpectrumLoop]);

  const disconnect = useCallback(() => {
    shouldStayConnectedRef.current = false;
    try {
      localStorage.removeItem(SESSION_STORAGE_KEY);
    } catch {
      // ignore
    }
    releaseBackgroundProtections();
    teardownTransportOnly();
    setConnectionState('disconnected');
  }, [releaseBackgroundProtections, teardownTransportOnly]);

  const handleSignalingMessage = useCallback(
    async (msg: Record<string, unknown>, transport: 'ws-relay' | 'webrtc') => {
      const type = msg.type;
      const pid = myPeerIdRef.current;

      if (type === 'rtc:offer') {
        if (msg.targetPeerId && msg.targetPeerId !== pid) return;
        const fromPeerId = String(msg.fromPeerId);
        const payload = msg.payload as RTCSessionDescriptionInit;
        const pc = await createPeerConnection(fromPeerId, String(msg.deviceName ?? 'Unit'), false);

        // Polite/impolite glare handling for renegotiations (e.g. live video call toggle)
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
        answer.sdp = preferHighQualityOpus(answer.sdp ?? '');
        try {
          await pc.setLocalDescription(answer);
        } catch {
          await pc.setLocalDescription();
        }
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
        setPeers((prev) => {
          const found = prev.find((p) => p.peerId === senderId);
          setReceivingFrom(talking ? found?.deviceName ?? String(msg.deviceName ?? 'Unit') : null);
          return prev.map((p) => (p.peerId === senderId ? { ...p, talking } : p));
        });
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
          playPcmAudioChunk(String(msg.data), Number(msg.rate ?? 16000));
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

      if (type === 'msg:encrypted') {
        void handleIncomingEncryptedPayload(
          msg as unknown as {
            id: string;
            fromPeerId: string;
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
    [createPeerConnection, handleIncomingEncryptedPayload, playPcmAudioChunk, playWsAudioChunk, sendSignal],
  );

  const connectServerlessWss = useCallback(
    async (
      cleanedCode: string,
      targetPasscode: string,
      targetMode: TransportMode,
      seq: number,
    ): Promise<boolean> => {
      try {
        await ensureLocalMic();
        if (seq !== connectionSeqRef.current) return false;

        const pid = crypto.randomUUID
          ? crypto.randomUUID()
          : `wl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        myPeerIdRef.current = pid;
        setMyPeerId(pid);

        const topic = await deriveChannelTopic(cleanedCode, targetPasscode);
        if (seq !== connectionSeqRef.current) return false;

        return await new Promise<boolean>((resolve) => {
          let settled = false;
          const client = new ServerlessMqttSignaling({
            topic,
            clientId: `wl-${pid.slice(0, 12)}-${Math.random().toString(36).slice(2, 6)}`,
            onConnected: () => {
              if (seq !== connectionSeqRef.current) {
                client.close();
                if (!settled) {
                  settled = true;
                  resolve(false);
                }
                return;
              }
              if (!settled) {
                settled = true;
                resolve(true);
              }
              setConnectionState('connected');
              setConnectError(null);
              acquireBackgroundProtections(cleanedCode);
              void publishMqttEnvelope({ type: 'presence:hello', mode: targetMode });
              void publishMqttEnvelope({ type: 'rtt:self', t: performance.now() });

              if (pingIntervalRef.current) clearInterval(pingIntervalRef.current);
              pingIntervalRef.current = window.setInterval(() => {
                if (seq !== connectionSeqRef.current) return;
                void publishMqttEnvelope({ type: 'presence:ping', mode: targetMode });
                void publishMqttEnvelope({ type: 'rtt:self', t: performance.now() });
                const now = Date.now();
                for (const [remoteId, lastSeen] of peerLastSeenRef.current.entries()) {
                  if (now - lastSeen > 18_000) {
                    cleanupPeer(remoteId);
                  }
                }
              }, 5000);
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
                if (inner.type === 'rtt:self') {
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
              peerLastSeenRef.current.set(remoteId, Date.now());

              if (inner.type === 'presence:hello' || inner.type === 'presence:ping') {
                let isNew = false;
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
                  isNew = true;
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

                if (inner.type === 'presence:hello') {
                  void publishMqttEnvelope({ type: 'presence:ping', mode: targetMode });
                }
                if (isNew || !peerConnectionsRef.current.has(remoteId)) {
                  const initiator = pid < remoteId;
                  void createPeerConnection(remoteId, remoteName, initiator);
                }
                return;
              }

              if (inner.type === 'presence:bye') {
                cleanupPeer(remoteId);
                return;
              }

              await handleSignalingMessage(inner, 'ws-relay');
            },
            onError: () => {
              if (seq !== connectionSeqRef.current) return;
              if (!settled) {
                settled = true;
                setConnectError('GENERIC');
                setConnectionState('disconnected');
                resolve(false);
              }
            },
          });

          mqttRef.current = client;
          client.connect();
        });
      } catch {
        if (seq === connectionSeqRef.current) {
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
      ensureLocalMic,
      handleSignalingMessage,
      publishMqttEnvelope,
    ],
  );

  const connectRef = useRef<
    ((code: string, pass: string, targetMode: TransportMode) => Promise<boolean>) | null
  >(null);

  const connect = useCallback(
    async (targetChannelCode: string, targetPasscode: string, targetMode: TransportMode) => {
      teardownTransportOnly();
      const seq = connectionSeqRef.current;
      setConnectError(null);
      setConnectionState('connecting');

      const cleanedCode = targetChannelCode.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
      if (cleanedCode.length < 2) {
        shouldStayConnectedRef.current = false;
        setConnectionState('disconnected');
        setConnectError('INVALID_CHANNEL');
        return false;
      }
      if (targetPasscode.length < 4 || targetPasscode.length > 64) {
        shouldStayConnectedRef.current = false;
        setConnectionState('disconnected');
        setConnectError('INVALID_PASSCODE');
        return false;
      }

      channelRef.current = { code: cleanedCode, pass: targetPasscode, mode: targetMode };
      setChannelCode(cleanedCode);
      setPasscode(targetPasscode);
      setMode(targetMode);
      shouldStayConnectedRef.current = true;
      try {
        localStorage.setItem(
          SESSION_STORAGE_KEY,
          JSON.stringify({ channelCode: cleanedCode, passcode: targetPasscode, mode: targetMode } satisfies SavedSession),
        );
      } catch {
        // ignore
      }

      const hasCustomServer = Boolean(getCustomServerUrl());
      if (isNativeCapacitorOrigin() && !hasCustomServer) {
        const ok = await connectServerlessWss(cleanedCode, targetPasscode, targetMode, seq);
        if (!ok && seq === connectionSeqRef.current) {
          shouldStayConnectedRef.current = false;
        }
        return ok;
      }

      try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (authToken) headers.Authorization = `Bearer ${authToken}`;

        const res = await fetch(resolveApiUrl('/api/channels/join'), {
          method: 'POST',
          headers,
          body: JSON.stringify({
            channelCode: cleanedCode,
            passcode: targetPasscode,
            deviceName: deviceNameRef.current,
            avatarDataUrl: avatarRef.current,
            mode: targetMode,
          }),
        });

        if (seq !== connectionSeqRef.current) return false;

        const data = (await res.json()) as {
          error?: string;
          roomToken?: string;
          peerId?: string;
          channelCode?: string;
        };

        if (!res.ok || !data.roomToken) {
          if (res.status === 404 && !hasCustomServer) {
            return connectServerlessWss(cleanedCode, targetPasscode, targetMode, seq);
          }
          shouldStayConnectedRef.current = false;
          try {
            localStorage.removeItem(SESSION_STORAGE_KEY);
          } catch {
            // ignore
          }
          setConnectionState('disconnected');
          setConnectError(data.error ?? 'GENERIC');
          return false;
        }

        await ensureLocalMic();
        if (seq !== connectionSeqRef.current) return false;

        const ws = new WebSocket(resolveWsUrl(`/ws?token=${encodeURIComponent(data.roomToken)}`));
        wsRef.current = ws;

        ws.onopen = () => {
          if (seq !== connectionSeqRef.current) {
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
        };

        ws.onmessage = async (event) => {
          if (seq !== connectionSeqRef.current) return;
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
            setPeers(others.map((p) => ({ ...p, iceType: 'connecting' })));
            for (const other of others) {
              const initiator = pid < other.peerId;
              void createPeerConnection(other.peerId, other.deviceName, initiator);
            }
            return;
          }

          if (type === 'peer:joined') {
            const peer = msg.peer as PeerInfo;
            if (!peer || peer.peerId === myPeerIdRef.current) return;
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
          if (seq !== connectionSeqRef.current) return;
          if (shouldStayConnectedRef.current) {
            setConnectionState('connecting');
            if (reconnectTimerRef.current === null) {
              reconnectTimerRef.current = window.setTimeout(() => {
                reconnectTimerRef.current = null;
                if (shouldStayConnectedRef.current && connectRef.current) {
                  const { code, pass, mode: m } = channelRef.current;
                  void connectRef.current(code, pass, m);
                }
              }, 2000);
            }
          } else {
            setConnectionState('disconnected');
          }
        };

        ws.onerror = () => {
          if (seq !== connectionSeqRef.current) return;
          if (!shouldStayConnectedRef.current) {
            setConnectError('GENERIC');
            setConnectionState('disconnected');
          }
        };

        return true;
      } catch {
        if (seq !== connectionSeqRef.current) return false;
        if (!hasCustomServer) {
          return connectServerlessWss(cleanedCode, targetPasscode, targetMode, seq);
        }
        setConnectError('GENERIC');
        setConnectionState('disconnected');
        return false;
      }
    },
    [
      acquireBackgroundProtections,
      authToken,
      cleanupPeer,
      connectServerlessWss,
      createPeerConnection,
      ensureLocalMic,
      handleSignalingMessage,
      teardownTransportOnly,
    ],
  );

  useEffect(() => {
    connectRef.current = connect;
  }, [connect]);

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

  // Background resume / visibility handler: keep audio + socket alive until Disconnect is clicked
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
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onVisibility);
    };
  }, [acquireBackgroundProtections]);

  const toggleVideoCall = useCallback(async () => {
    if (isVideoCallActive) {
      await stopLocalVideo();
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: callFacingMode },
          width: { ideal: 640 },
          height: { ideal: 480 },
        },
        audio: false,
      });
      localVideoStreamRef.current = stream;
      setLocalVideoStream(stream);
      setIsVideoCallActive(true);

      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack) {
        for (const [remoteId, pc] of peerConnectionsRef.current.entries()) {
          const existingVideoSender = pc.getSenders().find((s) => s.track?.kind === 'video');
          if (existingVideoSender) {
            await existingVideoSender.replaceTrack(videoTrack);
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

      // Fallback encrypted low-FPS frame relay when symmetric CGNAT blocks WebRTC P2P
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
            const frameUrl = await compressVideoFrameToDataUrl(previewEl, 320, 0.45);
            sendSignal({ type: 'video:frame', data: frameUrl });
          }
        } catch {
          // ignore frame capture error
        }
      }, 380);
    } catch {
      setMicError('CAM_DENIED');
    }
  }, [callFacingMode, isVideoCallActive, peers.length, renegotiatePeer, sendSignal, stopLocalVideo]);

  const flipCallCamera = useCallback(async () => {
    const nextFacing = callFacingMode === 'user' ? 'environment' : 'user';
    setCallFacingMode(nextFacing);
    if (!isVideoCallActive) return;

    try {
      const nextStream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: nextFacing },
          width: { ideal: 640 },
          height: { ideal: 480 },
        },
        audio: false,
      });
      const newTrack = nextStream.getVideoTracks()[0];
      if (!newTrack) return;

      for (const oldTrack of localVideoStreamRef.current?.getTracks() ?? []) {
        oldTrack.stop();
      }
      localVideoStreamRef.current = nextStream;
      setLocalVideoStream(nextStream);
      if (videoFallbackElRef.current) {
        videoFallbackElRef.current.srcObject = nextStream;
        void videoFallbackElRef.current.play().catch(() => {});
      }

      for (const pc of peerConnectionsRef.current.values()) {
        const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
        if (sender) {
          await sender.replaceTrack(newTrack);
        }
      }
    } catch {
      // Ignore flip error
    }
  }, [callFacingMode, isVideoCallActive]);

  const startTalking = useCallback(async () => {
    const stream = await ensureLocalMic();
    if (!stream) return;

    isTalkingRef.current = true;
    setIsTalking(true);
    playPttStartCue();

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

    const anyWithoutP2P =
      peers.length > 0 &&
      Array.from(peerConnectionsRef.current.values()).some((pc) => pc.connectionState !== 'connected');
    const hasSignaling = wsRef.current?.readyState === WebSocket.OPEN || Boolean(mqttRef.current);

    if (anyWithoutP2P && hasSignaling && !pcmProcessorRef.current) {
      try {
        const ctx = getAudioContext();
        if (ctx.state === 'suspended') {
          await ctx.resume();
        }
        const source = ctx.createMediaStreamSource(stream);
        const processor = ctx.createScriptProcessor(4096, 1, 1);
        const targetRate = 16000;
        const ratio = Math.max(1, ctx.sampleRate / targetRate);
        pcmAccumRef.current = [];

        processor.onaudioprocess = (ev) => {
          if (!isTalkingRef.current && !audioSettingsRef.current.openMic) return;
          const stillMissingP2P = Array.from(peerConnectionsRef.current.values()).some(
            (pc) => pc.connectionState !== 'connected',
          );
          if (!stillMissingP2P) return;

          const input = ev.inputBuffer.getChannelData(0);
          const outLen = Math.floor(input.length / ratio);
          for (let i = 0; i < outLen; i++) {
            const sample = Math.max(-1, Math.min(1, input[Math.floor(i * ratio)] ?? 0));
            pcmAccumRef.current.push(sample < 0 ? sample * 0x8000 : sample * 0x7fff);
          }

          // Batch ~240ms (~3840 samples) per packet so MQTT/WS never floods on mobile
          if (pcmAccumRef.current.length >= 3840) {
            const int16 = new Int16Array(pcmAccumRef.current);
            pcmAccumRef.current = [];
            const bytes = new Uint8Array(int16.buffer);
            let bin = '';
            for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
            sendSignal({
              type: 'audio:pcm',
              rate: targetRate,
              data: btoa(bin),
            });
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
  }, [ensureLocalMic, peers.length, sendSignal, startSpectrumLoop]);

  const stopTalking = useCallback(() => {
    if (!isTalkingRef.current) return;
    isTalkingRef.current = false;
    setIsTalking(false);

    if (audioSettingsRef.current.rogerBeep) {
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
  }, [sendSignal, stopSpectrumLoop]);

  // When Open Mic / Phone Call mode turns ON/OFF while connected, activate/stop mic & fallback stream cleanly
  useEffect(() => {
    const isLinkReady = connectionState === 'connected' || offlineConnected;
    if (!isLinkReady) return;
    if (audioSettings.openMic) {
      void startTalking();
    } else if (isTalkingRef.current) {
      stopTalking();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audioSettings.openMic, connectionState, offlineConnected]);

  const sendMessage = useCallback(
    async (payload: {
      kind: ChannelMessage['kind'];
      text?: string;
      imageDataUrl?: string;
      videoDataUrl?: string;
      caption?: string;
      statusCode?: string;
    }) => {
      const id = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
      const timestamp = Date.now();
      const { code, pass } = channelRef.current;
      const plaintext = JSON.stringify({
        text: payload.text,
        imageDataUrl: payload.imageDataUrl,
        videoDataUrl: payload.videoDataUrl,
        caption: payload.caption,
        statusCode: payload.statusCode,
        avatarDataUrl: avatarRef.current,
      });

      const encrypted = await encryptPayload(code || 'OFFLINE', pass || 'HOTSPOT', plaintext);

      let sentOverWebRtc = false;
      const sendOverDc = (dc: RTCDataChannel) => {
        const envelope = JSON.stringify({
          type: 'msg:encrypted',
          id,
          kind: payload.kind,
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
        sendSignal({
          type: 'msg:encrypted',
          id,
          kind: payload.kind,
          iv: encrypted.iv,
          ciphertext: encrypted.ciphertext,
          timestamp,
        });
      }

      const localMsg: ChannelMessage = {
        id,
        kind: payload.kind,
        senderId: myPeerIdRef.current ?? 'self',
        senderName: deviceNameRef.current,
        senderAvatar: avatarRef.current,
        timestamp,
        isSelf: true,
        text: payload.text,
        imageDataUrl: payload.imageDataUrl,
        videoDataUrl: payload.videoDataUrl,
        caption: payload.caption,
        statusCode: payload.statusCode,
        encrypted: encrypted.aes,
        transport: offlineConnected ? 'hotspot-qr' : sentOverWebRtc ? 'webrtc' : 'ws-relay',
      };

      setMessages((prev) => [...prev, localMsg]);
      return localMsg;
    },
    [offlineConnected, peers, sendSignal],
  );

  // Zero-Internet Offline Hotspot Direct QR / Short Code P2P Pairing
  const closeOfflineDirect = useCallback(() => {
    offlineDcRef.current?.close();
    offlineDcRef.current = null;
    offlinePcRef.current?.close();
    offlinePcRef.current = null;
    setOfflineRole('none');
    setOfflineOfferCode('');
    setOfflineAnswerCode('');
    setOfflineConnected(false);
    setOfflineGenerating(false);
  }, []);

  const waitForIceGathering = (pc: RTCPeerConnection, maxWaitMs = 1500): Promise<void> => {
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
          // Once a local host UDP/TCP candidate is gathered, finish shortly so QR renders fast
          fastTimer = window.setTimeout(() => {
            cleanup();
            resolve();
          }, 350);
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
      const tunedSdp = preferHighQualityOpus(offer.sdp ?? '');
      try {
        await pc.setLocalDescription({ type: offer.type, sdp: tunedSdp });
      } catch {
        await pc.setLocalDescription(offer);
      }
      await waitForIceGathering(pc);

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
        const tunedSdp = preferHighQualityOpus(answer.sdp ?? '');
        try {
          await pc.setLocalDescription({ type: answer.type, sdp: tunedSdp });
        } catch {
          await pc.setLocalDescription(answer);
        }
        await waitForIceGathering(pc);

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
    connect,
    disconnect,
    startTalking,
    stopTalking,
    sendMessage,
    // Video call
    isVideoCallActive,
    callFacingMode,
    localVideoStream,
    remoteVideoStreams,
    remoteVideoFrames,
    toggleVideoCall,
    flipCallCamera,
    // Offline hotspot direct QR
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
