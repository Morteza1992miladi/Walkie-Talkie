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

function getNativeCameraBridge() {
  return (
    window as unknown as {
      WaveLinkNative?: {
        getCameraLensMap?: () => string;
        setTorch?: (enabled: boolean) => boolean;
      };
    }
  ).WaveLinkNative;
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
    // If flash/torch is requested, check whether logical primary camera supports 0.6x-10x optical zoom WITH torch!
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
          return { targetDeviceId: profiles[1].deviceId, rearCameras };
        }
        if (lensMode === 'macro') {
          const dedicatedMacro = profiles.find(
            (p, i) => i > 0 && p.maxWidth <= 2560 && p.maxHeight <= 1920 && (!preferTorch || p.supportsTorch),
          );
          if (dedicatedMacro) return { targetDeviceId: dedicatedMacro.deviceId, rearCameras };
          const manualCam = profiles.find(
            (p) => p.supportsManualFocus && p.minFocusDistance <= 0.15 && (!preferTorch || p.supportsTorch),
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
): Promise<boolean> {
  if (track && track.readyState === 'live') {
    const caps = (track.getCapabilities?.() ?? {}) as Record<string, unknown>;
    if (caps.torch) {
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
      : options.lensMode === 'macro'
        ? Math.max(2.2, options.zoomLevel)
        : options.zoomLevel;

  const clampedZoom = Math.max(minZoom, Math.min(maxZoom, requestedZoom));

  // Step 1: Apply resolution (and full 4:3 readout in Wide when sensor doesn't expose <1x optical zoom)
  try {
    if (options.lensMode === 'wide' && minZoom >= 0.99) {
      const wideW = Math.min(wRange?.max ?? 2560, desired.width);
      const wideH = Math.min(hRange?.max ?? 1920, Math.round((wideW * 3) / 4));
      await track.applyConstraints({
        width: { ideal: wideW },
        height: { ideal: wideH },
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

  // Step 2: Apply hardware zoom using both advanced[] and top-level forms for Android WebView compatibility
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

  // Step 3: Apply manual closest focus for Macro independently
  if (Array.isArray(caps.focusMode)) {
    if (options.lensMode === 'macro' && caps.focusMode.includes('manual')) {
      const fdCaps = caps.focusDistance as { min?: number } | undefined;
      try {
        await track.applyConstraints({
          advanced: [
            {
              focusMode: 'manual',
              ...(typeof fdCaps?.min === 'number' ? { focusDistance: fdCaps.min } : {}),
            } as MediaTrackConstraintSet,
          ],
        });
      } catch {
        try {
          await track.applyConstraints({
            advanced: [{ focusMode: 'manual' } as MediaTrackConstraintSet],
          });
        } catch {
          // ignore unsupported focus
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

  const baseConstraints: MediaTrackConstraints = targetDeviceId
    ? {
        deviceId: { exact: targetDeviceId },
        width: { ideal: desired.width },
        height: { ideal: desired.height },
      }
    : {
        facingMode: { ideal: options.facing },
        width: { ideal: desired.width },
        height: { ideal: desired.height },
      };

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: baseConstraints,
      audio: Boolean(options.withAudio),
    });
  } catch {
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
