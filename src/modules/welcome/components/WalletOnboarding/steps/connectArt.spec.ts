import { describe, expect, it } from 'vitest';
import { connectKeystoneArt, connectLedgerArt, connectTrezorArt } from './connectArt';

describe('hardware connect art', () => {
  it.each([
    ['Ledger', connectLedgerArt],
    ['Trezor', connectTrezorArt],
    ['Keystone', connectKeystoneArt],
  ])('the %s cable takes the page color, with no teal left', (_, art) => {
    expect(art).toContain('currentColor');
    expect(art).not.toMatch(/#2f9cac/i);
  });

  it('the inline Keystone art leaks no generic class name or id into the page', () => {
    expect(connectKeystoneArt).not.toMatch(/\bcls-\d/);
    expect(connectKeystoneArt).not.toMatch(/id="(Layer_1|clippath)"/);
    expect(connectKeystoneArt).toContain('url(#connect-keystone-art-clip)');
  });
});
