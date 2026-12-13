// From a chosen file to a stored look image: accepted by its bytes only, bounded before it is
// decoded, framed, and encoded again as WebP under the slot's cap. The canvas and the decoder are
// the browser's, so they are stood in for here.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { jpegBytes, lossyWebpBytes, pngBytes, webpBytes } from './__fixtures__/webp';
import {
  LookImageError,
  MAX_SOURCE_BYTES,
  bannerCrop,
  checkSourceBytes,
  encodeLookImage,
  loadLookSource,
  pictureCrop,
  sniffImageType,
  sourcePixelSize,
} from './lookImage';
import { LOOK_IMAGE_SPECS, readLookImage } from './lookRules';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const text = (s: string): Uint8Array => new TextEncoder().encode(s);
const code = (run: () => unknown): string | undefined => {
  try {
    run();
  } catch (e) {
    return e instanceof LookImageError ? e.code : `not a LookImageError: ${String(e)}`;
  }
  return undefined;
};
const rejection = async (promise: Promise<unknown>): Promise<string | undefined> =>
  promise.then(() => undefined, (e: unknown) => (e instanceof LookImageError ? e.code : `not a LookImageError: ${String(e)}`));

/** A file whose bytes are read through `arrayBuffer`, whatever name and type it claims. */
const file = (bytes: Uint8Array, type = ''): Blob => ({ size: bytes.length, type, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }) as unknown as Blob;

describe('accepting a file by its bytes', () => {
  it('knows PNG, JPEG and WebP by their first bytes', () => {
    expect(sniffImageType(pngBytes(10, 10))).toBe('image/png');
    expect(sniffImageType(jpegBytes(10, 10))).toBe('image/jpeg');
    expect(sniffImageType(webpBytes(10, 10))).toBe('image/webp');
  });

  it('refuses everything else, whatever it is called', () => {
    const others: Record<string, Uint8Array> = {
      svg: text('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
      xmlSvg: text('<?xml version="1.0"?><svg/>'),
      gif: text('GIF89a\u0001\u0000\u0001\u0000'),
      heic: new Uint8Array([0, 0, 0, 0x18, ...text('ftypheic'), 0, 0, 0, 0]),
      bmp: text('BM000000000000'),
      html: text('<!doctype html><img src=x onerror=alert(1)>'),
      riffWave: new Uint8Array([...text('RIFF'), 0, 0, 0, 0, ...text('WAVE')]),
      empty: new Uint8Array(0),
    };
    for (const [name, bytes] of Object.entries(others)) {
      expect(sniffImageType(bytes), name).toBeUndefined();
      expect(code(() => checkSourceBytes(bytes)), name).toBe('UNSUPPORTED');
    }
  });

  it('reads the stated size without decoding', () => {
    expect(sourcePixelSize(pngBytes(640, 480), 'image/png')).toEqual({ width: 640, height: 480 });
    expect(sourcePixelSize(jpegBytes(4000, 3000), 'image/jpeg')).toEqual({ width: 4000, height: 3000 });
    expect(sourcePixelSize(lossyWebpBytes(800, 600), 'image/webp')).toEqual({ width: 800, height: 600 });
    expect(checkSourceBytes(jpegBytes(4000, 3000))).toEqual({ type: 'image/jpeg', width: 4000, height: 3000 });
  });

  it('refuses a file over 10 MB, an animation, and a canvas too large to open', () => {
    const big = new Uint8Array(MAX_SOURCE_BYTES + 1);
    big.set(pngBytes(10, 10));
    expect(code(() => checkSourceBytes(big))).toBe('TOO_LARGE');
    expect(code(() => checkSourceBytes(webpBytes(100, 100, 64, { animated: true })))).toBe('UNSUPPORTED');
    // A small file that states an enormous picture.
    expect(code(() => checkSourceBytes(pngBytes(60000, 60000)))).toBe('DIMENSIONS');
    expect(code(() => checkSourceBytes(pngBytes(16384, 4000)))).toBe('DIMENSIONS');
    expect(code(() => checkSourceBytes(pngBytes(0, 10)))).toBe('DIMENSIONS');
    // A JPEG with no frame header states no size.
    expect(code(() => checkSourceBytes(new Uint8Array([0xff, 0xd8, 0xff, 0xd9, 0, 0, 0, 0, 0, 0, 0, 0])))).toBe('DIMENSIONS');
  });
});

describe('decoding a chosen file', () => {
  it('refuses by size before reading, and by bytes before decoding', async () => {
    const decode = vi.fn();
    vi.stubGlobal('createImageBitmap', decode);
    const read = vi.fn();
    expect(await rejection(loadLookSource({ size: MAX_SOURCE_BYTES + 1, arrayBuffer: read } as unknown as Blob))).toBe('TOO_LARGE');
    expect(read).not.toHaveBeenCalled();
    // An SVG that claims to be a PNG.
    expect(await rejection(loadLookSource(file(text('<svg/>'), 'image/png')))).toBe('UNSUPPORTED');
    expect(decode).not.toHaveBeenCalled();
  });

  it('decodes under the type its bytes say, not the one it claims', async () => {
    const bitmap = { width: 640, height: 480, close: vi.fn() };
    const decode = vi.fn(async (_blob: Blob) => bitmap);
    vi.stubGlobal('createImageBitmap', decode);
    const source = await loadLookSource(file(pngBytes(640, 480), 'image/svg+xml'));
    expect(decode.mock.calls[0][0].type).toBe('image/png');
    expect(source).toMatchObject({ width: 640, height: 480 });
    source.close();
    expect(bitmap.close).toHaveBeenCalledTimes(1);
  });

  it('says so when the browser cannot decode it', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => { throw new Error('corrupt'); }));
    expect(await rejection(loadLookSource(file(jpegBytes(10, 10))))).toBe('DECODE_FAILED');
  });
});

describe('framing', () => {
  it('keeps the largest centred square of a picture at zoom 1', () => {
    expect(pictureCrop({ width: 400, height: 200 }, { zoom: 1, x: 0, y: 0 })).toEqual({ sx: 100, sy: 0, sw: 200, sh: 200 });
  });

  it('zooms in and moves the square, never past an edge', () => {
    expect(pictureCrop({ width: 400, height: 200 }, { zoom: 2, x: 0, y: 0 })).toEqual({ sx: 150, sy: 50, sw: 100, sh: 100 });
    expect(pictureCrop({ width: 400, height: 200 }, { zoom: 2, x: -1, y: 1 })).toEqual({ sx: 0, sy: 100, sw: 100, sh: 100 });
    // Out of range values are held to the range.
    expect(pictureCrop({ width: 400, height: 200 }, { zoom: 99, x: 5, y: Number.NaN })).toEqual(pictureCrop({ width: 400, height: 200 }, { zoom: 3, x: 1, y: 0 }));
    expect(pictureCrop({ width: 400, height: 200 }, { zoom: 0, x: 0, y: 0 }).sw).toBe(200);
  });

  it('keeps a 3:1 band of a banner, moved up or down, or centred when the source is wider', () => {
    expect(bannerCrop({ width: 1200, height: 800 }, 0)).toEqual({ sx: 0, sy: 200, sw: 1200, sh: 400 });
    expect(bannerCrop({ width: 1200, height: 800 }, -1)).toEqual({ sx: 0, sy: 0, sw: 1200, sh: 400 });
    expect(bannerCrop({ width: 1200, height: 800 }, 1)).toEqual({ sx: 0, sy: 400, sw: 1200, sh: 400 });
    expect(bannerCrop({ width: 4000, height: 400 }, 1)).toEqual({ sx: 1400, sy: 0, sw: 1200, sh: 400 });
  });
});

describe('encoding', () => {
  /** A canvas whose WebP output is `sizeAt(quality)` bytes of a header stating its own size. */
  function stubCanvas(sizeAt: (quality: number) => number, make: (w: number, h: number, total: number) => Uint8Array = webpBytes) {
    const drawImage = vi.fn();
    const qualities: number[] = [];
    class FakeCanvas {
      constructor(readonly width: number, readonly height: number) {}
      getContext() {
        return { drawImage, clearRect: vi.fn(), imageSmoothingEnabled: false, imageSmoothingQuality: 'low' };
      }
      async convertToBlob(options: { type: string; quality: number }) {
        qualities.push(options.quality);
        expect(options.type).toBe('image/webp');
        const bytes = make(this.width, this.height, sizeAt(options.quality));
        return { size: bytes.length, arrayBuffer: async () => bytes.buffer } as unknown as Blob;
      }
    }
    vi.stubGlobal('OffscreenCanvas', FakeCanvas);
    return { drawImage, qualities };
  }
  const image = {} as CanvasImageSource;
  const crop = { sx: 10, sy: 20, sw: 300, sh: 300 };

  it('draws the crop at the slot’s exact size and answers a WebP the store takes', async () => {
    const { drawImage, qualities } = stubCanvas(() => 4096);
    const stored = await encodeLookImage(image, crop, 'picture');
    expect(drawImage).toHaveBeenCalledWith(image, 10, 20, 300, 300, 0, 0, 256, 256);
    expect(qualities).toEqual([0.9]);
    expect(stored).toMatchObject({ type: 'image/webp', width: 256, height: 256 });
    expect(readLookImage(stored, 'picture').bytes).toHaveLength(4096);
  });

  it('steps the quality down until the result is under the cap', async () => {
    const cap = LOOK_IMAGE_SPECS.banner.maxBytes;
    const { drawImage, qualities } = stubCanvas(quality => (quality > 0.7 ? cap + 1024 : cap - 1024));
    const stored = await encodeLookImage(image, { sx: 0, sy: 0, sw: 1200, sh: 400 }, 'banner');
    expect(drawImage).toHaveBeenCalledWith(image, 0, 0, 1200, 400, 0, 0, 1200, 400);
    expect(qualities).toEqual([0.9, 0.82, 0.74, 0.66]);
    expect(stored.bytes.length).toBeLessThanOrEqual(cap);
  });

  it('gives up when nothing fits, and never keeps what is not WebP', async () => {
    stubCanvas(() => LOOK_IMAGE_SPECS.picture.maxBytes + 2);
    expect(await rejection(encodeLookImage(image, crop, 'picture'))).toBe('ENCODE_FAILED');
    // A browser that cannot write WebP answers a PNG.
    stubCanvas(() => 0, (w, h) => pngBytes(w, h));
    expect(await rejection(encodeLookImage(image, crop, 'picture'))).toBe('ENCODE_FAILED');
  });
});
