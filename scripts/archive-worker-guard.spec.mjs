// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { archiveWorkerGuard } from './archive-worker-guard.mjs';

const entry = 'C:\\worktree\\src\\shared\\utils\\archive.worker.ts?worker_file&type=module';
const composer = '/worktree/src/plugins/i18n.ts';
const context = {
  error(message) {
    throw new Error(message);
  },
};

function bundle({ id = entry, code = '', module = '/worktree/src/modules/welcome/backup/verifyAccounts.ts' } = {}) {
  return {
    worker: { type: 'chunk', fileName: 'worker.js', facadeModuleId: id, modules: {}, code: '' },
    lazy: { type: 'chunk', fileName: 'verify.js', modules: { [module]: {} }, code },
    wasm: { type: 'asset', fileName: 'helpers.wasm' },
  };
}

describe('wallet archive worker build', () => {
  it('keeps the locale substitution local to the archive worker build', () => {
    const guard = archiveWorkerGuard();
    guard.buildStart({ input: { entry } });
    expect(guard.transform('', composer)?.code).toContain('t: key => key');
    expect(guard.transform('', '/worktree/src/plugins/other.ts')).toBeUndefined();
    expect(() => guard.generateBundle.call(context, {}, bundle())).not.toThrow();
    guard.buildStart({ input: '/worktree/src/other.worker.ts' });
    expect(guard.transform('', composer)).toBeUndefined();
    expect(() =>
      guard.generateBundle.call(context, {}, bundle({ id: '/worktree/src/other.worker.ts', code: 'chrome.storage' }))
    ).not.toThrow();
  });

  it.each([
    { code: 'chrome.storage.local' },
    { code: "browser['storage']" },
    { module: 'C:\\worktree\\src\\db\\gero-db.ts' },
    { module: '/worktree/src/stores/walletStore.ts' },
    { module: '/worktree/src/plugins/i18n/de.ts' },
    { module: '\0virtual:gero-locale' },
  ])('rejects application dependencies in a lazy chunk %o', options => {
    const guard = archiveWorkerGuard();
    guard.buildStart({ input: [entry] });
    expect(() => guard.generateBundle.call(context, {}, bundle(options))).toThrow(/verify\.js/);
  });
});
