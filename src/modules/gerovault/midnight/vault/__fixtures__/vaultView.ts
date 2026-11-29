/**
 * State fixtures for the vault read model, over the requests specs' preprod vault
 * (`src/shared/gerovault/midnight/requests/__fixtures__/vault.ts`: three owners at threshold 2,
 * three guardians at threshold 2, test build). Added here: the verifier keys a complete deployment
 * of a build shows on chain (the manifest's pins, which `build.spec.ts` ties to the freeze's key
 * files) and the configuration the owners verified, built by hand from the derived keys so the
 * model's own rebuild from chain state is checked against it. Test data only.
 */
import { MIDNIGHT_VAULT_CIRCUITS, type MidnightVaultBuild } from '@/chains/midnight/vault/build';
import { verificationDigest, verificationSetCbor, type MidnightVerificationSet } from '@/shared/gerovault/midnight/keys';
import {
  GUARDIANS,
  OWNERS,
  TEST_BUILD,
  chainState,
  vaultRecord,
} from '@/shared/gerovault/midnight/requests/__fixtures__/vault';
import type {
  MidnightVaultChainState,
  MidnightVaultLedgerView,
  MidnightVaultRecord,
  MidnightVerificationSetPin,
} from '@/modules/gerovault/midnight/contracts';

export * from '@/shared/gerovault/midnight/requests/__fixtures__/vault';

/** The SHA-256 of every circuit's verifier key of `build`, as a complete deployment shows them. */
export function deployedKeys(build: MidnightVaultBuild = TEST_BUILD, leaveOut: readonly string[] = []): Record<string, string> {
  return Object.fromEntries(MIDNIGHT_VAULT_CIRCUITS.filter(c => !leaveOut.includes(c)).map(c => [c, build.circuits[c].verifierKey.sha256]));
}

/** The verification set of the fixture vault as the owners agreed it, from the derived keys themselves. */
export function agreedSet(overrides: Partial<MidnightVerificationSet> = {}): MidnightVerificationSet {
  return {
    network: 'preprod',
    build: TEST_BUILD.buildId,
    buildHash: TEST_BUILD.buildHash,
    owners: OWNERS.map(owner => ({ approvalKey: owner.approval.publicKey, upgradeKey: owner.upgrade.publicKey })),
    threshold: 2,
    changeDelay: 60,
    whitelistEnabled: false,
    whitelist: [],
    guardians: GUARDIANS.map(guardian => guardian.commitment),
    guardianThreshold: 2,
    recoveryDelay: 60,
    cooldown: 120,
    expiryWindow: 600,
    ...overrides,
  };
}

export function agreedPin(overrides: Partial<MidnightVerificationSet> = {}): MidnightVerificationSetPin {
  const set = agreedSet(overrides);
  return { cbor: verificationSetCbor(set), digest: verificationDigest(set) };
}

/** A complete, ready vault's state read: every key of the test build, the owners' committee. */
export function readyState(ledger: Partial<MidnightVaultLedgerView> | null = {}, overrides: Partial<MidnightVaultChainState> = {}): MidnightVaultChainState {
  return chainState(ledger, { verifierKeys: deployedKeys(), ...overrides });
}

/** An accepted, ready vault whose agreed configuration is the fixture's. */
export function readyRecord(overrides: Partial<MidnightVaultRecord> = {}): MidnightVaultRecord {
  return vaultRecord({ agreedConfig: agreedPin(), ...overrides });
}
