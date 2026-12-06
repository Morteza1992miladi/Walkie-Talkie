const MQTT_BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://test.mosquitto.org:8081/mqtt',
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

function buildConnectPacket(clientId: string): Uint8Array<ArrayBuffer> {
  const protoName = encodeUtf8String('MQTT');
  // 60s keep-alive (0x003c) with clean session so mobile background throttling doesn't drop links
  const flagsAndKeepAlive = toArrayBufferView([
    0x04, // MQTT 3.1.1
    0x02, // Clean session
    0x00,
    0x3c, // 60s keep-alive
  ]);
  const payload = encodeUtf8String(clientId);
  const variableAndPayload = concatBytes(protoName, flagsAndKeepAlive, payload);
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

export async function deriveChannelTopic(channelCode: string, passcode: string): Promise<string> {
  const raw = new TextEncoder().encode(`wavelink-channel-v2:${channelCode}:${passcode}`);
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

/**
 * Single-socket multiplexed WSS MQTT Hub so the entire app (Radar, Call Inbox, Active Channel)
 * shares ONE resilient WebSocket connection on a deterministic broker, with same-broker retry affinity,
 * buffered outgoing queue during transient reconnects, and automatic topic re-subscription.
 */
class SharedMqttHub {
  private ws: WebSocket | null = null;
  private buffer: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(0));
  private pingTimer: number | null = null;
  private reconnectTimer: number | null = null;
  private packetSeq = 1;
  private connecting = false;
  private connAcked = false;
  private hasConnectedOnce = false;
  private brokerIndex = 0;
  private sameBrokerFailures = 0;
  private baseClientId = `wl-${Math.random().toString(36).slice(2, 10)}`;
  private subscriptions = new Map<string, Set<(payload: string) => void>>();
  private pendingQueue: Array<{ topic: string; message: string }> = [];
  private connectionListeners = new Set<() => void>();
  private errorListeners = new Set<() => void>();

  isOpen(): boolean {
    return this.connAcked && this.ws?.readyState === WebSocket.OPEN;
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

    if (isNewTopic && this.isOpen() && this.ws) {
      this.ws.send(buildSubscribePacket(this.nextPacketId(), [topic]));
    } else {
      this.ensureConnected();
    }

    return () => {
      const listeners = this.subscriptions.get(topic);
      if (!listeners) return;
      listeners.delete(handler);
      if (listeners.size === 0) {
        this.subscriptions.delete(topic);
        if (this.isOpen() && this.ws) {
          try {
            this.ws.send(buildUnsubscribePacket(this.nextPacketId(), topic));
          } catch {
            // ignore
          }
        }
      }
    };
  }

  publish(topic: string, message: string): void {
    if (this.isOpen() && this.ws) {
      try {
        this.ws.send(buildPublishPacket(topic, message));
        return;
      } catch {
        // fall through to queue
      }
    }
    // Queue up to 40 messages while reconnecting so signals/offers don't silently drop
    if (this.pendingQueue.length >= 40) {
      this.pendingQueue.shift();
    }
    this.pendingQueue.push({ topic, message });
    this.ensureConnected();
  }

  ensureConnected(): void {
    if (this.subscriptions.size === 0) return;
    if (this.isOpen() || this.connecting) return;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.tryBroker(this.brokerIndex % MQTT_BROKERS.length);
  }

  private nextPacketId(): number {
    this.packetSeq = (this.packetSeq % 65000) + 1;
    return this.packetSeq;
  }

  private scheduleReconnect(): void {
    if (this.subscriptions.size === 0 || this.reconnectTimer !== null) return;
    this.reconnectTimer = globalThis.setTimeout(() => {
      this.reconnectTimer = null;
      if (this.subscriptions.size === 0 || this.isOpen() || this.connecting) return;
      // Stick to the same broker for 2 attempts so connected peers stay on the same broker!
      if (this.sameBrokerFailures < 2) {
        this.tryBroker(this.brokerIndex % MQTT_BROKERS.length);
      } else {
        this.sameBrokerFailures = 0;
        this.brokerIndex = (this.brokerIndex + 1) % MQTT_BROKERS.length;
        this.tryBroker(this.brokerIndex);
      }
    }, 1200) as unknown as number;
  }

  private tryBroker(index: number): void {
    if (this.subscriptions.size === 0) return;
    if (index >= MQTT_BROKERS.length) {
      if (this.hasConnectedOnce) {
        this.brokerIndex = 0;
        this.scheduleReconnect();
      } else {
        for (const cb of this.errorListeners) cb();
      }
      return;
    }

    this.connecting = true;
    this.connAcked = false;
    this.brokerIndex = index;
    this.buffer = new Uint8Array(new ArrayBuffer(0));

    const url = MQTT_BROKERS[index];
    const uniqueClientId = `${this.baseClientId}-${Math.random().toString(36).slice(2, 6)}`;
    let settled = false;
    let ws: WebSocket;
    try {
      ws = new WebSocket(url, 'mqtt');
    } catch {
      this.connecting = false;
      this.tryBroker(index + 1);
      return;
    }
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    const connectTimeout = globalThis.setTimeout(() => {
      if (!settled) {
        settled = true;
        this.connecting = false;
        this.sameBrokerFailures += 1;
        try {
          ws.close();
        } catch {
          // ignore
        }
        this.tryBroker(index + 1);
      }
    }, 6500);

    ws.onopen = () => {
      if (this.ws !== ws) {
        try {
          ws.close();
        } catch {
          // ignore
        }
        return;
      }
      ws.send(buildConnectPacket(uniqueClientId));
    };

    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      const chunk = new Uint8Array(event.data as ArrayBuffer);
      this.buffer = concatBytes(this.buffer, chunk);
      this.parsePackets(
        () => {
          this.connAcked = true;
          this.connecting = false;
          this.hasConnectedOnce = true;
          this.sameBrokerFailures = 0;
          settled = true;
          clearTimeout(connectTimeout);

          const topics = Array.from(this.subscriptions.keys());
          if (topics.length > 0) {
            ws.send(buildSubscribePacket(this.nextPacketId(), topics));
          }

          if (this.pingTimer !== null) clearInterval(this.pingTimer);
          this.pingTimer = globalThis.setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) {
              try {
                ws.send(toArrayBufferView([0xc0, 0x00]));
              } catch {
                // ignore
              }
            }
          }, 14_000) as unknown as number;

          // Flush queued messages immediately
          while (this.pendingQueue.length > 0 && ws.readyState === WebSocket.OPEN) {
            const item = this.pendingQueue.shift()!;
            ws.send(buildPublishPacket(item.topic, item.message));
          }

          for (const cb of this.connectionListeners) cb();
        },
        () => {
          // SUBACK received
        },
      );
    };

    ws.onerror = () => {
      if (this.ws !== ws) return;
      if (!settled) {
        settled = true;
        this.connecting = false;
        this.sameBrokerFailures += 1;
        clearTimeout(connectTimeout);
        try {
          ws.close();
        } catch {
          // ignore
        }
        if (this.hasConnectedOnce) {
          this.scheduleReconnect();
        } else {
          this.tryBroker(index + 1);
        }
      }
    };

    ws.onclose = () => {
      clearTimeout(connectTimeout);
      if (this.ws === ws) {
        this.connAcked = false;
        this.connecting = false;
        if (this.pingTimer !== null) {
          clearInterval(this.pingTimer);
          this.pingTimer = null;
        }
        if (!settled) {
          settled = true;
          this.sameBrokerFailures += 1;
          if (this.hasConnectedOnce) {
            this.scheduleReconnect();
          } else {
            this.tryBroker(index + 1);
          }
        } else {
          this.sameBrokerFailures += 1;
          this.scheduleReconnect();
        }
      }
    };
  }

  private parsePackets(onConnAck: () => void, onSubAck: () => void): void {
    while (this.buffer.length >= 2) {
      const packetType = (this.buffer[0] >> 4) & 0x0f;
      const flags = this.buffer[0] & 0x0f;

      let multiplier = 1;
      let remainingLength = 0;
      let offset = 1;
      let completeVarInt = false;

      while (offset < this.buffer.length) {
        const byte = this.buffer[offset++];
        remainingLength += (byte & 0x7f) * multiplier;
        multiplier *= 128;
        if ((byte & 0x80) === 0) {
          completeVarInt = true;
          break;
        }
        if (offset > 5) break;
      }

      if (!completeVarInt || this.buffer.length < offset + remainingLength) {
        return;
      }

      const body = this.buffer.slice(offset, offset + remainingLength);
      const rest = this.buffer.slice(offset + remainingLength);
      const nextBuf = new Uint8Array(new ArrayBuffer(rest.length));
      nextBuf.set(rest);
      this.buffer = nextBuf;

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

let sharedHub: SharedMqttHub | null = null;
function getSharedMqttHub(): SharedMqttHub {
  if (!sharedHub) {
    sharedHub = new SharedMqttHub();
  }
  return sharedHub;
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
    const hub = getSharedMqttHub();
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
    return !this.closed && getSharedMqttHub().isOpen();
  }

  ensureConnected(): void {
    if (this.closed) return;
    getSharedMqttHub().ensureConnected();
  }

  publish(message: string): void {
    if (this.closed) return;
    getSharedMqttHub().publish(this.topic, message);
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
