// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { assetFileName, assetNameGuard, assetNameProblems, isRenumbered } from './asset-names.mjs';

const asset = (fileName, names, originalFileNames) => ({ type: 'asset', fileName, names, originalFileNames });

describe('assetFileName', () => {
  it('keeps the variant folder of a flag-icons flag', () => {
    expect(assetFileName({ originalFileNames: ['../node_modules/flag-icons/flags/1x1/ag.svg'] })).toBe('assets/flags/1x1/[name][extname]');
    expect(assetFileName({ originalFileNames: ['..\\node_modules\\flag-icons\\flags\\4x3\\ag.svg'] })).toBe('assets/flags/4x3/[name][extname]');
  });

  it('names everything else assets/[name][extname], as before', () => {
    expect(assetFileName({ originalFileNames: ['assets/logo.svg'] })).toBe('assets/[name][extname]');
    expect(assetFileName({})).toBe('assets/[name][extname]');
    // One file that is both flags (same bytes) cannot be placed in one variant.
    expect(assetFileName({ originalFileNames: ['node_modules/flag-icons/flags/1x1/x.svg', 'node_modules/flag-icons/flags/4x3/x.svg'] })).toBe('assets/[name][extname]');
  });
});

describe('assetNameProblems', () => {
  it('passes assets named by their own pattern', () => {
    expect(assetNameProblems({
      a: asset('assets/flags/1x1/ag.svg', ['ag.svg'], ['../node_modules/flag-icons/flags/1x1/ag.svg']),
      b: asset('assets/flags/4x3/ag.svg', ['ag.svg'], ['../node_modules/flag-icons/flags/4x3/ag.svg']),
      c: asset('assets/style.css', ['style.css'], []),
      // Named by its plugin with a content hash: deterministic, not Rollup's renumbering.
      e: asset('assets/prover_bg-CVp66fmW.wasm', ['prover_bg.wasm'], ['../node_modules/x/prover_bg.wasm']),
      d: { type: 'chunk', fileName: 'js/x.js' },
    })).toEqual([]);
  });

  it('reports an asset Rollup renumbered because two sources share its name', () => {
    const problems = assetNameProblems({ a: asset('assets/logo.svg', ['logo.svg'], ['a/logo.svg']), b: asset('assets/logo2.svg', ['logo.svg'], ['b/logo.svg']) });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('assets/logo2.svg was renumbered from assets/logo.svg');
  });

  it('reports renumbering the way Rollup does it: before the first dot, ignoring case', () => {
    expect(assetNameProblems({ b: asset('assets/foo2.min.css', ['foo.min.css'], ['b/foo.min.css']) })[0]).toContain('renumbered from assets/foo.min.css');
    expect(assetNameProblems({ b: asset('assets/logo2.svg', ['Logo.svg'], ['b/Logo.svg']) })[0]).toContain('renumbered from assets/Logo.svg');
    expect(isRenumbered('assets/foo.min2.css', 'assets/foo.min.css')).toBe(false);
    expect(isRenumbered('assets/foo.min.css', 'assets/foo.min.css')).toBe(false);
    expect(isRenumbered('assets/.env2', 'assets/.env')).toBe(true);
  });

  it('checks against the pattern the build actually uses, not only the one in this file', () => {
    // Flat names, as before the fix: the flags collide and the guard must stop the build.
    const bundle = {
      a: asset('assets/ag.svg', ['ag.svg'], ['../node_modules/flag-icons/flags/1x1/ag.svg']),
      b: asset('assets/ag2.svg', ['ag.svg'], ['../node_modules/flag-icons/flags/4x3/ag.svg']),
    };
    const context = { error: message => { throw new Error(message); } };
    expect(() => assetNameGuard().generateBundle.call(context, { assetFileNames: 'assets/[name][extname]' }, bundle)).toThrow('assets/ag2.svg was renumbered from assets/ag.svg');
    expect(() => assetNameGuard().generateBundle.call(context, { assetFileNames: assetFileName }, bundle)).not.toThrow();
  });

  it('accepts one file emitted under several names: Rollup takes the shortest, then the first', () => {
    expect(assetNameProblems({ a: asset('assets/a.svg', ['bb.svg', 'a.svg'], ['bb.svg', 'a.svg']) })).toEqual([]);
    expect(assetNameProblems({ a: asset('assets/a2.svg', ['bb.svg', 'a.svg'], ['bb.svg', 'a.svg']) })[0]).toContain('renumbered from assets/a.svg');
  });
});
