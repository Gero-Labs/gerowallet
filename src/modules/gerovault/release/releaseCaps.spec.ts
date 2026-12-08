// The limited release (GV-37): no network has a dollar cap on deposits (decided 8 Dec 2026), so the
// guard over a send's outputs lets any amount through and reads no holding. The cap check itself is
// kept for a cap set later, and is tested here against an explicit cap.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Cardano } from '@cardano-sdk/core';
import { Hash28ByteBase16 } from '@cardano-sdk/crypto';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import { firstCappedDeposit } from '@/modules/gerovault/detail/depositGuard';
import { VAULT_DEPOSIT_CAP_USD, VAULT_RELEASE_STAGE, checkCap, checkVaultCap, releaseCapUsd, usdText } from './releaseCaps';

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
  it('caps no network: mainnet is in stage 1 for its vault count only', () => {
    expect(VAULT_RELEASE_STAGE.mainnet).toBe(1);
    expect(VAULT_DEPOSIT_CAP_USD).toEqual({ mainnet: null, preprod: null, preview: null });
    for (const network of ['mainnet', 'preprod', 'preview'] as const) {
      expect(releaseCapUsd(network)).toBeNull();
      expect(checkVaultCap(network, null, { lovelace: 10_000_000n * ADA, assets: 3 }, null)).toEqual({ ok: true, capUsd: null, unpricedAssets: 3 });
    }
  });

  it('against a set cap, counts ADA at this wallet’s price, never the tokens, and says how much more fits', () => {
    // $0.50 per ADA, a $1,000 cap: 1,480 ADA is $740; 1,000 more would make $1,240.
    expect(checkCap(1_000, { lovelace: 1_480n * ADA, assets: 1 }, { lovelace: 500n * ADA, assets: 3 }, 0.5)).toEqual({ ok: true, capUsd: 1_000, unpricedAssets: 3 });
    expect(checkCap(1_000, { lovelace: 1_480n * ADA, assets: 0 }, { lovelace: 1_000n * ADA, assets: 0 }, 0.5)).toEqual({
      ok: false, reason: 'OVER_CAP', capUsd: 1_000, heldUsd: 740, afterUsd: 1_240, roomUsd: 260, unpricedAssets: 0,
    });
    expect(usdText(1_240.9)).toBe('$1,240');
  });

  it('against a set cap, refuses when the vault’s value is unknown: no ADA price, or holdings that could not be read', () => {
    expect(checkCap(1_000, { lovelace: 0n, assets: 0 }, { lovelace: ADA, assets: 0 }, null)).toEqual({ ok: false, reason: 'VALUE_UNKNOWN', capUsd: 1_000 });
    expect(checkCap(1_000, null, { lovelace: ADA, assets: 0 }, 0.5)).toEqual({ ok: false, reason: 'VALUE_UNKNOWN', capUsd: 1_000 });
  });
});

describe('the deposit guard’s cap over a send', () => {
  it('lets any amount into a vault on mainnet, and reads no holding for it', async () => {
    const outputs = [
      { address, lovelace: 600_000n * ADA, assets: 0 },
      { address, lovelace: 600_000n * ADA, assets: 2 },
    ];
    const held = vi.fn(async () => ({ lovelace: 900n * ADA, assets: 0 }));
    expect(await firstCappedDeposit(outputs, [record], 'mainnet', held, 0.5)).toEqual({ blocked: false, unpricedAssets: 0 });
    expect(held).not.toHaveBeenCalled();
  });
});
