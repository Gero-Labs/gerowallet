/**
 * What the Ledger will show for a vault transaction (GV-106), for the sheet the owner compares it
 * against: each output with its tokens (CIP-14 fingerprint and quantity, as the device shows them),
 * the fee, each certificate, each withdrawal and each vote, in the body's own order, plus a line when
 * the body holds anything else the device shows (minting, a governance proposal, a donation, required
 * signers, collateral, auxiliary data). Pure: no device, no page.
 *
 * The Keystone (GV-108) shows the same body in its own words: a token as `<policy id>#<asset name>`
 * in hex (`id`), and the TTL and validity start as slot numbers (`ttl`, `validityStart`).
 */
import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { formatLovelaceAsAda } from '@/shared/utils/format';

export type PreviewCertificateKind =
  | 'stakeRegister'
  | 'stakeDeregister'
  | 'stakeDelegate'
  | 'voteDelegate'
  | 'stakeVoteDelegate'
  | 'drepRegister'
  | 'drepRetire'
  | 'drepUpdate'
  | 'other';

export interface PreviewDRep {
  /** CIP-105 bech32 (`drep1…` / `drep_script1…`), absent for the two fixed choices. */
  readonly id?: string;
  readonly fixed?: 'abstain' | 'noConfidence';
}

export interface DevicePreview {
  readonly outputs: readonly {
    readonly address: string;
    readonly ada: string;
    /** `fingerprint`: CIP-14, as the Ledger shows it; `id`: `<policy id>#<asset name>` in hex, as the Keystone does. */
    readonly tokens: readonly { readonly fingerprint: string; readonly id: string; readonly quantity: string }[];
    readonly change: boolean;
  }[];
  readonly fee: string;
  readonly certificates: readonly { readonly kind: PreviewCertificateKind; readonly pool?: string; readonly drep?: PreviewDRep; readonly deposit?: string }[];
  readonly withdrawals: readonly { readonly account: string; readonly ada: string }[];
  readonly votes: readonly { readonly action: string; readonly vote: 'yes' | 'no' | 'abstain' }[];
  /** The body holds something else the device shows and this sheet does not list. */
  readonly more: boolean;
  readonly paths: readonly (readonly number[])[];
  /** The transaction has a validity start (a backup holder's claim): the device shows it in expert mode only. */
  readonly validFrom: boolean;
  /** The TTL and the validity start as slot numbers, as the Keystone shows them; absent when unset. */
  readonly ttl?: string;
  readonly validityStart?: string;
}

function drepOf(drep: Cardano.DelegateRepresentative): PreviewDRep {
  if (Cardano.isDRepAlwaysAbstain(drep)) return { fixed: 'abstain' };
  if (Cardano.isDRepAlwaysNoConfidence(drep)) return { fixed: 'noConfidence' };
  return { id: Cardano.DRepID.cip105FromCredential(drep) };
}

const ada = (lovelace: bigint): string => formatLovelaceAsAda(lovelace);

function certificateOf(certificate: Cardano.Certificate): DevicePreview['certificates'][number] {
  switch (certificate.__typename) {
    case Cardano.CertificateType.StakeRegistration:
      return { kind: 'stakeRegister' };
    case Cardano.CertificateType.Registration:
      return { kind: 'stakeRegister', deposit: ada(certificate.deposit) };
    case Cardano.CertificateType.StakeDeregistration:
      return { kind: 'stakeDeregister' };
    case Cardano.CertificateType.Unregistration:
      return { kind: 'stakeDeregister', deposit: ada(certificate.deposit) };
    case Cardano.CertificateType.StakeDelegation:
      return { kind: 'stakeDelegate', pool: certificate.poolId };
    case Cardano.CertificateType.VoteDelegation:
      return { kind: 'voteDelegate', drep: drepOf(certificate.dRep) };
    case Cardano.CertificateType.StakeVoteDelegation:
      return { kind: 'stakeVoteDelegate', pool: certificate.poolId, drep: drepOf(certificate.dRep) };
    case Cardano.CertificateType.RegisterDelegateRepresentative:
      return { kind: 'drepRegister', deposit: ada(certificate.deposit) };
    case Cardano.CertificateType.UnregisterDelegateRepresentative:
      return { kind: 'drepRetire', deposit: ada(certificate.deposit) };
    case Cardano.CertificateType.UpdateDelegateRepresentative:
      return { kind: 'drepUpdate' };
    default:
      return { kind: 'other' };
  }
}

const VOTES: Readonly<Record<Cardano.Vote, 'yes' | 'no' | 'abstain'>> = {
  [Cardano.Vote.yes]: 'yes',
  [Cardano.Vote.no]: 'no',
  [Cardano.Vote.abstain]: 'abstain',
};

/** The preview of `bodyCbor`; `vaultAddress` (bech32) marks the change output, which the device cannot. */
export function devicePreview(plan: { readonly bodyCbor: string; readonly vaultAddress: string; readonly paths: readonly (readonly number[])[] }): DevicePreview {
  const body = Serialization.TransactionBody.fromCbor(HexBlob(plan.bodyCbor)).toCore();
  return {
    outputs: body.outputs.map(output => ({
      address: output.address,
      ada: ada(output.value.coins),
      tokens: [...(output.value.assets ?? new Map<Cardano.AssetId, bigint>()).entries()].map(([assetId, quantity]) => ({
        fingerprint: Cardano.AssetFingerprint.fromParts(Cardano.AssetId.getPolicyId(assetId), Cardano.AssetId.getAssetName(assetId)),
        id: `${Cardano.AssetId.getPolicyId(assetId)}#${Cardano.AssetId.getAssetName(assetId)}`,
        quantity: quantity.toString(),
      })),
      change: output.address === plan.vaultAddress,
    })),
    fee: ada(body.fee),
    certificates: (body.certificates ?? []).map(certificateOf),
    withdrawals: (body.withdrawals ?? []).map(w => ({ account: w.stakeAddress, ada: ada(w.quantity) })),
    votes: (body.votingProcedures ?? []).flatMap(procedure =>
      procedure.votes.map(v => ({ action: `${v.actionId.id}#${v.actionId.actionIndex}`, vote: VOTES[v.votingProcedure.vote] })),
    ),
    more: Boolean(
      (body.mint && body.mint.size > 0)
      || body.proposalProcedures?.length
      || body.donation !== undefined
      || body.treasuryValue !== undefined
      || body.requiredExtraSignatures?.length
      || body.collaterals?.length
      || body.auxiliaryDataHash,
    ),
    paths: plan.paths,
    validFrom: body.validityInterval?.invalidBefore !== undefined,
    ...(body.validityInterval?.invalidHereafter !== undefined ? { ttl: String(body.validityInterval.invalidHereafter) } : {}),
    ...(body.validityInterval?.invalidBefore !== undefined ? { validityStart: String(body.validityInterval.invalidBefore) } : {}),
  };
}
