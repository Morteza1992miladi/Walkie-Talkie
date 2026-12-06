export interface CompactSignalPayload {
  t: 'offer' | 'answer';
  n: string;
  s: string;
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(b64: string): Uint8Array {
  const padded = b64.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64.length + 3) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function stripRedundantSdpLines(rawSdp: string): string {
  const lines = rawSdp.split(/\r?\n/);
  const kept: string[] = [];
  let opusPayload: string | null = null;
  let hasUdpCandidate = false;

  for (const line of lines) {
    if (!opusPayload) {
      const m = line.match(/^a=rtpmap:(\d+)\s+opus\/48000/i);
      if (m) opusPayload = m[1];
    }
    if (line.startsWith('a=candidate:') && /\s+udp\s+/i.test(line)) {
      hasUdpCandidate = true;
    }
  }

  let keptCandidates = 0;
  for (const line of lines) {
    if (!line) continue;
    // Strip heavy metadata that WebRTC recreates or ignores, keeping QR dense & super fast to scan
    if (line.startsWith('a=extmap:')) continue;
    if (line.startsWith('a=extmap-allow-mixed')) continue;
    if (line.startsWith('a=msid-semantic:')) continue;
    if (line.startsWith('a=msid:')) continue;
    if (line.startsWith('a=ssrc:')) continue;
    if (line.startsWith('a=ssrc-group:')) continue;
    if (line.startsWith('a=rtcp:')) continue;
    if (line.startsWith('a=end-of-candidates')) continue;

    if (line.startsWith('a=candidate:')) {
      // Drop TCP candidates if UDP exists, and limit to first 4 candidates to keep QR small
      if (hasUdpCandidate && /\s+tcp\s+/i.test(line)) continue;
      // Drop link-local IPv6 fe80:: candidates when IPv4 UDP candidate is available
      if (hasUdpCandidate && /\s+fe80:/i.test(line)) continue;
      if (keptCandidates >= 4) continue;
      keptCandidates++;
    }

    if (line.startsWith('a=rtcp-fb:') && opusPayload && !line.startsWith(`a=rtcp-fb:${opusPayload} `)) {
      continue;
    }
    if (opusPayload && (line.startsWith('a=rtpmap:') || line.startsWith('a=fmtp:'))) {
      const payloadId = line.split(':')[1]?.split(/\s/)[0];
      if (payloadId && payloadId !== opusPayload) continue;
    }
    if (line.startsWith('m=audio ') && opusPayload) {
      const parts = line.split(' ');
      if (parts.length >= 4) {
        kept.push(`${parts[0]} ${parts[1]} ${parts[2]} ${opusPayload}`);
        continue;
      }
    }
    kept.push(line);
  }

  return kept.join('\r\n') + '\r\n';
}

async function deflateBytes(input: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    return await Promise.race<Uint8Array | null>([
      (async () => {
        const cs = new CompressionStream('deflate-raw');
        const writer = cs.writable.getWriter();
        await writer.write(new Uint8Array(input));
        await writer.close();
        const buf = await new Response(cs.readable).arrayBuffer();
        return new Uint8Array(buf);
      })(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 400)),
    ]);
  } catch {
    return null;
  }
}

async function inflateBytes(input: Uint8Array): Promise<Uint8Array | null> {
  if (typeof DecompressionStream === 'undefined') return null;
  try {
    const ds = new DecompressionStream('deflate-raw');
    const writer = ds.writable.getWriter();
    await writer.write(new Uint8Array(input));
    await writer.close();
    const buf = await new Response(ds.readable).arrayBuffer();
    return new Uint8Array(buf);
  } catch {
    return null;
  }
}

export async function encodeCompactSignal(payload: {
  t: 'offer' | 'answer';
  n: string;
  sdp: RTCSessionDescriptionInit;
}): Promise<string> {
  const compact: CompactSignalPayload = {
    t: payload.t,
    n: payload.n.slice(0, 24),
    s: stripRedundantSdpLines(payload.sdp.sdp ?? ''),
  };
  const jsonBytes = new TextEncoder().encode(JSON.stringify(compact));
  const deflated = await deflateBytes(jsonBytes);
  if (deflated) {
    return `WL1:${toBase64Url(deflated)}`;
  }
  return `WL0:${toBase64Url(jsonBytes)}`;
}

export async function decodeCompactSignal(raw: string): Promise<{
  t: 'offer' | 'answer';
  n: string;
  sdp: RTCSessionDescriptionInit;
}> {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('INVALID_SIGNAL_CODE');

  let jsonText = '';
  if (trimmed.startsWith('WL1:')) {
    const bytes = fromBase64Url(trimmed.slice(4));
    const inflated = await inflateBytes(bytes);
    if (!inflated) throw new Error('INVALID_SIGNAL_CODE');
    jsonText = new TextDecoder().decode(inflated);
  } else if (trimmed.startsWith('WL0:')) {
    const bytes = fromBase64Url(trimmed.slice(4));
    jsonText = new TextDecoder().decode(bytes);
  } else {
    throw new Error('INVALID_SIGNAL_CODE');
  }

  const parsed = JSON.parse(jsonText) as CompactSignalPayload;
  if ((parsed.t !== 'offer' && parsed.t !== 'answer') || typeof parsed.s !== 'string') {
    throw new Error('INVALID_SIGNAL_CODE');
  }
  return {
    t: parsed.t,
    n: parsed.n || 'Hotspot Peer',
    sdp: {
      type: parsed.t,
      sdp: parsed.s,
    },
  };
}
