// generate stub index.html files for dev entry
import { execSync } from 'node:child_process'
import fs from 'fs-extra'
import chokidar from 'chokidar'
import { isDev, log, port, r } from './utils'
import { createDevEntryHtml } from './dev-entry-html'

/**
 * Copy assets that are needed during development
 */
async function copyDevAssets() {
  // Ensure directories exist
  await fs.ensureDir(r('extension/public'))

  // Copy public assets
  const publicAssets = r('src/assets/public')
  if (await fs.pathExists(publicAssets)) {
    try {
      await fs.copy(publicAssets, r('extension/public'), { overwrite: true })
      log('PRE', 'copied public assets')
    } catch (error) {
      console.warn('Failed to copy public assets:', error)
    }
  }

  // Copy notification assets
  const notificationAssets = r('src/assets/notifications')
  if (await fs.pathExists(notificationAssets)) {
    try {
      await fs.copy(notificationAssets, r('extension/public/'), { overwrite: true })
      log('PRE', 'copied notification assets')
    } catch (error) {
      console.warn('Failed to copy notification assets:', error)
    }
  }

  // Pinned Midnight DUST-fee proving keys. The prover worker that reads them
  // exists only in built pages (`npm run build`), not under the dev server.
  const midnightZkKeys = r('src/assets/midnight-zk')
  if (await fs.pathExists(midnightZkKeys)) {
    try {
      await fs.copy(midnightZkKeys, r('extension/midnight-zk'), { overwrite: true })
      log('PRE', 'copied Midnight proving keys')
    } catch (error) {
      console.warn('Failed to copy Midnight proving keys:', error)
    }
  }

  // The multi-threaded prover build, when it has been made (scripts/midnight-zkir-mt.mjs).
  const midnightZkirMt = r('src/assets/midnight-zkir-mt')
  if (await fs.pathExists(midnightZkirMt)) {
    try {
      await fs.copy(midnightZkirMt, r('extension/midnight-zkir-mt'), { overwrite: true })
      log('PRE', 'copied the multi-threaded Midnight prover')
    } catch (error) {
      console.warn('Failed to copy the multi-threaded Midnight prover:', error)
    }
  }

  // Copy the vendored gero-swap widget (js + css) so the dev stub's absolute
  // /vendor/gero-swap/* hrefs resolve against the extension. The prod build's
  // viteStaticCopy (vite.config.mts) copies only gero-swap.js — the css is
  // emitted to assets/ with its href rewritten there — but the dev stub keeps
  // the /vendor href untouched, so without the css here it 404s.
  // The blocking head theme script: the dev stubs keep its absolute /boot/ src.
  try {
    await fs.copy(r('src/boot/theme-boot.js'), r('extension/boot/theme-boot.js'), { overwrite: true })
    log('PRE', 'copied theme boot script')
  } catch (error) {
    console.warn('Failed to copy theme boot script:', error)
  }

  const geroSwapVendor = r('src/vendor/gero-swap')
  if (await fs.pathExists(geroSwapVendor)) {
    try {
      await fs.copy(geroSwapVendor, r('extension/vendor/gero-swap'), { overwrite: true })
      log('PRE', 'copied gero-swap vendor')
    } catch (error) {
      console.warn('Failed to copy gero-swap vendor:', error)
    }
  }
}

/**
 * Stub index.html to use Vite in development
 */
async function stubIndexHtml() {
  // Stub options → extension/index.html
  const optionsData = createDevEntryHtml(await fs.readFile(r(`src/options/index.html`), 'utf-8'), 'options', port)
  await fs.writeFile(r(`extension/index.html`), optionsData, 'utf-8')
  log('PRE', `stub options`)

  // Stub sidepanel → extension/sidepanel/index.html
  await fs.ensureDir(r('extension/sidepanel'))
  const sidepanelData = createDevEntryHtml(await fs.readFile(r(`src/sidepanel/index.html`), 'utf-8'), 'sidepanel', port)
  await fs.writeFile(r(`extension/sidepanel/index.html`), sidepanelData, 'utf-8')
  log('PRE', `stub sidepanel`)
}

function writeManifest() {
  execSync('npx esno ./scripts/manifest.ts', { stdio: 'inherit' })
}

writeManifest()

if (isDev) {
  copyDevAssets()
  stubIndexHtml()
  chokidar.watch(r('src/**/*.html'))
    .on('change', () => {
      stubIndexHtml()
    })
  chokidar.watch([r('src/manifest.ts'), r('package.json')])
    .on('change', () => {
      writeManifest()
    })
} else {
  (async () => {
    // Fix broken Vite asset paths on Windows (resolves to deep absolute-like relative paths).
    // The segment class excludes `/` so each `(?:…\/)` iteration consumes exactly one path
    // segment — `[^"']*` would also match `/`, making the two quantifiers ambiguous and the
    // match super-linear on long non-matching runs.
    const fixBrokenPaths = (html: string, correctPrefix: string) =>
      html.replace(/(?:\.\.\/)+(?:[A-Za-z]:\/)?(?:[^"'/]*\/)*(?=(?:assets|js)\/)/g, correctPrefix)

    // Move options/index.html to extension root and fix paths
    log('PRE', 'stub options')
    await fs.ensureDir(r(`extension/options`))
    let data = await fs.readFile(r(`extension/options/index.html`), 'utf-8')
    data = fixBrokenPaths(data, './')  // root-level: ./assets/, ./js/
    await fs.writeFile(r(`extension/index.html`), data, 'utf-8')
    await fs.remove(r(`extension/options`))

    // Fix sidepanel asset paths (stays in subdirectory)
    const sidepanelHtml = r('extension/sidepanel/index.html')
    if (await fs.pathExists(sidepanelHtml)) {
      let spData = await fs.readFile(sidepanelHtml, 'utf-8')
      spData = fixBrokenPaths(spData, '../')  // subdirectory: ../assets/, ../js/
      await fs.writeFile(sidepanelHtml, spData, 'utf-8')
      log('PRE', 'fix sidepanel paths')
    }
  })();
}
