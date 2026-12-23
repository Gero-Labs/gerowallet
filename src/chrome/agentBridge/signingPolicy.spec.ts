import { describe, expect, it, vi } from 'vitest';
import { setTrustedDevicePolicy, trustedDeviceRequired } from './signingPolicy';

// "Require a trusted device" is the owner's rule that a send is approved on their phone. Anything
// in the connector that would sign on this computer asks here first, and gets "yes, required"
// whenever the answer is not a plain no.
describe('the owner\'s trusted-device rule, as the connector reads it', () => {
  it('counts as required until the worker has said how to read it', async () => {
    // A fresh copy of the module: nothing has been set.
    vi.resetModules();
    const fresh = await import('./signingPolicy');
    expect(fresh.trustedDeviceRequired()).toBe(true);
  });

  it('follows the reader the worker gives it', () => {
    let required = false;
    setTrustedDevicePolicy(() => required);
    expect(trustedDeviceRequired()).toBe(false);
    required = true;
    expect(trustedDeviceRequired()).toBe(true);
  });

  it.each([
    ['throws', () => { throw new Error('settings not loaded'); }],
    ['answers nothing', () => undefined],
    ['answers something that is no boolean', () => 'no'],
    ['answers null', () => null],
  ])('counts as required when the reader %s', (_what, reader) => {
    setTrustedDevicePolicy(reader as never);
    expect(trustedDeviceRequired()).toBe(true);
  });
});
