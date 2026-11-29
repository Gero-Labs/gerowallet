/**
 * A preprod vault of the test build for the requests specs: three owners (threshold 2), three
 * guardians (threshold 2) and one delegate, all derived from the public BIP-39 test phrase, with
 * the record this device holds and a chain state read. Test data only.
 */
import { bech32m } from 'bech32';
import { mnemonicToSeedSync } from '@scure/bip39';
import { MIDNIGHT_VAULT_BUILDS } from '@/chains/midnight/vault/build';
import {
  deriveDelegateKeys,
  deriveGuardianKeys,
  deriveOwnerKeys,
  fieldElementFromHex,
  fieldElementToHex,
  jubjubPointHex,
  jubjubSign,
  signUpgrade,
  type FieldElement,
  type GuardianKeys,
  type OwnerKeys,
} from '@/shared/gerovault/midnight/keys';
import {
  midnightVaultId,
  type MidnightCommitteeApprovalFile,
  type MidnightGuardianApprovalFile,
  type MidnightOwnerApprovalFile,
  type MidnightOwnerSetBody,
  type MidnightPolicyBody,
  type MidnightRecoveryConfigBody,
  type MidnightReviewContext,
  type MidnightVaultChainState,
  type MidnightVaultLedgerView,
  type MidnightVaultRecord,
  type JubjubSignatureHex,
} from '@/modules/gerovault/midnight/contracts';

export const MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
export const SEED = mnemonicToSeedSync(MNEMONIC);
export const TEST_BUILD = MIDNIGHT_VAULT_BUILDS.test;
export const PRODUCTION_BUILD = MIDNIGHT_VAULT_BUILDS.production;
export const CONTRACT = '22'.repeat(32);
export const VAULT_ID = midnightVaultId('preprod', CONTRACT);
/** Unix seconds. */
export const NOW = 1_800_000_000;

export const OWNERS: readonly OwnerKeys[] = [1, 2, 3].map(index => deriveOwnerKeys(SEED, 'preprod', index));
export const OUTSIDER: OwnerKeys = deriveOwnerKeys(SEED, 'preprod', 40);
export const GUARDIANS: readonly GuardianKeys[] = [4, 5, 6].map(index => deriveGuardianKeys(SEED, 'preprod', index));
export const DELEGATE = deriveDelegateKeys(SEED, 'preprod', 7);

export const hex = (bytes: Uint8Array): string => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
export const approvalKeyOf = (owner: OwnerKeys): string => jubjubPointHex(owner.approval.publicKey);
export const guardianKeyOf = (guardian: GuardianKeys): string => jubjubPointHex(guardian.key.publicKey);
export const commitmentOf = (guardian: GuardianKeys): string => fieldElementToHex(guardian.commitment);

/** A bech32m user address of `network` whose 32 bytes are all `fill`. */
export function address(fill: number, network: 'preprod' | 'mainnet' | 'preview' = 'preprod'): string {
  const prefix = network === 'mainnet' ? 'mn_addr' : `mn_addr_${network}`;
  return bech32m.encode(prefix, bech32m.toWords(new Uint8Array(32).fill(fill)), 1024);
}

/** Five owner slots: the given owners first, then empty ones. */
export function ownerSet(owners: readonly OwnerKeys[], threshold: number): MidnightOwnerSetBody {
  const slots = owners.map(owner => ({ approvalKey: approvalKeyOf(owner), upgradeKey: owner.upgrade.publicKey as string }));
  return { owners: [...slots, ...Array.from({ length: 5 - slots.length }, () => null)], threshold };
}

export function emptyPolicy(): MidnightPolicyBody {
  return { whitelistEnabled: false, whitelist: Array.from({ length: 8 }, () => null), delegates: [null, null] };
}

export function recoveryConfig(guardians: readonly GuardianKeys[] = GUARDIANS, threshold = 2): MidnightRecoveryConfigBody {
  const slots = guardians.map(commitmentOf);
  return { guardians: [...slots, ...Array.from({ length: 5 - slots.length }, () => null)], threshold, recoveryDelay: 60, cooldown: 120, expiryWindow: 600 };
}

export function ledgerView(overrides: Partial<MidnightVaultLedgerView> = {}): MidnightVaultLedgerView {
  return {
    ...ownerSet(OWNERS, 2),
    nonce: '7',
    network: 'preprod',
    changeDelay: 60,
    pendingOwners: null,
    policy: emptyPolicy(),
    pendingPolicy: null,
    delegateWindows: [null, null],
    recovery: recoveryConfig(),
    pendingGuardians: null,
    pendingRecovery: null,
    recoveryNonce: '3',
    cooldownUntil: 0,
    ...overrides,
  };
}

export function chainState(ledger: Partial<MidnightVaultLedgerView> | null = {}, overrides: Partial<MidnightVaultChainState> = {}): MidnightVaultChainState {
  return {
    network: 'preprod',
    contractAddress: CONTRACT,
    source: 'indexer.preprod.test',
    block: { height: 1234, hash: '44'.repeat(32), time: NOW - 20 },
    readAt: (NOW - 10) * 1000,
    builds: [TEST_BUILD.buildId],
    operations: 'exact',
    verifierKeys: {},
    committee: { keys: OWNERS.map(owner => owner.upgrade.publicKey), threshold: 2, counter: '1', check: 'owners' },
    balance: '50000000',
    ledger: ledger === null ? null : ledgerView(ledger),
    ...overrides,
  };
}

export function vaultRecord(overrides: Partial<MidnightVaultRecord> = {}): MidnightVaultRecord {
  return {
    recordVersion: 1,
    vaultId: VAULT_ID,
    network: 'preprod',
    contractAddress: CONTRACT,
    build: TEST_BUILD.buildId,
    status: 'accepted',
    origin: 'created',
    lifecycle: 'ready',
    self: [{ role: 'owner', index: 1 }],
    participants: {
      owners: [...OWNERS.map(owner => ({ approvalKey: approvalKeyOf(owner), upgradeKey: owner.upgrade.publicKey as string })), null, null],
      guardians: [...GUARDIANS.map(guardian => ({ commitment: commitmentOf(guardian) })), null, null],
      delegates: [null, null],
    },
    agreedConfig: null,
    verifications: [],
    deployment: null,
    lastCheck: null,
    requests: [],
    successor: null,
    createdAt: (NOW - 86_400) * 1000,
    updatedAt: (NOW - 86_400) * 1000,
    acceptedAt: (NOW - 86_400) * 1000,
    ...overrides,
  };
}

export function reviewContext(overrides: Partial<MidnightReviewContext> = {}): MidnightReviewContext {
  return { record: vaultRecord(), state: chainState(), now: NOW, ...overrides };
}

function signatureHex(secret: OwnerKeys['approval']['secretKey'], digest: string): JubjubSignatureHex {
  const field = fieldElementFromHex(digest) as FieldElement;
  const signature = jubjubSign(secret, field, new Uint8Array(32).fill(7));
  return { announcement: jubjubPointHex(signature.announcement), response: fieldElementToHex(signature.response as FieldElement) };
}

/** An owner's approval of a request digest, with an upgrade signature over `dataToSign` when given. */
export function ownerApproval(owner: OwnerKeys, digest: string, dataToSign?: Uint8Array): MidnightOwnerApprovalFile {
  return {
    type: 'gero-vault/v1|midnight-approval',
    version: 1,
    network: 'preprod',
    contract: CONTRACT,
    digest,
    createdAt: NOW * 1000,
    role: 'owner',
    approvalKey: approvalKeyOf(owner),
    signature: signatureHex(owner.approval.secretKey, digest),
    ...(dataToSign ? { upgrade: { key: owner.upgrade.publicKey, signature: signUpgrade(owner.upgrade.secretKey, dataToSign, new Uint8Array(32).fill(9)) } } : {}),
  };
}

export function guardianApproval(guardian: GuardianKeys, digest: string): MidnightGuardianApprovalFile {
  return {
    type: 'gero-vault/v1|midnight-approval',
    version: 1,
    network: 'preprod',
    contract: CONTRACT,
    digest,
    createdAt: NOW * 1000,
    role: 'guardian',
    approvalKey: guardianKeyOf(guardian),
    signature: signatureHex(guardian.key.secretKey, digest),
    salt: hex(guardian.salt),
  };
}

export function committeeApproval(owner: OwnerKeys, digest: string, dataToSign: Uint8Array): MidnightCommitteeApprovalFile {
  return {
    type: 'gero-vault/v1|midnight-approval',
    version: 1,
    network: 'preprod',
    contract: CONTRACT,
    digest,
    createdAt: NOW * 1000,
    role: 'committee',
    upgrade: { key: owner.upgrade.publicKey, signature: signUpgrade(owner.upgrade.secretKey, dataToSign, new Uint8Array(32).fill(9)) },
  };
}
