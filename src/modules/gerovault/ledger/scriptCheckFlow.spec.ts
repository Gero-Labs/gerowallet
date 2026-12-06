// "Check this vault on your Ledger": the device proves it holds the wallet, then computes both
// script hashes; the sheet says which of the three requests is on the device.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { watch } from 'vue';
import { fakeLedger, type FakeLedger } from './__fixtures__/fakeLedger';
import { checkVaultOnLedger } from './scriptCheckFlow';
import { ledgerPrompt, type LedgerPrompt } from './ledgerPrompt';
import { LedgerVaultError } from './ledgerVaultRules';
import type { LedgerVaultDevice } from './ledgerVaultDevice';

vi.mock('@/shared/utils/ledger', () => ({ default: {} }));

let device: FakeLedger;
let other: FakeLedger;
beforeAll(async () => {
  device = await fakeLedger(1);
  other = await fakeLedger(2);
});

const record = {
  paymentScriptCbor: '8201818200581c' + '11'.repeat(28),
  stakeScriptCbor: '8201818200581c' + '22'.repeat(28),
  paymentScriptHash: 'aa'.repeat(28),
  stakeScriptHash: 'bb'.repeat(28),
  ownIndex: 1,
  participants: [{ role: 'owner', credential: '11'.repeat(28), stakeKeyHash: '22'.repeat(28), vaultKeys: { payment: '', stake: '' }, self: true }],
} as never;

function fakeDevice(from: FakeLedger, hashes: string[]) {
  const key = (hex: string) => ({ publicKeyHex: hex.slice(0, 64), chainCodeHex: hex.slice(64) });
  return {
    getVersion: vi.fn(async () => ({ version: { major: 8, minor: 0, patch: 11, flags: { isDebug: false } }, compatibility: {} })),
    getExtendedPublicKeys: vi.fn(async () => [key(from.cardanoAccountKey), key(from.multisigAccountKey)]),
    signMessage: vi.fn(),
    deriveNativeScriptHash: vi.fn(async () => ({ scriptHashHex: hashes.shift() })),
  } as unknown as LedgerVaultDevice & { deriveNativeScriptHash: ReturnType<typeof vi.fn> };
}

function recordPrompts(): { seen: (LedgerPrompt | null)[]; stop: () => void } {
  const seen: (LedgerPrompt | null)[] = [];
  const stop = watch(() => ledgerPrompt.current, value => { seen.push(value ? { ...value } : null); }, { flush: 'sync' });
  return { seen, stop };
}

describe('checking a vault on the Ledger', () => {
  it('says each of the three requests on the device, and agrees with the record', async () => {
    const d = fakeDevice(device, ['aa'.repeat(28), 'bb'.repeat(28)]);
    const { seen, stop } = recordPrompts();
    await checkVaultOnLedger({ publicKey: device.walletPublicKey }, record, async use => use(d));
    stop();
    expect(seen.map(p => p && { step: p.step, n: p.progress?.n, total: p.progress?.total })).toEqual([
      { step: 'export', n: 1, total: 3 },
      { step: 'script', n: 2, total: 3 },
      { step: 'script', n: 3, total: 3 },
      null,
    ]);
    expect(d.deriveNativeScriptHash).toHaveBeenCalledTimes(2);
  });

  it('refuses another Ledger before any script is asked', async () => {
    const d = fakeDevice(other, []);
    await expect(checkVaultOnLedger({ publicKey: device.walletPublicKey }, record, async use => use(d))).rejects.toBeInstanceOf(LedgerVaultError);
    expect(d.deriveNativeScriptHash).not.toHaveBeenCalled();
    expect(ledgerPrompt.current).toBeNull();
  });
});
