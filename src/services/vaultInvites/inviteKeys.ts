/**
 * This wallet's vault keys for an invitation, in the background worker only: the root key is
 * opened behind the wallet's own credential, the CIP-1854 account key and the two vault keys at the
 * participant's index are derived, and the vault payment key attests an INVITE or an ACCEPT
 * digest (`PROTOCOL.md` 4.1, 4.2). Only public keys and attestations leave this file.
 *
 * - A recovery-phrase wallet opens its root key with the spending password.
 * - A Google (MPC) wallet takes it from its unlocked session.
 * - A PassKey wallet's page decrypts the root key where WebAuthn runs (the documented PRF
 *   exception) and hands the bytes over, as notifications and signing already do; they are
 *   checked against the wallet's own account #0 key before anything is derived.
 * - A Ledger wallet's keys stay on the device (GV-105): its page exports the account keys and
 *   hands over the public halves with the id of a port to the device (`ledgerAttesters.ts`); each
 *   attestation is signed there and checked here (`openLedgerVaultKey`).
 * - A Keystone wallet's keys stay on the device too (GV-108): the same, through QR codes, and each
 *   attestation is an expired transaction (method 1) the device signed as a full request.
 * - A Trezor wallet's keys stay on the device too (GV-107): the same, through Trezor Suite, and
 *   each attestation is the device's CIP-8 signature in the Ledger's own form.
 *
 * The attestation is CIP-8 (method 0) in the stored form of `attestation.ts`, built here without
 * the serialization library, and verified before it is returned: a key that is not the vault
 * payment key never produces an attestation.
 *
 * Kept free of page-only imports: the background imports this file.
 */
import { Cardano } from '@cardano-sdk/core';
import { Bip32PrivateKey, Bip32PublicKey, Bip32PublicKeyHex, Ed25519PrivateKey, Hash28ByteBase16, ready } from '@cardano-sdk/crypto';
import { HexBlob } from '@cardano-sdk/util';
import { Blockchain, WalletType, type Wallet } from '@/models/types';
import {
  ATTESTATION_METHOD,
  CIP1854_ACCOUNT_PATH,
  ROLE,
  canonicalAttestation,
  cip8Proof,
  deriveRoleKeys,
  deriveVaultPublicKeys,
  multisigAccountPublicKey,
  vaultKeyHashes,
  verifyAttestation,
  verifyKeyPossession,
  type AttestedDigest,
  type DRepKeyVersion,
  type MultisigAccountPublicKey,
  type OwnerAttestation,
  type VaultNetwork,
  type VaultPublicKeys,
} from '@/shared/gerovault';
import { encodeCanonicalCbor, type CborWritable } from '@/shared/gerovault/canonicalCbor';
import { bytesToHex, hexToBytes } from '@/shared/gerovault/cbor';
import { withDerivedKey } from '@/modules/gerovault/keyWipe';
import { DREP_ROLE } from '@/shared/gerovault/drep';
import { OwnAccountKeyError, canHoldVaultKeys, multisigAccountKeyOfRoot, openStoredRootKey, type DeriveMultisigAccountKeyDeps } from '@/modules/gerovault/create/ownAccountKeyFlow';
import { accountXpub, cardanoAccountPath, secretsWallet } from '@/shared/utils/walletAccount';
import { isSameWalletKey } from '@/db/walletIdentity';
import { LedgerVaultError, ledgerAttestationOf, readSignedDigest } from '@/modules/gerovault/ledger/ledgerVaultRules';
import { KeystoneVaultError, keystoneAttestationOf, readKeystoneSignedTx, type KeystoneVaultErrorCode } from '@/modules/gerovault/keystone/keystoneVaultRules';
import { TrezorVaultError, type TrezorVaultErrorCode } from '@/modules/gerovault/trezor/trezorVaultRules';
import type { LedgerAttester } from './ledgerAttesters';

/**
 * A Ledger, Keystone or Trezor wallet's credential for one request: the account public keys its page
 * exported from the device (128 hex each: key and chain code) and the attester the device answers
 * through.
 */
export interface LedgerKeyAuth {
  /** `m/1852'/1815'/0'`: must be the wallet's own account #0 key, so another Ledger is refused. */
  readonly cardanoAccountKey: string;
  /** `m/1854'/1815'/0'`: the vault keys of every index derive from it. */
  readonly multisigAccountKey: string;
  readonly attesterId: string;
}

/** The credential a page may send: the spending password, or a PassKey wallet's root key bytes. */
export interface VaultKeyAuth {
  readonly password?: string;
  readonly privateKeyBytes?: Uint8Array;
  readonly ledger?: LedgerKeyAuth;
  /** A Keystone wallet's credential (GV-108), the same shape as a Ledger's. */
  readonly keystone?: LedgerKeyAuth;
  /** A Trezor wallet's credential (GV-107), the same shape as a Ledger's. */
  readonly trezor?: LedgerKeyAuth;
}

/** What a page may learn: public keys only. */
export interface VaultKeyPublic {
  readonly index: number;
  /** The CIP-1854 account public key (128 hex): stays in this extension's own pages. */
  readonly accountKey: string;
  /** The vault keys at `index`, raw Ed25519 public keys (hex). */
  readonly payment: string;
  readonly stake: string;
  /** blake2b-224 of `payment`: whose attestation an INVITE or ACCEPT carries. */
  readonly credential: string;
}

export interface VaultKeyMaterial extends VaultKeyPublic {
  /** Attests `subject` with the vault payment key, in the stored CIP-8 form, verified. */
  attest(subject: AttestedDigest): Promise<OwnerAttestation>;
  /** The DRep key (role 3) at the same index (GV-93), 32 bytes of lowercase hex. */
  readonly drepKey: string;
  /**
   * The possession proof of a DRep key announcement: the DRep key's own signature over
   * `subject.digest`, in the form this signer can make (`drepKeys.ts`): v 1 raw (software keys),
   * v 2 CIP-8 (a Ledger, GV-109), checked before it is returned.
   */
  proveDRepKey(subject: AttestedDigest): Promise<DRepPossession>;
  /** Overwrites the signing key. Every later `attest` throws. */
  wipe(): void;
  /** False once the key can no longer attest (a Ledger whose page went away). Absent: always live. */
  live?(): boolean;
}

/** A DRep key's possession proof and the announcement version that carries it. */
export interface DRepPossession {
  readonly v: DRepKeyVersion;
  /** v 1: 64 bytes; v 2: the stored CIP-8 proof. Lowercase hex. */
  readonly possession: string;
}

export type VaultKeyDeps = DeriveMultisigAccountKeyDeps & {
  /** The page that reaches a Ledger wallet's device (`ledgerAttesters.ts`), by the id it was given. */
  ledgerAttester?(attesterId: unknown): LedgerAttester | null;
};

const hexOf = (bytes: Uint8Array): string => bytesToHex(bytes);
function bytesOf(hex: string): Uint8Array {
  const bytes = hexToBytes(hex);
  if (!bytes) throw new TypeError('Expected hex');
  return bytes;
}

async function rootKeyOf(record: Wallet, wallets: Record<number, Wallet>, auth: VaultKeyAuth, deps: VaultKeyDeps): Promise<{ bytes: Uint8Array; wallet: Wallet }> {
  const wallet = secretsWallet(record, wallets);
  if (wallet.encryptionMethod === 'mpc') {
    const cached = deps.sessionRootKey(wallet.id);
    if (!cached) throw new OwnAccountKeyError('locked');
    return { bytes: Uint8Array.from(cached), wallet };
  }
  if (wallet.encryptionMethod === 'prf' || (wallet.prfEncryptedPrivateKey && wallet.webAuthnCredentialId && !wallet.encryptedPrivateKey)) {
    // Checked below against the wallet's own account #0 key: bytes of any other wallet are refused.
    if (!(auth.privateKeyBytes instanceof Uint8Array) || auth.privateKeyBytes.length === 0) throw new OwnAccountKeyError('wrong-password');
    return { bytes: Uint8Array.from(auth.privateKeyBytes), wallet };
  }
  // Behind the wallet's unlock back-off, as the unlock screen and vault signing are.
  const opened = await openStoredRootKey(wallet, auth.password, deps);
  const bytes = Uint8Array.from(opened);
  opened.fill(0);
  return { bytes, wallet };
}

/** The address a CIP-8 header signs: the enterprise address of the vault payment credential on `network`. */
function signedAddress(credential: string, network: VaultNetwork): Uint8Array {
  const networkId = network === 'mainnet' ? Cardano.NetworkId.Mainnet : Cardano.NetworkId.Testnet;
  const address = Cardano.EnterpriseAddress.fromCredentials(networkId, { type: Cardano.CredentialType.KeyHash, hash: Hash28ByteBase16(credential) });
  return bytesOf(address.toAddress().toBytes());
}

/**
 * A CIP-8 attestation of `subject.digest` by `key` in the stored form of `attestation.ts`:
 * protected header `{ 1: -8, "address": <enterprise address> }`, an empty unprotected map, the
 * digest as payload, and the COSE_Key `{ 1: 1, 3: -8, -1: 6, -2: <key> }`.
 */
export function cip8AttestationOf(key: Ed25519PrivateKey, credential: string, subject: AttestedDigest): OwnerAttestation {
  const protectedBytes = encodeCanonicalCbor(new Map<number | string, CborWritable>([[1, -8], ['address', signedAddress(credential, subject.network)]]));
  const payload = bytesOf(subject.digest);
  const toSign = encodeCanonicalCbor(['Signature1', protectedBytes, new Uint8Array(0), payload]);
  const signature = bytesOf(key.sign(HexBlob(hexOf(toSign))).hex());
  const sign1 = encodeCanonicalCbor([protectedBytes, new Map<number, CborWritable>(), payload, signature]);
  const coseKey = encodeCanonicalCbor(new Map<number, CborWritable>([[1, 1], [3, -8], [-1, 6], [-2, bytesOf(key.toPublic().hex())]]));
  return { method: ATTESTATION_METHOD.CIP8, proof: cip8Proof(hexOf(sign1), hexOf(coseKey)) };
}

/**
 * Picks the vault index once the account public key is known (the chain check of
 * `ownIndexesOnChain` needs it). It runs while the root key is open, so it must only derive and
 * compare: anything it reads over the network is read before `openVaultKey` is called.
 */
export type VaultIndexChooser = (account: MultisigAccountPublicKey) => Promise<number>;

/**
 * Opens wallet `walletId`'s root key behind `auth`, derives its vault keys at `index` (or at the
 * index `index` chooses from the account key) and keeps only the vault payment key, for `attest`.
 * The root key and every private key derived on the way are overwritten before this returns.
 * Throws `OwnAccountKeyError` (`not-found`, `not-supported`, `wrong-password`, `locked`), or what
 * the chooser throws.
 */
export async function openVaultKey(walletId: number, auth: VaultKeyAuth, index: number | VaultIndexChooser, deps: VaultKeyDeps): Promise<VaultKeyMaterial> {
  const wallets = await deps.getWallets();
  const record = wallets[walletId];
  if (!record) throw new OwnAccountKeyError('not-found');
  if (!canHoldVaultKeys(record)) throw new OwnAccountKeyError('not-supported');
  if (record.type === WalletType.Ledger) return openLedgerVaultKey(record, auth?.ledger, index, deps);
  if (record.type === WalletType.Keystone) return openLedgerVaultKey(record, auth?.keystone, index, deps, 'keystone');
  if (record.type === WalletType.Trezor) return openLedgerVaultKey(record, auth?.trezor, index, deps, 'trezor');
  const { bytes: rootBytes, wallet } = await rootKeyOf(record, wallets, auth ?? {}, deps);
  let signing: Uint8Array;
  let drepSigning: Uint8Array;
  let drepKey: string;
  let accountKey: string;
  let keys: VaultPublicKeys;
  let chosen: number;
  try {
    try {
      accountKey = await multisigAccountKeyOfRoot(rootBytes, wallet.publicKey);
    } catch (error) {
      // PassKey bytes that are not this wallet's root key read as a wrong credential.
      if (error instanceof OwnAccountKeyError) throw new OwnAccountKeyError(auth?.privateKeyBytes ? 'wrong-password' : error.code);
      throw new OwnAccountKeyError(auth?.privateKeyBytes ? 'wrong-password' : 'not-supported');
    }
    const account = multisigAccountPublicKey(accountKey);
    chosen = typeof index === 'function' ? await index(account) : index;
    keys = await deriveVaultPublicKeys(await deriveRoleKeys(account), chosen);
    await ready();
    const root = Bip32PrivateKey.fromBytes(rootBytes);
    signing = withDerivedKey(root, [...CIP1854_ACCOUNT_PATH, ROLE.PAYMENT, chosen], bip32 => {
      const raw = bip32.toRawKey();
      try {
        if (raw.toPublic().hex() !== keys.payment) throw new OwnAccountKeyError('not-supported');
        return Uint8Array.from(raw.bytes());
      } finally {
        raw.bytes().fill(0);
      }
    });
    ({ drepSigning, drepKey } = withDerivedKey(root, [...CIP1854_ACCOUNT_PATH, DREP_ROLE, chosen], bip32 => {
      const raw = bip32.toRawKey();
      try {
        return { drepSigning: Uint8Array.from(raw.bytes()), drepKey: raw.toPublic().hex() };
      } finally {
        raw.bytes().fill(0);
      }
    }));
  } finally {
    rootBytes.fill(0);
  }
  const credential = (await vaultKeyHashes(keys)).payment;
  let wiped = false;
  return {
    index: chosen,
    accountKey,
    payment: keys.payment,
    stake: keys.stake,
    credential,
    async attest(subject) {
      if (wiped) throw new OwnAccountKeyError('locked');
      const key = Ed25519PrivateKey.fromExtendedBytes(Uint8Array.from(signing));
      let attestation: OwnerAttestation;
      try {
        attestation = cip8AttestationOf(key, credential, subject);
      } finally {
        key.bytes().fill(0);
      }
      const stored = canonicalAttestation(attestation);
      if (stored.ok === false) throw new OwnAccountKeyError('not-supported');
      const check = await verifyAttestation(stored.attestation, credential, subject);
      if (check.ok === false) throw new OwnAccountKeyError('not-supported');
      return stored.attestation;
    },
    drepKey,
    async proveDRepKey(subject) {
      if (wiped) throw new OwnAccountKeyError('locked');
      const key = Ed25519PrivateKey.fromExtendedBytes(Uint8Array.from(drepSigning));
      try {
        return { v: 1, possession: key.sign(HexBlob(subject.digest)).hex() };
      } finally {
        key.bytes().fill(0);
      }
    },
    wipe() {
      wiped = true;
      signing.fill(0);
      drepSigning.fill(0);
    },
  };
}

const ACCOUNT_KEY = /^[0-9a-f]{128}$/;

/** A failure on a Keystone's page as the Keystone's own code: the port speaks the Ledger's for its own failures. */
const KEYSTONE_OF_LEDGER: Readonly<Partial<Record<string, KeystoneVaultErrorCode>>> = {
  LEDGER_BAD_SIGNATURE: 'KEYSTONE_BAD_SIGNATURE',
  LEDGER_WRONG_DEVICE: 'KEYSTONE_WRONG_DEVICE',
};
function asKeystoneFailure(error: unknown): unknown {
  if (!(error instanceof LedgerVaultError)) return error;
  return new KeystoneVaultError(KEYSTONE_OF_LEDGER[error.code] ?? 'KEYSTONE_UNREACHABLE');
}

/** A failure on a Trezor's page as the Trezor's own code: the port speaks the Ledger's for its own failures (a timeout, a lost page). */
const TREZOR_OF_LEDGER: Readonly<Partial<Record<string, TrezorVaultErrorCode>>> = {
  LEDGER_BAD_SIGNATURE: 'TREZOR_BAD_SIGNATURE',
  LEDGER_WRONG_DEVICE: 'TREZOR_WRONG_DEVICE',
};
function asTrezorFailure(error: unknown): unknown {
  if (!(error instanceof LedgerVaultError)) return error;
  return new TrezorVaultError(TREZOR_OF_LEDGER[error.code] ?? 'TREZOR_UNREACHABLE');
}

/**
 * A device wallet's vault key at `index`, or at the index a chooser picks: a Ledger (GV-105) or a
 * Keystone (GV-108) or a Trezor (GV-107). The keys come from the account public key the page
 * exported. The page checked that device answer (`assertOwnLedger`, `assertOwnKeystone`,
 * `assertOwnTrezor`: its CIP-1852 account #0 key is the
 * wallet's own). Here the two keys arrive in one message from the page, so the check below is one
 * of shape and consistency only (`*_WRONG_DEVICE`), not proof that they came from one device: the
 * account #0 key is public. The proof is the attestation: each `attest` asks the device through the
 * page's port and keeps only an attestation that verifies against this participant's credential,
 * derived from the 1854' key. Anything else is discarded and nothing is sent. A Ledger and a Trezor
 * answer CIP-8 (method 0) in the same form, a Keystone an expired transaction (method 1); each
 * device's answer is taken only in its own form, and each fails with its own codes.
 */
export async function openLedgerVaultKey(
  wallet: Wallet,
  ledger: LedgerKeyAuth | undefined,
  index: number | VaultIndexChooser,
  deps: Pick<VaultKeyDeps, 'ledgerAttester'>,
  device: 'ledger' | 'keystone' | 'trezor' = 'ledger',
): Promise<VaultKeyMaterial> {
  const onKeystone = device === 'keystone';
  const onTrezor = device === 'trezor';
  const deviceError = (code: 'WRONG_DEVICE' | 'UNREACHABLE' | 'BAD_SIGNATURE'): Error => (onKeystone
    ? new KeystoneVaultError(`KEYSTONE_${code}`)
    : onTrezor ? new TrezorVaultError(`TREZOR_${code}`)
    : new LedgerVaultError(`LEDGER_${code}`));
  const cardanoAccountKey = typeof ledger?.cardanoAccountKey === 'string' ? ledger.cardanoAccountKey.toLowerCase() : '';
  const accountKey = typeof ledger?.multisigAccountKey === 'string' ? ledger.multisigAccountKey.toLowerCase() : '';
  if (!ACCOUNT_KEY.test(cardanoAccountKey) || !ACCOUNT_KEY.test(accountKey)) throw new OwnAccountKeyError('not-supported');
  let own: string;
  try {
    own = accountXpub(cardanoAccountKey.slice(0, 64), cardanoAccountKey.slice(64), cardanoAccountPath(0)).publicKey;
  } catch {
    throw new OwnAccountKeyError('not-supported');
  }
  if (!isSameWalletKey(Blockchain.CARDANO, own, wallet.publicKey)) throw deviceError('WRONG_DEVICE');
  const attester = deps.ledgerAttester?.(ledger?.attesterId) ?? null;
  if (!attester) throw deviceError('UNREACHABLE');

  let account: MultisigAccountPublicKey;
  let roleKeys;
  try {
    account = multisigAccountPublicKey(accountKey);
    roleKeys = await deriveRoleKeys(account);
  } catch {
    throw new OwnAccountKeyError('not-supported');
  }
  // The chain check of a new vault's index reads the device's account key, as for a software key.
  const chosen = typeof index === 'function' ? await index(account) : index;
  const keys = await deriveVaultPublicKeys(roleKeys, chosen);
  // The DRep key (`3/index`) from the same account key: role 3 is not a `Role` of `keys.ts`.
  await ready();
  const drepKey = Bip32PublicKey.fromHex(Bip32PublicKeyHex(accountKey)).derive([DREP_ROLE, chosen]).toRawKey().hex();
  const credential = (await vaultKeyHashes(keys)).payment;
  let wiped = false;
  return {
    index: chosen,
    accountKey,
    payment: keys.payment,
    stake: keys.stake,
    credential,
    async attest(subject) {
      if (wiped || !attester.live()) throw new OwnAccountKeyError('locked');
      const signed = await attester.attest(chosen, subject).catch((error: unknown) => {
        throw onKeystone ? asKeystoneFailure(error) : onTrezor ? asTrezorFailure(error) : error;
      });
      let attestation: OwnerAttestation;
      if (onKeystone) {
        const tx = readKeystoneSignedTx(signed);
        if (!tx) throw deviceError('BAD_SIGNATURE');
        attestation = keystoneAttestationOf(tx, credential, subject);
      } else {
        // A Ledger, or a Trezor in the Ledger's own CIP-8 form.
        const digest = readSignedDigest(signed);
        if (!digest) throw deviceError('BAD_SIGNATURE');
        attestation = ledgerAttestationOf(digest, subject);
      }
      const stored = canonicalAttestation(attestation);
      if (stored.ok === false) throw deviceError('BAD_SIGNATURE');
      const check = await verifyAttestation(stored.attestation, credential, subject);
      if (check.ok === false) throw deviceError(check.code === 'WRONG_KEY' ? 'WRONG_DEVICE' : 'BAD_SIGNATURE');
      return stored.attestation;
    },
    drepKey,
    async proveDRepKey(subject) {
      // The device signs a CIP-8 message with the DRep key `3/index` (Cardano app 8.0.4 and later),
      // never a bare digest: the v 2 form. Kept only when it is this DRep key's signature.
      if (wiped || !attester.live()) throw new OwnAccountKeyError('locked');
      // A Keystone has no DRep key signature here (GV-108 shares no DRep key from the device), and a
      // Trezor never signs as a vault DRep (GV-107): both refused before the page is asked.
      if (onKeystone || onTrezor || subject.kind !== 'drepKey') throw new OwnAccountKeyError('not-supported');
      const signed = readSignedDigest(await attester.attest(chosen, subject, 'drep'));
      if (!signed) throw new LedgerVaultError('LEDGER_BAD_SIGNATURE');
      if (signed.signingPublicKeyHex !== drepKey) throw new LedgerVaultError('LEDGER_WRONG_DEVICE');
      const stored = canonicalAttestation(ledgerAttestationOf(signed, subject));
      if (stored.ok === false || !(await verifyKeyPossession(stored.attestation.proof, drepKey, subject.digest))) {
        throw new LedgerVaultError('LEDGER_BAD_SIGNATURE');
      }
      return { v: 2, possession: stored.attestation.proof };
    },
    wipe() {
      wiped = true;
    },
    live: () => !wiped && attester.live(),
  };
}
