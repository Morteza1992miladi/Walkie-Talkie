export async function compressVideoFrameToDataUrl(
  video: HTMLVideoElement,
  maxDimension = 1920,
  quality = 0.9,
  digitalZoom = 1,
): Promise<string> {
  const vw = video.videoWidth || 1280;
  const vh = video.videoHeight || 720;
  const zoom = Math.max(1, Math.min(6, digitalZoom));
  const cropW = vw / zoom;
  const cropH = vh / zoom;
  const sx = (vw - cropW) / 2;
  const sy = (vh - cropH) / 2;

  const scale = Math.min(1, maxDimension / Math.max(vw, vh));
  const targetW = Math.max(1, Math.round(vw * scale));
  const targetH = Math.max(1, Math.round(vh * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D unavailable');
  ctx.drawImage(video, sx, sy, cropW, cropH, 0, 0, targetW, targetH);

  return canvas.toDataURL('image/jpeg', quality);
}

export async function compressFileToDataUrl(
  file: File,
  maxDimension = 1920,
  quality = 0.9,
): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
  const targetW = Math.max(1, Math.round(bitmap.width * scale));
  const targetH = Math.max(1, Math.round(bitmap.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D unavailable');
  ctx.drawImage(bitmap, 0, 0, targetW, targetH);
  bitmap.close();

  return canvas.toDataURL('image/jpeg', quality);
}

export async function compressAvatarToDataUrl(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const size = 240;
  const minSide = Math.min(bitmap.width, bitmap.height);
  const sx = Math.floor((bitmap.width - minSide) / 2);
  const sy = Math.floor((bitmap.height - minSide) / 2);

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D unavailable');
  ctx.drawImage(bitmap, sx, sy, minSide, minSide, 0, 0, size, size);
  bitmap.close();

  return canvas.toDataURL('image/jpeg', 0.84);
}

export function fileToDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('FILE_READ_ERROR'));
    reader.readAsDataURL(file);
  });
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunk = 0x8000;
  let result = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    result += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(result);
}

export function base64ToUint8Array(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export async function downloadMediaDataUrl(
  mediaUrl: string,
  baseName: string,
  preferredFileName?: string,
): Promise<void> {
  let mime = 'application/octet-stream';
  let dataUrlToSave = mediaUrl;

  if (mediaUrl.startsWith('blob:')) {
    const res = await fetch(mediaUrl);
    const blob = await res.blob();
    mime = blob.type || 'video/mp4';
    dataUrlToSave = await fileToDataUrl(blob);
  } else {
    const mimeMatch = mediaUrl.match(/^data:([^;]+);/);
    mime = mimeMatch?.[1] || 'application/octet-stream';
  }

  const ext = mime.includes('png')
    ? 'png'
    : mime.includes('webp')
      ? 'webp'
      : mime.includes('mp4')
        ? 'mp4'
        : mime.includes('quicktime')
          ? 'mov'
          : mime.includes('webm')
            ? 'webm'
            : mime.includes('video')
              ? 'mp4'
              : 'jpg';
  const rawName = preferredFileName || `${baseName}.${ext}`;
  const cleanedName = rawName.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim();
  const fileName = !cleanedName || cleanedName === '.' || cleanedName === '..' ? `wavelink-${Date.now()}.${ext}` : cleanedName;

  // Use native Android MediaStore bridge when running inside WaveLink APK
  const nativeBridge = (
    window as unknown as {
      WaveLinkNative?: { saveToDownloads?: (dataUrl: string, fileName: string) => boolean };
    }
  ).WaveLinkNative;

  if (nativeBridge?.saveToDownloads && dataUrlToSave.length < 18 * 1024 * 1024) {
    try {
      const ok = nativeBridge.saveToDownloads(dataUrlToSave, fileName);
      if (ok) return;
    } catch {
      // Fallback to browser Blob download
    }
  }

  const response = await fetch(mediaUrl);
  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = fileName;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
}
