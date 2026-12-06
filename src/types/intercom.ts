export type TransportMode = 'internet' | 'hotspot';

export type LanguageCode = 'fa' | 'en' | 'ar' | 'tr' | 'ru' | 'es' | 'fr' | 'de';

export type AppTab = 'radio' | 'media' | 'security' | 'language';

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

export interface ChannelMessage {
  id: string;
  kind: 'photo' | 'video' | 'text' | 'sos' | 'status';
  senderId: string;
  senderName: string;
  senderAvatar?: string;
  timestamp: number;
  isSelf: boolean;
  text?: string;
  imageDataUrl?: string;
  videoDataUrl?: string;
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

export interface AudioSettings {
  noiseSuppression: boolean;
  echoCancellation: boolean;
  autoGainControl: boolean;
  rogerBeep: boolean;
  speakerGain: number; // 0.5 to 3.0 (50% - 300%)
  openMic: boolean;
}

export interface NetworkInfo {
  port: number;
  addresses: Array<{ name: string; address: string }>;
}
