// @vitest-environment node
import { resolve } from 'node:path';
import { build } from 'vite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { devOwnershipAssets } from './dev-ownership.mjs';
import { envDefaults } from './env-defaults.mjs';
import { OFFSCREEN_PROVER_PAGE, offscreenProverStandsAlone } from './offscreen-prover-guard.mjs';

vi.mock('vite', () => ({ build: vi.fn() }));
afterEach(() => vi.clearAllMocks());

describe('ownership assets for the Vite dev server', () => {
  const root = resolve('fixture');
  const worker = { format: 'es' };
  const plugin = devOwnershipAssets(root, worker);

  it.each([
    ['development', undefined],
    ['development', 'false'],
    ['development', '1'],
    ['beta', 'true'],
    ['production', 'true'],
  ])('skips mode %s with flag %s', async (mode, enabled) => {
    await plugin.configureServer({ config: { mode, env: { VITE_OWNERSHIP_ENABLED: enabled } } });
    expect(build).not.toHaveBeenCalled();
  });

  it('packages the extension worker and standalone prover without overwriting other dev outputs', async () => {
    expect(plugin.apply).toBe('serve');
    const mode = 'development';
    const { define } = plugin.config({}, { mode });
    const config = { mode, env: {} };
    envDefaults().configResolved.handler(config);
    await plugin.configureServer({ config });
    expect(build).toHaveBeenCalledOnce();
    const [options] = build.mock.calls[0];
    expect(options).toMatchObject({
      configFile: false, mode, envDir: root, worker,
      build: {
        outDir: resolve(root, 'extension'), emptyOutDir: false, copyPublicDir: false, modulePreload: false,
        rollupOptions: {
          input: {
            offscreen: resolve(root, OFFSCREEN_PROVER_PAGE),
            'ownership-prepare': resolve(root, 'src/chains/cardano/ownership/prepareWorker.ts'),
          },
        },
      },
    });
    const output = options.build.rollupOptions.output.entryFileNames.replace('[name]', 'ownership-prepare');
    expect(JSON.parse(define['import.meta.env.DEV_OWNERSHIP_WORKER'])).toBe(output);
    // The worker build has configFile:false. Without its own env plugin the
    // dashboard can offer a method that the offscreen document then rejects.
    const nested = { env: {} };
    options.plugins.find(p => p.name === 'gero-env-defaults').configResolved.handler(nested);
    expect(nested.env).toEqual(config.env);
    expect(options.plugins).toContain(offscreenProverStandsAlone);
    expect(options.plugins).toContainEqual(expect.objectContaining({ name: 'gero-ownership-assets' }));
  });
});
