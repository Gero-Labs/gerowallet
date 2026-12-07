// @vitest-environment node
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { build } from 'vite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { envDefaults } from './env-defaults.mjs';

afterEach(() => vi.unstubAllEnvs());

// Vite snapshots import.meta.env replacements before configResolved. Test the
// code it emits as well as the flags the packaging plugin sees.
describe.each(['production', 'beta', 'development'])('ownership in %s builds', mode => {
  it.each([
    ['default', undefined, undefined, true, true],
    ['disabled', 'false', 'true', false, false],
    ['browser only', 'true', 'false', true, false],
  ])('%s uses the same gates for wallet code and assets', async (_, enabled, native, browserOn, nativeOn) => {
    vi.stubEnv('VITE_OWNERSHIP_ENABLED', enabled);
    vi.stubEnv('VITE_OWNERSHIP_NATIVE', native);
    let packaged;
    const [bundle] = await build({
      mode,
      configFile: false,
      envDir: resolve('src/chains/cardano/ownership'), // Ignore local wallet .env files.
      logLevel: 'silent',
      plugins: [envDefaults(), {
        name: 'observe-ownership-assets',
        configResolved({ env }) {
          const browser = env.VITE_OWNERSHIP_ENABLED === 'true';
          packaged = [browser, browser && env.VITE_OWNERSHIP_NATIVE === 'true'];
        },
      }],
      build: {
        write: false,
        lib: { entry: resolve('src/chains/cardano/ownership/buildFlags.ts'), formats: ['cjs'] },
      },
    });
    const flags = {};
    runInNewContext(bundle.output[0].code, { exports: flags });
    expect(packaged).toEqual([browserOn, nativeOn]);
    expect([flags.OWNERSHIP_ENABLED, flags.NATIVE_OWNERSHIP_ENABLED]).toEqual(packaged);
  });
});
