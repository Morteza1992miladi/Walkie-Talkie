import type { AudioQuality, CallAlertTone } from '../types/intercom';

let sharedAudioCtx: AudioContext | null = null;
let keepAliveOsc: OscillatorNode | null = null;
let keepAliveGain: GainNode | null = null;
let sharedPcmCompressor: DynamicsCompressorNode | null = null;
let sharedPcmGain: GainNode | null = null;

export function getAudioContext(): AudioContext {
  if (!sharedAudioCtx) {
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    sharedAudioCtx = new Ctx({ latencyHint: 'interactive' });
  }
  if (sharedAudioCtx.state === 'suspended') {
    void sharedAudioCtx.resume();
  }
  return sharedAudioCtx;
}

export function unlockAudioPlayback(): void {
  try {
    const ctx = getAudioContext();
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
  } catch {
    // ignore
  }
}

export function getPcmAudioDestination(speakerGain: number): { ctx: AudioContext; destination: AudioNode } {
  const ctx = getAudioContext();
  if (!sharedPcmCompressor || !sharedPcmGain) {
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -20;
    compressor.knee.value = 18;
    compressor.ratio.value = 5;
    const gain = ctx.createGain();
    compressor.connect(gain);
    gain.connect(ctx.destination);
    sharedPcmCompressor = compressor;
    sharedPcmGain = gain;
  }
  sharedPcmGain.gain.value = Math.min(3.0, Math.max(0.2, speakerGain));
  return { ctx, destination: sharedPcmCompressor };
}

export function startSilentKeepAliveAudio(channelLabel: string): void {
  try {
    const ctx = getAudioContext();
    if (!keepAliveOsc) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = 18;
      gain.gain.value = 0.0001;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      keepAliveOsc = osc;
      keepAliveGain = gain;
    }
    if ('mediaSession' in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: `WaveLink · ${channelLabel}`,
        artist: 'Active Intercom Channel',
      });
      navigator.mediaSession.playbackState = 'playing';
    }
  } catch {
    // Optional background keep-alive
  }
}

export function stopSilentKeepAliveAudio(): void {
  try {
    if (keepAliveOsc) {
      keepAliveOsc.stop();
      keepAliveOsc.disconnect();
      keepAliveOsc = null;
    }
    if (keepAliveGain) {
      keepAliveGain.disconnect();
      keepAliveGain = null;
    }
    if ('mediaSession' in navigator) {
      navigator.mediaSession.playbackState = 'none';
    }
  } catch {
    // Ignore
  }
}

export interface RemoteAudioBoostHandle {
  updateGain: (speakerGain: number) => void;
  destroy: () => void;
}

export function attachRemoteAudioBoost(
  stream: MediaStream,
  initialGain: number,
): RemoteAudioBoostHandle | null {
  try {
    const ctx = getAudioContext();
    const source = ctx.createMediaStreamSource(stream);
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -24;
    compressor.knee.value = 18;
    compressor.ratio.value = 6;
    compressor.attack.value = 0.003;
    compressor.release.value = 0.18;

    const gain = ctx.createGain();
    // Apply extra amplification beyond HTMLAudioElement's 1.0 ceiling (up to 3.0 total)
    gain.gain.value = Math.max(0, initialGain - 1);

    source.connect(compressor);
    compressor.connect(gain);
    gain.connect(ctx.destination);

    return {
      updateGain: (nextGain: number) => {
        try {
          gain.gain.setTargetAtTime(Math.max(0, nextGain - 1), ctx.currentTime, 0.02);
        } catch {
          gain.gain.value = Math.max(0, nextGain - 1);
        }
      },
      destroy: () => {
        try {
          source.disconnect();
          compressor.disconnect();
          gain.disconnect();
        } catch {
          // Ignore
        }
      },
    };
  } catch {
    return null;
  }
}

export function playPttStartCue(): void {
  try {
    const ctx = getAudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1180, ctx.currentTime);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.06);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.065);
  } catch {
    // Ignore audio context restriction before gesture
  }
}

export function playRogerBeep(): void {
  try {
    const ctx = getAudioContext();
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(1480, now);
    osc.frequency.setValueAtTime(1920, now + 0.055);
    gain.gain.setValueAtTime(0.11, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.145);
  } catch {
    // Ignore
  }
}

export function playSosAlertSound(): void {
  try {
    const ctx = getAudioContext();
    const now = ctx.currentTime;
    for (let i = 0; i < 3; i++) {
      const start = now + i * 0.24;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(880, start);
      osc.frequency.linearRampToValueAtTime(1320, start + 0.1);
      osc.frequency.linearRampToValueAtTime(880, start + 0.2);
      gain.gain.setValueAtTime(0.16, start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.21);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.22);
    }
  } catch {
    // Ignore
  }
}

export function playCallInviteRingtone(
  tone: CallAlertTone = 'gentle',
  volume = 0.35,
): void {
  try {
    const vol = Math.max(0, Math.min(1, Number.isFinite(volume) ? volume : 0.35));
    if (tone === 'silent' || vol <= 0.01) return;

    const ctx = getAudioContext();
    const now = ctx.currentTime;

    if (tone === 'gentle') {
      // Soft, non-startling ordinary notification ping
      const peak = 0.16 * vol;
      const notes = [
        { freq: 523.25, delay: 0, dur: 0.14 },
        { freq: 659.25, delay: 0.11, dur: 0.18 },
      ];
      for (const n of notes) {
        const start = now + n.delay;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(n.freq, start);
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.linearRampToValueAtTime(peak, start + 0.018);
        gain.gain.exponentialRampToValueAtTime(0.0008, start + n.dur);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + n.dur + 0.02);
      }
      return;
    }

    if (tone === 'chime') {
      const peak = 0.22 * vol;
      const notes = [587.33, 783.99, 987.77];
      for (let i = 0; i < notes.length; i++) {
        const start = now + i * 0.12;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(notes[i], start);
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.linearRampToValueAtTime(peak, start + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0008, start + 0.22);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.24);
      }
      return;
    }

    // 'classic' ringtone: dual burst phone/radio alert
    const peak = 0.3 * vol;
    const notes = [660, 880, 1046, 660, 880, 1046];
    for (let i = 0; i < notes.length; i++) {
      const burstOffset = i >= 3 ? 0.12 : 0;
      const start = now + i * 0.13 + burstOffset;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(notes[i], start);
      gain.gain.setValueAtTime(peak, start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.11);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.12);
    }
  } catch {
    // Ignore audio context restriction
  }
}

// G.711 mu-law companding cuts relay PCM packet size by 50% (1 byte/sample) for weak cellular networks
const MULAW_BIAS = 0x84;
const MULAW_CLIP = 32635;

export function encodeMuLawSample(sample: number): number {
  let s = sample < -32768 ? -32768 : sample > 32767 ? 32767 : sample | 0;
  let sign = 0;
  if (s < 0) {
    sign = 0x80;
    s = -s;
  }
  if (s > MULAW_CLIP) s = MULAW_CLIP;
  s += MULAW_BIAS;

  let exponent = 7;
  for (let expMask = 0x4000; (s & expMask) === 0 && exponent > 0; exponent--, expMask >>= 1) {
    // find highest set bit
  }
  const mantissa = (s >> (exponent + 3)) & 0x0f;
  return (~(sign | (exponent << 4) | mantissa)) & 0xff;
}

export function decodeMuLawSample(uVal: number): number {
  const u = (~uVal) & 0xff;
  const sign = u & 0x80;
  const exponent = (u >> 4) & 0x07;
  const mantissa = u & 0x0f;
  let sample = ((mantissa << 3) + MULAW_BIAS) << exponent;
  sample -= MULAW_BIAS;
  return sign !== 0 ? -sample : sample;
}

export function encodeMuLawBuffer(samples: Float32Array | number[]): Uint8Array {
  const out = new Uint8Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i] ?? 0));
    const int16 = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    out[i] = encodeMuLawSample(int16);
  }
  return out;
}

export function decodeMuLawToFloat32(bytes: Uint8Array): Float32Array<ArrayBuffer> {
  const out = new Float32Array(new ArrayBuffer(bytes.length * 4));
  for (let i = 0; i < bytes.length; i++) {
    out[i] = decodeMuLawSample(bytes[i]) / 32768;
  }
  return out;
}

export interface VoxDetectorState {
  noiseFloor: number;
  speaking: boolean;
  aboveCount: number;
  lastVoiceAt: number;
}

export function createVoxDetectorState(): VoxDetectorState {
  return {
    noiseFloor: 0.01,
    speaking: false,
    aboveCount: 0,
    lastVoiceAt: 0,
  };
}

export function stepVoxDetector(
  state: VoxDetectorState,
  rms: number,
  nowMs: number,
  hangoverMs = 950,
): boolean {
  if (!state.speaking) {
    state.noiseFloor = Math.max(0.004, Math.min(0.04, state.noiseFloor * 0.94 + rms * 0.06));
  }
  const startThreshold = Math.max(0.02, state.noiseFloor * 2.5);
  const holdThreshold = startThreshold * 0.62;

  if (!state.speaking) {
    if (rms >= startThreshold) {
      state.aboveCount += 1;
      if (state.aboveCount >= 2) {
        state.speaking = true;
        state.lastVoiceAt = nowMs;
      }
    } else {
      state.aboveCount = 0;
    }
  } else {
    if (rms >= holdThreshold) {
      state.lastVoiceAt = nowMs;
    } else if (nowMs - state.lastVoiceAt >= hangoverMs) {
      state.speaking = false;
      state.aboveCount = 0;
    }
  }
  return state.speaking;
}

export function preferHighQualityOpus(sdp: string, quality: AudioQuality = 'high'): string {
  const lines = sdp.split('\r\n');
  let opusPayload: string | null = null;
  for (const line of lines) {
    const match = line.match(/^a=rtpmap:(\d+)\s+opus\/48000/i);
    if (match) {
      opusPayload = match[1];
      break;
    }
  }
  if (!opusPayload) return sdp;

  // Enable In-Band FEC & DTX on standard/high so weak cellular links keep crisp voice with minimal packet loss
  const bitrate = quality === 'ultra' ? 96000 : quality === 'standard' ? 24000 : 48000;
  const usedtx = quality === 'ultra' ? 0 : 1;
  const fmtpValue = `minptime=10;ptime=20;useinbandfec=1;usedtx=${usedtx};maxaveragebitrate=${bitrate}`;
  const fmtpPrefix = `a=fmtp:${opusPayload}`;
  let replaced = false;
  const updated = lines.map((line) => {
    if (line.startsWith(fmtpPrefix)) {
      replaced = true;
      return `${fmtpPrefix} ${fmtpValue}`;
    }
    return line;
  });

  if (!replaced) {
    const rtpmapIndex = updated.findIndex((l) => l.startsWith(`a=rtpmap:${opusPayload}`));
    if (rtpmapIndex !== -1) {
      updated.splice(rtpmapIndex + 1, 0, `${fmtpPrefix} ${fmtpValue}`);
    }
  }

  return updated.join('\r\n');
}

