import { normalizeChannelCodeInput, normalizePasscodeInput } from './normalizeInput';
import { SharedNostrHub } from './nostrSignaling';
import { SharedWebTorrentHub } from './extraRelays';

interface BrokerConfig {
  id: string;
  url: string;
  username?: string;
  password?: string;
}

const MQTT_BROKERS: BrokerConfig[] = [
  // Port 443 WSS primary passes cellular CGNAT, corporate Wi-Fi & restrictive firewalls
  { id: 'shiftr-443', url: 'wss://public.cloud.shiftr.io', username: 'public', password: 'public' },
  { id: 'emqx-8084', url: 'wss://broker.emqx.io:8084/mqtt' },
  { id: 'hivemq-8884', url: 'wss://broker.hivemq.com:8884/mqtt' },
  { id: 'mosquitto-8081', url: 'wss://test.mosquitto.org:8081/mqtt' },
  { id: 'mqttgo-8084', url: 'wss://mqttgo.io:8084/mqtt' },
];

function encodeVarInt(value: number): number[] {
  const out: number[] = [];
  let x = value;
  do {
    let digit = x % 128;
    x = Math.floor(x / 128);
    if (x > 0) digit |= 0x80;
    out.push(digit);
  } while (x > 0);
  return out;
}

function encodeUtf8String(str: string): Uint8Array<ArrayBuffer> {
  const bytes = new TextEncoder().encode(str);
  const out = new Uint8Array(new ArrayBuffer(2 + bytes.length));
  out[0] = (bytes.length >> 8) & 0xff;
  out[1] = bytes.length & 0xff;
  out.set(bytes, 2);
  return out;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function toArrayBufferView(bytes: number[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(bytes.length));
  out.set(bytes);
  return out;
}

function buildConnectPacket(
  clientId: string,
  username?: string,
  password?: string,
): Uint8Array<ArrayBuffer> {
  const protoName = encodeUtf8String('MQTT');
  let connectFlags = 0x02; // Clean session
  const payloadParts: Uint8Array[] = [encodeUtf8String(clientId)];
  if (username !== undefined) {
    connectFlags |= 0x80;
    payloadParts.push(encodeUtf8String(username));
  }
  if (password !== undefined) {
    connectFlags |= 0x40;
    payloadParts.push(encodeUtf8String(password));
  }
  // 45s keep-alive (0x002d)
  const flagsAndKeepAlive = toArrayBufferView([
    0x04, // MQTT 3.1.1
    connectFlags,
    0x00,
    0x2d,
  ]);
  const variableAndPayload = concatBytes(protoName, flagsAndKeepAlive, ...payloadParts);
  const remaining = toArrayBufferView(encodeVarInt(variableAndPayload.length));
  return concatBytes(toArrayBufferView([0x10]), remaining, variableAndPayload);
}

function buildSubscribePacket(packetId: number, topics: string[]): Uint8Array<ArrayBuffer> {
  const varHeader = toArrayBufferView([(packetId >> 8) & 0xff, packetId & 0xff]);
  const parts: Uint8Array[] = [varHeader];
  for (const topic of topics) {
    parts.push(encodeUtf8String(topic));
    parts.push(toArrayBufferView([0x00]));
  }
  const body = concatBytes(...parts);
  const remaining = toArrayBufferView(encodeVarInt(body.length));
  return concatBytes(toArrayBufferView([0x82]), remaining, body);
}

function buildUnsubscribePacket(packetId: number, topic: string): Uint8Array<ArrayBuffer> {
  const varHeader = toArrayBufferView([(packetId >> 8) & 0xff, packetId & 0xff]);
  const body = concatBytes(varHeader, encodeUtf8String(topic));
  const remaining = toArrayBufferView(encodeVarInt(body.length));
  return concatBytes(toArrayBufferView([0xa2]), remaining, body);
}

function buildPublishPacket(topic: string, message: string): Uint8Array<ArrayBuffer> {
  const topicBytes = encodeUtf8String(topic);
  const msgBytes = new TextEncoder().encode(message);
  const body = concatBytes(topicBytes, msgBytes);
  const remaining = toArrayBufferView(encodeVarInt(body.length));
  return concatBytes(toArrayBufferView([0x30]), remaining, body);
}

function fingerprintMessage(topic: string, payload: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < topic.length; i++) {
    const c = topic.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
  }
  for (let i = 0; i < payload.length; i++) {
    const c = payload.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}:${payload.length}`;
}

export async function deriveChannelTopic(channelCode: string, passcode: string): Promise<string> {
  const normCode = normalizeChannelCodeInput(channelCode) || channelCode.trim().toUpperCase();
  const normPass = normalizePasscodeInput(passcode);
  const raw = new TextEncoder().encode(`wavelink-channel-v2:${normCode}:${normPass}`);
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.subtle) {
    const hashBuf = await globalThis.crypto.subtle.digest('SHA-256', raw);
    const bytes = new Uint8Array(hashBuf);
    let hex = '';
    for (let i = 0; i < 16; i++) {
      hex += bytes[i].toString(16).padStart(2, '0');
    }
    return `wavelink/v2/${hex}`;
  }
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < raw.length; i++) {
    h1 ^= raw[i];
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= raw[raw.length - 1 - i];
    h2 = Math.imul(h2, 0x01000193);
  }
  return `wavelink/v2/${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

interface BrokerSlot {
  config: BrokerConfig;
  ws: WebSocket | null;
  buffer: Uint8Array<ArrayBuffer>;
  pingTimer: number | null;
  reconnectTimer: number | null;
  connectTimeout: number | null;
  connecting: boolean;
  connAcked: boolean;
  failures: number;
  lastPeerRxAt: number;
}

/**
 * Redundant multi-broker WSS MQTT mesh:
 * Connects to port-443 and public MQTT brokers in parallel so phones across different
 * carriers/firewalls intersect seamlessly.
 */
class SharedMqttHub {
  private slots: BrokerSlot[] = MQTT_BROKERS.map((config) => ({
    config,
    ws: null,
    buffer: new Uint8Array(new ArrayBuffer(0)),
    pingTimer: null,
    reconnectTimer: null,
    connectTimeout: null,
    connecting: false,
    connAcked: false,
    failures: 0,
    lastPeerRxAt: 0,
  }));
  private packetSeq = 1;
  // Strictly 8 chars so uniqueClientId stays <= 18 chars (under strict 23-char MQTT 3.1.1 limit)
  private baseClientId = `wl${Math.random().toString(36).slice(2, 8)}`;
  private subscriptions = new Map<string, Set<(payload: string) => void>>();
  private pendingQueue: Array<{ topic: string; message: string }> = [];
  private connectionListeners = new Set<() => void>();
  private errorListeners = new Set<() => void>();

  isOpen(): boolean {
    return this.slots.some((s) => s.connAcked && s.ws?.readyState === WebSocket.OPEN);
  }

  getOpenBrokerCount(): number {
    return this.slots.filter((s) => s.connAcked && s.ws?.readyState === WebSocket.OPEN).length;
  }

  onConnected(cb: () => void): () => void {
    this.connectionListeners.add(cb);
    if (this.isOpen()) {
      queueMicrotask(cb);
    }
    return () => {
      this.connectionListeners.delete(cb);
    };
  }

  onError(cb: () => void): () => void {
    this.errorListeners.add(cb);
    return () => {
      this.errorListeners.delete(cb);
    };
  }

  subscribe(topic: string, handler: (payload: string) => void): () => void {
    let set = this.subscriptions.get(topic);
    const isNewTopic = !set;
    if (!set) {
      set = new Set();
      this.subscriptions.set(topic, set);
    }
    set.add(handler);

    if (isNewTopic) {
      const subPkt = buildSubscribePacket(this.nextPacketId(), [topic]);
      for (const slot of this.slots) {
        if (slot.connAcked && slot.ws?.readyState === WebSocket.OPEN) {
          try {
            slot.ws.send(subPkt);
          } catch {
            // ignore
          }
        }
      }
    }
    this.ensureConnected();

    return () => {
      const listeners = this.subscriptions.get(topic);
      if (!listeners) return;
      listeners.delete(handler);
      if (listeners.size === 0) {
        this.subscriptions.delete(topic);
        const unsubPkt = buildUnsubscribePacket(this.nextPacketId(), topic);
        for (const slot of this.slots) {
          if (slot.connAcked && slot.ws?.readyState === WebSocket.OPEN) {
            try {
              slot.ws.send(unsubPkt);
            } catch {
              // ignore
            }
          }
        }
      }
    };
  }

  publish(topic: string, message: string, options?: { fastOnly?: boolean }): void {
    const openSlots = this.slots.filter((s) => s.connAcked && s.ws?.readyState === WebSocket.OPEN);
    if (openSlots.length > 0) {
      const pkt = buildPublishPacket(topic, message);
      // Fan out control/presence/chat packets across ALL open brokers;
      // route large payloads and high-rate real-time voice frames to top active brokers to save weak-net upload bandwidth.
      const now = Date.now();
      let targets = openSlots;
      if ((options?.fastOnly || message.length > 24_000) && openSlots.length > 2) {
        const active = openSlots.filter(
          (s) => s.config.id === 'shiftr-443' || now - s.lastPeerRxAt < 60_000,
        );
        const cap = options?.fastOnly ? 2 : 3;
        targets = active.length > 0 ? active.slice(0, cap) : openSlots.slice(0, cap);
      }
      let sentAny = false;
      for (const slot of targets) {
        try {
          slot.ws?.send(pkt);
          sentAny = true;
        } catch {
          // try remaining slots
        }
      }
      if (sentAny) return;
    }

    if (options?.fastOnly) return;
    if (this.pendingQueue.length >= 60) {
      this.pendingQueue.shift();
    }
    this.pendingQueue.push({ topic, message });
    this.ensureConnected();
  }

  ensureConnected(): void {
    if (this.subscriptions.size === 0) return;
    for (const slot of this.slots) {
      if (slot.connAcked && slot.ws?.readyState === WebSocket.OPEN) continue;
      if (slot.connecting) continue;
      if (slot.reconnectTimer !== null) {
        clearTimeout(slot.reconnectTimer);
        slot.reconnectTimer = null;
      }
      this.connectSlot(slot);
    }
  }

  private nextPacketId(): number {
    this.packetSeq = (this.packetSeq % 65000) + 1;
    return this.packetSeq;
  }

  private checkAllFailedAndNotify(): void {
    if (this.isOpen()) return;
    const anyTrying = this.slots.some((s) => s.connecting);
    if (!anyTrying) {
      for (const cb of this.errorListeners) cb();
    }
  }

  private scheduleSlotReconnect(slot: BrokerSlot): void {
    if (this.subscriptions.size === 0 || slot.reconnectTimer !== null) return;
    const delayMs = Math.min(12_000, 1400 * Math.pow(1.6, Math.min(4, slot.failures)));
    slot.reconnectTimer = globalThis.setTimeout(() => {
      slot.reconnectTimer = null;
      if (this.subscriptions.size === 0) return;
      if (slot.connAcked && slot.ws?.readyState === WebSocket.OPEN) return;
      if (slot.connecting) return;
      this.connectSlot(slot);
    }, delayMs) as unknown as number;
  }

  private connectSlot(slot: BrokerSlot): void {
    if (this.subscriptions.size === 0) return;
    slot.connecting = true;
    slot.connAcked = false;
    slot.buffer = new Uint8Array(new ArrayBuffer(0));

    const uniqueClientId = `${this.baseClientId}-${slot.config.id.slice(0, 3)}-${Math.random().toString(36).slice(2, 6)}`;
    let settled = false;
    let ws: WebSocket;
    try {
      ws = new WebSocket(slot.config.url, 'mqtt');
    } catch {
      slot.connecting = false;
      slot.failures += 1;
      this.scheduleSlotReconnect(slot);
      this.checkAllFailedAndNotify();
      return;
    }

    ws.binaryType = 'arraybuffer';
    slot.ws = ws;

    if (slot.connectTimeout !== null) clearTimeout(slot.connectTimeout);
    slot.connectTimeout = globalThis.setTimeout(() => {
      if (!settled) {
        settled = true;
        slot.connecting = false;
        slot.failures += 1;
        try {
          ws.close();
        } catch {
          // ignore
        }
        this.scheduleSlotReconnect(slot);
        this.checkAllFailedAndNotify();
      }
    }, 6500) as unknown as number;

    ws.onopen = () => {
      if (slot.ws !== ws) {
        try {
          ws.close();
        } catch {
          // ignore
        }
        return;
      }
      try {
        ws.send(buildConnectPacket(uniqueClientId, slot.config.username, slot.config.password));
      } catch {
        // handled by close/timeout
      }
    };

    ws.onmessage = (event) => {
      if (slot.ws !== ws) return;
      const chunk = new Uint8Array(event.data as ArrayBuffer);
      slot.buffer = concatBytes(slot.buffer, chunk);
      this.parsePackets(
        slot,
        () => {
          slot.connAcked = true;
          slot.connecting = false;
          slot.failures = 0;
          settled = true;
          if (slot.connectTimeout !== null) {
            clearTimeout(slot.connectTimeout);
            slot.connectTimeout = null;
          }

          const topics = Array.from(this.subscriptions.keys());
          if (topics.length > 0) {
            ws.send(buildSubscribePacket(this.nextPacketId(), topics));
          }

          if (slot.pingTimer !== null) clearInterval(slot.pingTimer);
          slot.pingTimer = globalThis.setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) {
              try {
                ws.send(toArrayBufferView([0xc0, 0x00]));
              } catch {
                // ignore
              }
            }
          }, 14_000) as unknown as number;

          while (this.pendingQueue.length > 0 && ws.readyState === WebSocket.OPEN) {
            const item = this.pendingQueue.shift()!;
            ws.send(buildPublishPacket(item.topic, item.message));
          }

          for (const cb of this.connectionListeners) cb();
        },
        () => {
          // On SUBACK (after cluster finishes routing subscription), trigger listeners again so hello reaches newly ready brokers
          globalThis.setTimeout(() => {
            if (slot.ws === ws && slot.connAcked && ws.readyState === WebSocket.OPEN) {
              for (const cb of this.connectionListeners) cb();
            }
          }, 120);
        },
      );
    };

    ws.onerror = () => {
      if (slot.ws !== ws) return;
      if (!settled) {
        settled = true;
        slot.connecting = false;
        slot.failures += 1;
        if (slot.connectTimeout !== null) {
          clearTimeout(slot.connectTimeout);
          slot.connectTimeout = null;
        }
        try {
          ws.close();
        } catch {
          // ignore
        }
        this.scheduleSlotReconnect(slot);
        this.checkAllFailedAndNotify();
      }
    };

    ws.onclose = () => {
      if (slot.connectTimeout !== null) {
        clearTimeout(slot.connectTimeout);
        slot.connectTimeout = null;
      }
      if (slot.ws === ws) {
        slot.connAcked = false;
        slot.connecting = false;
        if (slot.pingTimer !== null) {
          clearInterval(slot.pingTimer);
          slot.pingTimer = null;
        }
        if (!settled) {
          settled = true;
          slot.failures += 1;
          this.checkAllFailedAndNotify();
        }
        this.scheduleSlotReconnect(slot);
      }
    };
  }

  private parsePackets(slot: BrokerSlot, onConnAck: () => void, onSubAck: () => void): void {
    while (slot.buffer.length >= 2) {
      const packetType = (slot.buffer[0] >> 4) & 0x0f;
      const flags = slot.buffer[0] & 0x0f;

      let multiplier = 1;
      let remainingLength = 0;
      let offset = 1;
      let completeVarInt = false;

      while (offset < slot.buffer.length) {
        const byte = slot.buffer[offset++];
        remainingLength += (byte & 0x7f) * multiplier;
        multiplier *= 128;
        if ((byte & 0x80) === 0) {
          completeVarInt = true;
          break;
        }
        if (offset > 5) break;
      }

      if (!completeVarInt || slot.buffer.length < offset + remainingLength) {
        return;
      }

      const body = slot.buffer.slice(offset, offset + remainingLength);
      const rest = slot.buffer.slice(offset + remainingLength);
      const nextBuf = new Uint8Array(new ArrayBuffer(rest.length));
      nextBuf.set(rest);
      slot.buffer = nextBuf;

      if (packetType === 2) {
        if (body.length >= 2 && body[1] === 0x00) {
          onConnAck();
        }
      } else if (packetType === 9) {
        onSubAck();
      } else if (packetType === 3) {
        if (body.length >= 2) {
          const topicLen = (body[0] << 8) | body[1];
          let pos = 2 + topicLen;
          const topicName = new TextDecoder().decode(body.slice(2, pos));
          const qos = (flags >> 1) & 0x03;
          if (qos > 0) pos += 2;
          if (pos <= body.length) {
            const payloadBytes = body.slice(pos);
            const text = new TextDecoder().decode(payloadBytes);
            slot.lastPeerRxAt = Date.now();
            const handlers = this.subscriptions.get(topicName);
            if (handlers) {
              for (const h of handlers) {
                h(text);
              }
            }
          }
        }
      }
    }
  }
}

/**
 * Unified Global Serverless Signaling Hub:
 * Combines Multi-Broker MQTT WSS + Port-443 Ephemeral Nostr WSS + Port-443 WebTorrent WSS Tracker
 * with unified deduplication so phones connect across any carrier/firewall.
 */
class UnifiedOnlineRelayHub {
  private mqtt = new SharedMqttHub();
  private nostr = new SharedNostrHub();
  private webtorrent = new SharedWebTorrentHub();
  private recentFingerprints = new Map<string, number>();
  private connectionListeners = new Set<() => void>();
  private errorListeners = new Set<() => void>();
  private subscriptions = new Map<string, Set<(payload: string) => void>>();
  private mqttUnsubs = new Map<string, () => void>();
  private nostrUnsubs = new Map<string, () => void>();
  private wtUnsubs = new Map<string, () => void>();
  private errorTimer: number | null = null;

  constructor() {
    const notifyConnected = () => {
      if (this.errorTimer !== null) {
        clearTimeout(this.errorTimer);
        this.errorTimer = null;
      }
      for (const cb of this.connectionListeners) cb();
    };
    this.mqtt.onConnected(notifyConnected);
    this.nostr.onConnected(notifyConnected);
    this.webtorrent.onConnected(notifyConnected);

    this.mqtt.onError(() => {
      if (this.isOpen()) return;
      if (this.errorTimer !== null) clearTimeout(this.errorTimer);
      // Give Port-443 Nostr & WebTorrent relays time before reporting total offline failure
      this.errorTimer = globalThis.setTimeout(() => {
        this.errorTimer = null;
        if (!this.isOpen()) {
          for (const cb of this.errorListeners) cb();
        }
      }, 3200) as unknown as number;
    });
  }

  isOpen(): boolean {
    return (
      this.mqtt.isOpen() ||
      this.nostr.isOpen() ||
      this.webtorrent.isOpen()
    );
  }

  getOpenRelayCount(): number {
    return (
      this.mqtt.getOpenBrokerCount() +
      this.nostr.getOpenRelayCount() +
      this.webtorrent.getOpenCount()
    );
  }

  onConnected(cb: () => void): () => void {
    this.connectionListeners.add(cb);
    if (this.isOpen()) {
      queueMicrotask(cb);
    }
    return () => {
      this.connectionListeners.delete(cb);
    };
  }

  onError(cb: () => void): () => void {
    this.errorListeners.add(cb);
    return () => {
      this.errorListeners.delete(cb);
    };
  }

  subscribe(topic: string, handler: (payload: string) => void): () => void {
    let set = this.subscriptions.get(topic);
    const isNew = !set;
    if (!set) {
      set = new Set();
      this.subscriptions.set(topic, set);
    }
    set.add(handler);

    if (isNew) {
      const dispatch = (payload: string) => {
        if (this.isDuplicateMessage(topic, payload)) return;
        const listeners = this.subscriptions.get(topic);
        if (!listeners) return;
        for (const h of listeners) {
          h(payload);
        }
      };
      this.mqttUnsubs.set(topic, this.mqtt.subscribe(topic, dispatch));
      this.nostrUnsubs.set(topic, this.nostr.subscribe(topic, dispatch));
      this.wtUnsubs.set(topic, this.webtorrent.subscribe(topic, dispatch));
    }

    return () => {
      const listeners = this.subscriptions.get(topic);
      if (!listeners) return;
      listeners.delete(handler);
      if (listeners.size === 0) {
        this.subscriptions.delete(topic);
        this.mqttUnsubs.get(topic)?.();
        this.mqttUnsubs.delete(topic);
        this.nostrUnsubs.get(topic)?.();
        this.nostrUnsubs.delete(topic);
        this.wtUnsubs.get(topic)?.();
        this.wtUnsubs.delete(topic);
      }
    };
  }

  publish(topic: string, message: string, options?: { fastOnly?: boolean }): void {
    if (options?.fastOnly) {
      // High-rate real-time voice/video frames use persistent low-latency MQTT brokers when open;
      // fall back to Nostr only when MQTT is unavailable and skip WebTorrent tracker overhead.
      this.mqtt.publish(topic, message, { fastOnly: true });
      if (!this.mqtt.isOpen() && this.nostr.isOpen()) {
        this.nostr.publish(topic, message);
      }
      return;
    }
    this.mqtt.publish(topic, message);
    this.nostr.publish(topic, message);
    this.webtorrent.publish(topic, message);
  }

  ensureConnected(): void {
    this.mqtt.ensureConnected();
    this.nostr.ensureConnected();
    this.webtorrent.ensureConnected();
  }

  private isDuplicateMessage(topic: string, text: string): boolean {
    const now = Date.now();
    const fp = fingerprintMessage(topic, text);
    const seenAt = this.recentFingerprints.get(fp);
    if (seenAt !== undefined && now - seenAt < 8000) {
      return true;
    }
    this.recentFingerprints.set(fp, now);
    if (this.recentFingerprints.size > 500) {
      for (const [k, ts] of this.recentFingerprints.entries()) {
        if (now - ts > 8000 || this.recentFingerprints.size > 400) {
          this.recentFingerprints.delete(k);
        } else {
          break;
        }
      }
    }
    return false;
  }
}

let sharedHub: UnifiedOnlineRelayHub | null = null;
function getSharedRelayHub(): UnifiedOnlineRelayHub {
  if (!sharedHub) {
    sharedHub = new UnifiedOnlineRelayHub();
  }
  return sharedHub;
}

export function isAnyMqttRelayOpen(): boolean {
  return getSharedRelayHub().isOpen();
}

export function getConnectedOnlineRelayCount(): number {
  return getSharedRelayHub().getOpenRelayCount();
}

export function ensureOnlineRelayConnected(): void {
  getSharedRelayHub().ensureConnected();
}

export class ServerlessMqttSignaling {
  private topic: string;
  private unsubMsg: (() => void) | null = null;
  private unsubConn: (() => void) | null = null;
  private unsubErr: (() => void) | null = null;
  private closed = false;
  private onMessageCb: (payload: string) => void;
  private onConnectedCb: () => void;
  private onErrorCb: () => void;

  constructor(options: {
    topic: string;
    clientId: string;
    onConnected: () => void;
    onMessage: (payload: string) => void;
    onError: () => void;
  }) {
    this.topic = options.topic;
    void options.clientId;
    this.onConnectedCb = options.onConnected;
    this.onMessageCb = options.onMessage;
    this.onErrorCb = options.onError;
  }

  connect(): void {
    if (this.closed) return;
    const hub = getSharedRelayHub();
    this.unsubConn = hub.onConnected(() => {
      if (!this.closed) this.onConnectedCb();
    });
    this.unsubErr = hub.onError(() => {
      if (!this.closed) this.onErrorCb();
    });
    this.unsubMsg = hub.subscribe(this.topic, (payload) => {
      if (!this.closed) this.onMessageCb(payload);
    });
  }

  isOpen(): boolean {
    return !this.closed && getSharedRelayHub().isOpen();
  }

  ensureConnected(): void {
    if (this.closed) return;
    getSharedRelayHub().ensureConnected();
  }

  publish(message: string, options?: { fastOnly?: boolean }): void {
    if (this.closed) return;
    getSharedRelayHub().publish(this.topic, message, options);
  }

  close(): void {
    this.closed = true;
    this.unsubMsg?.();
    this.unsubConn?.();
    this.unsubErr?.();
    this.unsubMsg = null;
    this.unsubConn = null;
    this.unsubErr = null;
  }
}
