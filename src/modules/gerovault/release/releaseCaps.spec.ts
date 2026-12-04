// The limited release's caps (GV-37): mainnet capped by stage, testnets uncapped; the value at this
// wallet's ADA price, tokens not counted, an unknown value refused; the guard over a send's outputs,
// summed per vault. Records are built for the test only: vaults are closed on mainnet in this version.
import { beforeAll, describe, expect, it } from 'vitest';
import { Cardano } from '@cardano-sdk/core';
import { Hash28ByteBase16 } from '@cardano-sdk/crypto';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import { firstCappedDeposit } from '@/modules/gerovault/detail/depositGuard';
import { STAGE_CAP_USD, VAULT_RELEASE_STAGE, checkVaultCap, releaseCapUsd, usdText } from './releaseCaps';

const PAYMENT = 'a1'.repeat(28);
const STAKE = 'a2'.repeat(28);
let address: string;
let record: VaultRecord;

beforeAll(() => {
  const script = (hash: string) => ({ type: Cardano.CredentialType.ScriptHash, hash: Hash28ByteBase16(hash) });
  address = Cardano.BaseAddress.fromCredentials(Cardano.NetworkId.Mainnet, script(PAYMENT), script(STAKE)).toAddress().toBech32();
  record = { vaultId: 'ab'.repeat(32), network: 'mainnet', name: 'Ops treasury', paymentScriptHash: PAYMENT, stakeScriptHash: STAKE } as unknown as VaultRecord;
});

const ADA = 1_000_000n;

describe('the release caps', () => {
  it('caps mainnet by its stage and leaves the testnets uncapped', () => {
    expect(VAULT_RELEASE_STAGE.mainnet).toBe(0);
    expect(releaseCapUsd('mainnet')).toBe(STAGE_CAP_USD[0]);
    expect(STAGE_CAP_USD).toEqual({ 0: 1_000, 1: 10_000, 2: 100_000 });
    expect(releaseCapUsd('preprod')).toBeNull();
    expect(checkVaultCap('preprod', null, { lovelace: 10_000_000n * ADA, assets: 0 }, null)).toMatchObject({ ok: true });
  });

  it('counts ADA at this wallet’s price, never the tokens, and says how much more fits', () => {
    // $0.50 per ADA: 1,480 ADA is $740; 1,000 more would make $1,240.
    expect(checkVaultCap('mainnet', { lovelace: 1_480n * ADA, assets: 1 }, { lovelace: 500n * ADA, assets: 3 }, 0.5)).toEqual({ ok: true, capUsd: 1_000, unpricedAssets: 3 });
    expect(checkVaultCap('mainnet', { lovelace: 1_480n * ADA, assets: 0 }, { lovelace: 1_000n * ADA, assets: 0 }, 0.5)).toEqual({
      ok: false, reason: 'OVER_CAP', capUsd: 1_000, heldUsd: 740, afterUsd: 1_240, roomUsd: 260, unpricedAssets: 0,
    });
    expect(usdText(1_240.9)).toBe('$1,240');
  });

  it('refuses when the vault’s value is unknown: no ADA price, or holdings that could not be read', () => {
    expect(checkVaultCap('mainnet', { lovelace: 0n, assets: 0 }, { lovelace: ADA, assets: 0 }, null)).toEqual({ ok: false, reason: 'VALUE_UNKNOWN', capUsd: 1_000 });
    expect(checkVaultCap('mainnet', null, { lovelace: ADA, assets: 0 }, 0.5)).toEqual({ ok: false, reason: 'VALUE_UNKNOWN', capUsd: 1_000 });
  });
});

describe('the deposit guard’s cap over a send', () => {
  it('sums the outputs to one vault and refuses past its cap, naming it', async () => {
    const outputs = [
      { address, lovelace: 600n * ADA, assets: 0 },
      { address, lovelace: 600n * ADA, assets: 2 },
      { address: 'addr1notavault', lovelace: 9_999n * ADA, assets: 0 },
    ];
    const held = async () => ({ lovelace: 900n * ADA, assets: 0 });
    expect(await firstCappedDeposit(outputs, [record], 'mainnet', held, 0.5)).toEqual({
      blocked: true, vaultId: record.vaultId, vaultName: 'Ops treasury', reason: 'OVER_CAP', capUsd: 1_000, afterUsd: 1_050, roomUsd: 550,
    });
    expect(await firstCappedDeposit(outputs.slice(0, 1), [record], 'mainnet', held, 0.5)).toEqual({ blocked: false, unpricedAssets: 0 });
  });

  it('refuses when the vault cannot be read, and never caps an uncapped network', async () => {
    const failing = async () => { throw new Error('offline'); };
    expect(await firstCappedDeposit([{ address, lovelace: ADA, assets: 0 }], [record], 'mainnet', failing, 0.5)).toMatchObject({ blocked: true, reason: 'VALUE_UNKNOWN' });
    expect(await firstCappedDeposit([{ address, lovelace: ADA, assets: 0 }], [{ ...record, network: 'preprod' } as VaultRecord], 'preprod', failing, null)).toEqual({ blocked: false, unpricedAssets: 0 });
  });
});
