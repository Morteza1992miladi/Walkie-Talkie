/**
 * Port-443 WSS Ephemeral Nostr Relay Mesh (NIP-01 / kind 20000).
 * Zero external dependencies: pure-JS secp256k1 BIP-340 Schnorr + WebCrypto SHA-256.
 * Passes restrictive mobile carrier firewalls and proxies that block non-443 MQTT ports.
 */

const NOSTR_RELAYS = [
  'wss://nos.lol',
  'wss://relay.primal.net',
  'wss://nostr.mom',
  'wss://relay.snort.social',
  'wss://nostr.hifish.org',
  'wss://relay.notoshi.win',
  'wss://nostr-01.yakihonne.com',
  'wss://nostr-02.yakihonne.com',
];

const SECP_P = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn;
const SECP_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const SECP_G = {
  x: 0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n,
  y: 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n,
};

interface EcPoint {
  x: bigint;
  y: bigint;
}

function mod(a: bigint, m: bigint = SECP_P): bigint {
  const r = a % m;
  return r >= 0n ? r : r + m;
}

function modPow(a: bigint, e: bigint, m: bigint = SECP_P): bigint {
  let res = 1n;
  let base = mod(a, m);
  let exp = e;
  while (exp > 0n) {
    if (exp & 1n) res = (res * base) % m;
    base = (base * base) % m;
    exp >>= 1n;
  }
  return res;
}

function modInv(a: bigint, m: bigint = SECP_P): bigint {
  return modPow(a, m - 2n, m);
}

function ecAdd(p1: EcPoint | null, p2: EcPoint | null): EcPoint | null {
  if (!p1) return p2;
  if (!p2) return p1;
  if (p1.x === p2.x) {
    if (p1.y !== p2.y) return null;
    const slope = mod(3n * p1.x * p1.x * modInv(2n * p1.y));
    const x = mod(slope * slope - 2n * p1.x);
    return { x, y: mod(slope * (p1.x - x) - p1.y) };
  }
  const slope = mod((p2.y - p1.y) * modInv(mod(p2.x - p1.x)));
  const x = mod(slope * slope - p1.x - p2.x);
  return { x, y: mod(slope * (p1.x - x) - p1.y) };
}

function ecMul(k: bigint, pt: EcPoint = SECP_G): EcPoint | null {
  let acc: EcPoint | null = null;
  let addend: EcPoint | null = pt;
  let scalar = mod(k, SECP_N);
  while (scalar > 0n) {
    if (scalar & 1n) acc = ecAdd(acc, addend);
    addend = ecAdd(addend, addend);
    scalar >>= 1n;
  }
  return acc;
}

function numTo32(n: bigint): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(32));
  let x = n;
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(x & 0xffn);
    x >>= 8n;
  }
  return out;
}

function bytesToNum(bytes: Uint8Array): bigint {
  let x = 0n;
  for (let i = 0; i < bytes.length; i++) {
    x = (x << 8n) | BigInt(bytes[i]);
  }
  return x;
}

function toHex(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) {
    s += bytes[i].toString(16).padStart(2, '0');
  }
  return s;
}

async function sha256Concat(...parts: Uint8Array[]): Promise<Uint8Array<ArrayBuffer>> {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const buf = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const p of parts) {
    buf.set(p, offset);
    offset += p.length;
  }
  const digest = await globalThis.crypto.subtle.digest('SHA-256', buf);
  return new Uint8Array(digest);
}

const tagHashCache = new Map<string, Uint8Array<ArrayBuffer>>();
async function taggedHash(tag: string, ...parts: Uint8Array[]): Promise<Uint8Array<ArrayBuffer>> {
  let th = tagHashCache.get(tag);
  if (!th) {
    th = await sha256Concat(new TextEncoder().encode(tag));
    tagHashCache.set(tag, th);
  }
  return sha256Concat(th, th, ...parts);
}

interface EphemeralSigner {
  d: bigint;
  px: Uint8Array<ArrayBuffer>;
  pubkey: string;
}

let cachedSigner: EphemeralSigner | null = null;
function getEphemeralSigner(): EphemeralSigner {
  if (cachedSigner) return cachedSigner;
  const rand = new Uint8Array(new ArrayBuffer(32));
  globalThis.crypto.getRandomValues(rand);
  const priv = mod(bytesToNum(rand), SECP_N - 1n) + 1n;
  const pubPt = ecMul(priv)!;
  const d = (pubPt.y & 1n) === 0n ? priv : SECP_N - priv;
  const px = numTo32(pubPt.x);
  cachedSigner = { d, px, pubkey: toHex(px) };
  return cachedSigner;
}

async function buildSignedEphemeralEvent(tag: string, content: string): Promise<string> {
  const signer = getEphemeralSigner();
  const created_at = Math.floor(Date.now() / 1000);
  const kind = 20000;
  const tags = [['d', tag]];
  const serialized = JSON.stringify([0, signer.pubkey, created_at, kind, tags, content]);
  const idBytes = await sha256Concat(new TextEncoder().encode(serialized));
  const id = toHex(idBytes);

  const aux = new Uint8Array(new ArrayBuffer(32));
  globalThis.crypto.getRandomValues(aux);
  const t = bytesToNum(numTo32(signer.d)) ^ bytesToNum(await taggedHash('BIP0340/aux', aux));
  const k0 = mod(bytesToNum(await taggedHash('BIP0340/nonce', numTo32(t), signer.px, idBytes)), SECP_N);
  const R = ecMul(k0 === 0n ? 1n : k0)!;
  const k = (R.y & 1n) === 0n ? k0 : SECP_N - k0;
  const rx = numTo32(R.x);
  const e = mod(bytesToNum(await taggedHash('BIP0340/challenge', rx, signer.px, idBytes)), SECP_N);
  const s = mod(k + e * signer.d, SECP_N);
  const sigBytes = new Uint8Array(new ArrayBuffer(64));
  sigBytes.set(rx, 0);
  sigBytes.set(numTo32(s), 32);

  return JSON.stringify([
    'EVENT',
    {
      id,
      pubkey: signer.pubkey,
      created_at,
      kind,
      tags,
      content,
      sig: toHex(sigBytes),
    },
  ]);
}

function topicToNostrTag(topic: string): string {
  return `wl-${topic.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
}

interface RelaySlot {
  url: string;
  ws: WebSocket | null;
  connecting: boolean;
  ready: boolean;
  failures: number;
  reconnectTimer: number | null;
  connectTimeout: number | null;
  lastPeerRxAt: number;
}

export class SharedNostrHub {
  private slots: RelaySlot[] = NOSTR_RELAYS.map((url) => ({
    url,
    ws: null,
    connecting: false,
    ready: false,
    failures: 0,
    reconnectTimer: null,
    connectTimeout: null,
    lastPeerRxAt: 0,
  }));
  // Map nostrTag -> { rawTopic, handlers }
  private subscriptions = new Map<string, { rawTopic: string; handlers: Set<(payload: string) => void> }>();
  private subIdCounter = 1;
  private tagToSubId = new Map<string, string>();
  private pendingEvents: Array<{ tag: string; content: string }> = [];
  private connectionListeners = new Set<() => void>();
  private seenEventIds = new Map<string, number>();

  private canUseCrypto(): boolean {
    return typeof globalThis !== 'undefined' && Boolean(globalThis.crypto?.subtle);
  }

  isOpen(): boolean {
    return this.slots.some((s) => s.ready && s.ws?.readyState === WebSocket.OPEN);
  }

  getOpenRelayCount(): number {
    return this.slots.filter((s) => s.ready && s.ws?.readyState === WebSocket.OPEN).length;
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

  subscribe(topic: string, handler: (payload: string) => void): () => void {
    const tag = topicToNostrTag(topic);
    let entry = this.subscriptions.get(tag);
    const isNew = !entry;
    if (!entry) {
      entry = { rawTopic: topic, handlers: new Set() };
      this.subscriptions.set(tag, entry);
      this.tagToSubId.set(tag, `wls-${this.subIdCounter++}`);
    }
    entry.handlers.add(handler);

    if (isNew && this.canUseCrypto()) {
      const subId = this.tagToSubId.get(tag)!;
      const reqFrame = JSON.stringify(['REQ', subId, { kinds: [20000], '#d': [tag], limit: 0 }]);
      for (const slot of this.slots) {
        if (slot.ready && slot.ws?.readyState === WebSocket.OPEN) {
          try {
            slot.ws.send(reqFrame);
          } catch {
            // ignore
          }
        }
      }
    }
    this.ensureConnected();

    return () => {
      const cur = this.subscriptions.get(tag);
      if (!cur) return;
      cur.handlers.delete(handler);
      if (cur.handlers.size === 0) {
        this.subscriptions.delete(tag);
        const subId = this.tagToSubId.get(tag);
        this.tagToSubId.delete(tag);
        if (subId) {
          const closeFrame = JSON.stringify(['CLOSE', subId]);
          for (const slot of this.slots) {
            if (slot.ready && slot.ws?.readyState === WebSocket.OPEN) {
              try {
                slot.ws.send(closeFrame);
              } catch {
                // ignore
              }
            }
          }
        }
      }
    };
  }

  publish(topic: string, message: string): void {
    if (!this.canUseCrypto()) return;
    const tag = topicToNostrTag(topic);
    const openSlots = this.slots.filter((s) => s.ready && s.ws?.readyState === WebSocket.OPEN);
    if (openSlots.length === 0) {
      if (this.pendingEvents.length >= 40) this.pendingEvents.shift();
      this.pendingEvents.push({ tag, content: message });
      this.ensureConnected();
      return;
    }

    void buildSignedEphemeralEvent(tag, message)
      .then((frame) => {
        const now = Date.now();
        const currentOpen = this.slots.filter((s) => s.ready && s.ws?.readyState === WebSocket.OPEN);
        let targets = currentOpen;
        if (message.length > 24_000 && currentOpen.length > 2) {
          const active = currentOpen.filter((s) => now - s.lastPeerRxAt < 60_000);
          targets = active.length > 0 ? active.slice(0, 3) : currentOpen.slice(0, 3);
        }
        for (const slot of targets) {
          try {
            slot.ws?.send(frame);
          } catch {
            // ignore
          }
        }
      })
      .catch(() => {});
  }

  ensureConnected(): void {
    if (this.subscriptions.size === 0 || !this.canUseCrypto()) return;
    for (const slot of this.slots) {
      if (slot.ready && slot.ws?.readyState === WebSocket.OPEN) continue;
      if (slot.connecting) continue;
      if (slot.reconnectTimer !== null) {
        clearTimeout(slot.reconnectTimer);
        slot.reconnectTimer = null;
      }
      this.connectSlot(slot);
    }
  }

  private scheduleReconnect(slot: RelaySlot): void {
    if (this.subscriptions.size === 0 || slot.reconnectTimer !== null) return;
    const delayMs = Math.min(12_000, 1400 * Math.pow(1.6, Math.min(4, slot.failures)));
    slot.reconnectTimer = globalThis.setTimeout(() => {
      slot.reconnectTimer = null;
      if (this.subscriptions.size === 0) return;
      if (slot.ready && slot.ws?.readyState === WebSocket.OPEN) return;
      if (slot.connecting) return;
      this.connectSlot(slot);
    }, delayMs) as unknown as number;
  }

  private isDuplicateEvent(id: string): boolean {
    const now = Date.now();
    if (this.seenEventIds.has(id)) return true;
    this.seenEventIds.set(id, now);
    if (this.seenEventIds.size > 500) {
      for (const [k, ts] of this.seenEventIds.entries()) {
        if (now - ts > 15_000 || this.seenEventIds.size > 400) {
          this.seenEventIds.delete(k);
        } else {
          break;
        }
      }
    }
    return false;
  }

  private connectSlot(slot: RelaySlot): void {
    if (this.subscriptions.size === 0) return;
    slot.connecting = true;
    slot.ready = false;

    let settled = false;
    let ws: WebSocket;
    try {
      ws = new WebSocket(slot.url);
    } catch {
      slot.connecting = false;
      slot.failures += 1;
      this.scheduleReconnect(slot);
      return;
    }
    slot.ws = ws;

    if (slot.connectTimeout !== null) clearTimeout(slot.connectTimeout);
    slot.connectTimeout = globalThis.setTimeout(() => {
      if (!settled) {
        settled = true;
        slot.connecting = false;
        slot.ready = false;
        slot.failures += 1;
        try {
          ws.close();
        } catch {
          // ignore
        }
        this.scheduleReconnect(slot);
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
      settled = true;
      slot.connecting = false;
      slot.ready = true;
      slot.failures = 0;
      if (slot.connectTimeout !== null) {
        clearTimeout(slot.connectTimeout);
        slot.connectTimeout = null;
      }

      for (const [tag] of this.subscriptions.entries()) {
        const subId = this.tagToSubId.get(tag);
        if (subId) {
          try {
            ws.send(JSON.stringify(['REQ', subId, { kinds: [20000], '#d': [tag], limit: 0 }]));
          } catch {
            // ignore
          }
        }
      }

      while (this.pendingEvents.length > 0 && ws.readyState === WebSocket.OPEN) {
        const item = this.pendingEvents.shift()!;
        void buildSignedEphemeralEvent(item.tag, item.content)
          .then((frame) => {
            if (ws.readyState === WebSocket.OPEN) ws.send(frame);
          })
          .catch(() => {});
      }

      // Notify after a short 120ms settle window so initial REQ subscription is registered on the relay
      globalThis.setTimeout(() => {
        if (slot.ws === ws && ws.readyState === WebSocket.OPEN) {
          for (const cb of this.connectionListeners) cb();
        }
      }, 120);
    };

    ws.onmessage = (event) => {
      if (slot.ws !== ws) return;
      try {
        const arr = JSON.parse(String(event.data)) as unknown[];
        if (!Array.isArray(arr)) return;
        if (arr[0] === 'OK' && arr[2] === false) {
          const reason = typeof arr[3] === 'string' ? arr[3].toLowerCase() : '';
          if (
            reason.includes('restricted') ||
            reason.includes('blocked') ||
            reason.includes('policy') ||
            reason.includes('unallowed')
          ) {
            slot.ready = false;
            slot.failures += 3;
            try {
              ws.close();
            } catch {
              // ignore
            }
          }
          return;
        }
        if (arr[0] !== 'EVENT') return;
        const ev = arr[2] as {
          id?: string;
          kind?: number;
          content?: string;
          tags?: string[][];
        } | undefined;
        if (!ev || typeof ev.content !== 'string' || typeof ev.id !== 'string') return;
        if (this.isDuplicateEvent(ev.id)) return;
        slot.lastPeerRxAt = Date.now();
        const dTag = Array.isArray(ev.tags) ? ev.tags.find((t) => Array.isArray(t) && t[0] === 'd')?.[1] : undefined;
        if (!dTag) return;
        const entry = this.subscriptions.get(dTag);
        if (!entry) return;
        for (const handler of entry.handlers) {
          handler(ev.content);
        }
      } catch {
        // ignore malformed relay message
      }
    };

    ws.onerror = () => {
      if (slot.ws !== ws) return;
      if (!settled) {
        settled = true;
        slot.connecting = false;
        slot.ready = false;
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
        this.scheduleReconnect(slot);
      }
    };

    ws.onclose = () => {
      if (slot.connectTimeout !== null) {
        clearTimeout(slot.connectTimeout);
        slot.connectTimeout = null;
      }
      if (slot.ws === ws) {
        slot.ready = false;
        slot.connecting = false;
        if (!settled) {
          settled = true;
          slot.failures += 1;
        }
        this.scheduleReconnect(slot);
      }
    };
  }
}
