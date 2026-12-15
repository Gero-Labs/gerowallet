import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { OWNERSHIP_GUARD_SHA256 } from './ownership-build.mjs';

// https://github.com/Anastasia-Labs/proof-tool/tree/b73a225fa0e1f717182709be02c7573edd87bcfa
// Copy LICENSE, NOTICE and the runtime/ and assets/ trees from apps/ownership-proof-web/public/
// proof-releases/proof-assets-ownership-v3-mainnet-8471106-6eff. Pin the complete set of files,
// including the JS wrappers, so replacing a manifest alongside the code cannot change the pin.
// GO-LICENSE is golang/go@go1.26.5/LICENSE for the bundled wasm_exec.js and Go runtime.
const RELEASE = 'd489bb56442dadeef50ab8dabd491eb7c6bd2c43a64c120dd77ad9449cfdf376';

// The Chrome Web Store fails a package that holds a second file named manifest.json, wherever it
// is ("More than one manifest found in package": Gero 2.8.2 was refused for this one). The pin
// above is over upstream's names; only the packaged names differ, and the signature moves with
// its file. The wallet reads the pair as KEY_MANIFEST (runtimeIntegrity.ts) and guard.js allows
// both names. The signature is over the file's bytes, not its name.
export const PACKAGED_AS = {
  'assets/manifest.json': 'assets/key-manifest.json',
  'assets/manifest.sig': 'assets/key-manifest.sig',
};

export function ownershipAssets(root) {
  let enabled = false;
  return {
    name: 'gero-ownership-assets',
    apply: 'build',
    configResolved({ env, build }) {
      if (resolve(build.outDir) !== resolve(root, 'extension')) throw new Error('Unexpected ownership output directory');
      enabled = env.VITE_OWNERSHIP_ENABLED === 'true';
    },
    generateBundle() {
      // Vite retains the output between builds. Only clear this plugin’s generated tree.
      rmSync(join(root, 'extension/ownership'), { recursive: true, force: true });
      if (!enabled) return;
      const dir = join(root, 'src/vendor/ownership');
      const hash = createHash('sha256');
      const files = readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter(entry => entry.isFile())
        .map(entry => join(entry.parentPath, entry.name).slice(dir.length + 1).replaceAll('\\', '/')).sort();
      for (const path of files) {
        const source = readFileSync(join(dir, path));
        hash.update(path + ' ' + createHash('sha256').update(source).digest('hex') + '\n');
        this.emitFile({ type: 'asset', fileName: 'ownership/' + (PACKAGED_AS[path] ?? path), source });
      }
      if (hash.digest('hex') !== RELEASE) this.error('Unexpected ownership proof runtime or public parameters.');
      // Keep GeroWallet's credits separate from Midgard Labs' pinned release and original NOTICE.
      this.emitFile({
        type: 'asset', fileName: 'ownership/THIRD-PARTY-NOTICES.txt',
        source: readFileSync(join(root, 'src/chains/cardano/ownership/THIRD-PARTY-NOTICES.txt')),
      });
      // The only local wrapper serves the main prover and its parallel CPU workers.
      const guard = readFileSync(join(root, 'src/chains/cardano/ownership/guard.js'));
      if (createHash('sha256').update(guard).digest('hex') !== OWNERSHIP_GUARD_SHA256) {
        this.error('Unexpected ownership CPU worker guard.');
      }
      this.emitFile({ type: 'asset', fileName: 'ownership/runtime/guard.js', source: guard });
    },
  };
}
