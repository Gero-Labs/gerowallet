import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { refusedWhileLocked } from './lockedRequests';

describe('refusedWhileLocked', () => {
  it.each([
    'cardano_getBalance', 'cardano_getUtxos', 'cardano_getCollateral',
    'cardano_getUsedAddresses', 'cardano_getUnusedAddresses', 'cardano_getChangeAddress',
    'cardano_getRewardAddresses', 'cardano_getRewardAddress', 'getAccountAddresses',
  ])('%s reads wallet data', (method) => {
    expect(refusedWhileLocked(method)).toBe(true);
  });

  it.each([
    'cardano_signTx', 'cardano_signData', 'signPsbt', 'signMessage', 'sendTransfer',
  ])('%s still reaches its approval screen, where the user can unlock', (method) => {
    expect(refusedWhileLocked(method)).toBe(false);
  });

  it('answers what tells nothing about the wallet, as the injected connector does', () => {
    expect(refusedWhileLocked('cardano_getNetworkId')).toBe(false);
    expect(refusedWhileLocked('cardano_submitTx')).toBe(false);
  });

  it('refuses a method it does not know', () => {
    expect(refusedWhileLocked('cardano_somethingNew')).toBe(true);
  });
});

// background.ts cannot be loaded by a unit test: pin that its handler uses the check.
describe('the WalletConnect request handler', () => {
  const bg = readFileSync(join(__dirname, '../../chrome/background.ts'), 'utf8').replace(/\r\n/g, '\n');
  const start = bg.indexOf('wcService.onSessionRequest = async (event) => {');
  const body = bg.slice(start, bg.indexOf('wcService.onSessionDelete = ', start));

  it('checks the lock before it answers any method', () => {
    const check = body.indexOf('if (walletStore.isLocked && refusedWhileLocked(method)) {');
    expect(start).toBeGreaterThan(-1);
    expect(check).toBeGreaterThan(-1);
    expect(body.indexOf('respondSuccess(')).toBeGreaterThan(check);
  });

  it('checks it again before a Bitcoin answer, which was prepared meanwhile', () => {
    const answer = body.indexOf("if (plan.kind === 'answer') {");
    const check = body.indexOf('if (walletStore.isLocked && refusedWhileLocked(method)) {', body.indexOf('planWcBitcoinRequest('));
    expect(check).toBeGreaterThan(-1);
    expect(answer).toBeGreaterThan(check);
  });
});
