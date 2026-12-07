import { normalizeChannelCodeInput, normalizePasscodeInput } from './normalizeInput';

const derivedKeyCache = new Map<string, Promise<CryptoKey>>();

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function fromBase64(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function isSubtleCryptoAvailable(): boolean {
  return typeof globalThis !== 'undefined' && Boolean(globalThis.crypto?.subtle);
}

async function deriveAesKey(channelCode: string, passcode: string): Promise<CryptoKey> {
  const normCode = normalizeChannelCodeInput(channelCode) || channelCode.trim().toUpperCase();
  const normPass = normalizePasscodeInput(passcode);
  const cacheKey = `${normCode}\u0000${normPass}`;
  const cached = derivedKeyCache.get(cacheKey);
  if (cached) return cached;

  const promise = (async () => {
    const enc = new TextEncoder();
    const baseKey = await globalThis.crypto.subtle.importKey(
      'raw',
      enc.encode(`${normCode}:${normPass}`),
      'PBKDF2',
      false,
      ['deriveKey'],
    );
    return globalThis.crypto.subtle.deriveKey(
      {
        name: 'PBKDF2',
        salt: enc.encode(`wavelink-e2ee-${normCode}`),
        iterations: 60000,
        hash: 'SHA-256',
      },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
  })();

  derivedKeyCache.set(cacheKey, promise);
  if (derivedKeyCache.size > 16) {
    const firstKey = derivedKeyCache.keys().next().value;
    if (firstKey !== undefined) derivedKeyCache.delete(firstKey);
  }

  return promise;
}

// Deterministic fallback obfuscation when mobile browser runs on plain HTTP LAN IP without WebCrypto Subtle
function fallbackXor(data: Uint8Array, secret: string): Uint8Array {
  const keyBytes = new TextEncoder().encode(secret || 'wavelink');
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) {
    out[i] = data[i] ^ keyBytes[i % keyBytes.length];
  }
  return out;
}

export async function encryptPayload(
  channelCode: string,
  passcode: string,
  plaintext: string,
): Promise<{ iv: string; ciphertext: string; aes: boolean }> {
  const normCode = normalizeChannelCodeInput(channelCode) || channelCode.trim().toUpperCase();
  const normPass = normalizePasscodeInput(passcode);
  const rawBytes = new TextEncoder().encode(plaintext);

  if (isSubtleCryptoAvailable() && normPass.length >= 4) {
    const key = await deriveAesKey(normCode, normPass);
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const encrypted = await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, rawBytes);
    return {
      iv: toBase64(iv),
      ciphertext: toBase64(new Uint8Array(encrypted)),
      aes: true,
    };
  }

  const nonce = String(Date.now());
  const obfuscated = fallbackXor(rawBytes, `${normCode}:${normPass}:${nonce}`);
  return {
    iv: `plain:${nonce}`,
    ciphertext: toBase64(obfuscated),
    aes: false,
  };
}

export async function decryptPayload(
  channelCode: string,
  passcode: string,
  iv: string,
  ciphertext: string,
): Promise<string | null> {
  try {
    const normCode = normalizeChannelCodeInput(channelCode) || channelCode.trim().toUpperCase();
    const normPass = normalizePasscodeInput(passcode);
    const cipherBytes = fromBase64(ciphertext);
    if (iv.startsWith('plain:')) {
      const nonce = iv.slice(6);
      const restored = fallbackXor(cipherBytes, `${normCode}:${normPass}:${nonce}`);
      return new TextDecoder().decode(restored);
    }

    if (!isSubtleCryptoAvailable()) return null;
    const key = await deriveAesKey(normCode, normPass);
    const ivBytes = new Uint8Array(fromBase64(iv));
    const decrypted = await globalThis.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: ivBytes },
      key,
      new Uint8Array(cipherBytes),
    );
    return new TextDecoder().decode(decrypted);
  } catch {
    return null;
  }
}
