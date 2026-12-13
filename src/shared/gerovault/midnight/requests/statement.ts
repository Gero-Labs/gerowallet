/**
 * Statement digests, computed with the pinned build's own `pureCircuits`, and the request bodies
 * as the contract's values.
 *
 * - `payout`: `payoutDigest(vault, network, nonce, expiry, recipient, amount)`.
 * - Every other signed kind: `ownerStatementDigest(domain, vault, network, nonce, expiry, subject)`,
 *   where the subject is the commitment of its body:
 *   - an owner set: `ownerSetCommitment`;
 *   - a policy: `policyCommitment`;
 *   - a guardian set or a recovery configuration: `recoveryConfigCommitment`, with each guardian's
 *     `guardianCommitment(key, salt)`.
 * - Words: the domain and the network id are UTF-8 zero-padded to 32 bytes; the vault is the
 *   32-byte contract address. Labels are claims and never part of a digest.
 * - A maintenance update signs no statement (its digest is the SHA-256 of its `dataToSign`).
 *
 * Encoding never judges content: an identity key or a zero cap is encoded as given and refused by
 * the rules. What cannot be encoded at all (a slot count the build does not have, an address of
 * another network, a number out of the contract's range) throws `StatementEncodingError`.
 */
import { loadMidnightVaultContract, midnightVaultBuild, type MidnightContractOwner, type MidnightContractPolicy, type MidnightContractRecoveryConfig } from '@/chains/midnight/vault/build';
import { fieldElementFromHex, fieldElementToHex, jubjubPointFromHex, type FieldElement } from '@/shared/gerovault/midnight/keys';
import {
  MIDNIGHT_REQUEST_KIND_INFO,
  type FieldHex,
  type Hex32,
  type MidnightGuardianSetBody,
  type MidnightOwnerSetBody,
  type MidnightPolicyBody,
  type MidnightRecoveryConfigBody,
  type MidnightRequestBodies,
  type MidnightRequestKind,
  type MidnightVaultNetwork,
} from '@/modules/gerovault/midnight/contracts';
import { userAddressBytes } from './address';

export class StatementEncodingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StatementEncodingError';
  }
}

export interface StatementInput<K extends MidnightRequestKind = MidnightRequestKind> {
  readonly network: MidnightVaultNetwork;
  readonly contract: Hex32;
  readonly kind: K;
  /** Decimal. */
  readonly nonce: string;
  readonly expiry: number;
  readonly body: MidnightRequestBodies[K];
}

interface ContractPoint {
  readonly x: bigint;
  readonly y: bigint;
}

const IDENTITY: ContractPoint = Object.freeze({ x: 0n, y: 1n });
const U64_MAX = (1n << 64n) - 1n;
const U128_MAX = (1n << 128n) - 1n;

function fail(message: string): never {
  throw new StatementEncodingError(message);
}

/** UTF-8 text zero-padded to one 32-byte word. */
export function textWord(text: string): Uint8Array {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > 32) fail('A word is at most 32 bytes');
  const word = new Uint8Array(32);
  word.set(bytes);
  return word;
}

function hexBytes(hex: unknown, length: number): Uint8Array {
  if (typeof hex !== 'string' || hex.length !== length * 2 || !/^[0-9a-f]*$/.test(hex)) fail(`Expected ${length} bytes of lowercase hex`);
  return Uint8Array.from((hex.match(/../g) ?? []).map(pair => Number.parseInt(pair, 16)));
}

function point(hex: unknown): ContractPoint {
  const p = jubjubPointFromHex(hex);
  if (!p) fail('Expected a Jubjub point');
  return { x: p.x, y: p.y };
}

function unsigned(value: unknown, max: bigint): bigint {
  let n: bigint;
  if (typeof value === 'number' && Number.isSafeInteger(value)) n = BigInt(value);
  else if (typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value)) n = BigInt(value);
  else fail('Expected an unsigned integer');
  if (n < 0n || n > max) fail('An integer is out of the contract range');
  return n;
}

function slots<T>(values: readonly T[], count: number, what: string): readonly T[] {
  if (!Array.isArray(values) || values.length !== count) fail(`${what}: expected ${count} slots`);
  return values;
}

function field(hex: FieldHex): bigint {
  const value = fieldElementFromHex(hex);
  if (value === undefined) fail('Expected a field element');
  return value;
}

export interface BuildSlots {
  readonly ownerSlots: number;
  readonly whitelistEntries: number;
  readonly delegateSlots: number;
  readonly guardianSlots: number;
}

export function contractOwners(set: Pick<MidnightOwnerSetBody, 'owners'>, sizes: BuildSlots): MidnightContractOwner[] {
  return slots(set.owners, sizes.ownerSlots, 'owners').map(slot => (slot === null
    ? { approvalKey: IDENTITY, upgradeKey: new Uint8Array(32) }
    : { approvalKey: point(slot.approvalKey), upgradeKey: hexBytes(slot.upgradeKey, 32) }));
}

export function contractPolicy(policy: MidnightPolicyBody, network: MidnightVaultNetwork, sizes: BuildSlots): MidnightContractPolicy {
  return {
    whitelistEnabled: policy.whitelistEnabled === true,
    whitelist: slots(policy.whitelist, sizes.whitelistEntries, 'whitelist').map(entry => {
      if (entry === null) return { active: false, recipient: new Uint8Array(32), scope: 0 };
      const recipient = userAddressBytes(entry.recipient, network) ?? fail('A whitelist recipient is not a user address of this network');
      return { active: true, recipient, scope: entry.scope === 'any' ? 1 : 0 };
    }),
    delegates: slots(policy.delegates, sizes.delegateSlots, 'delegates').map(slot => (slot === null
      ? { active: false, key: IDENTITY, cap: 0n, period: 0n }
      : { active: true, key: point(slot.key), cap: unsigned(slot.cap, U128_MAX), period: unsigned(slot.period, U64_MAX) })),
  } as MidnightContractPolicy;
}

function recoverySettings(config: Omit<MidnightRecoveryConfigBody, 'guardians'>): Omit<MidnightContractRecoveryConfig, 'guardians'> {
  return {
    threshold: unsigned(config.threshold, 255n),
    recoveryDelay: unsigned(config.recoveryDelay, U64_MAX),
    cooldown: unsigned(config.cooldown, U64_MAX),
    expiryWindow: unsigned(config.expiryWindow, U64_MAX),
  };
}

export function contractRecoveryConfig(config: MidnightRecoveryConfigBody, sizes: BuildSlots): MidnightContractRecoveryConfig {
  return { guardians: slots(config.guardians, sizes.guardianSlots, 'guardians').map(c => (c === null ? 0n : field(c))), ...recoverySettings(config) };
}

type PureCircuits = Awaited<ReturnType<typeof loadMidnightVaultContract>>['pureCircuits'];

/** The commitment each guardian of a guardian set opens, as the contract computes it (FieldHex, null for an empty slot). */
export function guardianSetCommitments(pure: PureCircuits, guardians: MidnightGuardianSetBody['guardians'], sizes: BuildSlots): (FieldHex | null)[] {
  return slots(guardians, sizes.guardianSlots, 'guardians').map(g => (g === null
    ? null
    : fieldElementToHex(pure.guardianCommitment(point(g.key), hexBytes(g.salt, 32)) as FieldElement)));
}

/** The pinned build's pure circuits and slot sizes. Throws `StatementEncodingError` for a build it does not pin. */
export async function pinnedCircuits(buildId: string): Promise<{ readonly pure: PureCircuits; readonly sizes: BuildSlots }> {
  const build = midnightVaultBuild(buildId) ?? fail('Not a pinned build');
  const { pureCircuits } = await loadMidnightVaultContract(build.buildId);
  return { pure: pureCircuits, sizes: build.constants };
}

/** The statement digest of a signed request, as the request file writes it (32 bytes little-endian, hex). */
export async function statementDigest(buildId: string, input: StatementInput): Promise<Hex32> {
  const info = MIDNIGHT_REQUEST_KIND_INFO[input.kind];
  if (!info || info.domain === null) fail('This kind signs no statement');
  const { pure, sizes } = await pinnedCircuits(buildId);
  const vault = { bytes: hexBytes(input.contract, 32) };
  const network = textWord(input.network);
  const nonce = unsigned(input.nonce, U64_MAX);
  const expiry = unsigned(input.expiry, U64_MAX);

  let digest: bigint;
  switch (input.kind) {
    case 'payout': {
      const body = input.body as MidnightRequestBodies['payout'];
      const recipient = userAddressBytes(body.recipient, input.network) ?? fail('The recipient is not a user address of this network');
      digest = pure.payoutDigest(vault, network, nonce, expiry, { bytes: recipient }, unsigned(body.amount, U128_MAX));
      break;
    }
    case 'propose-owners':
    case 'cancel-owners':
    case 'cancel-recovery':
    case 'propose-recovery':
    case 'withdraw-recovery': {
      const body = input.body as MidnightOwnerSetBody;
      const subject = pure.ownerSetCommitment(contractOwners(body, sizes), unsigned(body.threshold, 255n));
      digest = pure.ownerStatementDigest(textWord(info.domain), vault, network, nonce, expiry, subject);
      break;
    }
    case 'propose-policy':
    case 'cancel-policy':
    case 'narrow-policy': {
      const subject = pure.policyCommitment(contractPolicy(input.body as MidnightPolicyBody, input.network, sizes));
      digest = pure.ownerStatementDigest(textWord(info.domain), vault, network, nonce, expiry, subject);
      break;
    }
    case 'propose-guardians': {
      const body = input.body as MidnightGuardianSetBody;
      const config = { ...body, guardians: guardianSetCommitments(pure, body.guardians, sizes) };
      const subject = pure.recoveryConfigCommitment(contractRecoveryConfig(config, sizes));
      digest = pure.ownerStatementDigest(textWord(info.domain), vault, network, nonce, expiry, subject);
      break;
    }
    case 'cancel-guardians': {
      const subject = pure.recoveryConfigCommitment(contractRecoveryConfig(input.body as MidnightRecoveryConfigBody, sizes));
      digest = pure.ownerStatementDigest(textWord(info.domain), vault, network, nonce, expiry, subject);
      break;
    }
    default:
      fail('This kind signs no statement');
  }
  return fieldElementToHex(digest as FieldElement);
}
