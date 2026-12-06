// A Ledger owner's own request is checked against their device before it is proposed; any other
// wallet's is not (a co-owner's Ledger is checked when they sign).
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Bip32PrivateKey } from '@cardano-sdk/crypto';
import { DREP_ROLE } from '@/shared/gerovault';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import { buildVaultStake } from '@/modules/gerovault/spend/buildStake';
import { WalletType } from '@/models/types';
import { buildVaultSpend } from '@/modules/gerovault/spend/buildSpend';
import { spendContextOf, type VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import { TEST_PARAMS, fundingTransaction, lovelaceOutput, payeeAddress, seededRandom, testOwner, testVaultRecord, type TestOwner } from '@/modules/gerovault/spend/__fixtures__/testVault';
import { assertOwnLedgerCanSign, ownLedgerCanSign, unsignableBuildKey } from './proposerCheck';
import { vaultHardwareList } from '@/modules/gerovault/__fixtures__/vaultHardwareList';

// A Trezor is listed here, as a device-test build lists it (`vaultHardware.ts` leaves it out until its device test passes).
vi.mock('@/modules/gerovault/vaultHardware', async original =>
  (await import('@/modules/gerovault/__fixtures__/vaultHardwareList')).listedVaultHardware(original));
vaultHardwareList.types = ['Ledger', 'Trezor'];

const LEDGER = { type: WalletType.Ledger } as never;
const TREZOR = { type: WalletType.Trezor } as never;
const SOFTWARE = { type: WalletType.Normal, encryptedPrivateKey: 'x' } as never;
let context: VaultSpendContext;
let built: { bodyCbor: string };

beforeAll(async () => {
  const owners = [await testOwner(1), await testOwner(2)];
  context = await spendContextOf(await testVaultRecord(owners, 2, 0));
  const funding = fundingTransaction([lovelaceOutput(context.baseAddress, 40_000_000n)]);
  built = await buildVaultSpend({ context, utxos: funding.utxos, recipients: [{ address: payeeAddress(), lovelace: 10_000_000n }], protocolParameters: TEST_PARAMS, currentSlot: 60_000_000 });
});

/** The same body with the payee's 10 ADA amount written as `[coin, {}]`: canonical, but the device would write it back as a bare coin. */
function withEmptyTokenMap(): string {
  const coin = '1a00989680';
  expect(built.bodyCbor.split(coin)).toHaveLength(2);
  return built.bodyCbor.replace(coin, `82${coin}a0`);
}

describe("a Ledger owner's own request", () => {
  it('passes a body the device can sign', async () => {
    expect(await ownLedgerCanSign(LEDGER, context, [built])).toBe(true);
    await expect(assertOwnLedgerCanSign(LEDGER, context, [built])).resolves.toBeUndefined();
  });

  it('is refused, before it is proposed, when the device would not sign it', async () => {
    const unsignable = { bodyCbor: withEmptyTokenMap() };
    expect(unsignable.bodyCbor).not.toBe(built.bodyCbor);
    expect(await ownLedgerCanSign(LEDGER, context, [built, unsignable])).toBe(false);
    await expect(assertOwnLedgerCanSign(LEDGER, context, [unsignable])).rejects.toMatchObject({ code: 'LEDGER', detail: 'LEDGER_UNSIGNABLE_BUILD' });
  });

  it('is checked against a Trezor too (GV-107), with the Trezor\'s own code', async () => {
    expect(await ownLedgerCanSign(TREZOR, context, [built])).toBe(true);
    await expect(assertOwnLedgerCanSign(TREZOR, context, [built])).resolves.toBeUndefined();
    const unsignable = { bodyCbor: withEmptyTokenMap() };
    expect(await ownLedgerCanSign(TREZOR, context, [built, unsignable])).toBe(false);
    await expect(assertOwnLedgerCanSign(TREZOR, context, [unsignable])).rejects.toMatchObject({ code: 'TREZOR', detail: 'TREZOR_UNSIGNABLE_BUILD' });
    expect(unsignableBuildKey(TREZOR)).toBe('gerovault.trezor.error.unsignableBuild');
    expect(unsignableBuildKey(LEDGER)).toBe('gerovault.ledger.error.unsignableBuild');
  });

  it('a vote or DRep act on a Trezor is not proposed, with its own text: another owner proposes it', async () => {
    const H = 0x80000000;
    const owners = [await testOwner(1), await testOwner(2)];
    const drepKey = (o: TestOwner) => Bip32PrivateKey.fromBytes(o.rootKey).derive([H + 1854, H + 1815, H, DREP_ROLE, o.index]).toPublic().toRawKey().hex();
    const record: VaultRecord = { ...(await testVaultRecord(owners, 2, 0)), drep: { keys: Object.fromEntries(owners.map(o => [o.credential, drepKey(o)])) } };
    const withDRep = await spendContextOf(record);
    const funding = fundingTransaction([lovelaceOutput(withDRep.baseAddress, 600_000_000n), lovelaceOutput(withDRep.baseAddress, 4_000_000n)]);
    const vote = await buildVaultStake({
      context: withDRep, utxos: funding.utxos, action: { kind: 'vote', actionTxId: 'ab'.repeat(32), actionIndex: 0, vote: 'yes' },
      protocolParameters: TEST_PARAMS, currentSlot: 60_000_000, random: seededRandom(3),
    });
    expect(await ownLedgerCanSign(TREZOR, withDRep, [vote])).toBe(false);
    await expect(assertOwnLedgerCanSign(TREZOR, withDRep, [vote])).rejects.toMatchObject({ code: 'TREZOR', detail: 'TREZOR_GOVERNANCE_BUILD' });
  });

  it('is not checked for any other wallet', async () => {
    expect(await ownLedgerCanSign(SOFTWARE, context, [{ bodyCbor: withEmptyTokenMap() }])).toBe(true);
    expect(await ownLedgerCanSign(null, context, [{ bodyCbor: 'zz' }])).toBe(true);
  });
});
