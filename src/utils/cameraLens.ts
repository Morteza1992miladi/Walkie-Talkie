import type { CameraResolutionPreset, LensMode } from '../types/intercom';

export interface NativeCameraInfo {
  id: string;
  focalLength: number;
  minFocusDistance: number;
  maxWidth: number;
  maxHeight: number;
  minZoom: number;
  maxZoom: number;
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
}

export interface AcquiredCameraResult {
  stream: MediaStream;
  actualWidth: number;
  actualHeight: number;
  activeDeviceId: string;
  activeLabel: string;
  hardwareZoomSupported: boolean;
  minZoom: number;
  maxZoom: number;
  appliedZoom: number;
  rearCameras: MediaDeviceInfo[];
}

const probeCache = new Map<string, CameraHardwareProfile>();

function getNativeCameraMap(): NativeCameraLensMap | null {
  try {
    const native = (
      window as unknown as {
        WaveLinkNative?: { getCameraLensMap?: () => string };
      }
    ).WaveLinkNative;
    const raw = native?.getCameraLensMap?.();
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
  // Android Chromium labels rear sensors as "camera2 0, facing back", "camera2 2, facing back", etc.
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
): Promise<{ targetDeviceId?: string; rearCameras: MediaDeviceInfo[] }> {
  const rearCameras = await listRearCameras();
  if (customRearDeviceId && rearCameras.some((d) => d.deviceId === customRearDeviceId)) {
    return { targetDeviceId: customRearDeviceId, rearCameras };
  }

  // 1. Check explicit descriptive browser labels first
  if (lensMode === 'wide') {
    const labeledWide = rearCameras.find((d) => /ultra|wide|0\.5|0\.6/i.test(d.label));
    if (labeledWide) return { targetDeviceId: labeledWide.deviceId, rearCameras };
  }
  if (lensMode === 'macro') {
    const labeledMacro = rearCameras.find((d) => /macro|close/i.test(d.label));
    if (labeledMacro) return { targetDeviceId: labeledMacro.deviceId, rearCameras };
  }

  // 2. Check exact Android Camera2 hardware map via WaveLinkNative
  const nativeMap = getNativeCameraMap();
  if (nativeMap && rearCameras.length > 0) {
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
        if (lensMode === 'wide') {
          const minZoomCam = profiles.find((p) => p.minZoom < 0.95);
          if (minZoomCam) return { targetDeviceId: minZoomCam.deviceId, rearCameras };
          return { targetDeviceId: profiles[1].deviceId, rearCameras };
        }
        if (lensMode === 'macro') {
          const dedicatedMacro = profiles.find(
            (p, i) => i > 0 && p.maxWidth <= 2560 && p.maxHeight <= 1920,
          );
          if (dedicatedMacro) return { targetDeviceId: dedicatedMacro.deviceId, rearCameras };
          const manualCam = profiles.find((p) => p.supportsManualFocus && p.minFocusDistance <= 0.15);
          if (manualCam) return { targetDeviceId: manualCam.deviceId, rearCameras };
          if (profiles.length >= 3) {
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

  // Step 1: Apply target resolution independently
  try {
    await track.applyConstraints({
      width: { ideal: targetW },
      height: { ideal: targetH },
    });
  } catch {
    // ignore if hardware locks stream dimensions
  }

  // Step 2: Apply hardware zoom independently (enables 0.5x/0.6x Wide on logical multi-cam)
  if (hasHardwareZoom) {
    try {
      await track.applyConstraints({
        advanced: [{ zoom: clampedZoom } as MediaTrackConstraintSet],
      });
    } catch {
      // ignore if zoom step rejected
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
  if (caps.torch) {
    try {
      await track.applyConstraints({
        advanced: [{ torch: options.torchEnabled } as MediaTrackConstraintSet],
      });
    } catch {
      // ignore
    }
  }

  const finalSettings = track.getSettings?.() ?? {};
  return {
    hardwareZoomSupported: hasHardwareZoom,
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
  resolutionPreset?: CameraResolutionPreset;
  customRearDeviceId?: string;
  purpose: 'capture' | 'call';
  withAudio?: boolean;
}): Promise<AcquiredCameraResult> {
  const desired = getDesiredResolution(options.resolutionPreset, options.purpose);
  let targetDeviceId: string | undefined;
  let rearCameras: MediaDeviceInfo[] = [];

  if (options.facing === 'environment') {
    const resolved = await resolveRearDeviceId(options.lensMode, options.customRearDeviceId);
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
    stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: options.facing },
        width: { ideal: Math.min(1920, desired.width) },
        height: { ideal: Math.min(1080, desired.height) },
      },
      audio: Boolean(options.withAudio),
    });
  }

  // Re-enumerate after permission grant so labels ("camera2 X") are populated
  if (options.facing === 'environment') {
    rearCameras = await listRearCameras();
  }

  const track = stream.getVideoTracks()[0];
  let liveInfo = {
    hardwareZoomSupported: false,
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
    minZoom: liveInfo.minZoom,
    maxZoom: liveInfo.maxZoom,
    appliedZoom: liveInfo.appliedZoom,
    rearCameras,
  };
}
