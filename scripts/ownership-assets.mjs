import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

// https://github.com/Anastasia-Labs/proof-tool/tree/b73a225fa0e1f717182709be02c7573edd87bcfa
// Copy LICENSE, NOTICE and the runtime/ and assets/ trees from apps/ownership-proof-web/public/
// proof-releases/proof-assets-ownership-v3-mainnet-8471106-6eff. Pin the complete set of files,
// including the JS wrappers, so replacing a manifest alongside the code cannot change the pin.
// GO-LICENSE is golang/go@go1.26.5/LICENSE for the bundled wasm_exec.js and Go runtime.
const RELEASE = 'd489bb56442dadeef50ab8dabd491eb7c6bd2c43a64c120dd77ad9449cfdf376';

export function ownershipAssets(root) {
  let enabled = false;
  let native = false;
  return {
    name: 'gero-ownership-assets',
    apply: 'build',
    configResolved({ env, build }) {
      if (resolve(build.outDir) !== resolve(root, 'extension')) throw new Error('Unexpected ownership output directory');
      enabled = env.VITE_OWNERSHIP_ENABLED === 'true';
      native = enabled && env.VITE_OWNERSHIP_NATIVE === 'true';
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
        this.emitFile({ type: 'asset', fileName: 'ownership/' + path, source });
      }
      if (hash.digest('hex') !== RELEASE) this.error('Unexpected ownership proof runtime or public parameters.');
      // Keep GeroWallet's credits separate from Midgard Labs' pinned release and original NOTICE.
      this.emitFile({
        type: 'asset', fileName: 'ownership/THIRD-PARTY-NOTICES.txt',
        source: readFileSync(join(root, 'src/chains/cardano/ownership/THIRD-PARTY-NOTICES.txt')),
      });
      this.emitFile({
        type: 'asset', fileName: 'ownership/runtime/guard.js',
        source: readFileSync(join(root, 'src/chains/cardano/ownership/guard.js'), 'utf8'),
      });
      if (!native) return;
      // Inert, same-origin extension context. No scripts, inputs or message handlers.
      this.emitFile({
        type: 'asset', fileName: 'ownership/runtime/native-frame.html',
        source: '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'"><title>Gero Prover</title>',
      });
      const verifier = readFileSync(join(root, 'src/vendor/native-verify.wasm'));
      if (createHash('sha256').update(verifier).digest('hex') !== 'd32315dde9f5c92588a9df8f293cf03789a8260570843f5a765ba588b1dfad6e') {
        this.error('Unexpected Gero Prover ownership verifier.');
      }
      this.emitFile({ type: 'asset', fileName: 'ownership/runtime/native-verify.wasm', source: verifier });
      this.emitFile({
        type: 'asset', fileName: 'ownership/runtime/nativeVerifyWorker.js',
        source: readFileSync(join(root, 'src/chains/cardano/ownership/nativeVerifyWorker.js'), 'utf8'),
      });
    },
  };
}
