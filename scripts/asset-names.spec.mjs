// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { assetFileName, assetNameProblems } from './asset-names.mjs';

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

  it('reports one file with two different names, whose name depends on which came first', () => {
    expect(assetNameProblems({ a: asset('assets/a.svg', ['a.svg', 'b.svg'], ['a.svg', 'b.svg']) })[0]).toContain('2 different names');
  });
});
