// @vitest-environment node
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
// The test config resolves node:crypto to a browser polyfill; these scripts run on Node.
vi.mock('node:crypto', async () => (await import('node:module')).createRequire(import.meta.url)('node:crypto'));
import { BUILD_IMAGE, BUILD_NODE_OPTIONS, SECRET_PATTERNS, describeSource, recoverSecrets } from './reproduce-release.mjs';
import { SECRETS } from './write-production-env.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const files = new Map([
  ['assets/app.js', Buffer.from('const u=`https://buy.moonpay.com/?apiKey=pk_live_Real123&x=1`;const t="pk_test_Other9";')],
  ['assets/logo.png', Buffer.from('pk_live_NotText')],
]);

describe('recoverSecrets', () => {
  it('finds each secret in the shipped code by its hash', () => {
    expect(recoverSecrets({ secrets: { VITE_MOONPAY_API_KEY: hash('pk_live_Real123') } }, files, {})).toEqual({ VITE_MOONPAY_API_KEY: 'pk_live_Real123' });
    expect(recoverSecrets({ secrets: { VITE_MOONPAY_API_KEY: hash('pk_test_Other9') } }, files, {})).toEqual({ VITE_MOONPAY_API_KEY: 'pk_test_Other9' });
  });

  it('gives an empty value for a secret the release did not have', () => {
    expect(recoverSecrets({ secrets: { VITE_MOONPAY_API_KEY: null } }, files, {})).toEqual({ VITE_MOONPAY_API_KEY: '' });
  });

  it('looks only in text files, and says so when the value is not there', () => {
    expect(() => recoverSecrets({ secrets: { VITE_MOONPAY_API_KEY: hash('pk_live_NotText') } }, files, {})).toThrow('was not found in the package');
  });

  it('takes a value from the environment only if it is the one the release used', () => {
    const inputs = { secrets: { VITE_MOONPAY_API_KEY: hash('pk_live_Real123') } };
    expect(recoverSecrets(inputs, new Map(), { VITE_MOONPAY_API_KEY: 'pk_live_Real123' })).toEqual({ VITE_MOONPAY_API_KEY: 'pk_live_Real123' });
    expect(() => recoverSecrets(inputs, files, { VITE_MOONPAY_API_KEY: 'pk_live_Wrong' })).toThrow('not the value this package was built with');
  });

  it('knows where every secret of the build sits', () => {
    expect(Object.keys(SECRET_PATTERNS).sort()).toEqual([...SECRETS].sort());
  });
});

describe('describeSource', () => {
  const gitWith = ({ tags = '', branches = '' }) => (command) => ({ stdout: command === 'tag' ? tags : branches });
  it('names the release tag when the commit carries it', () => {
    expect(describeSource('c'.repeat(40), '2.9.0', gitWith({ tags: 'v2.9.0\nother\n' }))).toEqual({ released: true, text: 'tag v2.9.0' });
  });
  it('names a branch of origin, not a release, when the commit is untagged', () => {
    expect(describeSource('c'.repeat(40), '2.9.0', gitWith({ branches: '  origin/development\n  origin/x\n' })).text).toBe('origin/development, not tagged v2.9.0 in this clone');
  });
  it('warns when the commit is on nothing of origin, such as a fork\'s commit', () => {
    const source = describeSource('c'.repeat(40), '2.9.0', gitWith({ tags: 'v2.8.0\n' }));
    expect(source.released).toBe(false);
    expect(source.text).toMatch(/^WARNING: .*not that Gero released it/);
  });
});

describe('the pinned build environment', () => {
  const ciCd = readFileSync(new URL('../.github/workflows/ci-cd.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const store = readFileSync(new URL('../.github/workflows/chrome-web-store.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

  it('is an image pinned by digest, on the Node the release builds with', () => {
    expect(BUILD_IMAGE).toMatch(/^node:(\d+\.\d+\.\d+)-bookworm-slim@sha256:[0-9a-f]{64}$/);
    const node = /^node:(\d+\.\d+\.\d+)/.exec(BUILD_IMAGE)[1];
    expect([...ciCd.matchAll(/node-version: '([^']+)'/g)].map(match => match[1])).toEqual([node]);
    expect(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).engines.node).toContain(node);
  });

  it('gives Node the same heap wherever a production build runs', () => {
    expect(BUILD_NODE_OPTIONS).toMatch(/^--max-old-space-size=\d+ --max-semi-space-size=\d+$/);
    const elsewhere = [
      '.github/workflows/ci-cd.yml',
      '.github/workflows/chrome-web-store.yml',
      '.github/workflows/reproducible-build.yml',
      '.github/workflows/dev-bundle-gate.yml',
      'scripts/build-isolated-extension.mjs',
    ];
    for (const file of elsewhere) {
      const text = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
      const found = [...text.matchAll(/--max-old-space-size=\d+(?: --max-semi-space-size=\d+)?/g)].map(match => match[0]);
      expect([...new Set(found)], file).toEqual([BUILD_NODE_OPTIONS]);
    }
  });

  it('packs the release with the deterministic ZIP and records its inputs in the package', () => {
    expect(ciCd).not.toMatch(/\bzip -q?r/);
    expect(ciCd).toContain('node scripts/release-zip.mjs pack extension');
    expect(ciCd).toContain('node scripts/release-inputs.mjs write --env .env.production --commit "$GITHUB_SHA" --out extension/build-inputs.json');
  });

  it('rebuilds every candidate independently before the upload can run', () => {
    expect(store).toContain('node scripts/reproduce-release.mjs');
    expect(/submit:\n(?:.*\n)*?\s+needs: \[([^\]]+)\]/.exec(store)?.[1].split(',').map(name => name.trim())).toContain('rebuild');
  });
});
