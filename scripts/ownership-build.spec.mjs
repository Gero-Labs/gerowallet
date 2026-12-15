// @vitest-environment node
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { build } from 'vite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { envDefaults } from './env-defaults.mjs';
import { ownershipAssets } from './ownership-assets.mjs';
import { browserFiles, retiredGpuFiles } from './ownership-package.fixture.mjs';

afterEach(() => vi.unstubAllEnvs());

it('replaces stale GPU assets with the exact CPU package and rejects a modified guard', () => {
  const root = mkdtempSync(join(tmpdir(), 'gero-ownership-build-'));
  try {
    const outDir = join(root, 'extension');
    const local = 'src/chains/cardano/ownership';
    mkdirSync(join(root, local), { recursive: true });
    cpSync('src/vendor/ownership', join(root, 'src/vendor/ownership'), { recursive: true });
    for (const name of ['guard.js', 'THIRD-PARTY-NOTICES.txt']) cpSync(join(local, name), join(root, local, name));
    mkdirSync(join(outDir, 'ownership/runtime'), { recursive: true });
    for (const name of retiredGpuFiles) writeFileSync(join(outDir, 'ownership', name), 'stale');
    const plugin = ownershipAssets(root);
    plugin.configResolved({ build: { outDir }, env: { VITE_OWNERSHIP_ENABLED: 'true' } });
    const emitted = [];
    const generate = () => plugin.generateBundle.call({
      emitFile: asset => emitted.push(asset.fileName),
      error: message => { throw new Error(message); },
    });
    generate();
    expect(emitted.sort()).toEqual(browserFiles.map(name => 'ownership/' + name).sort());
    // The store fails a package with a second manifest.json: upstream's is packaged under another name.
    expect(emitted.filter(name => name.split('/').at(-1) === 'manifest.json')).toEqual([]);
    expect(emitted).toContain('ownership/assets/key-manifest.json');
    for (const name of retiredGpuFiles) expect(existsSync(join(outDir, 'ownership', name))).toBe(false);
    writeFileSync(join(root, local, 'guard.js'), 'self.onmessage = () => {};');
    expect(generate).toThrow('Unexpected ownership CPU worker guard');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Vite snapshots import.meta.env replacements before configResolved. Test the
// code it emits as well as the flags the packaging plugin sees.
describe.each(['production', 'beta', 'development'])('ownership in %s builds', mode => {
  it.each([
    ['default', undefined, undefined, true],
    ['disabled', 'false', 'true', false],
    ['stale native flag', 'true', 'true', true],
  ])('%s uses the same gates for wallet code and assets', async (_, enabled, legacyNative, expected) => {
    vi.stubEnv('VITE_OWNERSHIP_ENABLED', enabled);
    vi.stubEnv('VITE_OWNERSHIP_NATIVE', legacyNative);
    let packaged;
    const [bundle] = await build({
      mode,
      configFile: false,
      envDir: resolve('src/chains/cardano/ownership'), // Ignore local wallet .env files.
      logLevel: 'silent',
      plugins: [envDefaults(), {
        name: 'observe-ownership-assets',
        configResolved({ env }) {
          packaged = env.VITE_OWNERSHIP_ENABLED === 'true';
        },
      }],
      build: {
        write: false,
        lib: { entry: resolve('src/chains/cardano/ownership/buildFlags.ts'), formats: ['cjs'] },
      },
    });
    const flags = {};
    runInNewContext(bundle.output[0].code, { exports: flags });
    expect(packaged).toBe(expected);
    expect(flags.OWNERSHIP_ENABLED).toBe(packaged);
    expect(flags).not.toHaveProperty('NATIVE_OWNERSHIP_ENABLED');
  });
});
