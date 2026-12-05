// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { reactive } from 'vue';
import { releaseRevokedProvingOrigins, watchMidnightProvingAccess } from './midnightProvingAccess';

const A = 'https://a.example';
const B = 'https://b.example';

function harness(inFlight: string[], dapps: Array<{ domain: string }> = [{ domain: A }, { domain: B }]) {
  const state = reactive({ connectedDapps: dapps as Array<{ domain: string }> | undefined, isLocked: false });
  const release = vi.fn();
  const deps = {
    origins: () => inFlight,
    allowed: (origin: string) => !state.isLocked && (state.connectedDapps ?? []).some((d) => d.domain === origin),
    release,
  };
  const stop = watchMidnightProvingAccess(state, deps);
  return { state, release, stop };
}

describe('releaseRevokedProvingOrigins', () => {
  it('releases each in-flight origin that is no longer allowed, once', () => {
    const release = vi.fn();
    const released = releaseRevokedProvingOrigins({ origins: () => [A, B, A], allowed: (o) => o === B, release });
    expect(released).toEqual([A]);
    expect(release.mock.calls).toEqual([[A]]);
  });

  it('a release that throws does not stop the others', () => {
    const release = vi.fn((origin: string) => { if (origin === A) throw new Error('boom'); });
    expect(releaseRevokedProvingOrigins({ origins: () => [A, B], allowed: () => false, release })).toEqual([A, B]);
    expect(release).toHaveBeenCalledTimes(2);
  });
});

describe('watchMidnightProvingAccess', () => {
  it('disconnecting one site (the connected-sites list) releases that site only', () => {
    const h = harness([A, B]);
    h.state.connectedDapps = [{ domain: B }];
    expect(h.release.mock.calls).toEqual([[A]]);
    h.stop();
  });

  it('a logout or wallet switch (the list emptied) releases every site with work in flight', () => {
    const h = harness([A, B]);
    h.state.connectedDapps = [];
    expect(h.release.mock.calls.map(([o]) => o).sort()).toEqual([A, B]);
    h.stop();
  });

  it('an in-place removal from the list is seen too', () => {
    const h = harness([A]);
    h.state.connectedDapps!.splice(0, 1);
    expect(h.release.mock.calls).toEqual([[A]]);
    h.stop();
  });

  it('locking the wallet releases every site; unlocking releases nothing', () => {
    const h = harness([A, B]);
    h.state.isLocked = true;
    expect(h.release).toHaveBeenCalledTimes(2);
    h.release.mockClear();
    h.state.isLocked = false;
    expect(h.release).not.toHaveBeenCalled();
    h.stop();
  });

  it('a newly connected site releases nothing', () => {
    const h = harness([A], [{ domain: A }]);
    h.state.connectedDapps = [{ domain: A }, { domain: B }];
    expect(h.release).not.toHaveBeenCalled();
    h.stop();
  });
});
