import 'dotenv/config';
import express from 'express';
import http from 'http';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { WebSocketServer, WebSocket } from 'ws';
import { createServer as createViteServer } from 'vite';

interface UserRecord {
  id: string;
  username: string;
  deviceName: string;
  passwordHash: string;
  passwordSalt: string;
  savedChannels: string[];
  createdAt: number;
}

interface ChannelRecord {
  code: string;
  passcodeHash: string;
  passcodeSalt: string;
  createdBy: string;
  createdAt: number;
}

interface StoreData {
  users: Record<string, UserRecord>;
  channels: Record<string, ChannelRecord>;
}

interface SessionPayload {
  sub: string;
  username: string;
  exp: number;
}

interface RoomTicketPayload {
  peerId: string;
  channelCode: string;
  deviceName: string;
  avatarDataUrl?: string;
  mode: 'internet' | 'hotspot';
  userId?: string;
  exp: number;
}

interface ConnectedPeer {
  peerId: string;
  channelCode: string;
  deviceName: string;
  avatarDataUrl?: string;
  mode: 'internet' | 'hotspot';
  talking: boolean;
  videoActive: boolean;
  status: string;
  joinedAt: number;
  ws: WebSocket;
  isAlive: boolean;
  missedPings: number;
}

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

// Ephemeral fallback ensures tokens remain unpredictable if SESSION_SECRET is unset.
const SIGNING_SECRET =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 16
    ? process.env.SESSION_SECRET.trim()
    : crypto.randomBytes(32).toString('hex');

const DATA_DIR = path.resolve(process.cwd(), '.data');
const STORE_FILE = path.resolve(DATA_DIR, 'radio-store.json');

function loadStore(): StoreData {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (fs.existsSync(STORE_FILE)) {
      const raw = fs.readFileSync(STORE_FILE, 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoreData>;
      return {
        users: parsed.users && typeof parsed.users === 'object' ? parsed.users : {},
        channels: parsed.channels && typeof parsed.channels === 'object' ? parsed.channels : {},
      };
    }
  } catch {
    // Fallback to clean store if file is unreadable
  }
  return { users: {}, channels: {} };
}

const store: StoreData = loadStore();

function saveStore(): void {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const tmpFile = path.resolve(DATA_DIR, 'radio-store.tmp.json');
    fs.writeFileSync(tmpFile, JSON.stringify(store, null, 2), 'utf8');
    fs.renameSync(tmpFile, STORE_FILE);
  } catch (err) {
    console.error('Failed to persist store:', err);
  }
}

function hashSecret(secret: string, existingSalt?: string): { hash: string; salt: string } {
  const salt = existingSalt ?? crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(secret, salt, 64).toString('hex');
  return { hash: derived, salt };
}

function verifySecret(secret: string, expectedHash: string, salt: string): boolean {
  const { hash } = hashSecret(secret, salt);
  const bufA = Buffer.from(hash, 'hex');
  const bufB = Buffer.from(expectedHash, 'hex');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function signToken(payload: object): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SIGNING_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyToken<T extends { exp: number }>(token: string): T | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', SIGNING_SECRET).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const decoded = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as T;
    if (!decoded || typeof decoded.exp !== 'number' || decoded.exp < Date.now()) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

// Sliding-window rate limiter to mitigate brute-force passcode guessing
const rateLimitBuckets = new Map<string, number[]>();
function isRateLimited(key: string, maxRequests = 12, windowMs = 60_000): boolean {
  const now = Date.now();
  const timestamps = (rateLimitBuckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (timestamps.length >= maxRequests) {
    rateLimitBuckets.set(key, timestamps);
    return true;
  }
  timestamps.push(now);
  rateLimitBuckets.set(key, timestamps);
  return false;
}

function getClientIp(req: express.Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket.remoteAddress ?? 'unknown';
}

function normalizeDigits(raw: string): string {
  return raw
    .replace(/[\u06F0-\u06F9]/g, (ch) => String(ch.charCodeAt(0) - 0x06f0))
    .replace(/[\u0660-\u0669]/g, (ch) => String(ch.charCodeAt(0) - 0x0660));
}

function sanitizeChannelCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return normalizeDigits(raw).trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32);
}

function sanitizeDeviceName(raw: unknown, fallback = 'Unit-01'): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.trim().replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 40);
  return cleaned || fallback;
}

function getBearerToken(req: express.Request): string | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  return authHeader.slice(7).trim();
}

function sanitizeAvatar(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('data:image/') || trimmed.length > 65_000) return undefined;
  return trimmed;
}

const rooms = new Map<string, Map<string, ConnectedPeer>>();

interface RadarDirectoryEntry {
  radarId: string;
  deviceName: string;
  avatarDataUrl?: string;
  mode: 'internet' | 'hotspot';
  channelHint?: string;
  ws: WebSocket;
  lastSeen: number;
  isAlive: boolean;
  missedPings: number;
}

const radarPeers = new Map<string, RadarDirectoryEntry>();

function broadcastRadarDirectory(): void {
  const snapshot = Array.from(radarPeers.values()).map((entry) => ({
    radarId: entry.radarId,
    deviceName: entry.deviceName,
    avatarDataUrl: entry.avatarDataUrl,
    mode: entry.mode,
    channelHint: entry.channelHint,
    online: true,
    lastSeen: entry.lastSeen,
  }));
  const payload = JSON.stringify({ type: 'radar:peers', peers: snapshot });
  for (const entry of radarPeers.values()) {
    if (entry.ws.readyState === WebSocket.OPEN) {
      entry.ws.send(payload);
    }
  }
}

function getRoomPeersSummary(channelCode: string) {
  const room = rooms.get(channelCode);
  if (!room) return [];
  return Array.from(room.values()).map((p) => ({
    peerId: p.peerId,
    deviceName: p.deviceName,
    avatarDataUrl: p.avatarDataUrl,
    mode: p.mode,
    talking: p.talking,
    videoActive: p.videoActive,
    status: p.status,
    joinedAt: p.joinedAt,
  }));
}

function broadcastToRoom(channelCode: string, payload: unknown, excludePeerId?: string): void {
  const room = rooms.get(channelCode);
  if (!room) return;
  const serialized = JSON.stringify(payload);
  for (const peer of room.values()) {
    if (excludePeerId && peer.peerId === excludePeerId) continue;
    if (peer.ws.readyState === WebSocket.OPEN) {
      peer.ws.send(serialized);
    }
  }
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '16mb' }));

  const ALLOWED_NATIVE_ORIGINS = new Set([
    'https://localhost',
    'http://localhost',
    'capacitor://localhost',
  ]);
  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    if (origin && ALLOWED_NATIVE_ORIGINS.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, OPTIONS');
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, timestamp: Date.now() });
  });

  app.get('/api/network-info', (_req, res) => {
    const interfaces = os.networkInterfaces();
    const addresses: Array<{ name: string; address: string }> = [];
    for (const [name, list] of Object.entries(interfaces)) {
      if (!list) continue;
      for (const info of list) {
        if (info.family === 'IPv4' && !info.internal) {
          addresses.push({ name, address: info.address });
        }
      }
    }
    res.json({ port: PORT, addresses });
  });

  app.post('/api/auth/register', (req, res) => {
    const ip = getClientIp(req);
    if (isRateLimited(`reg:${ip}`, 10, 60_000)) {
      res.status(429).json({ error: 'RATE_LIMITED' });
      return;
    }
    const rawUsername = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const deviceName = sanitizeDeviceName(req.body?.deviceName, rawUsername || 'Field-Unit');

    if (!/^[a-z0-9_.-]{3,24}$/.test(rawUsername)) {
      res.status(400).json({ error: 'INVALID_USERNAME' });
      return;
    }
    if (password.length < 4 || password.length > 64) {
      res.status(400).json({ error: 'INVALID_PASSWORD' });
      return;
    }
    if (store.users[rawUsername]) {
      res.status(409).json({ error: 'USERNAME_TAKEN' });
      return;
    }

    const { hash, salt } = hashSecret(password);
    const user: UserRecord = {
      id: crypto.randomUUID(),
      username: rawUsername,
      deviceName,
      passwordHash: hash,
      passwordSalt: salt,
      savedChannels: [],
      createdAt: Date.now(),
    };
    store.users[rawUsername] = user;
    saveStore();

    const token = signToken({
      sub: user.id,
      username: user.username,
      exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
    } satisfies SessionPayload);

    res.status(201).json({
      token,
      user: {
        id: user.id,
        username: user.username,
        deviceName: user.deviceName,
        savedChannels: user.savedChannels,
      },
    });
  });

  app.post('/api/auth/login', (req, res) => {
    const ip = getClientIp(req);
    if (isRateLimited(`login:${ip}`, 10, 60_000)) {
      res.status(429).json({ error: 'RATE_LIMITED' });
      return;
    }
    const rawUsername = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const user = store.users[rawUsername];

    if (!user || !verifySecret(password, user.passwordHash, user.passwordSalt)) {
      res.status(401).json({ error: 'INVALID_CREDENTIALS' });
      return;
    }

    const token = signToken({
      sub: user.id,
      username: user.username,
      exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
    } satisfies SessionPayload);

    res.json({
      token,
      user: {
        id: user.id,
        username: user.username,
        deviceName: user.deviceName,
        savedChannels: user.savedChannels,
      },
    });
  });

  app.get('/api/auth/me', (req, res) => {
    const token = getBearerToken(req);
    if (!token) {
      res.status(401).json({ error: 'UNAUTHORIZED' });
      return;
    }
    const payload = verifyToken<SessionPayload>(token);
    if (!payload) {
      res.status(401).json({ error: 'UNAUTHORIZED' });
      return;
    }
    const user = store.users[payload.username];
    if (!user || user.id !== payload.sub) {
      res.status(401).json({ error: 'UNAUTHORIZED' });
      return;
    }
    res.json({
      user: {
        id: user.id,
        username: user.username,
        deviceName: user.deviceName,
        savedChannels: user.savedChannels,
      },
    });
  });

  app.patch('/api/auth/device', (req, res) => {
    const token = getBearerToken(req);
    const payload = token ? verifyToken<SessionPayload>(token) : null;
    if (!payload) {
      res.status(401).json({ error: 'UNAUTHORIZED' });
      return;
    }
    const user = store.users[payload.username];
    if (!user || user.id !== payload.sub) {
      res.status(401).json({ error: 'UNAUTHORIZED' });
      return;
    }
    user.deviceName = sanitizeDeviceName(req.body?.deviceName, user.deviceName);
    saveStore();
    res.json({ deviceName: user.deviceName });
  });

  app.get('/api/channels/info/:channelCode', (req, res) => {
    const code = sanitizeChannelCode(req.params.channelCode);
    if (!code) {
      res.status(400).json({ error: 'INVALID_CHANNEL' });
      return;
    }
    const exists = Boolean(store.channels[code]);
    const activePeers = rooms.get(code)?.size ?? 0;
    res.json({ exists, activePeers });
  });

  app.post('/api/channels/join', (req, res) => {
    const ip = getClientIp(req);
    if (isRateLimited(`join:${ip}`, 120, 60_000)) {
      res.status(429).json({ error: 'RATE_LIMITED' });
      return;
    }

    const channelCode = sanitizeChannelCode(req.body?.channelCode);
    const passcode = typeof req.body?.passcode === 'string' ? normalizeDigits(req.body.passcode).trim() : '';
    const mode = req.body?.mode === 'hotspot' ? 'hotspot' : 'internet';
    const action = req.body?.action === 'create' || req.body?.action === 'join' ? req.body.action : 'auto';
    const deviceName = sanitizeDeviceName(req.body?.deviceName, 'Field-Unit');
    const avatarDataUrl = sanitizeAvatar(req.body?.avatarDataUrl);
    const rawPreferredPeerId = typeof req.body?.preferredPeerId === 'string' ? req.body.preferredPeerId.trim() : '';
    const preferredPeerId = /^[a-zA-Z0-9-]{8,64}$/.test(rawPreferredPeerId) ? rawPreferredPeerId : '';

    if (channelCode.length < 2) {
      res.status(400).json({ error: 'INVALID_CHANNEL' });
      return;
    }
    if (passcode.length < 4 || passcode.length > 64) {
      res.status(400).json({ error: 'INVALID_PASSCODE' });
      return;
    }

    const bearer = getBearerToken(req);
    const session = bearer ? verifyToken<SessionPayload>(bearer) : null;
    const authUser = session ? store.users[session.username] : undefined;

    let created = false;
    const existing = store.channels[channelCode];

    if (!existing) {
      if (action === 'join') {
        res.status(404).json({ error: 'CHANNEL_NOT_FOUND' });
        return;
      }
      const { hash, salt } = hashSecret(passcode);
      store.channels[channelCode] = {
        code: channelCode,
        passcodeHash: hash,
        passcodeSalt: salt,
        createdBy: authUser?.username ?? deviceName,
        createdAt: Date.now(),
      };
      created = true;
      saveStore();
    } else {
      if (action === 'create') {
        res.status(409).json({ error: 'CHANNEL_EXISTS' });
        return;
      }
      if (!verifySecret(passcode, existing.passcodeHash, existing.passcodeSalt)) {
        res.status(403).json({ error: 'WRONG_PASSCODE' });
        return;
      }
    }

    if (authUser && !authUser.savedChannels.includes(channelCode)) {
      authUser.savedChannels = [channelCode, ...authUser.savedChannels].slice(0, 12);
      saveStore();
    }

    const peerId = preferredPeerId || crypto.randomUUID();
    const roomToken = signToken({
      peerId,
      channelCode,
      deviceName,
      avatarDataUrl,
      mode,
      userId: authUser?.id,
      exp: Date.now() + 24 * 60 * 60 * 1000,
    } satisfies RoomTicketPayload);

    res.json({
      created,
      channelCode,
      peerId,
      roomToken,
      activePeers: rooms.get(channelCode)?.size ?? 0,
    });
  });

  const httpServer = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 20 * 1024 * 1024 });
  const radarWss = new WebSocketServer({ noServer: true, maxPayload: 512 * 1024 });

  httpServer.on('upgrade', (request, socket, head) => {
    const reqUrl = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`);
    if (reqUrl.pathname !== '/ws') {
      if (IS_PROD) {
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
        socket.destroy();
      }
      return;
    }

    if (reqUrl.searchParams.get('radar') === '1') {
      radarWss.handleUpgrade(request, socket, head, (ws) => {
        radarWss.emit('connection', ws, reqUrl);
      });
      return;
    }

    const token = reqUrl.searchParams.get('token') ?? '';
    const ticket = verifyToken<RoomTicketPayload>(token);
    if (!ticket) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, ticket);
    });
  });

  radarWss.on('connection', (ws: WebSocket, reqUrl: URL) => {
    const radarId = (reqUrl.searchParams.get('id') || crypto.randomUUID()).slice(0, 64);
    const initialName = sanitizeDeviceName(reqUrl.searchParams.get('name'), 'Field-Unit');
    const initialMode = reqUrl.searchParams.get('mode') === 'hotspot' ? 'hotspot' : 'internet';

    const entry: RadarDirectoryEntry = {
      radarId,
      deviceName: initialName,
      mode: initialMode,
      ws,
      lastSeen: Date.now(),
      isAlive: true,
      missedPings: 0,
    };
    const previous = radarPeers.get(radarId);
    if (previous && previous.ws !== ws) {
      try {
        previous.ws.close();
      } catch {
        // ignore
      }
    }
    radarPeers.set(radarId, entry);
    broadcastRadarDirectory();

    ws.on('pong', () => {
      entry.isAlive = true;
      entry.missedPings = 0;
      entry.lastSeen = Date.now();
    });

    ws.on('message', (raw) => {
      entry.isAlive = true;
      entry.missedPings = 0;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
      } catch {
        return;
      }

      const type = msg.type;
      if (type === 'radar:update') {
        entry.deviceName = sanitizeDeviceName(msg.deviceName, entry.deviceName);
        if ('avatarDataUrl' in msg) {
          entry.avatarDataUrl = sanitizeAvatar(msg.avatarDataUrl);
        }
        if (msg.mode === 'hotspot' || msg.mode === 'internet') {
          entry.mode = msg.mode;
        }
        if (typeof msg.channelHint === 'string') {
          entry.channelHint = sanitizeChannelCode(msg.channelHint);
        }
        entry.lastSeen = Date.now();
        broadcastRadarDirectory();
        return;
      }

      if (type === 'radar:ring') {
        const targetId = typeof msg.targetRadarId === 'string' ? msg.targetRadarId : '';
        const target = radarPeers.get(targetId);
        if (!target || target.ws.readyState !== WebSocket.OPEN) return;
        target.ws.send(
          JSON.stringify({
            type: 'radar:ring',
            id: typeof msg.id === 'string' ? msg.id : crypto.randomUUID(),
            fromRadarId: radarId,
            fromName: entry.deviceName,
            fromAvatar: entry.avatarDataUrl,
            channelCode: sanitizeChannelCode(msg.channelCode),
            passcode: typeof msg.passcode === 'string' ? msg.passcode.slice(0, 64) : undefined,
            mode: msg.mode === 'hotspot' ? 'hotspot' : 'internet',
            timestamp: Date.now(),
          }),
        );
      }
    });

    ws.on('close', () => {
      const current = radarPeers.get(radarId);
      if (current && current.ws === ws) {
        radarPeers.delete(radarId);
        broadcastRadarDirectory();
      }
    });
  });

  wss.on('connection', (ws: WebSocket, ticket: RoomTicketPayload) => {
    const { peerId, channelCode, deviceName, avatarDataUrl, mode } = ticket;

    let room = rooms.get(channelCode);
    if (!room) {
      room = new Map<string, ConnectedPeer>();
      rooms.set(channelCode, room);
    }

    const peer: ConnectedPeer = {
      peerId,
      channelCode,
      deviceName,
      avatarDataUrl,
      mode,
      talking: false,
      videoActive: false,
      status: 'standby',
      joinedAt: Date.now(),
      ws,
      isAlive: true,
      missedPings: 0,
    };

    const existingPeer = room.get(peerId);
    if (existingPeer && existingPeer.ws !== ws) {
      try {
        existingPeer.ws.close();
      } catch {
        // ignore
      }
    }
    room.set(peerId, peer);

    ws.send(
      JSON.stringify({
        type: 'room:init',
        peerId,
        channelCode,
        peers: getRoomPeersSummary(channelCode),
      }),
    );

    if (!existingPeer) {
      broadcastToRoom(
        channelCode,
        {
          type: 'peer:joined',
          peer: {
            peerId: peer.peerId,
            deviceName: peer.deviceName,
            avatarDataUrl: peer.avatarDataUrl,
            mode: peer.mode,
            talking: peer.talking,
            videoActive: peer.videoActive,
            status: peer.status,
            joinedAt: peer.joinedAt,
          },
        },
        peerId,
      );
    }

    ws.on('pong', () => {
      peer.isAlive = true;
      peer.missedPings = 0;
    });

    ws.on('message', (rawData) => {
      peer.isAlive = true;
      peer.missedPings = 0;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(rawData.toString('utf8')) as Record<string, unknown>;
      } catch {
        return;
      }

      const type = msg.type;
      if (typeof type !== 'string') return;

      if (type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong', t: msg.t, serverTime: Date.now() }));
        return;
      }

      if (type === 'rtc:offer' || type === 'rtc:answer' || type === 'rtc:ice') {
        const targetPeerId = typeof msg.targetPeerId === 'string' ? msg.targetPeerId : '';
        const targetPeer = rooms.get(channelCode)?.get(targetPeerId);
        if (!targetPeer || targetPeer.ws.readyState !== WebSocket.OPEN) return;

        targetPeer.ws.send(
          JSON.stringify({
            type,
            fromPeerId: peerId,
            deviceName: peer.deviceName,
            payload: msg.payload,
          }),
        );
        return;
      }

      if (type === 'ptt:state') {
        peer.talking = Boolean(msg.talking);
        broadcastToRoom(
          channelCode,
          {
            type: 'ptt:state',
            peerId,
            talking: peer.talking,
          },
          peerId,
        );
        return;
      }

      if (type === 'video:state') {
        peer.videoActive = Boolean(msg.active);
        broadcastToRoom(
          channelCode,
          {
            type: 'video:state',
            peerId,
            fromPeerId: peerId,
            deviceName: peer.deviceName,
            active: peer.videoActive,
          },
          peerId,
        );
        return;
      }

      if (type === 'video:frame') {
        if (typeof msg.data !== 'string' || msg.data.length > 256 * 1024) return;
        broadcastToRoom(
          channelCode,
          {
            type: 'video:frame',
            fromPeerId: peerId,
            deviceName: peer.deviceName,
            data: msg.data,
          },
          peerId,
        );
        return;
      }

      if (type === 'audio:pcm') {
        if (typeof msg.data !== 'string' || msg.data.length > 256 * 1024) return;
        broadcastToRoom(
          channelCode,
          {
            type: 'audio:pcm',
            fromPeerId: peerId,
            deviceName: peer.deviceName,
            rate: typeof msg.rate === 'number' ? msg.rate : 16000,
            data: msg.data,
          },
          peerId,
        );
        return;
      }

      if (type === 'audio:chunk') {
        if (typeof msg.data !== 'string' || msg.data.length > 512 * 1024) return;
        broadcastToRoom(
          channelCode,
          {
            type: 'audio:chunk',
            fromPeerId: peerId,
            deviceName: peer.deviceName,
            mimeType: typeof msg.mimeType === 'string' ? msg.mimeType : 'audio/webm',
            data: msg.data,
            seq: typeof msg.seq === 'number' ? msg.seq : 0,
          },
          peerId,
        );
        return;
      }

      if (type === 'msg:encrypted') {
        if (typeof msg.ciphertext !== 'string' || typeof msg.iv !== 'string') return;
        if (msg.ciphertext.length > 16 * 1024 * 1024) return;
        const targetPeerId = typeof msg.targetPeerId === 'string' && msg.targetPeerId.trim() ? msg.targetPeerId.trim() : undefined;
        const outPayload = {
          type: 'msg:encrypted',
          id: typeof msg.id === 'string' ? msg.id : crypto.randomUUID(),
          fromPeerId: peerId,
          targetPeerId,
          deviceName: peer.deviceName,
          avatarDataUrl: peer.avatarDataUrl,
          kind: typeof msg.kind === 'string' ? msg.kind : 'text',
          iv: msg.iv,
          ciphertext: msg.ciphertext,
          timestamp: Date.now(),
        };
        if (targetPeerId) {
          const targetPeer = rooms.get(channelCode)?.get(targetPeerId);
          if (targetPeer && targetPeer.ws.readyState === WebSocket.OPEN) {
            targetPeer.ws.send(JSON.stringify(outPayload));
          }
        } else {
          broadcastToRoom(channelCode, outPayload, peerId);
        }
        return;
      }

      if (
        type === 'media:chunk-start' ||
        type === 'media:chunk' ||
        type === 'media:chunk-end' ||
        type === 'media:chunk-cancel' ||
        type === 'transfer:preview'
      ) {
        if (typeof msg.data === 'string' && msg.data.length > 2 * 1024 * 1024) return;
        if (typeof msg.thumbnailDataUrl === 'string' && msg.thumbnailDataUrl.length > 128 * 1024) return;
        const targetPeerId = typeof msg.targetPeerId === 'string' && msg.targetPeerId.trim() ? msg.targetPeerId.trim() : undefined;
        const outPayload = {
          ...msg,
          fromPeerId: peerId,
          targetPeerId,
          deviceName: peer.deviceName,
          avatarDataUrl: type === 'media:chunk' ? undefined : peer.avatarDataUrl,
        };
        if (targetPeerId) {
          const targetPeer = rooms.get(channelCode)?.get(targetPeerId);
          if (targetPeer && targetPeer.ws.readyState === WebSocket.OPEN) {
            targetPeer.ws.send(JSON.stringify(outPayload));
          }
        } else {
          broadcastToRoom(channelCode, outPayload, peerId);
        }
        return;
      }

      if (type === 'peer:update') {
        if (typeof msg.deviceName === 'string') {
          peer.deviceName = sanitizeDeviceName(msg.deviceName, peer.deviceName);
        }
        if ('avatarDataUrl' in msg) {
          peer.avatarDataUrl = sanitizeAvatar(msg.avatarDataUrl);
        }
        if (msg.mode === 'internet' || msg.mode === 'hotspot') {
          peer.mode = msg.mode;
        }
        if (typeof msg.status === 'string') {
          peer.status = msg.status.slice(0, 32);
        }
        broadcastToRoom(
          channelCode,
          {
            type: 'peer:updated',
            peer: {
              peerId: peer.peerId,
              deviceName: peer.deviceName,
              avatarDataUrl: peer.avatarDataUrl,
              mode: peer.mode,
              talking: peer.talking,
              videoActive: peer.videoActive,
              status: peer.status,
              joinedAt: peer.joinedAt,
            },
          },
          peerId,
        );
      }
    });

    ws.on('close', () => {
      const currentRoom = rooms.get(channelCode);
      if (currentRoom) {
        const currentPeer = currentRoom.get(peerId);
        // Only remove if this exact WebSocket is still the active socket for peerId
        if (currentPeer && currentPeer.ws !== ws) return;
        currentRoom.delete(peerId);
        if (currentRoom.size === 0) {
          rooms.delete(channelCode);
        } else {
          broadcastToRoom(channelCode, {
            type: 'peer:left',
            peerId,
          });
        }
      }
    });
  });

  const heartbeatInterval = setInterval(() => {
    for (const room of rooms.values()) {
      for (const peer of room.values()) {
        if (!peer.isAlive) {
          peer.missedPings += 1;
          if (peer.missedPings >= 3) {
            peer.ws.terminate();
            continue;
          }
        }
        peer.isAlive = false;
        try {
          peer.ws.ping();
        } catch {
          // ignore
        }
      }
    }
    for (const entry of radarPeers.values()) {
      if (!entry.isAlive) {
        entry.missedPings += 1;
        if (entry.missedPings >= 3) {
          entry.ws.terminate();
          continue;
        }
      }
      entry.isAlive = false;
      if (entry.ws.readyState === WebSocket.OPEN) {
        try {
          entry.ws.ping();
        } catch {
          // ignore
        }
      }
    }
  }, 20_000);

  wss.on('close', () => {
    clearInterval(heartbeatInterval);
  });

  if (!IS_PROD) {
    const vite = await createViteServer({
      server: {
        middlewareMode: { server: httpServer },
        allowedHosts: true,
        ws: { server: httpServer },
        hmr: process.env.DISABLE_HMR === 'true' ? false : true,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`WaveLink Intercom Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Server failed to start:', err);
  process.exit(1);
});
