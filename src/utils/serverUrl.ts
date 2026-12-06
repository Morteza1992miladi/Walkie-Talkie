const STORAGE_KEY = 'wavelink_server_url';

export function getCustomServerUrl(): string {
  try {
    return localStorage.getItem(STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function setCustomServerUrl(url: string): void {
  try {
    const cleaned = url.trim().replace(/\/+$/, '');
    if (!cleaned) {
      localStorage.removeItem(STORAGE_KEY);
    } else {
      localStorage.setItem(STORAGE_KEY, cleaned);
    }
  } catch {
    // Ignore storage restriction
  }
}

export function resolveApiUrl(path: string): string {
  const custom = getCustomServerUrl();
  if (!custom) return path;
  return `${custom}${path}`;
}

export function resolveWsUrl(pathWithQuery: string): string {
  const custom = getCustomServerUrl();
  if (custom) {
    try {
      const parsed = new URL(custom);
      const wsProto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${wsProto}//${parsed.host}${pathWithQuery}`;
    } catch {
      // Fallback to current host
    }
  }
  const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${wsProto}//${window.location.host}${pathWithQuery}`;
}
