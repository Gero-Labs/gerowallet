/**
 * `MidnightVaultRequests`: the review of a request file, the creation of one, and the check of an
 * approval file, all on this device. Pure apart from loading the pinned build (the statement
 * digests) and the injected maintenance rebuilder.
 *
 * The review is all or nothing: a complete `MidnightRequestReview`, or every refusal it found.
 * - Only a file it cannot read stops it early.
 * - The file is judged against the vault record (network, contract, build, acceptance, this seed's
 *   role) and, when there is one, against the state just read (nonces, the pending change a
 *   cancel names, the whitelist, owners and delegates).
 * - The digest is recomputed with the vault's pinned build, and the content judged as the contract
 *   would judge it (`rules.ts`).
 * - Owners and the committee need a state read: without one the review refuses
 *   (`STATE_UNAVAILABLE`). A guardian may review without one, and the review then says so
 *   (`STATE_UNREAD`).
 * - A request file carries no maintenance update bytes. The update is rebuilt on this device from
 *   the file (`midnightRequestMaintenanceSpec`: the body, the contract, the committee counter)
 *   with the vault's pinned build, and must read back as exactly what the file says. A
 *   `maintenance` request's digest is the SHA-256 of the rebuilt update's `dataToSign`, so it is
 *   a function of the file's contract, counter and body and of the pinned keys, nothing else.
 *   The committee an update installs is always the owners' upgrade keys at the owner threshold:
 *   the proposed owners' for `propose-owners`, the current owners' for a `maintenance` request.
 * - A payout to one of this wallet's own unshielded addresses is flagged
 *   (`RECIPIENT_IS_OWN_ADDRESS`) when the caller passes them (`context.ownAddresses`). Whether a
 *   recipient is another owner cannot be told: owner keys say nothing about addresses, and the
 *   record keeps none.
 * - `createRequest` takes recipients as a person typed, pasted or scanned them and lowercases an
 *   all-upper-case address (`normalizeUserAddressInput`); a file is read strictly, lower case only.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { MIDNIGHT_VAULT_CIRCUITS, isMidnightVaultBuildAllowed, midnightVaultBuild, type MidnightVaultBuild } from '@/chains/midnight/vault/build';
import {
  checkJubjubSignature,
  fieldElementFromHex,
  guardianCommitment,
  isUpgradePublicKey,
  jubjubPointFromHex,
  jubjubPointHex,
  readKeyCard,
  requestCode,
  verifyUpgrade,
} from '@/shared/gerovault/midnight/keys';
import {
  MIDNIGHT_FILE_VERSION,
  MIDNIGHT_REQUEST_FILE_TYPE,
  MIDNIGHT_REQUEST_KIND_INFO,
  MIDNIGHT_VAULT_TIMING,
  isGeroVaultMidnightNetwork,
  type Hex32,
  type JubjubSignatureHex,
  type MidnightApprovalFile,
  type MidnightGuardianSetBody,
  type MidnightMaintenanceBody,
  type MidnightOwnerSetBody,
  type MidnightPolicyBody,
  type MidnightRecoveryConfigBody,
  type MidnightRefusalCode,
  type MidnightRequestBodies,
  type MidnightRequestFile,
  type MidnightRequestKind,
  type MidnightRequestReview,
  type MidnightReviewContent,
  type MidnightReviewContext,
  type MidnightReviewResult,
  type MidnightReviewWarning,
  type MidnightVaultChainState,
  type MidnightVaultLedgerView,
  type MidnightVaultRecord,
  type MidnightVaultRequests,
} from '@/modules/gerovault/midnight/contracts';
import {
  midnightRequestMaintenanceSpec,
  ownerSetCommittee,
  sameMaintenanceBody,
  type MidnightDecodedMaintenance,
  type MidnightMaintenanceRebuilder,
  type MidnightMaintenanceSpec,
} from './maintenance';
import { normalizeUserAddressInput, userAddressBytes } from './address';
import { parseApprovalFile, parseRequestFile } from './parse';
import {
  guardianSetRefusals,
  isValidKey,
  narrows,
  ownerSetRefusals,
  payoutRefusals,
  policyRefusals,
  sameOwnerSet,
  samePolicy,
  sameRecoveryConfig,
  type RuleContext,
} from './rules';
import { statementDigest } from './statement';

/** Thrown by `createRequest` with every refusal its own review found. */
export class MidnightRequestError extends Error {
  readonly refusals: readonly MidnightRefusalCode[];

  constructor(refusals: readonly MidnightRefusalCode[]) {
    super(`The request would be refused: ${refusals.join(', ')}`);
    this.name = 'MidnightRequestError';
    this.refusals = Object.freeze([...refusals]);
  }
}

export interface MidnightVaultRequestsOptions {
  /** Rebuilds the maintenance updates `maintenance` and `propose-owners` requests stand for. */
  readonly maintenance: MidnightMaintenanceRebuilder;
}

const hexOf = (bytes: Uint8Array): string => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');

/** The state read, when it is one of this vault and decodes. */
function usableState(record: MidnightVaultRecord, state: MidnightVaultChainState | null): (MidnightVaultChainState & { readonly ledger: MidnightVaultLedgerView }) | null {
  if (!state || !state.ledger || state.contractAddress !== record.contractAddress || state.network !== record.network) return null;
  return state as MidnightVaultChainState & { readonly ledger: MidnightVaultLedgerView };
}

/** Guardian keys this device holds cards for. */
function knownGuardianKeys(record: MidnightVaultRecord): string[] {
  return record.participants.guardians.flatMap(guardian => {
    if (!guardian?.card) return [];
    const read = readKeyCard(guardian.card, { network: record.network, role: 'guardian' });
    return read.ok && read.card.role === 'guardian' ? [jubjubPointHex(read.card.key)] : [];
  });
}

function chainNonce(kind: MidnightRequestKind, state: ReturnType<typeof usableState>): string | null {
  if (!state) return null;
  const nonce = MIDNIGHT_REQUEST_KIND_INFO[kind].nonce;
  return nonce === 'owner' ? state.ledger.nonce : nonce === 'recovery' ? state.ledger.recoveryNonce : state.committee.counter;
}

function compareNonce(value: string, chain: string, out: Set<MidnightRefusalCode>): void {
  const a = BigInt(value);
  const b = BigInt(chain);
  if (a < b) out.add('NONCE_STALE');
  else if (a > b) out.add('NONCE_AHEAD');
}

function sameKeys(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && [...a].sort().join() === [...b].sort().join();
}

/** The checks of what a maintenance update does, against the vault's build and owners. */
function maintenanceBodyRefusals(body: MidnightMaintenanceBody, build: MidnightVaultBuild | undefined, owners: MidnightOwnerSetBody | null, out: Set<MidnightRefusalCode>): void {
  const known = (circuit: string) => (MIDNIGHT_VAULT_CIRCUITS as readonly string[]).includes(circuit);
  for (const insert of body.inserts) {
    if (!known(insert.circuit)) out.add('MAINTENANCE_UNKNOWN_CIRCUIT');
    else if (!build || build.circuits[insert.circuit].verifierKey.sha256 !== insert.verifierKeySha256) out.add('MAINTENANCE_KEY_MISMATCH');
  }
  if (body.removals.some(circuit => !known(circuit))) out.add('MAINTENANCE_UNKNOWN_CIRCUIT');
  const authority = body.authority;
  if (authority === null) return;
  const valid = authority.keys.length > 0 && authority.keys.every(isUpgradePublicKey) && new Set(authority.keys).size === authority.keys.length
    && authority.threshold >= 1 && authority.threshold <= authority.keys.length;
  if (!valid) {
    out.add('MAINTENANCE_AUTHORITY_INVALID');
    return;
  }
  if (owners && !(sameKeys(authority.keys, ownerSetCommittee(owners).keys) && authority.threshold === owners.threshold)) out.add('MAINTENANCE_COMMITTEE_MISMATCH');
}

/** The body refusals that already say why an update cannot be rebuilt as the file describes it. */
const EXPLAINS_REBUILD: readonly MidnightRefusalCode[] = ['MAINTENANCE_UNKNOWN_CIRCUIT', 'MAINTENANCE_KEY_MISMATCH', 'MAINTENANCE_AUTHORITY_INVALID'];

/** The update `spec` describes, rebuilt on this device, or undefined when it cannot be built. */
async function rebuildMaintenance(rebuilder: MidnightMaintenanceRebuilder, spec: MidnightMaintenanceSpec | undefined): Promise<MidnightDecodedMaintenance | undefined> {
  if (!spec) return undefined;
  try {
    return await rebuilder.rebuild(spec);
  } catch {
    return undefined;
  }
}

/** Whether the rebuilt update is the one the spec describes: this contract, this counter, this body. */
function isUpdateOf(rebuilt: MidnightDecodedMaintenance, spec: MidnightMaintenanceSpec): boolean {
  return rebuilt.contract === spec.contract && rebuilt.counter === spec.counter && sameMaintenanceBody(rebuilt.body, spec.body);
}

/** Whether `recipient` names the same 32 bytes as one of the wallet's own addresses; entries that are no address of `network` are ignored. */
function isOwnAddress(recipient: string, own: readonly unknown[] | undefined, network: MidnightRequestFile['network']): boolean {
  if (!Array.isArray(own) || own.length === 0) return false;
  const bytes = userAddressBytes(recipient, network);
  if (!bytes) return false;
  const target = hexOf(bytes);
  return own.some(address => {
    const candidate = userAddressBytes(address, network);
    return candidate !== undefined && hexOf(candidate) === target;
  });
}

/**
 * A body as `createRequest` receives it, with every recipient a person may have typed, pasted or
 * scanned put in the one spelling files carry. A recipient the normalizer refuses (mixed case, not
 * an address) is left as it came, and the review then refuses it (`RECIPIENT_INVALID`).
 */
function withNormalizedRecipients<K extends MidnightRequestKind>(kind: K, body: MidnightRequestBodies[K], network: MidnightRequestFile['network']): MidnightRequestBodies[K] {
  const normalized = (recipient: unknown): unknown => {
    const result = normalizeUserAddressInput(recipient, network);
    return result.ok === true ? result.address : recipient;
  };
  if (kind === 'payout') {
    const payout = body as MidnightRequestBodies['payout'];
    return { ...payout, recipient: normalized(payout?.recipient) } as unknown as MidnightRequestBodies[K];
  }
  if (kind === 'propose-policy' || kind === 'narrow-policy') {
    const policy = body as MidnightPolicyBody;
    if (!Array.isArray(policy?.whitelist)) return body;
    return { ...policy, whitelist: policy.whitelist.map(entry => (entry === null ? null : { ...entry, recipient: normalized(entry?.recipient) })) } as unknown as MidnightRequestBodies[K];
  }
  return body;
}

interface ReviewOptions {
  /** `createRequest`: the proposer need not sign. */
  readonly anyProposer?: boolean;
}

async function reviewFile(file: MidnightRequestFile, context: MidnightReviewContext, rebuilder: MidnightMaintenanceRebuilder, options: ReviewOptions = {}): Promise<MidnightReviewResult> {
  const refusals = new Set<MidnightRefusalCode>();
  const warnings: MidnightReviewWarning[] = [];
  const { record, now } = context;
  const info = MIDNIGHT_REQUEST_KIND_INFO[file.kind];

  // The file and the vault it names.
  if (file.network !== record.network) refusals.add('WRONG_NETWORK');
  if (!isGeroVaultMidnightNetwork(file.network)) refusals.add('NETWORK_CLOSED');
  if (file.contract !== record.contractAddress) refusals.add('OTHER_VAULT');
  if (record.status !== 'accepted') refusals.add('VAULT_NOT_ACCEPTED');
  const fileBuild = midnightVaultBuild(file.build);
  const vaultBuild = midnightVaultBuild(record.build);
  if (!fileBuild || !vaultBuild) refusals.add('UNKNOWN_BUILD');
  else {
    if (file.build !== record.build) refusals.add('BUILD_MISMATCH');
    if (!isMidnightVaultBuildAllowed(file.build, file.network)) refusals.add('BUILD_NOT_ALLOWED');
  }
  const signerRole = info.signers === 'guardians' ? 'guardian' : 'owner';
  if (!options.anyProposer && !record.self.some(self => self.role === signerRole)) refusals.add('NOT_A_SIGNER');

  // The state.
  const state = usableState(record, context.state);
  const ledger = state?.ledger ?? null;
  if (!state) {
    if (info.signers === 'guardians' && context.state === null) warnings.push('STATE_UNREAD');
    else refusals.add('STATE_UNAVAILABLE');
  }

  // The statement.
  if (file.expiry - MIDNIGHT_VAULT_TIMING.NODE_TIME_MARGIN <= now) refusals.add('EXPIRED');
  else if (file.expiry - now > info.maxExpirySeconds) refusals.add('EXPIRY_TOO_FAR');
  const nonce = chainNonce(file.kind, state);
  if (nonce !== null) compareNonce(file.nonce, nonce, refusals);

  // The maintenance part: only an owner change names a committee counter of its own (a
  // `maintenance` request signs that counter as its nonce). The update is rebuilt here, with the
  // vault's own build, never taken from the file.
  if (file.kind === 'propose-owners' && !file.maintenance) refusals.add('MAINTENANCE_MISSING');
  if (file.kind !== 'propose-owners' && file.maintenance) refusals.add('MAINTENANCE_UNEXPECTED');
  const spec = vaultBuild && file.build === record.build ? midnightRequestMaintenanceSpec(file) : undefined;
  const rebuilt = await rebuildMaintenance(rebuilder, spec);

  // The content.
  const rules: RuleContext = { network: file.network, constants: (vaultBuild ?? fileBuild)?.constants, ledger, guardianKeys: knownGuardianKeys(record) };
  const current: MidnightOwnerSetBody | null = ledger ? { owners: ledger.owners, threshold: ledger.threshold } : null;
  let content: MidnightReviewContent;
  switch (file.kind) {
    case 'payout': {
      const { whitelisted } = payoutRefusals(file.body, rules, refusals);
      content = { kind: 'payout', recipient: file.body.recipient, amount: file.body.amount, whitelisted };
      if (state && BigInt(file.body.amount) > BigInt(state.balance)) warnings.push('ABOVE_BALANCE');
      if (isOwnAddress(file.body.recipient, context.ownAddresses, file.network)) warnings.push('RECIPIENT_IS_OWN_ADDRESS');
      break;
    }
    case 'propose-owners': {
      const setRefusals = new Set<MidnightRefusalCode>();
      ownerSetRefusals(file.body, rules, setRefusals);
      for (const code of setRefusals) refusals.add(code);
      const committee = ownerSetCommittee(file.body);
      if (spec) {
        // The handover installs exactly the proposed owners' committee: it is built from them. An
        // owner set the rules refuse may give no committee at all, which they have already said.
        if (!rebuilt) {
          if (setRefusals.size === 0) refusals.add('MAINTENANCE_MALFORMED');
        } else if (!isUpdateOf(rebuilt, spec)) {
          refusals.add('MAINTENANCE_MISMATCH');
        }
        if (state) compareNonce(spec.counter, state.committee.counter, refusals);
      }
      content = { kind: 'propose-owners', proposed: file.body, current, committee };
      break;
    }
    case 'cancel-owners': {
      if (ledger && !(ledger.pendingOwners && sameOwnerSet(file.body, ledger.pendingOwners))) refusals.add('NOT_PENDING');
      content = { kind: 'cancel-owners', proposed: file.body, current };
      break;
    }
    case 'propose-recovery':
    case 'withdraw-recovery':
    case 'cancel-recovery': {
      if (file.kind === 'propose-recovery') ownerSetRefusals(file.body, rules, refusals);
      const pending = ledger?.pendingRecovery && sameOwnerSet(file.body, ledger.pendingRecovery) ? ledger.pendingRecovery : null;
      if (ledger && file.kind !== 'propose-recovery' && !pending) refusals.add('NOT_PENDING');
      content = {
        kind: file.kind,
        proposed: file.body,
        current,
        appliesFrom: pending?.executableAfter ?? null,
        expiresAfter: pending?.expiresAfter ?? null,
        approvedSlots: pending ? pending.approvedBy.flatMap((approved, slot) => (approved ? [slot] : [])) : [],
      };
      break;
    }
    case 'propose-policy':
    case 'narrow-policy':
    case 'cancel-policy': {
      const policy: MidnightPolicyBody = file.body;
      if (file.kind === 'cancel-policy') {
        if (ledger && !(ledger.pendingPolicy && samePolicy(policy, ledger.pendingPolicy.policy, file.network))) refusals.add('NOT_PENDING');
      } else {
        policyRefusals(policy, rules, refusals);
        if (file.kind === 'narrow-policy' && ledger && !narrows(ledger.policy, policy, file.network)) refusals.add('POLICY_WIDENS');
      }
      content = { kind: file.kind, policy, current: ledger?.policy ?? null };
      break;
    }
    case 'propose-guardians': {
      const guardians: MidnightGuardianSetBody = file.body;
      guardianSetRefusals(guardians, rules, refusals);
      content = { kind: 'propose-guardians', guardians, current: ledger?.recovery ?? null, cancelsPendingRecovery: ledger?.pendingRecovery != null };
      break;
    }
    case 'cancel-guardians': {
      const config: MidnightRecoveryConfigBody = file.body;
      if (ledger && !(ledger.pendingGuardians && sameRecoveryConfig(config, ledger.pendingGuardians.config))) refusals.add('NOT_PENDING');
      content = { kind: 'cancel-guardians', config };
      break;
    }
    case 'maintenance': {
      const update: MidnightMaintenanceBody = file.body;
      const bodyRefusals = new Set<MidnightRefusalCode>();
      maintenanceBodyRefusals(update, vaultBuild, current, bodyRefusals);
      for (const code of bodyRefusals) refusals.add(code);
      if (spec) {
        const explained = EXPLAINS_REBUILD.some(code => bodyRefusals.has(code));
        if (!rebuilt) {
          // Nothing of the narrow cases can be built from this body (an empty update, a circuit
          // twice, a counter that cannot be raised).
          if (!explained) refusals.add('MAINTENANCE_MALFORMED');
        } else if (!isUpdateOf(rebuilt, spec)) {
          // The update this body builds is another one: its entries are not in the one order an
          // update has, so it has no digest of its own.
          if (!explained) refusals.add('MAINTENANCE_MISMATCH');
        } else if (hexOf(sha256(rebuilt.dataToSign)) !== file.digest) {
          refusals.add('DIGEST_MISMATCH');
        }
      }
      content = { kind: 'maintenance', update };
      break;
    }
  }

  // The digest, recomputed with the vault's pinned build.
  if (file.kind !== 'maintenance' && vaultBuild) {
    try {
      const digest = await statementDigest(vaultBuild.buildId, { network: file.network, contract: file.contract, kind: file.kind, nonce: file.nonce, expiry: file.expiry, body: file.body });
      if (digest !== file.digest) refusals.add('DIGEST_MISMATCH');
    } catch {
      // The body does not encode: a content rule has refused it, or else the file is malformed.
      if (refusals.size === 0) refusals.add('FILE_MALFORMED');
    }
  }

  if (refusals.size > 0) return { ok: false, refusals: [...refusals] };

  if (vaultBuild!.profile === 'test') warnings.unshift('TEST_DELAYS');
  const stored = record.requests.find(r => r.request.digest === file.digest);
  const threshold = !state ? null : info.signers === 'owners' ? state.ledger.threshold : info.signers === 'guardians' ? state.ledger.recovery.threshold : state.committee.threshold;
  const digestField = fieldElementFromHex(file.digest);
  const review: MidnightRequestReview = {
    request: file,
    build: { buildId: vaultBuild!.buildId, profile: vaultBuild!.profile },
    network: file.network,
    contract: file.contract,
    nonce: { kind: info.nonce, value: file.nonce },
    expiry: file.expiry,
    requestCode: info.requestCode && digestField !== undefined ? requestCode({ network: file.network, contract: file.contract, digest: digestField }) : null,
    approvals: stored && threshold !== null ? { collected: stored.approvals.length, threshold } : null,
    stateRead: state ? { source: state.source, blockHeight: state.block.height, at: state.readAt } : null,
    content,
    warnings,
  };
  return { ok: true, review };
}

async function createRequest<K extends MidnightRequestKind>(
  kind: K,
  given: MidnightRequestBodies[K],
  context: MidnightReviewContext & { readonly expiry: number; readonly retry?: MidnightRequestFile['retry'] },
  rebuilder: MidnightMaintenanceRebuilder,
): Promise<MidnightRequestFile<K>> {
  const { record } = context;
  const body = withNormalizedRecipients(kind, given, record.network);
  const info = MIDNIGHT_REQUEST_KIND_INFO[kind];
  const state = usableState(record, context.state);
  const nonce = chainNonce(kind, state);
  if (nonce === null) throw new MidnightRequestError(['STATE_UNAVAILABLE']);

  let digest: Hex32 = '00'.repeat(32);
  if (kind === 'maintenance') {
    // The digest of a maintenance request is over the update this device builds from the body.
    const spec: MidnightMaintenanceSpec = { network: record.network, contract: record.contractAddress, build: record.build, counter: nonce, body: body as MidnightMaintenanceBody };
    const rebuilt = await rebuildMaintenance(rebuilder, spec);
    if (rebuilt) digest = hexOf(sha256(rebuilt.dataToSign));
  } else {
    digest = await statementDigest(record.build, { network: record.network, contract: record.contractAddress, kind, nonce, expiry: context.expiry, body }).catch(() => digest);
  }
  const draft = {
    type: MIDNIGHT_REQUEST_FILE_TYPE,
    version: MIDNIGHT_FILE_VERSION,
    network: record.network,
    contract: record.contractAddress,
    build: record.build,
    kind,
    signers: info.signers,
    nonce,
    expiry: context.expiry,
    body,
    digest,
    // An owner change names the committee counter its handover is built at: the one just read.
    ...(kind === 'propose-owners' && state ? { maintenance: { counter: state.committee.counter } } : {}),
    ...(context.retry === undefined ? {} : { retry: context.retry }),
    createdAt: context.now * 1000,
  };
  const parsed = parseRequestFile(JSON.stringify(draft));
  if (parsed.ok === false) throw new MidnightRequestError(parsed.refusals);
  const result = await reviewFile(parsed.file, context, rebuilder, { anyProposer: true });
  if (result.ok === false) throw new MidnightRequestError(result.refusals);
  return parsed.file as MidnightRequestFile<K>;
}

/** A little-endian 32-byte hex value as a number. */
function littleEndian(hex: string): bigint {
  let value = 0n;
  for (let i = hex.length - 2; i >= 0; i -= 2) value = (value << 8n) | BigInt(Number.parseInt(hex.slice(i, i + 2), 16));
  return value;
}

function jubjubSignatureOk(key: string, digest: Hex32, signature: JubjubSignatureHex): boolean {
  const announcement = jubjubPointFromHex(signature.announcement);
  if (!announcement) return false;
  return checkJubjubSignature(jubjubPointFromHex(key), fieldElementFromHex(digest), { announcement, response: littleEndian(signature.response) }).ok === true;
}

function sameSigner(a: MidnightApprovalFile, b: MidnightApprovalFile): boolean {
  if (a.role !== b.role) return false;
  if (a.role === 'committee' && b.role === 'committee') return a.upgrade.key === b.upgrade.key;
  return a.role !== 'committee' && b.role !== 'committee' && a.approvalKey === b.approvalKey;
}

async function checkApproval(
  text: string,
  request: MidnightRequestFile,
  context: MidnightReviewContext & { readonly collected: readonly MidnightApprovalFile[] },
  rebuilder: MidnightMaintenanceRebuilder,
): Promise<{ readonly ok: true; readonly approval: MidnightApprovalFile } | { readonly ok: false; readonly refusals: readonly MidnightRefusalCode[] }> {
  const parsed = parseApprovalFile(text);
  if (parsed.ok === false) return parsed;
  const approval = parsed.approval;
  if (approval.network !== request.network || approval.contract !== request.contract || approval.digest !== request.digest) {
    return { ok: false, refusals: ['APPROVAL_OTHER_REQUEST'] };
  }
  const signers = MIDNIGHT_REQUEST_KIND_INFO[request.kind].signers;
  const role = signers === 'owners' ? 'owner' : signers === 'guardians' ? 'guardian' : 'committee';
  if (approval.role !== role) return { ok: false, refusals: ['APPROVAL_NOT_A_SIGNER'] };
  const state = usableState(context.record, context.state);
  if (!state) return { ok: false, refusals: ['STATE_UNAVAILABLE'] };

  const refusals = new Set<MidnightRefusalCode>();
  // The update the request stands for, rebuilt here: a committee signature is over its data.
  const spec = midnightRequestMaintenanceSpec(request);
  const built = await rebuildMaintenance(rebuilder, spec);
  const rebuilt = built && spec && isUpdateOf(built, spec) ? built : undefined;
  switch (approval.role) {
    case 'owner': {
      const slot = state.ledger.owners.find(owner => owner !== null && owner.approvalKey === approval.approvalKey) ?? null;
      if (!slot) refusals.add('APPROVAL_NOT_A_SIGNER');
      if (!jubjubSignatureOk(approval.approvalKey, request.digest, approval.signature)) refusals.add('APPROVAL_SIGNATURE_INVALID');
      if (request.kind === 'propose-owners') {
        const upgrade = approval.upgrade;
        const valid = upgrade !== undefined && rebuilt !== undefined && slot !== null && upgrade.key === slot.upgradeKey
          && state.committee.keys.includes(upgrade.key) && verifyUpgrade(upgrade.key, rebuilt.dataToSign, upgrade.signature);
        if (!valid) refusals.add('APPROVAL_UPGRADE_INVALID');
      } else if (approval.upgrade) {
        refusals.add('APPROVAL_MALFORMED');
      }
      break;
    }
    case 'guardian': {
      const key = jubjubPointFromHex(approval.approvalKey);
      let opens = false;
      if (key && isValidKey(approval.approvalKey)) {
        const salt = Uint8Array.from((approval.salt.match(/../g) ?? []).map(pair => Number.parseInt(pair, 16)));
        const commitment = guardianCommitment(key, salt);
        opens = state.ledger.recovery.guardians.some(c => c !== null && fieldElementFromHex(c) === commitment);
      }
      if (!opens) refusals.add('APPROVAL_NOT_A_SIGNER');
      if (!jubjubSignatureOk(approval.approvalKey, request.digest, approval.signature)) refusals.add('APPROVAL_SIGNATURE_INVALID');
      break;
    }
    case 'committee': {
      if (!state.committee.keys.includes(approval.upgrade.key)) refusals.add('APPROVAL_NOT_A_SIGNER');
      if (!rebuilt || !verifyUpgrade(approval.upgrade.key, rebuilt.dataToSign, approval.upgrade.signature)) refusals.add('APPROVAL_SIGNATURE_INVALID');
      break;
    }
  }
  if (context.collected.some(other => sameSigner(other, approval))) refusals.add('APPROVAL_DUPLICATE');
  return refusals.size > 0 ? { ok: false, refusals: [...refusals] } : { ok: true, approval };
}

/** The requests part, rebuilding maintenance updates with `options.maintenance`. */
export function createMidnightVaultRequests(options: MidnightVaultRequestsOptions): MidnightVaultRequests {
  const rebuilder = options.maintenance;
  if (!rebuilder || typeof rebuilder.rebuild !== 'function') throw new TypeError('The requests part needs a maintenance rebuilder');
  return Object.freeze({
    async reviewRequest(text: string, context: MidnightReviewContext): Promise<MidnightReviewResult> {
      const parsed = parseRequestFile(text);
      if (parsed.ok === false) return parsed;
      return reviewFile(parsed.file, context, rebuilder);
    },
    createRequest<K extends MidnightRequestKind>(
      kind: K,
      body: MidnightRequestBodies[K],
      context: MidnightReviewContext & { readonly expiry: number; readonly retry?: MidnightRequestFile['retry'] },
    ): Promise<MidnightRequestFile<K>> {
      return createRequest(kind, body, context, rebuilder);
    },
    checkApproval(text: string, request: MidnightRequestFile, context: MidnightReviewContext & { readonly collected: readonly MidnightApprovalFile[] }) {
      return checkApproval(text, request, context, rebuilder);
    },
  });
}
