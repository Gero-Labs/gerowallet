import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { extensionIdForKey, inspectReleaseArtifact } from './check-release-artifact.mjs';
import { browserFiles, ownershipFixture, retiredGpuFiles, retiredNativeFiles } from './ownership-package.fixture.mjs';

let directory;
const key = Buffer.from('synthetic-public-manifest-key').toString('base64');
const options = { expectedVersion: '3.0.0', expectedId: extensionIdForKey(key), env: {} };
const write = (name, contents) => { mkdirSync(dirname(join(directory, name)), { recursive: true }); writeFileSync(join(directory, name), contents); };
const updateManifest = change => {
  const manifest = JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8'));
  change(manifest);
  write('manifest.json', JSON.stringify(manifest));
};

describe('release artifact gate', () => {
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'gero-release-'));
    write('manifest.json', JSON.stringify({
      manifest_version: 3, version: '3.0.0', key,
      background: { service_worker: './background/index.js' },
      options_page: 'index.html', side_panel: { default_path: 'sidepanel/index.html' },
      content_security_policy: { extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; form-action 'none'; base-uri 'none';" },
      web_accessible_resources: [{ resources: ['assets/*.wasm'], matches: ['<all_urls>'] }],
    }));
    write('background/index.js', 'export {};');
    write('assets/app.js', 'export {};');
    write('assets/app.css', 'body { color: black; }');
    write('assets/crypto.wasm', Buffer.from([0, 97, 115, 109]));
    write('index.html', '<script type="module" src="./assets/app.js"></script><link rel="stylesheet" href="./assets/app.css">');
    write('sidepanel/index.html', '<script type="module" src="../assets/app.js"></script>');
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  it('records hashes and verifies version, identity, both UIs and packaged WASM', () => {
    const report = inspectReleaseArtifact(directory, options);
    expect(report.problems).toEqual([]);
    expect(report.identityVerified).toBe(true);
    expect(report.checksums['assets/app.js']).toMatch(/^[a-f0-9]{64}$/);
    expect(report.wasmFiles).toEqual(['assets/crypto.wasm']);
  });

  // Gero 2.8.2 passed every gate and the store refused it: "More than one manifest found in
  // package: manifest.json, ownership/assets/manifest.json".
  it.each(['ownership/assets/manifest.json', 'assets/manifest.json', 'vendor/deep/Manifest.JSON'])(
    'refuses a second manifest.json at %s, which the store would fail', file => {
      write(file, '{}');
      const problems = inspectReleaseArtifact(directory, options).problems.join(' | ');
      expect(problems).toContain(`one manifest.json; this one has `);
      expect(problems).toContain(file);
    });

  describe('ownership build opt-ins', () => {
    const browser = { VITE_OWNERSHIP_ENABLED: 'true' };
    const legacyNative = { ...browser, VITE_OWNERSHIP_NATIVE: 'true' };
    const parallel = { ...browser, VITE_OWNERSHIP_PARALLEL: '1' };
    const isolation = {
      cross_origin_embedder_policy: { value: 'require-corp' },
      cross_origin_opener_policy: { value: 'same-origin' },
    };
    const packageFiles = files => files.forEach(file => write('ownership/' + file, ownershipFixture(file)));
    const inspect = env => inspectReleaseArtifact(directory, { ...options, env }).problems;

    afterEach(() => vi.unstubAllEnvs());

    it('requires parallel CPU assets by default and honors a disabled custom build', () => {
      vi.stubEnv('VITE_OWNERSHIP_ENABLED', undefined);
      vi.stubEnv('VITE_OWNERSHIP_NATIVE', 'true');
      const inspectDefault = () => inspectReleaseArtifact(directory, { expectedVersion: options.expectedVersion }).problems;
      expect(inspectDefault()).toContainEqual(expect.stringContaining('ownership/runtime/msm-worker.js'));
      expect(inspectDefault()).toContainEqual(expect.stringContaining('ownership/runtime/proof-destination.wasm'));
      vi.stubEnv('VITE_OWNERSHIP_ENABLED', 'false');
      expect(inspectDefault()).toEqual([]);
    });

    it('reads release flags from the environment when no explicit env is passed', () => {
      vi.stubEnv('VITE_OWNERSHIP_ENABLED', 'true');
      const report = inspectReleaseArtifact(directory, { expectedVersion: options.expectedVersion });
      expect(report.problems).toContainEqual(expect.stringContaining('ownership/runtime/guard.js'));
    });

    it.each([{}, { VITE_OWNERSHIP_ENABLED: '1' }, { VITE_OWNERSHIP_NATIVE: 'true', VITE_OWNERSHIP_PARALLEL: '1' }])(
      'keeps ownership off without the exact master opt-in %j', env => {
        updateManifest(manifest => { manifest.optional_permissions = ['nativeMessaging']; });
        expect(inspect(env)).toEqual([]);
        write('ownership/stale.json', '{}');
        expect(inspect(env)).toContainEqual(expect.stringContaining('VITE_OWNERSHIP_ENABLED=true'));
      },
    );

    it('accepts a browser-only release, including unrelated optional Midnight access', () => {
      packageFiles(browserFiles);
      expect(inspect(browser)).toEqual([]);
      updateManifest(manifest => { manifest.optional_permissions = ['nativeMessaging']; });
      expect(inspect({ ...browser, VITE_OWNERSHIP_NATIVE: '1', VITE_OWNERSHIP_PARALLEL: 'true' })).toEqual([]);
    });

    it.each(browserFiles)('rejects a browser build missing %s', missing => {
      packageFiles(browserFiles.filter(name => name !== missing));
      expect(inspect(browser)).toEqual([expect.stringContaining('ownership/' + missing)]);
    });

    it.each(retiredNativeFiles)('rejects retired %s even when the old flag is set', file => {
      packageFiles([...browserFiles, file]);
      updateManifest(manifest => { manifest.optional_permissions = ['nativeMessaging']; });
      expect(inspect(legacyNative)).toEqual([expect.stringContaining(file)]);
      expect(inspect(browser)).toEqual([expect.stringContaining(file)]);
    });

    it.each(retiredNativeFiles)('rejects retired %s outside ownership/ even in a disabled build', file => {
      write('assets/' + file, 'fixture');
      expect(inspect({})).toEqual([expect.stringContaining(file)]);
    });

    it('rejects a bundled connection to the retired host but allows old pairing data cleanup', () => {
      write('background/index.js', "removePrivate('io.gerowallet.ownership.pairing.v1');");
      expect(inspect({})).toEqual([]);
      write('background/index.js', "chrome.runtime.connectNative('io.gerowallet.ownership');");
      expect(inspect({})).toEqual([expect.stringContaining('retired native ownership host')]);
    });

    it.each([...retiredGpuFiles, 'runtime/extra.js', 'runtime/sub/module.wasm', 'assets/extra.js'])(
      'rejects unexpected ownership asset %s even with CPU isolation enabled', file => {
        packageFiles([...browserFiles, file]);
        expect(inspect(browser)).toEqual([expect.stringContaining(file)]);
        updateManifest(manifest => Object.assign(manifest, isolation));
        expect(inspect(parallel)).toEqual([expect.stringContaining(file)]);
      },
    );

    it('rejects a changed or empty CPU guard', () => {
      packageFiles(browserFiles);
      write('ownership/runtime/guard.js', 'self.onmessage = () => navigator.gpu.requestAdapter();');
      expect(inspect(browser)).toEqual([expect.stringContaining('Unrecognized ownership CPU worker')]);
      write('ownership/runtime/guard.js', '');
      expect(inspect(browser)).toEqual([expect.stringContaining('Missing or empty ownership asset')]);
    });

    it.each(['openOwnershipGPU', 'createOwnershipMSM', 'finishOwnershipMSM', 'ownershipCurveWGSL', 'msmPort'])(
      'rejects the retired %s bridge in a renamed bundle', api => {
        write('assets/extra.js', 'self.' + api + ' = () => {};');
        expect(inspect({})).toEqual([expect.stringContaining('retired ownership GPU bridge')]);
      },
    );

    it('never requires native messaging even if the retired flag is set', () => {
      packageFiles(browserFiles);
      expect(inspect(legacyNative)).toEqual([]);
      updateManifest(manifest => { manifest.permissions = ['nativeMessaging']; });
      expect(inspect(legacyNative)).toEqual([expect.stringContaining('required permission')]);
    });

    it.each(Object.keys(isolation))('rejects unexpected, missing or wrong %s', policy => {
      updateManifest(manifest => { manifest[policy] = isolation[policy]; });
      expect(inspect({ VITE_OWNERSHIP_PARALLEL: '1' })).toEqual([expect.stringContaining(policy)]);
      packageFiles(browserFiles);
      expect(inspect(browser)).toEqual([expect.stringContaining(policy)]);
      updateManifest(manifest => { Object.assign(manifest, isolation); delete manifest[policy]; });
      expect(inspect(parallel)).toEqual([expect.stringContaining(policy)]);
      updateManifest(manifest => { manifest[policy] = { value: 'wrong' }; });
      expect(inspect(parallel)).toEqual([expect.stringContaining(policy)]);
    });

    it('allows parallel proving with optional Midnight access', () => {
      packageFiles(browserFiles);
      updateManifest(manifest => Object.assign(manifest, isolation, { optional_permissions: ['nativeMessaging'] }));
      expect(inspect(parallel)).toEqual([]);
    });
  });

  it.each([
    ['wrong version', manifest => { manifest.version = '2.7.3'; }],
    ['missing identity', manifest => { delete manifest.key; }],
    ['wrong identity', manifest => { manifest.key = Buffer.from('other-key').toString('base64'); }],
    ['remote worker', manifest => { manifest.background.service_worker = 'https://example.org/worker.js'; }],
    ['worker format changed', manifest => { manifest.background.type = 'module'; }],
    ['missing side panel', manifest => { manifest.side_panel.default_path = 'absent.html'; }],
    ['remote scripts permitted', manifest => { manifest.content_security_policy.extension_pages = "script-src 'self' https:; object-src 'none'"; }],
    ['eval permitted', manifest => { manifest.content_security_policy.extension_pages = "script-src 'self' 'unsafe-eval'; object-src 'none'"; }],
    ['duplicate CSP directive', manifest => { manifest.content_security_policy.extension_pages = "script-src https:; script-src 'self'; object-src 'none'"; }],
    ['script element override', manifest => { manifest.content_security_policy.extension_pages += 'script-src-elem https:;'; }],
    ['form posts permitted', manifest => { manifest.content_security_policy.extension_pages = manifest.content_security_policy.extension_pages.replace("form-action 'none'", 'form-action https:'); }],
    ['base element permitted', manifest => { manifest.content_security_policy.extension_pages = manifest.content_security_policy.extension_pages.replace("base-uri 'none'", "base-uri 'self'"); }],
    ['resource outside package', manifest => { manifest.web_accessible_resources[0].resources = ['../secret.wasm']; }],
  ])('rejects %s', (_name, change) => {
    updateManifest(change);
    expect(inspectReleaseArtifact(directory, options).ok).toBe(false);
  });

  it.each([
    ['index.html', '<script src="https://cdn.example.org/app.js"></script>'],
    ['sidepanel/index.html', '<script src="../assets/missing.js"></script>'],
    ['index.html', '<script>runCode()</script>'],
    ['assets/app.js', 'import("https://example.org/code.js")'],
    ['old-release.zip', 'stale archive'],
    ['assets/app.js', 'const GEROVAULT_FORCED_ON = true;'],
    ['background/index.js', 'var env = { "VITE_GEROVAULT_FORCE_ON": "true" };'],
  ])('rejects malformed executable or stale packaged content in %s', (file, content) => {
    write(file, content);
    expect(inspectReleaseArtifact(directory, options).ok).toBe(false);
  });

  it.each([
    'assets/signedResponse.vectors.json',
    'assets/xprove-vectors.json',
    'scripts/signed-response-vectors.mjs',
    'spikes/notify-b0/run.mjs',
    'assets/__fixtures__/bindingVectors.ts',
    'test/invite-vectors.json',
  ])('rejects even unreferenced test material copied to %s', file => {
    write(file, '{}');
    expect(inspectReleaseArtifact(directory, options).problems).toContain('Test material in the release directory: ' + file);
  });

  it('accepts the GeroVault test switch off, folded or read at run time', () => {
    write('assets/app.js', 'const GEROVAULT_FORCED_ON = false;');
    write('background/index.js', 'const GEROVAULT_FORCED_ON = __vite_import_meta_env__["VITE_GEROVAULT_FORCE_ON"] === "true";');
    expect(inspectReleaseArtifact(directory, options).problems).toEqual([]);
  });

  it('reports identity as unverified unless an expected release ID is supplied', () => {
    expect(inspectReleaseArtifact(directory, { expectedVersion: '3.0.0' }).identityVerified).toBe(false);
  });
});
