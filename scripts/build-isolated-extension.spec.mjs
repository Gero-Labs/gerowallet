// @vitest-environment node
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempDisposableSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// The global `process` is a browser stub here (nodePolyfills in vitest.config.mts): no PATH, so no npm.
import { env, execPath } from 'node:process';
import { fileURLToPath } from 'node:url';

// Run the real builder against a disposable stub project. Only the prepare task
// emits a manifest. Nothing here loads a wallet, browser or release credential.
const builder = fileURLToPath(new URL('./build-isolated-extension.mjs', import.meta.url));

function build(mode) {
  const project = mkdtempDisposableSync(join(tmpdir(), 'isolated-wallet-'));
  try {
    const root = project.path;
    mkdirSync(join(root, 'src', 'chrome'), { recursive: true });
    writeFileSync(join(root, 'src', 'chrome', 'inject.ts'), '');
    mkdirSync(join(root, 'scripts'));
    writeFileSync(join(root, 'package.json'), JSON.stringify({
      name: 'isolated-wallet-fixture',
      private: true,
      scripts: Object.fromEntries(['background', 'content', 'inject', 'web', 'prepare'].map(name => ['build:' + name, 'node step.mjs'])),
    }));
    writeFileSync(join(root, 'step.mjs'), `
      import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
      if (process.env.MANIFEST_KEY) throw new Error('Inherited manifest identity');
      if (process.env.npm_lifecycle_event === 'build:prepare') {
        const config = readFileSync('.env.production', 'utf8');
        const generated = config.match(/^MANIFEST_KEY=(.+)$/m)[1];
        const key = process.env.TEST_MANIFEST_MODE === 'valid' ? generated
          : process.env.TEST_MANIFEST_MODE === 'missing' ? undefined : 'other';
        mkdirSync('extension');
        writeFileSync('extension/manifest.json', JSON.stringify({ key }));
      }
    `);
    const result = spawnSync(execPath, [builder, root], {
      cwd: root,
      encoding: 'utf8',
      env: { ...env, MANIFEST_KEY: 'inherited', TEST_MANIFEST_MODE: mode },
      timeout: 30000,
    });
    if (result.error) throw result.error;
    if (mode !== 'valid') {
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /isolated manifest key/);
      return;
    }
    assert.equal(result.status, 0, result.stderr);
    const { key } = JSON.parse(readFileSync(join(root, 'extension', 'manifest.json'), 'utf8'));
    assert.ok(key && key !== 'inherited');
    return key;
  } finally {
    project.remove();
  }
}

test('isolated builds use distinct public manifest keys', () => {
  assert.notEqual(build('valid'), build('valid'));
}, 65000);

for (const mode of ['missing', 'substituted']) {
  test('rejects a ' + mode + ' manifest key', () => {
    build(mode);
  }, 65000);
}
