import wasm from 'vite-plugin-wasm';
import { defineConfig, Plugin, UserConfig } from 'vite';
import Vue from '@vitejs/plugin-vue';
import vuetify from 'vite-plugin-vuetify';
import Components from 'unplugin-vue-components/vite';
import AutoImport from 'unplugin-auto-import/vite';
import { isDev, port, r } from './scripts/utils';
import packageJson from './package.json';
import { nodePolyfills } from 'vite-plugin-node-polyfills';
import copy from 'rollup-plugin-copy';
import { existsSync, createReadStream, readFileSync } from 'node:fs';
import { forbidRemoteCode } from './scripts/remote-code-guard.mjs';
import { keepGlobalUrlPlugin } from './scripts/keep-global-url.mjs';
import { OFFSCREEN_PROVER_PAGE, offscreenProverStandsAlone } from './scripts/offscreen-prover-guard.mjs';
import { localeMessagesPlugin } from './scripts/i18n-compiler.mjs';
import { archiveWorkerGuard } from './scripts/archive-worker-guard.mjs';
import { bringSdkPatch } from './scripts/bring-sdk-patch.mjs';
import { envDefaults } from './scripts/env-defaults.mjs';
import { assetFileName, assetNameGuard } from './scripts/asset-names.mjs';
import { ownershipAssets } from './scripts/ownership-assets.mjs';
import { devOwnershipAssets } from './scripts/dev-ownership.mjs';

// Absolute POSIX path: sass `@import` does not reliably resolve vite's `@/`
// alias on Windows (r() yields backslashes), so we hand it a literal path.
const tokensScss = r('src/shared/styles/_tokens.scss').replace(/\\/g, '/');

// Silence dart-sass deprecation noise coming out of legacy dependency styles.
// All six IDs are valid on the installed Sass; `mixed-decls` is omitted because it is now
// obsolete and silencing it emits its own warning.
const sassQuiet = {
  quietDeps: true,
  silenceDeprecations: ['legacy-js-api', 'import', 'global-builtin', 'slash-div', 'color-functions', 'if-function'],
};

// @effect/platform (via the Midnight wallet SDK's prover client) ships
// HttpApiScalar and HttpApiSwagger: server-side OpenAPI docs pages. Scalar's
// HTML template carries a `<script src="https://cdn.jsdelivr.net/...">`. The UI
// build, then running with tree-shaking off, shipped it, so the Chrome Web Store
// rejected 2.7.2 for remotely hosted code. Tree-shaking now drops it there; the
// stub stays so no build can ship it again, whatever its tree-shaking settings.
// The wallet never serves API docs, so both modules become stubs that throw if
// called, without the multi-MB Scalar and Swagger UI bundles they import. Export
// names are read from the installed file so the stub keeps the module's shape
// across @effect/platform upgrades. The `vite` dev server pre-bundles deps with
// esbuild, which skips this hook; dev is never shipped.
const EFFECT_API_DOCS_MODULE = /[\\/]@effect[\\/]platform[\\/]dist[\\/](?:esm|cjs)[\\/]HttpApi(Scalar|Swagger)\.js$/;

const stubEffectApiDocs: Plugin = {
  name: 'stub-effect-api-docs',
  enforce: 'pre',
  load(id) {
    // `\0` and query ids are commonjs proxies and other generated helpers. They
    // import the plain file id, which is the one that gets the stub.
    if (id.startsWith('\0') || id.includes('?')) return null;
    const match = EFFECT_API_DOCS_MODULE.exec(id);
    if (!match) return null;
    const [, kind] = match;
    const names = [...readFileSync(id, 'utf8').matchAll(/^export (?:const|let|var|function\*?|class) (\w+)/gm)];
    const exports = names.map(([, name]) => `export const ${name} = unavailable;`).join('\n');
    return `const unavailable = () => {
  throw new Error('@effect/platform HttpApi${kind} is not bundled in the Gero extension');
};
${exports}
`;
  },
};

export const sharedConfig: UserConfig = {
  root: r('src'),
  envDir: r('.'),
  base: './',
  customLogger: {
    info(msg, options) {
      console.log(msg);
    },
    warn(msg, options) {
      // Suppress externalized module warnings (vm, fs, etc. - expected in browser builds)
      if (msg.includes('externalized for browser compatibility')) return;
      // Suppress eval warnings from third-party dependencies (protobufjs)
      if (msg.includes('Use of eval') && msg.includes('node_modules')) return;
      // Show other warnings
      console.warn(msg);
    },
    error(msg, options) {
      console.error(msg);
    },
    clearScreen() {},
    hasErrorLogged() { return false; },
    hasWarned: false,
    warnOnce(msg, options) {
      // Apply same filtering as warn()
      if (msg.includes('externalized for browser compatibility')) return;
      if (msg.includes('Use of eval') && msg.includes('node_modules')) return;
      console.warn(msg);
    },
  },
  resolve: {
    alias: [
      { find: '@/', replacement: `${r('src')}/` },
      // Precompiled SFCs need only the runtime. The draggable UMD entry embeds
      // webpack global detection through Function(), which violates MV3 CSP.
      { find: /^vue$/, replacement: 'vue/dist/vue.runtime.esm-bundler.js' },
      { find: 'vuedraggable', replacement: r('node_modules/vuedraggable/src/vuedraggable.js') },
      { find: /^vue-i18n$/, replacement: 'vue-i18n/dist/vue-i18n.runtime.esm-bundler.js' },
      { find: 'buffer', replacement: 'buffer' },
      { find: '@emurgo/cardano-message-signing-nodejs', replacement: '@emurgo/cardano-message-signing-browser' },
      { find: 'lodash', replacement: 'lodash-es' },
      { find: 'cbor', replacement: r('src/shims/cbor.js') },
      { find: 'stream', replacement: r('src/shims/stream.js') },
      { find: 'util', replacement: 'util' },
      { find: 'pbkdf2', replacement: 'pbkdf2/browser' },
      { find: '@noble/ciphers/chacha', replacement: '@noble/ciphers/chacha.js' },
      { find: '@noble/hashes/pbkdf2', replacement: '@noble/hashes/pbkdf2.js' },
      { find: '@noble/hashes/sha2', replacement: '@noble/hashes/sha2.js' },
    ],
    extensions: ['.js', '.json', '.jsx', '.mjs', '.ts', '.tsx', '.vue'],
  },
  css: {
    preprocessorOptions: {
      scss: {
        // Every `<style lang="scss">` block sees the token mirror. tokens.css
        // is canonical; these sass vars exist only for compile-time contexts
        // (breakpoints, sass math) where custom properties cannot work.
        additionalData: `@import "${tokensScss}";\n`,
        ...sassQuiet,
      },
      // Vuetify's own styles are INDENTED-syntax `.sass`, which dart-sass
      // compiles through this key rather than `scss`. Without it, every build
      // and every `npm run dev` prints thousands of `global-builtin` / `import`
      // / `legacy-js-api` deprecation warnings from node_modules. No
      // additionalData here: the token mirror is scss syntax and would not
      // parse as indented sass.
      sass: { ...sassQuiet },
    },
  },
  define: {
    // Note: 'global' is handled by nodePolyfills plugin below
    // Don't define it here to avoid conflicts that create spurious window/window imports
    '__DEV__': isDev,
    '__NAME__': JSON.stringify(packageJson.name),
    'APP_VERSION': JSON.stringify(packageJson.version),
    'process.env.NODE_ENV': JSON.stringify(isDev ? 'development' : 'production'),
    '__VUE_OPTIONS_API__': true,
    '__VUE_PROD_DEVTOOLS__': false,
    '__VUE_PROD_HYDRATION_MISMATCH_DETAILS__': false,
    '__VUE_I18N_FULL_INSTALL__': true,
    '__VUE_I18N_LEGACY_API__': false,
    '__INTLIFY_DROP_MESSAGE_COMPILER__': true,
  },
  plugins: [
    // VITE_NEXUS_URL and VITE_FLAGS_BASE_URL from the backend and Gero Sync URLs, unless set.
    envDefaults(),
    stubEffectApiDocs,
    // Bring cashback SDK: address only to Bring's own iframe, bridge only from
    // Bring origins. Fails the build if the SDK no longer matches the reviewed one.
    bringSdkPatch,
    forbidRemoteCode,
    // Vite's `new URL("<asset>", import.meta.url)` on globalThis.URL: a merged chunk can
    // declare its own `URL` (uuid's namespace id) and leave the page blank (2026-11-29).
    keepGlobalUrlPlugin,
    // Fails the build if the offscreen Midnight prover page imports any app chunk.
    offscreenProverStandsAlone,
    localeMessagesPlugin(),
    // Dev only: serve the vendored gero-swap widget from src/vendor at the same
    // /vendor/gero-swap/ path the built extension uses. Production wires these up
    // via the copy plugin + CSS href-rewrite at writeBundle, which don't run
    // under `npm run dev` — so without this the <gero-swap> element never loads
    // and the Swap dialog renders empty (ERR_FILE_NOT_FOUND on gero-swap.js/.css).
    {
      name: 'serve-gero-swap-vendor-dev',
      apply: 'serve',
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          const url = (req.url ?? '').split('?')[0];
          // The blocking head theme script (src/boot/theme-boot.js), at its built path.
          if (url === '/boot/theme-boot.js') {
            res.setHeader('Content-Type', 'application/javascript');
            createReadStream(r('src/boot/theme-boot.js')).pipe(res);
            return;
          }
          if (!url.startsWith('/vendor/gero-swap/')) return next();
          const rel = url.slice('/vendor/gero-swap/'.length);
          if (!rel || rel.includes('..')) return next();
          const filePath = r('src/vendor/gero-swap', rel);
          if (!existsSync(filePath)) return next();
          res.setHeader('Content-Type', filePath.endsWith('.css') ? 'text/css' : 'application/javascript');
          createReadStream(filePath).pipe(res);
        });
      },
    },
    Vue({
      template: {
        compilerOptions: {
          whitespace: 'condense',
          isCustomElement: tag => tag === 'gero-swap',
        },
      },
    }),
    vuetify({ autoImport: true, styles: { configFile: r('src/shared/styles/vuetify-settings.scss') } }),
    Components({ dts: isDev ? r('src/components.d.ts') : false }),
    wasm(), // Enable WebAssembly support
    // topLevelAwait(), // Temporarily disabled due to array length error
    nodePolyfills({
      globals: {
        Buffer: true,
        global: true,
        process: true,
        TextDecoder: true,
        TextEncoder: true,
      },
      include: ['crypto', 'buffer', 'events', 'stream', 'util', 'os', 'path', 'pbkdf2'],
      protocolImports: true,
    }),
    AutoImport({
      imports: ['vue', { 'webextension-polyfill': [['=', 'browser']] }],
      dts: r('src/auto-imports.d.ts'),
    })
  ],
  optimizeDeps: {
    include: [
      'vue',
      '@vueuse/core',
      'webextension-polyfill',
      'buffer',
      '@cardano-sdk/crypto',
      'readable-stream',
      'util',
      'pbkdf2',
      'lodash-es',
      'axios',
      'dexie',
      'highcharts',
      'qrcode',
      'vue-i18n',
      'vuetify',
      // Template auto-imports appear after Vite's dependency scan. Prebundle
      // their native entrypoints together so opening another screen does not
      // invalidate the dependency URLs already being loaded by the browser.
      'vuetify/components/*',
      'vuetify/directives',
      'vue-router',
      'bip39',
      'blake2b',
      // Pre-bundle the node-polyfill shims so the dev server doesn't discover
      // them lazily on the first route that needs them (e.g. Gero Card) and
      // trigger a mid-session re-optimize + full page reload.
      'vite-plugin-node-polyfills/shims/process',
      'vite-plugin-node-polyfills/shims/global',
      'vite-plugin-node-polyfills/shims/buffer',
    ],
    exclude: ['vue-demi', 'cbor'],
    esbuildOptions: {
      plugins: [],
      target: 'es2020',
      minify: false,
      treeShaking: false, // Disable for speed
      platform: 'browser',
      dropLabels: [], // Don't drop any labels
      ignoreAnnotations: true, // Ignore pure annotations for speed
      format: 'esm',
      // No '.ts' -> 'tsx' mapping: the repo has no TSX, and parsing .ts as TSX
      // turns generic arrows like `<T>(x: T) => x` into JSX, failing the scan.
      loader: {
        '.js': 'jsx',
      },
    },
    // Reuse Vite's dependency cache between starts (lockfile/config changes
    // invalidate it automatically), and finish crawling before serving it.
    holdUntilCrawlEnd: true,
  },
  worker: {
    // ES module workers: the Midnight prover worker (midnightDeviceProverWorker.ts)
    // loads zkir with a dynamic import, which an IIFE worker bundle cannot split.
    format: 'es',
    plugins: () => [
      archiveWorkerGuard(),
      localeMessagesPlugin(),
      stubEffectApiDocs,
      wasm(),
      // Worker bundles are built apart from the page chunks: same guard (see sharedConfig).
      keepGlobalUrlPlugin,
      // topLevelAwait() // Temporarily disabled
    ],
  },
  esbuild: {
    target: 'es2022',
    keepNames: isDev,
    minifyIdentifiers: false, // Disable for speed
    minifySyntax: false, // Disable for speed
    minifyWhitespace: false, // Disable for speed
    treeShaking: false, // Disable for speed
    drop: [], // Don't drop anything for speed
  },
  build: {
    chunkSizeWarningLimit: 2000,
    rollupOptions: {
      output: {
        manualChunks: undefined, // Disable manual chunking for faster builds
      },
      onwarn(warning, warn) {
        // Suppress externalized module warnings (vm, fs, etc. - expected in browser builds)
        if (warning.code === 'PLUGIN_WARNING' && warning.message?.includes('externalized')) return;
        // Suppress eval warnings from third-party dependencies (protobufjs)
        if (warning.code === 'EVAL' && warning.id?.includes('node_modules')) return;
        // Suppress misplaced /* @__PURE__ */ annotations in third-party code (@scure/base, ox, @polkadot)
        if (warning.code === 'INVALID_ANNOTATION' && warning.id?.includes('node_modules')) return;
        // Use default warning handler for everything else
        warn(warning);
      },
    },
  },
};

export default defineConfig(({ command }) => {
  return {
    ...sharedConfig,
    plugins: [
      ...(sharedConfig.plugins ?? []),
      ownershipAssets(r('.')),
      devOwnershipAssets(r('.'), sharedConfig.worker),
    ],
    // Only VITE_* is exposed to client bundles. (Previously also exposed AGENT_*
    // so the Copilot dock could read a Fluxpoint dev key, but that risked baking a
    // secret into the shipped bundle. The dev-only direct-Fluxpoint path is now
    // gated behind `import.meta.env.DEV` in agent.client.ts and dead-code-
    // eliminated in production, which uses the Nexus proxy.)
    envPrefix: ['VITE_'],
    base: command === 'serve' ? `http://localhost:${port}/` : './',
    server: {
      port,
      // `base` and `origin` above are pinned to `port`. If the port is taken,
      // vite would otherwise serve on a different port while still emitting
      // asset URLs at the pinned port — large (non-inlined) assets then 404
      // (e.g. the welcome logo SVG). Fail loudly instead of silently breaking.
      strictPort: true,
      hmr: {
        host: 'localhost',
        overlay: false,
        clientPort: port,
      },
      origin: `http://localhost:${port}`,
      proxy: {
        '/babylon-mainnet': {
          target: 'https://staking-api.babylonlabs.io',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/babylon-mainnet/, ''),
        },
        '/babylon-testnet': {
          target: 'https://staking-api.testnet.babylonlabs.io',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/babylon-testnet/, ''),
        },
      },
      fs: {
        allow: ['..'],
      },
      watch: {
        usePolling: true,
        interval: 1000,
        ignored: [
          // envDir is the checkout root, so Vite also watches its nested worktrees.
          // Anchor these paths to this checkout to preserve HMR when it is itself a worktree.
          r('.worktrees/**').replace(/\\/g, '/'),
          r('.claude/worktrees/**').replace(/\\/g, '/'),
          '**/DumpStack.log.tmp',
          '**/DumpStack.log*',
          '**/*.tmp',
          '**/*.temp',
          '**/dump*',
          '**/temp/**',
          '**/tmp/**',
          '**/node_modules/**',
          '**/.git/**',
          'D:\\DumpStack.log.tmp',
          'D:\\DumpStack.log',
          'D:\\*.tmp'
        ]
      }
    },
    build: {
      minify: false, // Disable minification for speed
      target: 'es2022',
      watch: isDev ? {} : undefined,
      outDir: r('extension'),
      assetsDir: 'assets',
      emptyOutDir: false,
      sourcemap: false, // Always disable sourcemaps
      cssCodeSplit: false, // Disable CSS splitting for speed
      chunkSizeWarningLimit: 10000, // Increase limit to avoid warnings
      reportCompressedSize: false,
      assetsInlineLimit: 0, // Don't inline any assets
      copyPublicDir: false, // Skip copying public directory
      // No modulepreload polyfill. Chrome has <link rel="modulepreload"> natively,
      // so the polyfill returns at once there, and it did harm: it is one small
      // module shared by every HTML entry, which experimentalMinChunkSize (below)
      // merged into a chunk that imports the wallet's stores. The offscreen prover
      // page then loaded the stores first, and they throw there (an offscreen
      // document has chrome.runtime and no chrome.storage), so the page never opened
      // its port and every on-device proof failed with "The Midnight prover did not
      // start". offscreenProverStandsAlone fails the build if that page ever imports
      // a chunk again.
      modulePreload: { polyfill: false },
      rollupOptions: {
        maxParallelFileOps: 50, // Increase parallel processing
        cache: true,
        // Tree-shaking stays on (Rollup's default). With it off, every module of
        // every imported package shipped, used or not, and the Chrome Web Store
        // rejected 2.7.2 for one of them: an unused @effect/platform docs page
        // carrying a CDN <script> (remotely hosted code).
        input: {
          options: r('src/options/index.html'),
          sidepanel: r('src/sidepanel/index.html'),
          // Offscreen document that hosts the on-device Midnight prover worker.
          offscreen: r(OFFSCREEN_PROVER_PAGE),
        },
        onwarn(warning, warn) {
          // Suppress window/window warnings - harmless artifacts from terser minification
          if (warning.message && warning.message.includes('window/window')) return;
          // Suppress eval warnings from third-party dependencies (protobufjs)
          if (warning.code === 'EVAL' && warning.id?.includes('node_modules')) return;
          // Suppress misplaced /* @__PURE__ */ annotations in third-party code (@scure/base, ox, @polkadot)
          if (warning.code === 'INVALID_ANNOTATION' && warning.id?.includes('node_modules')) return;
          // Use default warning handler for everything else
          warn(warning);
        },
        external: (id) => {
          // Ignore spurious window/window imports created by terser minification
          if (id === 'window/window' || id.includes('window/window')) return true;
          return false;
        },
        output: {
          // No hashes on any filenames — Chrome extension caches aggressively
          // and stale hashed references cause ERR_FILE_NOT_FOUND on every reload
          entryFileNames: 'assets/[name].js',
          chunkFileNames: 'js/[name].js',
          // assets/[name][extname], except where two sources share a name (flag-icons' 1x1 and
          // 4x3 flags): Rollup would number one of them in emit order, which differs between
          // builds of the same commit. assetNameGuard (below) refuses any other such name.
          assetFileNames: assetFileName,
          compact: false, // Disable for faster builds
          minifyInternalExports: false, // Disable for faster builds
          // Merge chunks under 20 KB into a neighbour (issue 1596). With tree-shaking on,
          // the dashboard entry statically reached ~280 chunks, 200+ of them under 20 KB,
          // and the page preloaded every one before its load event (612 ms in 2.7.2,
          // 1,002 ms in 2.8.0). Rollup only merges where no module's side effects would
          // run differently, so this changes file count, not behaviour.
          experimentalMinChunkSize: 20_000,
          // Pull the network layer into clearly-named chunks so DevTools XHR
          // stacks read "vendor-axios" / "market-api" instead of attributing
          // requests to whatever unrelated module a shared chunk was named after
          // (e.g. activityTracker.service.js).
          manualChunks(id: string) {
            if (id.includes('node_modules/axios')) return 'vendor-axios';
            if (id.includes('/api/market-api')) return 'market-api';
            // The Help browser smokes (scripts/help-browser/*.cjs) reach these stores'
            // live singletons by importing ./js/<name>.js, so their chunks keep their
            // names; experimentalMinChunkSize would otherwise merge them away.
            const store = /\/src\/stores\/(walletStore|geroStore|featureFlagsStore)\.ts$/.exec(id.replace(/\\/g, '/'));
            if (store) return store[1];
            return undefined;
          },
        },
        plugins: [
          copy({
            targets: [
              { src: 'src/assets/public/*', dest: 'extension/public', flatten: true },
              // Match manifest resources and background notification URLs, as
              // the dev prepare step does. Clean CI has no old public assets.
              { src: 'src/assets/notifications/*', dest: 'extension/public', flatten: true },
              // Pinned Midnight DUST-fee proving keys (midnightZkKeys.ts), read by the prover worker.
              { src: 'src/assets/midnight-zk/*', dest: 'extension/midnight-zk', flatten: true },
              // The multi-threaded prover build (midnightZkirThreads.ts), when it has been made
              // (scripts/midnight-zkir-mt.mjs): the folder copied whole, because its glue
              // starts its own worker threads from a script beside it. Absent, nothing is copied
              // and the prover proves on one thread.
              { src: 'src/assets/midnight-zkir-mt', dest: 'extension' },
              // Skip large images for faster build
              {
                src: 'src/assets/!(emptyState|welcome|cashbackcarousel|cardanoBg|bg-dapp).*',
                dest: 'extension/assets'
              },
              // Only the JS loader (+ README) belongs in the runtime vendor dir — the CSS is
              // NOT loaded from here at runtime. It's a Vite build INPUT (see the <link
              // media="all"> comment in src/options/index.html / src/sidepanel/index.html):
              // Vite emits it as extension/assets/gero-swap.css and rewrites the href to
              // point there. Copying it into extension/vendor/gero-swap too would just be a
              // ~196KB dead duplicate that nothing ever loads.
              {
                src: ['src/vendor/gero-swap/gero-swap.js', 'src/vendor/gero-swap/README.md'],
                dest: 'extension/vendor/gero-swap',
                flatten: true,
              },
              // The blocking head script that sets <html data-theme> before the first
              // frame (/boot/theme-boot.js in options and side panel index.html). A plain
              // classic script, so it is copied, not bundled.
              { src: 'src/boot/theme-boot.js', dest: 'extension/boot', flatten: true },
            ],
            hook: 'writeBundle',
            copySync: false, // Async copying
          }) as any,
          // A release must rebuild to the same files (GV-128): no asset name may depend on
          // the order assets are emitted in (scripts/asset-names.mjs).
          assetNameGuard(),
        ]
      },
    },
    test: {
      globals: true,
      environment: 'jsdom',
    },
  };
});
