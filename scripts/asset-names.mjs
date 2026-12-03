/**
 * Asset file names that do not depend on the order Rollup emits assets in (GV-128, #1884).
 *
 * Assets are named `assets/[name][extname]`, without a hash (see vite.config.mts). When two
 * different files share a name, Rollup numbers the later one (`ag.svg`, `ag2.svg`), and "later"
 * is the order the parallel CSS pass happens to finish in. flag-icons ships every flag twice
 * (`flags/1x1/ag.svg` and `flags/4x3/ag.svg`), so two clean builds of one commit swapped about a
 * hundred flags and differed in 201 files. Those flags keep their variant folder instead.
 *
 * `assetNameGuard` fails the build if any other asset is numbered that way, so a new collision
 * is fixed here rather than shipped. (A name a plugin sanitizes, such as one with `?` or `*`,
 * is not recognized; no asset has one.)
 */

const FLAG_ICON = /(?:^|\/)node_modules\/flag-icons\/flags\/(1x1|4x3)\/[^/]+$/;

const posix = path => path.replace(/\\/g, '/');

/** Rollup's `assetFileNames` for the extension's UI build. */
export function assetFileName(info) {
  const sources = (info.originalFileNames ?? []).map(posix);
  const variant = sources.map(source => FLAG_ICON.exec(source)?.[1]).find(Boolean);
  if (variant && sources.every(source => FLAG_ICON.exec(source)?.[1] === variant)) return `assets/flags/${variant}/[name][extname]`;
  return 'assets/[name][extname]';
}

/**
 * Whether `fileName` is `expected` as Rollup's de-duplication (`makeUnique`, rollup 4) rewrites
 * it: a number inserted before the first dot after the file name's first character, the
 * comparison case-insensitive (`foo.min.css` → `foo2.min.css`, `Logo.svg` taken by `logo.svg`).
 */
export function isRenumbered(fileName, expected) {
  if (fileName.toLowerCase() === expected.toLowerCase()) return false;
  const slash = expected.lastIndexOf('/');
  const file = expected.slice(slash + 1);
  const dot = file.indexOf('.', 1);
  const base = (expected.slice(0, slash + 1) + (dot === -1 ? file : file.slice(0, dot))).toLowerCase();
  const ext = (dot === -1 ? '' : file.slice(dot)).toLowerCase();
  const name = fileName.toLowerCase();
  return name.length > base.length + ext.length && name.startsWith(base) && name.endsWith(ext)
    && /^\d+$/.test(name.slice(base.length, name.length - ext.length));
}

/** The problems that make an asset's name depend on emit order; empty when there are none. */
export function assetNameProblems(bundle, fileNameFor = assetFileName) {
  const problems = [];
  for (const output of Object.values(bundle)) {
    if (output.type !== 'asset') continue;
    // One file emitted under several names takes the shortest, then the first in sort order
    // (rollup 4), so its name does not depend on emit order either.
    const [name] = [...(output.names ?? [])].sort((a, b) => a.length - b.length || (a > b ? 1 : a === b ? 0 : -1));
    if (!name) continue;
    const dot = name.lastIndexOf('.');
    const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
    const pattern = fileNameFor(output);
    const expected = typeof pattern === 'string' ? pattern.replace('[name]', stem).replace('[extname]', ext) : null;
    // A name some plugin chose itself (a content hash, a worker bundle) is not renumbering.
    if (expected && isRenumbered(output.fileName, expected)) {
      problems.push(`${output.fileName} was renumbered from ${expected}: two different files share that name (${(output.originalFileNames ?? []).join(', ') || 'no source'}); give one of them its own path in scripts/asset-names.mjs`);
    }
  }
  return problems;
}

/** Vite/Rollup plugin: refuse a build whose asset names depend on emit order. */
export function assetNameGuard() {
  return {
    name: 'gero-asset-name-guard',
    apply: 'build',
    enforce: 'post',
    generateBundle(options, bundle) {
      // The pattern this build actually names assets with, whatever the config says.
      const pattern = options.assetFileNames;
      const problems = assetNameProblems(bundle, info => (typeof pattern === 'function' ? pattern(info) : pattern));
      if (problems.length) this.error(`Asset names would differ between builds of the same commit:\n  - ${problems.join('\n  - ')}`);
    },
  };
}
