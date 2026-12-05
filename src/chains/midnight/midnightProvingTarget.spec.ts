import { describe, it, expect } from 'vitest';
import { Network } from '@/models/types';
import { DEFAULT_LOCAL_PROOF_SERVER_URL_LEDGER9, getMidnightEndpoints } from '@/chains/midnight/midnightConfig';
import {
  DappProvingUnavailableError,
  describeDappProvingFailure,
  describeDappProvingUnreachable,
  isLoopbackProverUrl,
  localUrlForNetwork,
  resolveDappProvingTarget,
  resolveProvingTarget,
} from './midnightProvingTarget';
import type { ProofServerPreference } from './midnightProvingTarget';

const CONSENT = { version: 4, provider: 'zkpaas', acceptedAt: 1 };

const base: ProofServerPreference = {
  mode: 'remote',
  localUrl: 'http://localhost:6300',
  localUrlLedger9: 'http://localhost:6301',
  zkpaasUrl: '',
  zkpaasApiKey: '',
  zkpaasApiSecret: '',
};

describe('resolveProvingTarget', () => {
  it('maps local mode to the stored local URL with a strict health check', () => {
    expect(resolveProvingTarget(Network.PREPROD, { ...base, mode: 'local', localUrl: 'http://127.0.0.1:6300' }))
      .toEqual({ kind: 'server', mode: 'local', url: 'http://127.0.0.1:6300', lenientHealth: false });
  });

  it('maps a keyed zkPaaS selection to the Arkhia endpoint with auth headers', () => {
    const target = resolveProvingTarget(Network.PREPROD, { ...base, mode: 'zkpaas', zkpaasApiKey: 'k', zkpaasApiSecret: 's' });
    expect(target.kind).toBe('server');
    if (target.kind !== 'server') return;
    expect(target.mode).toBe('zkpaas');
    expect(target.url).toBe(getMidnightEndpoints(Network.PREPROD)!.zkpaasProofServerUrl);
    expect(target.headers).toEqual({ 'x-api-key': 'k', 'x-api-secret': 's' });
    expect(target.lenientHealth).toBe(true);
  });

  it('reports zkPaaS without a key or override URL as unconfigured instead of throwing', () => {
    expect(resolveProvingTarget(Network.PREPROD, { ...base, mode: 'zkpaas' }))
      .toMatchObject({ kind: 'unconfigured', mode: 'zkpaas', reason: 'zkpaas-unconfigured' });
  });

  it('picks the local server by the network’s ledger, with nothing to switch', () => {
    // One server per circuit family. The network chooses; there is no profile
    // a user can leave on the wrong setting.
    expect(resolveProvingTarget(Network.PREVIEW, { ...base, mode: 'local' }))
      .toMatchObject({ kind: 'server', mode: 'local', url: 'http://localhost:6301' });
    expect(resolveProvingTarget(Network.MAINNET, { ...base, mode: 'local' }))
      .toMatchObject({ kind: 'server', mode: 'local', url: 'http://localhost:6300' });
    expect(resolveProvingTarget(Network.PREPROD, { ...base, mode: 'local' }))
      .toMatchObject({ kind: 'server', mode: 'local', url: 'http://localhost:6300' });
    expect(localUrlForNetwork('midnight-preview', base)).toBe('http://localhost:6301');
    expect(localUrlForNetwork(Network.MAINNET, base)).toBe('http://localhost:6300');
  });

  it('reports a missing ledger-9 URL as unconfigured rather than falling back to the ledger-8 server', () => {
    // A ledger-8 server cannot prove preview; silently using it would fail
    // late with an opaque prover error instead of early with a clear one.
    expect(resolveProvingTarget(Network.PREVIEW, { ...base, mode: 'local', localUrlLedger9: '' }))
      .toMatchObject({ kind: 'unconfigured', mode: 'local', reason: 'local-url-missing' });
    expect(resolveProvingTarget(Network.PREVIEW, { ...base, mode: 'local', localUrlLedger9: undefined }))
      .toMatchObject({ kind: 'unconfigured', reason: 'local-url-missing' });
    // Ledger 8 is unaffected by the ledger-9 slot.
    expect(resolveProvingTarget(Network.MAINNET, { ...base, mode: 'local', localUrlLedger9: '' }))
      .toMatchObject({ kind: 'server', url: 'http://localhost:6300' });
  });

  it('maps remote mode to Gero Cloud', () => {
    expect(resolveProvingTarget(Network.PREPROD, base)).toEqual({ kind: 'cloud' });
  });
});

describe('resolveDappProvingTarget', () => {
  it('falls back to the network default proof server when the user is on Gero Cloud', () => {
    // Gero Cloud only proves whole wallet-built txs; a dapp's per-circuit
    // /prove has to go to a real proof server — the same URL
    // getConfiguration() already advertises in this mode.
    expect(resolveDappProvingTarget(Network.PREPROD, base, CONSENT)).toEqual({
      url: getMidnightEndpoints(Network.PREPROD)!.defaultProofServerUrl,
      source: 'default',
    });
  });

  it('uses the local server verbatim in local mode', () => {
    expect(resolveDappProvingTarget(Network.PREPROD, { ...base, mode: 'local' }, CONSENT))
      .toEqual({ url: 'http://localhost:6300', headers: undefined, source: 'local' });
  });

  it('passes zkPaaS credentials through as headers (never to the page — the caller keeps them)', () => {
    const target = resolveDappProvingTarget(Network.MAINNET, { ...base, mode: 'zkpaas', zkpaasApiKey: 'key' }, CONSENT);
    expect(target.source).toBe('zkpaas');
    expect(target.headers).toEqual({ 'x-api-key': 'key' });
  });

  it('throws an actionable error when zkPaaS is selected but not configured', () => {
    expect(() => resolveDappProvingTarget(Network.PREPROD, { ...base, mode: 'zkpaas' }, CONSENT))
      .toThrow(DappProvingUnavailableError);
    expect(() => resolveDappProvingTarget(Network.PREPROD, { ...base, mode: 'zkpaas' }, CONSENT))
      .toThrow(/Arkhia API key/);
  });

  it('throws when the network has no Midnight endpoints at all', () => {
    expect(() => resolveDappProvingTarget('not-a-midnight-network', base, CONSENT)).toThrow(DappProvingUnavailableError);
  });

  it('falls back to the ledger-9 default proof server for preview on Gero Cloud', () => {
    expect(resolveDappProvingTarget(Network.PREVIEW, base, CONSENT))
      .toEqual({ url: DEFAULT_LOCAL_PROOF_SERVER_URL_LEDGER9, source: 'default' });
  });

  it('delegates preview dapp proofs to the ledger-9 local server', () => {
    expect(resolveDappProvingTarget(Network.PREVIEW, { ...base, mode: 'local' }, CONSENT))
      .toMatchObject({ url: 'http://localhost:6301', source: 'local' });
  });

  it('explains a missing ledger-9 URL in terms of the setting to add', () => {
    expect(() => resolveDappProvingTarget(Network.PREVIEW, { ...base, mode: 'local', localUrlLedger9: '' }, CONSENT))
      .toThrow(/no local proof server URL for Midnight Preview \(ledger 9\).*proof-server settings/);
  });
});

describe('describeDappProvingFailure', () => {
  it('tells a Gero Cloud user to start a local proof server', () => {
    const text = describeDappProvingFailure({ url: 'http://localhost:6300', source: 'default' }, 'HTTP 503');
    expect(text).toContain('http://localhost:6300');
    expect(text).toContain('HTTP 503');
    expect(text).toMatch(/Start a local Midnight proof server/);
  });

  it('points a zkPaaS user at their API key without echoing the URL', () => {
    const text = describeDappProvingFailure({ url: 'https://starter.arkhia.io/x/secret-key', source: 'zkpaas', headers: {} }, 'HTTP 401');
    expect(text).toContain('HTTP 401');
    expect(text).toMatch(/API key/);
    expect(text).not.toContain('secret-key');
  });

  it('tells a local-mode user to check the server or the setting', () => {
    const text = describeDappProvingFailure({ url: 'http://127.0.0.1:6300', source: 'local' }, 'network error');
    expect(text).toContain('http://127.0.0.1:6300');
    expect(text).toMatch(/running/);
  });
});

describe('describeDappProvingUnreachable', () => {
  it('explains Gero Cloud, the probed URL and both fixes for the default fallback', () => {
    const text = describeDappProvingUnreachable({ url: 'http://localhost:6300', source: 'default' });
    expect(text).toMatch(/Gero Cloud, which only proves transactions the wallet builds itself/);
    expect(text).toContain('looked for a local proof server at http://localhost:6300 and got no answer');
    expect(text).toMatch(/midnightntwrk\/proof-server/);
    expect(text).toMatch(/choose a local proof server or Arkhia zkPaaS in GeroWallet's Midnight proof-server settings/);
  });

  it('names the configured local server', () => {
    const text = describeDappProvingUnreachable({ url: 'http://127.0.0.1:6300', source: 'local' });
    expect(text).toContain('local proof server at http://127.0.0.1:6300 did not answer');
  });

  it('points a zkPaaS user at the key and endpoint without echoing the URL', () => {
    const text = describeDappProvingUnreachable({ url: 'https://starter.arkhia.io/x/secret-key', source: 'zkpaas', headers: {} });
    expect(text).toMatch(/Arkhia zkPaaS did not answer/);
    expect(text).toMatch(/API key and endpoint/);
    expect(text).not.toContain('secret-key');
  });
});

describe('PRIV-01 proving boundaries', () => {
  it('only treats a loopback URL as local', () => {
    for (const url of ['http://localhost:6300', 'http://127.0.0.1:6300', 'http://[::1]:6300', 'https://localhost:6301']) {
      expect(isLoopbackProverUrl(url)).toBe(true);
    }
    for (const url of ['https://abc.trycloudflare.com', 'http://192.168.1.20:6300', 'https://prover.example', 'http://localhost.evil.example', 'ftp://localhost', 'nope']) {
      expect(isLoopbackProverUrl(url)).toBe(false);
    }
  });

  it('refuses a non-loopback "local" server for the wallet and for dapps', () => {
    const ps = { ...base, mode: 'local' as const, localUrl: 'https://abc.trycloudflare.com' };
    expect(resolveProvingTarget(Network.PREPROD, ps)).toEqual({
      kind: 'unconfigured', mode: 'local', url: 'https://abc.trycloudflare.com', reason: 'local-url-not-loopback',
    });
    expect(() => resolveDappProvingTarget(Network.PREPROD, ps, CONSENT)).toThrow(/must run on this computer/);
  });

  it('requires zkPaaS consent before a dapp proof goes to Arkhia', () => {
    const ps = { ...base, mode: 'zkpaas' as const, zkpaasApiKey: 'key' };
    expect(() => resolveDappProvingTarget(Network.MAINNET, ps, null)).toThrow(DappProvingUnavailableError);
    expect(() => resolveDappProvingTarget(Network.MAINNET, ps, { version: 4, provider: 'cloud', acceptedAt: 1 })).toThrow(/Arkhia/);
    expect(resolveDappProvingTarget(Network.MAINNET, ps, CONSENT).source).toBe('zkpaas');
  });
});

describe('resolveDappProvingTarget with the browser prover', () => {
  const offer = { offered: true, threadedOffered: true, shieldedHosted: false };

  it('is identical to today when the argument is absent or the flag is off, for every mode', () => {
    for (const ps of [base, { ...base, mode: 'local' as const, localEngine: 'browser' as const }, { ...base, mode: 'zkpaas' as const, zkpaasApiKey: 'k' }]) {
      const today = resolveDappProvingTarget(Network.PREPROD, ps, CONSENT);
      expect(resolveDappProvingTarget(Network.PREPROD, ps, CONSENT, undefined)).toEqual(today);
      expect(resolveDappProvingTarget(Network.PREPROD, ps, CONSENT, { ...offer, offered: false, localServerAnswers: false })).toEqual(today);
    }
  });

  it('keeps today\'s thrown errors when the flag is off', () => {
    const off = { ...offer, offered: false };
    expect(() => resolveDappProvingTarget(Network.MAINNET, { ...base, mode: 'zkpaas', zkpaasApiKey: 'k' }, null, off)).toThrow(DappProvingUnavailableError);
    expect(() => resolveDappProvingTarget(Network.PREPROD, { ...base, mode: 'local', localUrl: 'https://x.trycloudflare.com' }, CONSENT, off)).toThrow(/must run on this computer/);
  });

  it('routes local + localEngine browser to the browser when threaded proving is offered', () => {
    const ps = { ...base, mode: 'local' as const, localEngine: 'browser' as const };
    expect(resolveDappProvingTarget(Network.PREVIEW, ps, CONSENT, offer)).toEqual({ url: '', source: 'browser', shieldedHosted: false });
    expect(resolveDappProvingTarget(Network.PREVIEW, ps, CONSENT, { ...offer, shieldedHosted: true })).toEqual({ url: '', source: 'browser', shieldedHosted: true });
    expect(resolveDappProvingTarget(Network.PREVIEW, ps, CONSENT, { ...offer, threadedOffered: false })).toMatchObject({ source: 'local' });
  });

  it('routes remote mode to the browser only when no local server answers', () => {
    expect(resolveDappProvingTarget(Network.PREVIEW, base, CONSENT, { ...offer, localServerAnswers: false })).toEqual({ url: '', source: 'browser', shieldedHosted: false });
    expect(resolveDappProvingTarget(Network.PREVIEW, base, CONSENT, { ...offer, localServerAnswers: true })).toMatchObject({ source: 'default' });
    expect(resolveDappProvingTarget(Network.PREVIEW, base, CONSENT, offer)).toMatchObject({ source: 'default' });
  });

  it('never routes zkPaaS to the browser', () => {
    const ps = { ...base, mode: 'zkpaas' as const, zkpaasApiKey: 'k' };
    expect(resolveDappProvingTarget(Network.MAINNET, ps, CONSENT, { ...offer, localServerAnswers: false })).toMatchObject({ source: 'zkpaas' });
  });

  it('falls back to today when the network cannot prove on the device', () => {
    expect(() => resolveDappProvingTarget('not-a-midnight-network', base, CONSENT, { ...offer, localServerAnswers: false })).toThrow(DappProvingUnavailableError);
  });

  it('describes a browser target without an empty URL', () => {
    const t = { url: '', source: 'browser' as const };
    const failure = describeDappProvingFailure(t, 'out of memory');
    expect(failure).toContain('out of memory');
    expect(failure).toContain('in this browser');
    expect(failure).not.toMatch(/at\s*\)|at  /);
    const unreachable = describeDappProvingUnreachable(t);
    expect(unreachable).toMatch(/browser/);
    expect(unreachable).not.toContain('at  ');
  });
});
