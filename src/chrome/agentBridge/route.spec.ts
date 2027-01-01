import { describe, expect, it } from 'vitest';
import { AGENT_ROUTE_AUTO_PUSH_MS } from './config';
import { ASK_MODES, defaultAskMode, isAskMode, modeInForce, route, type AskDevice, type AskMode, type Presence, type Route } from './route';

const PRESENCE: readonly Presence[] = ['active', 'idle', 'locked'];
const WAITS = [0, AGENT_ROUTE_AUTO_PUSH_MS - 1, AGENT_ROUTE_AUTO_PUSH_MS, 10 * AGENT_ROUTE_AUTO_PUSH_MS];
const ASK_ON: readonly (AskDevice | undefined)[] = [undefined, 'computer', 'phone'];

/** What the design says, written out as a table: both devices usable, nothing asked for this one request. */
const BOTH_USABLE: Record<AskMode, (presence: Presence, waitedMs: number) => Route> = {
  computer: () => 'computer',
  phone: () => 'phone',
  both: () => 'both',
  // Here while the owner is at the computer; the phone when it is idle or locked; and the phone as
  // well once a request has waited unanswered here.
  auto: (presence, waitedMs) => (presence !== 'active' ? 'phone' : waitedMs >= AGENT_ROUTE_AUTO_PUSH_MS ? 'both' : 'computer'),
};

describe('where a payment request asks for approval', () => {
  it('follows the setting when both devices can be used', () => {
    for (const setting of ASK_MODES) for (const presence of PRESENCE) for (const waitedMs of WAITS) {
      expect(route({ setting, phoneUsable: true, computerUsable: true, presence, waitedMs }), `${setting} ${presence} ${waitedMs}`)
        .toBe(BOTH_USABLE[setting](presence, waitedMs));
    }
  });

  it('pins the rows of Auto', () => {
    const auto = (presence: Presence, waitedMs: number) => route({ setting: 'auto', phoneUsable: true, computerUsable: true, presence, waitedMs });
    expect(auto('active', 0)).toBe('computer');
    expect(auto('active', 19_999)).toBe('computer');
    expect(auto('active', 20_000)).toBe('both');
    expect(auto('idle', 0)).toBe('phone');
    expect(auto('locked', 0)).toBe('phone');
    // Away is away, however long the request has waited.
    expect(auto('idle', 60_000)).toBe('phone');
    expect(auto('locked', 60_000)).toBe('phone');
  });

  it('lets what the owner said for one request win over the setting', () => {
    for (const setting of ASK_MODES) for (const presence of PRESENCE) for (const waitedMs of WAITS) for (const askOn of ['computer', 'phone'] as const) {
      expect(route({ setting, askOn, phoneUsable: true, computerUsable: true, presence, waitedMs })).toBe(askOn);
    }
  });

  it('asks on the one device that can be used, whatever was chosen or said', () => {
    for (const setting of ASK_MODES) for (const presence of PRESENCE) for (const waitedMs of WAITS) for (const askOn of ASK_ON) {
      const row = `${setting} ${presence} ${waitedMs} ${askOn}`;
      // No phone that can show the request: the computer.
      expect(route({ setting, askOn, phoneUsable: false, computerUsable: true, presence, waitedMs }), row).toBe('computer');
      // The computer may not approve (a policy that requires the phone, or one that cannot be read): the phone.
      expect(route({ setting, askOn, phoneUsable: true, computerUsable: false, presence, waitedMs }), row).toBe('phone');
      // Neither: the computer, where the page says why nothing can approve.
      expect(route({ setting, askOn, phoneUsable: false, computerUsable: false, presence, waitedMs }), row).toBe('computer');
    }
  });
});

describe('the mode while the owner has not chosen', () => {
  it('is Computer with no signing phone, and Auto once one is paired', () => {
    expect(defaultAskMode(false)).toBe('computer');
    expect(defaultAskMode(true)).toBe('auto');
  });
});

describe('the mode in force', () => {
  it('is the chosen one while both devices can be used', () => {
    for (const mode of ASK_MODES) expect(modeInForce(mode, { phone: true, computer: true })).toBe(mode);
  });

  it('is the one device that can be used, whatever was chosen', () => {
    for (const mode of ASK_MODES) {
      expect(modeInForce(mode, { phone: false, computer: true })).toBe('computer');
      expect(modeInForce(mode, { phone: true, computer: false })).toBe('phone');
      expect(modeInForce(mode, { phone: false, computer: false })).toBe('computer');
    }
  });
});

describe('a stored mode', () => {
  it('is one of the four and nothing else', () => {
    for (const mode of ASK_MODES) expect(isAskMode(mode)).toBe(true);
    for (const other of ['', 'Auto', 'desktop', null, undefined, 1, {}, ['auto']]) expect(isAskMode(other)).toBe(false);
  });
});
