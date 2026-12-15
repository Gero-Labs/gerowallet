/**
 * When a vault transaction acts on the vault's own stake credential (GV-17, GV-31): a reward
 * withdrawal, or a certificate the ledger asks the credential to witness. Each owner then signs with
 * their stake key (`1854'/1815'/0'/2/i`) as well as their payment key, and the stake script goes in
 * the witness set beside the payment script.
 *
 * Every stake certificate needs that witness except the Shelley-form registration (tag 0), which
 * pays the deposit without the credential's say. The ledger refuses a script witness it does not
 * need, so the stake script is added only when this is true.
 */
import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import type { VaultSpendContext } from './vaultSpendContext';

/** The credential a certificate acts on, when it acts on a stake credential. */
export function certificateStakeCredential(certificate: Cardano.Certificate): Cardano.Credential | undefined {
  return 'stakeCredential' in certificate ? (certificate as { stakeCredential: Cardano.Credential }).stakeCredential : undefined;
}

/** The credential behind a reward account (bech32), or undefined when it is not one. */
export function rewardAccountCredential(rewardAccount: string): Cardano.Credential | undefined {
  try {
    const address = Cardano.Address.fromBech32(rewardAccount).asReward();
    return address?.getPaymentCredential();
  } catch {
    return undefined;
  }
}

const isVaultStake = (credential: Cardano.Credential | undefined, context: Pick<VaultSpendContext, 'stakeScriptHash'>): boolean =>
  !!credential && credential.type === Cardano.CredentialType.ScriptHash && String(credential.hash) === context.stakeScriptHash;

const DREP_CERTIFICATES: readonly Cardano.CertificateType[] = [
  Cardano.CertificateType.RegisterDelegateRepresentative,
  Cardano.CertificateType.UnregisterDelegateRepresentative,
  Cardano.CertificateType.UpdateDelegateRepresentative,
];

/**
 * Whether `bodyCbor` needs the owners' DRep witnesses (role 3) and the vault's DRep script (GV-93):
 * a DRep certificate of the vault's DRep credential, or a vote it casts.
 */
export function drepWitnessNeeded(bodyCbor: string, context: Pick<VaultSpendContext, 'drep'>): boolean {
  const drep = context.drep?.hash;
  if (!drep) return false;
  let body: Cardano.TxBody;
  try {
    body = Serialization.TransactionBody.fromCbor(HexBlob(bodyCbor)).toCore();
  } catch {
    return false;
  }
  const own = (credential: Cardano.Credential): boolean => credential.type === Cardano.CredentialType.ScriptHash && String(credential.hash) === drep;
  if ((body.certificates ?? []).some(c => DREP_CERTIFICATES.includes(c.__typename) && own((c as { dRepCredential: Cardano.Credential }).dRepCredential))) return true;
  return (body.votingProcedures ?? []).some(v => v.voter.__typename === Cardano.VoterType.dRepScriptHash && own(v.voter.credential));
}

/**
 * Whether `bodyCbor` acts as any script DRep: a DRep certificate of a script credential, or a vote
 * by a script DRep. What a device that knows no DRep script of the vault (a keyless proposer,
 * GV-153) cannot tell apart from the vault's own, so it does not prepare one. An unreadable body is
 * true: it is not prepared either.
 */
export function actsAsScriptDRep(bodyCbor: string): boolean {
  let body: Cardano.TxBody;
  try {
    body = Serialization.TransactionBody.fromCbor(HexBlob(bodyCbor)).toCore();
  } catch {
    return true;
  }
  const script = (credential: Cardano.Credential): boolean => credential.type === Cardano.CredentialType.ScriptHash;
  if ((body.certificates ?? []).some(c => DREP_CERTIFICATES.includes(c.__typename) && script((c as { dRepCredential: Cardano.Credential }).dRepCredential))) return true;
  return (body.votingProcedures ?? []).some(v => v.voter.__typename === Cardano.VoterType.dRepScriptHash);
}

/** Whether `bodyCbor` needs the owners' stake witnesses and the vault's stake script. */
export function stakeWitnessNeeded(bodyCbor: string, context: Pick<VaultSpendContext, 'stakeScriptHash'> & { readonly sharedStakeCredential?: boolean }): boolean {
  if (context.sharedStakeCredential) return false;
  let body: Cardano.TxBody;
  try {
    body = Serialization.TransactionBody.fromCbor(HexBlob(bodyCbor)).toCore();
  } catch {
    return false;
  }
  if ((body.withdrawals ?? []).some(w => isVaultStake(rewardAccountCredential(String(w.stakeAddress)), context))) return true;
  return (body.certificates ?? []).some(c => c.__typename !== Cardano.CertificateType.StakeRegistration && isVaultStake(certificateStakeCredential(c), context));
}
