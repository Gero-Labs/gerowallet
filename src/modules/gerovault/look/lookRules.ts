/**
 * A vault's look (its picture, banner and description): the rules both sides hold it to. The page
 * makes a look (`lookImage.ts`, the Customize dialog) and the vault store checks it again on write
 * (`readVaultLook`), so a screen never has to trust a stored row.
 *
 * A look is local to this device, like the vault's name: never in the signed manifest, never in
 * the recovery package, never sent anywhere. It is a label, never proof of which vault this is.
 *
 * Pure: no DOM and no canvas, because the vault store (which the background worker also loads)
 * imports it.
 */
import { withoutRefusedCharacters } from '@/shared/gerovault';

/** The banner presets, in the order the dialog offers them. Graphite is the default look's. */
export const VAULT_BANNER_PRESETS = ['lagoon', 'deepsea', 'aurora', 'ember', 'slate', 'graphite'] as const;
export type VaultBannerPreset = (typeof VAULT_BANNER_PRESETS)[number];
export const DEFAULT_BANNER_PRESET: VaultBannerPreset = 'graphite';

/** An image as stored: WebP only, re-encoded on this device, of exactly the size its slot takes. */
export interface VaultLookImage {
  readonly type: 'image/webp';
  readonly width: number;
  readonly height: number;
  readonly bytes: Uint8Array;
}

export type VaultLookBanner = { readonly preset: VaultBannerPreset } | { readonly image: VaultLookImage };

export interface VaultLook {
  readonly banner?: VaultLookBanner;
  readonly picture?: VaultLookImage;
  /** Plain text, at most `MAX_DESCRIPTION` UTF-16 units, as `writeDescription` leaves it. */
  readonly description?: string;
}

export type LookImageKind = 'picture' | 'banner';

export interface LookImageSpec {
  readonly width: number;
  readonly height: number;
  readonly maxBytes: number;
}

export const LOOK_IMAGE_SPECS: Readonly<Record<LookImageKind, LookImageSpec>> = Object.freeze({
  picture: Object.freeze({ width: 256, height: 256, maxBytes: 64 * 1024 }),
  banner: Object.freeze({ width: 1200, height: 400, maxBytes: 256 * 1024 }),
});

export const MAX_DESCRIPTION = 160;

/** A look that breaks a rule. The message names the rule, for the store's own error. */
export class VaultLookError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VaultLookError';
  }
}

function refuse(message: string): never {
  throw new VaultLookError(message);
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/**
 * The description to store for what was typed: NFC, every run of white space (line breaks
 * included) one space, without the characters a label refuses (control, format, bidirectional
 * overrides, fillers), trimmed. Empty means "no description". Throws when it is not text or is
 * longer than `MAX_DESCRIPTION`.
 */
export function writeDescription(value: unknown): string {
  if (typeof value !== 'string' || LONE_SURROGATE.test(value)) refuse('A description is well-formed text');
  const text = withoutRefusedCharacters(value.normalize('NFC').replace(/\s+/gu, ' ')).replace(/ {2,}/g, ' ').trim();
  if (text.length > MAX_DESCRIPTION) refuse(`A description is at most ${MAX_DESCRIPTION} characters`);
  return text;
}

// -------------------------------------------------------------------------------------------------
// WebP

const ascii = (bytes: Uint8Array, at: number, text: string): boolean => {
  if (bytes.length < at + text.length) return false;
  for (let i = 0; i < text.length; i++) if (bytes[at + i] !== text.charCodeAt(i)) return false;
  return true;
};
const u16 = (b: Uint8Array, at: number): number => b[at] | (b[at + 1] << 8);
const u24 = (b: Uint8Array, at: number): number => b[at] | (b[at + 1] << 8) | (b[at + 2] << 16);
const u32 = (b: Uint8Array, at: number): number => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16)) + b[at + 3] * 0x1000000;

/** Whether the bytes start as a WebP file: `RIFF`, four bytes of size, `WEBP`. */
export function isWebp(bytes: Uint8Array): boolean {
  return ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WEBP');
}

export interface WebpInfo {
  readonly width: number;
  readonly height: number;
  readonly animated: boolean;
}

/**
 * The size a WebP file states in its first chunk (lossy `VP8 `, lossless `VP8L` or extended
 * `VP8X`), or undefined when the bytes are not a WebP file this reads.
 */
export function webpInfo(bytes: Uint8Array): WebpInfo | undefined {
  if (!isWebp(bytes) || bytes.length < 30) return undefined;
  if (ascii(bytes, 12, 'VP8 ')) {
    // A key frame: three bytes of frame tag, the start code 9d 01 2a, then 14 bits of each side.
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return undefined;
    return { width: u16(bytes, 26) & 0x3fff, height: u16(bytes, 28) & 0x3fff, animated: false };
  }
  if (ascii(bytes, 12, 'VP8L')) {
    if (bytes[20] !== 0x2f) return undefined;
    const bits = u32(bytes, 21);
    return { width: (bits & 0x3fff) + 1, height: (Math.floor(bits / 0x4000) & 0x3fff) + 1, animated: false };
  }
  if (ascii(bytes, 12, 'VP8X')) {
    return { width: u24(bytes, 24) + 1, height: u24(bytes, 27) + 1, animated: (bytes[20] & 0x02) !== 0 };
  }
  return undefined;
}

function isBytes(value: unknown): value is Uint8Array {
  return ArrayBuffer.isView(value) && Object.prototype.toString.call(value) === '[object Uint8Array]';
}

/** The image as the store keeps it (its own copy of the bytes). Throws a `VaultLookError`. */
export function readLookImage(value: unknown, kind: LookImageKind): VaultLookImage {
  const spec = LOOK_IMAGE_SPECS[kind];
  const image = value as Partial<VaultLookImage> | null | undefined;
  if (!image || typeof image !== 'object' || Object.keys(image).some(k => !['type', 'width', 'height', 'bytes'].includes(k))) {
    refuse(`A ${kind} is a WebP image with its size`);
  }
  const { bytes } = image;
  if (image.type !== 'image/webp' || !isBytes(bytes)) refuse(`A ${kind} is a WebP image`);
  if (bytes.length > spec.maxBytes) refuse(`A ${kind} is at most ${spec.maxBytes / 1024} KB`);
  const info = webpInfo(bytes);
  // The file must end where its RIFF header says, so nothing rides along after the image.
  if (!info || u32(bytes, 4) + 8 !== bytes.length) refuse(`A ${kind} is a WebP image`);
  if (info.animated) refuse(`A ${kind} is a still image`);
  if (info.width !== spec.width || info.height !== spec.height || image.width !== spec.width || image.height !== spec.height) {
    refuse(`A ${kind} is exactly ${spec.width} by ${spec.height} pixels`);
  }
  return { type: 'image/webp', width: spec.width, height: spec.height, bytes: bytes.slice() };
}

function readBanner(value: unknown): VaultLookBanner {
  const banner = value as { preset?: unknown; image?: unknown } | null | undefined;
  if (!banner || typeof banner !== 'object') refuse('A banner is a preset or an image');
  const keys = Object.keys(banner);
  if (keys.length === 1 && keys[0] === 'preset') {
    if (!(VAULT_BANNER_PRESETS as readonly unknown[]).includes(banner.preset)) refuse('A banner preset is one of the six');
    return { preset: banner.preset as VaultBannerPreset };
  }
  if (keys.length === 1 && keys[0] === 'image') return { image: readLookImage(banner.image, 'banner') };
  return refuse('A banner is a preset or an image');
}

/**
 * The look as the store keeps it, or undefined for one that says nothing (the default look).
 * Throws a `VaultLookError` naming the rule a field breaks.
 */
export function readVaultLook(value: unknown): VaultLook | undefined {
  const look = value as { banner?: unknown; picture?: unknown; description?: unknown } | null | undefined;
  if (!look || typeof look !== 'object' || Object.keys(look).some(k => !['banner', 'picture', 'description'].includes(k))) {
    refuse('A look is a banner, a picture and a description');
  }
  const banner = look.banner === undefined ? undefined : readBanner(look.banner);
  const picture = look.picture === undefined ? undefined : readLookImage(look.picture, 'picture');
  let description: string | undefined;
  if (look.description !== undefined) {
    // Stored only in the form the writer leaves, so every reader sees the same text.
    if (typeof look.description !== 'string' || look.description.length === 0 || writeDescription(look.description) !== look.description) {
      refuse('A description is plain text without control or format characters');
    }
    description = look.description;
  }
  if (banner === undefined && picture === undefined && description === undefined) return undefined;
  return {
    ...(banner !== undefined ? { banner } : {}),
    ...(picture !== undefined ? { picture } : {}),
    ...(description !== undefined ? { description } : {}),
  };
}

// -------------------------------------------------------------------------------------------------
// What a screen shows

/** The preset behind the vault: its own, Slate under an uploaded image (the avatar's tint), or the default. */
export function bannerPresetOf(look: VaultLook | undefined): VaultBannerPreset {
  const banner = look?.banner;
  if (!banner) return DEFAULT_BANNER_PRESET;
  return 'preset' in banner ? banner.preset : 'slate';
}

export function bannerImageOf(look: VaultLook | undefined): VaultLookImage | undefined {
  const banner = look?.banner;
  return banner && 'image' in banner ? banner.image : undefined;
}

/** Up to two initials of a vault's name (the first letter or digit of its first two words), or ''. */
export function initialsOf(name: unknown): string {
  if (typeof name !== 'string') return '';
  const firsts = name.split(/\s+/u).map(word => word.match(/[\p{L}\p{N}]/u)?.[0] ?? '').filter(Boolean);
  return firsts.slice(0, 2).join('').toLocaleUpperCase();
}
