import type { CameraResolutionPreset, LensMode } from '../types/intercom';

export interface NativeCameraInfo {
  id: string;
  focalLength: number;
  minFocusDistance: number;
  maxWidth: number;
  maxHeight: number;
  minZoom: number;
  maxZoom: number;
  hasTorch?: boolean;
}

export interface NativeCameraLensMap {
  wideId?: string;
  standardId?: string;
  macroId?: string;
  cameras?: NativeCameraInfo[];
}

export interface CameraHardwareProfile {
  deviceId: string;
  label: string;
  maxWidth: number;
  maxHeight: number;
  minZoom: number;
  maxZoom: number;
  supportsManualFocus: boolean;
  minFocusDistance: number;
  supportsTorch: boolean;
}

export interface AcquiredCameraResult {
  stream: MediaStream;
  actualWidth: number;
  actualHeight: number;
  activeDeviceId: string;
  activeLabel: string;
  hardwareZoomSupported: boolean;
  torchSupported: boolean;
  minZoom: number;
  maxZoom: number;
  appliedZoom: number;
  rearCameras: MediaDeviceInfo[];
}

const probeCache = new Map<string, CameraHardwareProfile>();
let brightnessCanvas: HTMLCanvasElement | null = null;

let standaloneTorchStream: MediaStream | null = null;
let standaloneTorchTrack: MediaStreamTrack | null = null;
let standaloneTorchOpening: Promise<MediaStreamTrack | null> | null = null;

function getNativeCameraBridge() {
  return (
    window as unknown as {
      WaveLinkNative?: {
        getCameraLensMap?: () => string;
        supportsTorchDimming?: () => boolean;
        setTorch?: (enabled: boolean) => boolean;
        setTorchStrength?: (percent: number) => boolean;
      };
    }
  ).WaveLinkNative;
}

export function isHardwareTorchDimmingSupported(track?: MediaStreamTrack | null): boolean {
  try {
    const native = getNativeCameraBridge();
    if (native?.supportsTorchDimming) {
      return Boolean(native.supportsTorchDimming());
    }
  } catch {
    // ignore
  }
  if (track && track.readyState === 'live') {
    const caps = (track.getCapabilities?.() ?? {}) as Record<string, unknown>;
    const ts = caps.torchStrength as { max?: number } | number | boolean | undefined;
    if (typeof ts === 'object' && ts !== null && typeof ts.max === 'number') {
      return ts.max > 1;
    }
    if (typeof ts === 'number') return ts > 1;
    if (ts === true) return true;
  }
  return false;
}

function getNativeCameraMap(): NativeCameraLensMap | null {
  try {
    const raw = getNativeCameraBridge()?.getCameraLensMap?.();
    if (!raw) return null;
    return JSON.parse(raw) as NativeCameraLensMap;
  } catch {
    return null;
  }
}

export function isFrontCameraLabel(label: string): boolean {
  return /\bfront\b|\bselfie\b|\buser\b|facing front/i.test(label);
}

export async function listRearCameras(): Promise<MediaDeviceInfo[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const videos = devices.filter((d) => d.kind === 'videoinput');
    const explicitBack = videos.filter((d) => /back|rear|environment/i.test(d.label));
    if (explicitBack.length > 0) return explicitBack;
    return videos.filter((d) => !isFrontCameraLabel(d.label));
  } catch {
    return [];
  }
}

function matchCamera2IdToDevice(
  rearDevices: MediaDeviceInfo[],
  camera2Id: string | undefined,
): string | undefined {
  if (!camera2Id) return undefined;
  const exactPattern = new RegExp(`(?:^|\\b|camera2\\s*)${camera2Id}(?:\\b|,|$)`, 'i');
  const found = rearDevices.find((d) => exactPattern.test(d.label));
  if (found) return found.deviceId;
  const idx = Number(camera2Id);
  if (!Number.isNaN(idx) && rearDevices[idx]) {
    return rearDevices[idx].deviceId;
  }
  return undefined;
}

async function probeDeviceCapabilities(device: MediaDeviceInfo): Promise<CameraHardwareProfile | null> {
  if (probeCache.has(device.deviceId)) {
    return probeCache.get(device.deviceId)!;
  }
  let stream: MediaStream | null = null;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { deviceId: { exact: device.deviceId } },
      audio: false,
    });
    const track = stream.getVideoTracks()[0];
    if (!track) return null;
    const caps = (track.getCapabilities?.() ?? {}) as Record<string, unknown>;
    const settings = track.getSettings?.() ?? {};
    const wCaps = (caps.width as { max?: number } | undefined)?.max ?? settings.width ?? 1280;
    const hCaps = (caps.height as { max?: number } | undefined)?.max ?? settings.height ?? 720;
    const zCaps = caps.zoom as { min?: number; max?: number } | undefined;
    const minZoom = typeof zCaps?.min === 'number' ? zCaps.min : 1;
    const maxZoom = typeof zCaps?.max === 'number' ? zCaps.max : 1;
    const focusModes = Array.isArray(caps.focusMode) ? (caps.focusMode as string[]) : [];
    const fdCaps = caps.focusDistance as { min?: number } | undefined;
    const profile: CameraHardwareProfile = {
      deviceId: device.deviceId,
      label: device.label || device.deviceId,
      maxWidth: Number(wCaps) || 1280,
      maxHeight: Number(hCaps) || 720,
      minZoom,
      maxZoom,
      supportsManualFocus: focusModes.includes('manual'),
      minFocusDistance: typeof fdCaps?.min === 'number' ? fdCaps.min : 1,
      supportsTorch: Boolean(caps.torch),
    };
    probeCache.set(device.deviceId, profile);
    return profile;
  } catch {
    return null;
  } finally {
    if (stream) {
      for (const t of stream.getTracks()) t.stop();
      await new Promise((r) => setTimeout(r, 90));
    }
  }
}

export async function resolveRearDeviceId(
  lensMode: LensMode,
  customRearDeviceId?: string,
  preferTorch = false,
): Promise<{ targetDeviceId?: string; rearCameras: MediaDeviceInfo[] }> {
  const rearCameras = await listRearCameras();
  if (customRearDeviceId && rearCameras.some((d) => d.deviceId === customRearDeviceId)) {
    return { targetDeviceId: customRearDeviceId, rearCameras };
  }

  // 1. Check explicit descriptive browser labels first
  if (lensMode === 'wide' && !preferTorch) {
    const labeledWide = rearCameras.find((d) => /ultra|wide|0\.5|0\.6/i.test(d.label));
    if (labeledWide) return { targetDeviceId: labeledWide.deviceId, rearCameras };
  }
  if (lensMode === 'macro' && !preferTorch) {
    const labeledMacro = rearCameras.find((d) => /macro|close/i.test(d.label));
    if (labeledMacro) return { targetDeviceId: labeledMacro.deviceId, rearCameras };
  }

  // 2. Check exact Android Camera2 hardware map via WaveLinkNative
  const nativeMap = getNativeCameraMap();
  if (nativeMap && rearCameras.length > 0) {
    // Only force standard torch-capable sensor if user actively enabled Always-On Torch AND secondary lens lacks flash
    if (preferTorch && nativeMap.standardId && nativeMap.cameras) {
      const stdMeta = nativeMap.cameras.find((c) => c.id === nativeMap.standardId);
      const targetMetaId =
        lensMode === 'wide' ? nativeMap.wideId : lensMode === 'macro' ? nativeMap.macroId : nativeMap.standardId;
      const targetMeta = nativeMap.cameras.find((c) => c.id === targetMetaId);
      if (stdMeta?.hasTorch && targetMeta && targetMeta.hasTorch === false) {
        const stdMatched = matchCamera2IdToDevice(rearCameras, nativeMap.standardId);
        if (stdMatched) return { targetDeviceId: stdMatched, rearCameras };
      }
    }

    const camId =
      lensMode === 'wide'
        ? nativeMap.wideId
        : lensMode === 'macro'
          ? nativeMap.macroId
          : nativeMap.standardId;
    const matched = matchCamera2IdToDevice(rearCameras, camId);
    if (matched) return { targetDeviceId: matched, rearCameras };
  }

  // 3. Heuristic probe if browser exposes multiple physical rear sensors (e.g. camera2 0, 2, 3)
  if (rearCameras.length > 1) {
    if (lensMode !== 'standard') {
      const profiles: CameraHardwareProfile[] = [];
      for (const cam of rearCameras.slice(0, 5)) {
        const p = probeCache.get(cam.deviceId) ?? (await probeDeviceCapabilities(cam));
        if (p) profiles.push(p);
      }
      if (profiles.length > 1) {
        if (preferTorch) {
          const torchWide = profiles.find((p) => p.supportsTorch && p.minZoom < 0.95);
          if (lensMode === 'wide' && torchWide) return { targetDeviceId: torchWide.deviceId, rearCameras };
        }
        if (lensMode === 'wide') {
          const minZoomCam = profiles.find((p) => p.minZoom < 0.95);
          if (minZoomCam) return { targetDeviceId: minZoomCam.deviceId, rearCameras };
          // Many Android phones put Ultra-Wide (8MP-12MP) on rear sensor #1/#2 without exposing minZoom < 1
          const physicalWide = profiles.find((p, i) => i > 0 && p.maxWidth >= 2000);
          if (physicalWide) return { targetDeviceId: physicalWide.deviceId, rearCameras };
          return { targetDeviceId: profiles[1].deviceId, rearCameras };
        }
        if (lensMode === 'macro') {
          const dedicatedMacro = profiles.find(
            (p, i) =>
              i > 0 &&
              p.maxWidth >= 1000 &&
              p.maxWidth <= 2592 &&
              p.maxHeight <= 1944 &&
              (!preferTorch || p.supportsTorch),
          );
          if (dedicatedMacro) return { targetDeviceId: dedicatedMacro.deviceId, rearCameras };
          const manualCam = profiles.find(
            (p) =>
              p.supportsManualFocus &&
              p.minFocusDistance > 0.01 &&
              p.minFocusDistance <= 0.25 &&
              (!preferTorch || p.supportsTorch),
          );
          if (manualCam) return { targetDeviceId: manualCam.deviceId, rearCameras };
          if (!preferTorch && profiles.length >= 3) {
            return { targetDeviceId: profiles[profiles.length - 1].deviceId, rearCameras };
          }
        }
      }
    }
    return { targetDeviceId: rearCameras[0].deviceId, rearCameras };
  }

  return { targetDeviceId: rearCameras[0]?.deviceId, rearCameras };
}

export function getDesiredResolution(
  preset: CameraResolutionPreset | undefined,
  purpose: 'capture' | 'call',
): { width: number; height: number; maxCaptureDim: number } {
  const mode = preset || 'auto';
  if (mode === '4k') {
    return { width: 3840, height: 2160, maxCaptureDim: 3840 };
  }
  if (mode === '1080p') {
    return { width: 1920, height: 1080, maxCaptureDim: 1920 };
  }
  if (mode === '720p') {
    return { width: 1280, height: 720, maxCaptureDim: 1280 };
  }
  return purpose === 'capture'
    ? { width: 2560, height: 1440, maxCaptureDim: 2560 }
    : { width: 1280, height: 720, maxCaptureDim: 1280 };
}

export async function setTrackTorch(
  track: MediaStreamTrack | undefined | null,
  enabled: boolean,
  brightnessPercent = 100,
): Promise<boolean> {
  const clampedPct = Math.max(5, Math.min(100, Math.round(brightnessPercent)));
  try {
    const native = getNativeCameraBridge();
    if (native?.setTorchStrength && (!enabled || native.supportsTorchDimming?.())) {
      const ok = Boolean(native.setTorchStrength(enabled ? clampedPct : 0));
      if (ok) return true;
    } else if (native?.setTorch && !track) {
      const ok = Boolean(native.setTorch(enabled));
      if (ok) return true;
    }
  } catch {
    // fall through to WebRTC track torch
  }

  if (track && track.readyState === 'live') {
    const caps = (track.getCapabilities?.() ?? {}) as Record<string, unknown>;
    if (caps.torch) {
      const tsCaps = caps.torchStrength as { min?: number; max?: number } | undefined;
      const strengthLevel =
        tsCaps && typeof tsCaps.max === 'number' && tsCaps.max > 1
          ? Math.max(1, Math.min(tsCaps.max, Math.round((clampedPct / 100) * tsCaps.max)))
          : undefined;
      const constraintObj: Record<string, unknown> =
        enabled && strengthLevel !== undefined
          ? { torch: true, torchStrength: strengthLevel }
          : { torch: enabled };
      try {
        await track.applyConstraints({
          advanced: [constraintObj as MediaTrackConstraintSet],
        });
        return true;
      } catch {
        try {
          await track.applyConstraints({
            advanced: [{ torch: enabled } as MediaTrackConstraintSet],
          });
          return true;
        } catch {
          try {
            await track.applyConstraints({ torch: enabled } as MediaTrackConstraints);
            return true;
          } catch {
            // fall through to native
          }
        }
      }
    }
  }
  try {
    const native = getNativeCameraBridge();
    if (native?.setTorch) {
      return Boolean(native.setTorch(enabled));
    }
  } catch {
    // ignore
  }
  return false;
}

async function ensureStandaloneTorchTrack(): Promise<MediaStreamTrack | null> {
  if (standaloneTorchTrack && standaloneTorchTrack.readyState === 'live') {
    return standaloneTorchTrack;
  }
  if (standaloneTorchOpening) {
    return standaloneTorchOpening;
  }
  standaloneTorchOpening = (async () => {
    try {
      const { targetDeviceId } = await resolveRearDeviceId('standard', undefined, true);
      const stream = await navigator.mediaDevices.getUserMedia({
        video: targetDeviceId
          ? { deviceId: { exact: targetDeviceId }, width: { ideal: 640 }, height: { ideal: 480 } }
          : { facingMode: { ideal: 'environment' }, width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
      const track = stream.getVideoTracks()[0] ?? null;
      if (!track) {
        for (const t of stream.getTracks()) t.stop();
        return null;
      }
      standaloneTorchStream = stream;
      standaloneTorchTrack = track;
      return track;
    } catch {
      return null;
    } finally {
      standaloneTorchOpening = null;
    }
  })();
  return standaloneTorchOpening;
}

export async function setStandaloneHardwareTorch(
  enabled: boolean,
  brightnessPercent = 100,
  externalActiveTrack?: MediaStreamTrack | null,
): Promise<boolean> {
  const native = getNativeCameraBridge();
  if (native?.setTorchStrength && (!enabled || native.supportsTorchDimming?.())) {
    try {
      const ok = Boolean(
        native.setTorchStrength(enabled ? Math.max(5, Math.min(100, Math.round(brightnessPercent))) : 0),
      );
      if (ok) return true;
    } catch {
      // fall through
    }
  }
  if (native?.setTorch) {
    try {
      if (native.setTorch(enabled)) return true;
    } catch {
      // fall through
    }
  }

  if (externalActiveTrack && externalActiveTrack.readyState === 'live') {
    const ok = await setTrackTorch(externalActiveTrack, enabled, brightnessPercent);
    if (ok) return true;
  }

  if (!enabled) {
    if (standaloneTorchTrack && standaloneTorchTrack.readyState === 'live') {
      await setTrackTorch(standaloneTorchTrack, false, 0);
      return true;
    }
    return false;
  }

  const track = await ensureStandaloneTorchTrack();
  if (!track) return false;
  return setTrackTorch(track, true, brightnessPercent);
}

export async function releaseStandaloneTorch(): Promise<void> {
  try {
    const native = getNativeCameraBridge();
    if (native?.setTorchStrength) {
      native.setTorchStrength(0);
    } else if (native?.setTorch) {
      native.setTorch(false);
    }
  } catch {
    // ignore
  }
  if (standaloneTorchTrack && standaloneTorchTrack.readyState === 'live') {
    await setTrackTorch(standaloneTorchTrack, false, 0);
  }
  if (standaloneTorchStream) {
    for (const t of standaloneTorchStream.getTracks()) {
      t.stop();
    }
  }
  standaloneTorchStream = null;
  standaloneTorchTrack = null;
}

export function estimateVideoBrightness(video: HTMLVideoElement | null | undefined): number {
  if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
    return 128;
  }
  try {
    if (!brightnessCanvas) {
      brightnessCanvas = document.createElement('canvas');
      brightnessCanvas.width = 32;
      brightnessCanvas.height = 24;
    }
    const ctx = brightnessCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return 128;
    ctx.drawImage(video, 0, 0, 32, 24);
    const data = ctx.getImageData(0, 0, 32, 24).data;
    let sum = 0;
    const pixels = data.length / 4;
    for (let i = 0; i < data.length; i += 4) {
      sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    }
    return pixels > 0 ? sum / pixels : 128;
  } catch {
    return 128;
  }
}

export async function applyLiveLensConstraints(
  track: MediaStreamTrack,
  options: {
    lensMode: LensMode;
    zoomLevel: number;
    torchEnabled: boolean;
    resolutionPreset?: CameraResolutionPreset;
    purpose: 'capture' | 'call';
  },
): Promise<{
  hardwareZoomSupported: boolean;
  torchSupported: boolean;
  minZoom: number;
  maxZoom: number;
  appliedZoom: number;
  actualWidth: number;
  actualHeight: number;
}> {
  const caps = (track.getCapabilities?.() ?? {}) as Record<string, unknown>;
  const desired = getDesiredResolution(options.resolutionPreset, options.purpose);

  const wRange = caps.width as { min?: number; max?: number } | undefined;
  const hRange = caps.height as { min?: number; max?: number } | undefined;
  const targetW = wRange?.max ? Math.min(desired.width, wRange.max) : desired.width;
  const targetH = hRange?.max ? Math.min(desired.height, hRange.max) : desired.height;

  const zCaps = caps.zoom as { min?: number; max?: number } | undefined;
  const minZoom = typeof zCaps?.min === 'number' ? zCaps.min : 1.0;
  const maxZoom = typeof zCaps?.max === 'number' ? zCaps.max : 1.0;
  const hasHardwareZoom = Boolean(zCaps && (maxZoom > 1.05 || minZoom < 0.99));

  const requestedZoom =
    options.lensMode === 'wide'
      ? minZoom < 0.99
        ? minZoom
        : 1.0
      : options.zoomLevel;

  const clampedZoom = Math.max(minZoom, Math.min(maxZoom, requestedZoom));

  // Step 1: Apply hardware zoom FIRST (critical on Android Camera2 logical cameras so 0.5x/0.6x engages ultra-wide sensor before sizing!)
  if (hasHardwareZoom) {
    try {
      await track.applyConstraints({
        advanced: [{ zoom: clampedZoom } as MediaTrackConstraintSet],
      });
    } catch {
      try {
        await track.applyConstraints({ zoom: clampedZoom } as MediaTrackConstraints);
      } catch {
        // ignore if zoom step rejected
      }
    }
  }

  // Step 2: Apply resolution (full 4:3 sensor readout in Wide/Macro avoids 16:9 center cropping)
  try {
    if (options.lensMode === 'wide' || options.lensMode === 'macro') {
      const fullW = Math.min(wRange?.max ?? desired.width, desired.width);
      const fullH = Math.min(hRange?.max ?? Math.round((fullW * 3) / 4), Math.round((fullW * 3) / 4));
      await track.applyConstraints({
        width: { ideal: fullW },
        height: { ideal: fullH },
        aspectRatio: { ideal: 4 / 3 },
      });
    } else {
      await track.applyConstraints({
        width: { ideal: targetW },
        height: { ideal: targetH },
      });
    }
  } catch {
    // ignore if hardware locks stream dimensions
  }

  // Step 3: Apply genuine close-focus for Macro (never send focusDistance=0 which means infinity on many Android HALs)
  if (Array.isArray(caps.focusMode)) {
    if (options.lensMode === 'macro') {
      const fdCaps = caps.focusDistance as { min?: number; max?: number; step?: number } | undefined;
      const safeCloseDist =
        typeof fdCaps?.min === 'number'
          ? fdCaps.min >= 0.015
            ? fdCaps.min
            : typeof fdCaps.max === 'number' && fdCaps.max > 0.02
              ? Math.min(fdCaps.max, Math.max(0.05, fdCaps.step ?? 0.05))
              : undefined
          : undefined;

      let macroApplied = false;
      if (caps.focusMode.includes('manual') && safeCloseDist !== undefined) {
        try {
          await track.applyConstraints({
            advanced: [
              {
                focusMode: 'manual',
                focusDistance: safeCloseDist,
              } as MediaTrackConstraintSet,
            ],
          });
          macroApplied = true;
        } catch {
          // fallback to single-shot center POI autofocus below
        }
      }
      if (!macroApplied) {
        const afMode = caps.focusMode.includes('single-shot')
          ? 'single-shot'
          : caps.focusMode.includes('continuous')
            ? 'continuous'
            : undefined;
        try {
          await track.applyConstraints({
            advanced: [
              {
                ...(afMode ? { focusMode: afMode } : {}),
                pointsOfInterest: [{ x: 0.5, y: 0.5 }],
              } as MediaTrackConstraintSet,
            ],
          });
        } catch {
          if (afMode) {
            await track
              .applyConstraints({ advanced: [{ focusMode: afMode } as MediaTrackConstraintSet] })
              .catch(() => {});
          }
        }
      }
    } else if (caps.focusMode.includes('continuous')) {
      try {
        await track.applyConstraints({
          advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet],
        });
      } catch {
        // ignore
      }
    }
  }

  // Step 4: Apply torch independently
  const torchSupported = Boolean(caps.torch || getNativeCameraBridge()?.setTorch);
  if (caps.torch || options.torchEnabled) {
    await setTrackTorch(track, options.torchEnabled);
  }

  const finalSettings = track.getSettings?.() ?? {};
  return {
    hardwareZoomSupported: hasHardwareZoom,
    torchSupported,
    minZoom,
    maxZoom,
    appliedZoom:
      typeof (finalSettings as { zoom?: number }).zoom === 'number'
        ? Number((finalSettings as { zoom?: number }).zoom)
        : clampedZoom,
    actualWidth: finalSettings.width || targetW,
    actualHeight: finalSettings.height || targetH,
  };
}

/**
 * Tap-to-focus at normalized viewport coordinates (0..1, 0..1), with fallback AF re-trigger
 * on WebView/mobile drivers that lack pointsOfInterest support.
 */
export async function focusCameraAtPoint(
  track: MediaStreamTrack | undefined | null,
  normX: number,
  normY: number,
  lensMode: LensMode = 'standard',
): Promise<{ supported: boolean; locked: boolean }> {
  if (!track || track.readyState !== 'live') {
    return { supported: false, locked: false };
  }
  const x = Math.max(0.05, Math.min(0.95, normX));
  const y = Math.max(0.05, Math.min(0.95, normY));
  const caps = (track.getCapabilities?.() ?? {}) as Record<string, unknown>;
  const focusModes = Array.isArray(caps.focusMode) ? (caps.focusMode as string[]) : [];
  const hasPoi = Boolean(caps.pointsOfInterest);

  // 1. Try hardware Point-of-Interest AF (+ exposure metering at tapped point)
  if (hasPoi || focusModes.length > 0) {
    const targetMode = focusModes.includes('single-shot')
      ? 'single-shot'
      : focusModes.includes('continuous')
        ? 'continuous'
        : undefined;
    try {
      await track.applyConstraints({
        advanced: [
          {
            ...(hasPoi ? { pointsOfInterest: [{ x, y }] } : {}),
            ...(targetMode ? { focusMode: targetMode } : {}),
          } as MediaTrackConstraintSet,
        ],
      });
      return { supported: true, locked: true };
    } catch {
      if (hasPoi) {
        try {
          await track.applyConstraints({
            pointsOfInterest: [{ x, y }],
          } as MediaTrackConstraints);
          return { supported: true, locked: true };
        } catch {
          // fall through to AF re-trigger
        }
      }
    }
  }

  // 2. Hardware AF re-trigger cycle (nudge continuous <-> single-shot / macro near-focus)
  if (focusModes.includes('manual') && lensMode === 'macro') {
    const fdCaps = caps.focusDistance as { min?: number; max?: number; step?: number } | undefined;
    const nearDist =
      typeof fdCaps?.min === 'number' && fdCaps.min >= 0.015
        ? fdCaps.min
        : typeof fdCaps?.max === 'number' && fdCaps.max > 0.02
          ? Math.min(fdCaps.max, 0.06)
          : undefined;
    try {
      if (focusModes.includes('continuous')) {
        await track.applyConstraints({
          advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet],
        });
        await new Promise((r) => setTimeout(r, 140));
      }
      await track.applyConstraints({
        advanced: [
          {
            focusMode: 'manual',
            ...(nearDist !== undefined ? { focusDistance: nearDist } : {}),
          } as MediaTrackConstraintSet,
        ],
      });
      return { supported: true, locked: true };
    } catch {
      // fall through
    }
  }

  if (focusModes.includes('single-shot') || focusModes.includes('continuous')) {
    try {
      if (focusModes.includes('single-shot')) {
        await track.applyConstraints({
          advanced: [{ focusMode: 'single-shot' } as MediaTrackConstraintSet],
        });
        return { supported: true, locked: true };
      }
      if (focusModes.includes('manual') && focusModes.includes('continuous')) {
        await track.applyConstraints({
          advanced: [{ focusMode: 'manual' } as MediaTrackConstraintSet],
        });
        await new Promise((r) => setTimeout(r, 90));
        await track.applyConstraints({
          advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet],
        });
        return { supported: true, locked: true };
      }
    } catch {
      // ignore
    }
  }

  return { supported: false, locked: true };
}

export async function acquireHardwareLensStream(options: {
  facing: 'environment' | 'user';
  lensMode: LensMode;
  zoomLevel: number;
  torchEnabled: boolean;
  preferTorch?: boolean;
  resolutionPreset?: CameraResolutionPreset;
  customRearDeviceId?: string;
  purpose: 'capture' | 'call';
  withAudio?: boolean;
}): Promise<AcquiredCameraResult> {
  const desired = getDesiredResolution(options.resolutionPreset, options.purpose);
  let targetDeviceId: string | undefined;
  let rearCameras: MediaDeviceInfo[] = [];

  if (options.facing === 'environment') {
    const resolved = await resolveRearDeviceId(
      options.lensMode,
      options.customRearDeviceId,
      Boolean(options.preferTorch || options.torchEnabled),
    );
    targetDeviceId = resolved.targetDeviceId;
    rearCameras = resolved.rearCameras;
  }

  // Request native 4:3 sensor readout for Wide/Macro so Android HAL never crops to 16:9
  const reqW = options.lensMode === 'wide' || options.lensMode === 'macro' ? Math.min(2560, desired.width) : desired.width;
  const reqH =
    options.lensMode === 'wide' || options.lensMode === 'macro'
      ? Math.round((reqW * 3) / 4)
      : desired.height;

  const baseConstraints: MediaTrackConstraints = targetDeviceId
    ? {
        deviceId: { exact: targetDeviceId },
        width: { ideal: reqW },
        height: { ideal: reqH },
      }
    : {
        facingMode: { ideal: options.facing },
        width: { ideal: reqW },
        height: { ideal: reqH },
      };

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: baseConstraints,
      audio: Boolean(options.withAudio),
    });
  } catch {
    // First fallback MUST KEEP targetDeviceId (with bare native resolution) so physical Wide/Macro sensor opens instead of dropping back to camera 0!
    if (targetDeviceId) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { deviceId: { exact: targetDeviceId } },
          audio: Boolean(options.withAudio),
        });
      } catch {
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: { deviceId: { exact: targetDeviceId } },
            audio: false,
          });
        } catch {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: options.facing },
              width: { ideal: Math.min(1280, desired.width) },
              height: { ideal: Math.min(720, desired.height) },
            },
            audio: false,
          });
        }
      }
    } else {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: options.facing },
            width: { ideal: Math.min(1920, desired.width) },
            height: { ideal: Math.min(1080, desired.height) },
          },
          audio: Boolean(options.withAudio),
        });
      } catch {
        // Fallback without audio if mic is already locked by VoIP stream during video capture
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: options.facing },
            width: { ideal: Math.min(1280, desired.width) },
            height: { ideal: Math.min(720, desired.height) },
          },
          audio: false,
        });
      }
    }
  }

  if (options.facing === 'environment') {
    rearCameras = await listRearCameras();
  }

  const track = stream.getVideoTracks()[0];
  let liveInfo = {
    hardwareZoomSupported: false,
    torchSupported: false,
    minZoom: 1,
    maxZoom: 1,
    appliedZoom: 1,
    actualWidth: desired.width,
    actualHeight: desired.height,
  };

  if (track) {
    liveInfo = await applyLiveLensConstraints(track, {
      lensMode: options.lensMode,
      zoomLevel: options.zoomLevel,
      torchEnabled: options.torchEnabled,
      resolutionPreset: options.resolutionPreset,
      purpose: options.purpose,
    });
  }

  const settings = track?.getSettings?.() ?? {};
  const activeDeviceId = settings.deviceId || targetDeviceId || '';
  const activeLabel = track?.label || rearCameras.find((c) => c.deviceId === activeDeviceId)?.label || '';

  return {
    stream,
    actualWidth: liveInfo.actualWidth || settings.width || desired.width,
    actualHeight: liveInfo.actualHeight || settings.height || desired.height,
    activeDeviceId,
    activeLabel,
    hardwareZoomSupported: liveInfo.hardwareZoomSupported,
    torchSupported: liveInfo.torchSupported,
    minZoom: liveInfo.minZoom,
    maxZoom: liveInfo.maxZoom,
    appliedZoom: liveInfo.appliedZoom,
    rearCameras,
  };
}
