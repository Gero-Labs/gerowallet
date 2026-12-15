// A vault's look as the store keeps it: the description's text rule, the WebP checks and the shape.
import { describe, expect, it } from 'vitest';
import { bannerImage, jpegBytes, losslessWebpBytes, lossyWebpBytes, picture, pngBytes, webpBytes } from './__fixtures__/webp';
import {
  LOOK_IMAGE_SPECS,
  MAX_DESCRIPTION,
  VaultLookError,
  bannerImageOf,
  bannerPresetOf,
  initialsOf,
  readLookImage,
  readVaultLook,
  webpInfo,
  writeDescription,
} from './lookRules';

describe('a look’s description', () => {
  it('is plain text on one line: white space runs become one space, the ends are trimmed', () => {
    expect(writeDescription('  School fees\n\nand the\thouse fund.  ')).toBe('School fees and the house fund.');
    expect(writeDescription('   ')).toBe('');
  });

  it('drops control, format and bidirectional characters instead of keeping them', () => {
    expect(writeDescription('Pay‮roll​ \u0007now⁦!')).toBe('Payroll now!');
  });

  it('is at most 160 characters after cleaning, and must be text', () => {
    expect(writeDescription('a'.repeat(MAX_DESCRIPTION))).toHaveLength(MAX_DESCRIPTION);
    expect(() => writeDescription('a'.repeat(MAX_DESCRIPTION + 1))).toThrow(VaultLookError);
    expect(() => writeDescription(7)).toThrow(VaultLookError);
    expect(() => writeDescription('\uD800')).toThrow(VaultLookError);
  });
});

describe('reading a WebP header', () => {
  it('reads the size of the lossy, lossless and extended formats', () => {
    expect(webpInfo(webpBytes(1200, 400))).toEqual({ width: 1200, height: 400, animated: false });
    expect(webpInfo(lossyWebpBytes(256, 256))).toEqual({ width: 256, height: 256, animated: false });
    expect(webpInfo(losslessWebpBytes(1200, 400))).toEqual({ width: 1200, height: 400, animated: false });
    expect(webpInfo(webpBytes(256, 256, 64, { animated: true }))?.animated).toBe(true);
  });

  it('answers nothing for anything else', () => {
    expect(webpInfo(pngBytes(256, 256))).toBeUndefined();
    expect(webpInfo(jpegBytes(256, 256))).toBeUndefined();
    expect(webpInfo(new Uint8Array(40))).toBeUndefined();
    expect(webpInfo(webpBytes(256, 256).slice(0, 20))).toBeUndefined();
  });
});

describe('a stored look image', () => {
  it('is a WebP of exactly its slot’s size, kept as a copy', () => {
    const given = picture();
    const read = readLookImage(given, 'picture');
    expect(read).toEqual(given);
    expect(read.bytes).not.toBe(given.bytes);
    expect(readLookImage(bannerImage(), 'banner').width).toBe(1200);
    expect(readLookImage({ ...picture(), bytes: lossyWebpBytes(256, 256) }, 'picture').height).toBe(256);
  });

  it('refuses another type, another size, an animation and trailing bytes', () => {
    const refused = (value: unknown, kind: 'picture' | 'banner' = 'picture') => expect(() => readLookImage(value, kind)).toThrow(VaultLookError);
    refused({ ...picture(), type: 'image/png' });
    refused({ ...picture(), bytes: pngBytes(256, 256) });
    refused({ ...picture(), bytes: jpegBytes(256, 256) });
    refused({ ...picture(), bytes: Array.from(picture().bytes) });
    refused({ ...picture(), bytes: webpBytes(257, 256) });
    refused({ ...picture(), width: 128 });
    refused(bannerImage(), 'picture');
    refused(picture(), 'banner');
    refused({ ...picture(), bytes: webpBytes(256, 256, 64, { animated: true }) });
    refused({ ...picture(), bytes: new Uint8Array([...picture().bytes, 0, 0]) });
    refused({ ...picture(), extra: true });
    refused(null);
  });

  it('holds each slot to its size cap', () => {
    expect(readLookImage(picture(LOOK_IMAGE_SPECS.picture.maxBytes), 'picture').bytes).toHaveLength(64 * 1024);
    expect(() => readLookImage(picture(LOOK_IMAGE_SPECS.picture.maxBytes + 2), 'picture')).toThrow(/64 KB/);
    expect(readLookImage(bannerImage(LOOK_IMAGE_SPECS.banner.maxBytes), 'banner').bytes).toHaveLength(256 * 1024);
    expect(() => readLookImage(bannerImage(LOOK_IMAGE_SPECS.banner.maxBytes + 2), 'banner')).toThrow(/256 KB/);
  });
});

describe('a look', () => {
  it('is a banner, a picture and a description, each optional', () => {
    expect(readVaultLook({ banner: { preset: 'ember' }, picture: picture(), description: 'House fund' })).toEqual({
      banner: { preset: 'ember' },
      picture: picture(),
      description: 'House fund',
    });
    expect(readVaultLook({ banner: { image: bannerImage() } })).toEqual({ banner: { image: bannerImage() } });
    // One that says nothing is the default look.
    expect(readVaultLook({})).toBeUndefined();
  });

  it('refuses an unknown preset, a banner that is both, extra fields and text that is not clean', () => {
    const refused = (value: unknown) => expect(() => readVaultLook(value)).toThrow(VaultLookError);
    refused({ banner: { preset: 'sunset' } });
    refused({ banner: { preset: 'ember', image: bannerImage() } });
    refused({ banner: {} });
    refused({ banner: { image: picture() } });
    refused({ picture: bannerImage() });
    refused({ description: '' });
    refused({ description: ' padded ' });
    refused({ description: 'two\nlines' });
    refused({ description: 'over‮ride' });
    refused({ description: 'a'.repeat(161) });
    refused({ description: 12 });
    refused({ html: '<b>x</b>' });
    refused('lagoon');
    refused(null);
  });

  it('says what a screen shows: the preset, the image and the initials', () => {
    expect(bannerPresetOf(undefined)).toBe('graphite');
    expect(bannerPresetOf({ banner: { preset: 'lagoon' } })).toBe('lagoon');
    expect(bannerPresetOf({ banner: { image: bannerImage() } })).toBe('slate');
    expect(bannerImageOf({ banner: { preset: 'lagoon' } })).toBeUndefined();
    expect(bannerImageOf({ banner: { image: bannerImage() } })?.width).toBe(1200);
    expect(initialsOf('Ops treasury')).toBe('OT');
    expect(initialsOf('  family savings fund ')).toBe('FS');
    expect(initialsOf('“dao”')).toBe('D');
    expect(initialsOf('***')).toBe('');
    expect(initialsOf(undefined)).toBe('');
  });
});
