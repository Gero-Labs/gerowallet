import { resolve } from 'node:path';
import { build } from 'vite';
import { envDefaults } from './env-defaults.mjs';
import { OFFSCREEN_PROVER_PAGE, offscreenProverStandsAlone } from './offscreen-prover-guard.mjs';
import { ownershipAssets } from './ownership-assets.mjs';

// The dev UI comes from localhost. Chrome requires the workers and offscreen
// document to belong to the extension, including during local development.
export function devOwnershipAssets(root, worker) {
  return {
    name: 'gero-dev-ownership-assets',
    apply: 'serve',
    config(_config, { mode }) {
      if (mode !== 'development') return;
      return { define: { 'import.meta.env.DEV_OWNERSHIP_WORKER': JSON.stringify('assets/ownership-prepare.js') } };
    },
    async configureServer({ config }) {
      if (config.mode !== 'development' || config.env.VITE_OWNERSHIP_ENABLED !== 'true') return;
      await build({
        configFile: false,
        mode: config.mode,
        root: resolve(root, 'src'),
        envDir: root,
        base: './',
        resolve: { alias: { '@': resolve(root, 'src') } },
        plugins: [envDefaults(), ownershipAssets(root), offscreenProverStandsAlone],
        worker,
        build: {
          target: 'es2022',
          outDir: resolve(root, 'extension'),
          emptyOutDir: false,
          copyPublicDir: false,
          modulePreload: false,
          assetsInlineLimit: 0,
          reportCompressedSize: false,
          minify: false,
          rollupOptions: {
            input: {
              offscreen: resolve(root, OFFSCREEN_PROVER_PAGE),
              'ownership-prepare': resolve(root, 'src/chains/cardano/ownership/prepareWorker.ts'),
            },
            output: { entryFileNames: 'assets/[name].js' },
          },
        },
      });
    },
  };
}
