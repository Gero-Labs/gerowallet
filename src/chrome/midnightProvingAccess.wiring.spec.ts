import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Source tripwires: the background releases a site's DApp proving work from
// one place (releaseMidnightProvingOrigin), on every loss of access the store
// sees (watchMidnightProvingAccess over walletStore) and when the proving gate
// refuses a request. Line endings normalized for a CRLF checkout.
const bg = readFileSync(join(__dirname, 'background.ts'), 'utf8').replace(/\r\n/g, '\n');

function fn(name: string): string {
  const start = bg.indexOf(`function ${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  return bg.slice(start, bg.indexOf('\n}\n', start));
}

describe('a site that loses access loses its DApp proving work', () => {
  it('the release drops queued jobs, uploads, staged rows and a parked prompt', () => {
    const body = fn('releaseMidnightProvingOrigin');
    expect(body).toContain('dropDappJobsForOrigin(origin)');
    expect(body).toContain('midnightProvingUploads?.dropOrigin(origin)');
    expect(body).toContain('void deleteDappJobsForOrigin(origin).catch(() => undefined)');
    expect(body).toContain('midnightProvingPark?.cancelOrigin(origin)');
  });

  it('the release withdraws the site\'s side-panel prompt and its badge count', () => {
    const body = fn('releaseMidnightProvingOrigin');
    expect(body).toContain("takeParkedSiteRequests(pendingDAppRequests, 'midnight_provingServer', origin)");
    expect(body).toContain('entry.resolve({ error: ');
    expect(body).toContain('syncDappRequestBadge();');
    // The panel drops a prompt the worker no longer holds (dapp-live).
    expect(body).toContain("postMessage({ type: 'dapp-live', requestIds: panelLiveRequestIds(pendingDAppRequests, tabId) })");
  });

  it('the gate\'s question is asked in one place, by the watch, the park and a failed proof', () => {
    expect(fn('midnightProvingAllowed')).toContain('return !walletStore.isLocked && WalletStore.isWhitelisted(origin);');
    expect(fn('loadMidnightProvingPark')).toContain('allowed: midnightProvingAllowed,');
    const handler = fn('handleMidnightDappProving');
    expect(handler).toContain('midnightDappProving.dappProvingFailure(error, midnightProvingAllowed(origin))');
    // One answer on every path: the success reply, or the one in the outer catch.
    expect(handler.match(/sendResponse\(/g)).toHaveLength(2);
    expect(handler).toContain('error: midnightApiError(failure.code, failure.message ?? getErrorMessage(error))');
  });

  it('the background store is watched with the gate\'s own question, over every origin with work in flight', () => {
    const start = bg.indexOf('watchMidnightProvingAccess(walletStore, {');
    expect(start).toBeGreaterThan(-1);
    const call = bg.slice(start, bg.indexOf('\n});\n', start));
    expect(call).toContain('dappJobOrigins()');
    expect(call).toContain('midnightProvingUploads?.origins()');
    expect(call).toContain('midnightProvingPark?.origins()');
    expect(call).toContain('allowed: midnightProvingAllowed,');
    expect(call).toContain('release: releaseMidnightProvingOrigin');
  });

  it('the proving gate releases a refused origin through the same helper', () => {
    const gate = fn('requireMidnightProvingOrigin');
    expect(gate).toContain('releaseMidnightProvingOrigin(origin)');
    expect(gate).not.toContain('dropDappJobsForOrigin(');
  });
});
