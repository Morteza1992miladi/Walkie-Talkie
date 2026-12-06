import { useCallback, useEffect, useRef, useState } from 'react';
import type { AudioSettings, ChannelMessage, PeerInfo, TransportMode } from '../types/intercom';
import { decryptPayload, encryptPayload } from '../utils/crypto';
import {
  getAudioContext,
  playPttStartCue,
  playRogerBeep,
  playSosAlertSound,
  preferHighQualityOpus,
} from '../utils/audioEngine';
import { getCustomServerUrl, resolveApiUrl, resolveWsUrl } from '../utils/serverUrl';
import { decodeCompactSignal, encodeCompactSignal } from '../utils/compactSdp';
import { deriveChannelTopic, ServerlessMqttSignaling } from '../utils/mqttSignaling';

interface UseIntercomOptions {
  deviceName: string;
  authToken: string | null;
  audioSettings: AudioSettings;
  onIncomingSos?: (senderName: string) => void;
}

interface PendingChunkBuffer {
  total: number;
  parts: string[];
  received: number;
}

const STUN_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
];

const DATA_CHUNK_SIZE = 16000;

function isNativeCapacitorOrigin(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.location.protocol === 'capacitor:') return true;
  // Capacitor Android WebView serves bundled assets on https://localhost (no port)
  if (window.location.hostname === 'localhost' && !window.location.port) return true;
  return false;
}

export function useIntercom({
  deviceName,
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

  // Offline Zero-Internet Hotspot QR Direct state
  const [offlineRole, setOfflineRole] = useState<'none' | 'host' | 'guest'>('none');
  const [offlineOfferCode, setOfflineOfferCode] = useState<string>('');
  const [offlineAnswerCode, setOfflineAnswerCode] = useState<string>('');
  const [offlineConnected, setOfflineConnected] = useState<boolean>(false);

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
  const audioSettingsRef = useRef<AudioSettings>(audioSettings);
  const isTalkingRef = useRef<boolean>(false);

  const localStreamRef = useRef<MediaStream | null>(null);
  const peerConnectionsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const dataChannelsRef = useRef<Map<string, RTCDataChannel>>(new Map());
  const pendingIceRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const remoteAudiosRef = useRef<Map<string, HTMLAudioElement>>(new Map());
  const chunkBuffersRef = useRef<Map<string, PendingChunkBuffer>>(new Map());

  const offlinePcRef = useRef<RTCPeerConnection | null>(null);
  const offlineDcRef = useRef<RTCDataChannel | null>(null);

  const pcmProcessorRef = useRef<ScriptProcessorNode | null>(null);
  const pcmSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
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
      JSON.stringify({ ...inner, fromPeerId: pid, deviceName: deviceNameRef.current }),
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
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'peer:update', deviceName, mode }));
    } else if (mqttRef.current) {
      void publishMqttEnvelope({ type: 'presence:ping', mode });
    }
  }, [deviceName, mode, publishMqttEnvelope]);

  useEffect(() => {
    audioSettingsRef.current = audioSettings;
    if (localStreamRef.current) {
      for (const track of localStreamRef.current.getAudioTracks()) {
        track.enabled = isTalkingRef.current || audioSettings.openMic;
      }
    }
    for (const audioEl of remoteAudiosRef.current.values()) {
      audioEl.volume = Math.min(1, Math.max(0.1, audioSettings.speakerGain));
    }
  }, [audioSettings]);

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
    let audioEl = remoteAudiosRef.current.get(peerId);
    if (!audioEl) {
      audioEl = document.createElement('audio');
      audioEl.autoplay = true;
      audioEl.setAttribute('playsinline', 'true');
      remoteAudiosRef.current.set(peerId, audioEl);
    }
    audioEl.srcObject = stream;
    audioEl.volume = Math.min(1, Math.max(0.1, audioSettingsRef.current.speakerGain));
    void audioEl.play().catch(() => {
      // Resumes after gesture
    });
  }, []);

  const handleIncomingEncryptedPayload = useCallback(
    async (
      payload: {
        id: string;
        fromPeerId: string;
        deviceName: string;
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
          caption?: string;
          statusCode?: string;
        };

        const msg: ChannelMessage = {
          id: payload.id,
          kind: payload.kind,
          senderId: payload.fromPeerId,
          senderName: payload.deviceName,
          timestamp: payload.timestamp || Date.now(),
          isSelf: false,
          text: parsed.text,
          imageDataUrl: parsed.imageDataUrl,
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
              };
              void handleIncomingEncryptedPayload(
                {
                  id: fullPayload.id,
                  fromPeerId: remotePeerId,
                  deviceName: fullPayload.deviceName ?? remoteName,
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
        await pc.setLocalDescription(offer);
        sendSignal({
          type: 'rtc:offer',
          targetPeerId: remotePeerId,
          payload: pc.localDescription,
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
      const gain = ctx.createGain();
      gain.gain.value = Math.min(1.5, Math.max(0.1, audioSettingsRef.current.speakerGain));
      source.buffer = buffer;
      source.connect(gain);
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
    const audio = remoteAudiosRef.current.get(leftId);
    if (audio) {
      audio.pause();
      audio.srcObject = null;
      remoteAudiosRef.current.delete(leftId);
    }
    setPeers((prev) => prev.filter((p) => p.peerId !== leftId));
  }, []);

  const disconnect = useCallback(() => {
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

    for (const audio of remoteAudiosRef.current.values()) {
      audio.pause();
      audio.srcObject = null;
    }
    remoteAudiosRef.current.clear();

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
    setConnectionState('disconnected');
  }, [publishMqttEnvelope, stopSpectrumLoop]);

  const handleSignalingMessage = useCallback(
    async (msg: Record<string, unknown>, transport: 'ws-relay' | 'webrtc') => {
      const type = msg.type;
      const pid = myPeerIdRef.current;

      if (type === 'rtc:offer') {
        if (msg.targetPeerId && msg.targetPeerId !== pid) return;
        const fromPeerId = String(msg.fromPeerId);
        const payload = msg.payload as RTCSessionDescriptionInit;
        const pc = await createPeerConnection(fromPeerId, String(msg.deviceName ?? 'Unit'), false);
        await pc.setRemoteDescription(new RTCSessionDescription(payload));
        const queued = pendingIceRef.current.get(fromPeerId) ?? [];
        for (const c of queued) {
          await pc.addIceCandidate(new RTCIceCandidate(c));
        }
        pendingIceRef.current.delete(fromPeerId);

        const answer = await pc.createAnswer();
        answer.sdp = preferHighQualityOpus(answer.sdp ?? '');
        await pc.setLocalDescription(answer);
        sendSignal({
          type: 'rtc:answer',
          targetPeerId: fromPeerId,
          payload: pc.localDescription,
        });
        return;
      }

      if (type === 'rtc:answer') {
        if (msg.targetPeerId && msg.targetPeerId !== pid) return;
        const fromPeerId = String(msg.fromPeerId);
        const payload = msg.payload as RTCSessionDescriptionInit;
        const pc = peerConnectionsRef.current.get(fromPeerId);
        if (!pc) return;
        await pc.setRemoteDescription(new RTCSessionDescription(payload));
        const queued = pendingIceRef.current.get(fromPeerId) ?? [];
        for (const c of queued) {
          await pc.addIceCandidate(new RTCIceCandidate(c));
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
    async (cleanedCode: string, targetPasscode: string, targetMode: TransportMode): Promise<boolean> => {
      try {
        await ensureLocalMic();
        const pid = crypto.randomUUID ? crypto.randomUUID() : `wl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        myPeerIdRef.current = pid;
        setMyPeerId(pid);

        const topic = await deriveChannelTopic(cleanedCode, targetPasscode);

        return await new Promise<boolean>((resolve) => {
          let settled = false;
          const client = new ServerlessMqttSignaling({
            topic,
            clientId: `wl-${pid.slice(0, 12)}-${Math.random().toString(36).slice(2, 6)}`,
            onConnected: () => {
              if (!settled) {
                settled = true;
                resolve(true);
              }
              setConnectionState('connected');
              void publishMqttEnvelope({ type: 'presence:hello', mode: targetMode });
              void publishMqttEnvelope({ type: 'rtt:self', t: performance.now() });

              pingIntervalRef.current = window.setInterval(() => {
                void publishMqttEnvelope({ type: 'presence:ping', mode: targetMode });
                void publishMqttEnvelope({ type: 'rtt:self', t: performance.now() });
                const now = Date.now();
                for (const [remoteId, lastSeen] of peerLastSeenRef.current.entries()) {
                  if (now - lastSeen > 16_000) {
                    cleanupPeer(remoteId);
                  }
                }
              }, 5000);
            },
            onMessage: async (rawEnvelope) => {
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
              const remoteMode = inner.mode === 'hotspot' ? 'hotspot' : 'internet';
              peerLastSeenRef.current.set(remoteId, Date.now());

              if (inner.type === 'presence:hello' || inner.type === 'presence:ping') {
                let isNew = false;
                setPeers((prev) => {
                  const existing = prev.find((p) => p.peerId === remoteId);
                  if (existing) {
                    return prev.map((p) =>
                      p.peerId === remoteId ? { ...p, deviceName: remoteName, mode: remoteMode } : p,
                    );
                  }
                  isNew = true;
                  return [
                    ...prev,
                    {
                      peerId: remoteId,
                      deviceName: remoteName,
                      mode: remoteMode,
                      talking: false,
                      status: 'standby',
                      joinedAt: Date.now(),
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
        setConnectError('GENERIC');
        setConnectionState('disconnected');
        return false;
      }
    },
    [cleanupPeer, createPeerConnection, ensureLocalMic, handleSignalingMessage, publishMqttEnvelope],
  );

  const connect = useCallback(
    async (targetChannelCode: string, targetPasscode: string, targetMode: TransportMode) => {
      disconnect();
      setConnectError(null);
      setConnectionState('connecting');

      const cleanedCode = targetChannelCode.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
      if (cleanedCode.length < 2) {
        setConnectionState('disconnected');
        setConnectError('INVALID_CHANNEL');
        return false;
      }
      if (targetPasscode.length < 4 || targetPasscode.length > 64) {
        setConnectionState('disconnected');
        setConnectError('INVALID_PASSCODE');
        return false;
      }

      channelRef.current = { code: cleanedCode, pass: targetPasscode, mode: targetMode };
      setChannelCode(cleanedCode);
      setPasscode(targetPasscode);
      setMode(targetMode);

      const hasCustomServer = Boolean(getCustomServerUrl());
      if (isNativeCapacitorOrigin() && !hasCustomServer) {
        return connectServerlessWss(cleanedCode, targetPasscode, targetMode);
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
            mode: targetMode,
          }),
        });

        const data = (await res.json()) as {
          error?: string;
          roomToken?: string;
          peerId?: string;
          channelCode?: string;
        };

        if (!res.ok || !data.roomToken) {
          // If backend returned 404 (static host), fall back to serverless encrypted WSS
          if (res.status === 404 && !hasCustomServer) {
            return connectServerlessWss(cleanedCode, targetPasscode, targetMode);
          }
          setConnectionState('disconnected');
          setConnectError(data.error ?? 'GENERIC');
          return false;
        }

        await ensureLocalMic();

        const ws = new WebSocket(resolveWsUrl(`/ws?token=${encodeURIComponent(data.roomToken)}`));
        wsRef.current = ws;

        ws.onopen = () => {
          setConnectionState('connected');
          pingIntervalRef.current = window.setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'ping', t: performance.now() }));
            }
          }, 4000);
          ws.send(JSON.stringify({ type: 'ping', t: performance.now() }));
        };

        ws.onmessage = async (event) => {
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
          setConnectionState('disconnected');
        };

        ws.onerror = () => {
          setConnectError('GENERIC');
          setConnectionState('disconnected');
        };

        return true;
      } catch {
        // If custom server is not set and fetch fails, automatically use encrypted serverless WSS
        if (!hasCustomServer) {
          return connectServerlessWss(cleanedCode, targetPasscode, targetMode);
        }
        setConnectError('GENERIC');
        setConnectionState('disconnected');
        return false;
      }
    },
    [
      authToken,
      cleanupPeer,
      connectServerlessWss,
      createPeerConnection,
      disconnect,
      ensureLocalMic,
      handleSignalingMessage,
    ],
  );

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

    if (anyWithoutP2P && hasSignaling) {
      try {
        const ctx = getAudioContext();
        if (ctx.state === 'suspended') {
          await ctx.resume();
        }
        const source = ctx.createMediaStreamSource(stream);
        const processor = ctx.createScriptProcessor(4096, 1, 1);
        const targetRate = 16000;
        const ratio = Math.max(1, ctx.sampleRate / targetRate);

        processor.onaudioprocess = (ev) => {
          if (!isTalkingRef.current) return;
          const stillMissingP2P = Array.from(peerConnectionsRef.current.values()).some(
            (pc) => pc.connectionState !== 'connected',
          );
          if (!stillMissingP2P) return;

          const input = ev.inputBuffer.getChannelData(0);
          const outLen = Math.floor(input.length / ratio);
          if (outLen <= 0) return;

          const int16 = new Int16Array(outLen);
          for (let i = 0; i < outLen; i++) {
            const sample = Math.max(-1, Math.min(1, input[Math.floor(i * ratio)] ?? 0));
            int16[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
          }
          const bytes = new Uint8Array(int16.buffer);
          let bin = '';
          for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
          sendSignal({
            type: 'audio:pcm',
            rate: targetRate,
            data: btoa(bin),
          });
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

    sendSignal({ type: 'ptt:state', talking: false, peerId: myPeerIdRef.current });
    if (offlineDcRef.current?.readyState === 'open') {
      offlineDcRef.current.send(
        JSON.stringify({ type: 'ptt:state', talking: false, deviceName: deviceNameRef.current }),
      );
    }
  }, [sendSignal, stopSpectrumLoop]);

  const sendMessage = useCallback(
    async (payload: {
      kind: ChannelMessage['kind'];
      text?: string;
      imageDataUrl?: string;
      caption?: string;
      statusCode?: string;
    }) => {
      const id = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
      const timestamp = Date.now();
      const { code, pass } = channelRef.current;
      const plaintext = JSON.stringify({
        text: payload.text,
        imageDataUrl: payload.imageDataUrl,
        caption: payload.caption,
        statusCode: payload.statusCode,
      });

      const encrypted = await encryptPayload(code || 'OFFLINE', pass || 'HOTSPOT', plaintext);

      let sentOverWebRtc = false;
      const sendOverDc = (dc: RTCDataChannel) => {
        const envelope = JSON.stringify({
          type: 'msg:encrypted',
          id,
          kind: payload.kind,
          deviceName: deviceNameRef.current,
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
        timestamp,
        isSelf: true,
        text: payload.text,
        imageDataUrl: payload.imageDataUrl,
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
  }, []);

  const waitForIceGathering = (pc: RTCPeerConnection, timeoutMs = 2200): Promise<void> => {
    if (pc.iceGatheringState === 'complete') return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      const handler = () => {
        if (pc.iceGatheringState === 'complete') {
          clearTimeout(timer);
          pc.removeEventListener('icegatheringstatechange', handler);
          resolve();
        }
      };
      pc.addEventListener('icegatheringstatechange', handler);
    });
  };

  const startOfflineHost = useCallback(async () => {
    closeOfflineDirect();
    setOfflineRole('host');
    setMode('hotspot');
    channelRef.current = { code: 'HOTSPOT-QR', pass: passcode || 'HOTSPOT', mode: 'hotspot' };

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
      if (pc.connectionState === 'connected') setOfflineConnected(true);
      if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        setOfflineConnected(false);
      }
    };

    const dc = pc.createDataChannel('wavelink-data', { ordered: true });
    offlineDcRef.current = dc;
    dc.onopen = () => setOfflineConnected(true);
    dc.onclose = () => setOfflineConnected(false);
    wireDataChannel(dc, 'offline-peer', 'Hotspot Peer', 'hotspot-qr');

    const offer = await pc.createOffer();
    offer.sdp = preferHighQualityOpus(offer.sdp ?? '');
    await pc.setLocalDescription(offer);
    await waitForIceGathering(pc);

    const encoded = await encodeCompactSignal({
      t: 'offer',
      n: deviceNameRef.current,
      sdp: pc.localDescription ?? offer,
    });
    setOfflineOfferCode(encoded);
    return encoded;
  }, [attachRemoteStream, closeOfflineDirect, ensureLocalMic, passcode, wireDataChannel]);

  const joinOfflineHost = useCallback(
    async (offerCode: string) => {
      closeOfflineDirect();
      setOfflineRole('guest');
      setMode('hotspot');
      channelRef.current = { code: 'HOTSPOT-QR', pass: passcode || 'HOTSPOT', mode: 'hotspot' };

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
        if (pc.connectionState === 'connected') setOfflineConnected(true);
        if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed' || pc.connectionState === 'closed') {
          setOfflineConnected(false);
        }
      };
      pc.ondatachannel = (e) => {
        offlineDcRef.current = e.channel;
        e.channel.onopen = () => setOfflineConnected(true);
        e.channel.onclose = () => setOfflineConnected(false);
        wireDataChannel(e.channel, 'offline-host', parsed.n || 'Host', 'hotspot-qr');
      };

      await pc.setRemoteDescription(new RTCSessionDescription(parsed.sdp));
      const answer = await pc.createAnswer();
      answer.sdp = preferHighQualityOpus(answer.sdp ?? '');
      await pc.setLocalDescription(answer);
      await waitForIceGathering(pc);

      const encoded = await encodeCompactSignal({
        t: 'answer',
        n: deviceNameRef.current,
        sdp: pc.localDescription ?? answer,
      });
      setOfflineAnswerCode(encoded);
      return encoded;
    },
    [attachRemoteStream, closeOfflineDirect, ensureLocalMic, passcode, wireDataChannel],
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
      disconnect();
      closeOfflineDirect();
    };
  }, [closeOfflineDirect, disconnect]);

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
    // Offline hotspot direct QR
    offlineRole,
    offlineOfferCode,
    offlineAnswerCode,
    offlineConnected,
    startOfflineHost,
    joinOfflineHost,
    completeOfflineHost,
    closeOfflineDirect,
  };
}
