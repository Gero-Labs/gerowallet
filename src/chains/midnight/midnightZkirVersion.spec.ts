import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DAPP_BROWSER_MAX_K, zkirVersionOf } from './midnightZkirVersion';

const read = (path: string): Uint8Array => new Uint8Array(readFileSync(join(__dirname, path)));
const tagged = (tag: string): Uint8Array => new TextEncoder().encode(`midnight:ir-source[${tag}]:rest`);

describe('zkirVersionOf', () => {
  it('reads the bundled DUST spend IR as v2', () => {
    expect(zkirVersionOf(read('../../assets/midnight-zk/dust-10-spend.bzkir'))).toBe(2);
  });

  it('reads the compiled counter fixture as v3', () => {
    expect(zkirVersionOf(read('fixtures/dapp-counter/increment.bzkir'))).toBe(3);
  });

  it('accepts both v2 spellings', () => {
    expect(zkirVersionOf(tagged('v2'))).toBe(2);
    expect(zkirVersionOf(tagged('v2-generic'))).toBe(2);
  });

  it('refuses an unknown version tag', () => {
    expect(zkirVersionOf(tagged('v4-generic'))).toBeUndefined();
  });

  it('refuses bytes that are not a tagged IR', () => {
    expect(zkirVersionOf(new Uint8Array([1, 2, 3]))).toBeUndefined();
    expect(zkirVersionOf(new Uint8Array())).toBeUndefined();
  });

  it('caps in-browser proving at k = 15', () => {
    expect(DAPP_BROWSER_MAX_K).toBe(15);
  });
});
