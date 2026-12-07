/**
 * Converts Persian (۰-۹) and Arabic-Indic (٠-٩) digits to ASCII (0-9)
 * so users on Persian/Arabic mobile keyboards derive identical channel topics & AES keys.
 */
export function normalizeAsciiDigits(input: string): string {
  return input
    .replace(/[\u06F0-\u06F9]/g, (ch) => String(ch.charCodeAt(0) - 0x06f0))
    .replace(/[\u0660-\u0669]/g, (ch) => String(ch.charCodeAt(0) - 0x0660));
}

export function normalizeChannelCodeInput(raw: string): string {
  return normalizeAsciiDigits(raw)
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 32);
}

export function normalizePasscodeInput(raw: string): string {
  return normalizeAsciiDigits(raw).trim();
}
