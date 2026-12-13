/**
 * Test-only image bytes: headers that state a type and a size, with no picture behind them. Enough
 * for the rules that read a file's first bytes; nothing here is decoded.
 */
import type { VaultLookImage } from '@/modules/gerovault/look/lookRules';

const text = (s: string): number[] => [...s].map(c => c.charCodeAt(0));
const le = (value: number, bytes: number): number[] => Array.from({ length: bytes }, (_, i) => Math.floor(value / 2 ** (8 * i)) & 0xff);
const be = (value: number, bytes: number): number[] => le(value, bytes).reverse();

function riff(chunk: number[], total: number): Uint8Array {
  const length = Math.max(total, 12 + chunk.length);
  const bytes = new Uint8Array(length);
  bytes.set([...text('RIFF'), ...le(length - 8, 4), ...text('WEBP'), ...chunk]);
  return bytes;
}

/** An extended-format WebP header of the given canvas size, padded to `total` bytes. */
export function webpBytes(width: number, height: number, total = 64, options: { animated?: boolean } = {}): Uint8Array {
  return riff([...text('VP8X'), ...le(10, 4), options.animated ? 0x02 : 0, 0, 0, 0, ...le(width - 1, 3), ...le(height - 1, 3)], total);
}

/** A lossy WebP header (a VP8 key frame). */
export function lossyWebpBytes(width: number, height: number, total = 64): Uint8Array {
  return riff([...text('VP8 '), ...le(10, 4), 0, 0, 0, 0x9d, 0x01, 0x2a, ...le(width, 2), ...le(height, 2)], total);
}

/** A lossless WebP header. */
export function losslessWebpBytes(width: number, height: number, total = 64): Uint8Array {
  return riff([...text('VP8L'), ...le(5, 4), 0x2f, ...le((width - 1) + (height - 1) * 0x4000, 4)], total);
}

export function pngBytes(width: number, height: number): Uint8Array {
  return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...be(13, 4), ...text('IHDR'), ...be(width, 4), ...be(height, 4), 8, 6, 0, 0, 0]);
}

/** A JPEG that states its size in a baseline frame header after an APP0 segment. */
export function jpegBytes(width: number, height: number): Uint8Array {
  return new Uint8Array([
    0xff, 0xd8,
    0xff, 0xe0, ...be(16, 2), ...text('JFIF'), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0,
    0xff, 0xc0, ...be(17, 2), 8, ...be(height, 2), ...be(width, 2), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1,
    0xff, 0xd9,
  ]);
}

export const picture = (total = 64): VaultLookImage => ({ type: 'image/webp', width: 256, height: 256, bytes: webpBytes(256, 256, total) });
export const bannerImage = (total = 64): VaultLookImage => ({ type: 'image/webp', width: 1200, height: 400, bytes: webpBytes(1200, 400, total) });
