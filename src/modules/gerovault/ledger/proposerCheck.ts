/**
 * A Ledger owner's own requests (GV-106): before a request this wallet builds is proposed or saved,
 * its device must be able to sign it (`isLedgerSignable`), or the owner would post a request they
 * cannot sign themselves. Only the proposer's own wallet is known here: a vault record does not say
 * which co-owners sign with a Ledger (they attest with CIP-8 like any wallet), so a co-owner's
 * device is checked when they sign. ledgerjs is loaded only for a Ledger wallet.
 */
import type { UnsignedTxBundle } from '@/modules/gerovault/contracts';
import { VaultSpendError } from '@/modules/gerovault/spend/errors';
import { signerSupport, type SignerWallet } from '@/modules/gerovault/spend/signer';
import { drepWitnessNeeded, stakeWitnessNeeded } from '@/modules/gerovault/spend/stakeWitness';
import type { VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import type { VaultWitnessRole } from './ledgerVaultTx';

type ProposerContext = Pick<VaultSpendContext, 'network' | 'ownIndex' | 'stakeScriptHash' | 'drep'>;

/** False when `wallet` is a Ledger that cannot sign one of `bundles`; true for any other wallet. */
export async function ownLedgerCanSign(
  wallet: SignerWallet | null | undefined,
  context: ProposerContext,
  bundles: readonly Pick<UnsignedTxBundle, 'bodyCbor'>[],
): Promise<boolean> {
  if (signerSupport(wallet) !== 'ledger') return true;
  const { isLedgerSignable } = await import('./ledgerVaultTx');
  for (const bundle of bundles) {
    const roles: VaultWitnessRole[] = ['payment'];
    if (stakeWitnessNeeded(bundle.bodyCbor, context)) roles.push('stake');
    if (drepWitnessNeeded(bundle.bodyCbor, context)) roles.push('drep');
    if (!(await isLedgerSignable(bundle.bodyCbor, { network: context.network, ownIndex: context.ownIndex, roles })).ok) return false;
  }
  return true;
}

/** `ownLedgerCanSign`, throwing `VaultSpendError('LEDGER', …, 'LEDGER_UNSIGNABLE_BUILD')` when it is false. */
export async function assertOwnLedgerCanSign(wallet: SignerWallet | null | undefined, context: ProposerContext, bundles: readonly Pick<UnsignedTxBundle, 'bodyCbor'>[]): Promise<void> {
  if (!(await ownLedgerCanSign(wallet, context, bundles))) throw new VaultSpendError('LEDGER', 'This Ledger cannot sign the request it built', 'LEDGER_UNSIGNABLE_BUILD');
}
