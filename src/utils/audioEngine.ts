import type { AudioQuality } from '../types/intercom';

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

export function playCallInviteRingtone(): void {
  try {
    const ctx = getAudioContext();
    const now = ctx.currentTime;
    const notes = [660, 880, 1046];
    for (let i = 0; i < notes.length; i++) {
      const start = now + i * 0.16;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(notes[i], start);
      gain.gain.setValueAtTime(0.14, start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.14);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.15);
    }
  } catch {
    // Ignore
  }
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

  const bitrate = quality === 'ultra' ? 128000 : quality === 'standard' ? 40000 : 80000;
  const fmtpPrefix = `a=fmtp:${opusPayload}`;
  let replaced = false;
  const updated = lines.map((line) => {
    if (line.startsWith(fmtpPrefix)) {
      replaced = true;
      return `${fmtpPrefix} minptime=10;useinbandfec=1;usedtx=0;maxaveragebitrate=${bitrate}`;
    }
    return line;
  });

  if (!replaced) {
    const rtpmapIndex = updated.findIndex((l) => l.startsWith(`a=rtpmap:${opusPayload}`));
    if (rtpmapIndex !== -1) {
      updated.splice(
        rtpmapIndex + 1,
        0,
        `${fmtpPrefix} minptime=10;useinbandfec=1;usedtx=0;maxaveragebitrate=${bitrate}`,
      );
    }
  }

  return updated.join('\r\n');
}
