/**
 * From a file the user chose to an image a vault's look may keep (`lookRules.ts`).
 *
 * Nothing of the file itself is stored. It is accepted by its first bytes (PNG, JPEG or WebP;
 * never by its name or the type the browser reports), decoded by the browser, drawn to a canvas,
 * cropped as the user framed it, resized to the slot's exact size and encoded again as WebP. The
 * stored bytes are therefore pixels this page drew: no EXIF, no location, no embedded profile or
 * script, and never an SVG, a GIF or anything else that is more than a still picture.
 */
import { LOOK_IMAGE_SPECS, isWebp, webpInfo, type LookImageKind, type VaultLookImage } from './lookRules';

/** The largest file read at all. */
export const MAX_SOURCE_BYTES = 10 * 1024 * 1024;
/** The largest picture decoded: a small file can state an enormous canvas. */
export const MAX_SOURCE_SIDE = 16384;
export const MAX_SOURCE_PIXELS = 50_000_000;

export type LookImageErrorCode =
  /** The file is over `MAX_SOURCE_BYTES`. */
  | 'TOO_LARGE'
  /** Not a PNG, JPEG or WebP file by its bytes (SVG, GIF, HEIC and the rest), or an animation. */
  | 'UNSUPPORTED'
  /** Its pixel size is over the limits, or cannot be read from its header. */
  | 'DIMENSIONS'
  /** The browser could not decode it. */
  | 'DECODE_FAILED'
  /** It could not be encoded as WebP under the slot's size cap. */
  | 'ENCODE_FAILED';

export class LookImageError extends Error {
  readonly code: LookImageErrorCode;

  constructor(code: LookImageErrorCode, message: string) {
    super(message);
    this.name = 'LookImageError';
    this.code = code;
  }
}

export type SourceImageType = 'image/png' | 'image/jpeg' | 'image/webp';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** The type the first bytes say, or undefined for anything but PNG, JPEG and WebP. */
export function sniffImageType(bytes: Uint8Array): SourceImageType | undefined {
  if (bytes.length >= 8 && PNG_SIGNATURE.every((b, i) => bytes[i] === b)) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (isWebp(bytes)) return 'image/webp';
  return undefined;
}

export interface PixelSize {
  readonly width: number;
  readonly height: number;
}

const u16be = (b: Uint8Array, at: number): number => (b[at] << 8) | b[at + 1];
const u32be = (b: Uint8Array, at: number): number => b[at] * 0x1000000 + ((b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]);

function jpegSize(bytes: Uint8Array): PixelSize | undefined {
  let at = 2;
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xff) return undefined;
    const marker = bytes[at + 1];
    // Fill bytes before a marker.
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    // Markers without a length: restart markers, start and temporary.
    if ((marker >= 0xd0 && marker <= 0xd8) || marker === 0x01) {
      at += 2;
      continue;
    }
    // A start of frame (every SOFn but the tables DHT c4, JPG c8 and DAC cc): height, then width.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: u16be(bytes, at + 5), width: u16be(bytes, at + 7) };
    }
    // End of image or start of scan before any frame: no size.
    if (marker === 0xd9 || marker === 0xda) return undefined;
    at += 2 + u16be(bytes, at + 2);
  }
  return undefined;
}

/** The pixel size the file's header states, read without decoding it. */
export function sourcePixelSize(bytes: Uint8Array, type: SourceImageType): PixelSize | undefined {
  if (type === 'image/png') {
    // The first chunk is IHDR: width and height, four bytes each.
    if (bytes.length < 24 || bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) return undefined;
    return { width: u32be(bytes, 16), height: u32be(bytes, 20) };
  }
  if (type === 'image/jpeg') return jpegSize(bytes);
  const info = webpInfo(bytes);
  return info ? { width: info.width, height: info.height } : undefined;
}

/**
 * Checks a chosen file by its bytes and answers its type and the size it states. Throws a
 * `LookImageError` for anything this does not take.
 */
export function checkSourceBytes(bytes: Uint8Array): { type: SourceImageType } & PixelSize {
  if (bytes.length > MAX_SOURCE_BYTES) throw new LookImageError('TOO_LARGE', 'The file is over 10 MB');
  const type = sniffImageType(bytes);
  if (!type) throw new LookImageError('UNSUPPORTED', 'The file is not a PNG, JPEG or WebP image');
  if (type === 'image/webp' && webpInfo(bytes)?.animated) throw new LookImageError('UNSUPPORTED', 'An animation is not a picture');
  const size = sourcePixelSize(bytes, type);
  if (!size || size.width < 1 || size.height < 1) throw new LookImageError('DIMENSIONS', 'The image does not state its size');
  if (size.width > MAX_SOURCE_SIDE || size.height > MAX_SOURCE_SIDE || size.width * size.height > MAX_SOURCE_PIXELS) {
    throw new LookImageError('DIMENSIONS', 'The image is too large to open');
  }
  return { type, ...size };
}

/** A decoded picture the user is framing. `close()` frees it. */
export interface LookSource extends PixelSize {
  readonly bitmap: ImageBitmap;
  close(): void;
}

/** Reads, checks and decodes a chosen file. Throws a `LookImageError`. */
export async function loadLookSource(file: Blob): Promise<LookSource> {
  // Refused by size before a byte is read.
  if (file.size > MAX_SOURCE_BYTES) throw new LookImageError('TOO_LARGE', 'The file is over 10 MB');
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    throw new LookImageError('DECODE_FAILED', 'The file could not be read');
  }
  const { type } = checkSourceBytes(bytes);
  let bitmap: ImageBitmap;
  try {
    // Decoded under the type its bytes say, whatever the file was called.
    bitmap = await createImageBitmap(new Blob([bytes as BlobPart], { type }));
  } catch {
    throw new LookImageError('DECODE_FAILED', 'The image could not be decoded');
  }
  if (bitmap.width < 1 || bitmap.height < 1) {
    bitmap.close();
    throw new LookImageError('DECODE_FAILED', 'The image could not be decoded');
  }
  return { bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
}

// -------------------------------------------------------------------------------------------------
// Framing

/** The part of the source that is kept, in source pixels. */
export interface CropRect {
  readonly sx: number;
  readonly sy: number;
  readonly sw: number;
  readonly sh: number;
}

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 3;

/** How the user framed a picture: `zoom` 1 to 3, `x` and `y` from -1 (left, top) to 1 (right, bottom). */
export interface PictureFraming {
  readonly zoom: number;
  readonly x: number;
  readonly y: number;
}

const clamp = (value: number, min: number, max: number): number => (Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min);
const unit = (value: number): number => (Number.isFinite(value) ? Math.min(1, Math.max(-1, value)) : 0);

/** The square the circle shows: the largest centred square at zoom 1, smaller as the zoom grows, moved by `x` and `y`. */
export function pictureCrop(source: PixelSize, framing: PictureFraming): CropRect {
  const side = Math.min(source.width, source.height) / clamp(framing.zoom, MIN_ZOOM, MAX_ZOOM);
  const sx = (source.width - side) / 2 * (1 + unit(framing.x));
  const sy = (source.height - side) / 2 * (1 + unit(framing.y));
  return { sx, sy, sw: side, sh: side };
}

/** The 3:1 band of a banner: full width, moved up or down by `y` (-1 top, 1 bottom); centred when the source is wider than 3:1. */
export function bannerCrop(source: PixelSize, y: number): CropRect {
  const ratio = LOOK_IMAGE_SPECS.banner.width / LOOK_IMAGE_SPECS.banner.height;
  if (source.width / source.height >= ratio) {
    const sw = source.height * ratio;
    return { sx: (source.width - sw) / 2, sy: 0, sw, sh: source.height };
  }
  const sh = source.width / ratio;
  return { sx: 0, sy: (source.height - sh) / 2 * (1 + unit(y)), sw: source.width, sh };
}

// -------------------------------------------------------------------------------------------------
// Encoding

/** Tried from the best down, until the result is under the slot's cap. */
const QUALITIES = [0.9, 0.82, 0.74, 0.66, 0.58, 0.5, 0.4, 0.3, 0.2];

type AnyCanvas = OffscreenCanvas | HTMLCanvasElement;
type AnyContext = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

function makeCanvas(width: number, height: number): AnyCanvas {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

async function toWebp(canvas: AnyCanvas, quality: number): Promise<Blob | null> {
  if ('convertToBlob' in canvas) return canvas.convertToBlob({ type: 'image/webp', quality });
  return new Promise(resolve => canvas.toBlob(resolve, 'image/webp', quality));
}

/** Draws the kept part of `image` over the whole of a context of the given size. */
export function drawCrop(context: AnyContext, image: CanvasImageSource, crop: CropRect, width: number, height: number): void {
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  context.clearRect(0, 0, width, height);
  context.drawImage(image, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, width, height);
}

/**
 * The stored image for one slot: the crop drawn at the slot's exact size and encoded as WebP, at
 * the best quality that fits under its cap. Throws `LookImageError('ENCODE_FAILED')` when the
 * browser gives no WebP, or none small enough.
 */
export async function encodeLookImage(image: CanvasImageSource, crop: CropRect, kind: LookImageKind): Promise<VaultLookImage> {
  const spec = LOOK_IMAGE_SPECS[kind];
  const canvas = makeCanvas(spec.width, spec.height);
  const context = canvas.getContext('2d') as AnyContext | null;
  if (!context) throw new LookImageError('ENCODE_FAILED', 'This browser gave no canvas to draw on');
  drawCrop(context, image, crop, spec.width, spec.height);
  for (const quality of QUALITIES) {
    let blob: Blob | null;
    try {
      blob = await toWebp(canvas, quality);
    } catch {
      blob = null;
    }
    if (!blob) break;
    if (blob.size > spec.maxBytes) continue;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    // A browser that cannot write WebP answers a PNG instead: never stored.
    const info = webpInfo(bytes);
    if (!info || info.width !== spec.width || info.height !== spec.height) break;
    return { type: 'image/webp', width: spec.width, height: spec.height, bytes };
  }
  throw new LookImageError('ENCODE_FAILED', 'The image could not be saved as WebP');
}
