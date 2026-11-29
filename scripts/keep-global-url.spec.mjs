import { describe, expect, it } from 'vitest';
import { keepGlobalUrl, keepGlobalUrlPlugin } from './keep-global-url.mjs';

describe('keepGlobalUrl', () => {
  it('moves a Vite asset reference onto globalThis.URL', () => {
    const { code, count } = keepGlobalUrl('const a=new URL("../assets/logo128.png",import.meta.url).href;');
    expect(code).toBe('const a=new globalThis.URL("../assets/logo128.png",import.meta.url).href;');
    expect(count).toBe(1);
  });

  // The 2026-11-29 blank page: uuid's namespace constant and Keystone's logo in one chunk.
  it('keeps the reference working where the chunk shadows URL', () => {
    const chunk = 'const URL="6ba7b811-9dad-11d1-80b4-00c04fd430c8";export const logo=new URL("../assets/logo128.png","https://x.test/js/keystone.js").href;';
    const broken = new Function(`${chunk.replace('export const', 'return')}`);
    expect(() => broken()).toThrow(TypeError);
    const fixed = new Function(`${keepGlobalUrl(chunk).code.replace('export const logo=', 'return ')}`);
    expect(fixed()).toBe('https://x.test/assets/logo128.png');
  });

  it('handles every quote style and a space after the parenthesis', () => {
    expect(keepGlobalUrl("new URL('a.png',b)").code).toBe("new globalThis.URL('a.png',b)");
    expect(keepGlobalUrl('new URL(`a.png`,b)').code).toBe('new globalThis.URL(`a.png`,b)');
    expect(keepGlobalUrl('new URL( "a.png",b)').code).toBe('new globalThis.URL("a.png",b)');
  });

  it('leaves alone a URL built from a value, a member constructor and an identifier ending in URL', () => {
    for (const code of ['new URL(path, base)', 'new x.URL("a.png",b)', 'new MyURL("a.png",b)', 'new $URL("a.png",b)']) {
      expect(keepGlobalUrl(code)).toEqual({ code, count: 0 });
    }
  });

  it('rewrites chunks in the bundle and leaves assets alone', () => {
    const bundle = {
      'js/a.js': { type: 'chunk', code: 'new URL("x.png",import.meta.url)' },
      'assets/a.css': { type: 'asset', source: 'new URL("x.png",import.meta.url)' },
    };
    keepGlobalUrlPlugin.generateBundle({}, bundle);
    expect(bundle['js/a.js'].code).toBe('new globalThis.URL("x.png",import.meta.url)');
    expect(bundle['assets/a.css'].source).toBe('new URL("x.png",import.meta.url)');
  });
});
