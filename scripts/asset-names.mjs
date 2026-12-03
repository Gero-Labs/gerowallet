/**
 * Asset file names that do not depend on the order Rollup emits assets in (GV-128, #1884).
 *
 * Assets are named `assets/[name][extname]`, without a hash (see vite.config.mts). When two
 * different files share a name, Rollup numbers the later one (`ag.svg`, `ag2.svg`), and "later"
 * is the order the parallel CSS pass happens to finish in. flag-icons ships every flag twice
 * (`flags/1x1/ag.svg` and `flags/4x3/ag.svg`), so two clean builds of one commit swapped about a
 * hundred flags and differed in 201 files. Those flags keep their variant folder instead.
 *
 * `assetNameGuard` fails the build if any other asset is numbered that way, or could be named
 * after either of two different sources, so a new collision is fixed here rather than shipped.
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

/** The problems that make an asset's name depend on emit order; empty when there are none. */
export function assetNameProblems(bundle, fileNameFor = assetFileName) {
  const problems = [];
  for (const output of Object.values(bundle)) {
    if (output.type !== 'asset') continue;
    const names = [...new Set(output.names ?? [])];
    if (!names.length) continue;
    if (names.length > 1) {
      problems.push(`${output.fileName} has ${names.length} different names (${names.join(', ')}); which one names the file depends on emit order`);
      continue;
    }
    const [name] = names;
    const dot = name.lastIndexOf('.');
    const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
    const pattern = fileNameFor(output);
    const expected = typeof pattern === 'string' ? pattern.replace('[name]', stem).replace('[extname]', ext) : null;
    // Rollup's de-duplication: the same path with a number before the extension. A name some
    // plugin chose itself (a content hash, a worker bundle) is not renumbering and not checked.
    const base = expected?.slice(0, expected.length - ext.length);
    const renumbered = expected && output.fileName !== expected && output.fileName.startsWith(base)
      && output.fileName.endsWith(ext) && /^\d+$/.test(output.fileName.slice(base.length, output.fileName.length - ext.length));
    if (renumbered) {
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
    generateBundle(_options, bundle) {
      const problems = assetNameProblems(bundle);
      if (problems.length) this.error(`Asset names would differ between builds of the same commit:\n  - ${problems.join('\n  - ')}`);
    },
  };
}
