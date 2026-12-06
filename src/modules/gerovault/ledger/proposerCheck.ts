/**
 * A Ledger or Trezor owner's own requests (GV-106, GV-107): before a request this wallet builds is
 * proposed or saved, its device must be able to sign it (`isLedgerSignable`, `isTrezorSignable`),
 * or the owner would post a request they cannot sign themselves. Only the proposer's own wallet is
 * known here: a vault record does not say which co-owners sign with a device (they attest with
 * CIP-8 like any wallet), so a co-owner's device is checked when they sign. Each device's code is
 * loaded only for its own wallet.
 */
import type { UnsignedTxBundle } from '@/modules/gerovault/contracts';
import { VaultSpendError } from '@/modules/gerovault/spend/errors';
import { signerSupport, type SignerWallet } from '@/modules/gerovault/spend/signer';
import { drepWitnessNeeded, stakeWitnessNeeded } from '@/modules/gerovault/spend/stakeWitness';
import type { VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import type { VaultWitnessRole } from './ledgerVaultTx';
import type { TrezorWitnessRole } from '@/modules/gerovault/trezor/trezorVaultTx';

type ProposerContext = Pick<VaultSpendContext, 'network' | 'ownIndex' | 'stakeScriptHash' | 'drep'>;

/** Why `wallet`, a Trezor, cannot sign one of `bundles`: a Trezor code, or null when it can. */
async function ownTrezorProblem(context: ProposerContext, bundles: readonly Pick<UnsignedTxBundle, 'bodyCbor'>[]): Promise<'TREZOR_GOVERNANCE_BUILD' | 'TREZOR_UNSIGNABLE_BUILD' | null> {
  const { isTrezorSignable } = await import('@/modules/gerovault/trezor/trezorVaultTx');
  for (const bundle of bundles) {
    const roles: TrezorWitnessRole[] = ['payment'];
    if (stakeWitnessNeeded(bundle.bodyCbor, context)) roles.push('stake');
    if (drepWitnessNeeded(bundle.bodyCbor, context)) roles.push('drep');
    const result = await isTrezorSignable(bundle.bodyCbor, { network: context.network, ownIndex: context.ownIndex, roles });
    if (result.ok === false) return result.reason === 'GOVERNANCE' ? 'TREZOR_GOVERNANCE_BUILD' : 'TREZOR_UNSIGNABLE_BUILD';
  }
  return null;
}

/** The text key of a device that cannot sign the request it built, for the screens that say so themselves. */
export function unsignableBuildKey(wallet: SignerWallet | null | undefined): string {
  return signerSupport(wallet) === 'trezor' ? 'gerovault.trezor.error.unsignableBuild' : 'gerovault.ledger.error.unsignableBuild';
}

/** False when `wallet` is a Ledger or Trezor that cannot sign one of `bundles`; true for any other wallet. */
export async function ownLedgerCanSign(
  wallet: SignerWallet | null | undefined,
  context: ProposerContext,
  bundles: readonly Pick<UnsignedTxBundle, 'bodyCbor'>[],
): Promise<boolean> {
  if (signerSupport(wallet) === 'trezor') return (await ownTrezorProblem(context, bundles)) === null;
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

/**
 * `ownLedgerCanSign`, throwing when it is false: `VaultSpendError('LEDGER', …, 'LEDGER_UNSIGNABLE_BUILD')`,
 * or for a Trezor `VaultSpendError('TREZOR', …)` with `TREZOR_GOVERNANCE_BUILD` (a DRep action or a
 * vote) or `TREZOR_UNSIGNABLE_BUILD`. Refused, not built, even where co-owners could sign without
 * this owner: in an n-of-n vault such a request could never complete, and the proposer cannot tell
 * here which co-owners sign with a device. The text says another owner can propose it.
 */
export async function assertOwnLedgerCanSign(wallet: SignerWallet | null | undefined, context: ProposerContext, bundles: readonly Pick<UnsignedTxBundle, 'bodyCbor'>[]): Promise<void> {
  if (signerSupport(wallet) === 'trezor') {
    const problem = await ownTrezorProblem(context, bundles);
    if (problem) throw new VaultSpendError('TREZOR', 'This Trezor cannot sign the request it built', problem);
    return;
  }
  if (!(await ownLedgerCanSign(wallet, context, bundles))) throw new VaultSpendError('LEDGER', 'This Ledger cannot sign the request it built', 'LEDGER_UNSIGNABLE_BUILD');
}
