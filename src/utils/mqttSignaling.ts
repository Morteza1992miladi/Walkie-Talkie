const MQTT_BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://test.mosquitto.org:8081/mqtt',
  'wss://mqtt.eclipseprojects.io/mqtt',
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
  const flagsAndKeepAlive = toArrayBufferView([
    0x04, // MQTT 3.1.1
    0x02, // Clean session
    0x00,
    0x1e, // 30s keep-alive
  ]);
  const payload = encodeUtf8String(clientId);
  const variableAndPayload = concatBytes(protoName, flagsAndKeepAlive, payload);
  const remaining = toArrayBufferView(encodeVarInt(variableAndPayload.length));
  return concatBytes(toArrayBufferView([0x10]), remaining, variableAndPayload);
}

function buildSubscribePacket(packetId: number, topic: string): Uint8Array<ArrayBuffer> {
  const varHeader = toArrayBufferView([(packetId >> 8) & 0xff, packetId & 0xff]);
  const topicBytes = encodeUtf8String(topic);
  const qos = toArrayBufferView([0x00]);
  const body = concatBytes(varHeader, topicBytes, qos);
  const remaining = toArrayBufferView(encodeVarInt(body.length));
  return concatBytes(toArrayBufferView([0x82]), remaining, body);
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

export class ServerlessMqttSignaling {
  private ws: WebSocket | null = null;
  private buffer: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(0));
  private pingTimer: number | null = null;
  private reconnectTimer: number | null = null;
  private closed = false;
  private hasConnectedOnce = false;
  private brokerIndex = 0;
  private topic = '';
  private clientId: string;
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
    this.clientId = options.clientId;
    this.onConnectedCb = options.onConnected;
    this.onMessageCb = options.onMessage;
    this.onErrorCb = options.onError;
  }

  connect(): void {
    this.tryBroker(0);
  }

  isOpen(): boolean {
    return !this.closed && this.ws?.readyState === WebSocket.OPEN;
  }

  ensureConnected(): void {
    if (this.closed) return;
    if (!this.ws || this.ws.readyState === WebSocket.CLOSED || this.ws.readyState === WebSocket.CLOSING) {
      if (this.reconnectTimer !== null) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      this.tryBroker(this.brokerIndex % MQTT_BROKERS.length);
    }
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer !== null) return;
    this.reconnectTimer = globalThis.setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.closed) {
        this.brokerIndex = (this.brokerIndex + 1) % MQTT_BROKERS.length;
        this.tryBroker(this.brokerIndex);
      }
    }, 1500) as unknown as number;
  }

  private tryBroker(index: number): void {
    if (this.closed) return;
    if (index >= MQTT_BROKERS.length) {
      if (this.hasConnectedOnce) {
        // Already had a session; keep retrying in background until user presses disconnect
        this.scheduleReconnect();
      } else {
        this.onErrorCb();
      }
      return;
    }

    this.brokerIndex = index;
    this.buffer = new Uint8Array(new ArrayBuffer(0));
    const url = MQTT_BROKERS[index];
    let settled = false;
    const uniqueClientId = `${this.clientId}-${Math.random().toString(36).slice(2, 5)}`;
    const ws = new WebSocket(url, 'mqtt');
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    const connectTimeout = globalThis.setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          ws.close();
        } catch {
          // ignore
        }
        this.tryBroker(index + 1);
      }
    }, 3500);

    ws.onopen = () => {
      if (this.closed) {
        ws.close();
        return;
      }
      ws.send(buildConnectPacket(uniqueClientId));
    };

    ws.onmessage = (event) => {
      if (this.closed) return;
      const chunk = new Uint8Array(event.data as ArrayBuffer);
      this.buffer = concatBytes(this.buffer, chunk);
      this.parsePackets(
        () => {
          ws.send(buildSubscribePacket(1, this.topic));
        },
        () => {
          if (!settled) {
            settled = true;
            this.hasConnectedOnce = true;
            clearTimeout(connectTimeout);
            if (this.pingTimer !== null) clearInterval(this.pingTimer);
            this.pingTimer = globalThis.setInterval(() => {
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(toArrayBufferView([0xc0, 0x00]));
              }
            }, 18_000) as unknown as number;
            this.onConnectedCb();
          }
        },
      );
    };

    ws.onerror = () => {
      if (!settled && !this.closed) {
        settled = true;
        clearTimeout(connectTimeout);
        try {
          ws.close();
        } catch {
          // ignore
        }
        this.tryBroker(index + 1);
      }
    };

    ws.onclose = () => {
      clearTimeout(connectTimeout);
      if (this.pingTimer !== null) {
        clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
      if (this.closed) return;
      if (!settled) {
        settled = true;
        this.tryBroker(index + 1);
      } else if (this.hasConnectedOnce) {
        // Lost connection while in background / network switch -> auto reconnect seamlessly
        this.scheduleReconnect();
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
          const qos = (flags >> 1) & 0x03;
          if (qos > 0) pos += 2;
          if (pos <= body.length) {
            const payloadBytes = body.slice(pos);
            const text = new TextDecoder().decode(payloadBytes);
            this.onMessageCb(text);
          }
        }
      }
    }
  }

  publish(message: string): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(buildPublishPacket(this.topic, message));
    }
  }

  close(): void {
    this.closed = true;
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        if (this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(toArrayBufferView([0xe0, 0x00]));
        }
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }
}
