/**
 * What a proposal's plaintext and a `sign` part mean (`PROTOCOL.md` 4.2, 4.3): the receiver checks
 * the pure core leaves to the spend-by-file readers. A bundle is read exactly as a bundle file is,
 * a witness exactly as a witness file is, against this device's own vault record.
 *
 * Every function throws `ProposalRefusal`. No storage, no network.
 */
import { Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { signingBundleHash, type UnsignedTxBundle, type VaultWitnessFile } from '@/modules/gerovault/contracts';
import { checkBundleForVault, parseUnsignedBundle } from '@/modules/gerovault/spend/bundle';
import { VaultSpendError } from '@/modules/gerovault/spend/errors';
import type { VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import { parseWitnessFile, verifyWitnessFile, type VerifiedSignature } from '@/modules/gerovault/spend/witnesses';
import { backupPathOpensAtMs, type VaultNetwork } from '@/shared/gerovault';
import { refuseProposal, type ProposalHead } from '@/shared/gerovault/proposals';

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function text(bytes: Uint8Array, what: string): string {
  try {
    return utf8.decode(bytes);
  } catch {
    return refuseProposal('BAD_FRAME', `${what}:utf8`);
  }
}

/**
 * The bundle's validity upper bound as unix seconds (`invalid_hereafter`, the time of that slot),
 * or undefined for a body without one or a slot before the network's Shelley era.
 */
export function bundleExpiresAt(bundle: Pick<UnsignedTxBundle, 'bodyCbor' | 'network'>): number | undefined {
  const slot = bundleExpirySlot(bundle);
  if (slot === undefined) return undefined;
  const ms = backupPathOpensAtMs(bundle.network, slot);
  return ms === undefined ? undefined : Math.floor(ms / 1000);
}

/** The body's `invalid_hereafter` slot, or undefined for a body without one (or one that does not read). */
export function bundleExpirySlot(bundle: Pick<UnsignedTxBundle, 'bodyCbor'>): number | undefined {
  try {
    const slot = Serialization.TransactionBody.fromCbor(HexBlob(bundle.bodyCbor)).toCore().validityInterval?.invalidHereafter;
    return slot === undefined || slot === null ? undefined : Number(slot);
  } catch {
    return undefined;
  }
}

export interface ReadProposalBundle {
  readonly bundle: UnsignedTxBundle;
  /** The plaintext as text: the bundle file. */
  readonly text: string;
  /** This device's own reading of the body's `invalid_hereafter`, unix seconds: authoritative, whatever the head says. */
  readonly expiresAt: number;
}

/**
 * The plaintext of a proposal, once every chunk arrived: it reads as a bundle file (`BAD_FRAME`),
 * belongs to this vault and network (`WRONG_VAULT`, `WRONG_NETWORK`), and its transaction id and
 * signing bundle hash are the head's (`DIGEST_MISMATCH`). Its body has a validity upper bound (`BAD_FRAME`).
 */
export function readProposalBundle(plaintext: Uint8Array, expect: { readonly vaultId: string; readonly network: VaultNetwork; readonly head: ProposalHead }): ReadProposalBundle {
  const file = text(plaintext, 'bundle');
  let bundle: UnsignedTxBundle;
  try {
    bundle = parseUnsignedBundle(file);
  } catch (error) {
    return refuseProposal('BAD_FRAME', `bundle:${error instanceof VaultSpendError ? error.detail ?? error.code : 'unreadable'}`);
  }
  if (bundle.network !== expect.network) return refuseProposal('WRONG_NETWORK', 'bundle');
  try {
    checkBundleForVault(bundle, expect);
  } catch {
    return refuseProposal('WRONG_VAULT', 'bundle');
  }
  if (bundle.txId !== expect.head.txId) return refuseProposal('DIGEST_MISMATCH', 'txId');
  if (signingBundleHash(bundle.vaultId, bundle.bodyCbor) !== expect.head.bundleHash) return refuseProposal('DIGEST_MISMATCH', 'bundleHash');
  // A transaction that never expires is not a proposal (the sheet would refuse it too).
  const expiresAt = bundleExpiresAt(bundle);
  if (expiresAt === undefined) return refuseProposal('BAD_FRAME', 'bundle:no_expiry');
  return { bundle, text: file, expiresAt };
}

/** Why the spend-by-file import refused a witness, as a proposal code. */
function witnessRefusal(error: unknown): never {
  const reason = error instanceof VaultSpendError ? error.detail ?? error.code : 'unreadable';
  return refuseProposal(reason === 'other_body' ? 'DIGEST_MISMATCH' : reason === 'other_vault' ? 'WRONG_VAULT' : reason === 'other_network' ? 'WRONG_NETWORK' : 'BAD_FRAME', `witness:${reason}`);
}

export interface ReadProposalWitness {
  readonly file: VaultWitnessFile;
  readonly text: string;
  readonly verified: VerifiedSignature;
}

/**
 * A witness file for a proposal, checked as the spend-by-file import checks one: made for this
 * bundle and vault, its key that owner's key of the payment script, its signature over the
 * transaction id. `senderCredential` is the owner the sending device is bound under: a device
 * posts only its own owner's witness (`NOT_OWN_WITNESS`). Left out for a file the user imported.
 */
export async function readProposalWitness(
  bytes: Uint8Array | string,
  bundle: UnsignedTxBundle,
  context: VaultSpendContext,
  senderCredential?: string,
): Promise<ReadProposalWitness> {
  const fileText = typeof bytes === 'string' ? bytes : text(bytes, 'witness');
  let file: VaultWitnessFile;
  try {
    file = parseWitnessFile(fileText);
  } catch (error) {
    return witnessRefusal(error);
  }
  if (senderCredential !== undefined && file.signerKeyHash !== senderCredential) return refuseProposal('NOT_OWN_WITNESS');
  try {
    return { file, text: fileText, verified: await verifyWitnessFile(file, bundle, context) };
  } catch (error) {
    return witnessRefusal(error);
  }
}
