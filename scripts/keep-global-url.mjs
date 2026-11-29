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
 * The rewrite is narrow: only `new URL(<string literal>, …)`, the form Vite generates. A
 * string-literal path with a local URL class is not something app or library code does.
 */

/** Vite's asset reference: `new URL("<literal>",` not preceded by `.`, `$`, or a word character. */
const ASSET_URL = /(?<![\w$.])new\s+URL\(\s*(?=["'`])/g;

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
  generateBundle(_options, bundle) {
    for (const file of Object.values(bundle)) {
      if (file.type !== 'chunk') continue;
      const { code, count } = keepGlobalUrl(file.code);
      if (count > 0) file.code = code;
    }
  },
};
