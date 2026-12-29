import { describe, expect, it, vi } from 'vitest';
import { setTrustedDevicePolicy, trustedDeviceRequired, trustedDeviceRule } from './signingPolicy';

// "Require a trusted device" is the owner's rule that a send is approved on their phone. Anything
// in the connector that would sign on this computer asks here first. Only a plain "not required"
// lets it: "required" holds it, and so does a rule that is not known.
describe('the owner\'s trusted-device rule, as the connector reads it', () => {
  it('is unknown, and holds, until the worker has said how to read it', async () => {
    // A fresh copy of the module: nothing has been set.
    vi.resetModules();
    const fresh = await import('./signingPolicy');
    expect(fresh.trustedDeviceRule()).toBe('unknown');
    expect(fresh.trustedDeviceRequired()).toBe(true);
  });

  it('follows the reader the worker gives it', () => {
    let rule: 'required' | 'not_required' | 'unknown' = 'not_required';
    setTrustedDevicePolicy(() => rule);
    expect([trustedDeviceRule(), trustedDeviceRequired()]).toEqual(['not_required', false]);
    rule = 'required';
    expect([trustedDeviceRule(), trustedDeviceRequired()]).toEqual(['required', true]);
    rule = 'unknown';
    expect([trustedDeviceRule(), trustedDeviceRequired()]).toEqual(['unknown', true]);
  });

  it.each([
    ['throws', () => { throw new Error('settings not loaded'); }],
    ['answers nothing', () => undefined],
    ['answers a boolean, as an older reader did', () => false],
    ['answers another word', () => 'no'],
    ['answers null', () => null],
  ])('is unknown, and holds, when the reader %s', (_what, reader) => {
    setTrustedDevicePolicy(reader as never);
    expect(trustedDeviceRule()).toBe('unknown');
    expect(trustedDeviceRequired()).toBe(true);
  });
});
