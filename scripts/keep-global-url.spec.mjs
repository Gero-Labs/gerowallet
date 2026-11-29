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

  // Vite 7's own emitters (node_modules/vite/dist/node/chunks/config.js, customRelativeUrlMechanisms):
  // the asset reference is spliced into a string concatenation as `"+<expr>+"`.
  it.each([
    ['es', `"+new URL('../assets/logo128.png', import.meta.url).href+"`],
    ['iife', `"+new URL('../assets/logo128.png', document.currentScript && document.currentScript.tagName.toUpperCase() === 'SCRIPT' && document.currentScript.src || document.baseURI).href+"`],
    ['worker-iife', `"+new URL('../assets/logo128.png', self.location.href).href+"`],
  ])("rewrites Vite's %s asset URL", (_format, emitted) => {
    const { code, count } = keepGlobalUrl(`const logo = "${emitted}";`);
    expect(count).toBe(1);
    expect(code).toBe(`const logo = "${emitted.replace('new URL(', 'new globalThis.URL(')}";`);
  });

  it('handles every quote style, spaces, and a lone argument', () => {
    expect(keepGlobalUrl("new URL('a.png',b)").code).toBe("new globalThis.URL('a.png',b)");
    expect(keepGlobalUrl('new URL(`a.png`,b)').code).toBe('new globalThis.URL(`a.png`,b)');
    expect(keepGlobalUrl('new URL( "a.png" , b)').code).toBe('new globalThis.URL( "a.png" , b)');
    expect(keepGlobalUrl('new URL("https://x.test/")').code).toBe('new globalThis.URL("https://x.test/")');
  });

  it('leaves alone anything that is not a lone string literal argument', () => {
    for (const code of [
      'new URL(path, base)',
      'new x.URL("a.png",b)',
      'new MyURL("a.png",b)',
      'new $URL("a.png",b)',
      'new URL("backendUrl"in n?String(n.backendUrl):d)', // an expression that starts with a string
      'new URL(`https://${host}/x`)', // a template with a placeholder
      'new URL("a"+b)',
    ]) {
      expect(keepGlobalUrl(code)).toEqual({ code, count: 0 });
    }
  });

  it('rewrites a chunk in renderChunk, and leaves a chunk with nothing to rewrite unchanged', () => {
    expect(keepGlobalUrlPlugin.renderChunk('new URL("x.png",import.meta.url)'))
      .toEqual({ code: 'new globalThis.URL("x.png",import.meta.url)', map: null });
    expect(keepGlobalUrlPlugin.renderChunk('const a = 1;')).toBeNull();
  });
});
