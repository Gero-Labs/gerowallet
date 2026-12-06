/**
 * Which vaults a tax read is about: the vault on screen and, when the owner adds them, other
 * mainnet vaults of this wallet (read as one set, so a move between them is an internal transfer).
 * A vault is its stake script's reward address (`stake17…`): Nexus's wallet is a stake address and
 * every address carrying that stake part.
 */
import { Cardano } from '@cardano-sdk/core';
import { Hash28ByteBase16 } from '@cardano-sdk/crypto';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import { TAX_MAX_WALLETS } from '@/modules/tax/taxClient';

export interface TaxVault {
  readonly vaultId: string;
  /** Already safe to show. */
  readonly name: string;
  readonly stakeAddress: string;
}

/** The vault's mainnet reward address, or undefined off mainnet. */
export function vaultStakeAddress(record: Pick<VaultRecord, 'network' | 'stakeScriptHash'>): string | undefined {
  if (record.network !== 'mainnet') return undefined;
  const credential: Cardano.Credential = { type: Cardano.CredentialType.ScriptHash, hash: Hash28ByteBase16(record.stakeScriptHash) };
  return Cardano.RewardAccount.fromCredential(credential, Cardano.NetworkId.Mainnet);
}

/** The other mainnet vaults the owner can add to a read: accepted, not this one, at most 19. */
export function otherTaxVaults(records: readonly VaultRecord[], thisVaultId: string, nameOf: (r: VaultRecord) => string): TaxVault[] {
  const out: TaxVault[] = [];
  for (const r of records) {
    if (r.vaultId === thisVaultId || r.status !== 'accepted') continue;
    const stakeAddress = vaultStakeAddress(r);
    if (stakeAddress) out.push({ vaultId: r.vaultId, name: nameOf(r), stakeAddress });
  }
  return out.slice(0, TAX_MAX_WALLETS - 1);
}
