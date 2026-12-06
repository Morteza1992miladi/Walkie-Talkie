let sharedAudioCtx: AudioContext | null = null;

export function getAudioContext(): AudioContext {
  if (!sharedAudioCtx) {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    sharedAudioCtx = new Ctx({ latencyHint: 'interactive' });
  }
  if (sharedAudioCtx.state === 'suspended') {
    void sharedAudioCtx.resume();
  }
  return sharedAudioCtx;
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

export function preferHighQualityOpus(sdp: string): string {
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

  const fmtpPrefix = `a=fmtp:${opusPayload}`;
  let replaced = false;
  const updated = lines.map((line) => {
    if (line.startsWith(fmtpPrefix)) {
      replaced = true;
      return `${fmtpPrefix} minptime=10;useinbandfec=1;usedtx=0;maxaveragebitrate=64000`;
    }
    return line;
  });

  if (!replaced) {
    const rtpmapIndex = updated.findIndex((l) => l.startsWith(`a=rtpmap:${opusPayload}`));
    if (rtpmapIndex !== -1) {
      updated.splice(
        rtpmapIndex + 1,
        0,
        `${fmtpPrefix} minptime=10;useinbandfec=1;usedtx=0;maxaveragebitrate=64000`,
      );
    }
  }

  return updated.join('\r\n');
}
