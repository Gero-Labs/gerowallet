// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { DappProvingTarget } from '@/chains/midnight/midnightProvingTarget';
import { DAPP_PROVING_PARK_MS, ProvingPark, ProvingParkCancelled, ProvingParkRevoked } from './midnightProvingPark';
import type { ParkAnswer, ParkDeps, ProvingParkPayload } from './midnightProvingPark';

const target: DappProvingTarget = { url: 'http://localhost:6300', source: 'default' };
class Down extends Error {}

function harness(opts: { preflight?: boolean[]; answers?: ParkAnswer[]; allowed?: () => boolean } = {}) {
  const preflights = [...(opts.preflight ?? [])];
  const preflighted: DappProvingTarget[] = [];
  const answers = [...(opts.answers ?? [])];
  const prompts: ProvingParkPayload[] = [];
  let clock = 1_000;
  const pendingResolvers: Array<(a: ParkAnswer) => void> = [];
  const deps: ParkDeps = {
    preflight: async (t) => { preflighted.push(t); return preflights.length ? preflights.shift()! : true; },
    prompt: async (_ctx, payload) => {
      prompts.push(payload);
      if (answers.length) return answers.shift()!;
      return new Promise<ParkAnswer>((resolve) => { pendingResolvers.push(resolve); });
    },
    isUnreachable: (e) => e instanceof Down,
    allowed: opts.allowed ?? (() => true),
    now: () => clock,
  };
  return { deps, prompts, preflighted, pendingResolvers, advance: (ms: number) => { clock += ms; }, park: new ProvingPark(deps) };
}

const ctx = (tabId = 1) => ({ origin: 'https://dapp.example', tabId, resolveTarget: async () => target });

describe('ProvingPark.run', () => {
  it('runs the op straight away when the server answers', async () => {
    const h = harness();
    const op = vi.fn(async () => 'proof');
    await expect(h.park.run(ctx(), op)).resolves.toBe('proof');
    expect(op).toHaveBeenCalledTimes(1);
    expect(h.prompts).toEqual([]);
  });

  it('prompts when the preflight fails and retries after the user says retry', async () => {
    const h = harness({ preflight: [false, true], answers: ['retry'] });
    const op = vi.fn(async () => 'proof');
    await expect(h.park.run(ctx(), op)).resolves.toBe('proof');
    expect(h.prompts).toEqual([{ website: 'https://dapp.example', url: target.url, source: 'default', detail: 'no answer from http://localhost:6300/health', attempt: 1 }]);
    expect(op).toHaveBeenCalledTimes(1);
  });

  it('prompts when the op fails with a network error, and counts attempts', async () => {
    const h = harness({ answers: ['retry', 'retry'] });
    let calls = 0;
    const op = vi.fn(async () => {
      calls += 1;
      if (calls < 3) throw new Down(`network error contacting proof server /prove (${calls})`);
      return 'proof';
    });
    await expect(h.park.run(ctx(), op)).resolves.toBe('proof');
    expect(h.prompts.map((p) => [p.attempt, p.detail])).toEqual([
      [1, 'network error contacting proof server /prove (1)'],
      [2, 'network error contacting proof server /prove (2)'],
    ]);
  });

  it('rethrows non-network errors without prompting', async () => {
    const h = harness();
    const op = async () => { throw new Error('proof server /prove: HTTP 400'); };
    await expect(h.park.run(ctx(), op)).rejects.toThrow('HTTP 400');
    expect(h.prompts).toEqual([]);
  });

  it('turns cancel into ProvingParkCancelled carrying the detail', async () => {
    const h = harness({ preflight: [false], answers: ['cancel'] });
    const err = await h.park.run(ctx(), async () => 'x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProvingParkCancelled);
    expect((err as Error).message).toBe('no answer from http://localhost:6300/health');
  });

  it('shares one prompt between concurrent proofs of the same site', async () => {
    const h = harness({ preflight: [false, false, true, true] });
    const a = h.park.run(ctx(), async () => 'a');
    const b = h.park.run(ctx(), async () => 'b');
    await new Promise((r) => setTimeout(r, 0));
    expect(h.prompts).toHaveLength(1);
    expect(h.pendingResolvers).toHaveLength(1);
    h.pendingResolvers[0]('retry');
    await expect(a).resolves.toBe('a');
    await expect(b).resolves.toBe('b');
  });

  it('gives up after DAPP_PROVING_PARK_MS from the first failure', async () => {
    const h = harness({ preflight: [false, false] });
    // The user comes back to the prompt after the window has passed.
    h.deps.prompt = async (_c, payload) => { h.prompts.push(payload); h.advance(DAPP_PROVING_PARK_MS + 1); return 'retry'; };
    const err = await h.park.run(ctx(), async () => 'x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProvingParkCancelled);
    expect(h.prompts).toHaveLength(1);
  });

  it('cancelTab cancels the prompt parked for that tab', async () => {
    const h = harness({ preflight: [false] });
    const run = h.park.run(ctx(9), async () => 'x');
    await new Promise((r) => setTimeout(r, 0));
    h.park.cancelTab(9);
    await expect(run).rejects.toBeInstanceOf(ProvingParkCancelled);
  });

  it('cancelOrigin cancels the prompt parked for that site only, and origins() lists parked sites', async () => {
    const h = harness({ preflight: [false, false] });
    const mine = h.park.run(ctx(9), async () => 'x');
    const theirs = h.park.run({ origin: 'https://other.example', tabId: 9, resolveTarget: async () => target }, async () => 'y');
    await new Promise((r) => setTimeout(r, 0));
    expect(h.park.origins().sort()).toEqual(['https://dapp.example', 'https://other.example']);

    h.park.cancelOrigin('https://dapp.example');
    await expect(mine).rejects.toBeInstanceOf(ProvingParkCancelled);
    expect(h.park.origins()).toEqual(['https://other.example']);
    // Idempotent on a site with no prompt.
    expect(() => h.park.cancelOrigin('https://dapp.example')).not.toThrow();

    h.pendingResolvers[1]('retry');
    await expect(theirs).resolves.toBe('y');
  });

  it('never prompts for a site that already lost access: a later failure is revoked, not parked', async () => {
    let access = false;
    const h = harness({ preflight: [false], allowed: () => access });
    const op = vi.fn(async () => 'x');
    const err = await h.park.run(ctx(), op).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProvingParkRevoked);
    expect(err).not.toBeInstanceOf(ProvingParkCancelled);
    expect(h.prompts).toEqual([]);
    // A browser job of the revoked site that fails later does not open a prompt either.
    access = false;
    const browser = { url: '', source: 'browser' as const, shieldedHosted: false };
    const failing = h.park.run({ origin: 'https://dapp.example', tabId: 1, resolveTarget: async () => browser }, async () => { throw new Down('In-browser proving stopped: released'); });
    await expect(failing).rejects.toBeInstanceOf(ProvingParkRevoked);
    expect(h.prompts).toEqual([]);
  });

  it('a retry answered after the site lost access is not attempted', async () => {
    let access = true;
    const h = harness({ preflight: [false] });
    h.deps.allowed = () => access;
    const op = vi.fn(async () => 'x');
    const run = h.park.run(ctx(), op);
    await new Promise((r) => setTimeout(r, 0));
    expect(h.prompts).toHaveLength(1);
    access = false;
    h.pendingResolvers[0]('retry');
    await expect(run).rejects.toBeInstanceOf(ProvingParkRevoked);
    expect(op).not.toHaveBeenCalled();
  });

  it('a prompt cancelled because the site lost access ends revoked, not cancelled', async () => {
    let access = true;
    const h = harness({ preflight: [false] });
    h.deps.allowed = () => access;
    const run = h.park.run(ctx(), async () => 'x');
    await new Promise((r) => setTimeout(r, 0));
    access = false;
    h.park.cancelOrigin('https://dapp.example');
    await expect(run).rejects.toBeInstanceOf(ProvingParkRevoked);
  });

  it('treats a rejected prompt (panel error) as cancel', async () => {
    const h = harness({ preflight: [false] });
    h.deps.prompt = async () => { throw new Error('wallet_changed_during_request'); };
    await expect(h.park.run(ctx(), async () => 'x')).rejects.toBeInstanceOf(ProvingParkCancelled);
  });

  it('resolves the target again before every attempt and hands it to the op', async () => {
    const h = harness({ answers: ['retry'] });
    const browser: DappProvingTarget = { url: '', source: 'browser', shieldedHosted: false };
    const targets = [browser, target];
    const resolveTarget = vi.fn(async () => targets.shift()!);
    const seen: DappProvingTarget[] = [];
    const op = vi.fn(async (t: DappProvingTarget) => {
      seen.push(t);
      if (t.source === 'browser') throw new Down('In-browser proving stopped: released');
      return 'proof';
    });
    await expect(h.park.run({ origin: 'https://dapp.example', tabId: 1, resolveTarget }, op)).resolves.toBe('proof');
    expect(resolveTarget).toHaveBeenCalledTimes(2);
    expect(seen).toEqual([browser, target]);
    // The browser needs no server: only the second (server) target was health-checked.
    expect(h.preflighted).toEqual([target]);
  });

  it('never health-checks a browser target, and its prompt carries the failure, not an empty URL', async () => {
    const h = harness({ preflight: [false, false], answers: ['cancel'] });
    const browser: DappProvingTarget = { url: '', source: 'browser', shieldedHosted: false };
    const op = async () => { throw new Down('In-browser proving took too long'); };
    const err = await h.park.run({ origin: 'https://dapp.example', tabId: 1, resolveTarget: async () => browser }, op).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProvingParkCancelled);
    expect(h.preflighted).toEqual([]);
    expect(h.prompts).toEqual([{ website: 'https://dapp.example', url: '', source: 'browser', detail: 'In-browser proving took too long', attempt: 1 }]);
    expect(h.prompts[0].detail).not.toContain('/health');
  });
});
