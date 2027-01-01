// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { parseAst } from 'rollup/parseAst';
import { nodePolyfills } from 'vite-plugin-node-polyfills';
import { dropPackageMaps } from './drop-package-maps.mjs';

const PACKAGE = 'D:/wallet/node_modules/some-package/index.js';
const OWN = 'D:/wallet/src/shared/utils/hex.ts';
const CODE = 'export const toHex = value => Buffer.from(value).toString("hex");\n';

/** The installed polyfill plugin's inject step, set up for a build, then our wrapper. */
function injectPlugin({ sourcemap = false, resolve = 1 } = {}) {
  const plugins = nodePolyfills({ globals: { Buffer: true, global: true, process: true } });
  for (const plugin of plugins) plugin.config?.({}, { command: 'build', mode: 'production' });
  for (let i = 0; i < resolve; i++) dropPackageMaps.configResolved({ build: { sourcemap }, plugins });
  return plugins.find(plugin => plugin.name === 'vite-plugin-node-polyfills:inject');
}

const run = (plugin, id, code = CODE) => plugin.transform.call({ parse: parseAst }, code, id);

describe('dropPackageMaps', () => {
  it('drops the map of a package module and keeps its code', async () => {
    const before = await run(injectPlugin({ sourcemap: true }), PACKAGE);
    const after = await run(injectPlugin(), PACKAGE);
    expect(before.map).toBeTruthy();
    expect(after.map).toBeNull();
    expect(after.code).toBe(before.code);
    expect(after.code).toContain('vite-plugin-node-polyfills/shims/buffer');
  });

  it('keeps the map of our own files, which build errors read', async () => {
    expect((await run(injectPlugin(), OWN)).map).toBeTruthy();
  });

  it('keeps every map in a build that writes source maps', async () => {
    expect((await run(injectPlugin({ sourcemap: true }), PACKAGE)).map).toBeTruthy();
    expect((await run(injectPlugin({ sourcemap: 'hidden' }), PACKAGE)).map).toBeTruthy();
  });

  it('leaves a module the plugin does not change alone', async () => {
    expect(await run(injectPlugin(), PACKAGE, 'export const one = 1;\n')).toBeFalsy();
  });

  it("keeps the plugin's own filter, and wraps it once", async () => {
    const plugin = injectPlugin({ resolve: 2 });
    expect(plugin.transform.filter.code.test('Buffer')).toBe(true);
    expect((await run(plugin, PACKAGE)).map).toBeNull();
  });
});
