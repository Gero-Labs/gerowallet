/**
 * Keeps Vite's asset references on the browser's own `URL`.
 *
 * Vite writes an imported asset as `new URL("../assets/x.png", import.meta.url)` while it
 * renders a chunk, AFTER Rollup has renamed bindings that clash with globals the chunk uses.
 * Rollup therefore never sees that `URL` reference, and `experimentalMinChunkSize` may merge
 * a module that declares its own top-level `URL` into the same chunk: the `uuid` package
 * exports `const URL = '6ba7b811-…'` (a namespace id). The asset reference then calls a
 * string and the page throws `TypeError: URL is not a constructor` before it renders.
 * 2026-11-29: a build of an unrelated one-file change merged Keystone's logo reference into
 * such a chunk and the wallet page stayed blank; the change in chunk sizes alone did it.
 *
 * The rewrite is narrow: `new URL(` followed by one complete string literal (no template
 * placeholder) and then `,` or `)`, the form Vite generates. It runs in `renderChunk`, after
 * Vite has written the asset URLs and before a minifier could rename a shadowing binding
 * together with the reference. It is registered in sharedConfig (so the UI, background,
 * content and inject builds) and in `worker.plugins` (the worker bundles).
 */

const STRING_LITERAL = String.raw`(?:"[^"\\\n]*"|'[^'\\\n]*'|` + '`[^`\\\\$]*`' + ')';

/** `new URL(` before a lone string literal argument, not preceded by `.`, `$` or a word character. */
const ASSET_URL = new RegExp(String.raw`(?<![\w$.])new\s+URL\((?=\s*${STRING_LITERAL}\s*[,)])`, 'g');

/** `code` with every generated asset reference on `globalThis.URL`, and how many it rewrote. */
export function keepGlobalUrl(code) {
  let count = 0;
  const out = code.replace(ASSET_URL, () => {
    count += 1;
    return 'new globalThis.URL(';
  });
  return { code: out, count };
}

export const keepGlobalUrlPlugin = {
  name: 'keep-global-url',
  apply: 'build',
  enforce: 'post',
  renderChunk(code) {
    const result = keepGlobalUrl(code);
    // Production builds emit no sourcemaps; a dev build's inline map is only shifted by the
    // inserted `globalThis.` on a rewritten line.
    return result.count > 0 ? { code: result.code, map: null } : null;
  },
};
