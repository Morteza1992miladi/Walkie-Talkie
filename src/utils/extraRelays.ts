/**
 * Additional Port-443 Serverless Transport Hub:
 * SharedWebTorrentHub: Port-443 WSS BitTorrent/WebRTC tracker signaling mesh (independent infrastructure & protocol).
 */

function shortSlug(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}`;
}

function topicToInfoHash20(topic: string): string {
  // Deterministic 20-char ASCII info_hash accepted by WebTorrent WSS trackers
  const a = shortSlug(`a:${topic}`).padEnd(10, '0').slice(0, 10);
  const b = shortSlug(`b:${topic}`).padEnd(10, '0').slice(0, 10);
  return `${a}${b}`;
}

const WEBTORRENT_TRACKERS = ['wss://tracker.openwebtorrent.com'];

interface WtSlot {
  url: string;
  ws: WebSocket | null;
  connecting: boolean;
  ready: boolean;
  failures: number;
  reconnectTimer: number | null;
  connectTimeout: number | null;
  announceTimer: number | null;
}

/**
 * Port-443 WSS WebTorrent Tracker Mesh.
 * Uses BitTorrent WebRTC tracker `announce` + `offers` packets over Port 443 WSS
 * as an additional censorship-resistant signaling layer.
 */
export class SharedWebTorrentHub {
  private peerId = `-WL0200-${Math.random().toString(36).slice(2, 10).padEnd(12, '0').slice(0, 12)}`;
  private slots: WtSlot[] = WEBTORRENT_TRACKERS.map((url) => ({
    url,
    ws: null,
    connecting: false,
    ready: false,
    failures: 0,
    reconnectTimer: null,
    connectTimeout: null,
    announceTimer: null,
  }));
  private subs = new Map<string, { infoHash: string; handlers: Set<(payload: string) => void> }>();
  private hashToTopic = new Map<string, string>();
  private pendingQueue: Array<{ infoHash: string; message: string }> = [];
  private connectionListeners = new Set<() => void>();
  private seenOfferIds = new Map<string, number>();

  isOpen(): boolean {
    return this.slots.some((s) => s.ready && s.ws?.readyState === WebSocket.OPEN);
  }

  getOpenCount(): number {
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
    let entry = this.subs.get(topic);
    const isNew = !entry;
    if (!entry) {
      const infoHash = topicToInfoHash20(topic);
      entry = { infoHash, handlers: new Set() };
      this.subs.set(topic, entry);
      this.hashToTopic.set(infoHash, topic);
    }
    entry.handlers.add(handler);

    if (isNew) {
      const pkt = JSON.stringify({
        action: 'announce',
        info_hash: entry.infoHash,
        peer_id: this.peerId,
        numwant: 10,
        uploaded: 0,
        downloaded: 0,
        left: 1,
      });
      for (const slot of this.slots) {
        if (slot.ready && slot.ws?.readyState === WebSocket.OPEN) {
          try {
            slot.ws.send(pkt);
          } catch {
            // ignore
          }
        }
      }
    }
    this.ensureConnected();

    return () => {
      const cur = this.subs.get(topic);
      if (!cur) return;
      cur.handlers.delete(handler);
      if (cur.handlers.size === 0) {
        this.hashToTopic.delete(cur.infoHash);
        this.subs.delete(topic);
      }
    };
  }

  publish(topic: string, message: string): void {
    if (message.length > 24_000) return;
    const entry = this.subs.get(topic);
    const infoHash = entry?.infoHash ?? topicToInfoHash20(topic);
    const openSlots = this.slots.filter((s) => s.ready && s.ws?.readyState === WebSocket.OPEN);
    if (openSlots.length === 0) {
      if (this.pendingQueue.length >= 20) this.pendingQueue.shift();
      this.pendingQueue.push({ infoHash, message });
      this.ensureConnected();
      return;
    }
    const pkt = this.buildOfferPacket(infoHash, message);
    for (const slot of openSlots) {
      try {
        slot.ws?.send(pkt);
      } catch {
        // ignore
      }
    }
  }

  private buildOfferPacket(infoHash: string, message: string): string {
    const offerId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    return JSON.stringify({
      action: 'announce',
      info_hash: infoHash,
      peer_id: this.peerId,
      numwant: 10,
      uploaded: 0,
      downloaded: 0,
      left: 1,
      offers: [
        {
          offer_id: offerId,
          offer: { type: 'offer', sdp: message },
        },
      ],
    });
  }

  ensureConnected(): void {
    if (this.subs.size === 0) return;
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

  private isDuplicateOffer(id: string): boolean {
    const now = Date.now();
    if (this.seenOfferIds.has(id)) return true;
    this.seenOfferIds.set(id, now);
    if (this.seenOfferIds.size > 400) {
      for (const [k, ts] of this.seenOfferIds.entries()) {
        if (now - ts > 15_000 || this.seenOfferIds.size > 300) {
          this.seenOfferIds.delete(k);
        } else {
          break;
        }
      }
    }
    return false;
  }

  private scheduleReconnect(slot: WtSlot): void {
    if (this.subs.size === 0 || slot.reconnectTimer !== null) return;
    const delayMs = Math.min(12_000, 1500 * Math.pow(1.6, Math.min(4, slot.failures)));
    slot.reconnectTimer = globalThis.setTimeout(() => {
      slot.reconnectTimer = null;
      if (this.subs.size === 0) return;
      if (!slot.ready && !slot.connecting) {
        this.connectSlot(slot);
      }
    }, delayMs) as unknown as number;
  }

  private connectSlot(slot: WtSlot): void {
    if (this.subs.size === 0) return;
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
    }, 6000) as unknown as number;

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

      const sendAnnounces = () => {
        if (ws.readyState !== WebSocket.OPEN) return;
        for (const entry of this.subs.values()) {
          try {
            ws.send(
              JSON.stringify({
                action: 'announce',
                info_hash: entry.infoHash,
                peer_id: this.peerId,
                numwant: 10,
                uploaded: 0,
                downloaded: 0,
                left: 1,
              }),
            );
          } catch {
            // ignore
          }
        }
      };

      sendAnnounces();
      while (this.pendingQueue.length > 0 && ws.readyState === WebSocket.OPEN) {
        const item = this.pendingQueue.shift()!;
        try {
          ws.send(this.buildOfferPacket(item.infoHash, item.message));
        } catch {
          // ignore
        }
      }
      if (slot.announceTimer !== null) clearInterval(slot.announceTimer);
      slot.announceTimer = globalThis.setInterval(sendAnnounces, 25_000) as unknown as number;

      globalThis.setTimeout(() => {
        if (slot.ws === ws && ws.readyState === WebSocket.OPEN) {
          for (const cb of this.connectionListeners) cb();
        }
      }, 140);
    };

    ws.onmessage = (event) => {
      if (slot.ws !== ws) return;
      try {
        const msg = JSON.parse(String(event.data)) as {
          info_hash?: string;
          peer_id?: string;
          offer_id?: string;
          offer?: { sdp?: string };
        };
        if (!msg || typeof msg.info_hash !== 'string' || !msg.offer?.sdp) return;
        if (msg.peer_id === this.peerId) return;
        if (msg.offer_id && this.isDuplicateOffer(`${msg.peer_id || ''}:${msg.offer_id}`)) return;
        const topic = this.hashToTopic.get(msg.info_hash);
        if (!topic) return;
        const entry = this.subs.get(topic);
        if (!entry) return;
        for (const h of entry.handlers) {
          h(msg.offer.sdp);
        }
      } catch {
        // ignore malformed tracker packet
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
      if (slot.announceTimer !== null) {
        clearInterval(slot.announceTimer);
        slot.announceTimer = null;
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
