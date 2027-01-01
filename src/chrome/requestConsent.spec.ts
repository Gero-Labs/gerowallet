import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pinRequestConsent, type ConsentState } from './requestConsent';

const APPROVED: ConsentState = { walletId: 1, network: 'preprod', locked: false, connected: true };

function pinned(start: ConsentState = APPROVED) {
  let state = start;
  const holds = pinRequestConsent(() => state);
  return { holds, set: (next: Partial<ConsentState>) => { state = { ...state, ...next }; } };
}

describe('pinRequestConsent', () => {
  it('holds while nothing changed', () => {
    expect(pinned().holds()).toBe(true);
  });

  it.each<[string, Partial<ConsentState>]>([
    ['the site was disconnected', { connected: false }],
    ['the wallet was switched', { walletId: 2 }],
    ['the network was switched', { network: 'mainnet' }],
    ['the wallet was locked', { locked: true }],
    ['the wallet was logged out', { walletId: undefined, network: undefined }],
  ])('does not hold once %s', (_name, change) => {
    const request = pinned();
    request.set(change);
    expect(request.holds()).toBe(false);
  });

  it('never holds for a request made with no wallet', () => {
    expect(pinned({ ...APPROVED, walletId: undefined }).holds()).toBe(false);
  });
});

// background.ts cannot be loaded by a unit test: pin that its handlers use the check.
describe('Midnight answers check the consent again before they are sent', () => {
  const bg = readFileSync(join(__dirname, 'background.ts'), 'utf8').replace(/\r\n/g, '\n');
  const handler = (name: string) => {
    const start = bg.indexOf(`app.add(MIDNIGHT_METHOD.${name}, `);
    expect(start, name).toBeGreaterThan(-1);
    return bg.slice(start, bg.indexOf('\napp.add', start + 10));
  };

  it.each(['signData', 'makeTransfer', 'makeIntent'])('%s', (name) => {
    const body = handler(name);
    const pin = body.indexOf('const consentHolds = pinMidnightConsent(origin);');
    expect(pin).toBeGreaterThan(-1);
    expect(body.indexOf('parkMidnightRequest(')).toBeGreaterThan(pin);
    expect(body).toContain('.then((response: BackgroundResponse) => reply(consentHolds() ? { data: response.data } : midnightConsentLost()))');
    expect(body).not.toContain('reply({ data: response.data })');
  });

  it('balanceSealedTransaction', () => {
    const body = handler('balanceSealedTransaction');
    const answered = body.indexOf('.then((response: BackgroundResponse) => {');
    const check = body.indexOf('if (!sameWalletStill()) {', answered);
    expect(answered).toBeGreaterThan(-1);
    expect(check).toBeGreaterThan(answered);
    expect(body.indexOf('reply({ data: response.data })')).toBeGreaterThan(check);
  });

  it('getShieldedBalances, for every waiting call', () => {
    const body = handler('getShieldedBalances');
    const joined = body.indexOf('gate.join(');
    const check = body.indexOf('if (!consentHolds()) {', joined);
    expect(body.indexOf('const consentHolds = pinMidnightConsent(request.origin);')).toBeGreaterThan(-1);
    expect(check).toBeGreaterThan(joined);
    expect(body.indexOf('reply(outcome.balances)')).toBeGreaterThan(check);
  });
});
