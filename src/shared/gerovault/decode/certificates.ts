import { Cardano } from '@cardano-sdk/core';
import { bech32 } from 'bech32';
import { Ed25519KeyHashHex } from '@cardano-sdk/crypto';
import { decodeCredential, decodeHash28, type CredentialView } from './address';
import { readArray, readSet, readUint, type Bytes } from './cbor';
import type { DecodeContext } from './context';
import { decodeAnchor, type AnchorView } from './governance';
import { FieldRefusal, type RefusalCode } from './refusals';

/**
 * Certificates (body key 4). Rendered: stake registration, stake pool delegation, the two
 * together, and deregistration, in their Shelley and Conway encodings, each with the deposit it
 * pays or the refund it returns; vote delegation, alone or with the registration (GV-92); and a
 * DRep's registration, update and retirement, with their anchors and deposits (GV-93).
 * Pool and vote delegation in one certificate (tags 10 and 13) stay refused: they are separate
 * actions, each its own proposal. Every other tag refuses by name. Tags are the Conway CDDL's
 * (the SDK's internal `CertificateKind` uses the same numbers, which is not exported).
 *
 * Deposits: a Conway certificate states its amount; a Shelley one does not, and pays (or
 * returns) the protocol's `keyDeposit`, which the caller supplies. Either way the balance check
 * holds the body to the amount shown.
 */

export interface DepositView {
  lovelace: bigint;
  /** `body`: stated in the certificate (Conway). `protocol`: the stake key deposit the caller gave (Shelley form). */
  source: 'body' | 'protocol';
}

export interface PoolView {
  /** The complete bech32 pool id (pool1…). */
  poolId: string;
  /** The pool's operator key hash, lower-case hex. */
  keyHash: string;
}

/** Who a vote delegation names: a DRep by its credential, or one of the two predefined options. */
export type DRepView =
  | { kind: 'key' | 'script'; hash: string; drepId: string }
  | { kind: 'always_abstain' }
  | { kind: 'always_no_confidence' };

export type CertificateView =
  | { kind: 'stake_registration'; form: 'shelley' | 'conway'; credential: CredentialView; deposit: DepositView }
  | { kind: 'stake_deregistration'; form: 'shelley' | 'conway'; credential: CredentialView; refund: DepositView }
  | { kind: 'stake_delegation'; credential: CredentialView; pool: PoolView }
  | { kind: 'stake_registration_delegation'; credential: CredentialView; pool: PoolView; deposit: DepositView }
  | { kind: 'vote_delegation'; credential: CredentialView; drep: DRepView }
  | { kind: 'vote_registration_delegation'; credential: CredentialView; drep: DRepView; deposit: DepositView }
  | { kind: 'drep_registration'; credential: CredentialView; deposit: DepositView; anchor: AnchorView | null }
  | { kind: 'drep_retirement'; credential: CredentialView; refund: DepositView }
  | { kind: 'drep_update'; credential: CredentialView; anchor: AnchorView | null };

/** Certificate tags of the Conway CDDL. */
export const Kind = {
  StakeRegistration: 0,
  StakeDeregistration: 1,
  StakeDelegation: 2,
  PoolRegistration: 3,
  PoolRetirement: 4,
  GenesisKeyDelegation: 5,
  MoveInstantaneousRewards: 6,
  Registration: 7,
  Unregistration: 8,
  VoteDelegation: 9,
  StakeVoteDelegation: 10,
  StakeRegistrationDelegation: 11,
  VoteRegistrationDelegation: 12,
  StakeVoteRegistrationDelegation: 13,
  AuthCommitteeHot: 14,
  ResignCommitteeCold: 15,
  DrepRegistration: 16,
  DrepUnregistration: 17,
  UpdateDrep: 18,
} as const;

/** Refused tags and the code each refuses with. A tag not here and not rendered is `certificate_unknown`. */
const REFUSED_TAGS: ReadonlyMap<number, RefusalCode> = new Map<number, RefusalCode>([
  [Kind.PoolRegistration, 'certificate_pool_unsupported'],
  [Kind.PoolRetirement, 'certificate_pool_unsupported'],
  [Kind.StakeVoteDelegation, 'certificate_vote_delegation_unsupported'],
  [Kind.StakeVoteRegistrationDelegation, 'certificate_vote_delegation_unsupported'],
  [Kind.AuthCommitteeHot, 'certificate_governance_unsupported'],
  [Kind.ResignCommitteeCold, 'certificate_governance_unsupported'],
  // Genesis key delegation and MIR left the ledger with Conway.
  [Kind.GenesisKeyDelegation, 'certificate_unknown'],
  [Kind.MoveInstantaneousRewards, 'certificate_unknown'],
]);

/** Tags this module renders. */
export const RENDERED_CERTIFICATE_TAGS: readonly number[] = [
  Kind.StakeRegistration,
  Kind.StakeDeregistration,
  Kind.StakeDelegation,
  Kind.Registration,
  Kind.Unregistration,
  Kind.StakeRegistrationDelegation,
  Kind.VoteDelegation,
  Kind.VoteRegistrationDelegation,
  Kind.DrepRegistration,
  Kind.DrepUnregistration,
  Kind.UpdateDrep,
];

/** The code a certificate tag refuses with, or null when it is rendered. */
export function certificateTagRefusal(tag: number): RefusalCode | null {
  if (RENDERED_CERTIFICATE_TAGS.includes(tag)) return null;
  return REFUSED_TAGS.get(tag) ?? 'certificate_unknown';
}

function pool(item: Bytes, path: string): PoolView {
  const keyHash = decodeHash28(item, path);
  return { keyHash, poolId: String(Cardano.PoolId.fromKeyHash(Ed25519KeyHashHex(keyHash))) };
}

/** CIP-129 header bytes of a DRep id: key hash 0x22, script hash 0x23. */
const DREP_HEADER = { key: 0x22, script: 0x23 } as const;

/** The `drep` field: [0, key hash] / [1, script hash] / [2] always abstain / [3] always no confidence. */
function drep(item: Bytes, path: string): DRepView {
  const parts = readArray(item, path);
  if (parts.length === 0) throw new FieldRefusal('field_malformed', path, 'drep');
  const tag = readUint(parts[0], path);
  if (tag === 0n || tag === 1n) {
    if (parts.length !== 2) throw new FieldRefusal('field_malformed', path, 'drep');
    const kind = tag === 0n ? 'key' : 'script';
    const hash = decodeHash28(parts[1], path);
    const bytes = [DREP_HEADER[kind], ...(hash.match(/../g) ?? []).map(byte => parseInt(byte, 16))];
    return { kind, hash, drepId: bech32.encode('drep', bech32.toWords(bytes), 1023) };
  }
  if ((tag === 2n || tag === 3n) && parts.length === 1) return { kind: tag === 2n ? 'always_abstain' : 'always_no_confidence' };
  throw new FieldRefusal('field_malformed', path, 'drep');
}

function protocolDeposit(ctx: DecodeContext, path: string): DepositView {
  if (ctx.stakeKeyDepositLovelace === undefined) throw new FieldRefusal('deposit_unknown', path);
  return { lovelace: ctx.stakeKeyDepositLovelace, source: 'protocol' };
}

function arity(parts: Bytes[], want: number, path: string): void {
  if (parts.length !== want) throw new FieldRefusal('field_malformed', path, 'certificate_length');
}

/** One certificate, rendered or refused. */
export function decodeCertificate(item: Bytes, path: string, ctx: DecodeContext): CertificateView {
  const parts = readArray(item, path);
  if (parts.length === 0) throw new FieldRefusal('field_malformed', path, 'certificate_length');
  const tag = readUint(parts[0], path);
  const refusal = tag > 0xffn ? 'certificate_unknown' : certificateTagRefusal(Number(tag));
  if (refusal) throw new FieldRefusal(refusal, path, `tag_${tag}`);
  const credential = () => decodeCredential(parts[1], `${path}.credential`);
  switch (Number(tag)) {
    case Kind.StakeRegistration:
      arity(parts, 2, path);
      return { kind: 'stake_registration', form: 'shelley', credential: credential(), deposit: protocolDeposit(ctx, path) };
    case Kind.StakeDeregistration:
      arity(parts, 2, path);
      return { kind: 'stake_deregistration', form: 'shelley', credential: credential(), refund: protocolDeposit(ctx, path) };
    case Kind.StakeDelegation:
      arity(parts, 3, path);
      return { kind: 'stake_delegation', credential: credential(), pool: pool(parts[2], `${path}.pool`) };
    case Kind.Registration:
      arity(parts, 3, path);
      return { kind: 'stake_registration', form: 'conway', credential: credential(), deposit: { lovelace: readUint(parts[2], path), source: 'body' } };
    case Kind.Unregistration:
      arity(parts, 3, path);
      return { kind: 'stake_deregistration', form: 'conway', credential: credential(), refund: { lovelace: readUint(parts[2], path), source: 'body' } };
    case Kind.StakeRegistrationDelegation:
      arity(parts, 4, path);
      return {
        kind: 'stake_registration_delegation',
        credential: credential(),
        pool: pool(parts[2], `${path}.pool`),
        deposit: { lovelace: readUint(parts[3], path), source: 'body' },
      };
    case Kind.VoteDelegation:
      arity(parts, 3, path);
      return { kind: 'vote_delegation', credential: credential(), drep: drep(parts[2], `${path}.drep`) };
    case Kind.VoteRegistrationDelegation:
      arity(parts, 4, path);
      return {
        kind: 'vote_registration_delegation',
        credential: credential(),
        drep: drep(parts[2], `${path}.drep`),
        deposit: { lovelace: readUint(parts[3], path), source: 'body' },
      };
    case Kind.DrepRegistration:
      arity(parts, 4, path);
      return {
        kind: 'drep_registration',
        credential: credential(),
        deposit: { lovelace: readUint(parts[2], path), source: 'body' },
        anchor: decodeAnchor(parts[3], `${path}.anchor`),
      };
    case Kind.DrepUnregistration:
      arity(parts, 3, path);
      return { kind: 'drep_retirement', credential: credential(), refund: { lovelace: readUint(parts[2], path), source: 'body' } };
    case Kind.UpdateDrep:
      arity(parts, 3, path);
      return { kind: 'drep_update', credential: credential(), anchor: decodeAnchor(parts[2], `${path}.anchor`) };
    default:
      throw new FieldRefusal('certificate_unknown', path, `tag_${tag}`);
  }
}

/** What a rendered certificate means, as one string: its kind, form and every decoded field. */
const meaningOf = (view: CertificateView): string =>
  JSON.stringify(view, (_, value: unknown) => (typeof value === 'bigint' ? value.toString() : value));

/**
 * The certificates field: a set of certificates, each rendered or refused on its own. A repeat is
 * refused by what the certificate means (its tag and decoded fields), as inputs and required
 * signers are: two encodings of one certificate (an indefinite-length array, a longer integer
 * head) are the same element of the ledger's set, and `readSet` compares bytes only.
 */
export function decodeCertificates(item: Bytes, path: string, ctx: DecodeContext): CertificateView[] {
  const views: CertificateView[] = [];
  const items = readSet(item, path);
  if (items.length === 0) throw new FieldRefusal('field_malformed', path, 'empty');
  items.forEach((cert, i) => {
    const view = ctx.refusals.guard(`${path}[${i}]`, () => decodeCertificate(cert, `${path}[${i}]`, ctx));
    if (view) views.push(view);
  });
  if (new Set(views.map(meaningOf)).size !== views.length) throw new FieldRefusal('field_malformed', path, 'duplicate_element');
  return views;
}

/** Deposits the certificates pay and refunds they return, in lovelace. */
export function certificateDeposits(certificates: readonly CertificateView[]): { paid: bigint; refunded: bigint } {
  let paid = 0n;
  let refunded = 0n;
  for (const cert of certificates) {
    if (cert.kind === 'stake_registration' || cert.kind === 'stake_registration_delegation' || cert.kind === 'vote_registration_delegation' || cert.kind === 'drep_registration') paid += cert.deposit.lovelace;
    if (cert.kind === 'stake_deregistration' || cert.kind === 'drep_retirement') refunded += cert.refund.lovelace;
  }
  return { paid, refunded };
}
