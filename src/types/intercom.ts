export type TransportMode = 'internet' | 'hotspot';

export type LanguageCode =
  | 'fa'
  | 'en'
  | 'ar'
  | 'tr'
  | 'ru'
  | 'es'
  | 'fr'
  | 'de'
  | 'ku'
  | 'ur'
  | 'ps'
  | 'az'
  | 'uz'
  | 'hy'
  | 'ka'
  | 'zh'
  | 'ja'
  | 'ko'
  | 'hi'
  | 'bn'
  | 'id'
  | 'ms'
  | 'pt'
  | 'it'
  | 'nl'
  | 'pl'
  | 'uk'
  | 'sv';

export type AppTab = 'radio' | 'history' | 'language';

export type ThemeMode = 'dark' | 'light' | 'system' | 'schedule';

export interface ThemeConfig {
  mode: ThemeMode;
  lightStart: string; // HH:MM
  darkStart: string; // HH:MM
}

export type AudioQuality = 'standard' | 'high' | 'ultra';

export type LensMode = 'wide' | 'standard' | 'macro';

export type FlashMode = 'off' | 'auto' | 'on-capture' | 'always-on';

export type TorchPattern =
  | 'steady'
  | 'slow-blink'
  | 'continuous-blink'
  | 'ultra-strobe'
  | 'double-pause'
  | 'triple-pause'
  | 'sos';

export type CameraResolutionPreset = 'auto' | '4k' | '1080p' | '720p';

export interface CameraSettings {
  lensMode: LensMode;
  zoomLevel: number; // 1.0 to 5.0 (for macro/magnifier)
  torchEnabled: boolean;
  flashMode?: FlashMode;
  highResVideo: boolean;
  resolutionPreset?: CameraResolutionPreset;
  customRearDeviceId?: string;
}

export interface PeerInfo {
  peerId: string;
  deviceName: string;
  avatarDataUrl?: string;
  mode: TransportMode;
  talking: boolean;
  videoActive?: boolean;
  status: string;
  joinedAt: number;
  p2pState?: RTCPeerConnectionState | 'offline-p2p';
  iceType?: 'local-lan' | 'p2p-stun' | 'ws-relay' | 'connecting';
}

export interface RadarPeer {
  radarId: string;
  deviceName: string;
  avatarDataUrl?: string;
  mode: TransportMode;
  source: 'lan-udp' | 'ws-radar' | 'mqtt-radar';
  channelHint?: string;
  online: boolean;
  lastSeen: number;
}

export interface TrustedContact {
  id: string; // peerName/radarId normalized key
  radarId?: string;
  deviceName: string;
  avatarDataUrl?: string;
  channelCode: string;
  passcode: string;
  mode: TransportMode;
  lastConnectedAt: number;
}

export interface IncomingCallInvite {
  id: string;
  fromRadarId: string;
  fromName: string;
  fromAvatar?: string;
  channelCode: string;
  passcode?: string;
  mode: TransportMode;
  receivedAt: number;
}

export interface CallHistoryEntry {
  id: string;
  channelCode: string;
  mode: TransportMode;
  participants: Array<{ name: string; avatarDataUrl?: string }>;
  maxTotalParticipants: number;
  sessionType: 'one-to-one' | 'group';
  startedAt: number;
  endedAt: number;
  durationSec: number;
  hadVideo: boolean;
}

export interface IncomingTransferPreview {
  transferId: string;
  senderId: string;
  senderName: string;
  senderAvatar?: string;
  kind: 'text' | 'photo' | 'video' | 'audio' | 'file';
  fileName?: string;
  fileSize?: number;
  thumbnailDataUrl?: string;
  previewText?: string;
  percent: number;
  receivedChunks: number;
  totalChunks: number;
  isPrivate?: boolean;
  startedAt: number;
}

export interface ChannelMessage {
  id: string;
  kind: 'photo' | 'video' | 'audio' | 'file' | 'text' | 'sos' | 'status';
  senderId: string;
  senderName: string;
  senderAvatar?: string;
  targetPeerId?: string;
  targetPeerName?: string;
  timestamp: number;
  isSelf: boolean;
  text?: string;
  imageDataUrl?: string;
  videoDataUrl?: string;
  audioDataUrl?: string;
  fileDataUrl?: string;
  fileName?: string;
  fileSize?: number;
  caption?: string;
  statusCode?: string;
  encrypted: boolean;
  transport: 'webrtc' | 'ws-relay' | 'hotspot-qr';
}

export interface AuthUser {
  id: string;
  username: string;
  deviceName: string;
  savedChannels: string[];
}

export type CallAlertTone = 'gentle' | 'chime' | 'classic' | 'silent';

export interface AudioSettings {
  noiseSuppression: boolean;
  echoCancellation: boolean;
  autoGainControl: boolean;
  rogerBeep: boolean;
  speakerGain: number; // 0.3 to 3.0 (30% - 300%)
  openMic: boolean;
  voxEnabled?: boolean;
  audioQuality: AudioQuality;
  callAlertTone?: CallAlertTone;
  callAlertVolume?: number; // 0.0 to 1.0 (default 0.35 gentle)
  callAlertVibrate?: boolean;
}

export interface NetworkInfo {
  port: number;
  addresses: Array<{ name: string; address: string }>;
}

export interface CallCameraInfo {
  width: number;
  height: number;
  zoom: number;
  label: string;
  activeDeviceId: string;
  torchSupported?: boolean;
  minZoom?: number;
  maxZoom?: number;
  rearCameras: Array<{ deviceId: string; label: string }>;
}

