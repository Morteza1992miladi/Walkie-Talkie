export type TransportMode = 'internet' | 'hotspot';

export type LanguageCode = 'fa' | 'en' | 'ar' | 'tr' | 'ru' | 'es' | 'fr' | 'de';

export type AppTab = 'radio' | 'media' | 'security' | 'language';

export interface PeerInfo {
  peerId: string;
  deviceName: string;
  mode: TransportMode;
  talking: boolean;
  status: string;
  joinedAt: number;
  p2pState?: RTCPeerConnectionState | 'offline-p2p';
  iceType?: 'local-lan' | 'p2p-stun' | 'ws-relay' | 'connecting';
}

export interface ChannelMessage {
  id: string;
  kind: 'photo' | 'text' | 'sos' | 'status';
  senderId: string;
  senderName: string;
  timestamp: number;
  isSelf: boolean;
  text?: string;
  imageDataUrl?: string;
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
  speakerGain: number;
  openMic: boolean;
}

export interface NetworkInfo {
  port: number;
  addresses: Array<{ name: string; address: string }>;
}
