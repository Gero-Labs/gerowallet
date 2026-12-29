import { describe, expect, it } from 'vitest';
import type { RouteView } from '@/chrome/agentBridge/proposals';
import { amountUnits, askOptions, askReason, limitsDraft, limitsOf, purchaseUnits, sameLimits } from './agentSettings';

const t = (key: string, values?: Record<string, unknown>) => (values ? `${key} ${JSON.stringify(values)}` : key);
const route = (changes: Partial<RouteView> = {}): RouteView => ({ mode: 'auto', chosen: null, computer: 'ok', phone: 'ok', lacking: [], ...changes });

describe('limits as the owner types them', () => {
  it('shows stored limits in the coin, and none as empty fields', () => {
    expect(limitsDraft({ perPayment: '2500000', perDay: '10000000', recipients: ['addr1', 'addr2'] }))
      .toEqual({ perPayment: '2.5', perDay: '10', recipients: 'addr1\naddr2' });
    expect(limitsDraft(null)).toEqual({ perPayment: '', perDay: '', recipients: '' });
  });

  it('reads typed limits in the coin\'s smallest unit, an empty field as no limit, and a comma as the decimal sign', () => {
    expect(limitsOf({ perPayment: ' 2,5 ', perDay: '', recipients: ' addr1 \n\n addr2\n' }))
      .toEqual({ perPayment: '2500000', perDay: null, recipients: ['addr1', 'addr2'] });
    expect(limitsOf({ perPayment: '', perDay: '', recipients: '' })).toEqual({ perPayment: null, perDay: null, recipients: [] });
  });

  it('reads nothing from a field that is no amount, or a line that is no address', () => {
    for (const bad of ['0', '-1', 'ten', '1.2345678', '1e6', '123456789012']) {
      expect(amountUnits(bad)).toBeUndefined();
      expect(limitsOf({ perPayment: bad, perDay: '', recipients: '' })).toBeNull();
      expect(limitsOf({ perPayment: '', perDay: bad, recipients: '' })).toBeNull();
    }
    expect(limitsOf({ perPayment: '', perDay: '', recipients: 'addr1 addr2' })).toBeNull();
    expect(limitsOf({ perPayment: '', perDay: '', recipients: 'a'.repeat(129) })).toBeNull();
  });

  it('tells two sets of limits apart by what they hold, not by how they were typed', () => {
    const a = { perPayment: '1000000', perDay: null, recipients: ['addr1'] };
    expect(sameLimits(a, { perPayment: '1000000', perDay: null, recipients: ['addr1'] })).toBe(true);
    expect(sameLimits(a, { ...a, recipients: [] })).toBe(false);
    expect(sameLimits(a, null)).toBe(false);
    // No stored limits and "no limit" in every field are the same thing for the wallet's limits.
    expect(sameLimits(null, { perPayment: null, perDay: null, recipients: [] })).toBe(true);
  });

  it('reads a purchase limit the same way: empty for none, undefined for no amount', () => {
    expect(purchaseUnits('')).toBeNull();
    expect(purchaseUnits('1,5')).toBe('1500000');
    expect(purchaseUnits('0')).toBeUndefined();
  });
});

describe('Ask me on', () => {
  it('offers every mode while both devices can be asked, and only what can work otherwise', () => {
    expect(askOptions(route(), t).map(o => [o.value, o.disabled])).toEqual([['auto', false], ['computer', false], ['phone', false], ['both', false]]);
    expect(askOptions(route({ phone: 'none' }), t).map(o => [o.value, o.disabled])).toEqual([['auto', true], ['computer', false], ['phone', true], ['both', true]]);
    expect(askOptions(route({ computer: 'policy' }), t).map(o => [o.value, o.disabled])).toEqual([['auto', true], ['computer', true], ['phone', false], ['both', true]]);
  });

  it('puts "Same as all apps" first for one app\'s own setting, always there to go back to', () => {
    const options = askOptions(route({ phone: 'none' }), t, true);
    expect(options.map(o => o.value)).toEqual(['same', 'auto', 'computer', 'phone', 'both']);
    expect(options[0]).toMatchObject({ label: 'agentWallet.settings.same', disabled: false });
  });

  it('says why a device cannot be asked: this computer\'s reason first', () => {
    expect(askReason(route(), t)).toBe('');
    expect(askReason(route({ computer: 'policy', phone: 'none' }), t)).toBe('crossDevice.settings.policyRequireHint');
    expect(askReason(route({ computer: 'policy_unknown' }), t)).toBe('agentWallet.proposals.policyUnknown');
    expect(askReason(route({ computer: 'wallet' }), t)).toBe('agentWallet.proposals.needsPhone');
    expect(askReason(route({ phone: 'none' }), t)).toBe('agentWallet.route.noPhone');
    expect(askReason(route({ phone: 'old' }), t)).toBe('agentWallet.route.oldPhone');
  });

  it('names the paired devices that cannot show these requests, when the worker tells which', () => {
    const and = (items: string[]) => items.join(' and ');
    expect(askReason(route({ phone: 'old', lacking: ['iPhone'] }), t, and)).toBe('agentWallet.route.oldPhones {"devices":"iPhone"}');
    expect(askReason(route({ phone: 'old', lacking: ['iPhone', 'Old Pixel'] }), t, and)).toBe('agentWallet.route.oldPhones {"devices":"iPhone and Old Pixel"}');
    // This computer's reason still comes first.
    expect(askReason(route({ computer: 'policy', phone: 'old', lacking: ['iPhone'] }), t, and)).toBe('crossDevice.settings.policyRequireHint');
  });
});
