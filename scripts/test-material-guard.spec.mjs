// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { excludeTestMaterial, isTestMaterial } from './test-material-guard.mjs';

function inspect(entry) {
  const context = { error(message) { throw new Error(message); } };
  excludeTestMaterial.generateBundle.call(context, {}, { [entry.fileName]: entry });
}

describe('test material in extension bundles', () => {
  it.each([
    'C:\\work\\src\\shared\\gerovault\\invite\\__fixtures__\\keylessVectors.ts',
    '/work/src/shared/utils/signedResponse.vectors.json?raw',
    '/work/spikes/notify-b0/run.mjs',
    '/work/scripts/signed-response-vectors.mjs',
  ])('identifies a test module inside a renamed chunk from %s', id => {
    expect(() => inspect({ type: 'chunk', fileName: 'assets/app.js', modules: { [id]: {} } })).toThrow('Test material in assets/app.js');
  });

  it('checks asset origins even when the output name is hashed', () => {
    expect(() => inspect({
      type: 'asset', fileName: 'assets/data-abc.json', originalFileNames: ['src/services/crossDevice/xprove-vectors.json'],
    })).toThrow('Test material in assets/data-abc.json');
  });

  it('allows the runtime verifier, normal assets and unrelated names', () => {
    expect(isTestMaterial('/src/shared/utils/signedResponse.ts')).toBe(false);
    expect(isTestMaterial('/src/notify-b01/run.mjs')).toBe(false);
    expect(isTestMaterial('/src/shared/gerovault/invite/seal.ts')).toBe(false);
    inspect({ type: 'asset', fileName: 'logo.svg' });
    inspect({ type: 'chunk', fileName: 'worker.js', modules: { '/src/background.ts': {} } });
  });
});
