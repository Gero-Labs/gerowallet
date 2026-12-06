/**
 * Page side of a vault key held on a Keystone (GV-108): the account keys from the device, this page's
 * attester (the same port as a Ledger's, `ledger/ledgerAttester.ts`), and the Keystone credential of
 * an invitation request.
 *
 * An attestation is an expired transaction (method 1 of `attestation.ts`): the page builds it from
 * what the worker asked (index, digest, network) and the vault payment key the device exported,
 * shows it as a full sign request, and relays the one witness the device returns. The worker
 * rebuilds the proof and verifies it against the participant's credential (`inviteKeys.ts`).
 */
import { Bip32PublicKey, Bip32PublicKeyHex, ready } from '@cardano-sdk/crypto';
import type { Wallet } from '@/models/types';
import { Blockchain } from '@/models/types';
import { isSameWalletKey } from '@/db/walletIdentity';
import { accountXpub, cardanoAccountPath } from '@/shared/utils/walletAccount';
import { ROLE, expiredTxBodyHash, multisigAccountPublicKey, type MultisigAccountPublicKey } from '@/shared/gerovault';
import { formatVaultKeyPath } from '@/shared/gerovault/paths';
import { createLedgerAttester, type AttestRequest, type PagePort } from '@/modules/gerovault/ledger/ledgerAttester';
import { LEDGER_ATTEST_PORT } from '@/modules/gerovault/ledger/ledgerVaultRules';
import { askKeystone, type KeystonePrompt, type ScannedUR } from './keystonePrompt';
import {
  EXPORT_ANSWER,
  SIGN_ANSWER,
  readVaultKeyExport,
  readVaultWitnesses,
  vaultKeyExportRequest,
  vaultSignRequest,
  type KeystoneVaultAccountKeys,
} from './keystoneVaultDevice';
import { KeystoneVaultError, keystoneAttestationTx, keystoneFingerprint, keystoneVaultFailure, type KeystoneSignedTx } from './keystoneVaultRules';

/** The Keystone wallet this page reaches: its record's fingerprint and account #0 key. */
export type KeystoneWallet = Pick<Wallet, 'publicKey'> & { readonly xfp?: string };

export interface KeystoneAttesterDeps {
  /** Shows a request and waits for the device's answer (the QR sheet); tests stand in. */
  ask(prompt: KeystonePrompt): Promise<ScannedUR>;
}

const defaultDeps: KeystoneAttesterDeps = { ask: askKeystone };

/**
 * Refuses keys from a Keystone that does not hold `wallet`: the same master fingerprint as the
 * record, and its CIP-1852 account #0 key the stored one. Throws `KEYSTONE_WRONG_DEVICE`.
 */
export function assertOwnKeystone(wallet: KeystoneWallet, keys: Pick<KeystoneVaultAccountKeys, 'cardanoAccountKey' | 'xfp'>): void {
  if (keys.xfp !== keystoneFingerprint(wallet)) throw new KeystoneVaultError('KEYSTONE_WRONG_DEVICE');
  let own: string;
  try {
    own = accountXpub(keys.cardanoAccountKey.slice(0, 64), keys.cardanoAccountKey.slice(64), cardanoAccountPath(0)).publicKey;
  } catch {
    throw new KeystoneVaultError('KEYSTONE_WRONG_DEVICE');
  }
  if (!isSameWalletKey(Blockchain.CARDANO, own, wallet.publicKey)) throw new KeystoneVaultError('KEYSTONE_WRONG_DEVICE');
}

/** The vault payment key at `index` and its hash, from the 1854' account key. */
async function paymentKeyAt(multisigAccountKey: string, index: number): Promise<{ readonly vkey: string; readonly keyHash: string }> {
  await ready();
  const key = Bip32PublicKey.fromHex(Bip32PublicKeyHex(multisigAccountKey)).derive([ROLE.PAYMENT, index]).toRawKey();
  return { vkey: key.hex(), keyHash: key.hash().hex() };
}

/** Everything a Keystone page does with the device, for one wallet: export, attest. */
export function createKeystoneVault(deps: KeystoneAttesterDeps = defaultDeps) {
  /** The keys this page last read from the device and checked: the attestations sign with them. */
  let exported: { wallet: KeystoneWallet; keys: KeystoneVaultAccountKeys } | null = null;

  /** The wallet's two account keys from its Keystone, after checking the device holds it. Throws `KeystoneVaultError`. */
  async function exportOwnKeys(wallet: KeystoneWallet): Promise<KeystoneVaultAccountKeys> {
    const xfp = keystoneFingerprint(wallet);
    const answer = await deps.ask({ step: 'export', request: vaultKeyExportRequest(), answerTypes: [EXPORT_ANSWER] });
    const keys = readVaultKeyExport(answer);
    assertOwnKeystone({ ...wallet, xfp }, keys);
    exported = { wallet: { ...wallet, xfp }, keys };
    return keys;
  }

  /** The device's witness of the expired transaction that attests `request.digest`. Throws `KeystoneVaultError`. */
  async function attest(request: AttestRequest): Promise<KeystoneSignedTx> {
    // The worker asks only after this page sent the keys, so they are here unless the page reloaded.
    if (!exported) throw new KeystoneVaultError('KEYSTONE_UNREACHABLE');
    // The vault payment key only: a DRep key announcement's own signature is a Ledger's (GV-109).
    if (request.signer !== undefined) throw new KeystoneVaultError('KEYSTONE_WRONG_KEY');
    const { vkey, keyHash } = await paymentKeyAt(exported.keys.multisigAccountKey, request.index);
    const subject = { kind: request.kind, digest: request.digest, network: request.network };
    const txCbor = keystoneAttestationTx(keyHash, subject);
    const path = formatVaultKeyPath(ROLE.PAYMENT, request.index);
    const { request: qr, requestId } = vaultSignRequest({ txCbor, xfp: exported.keys.xfp, signers: [{ keyHash, path }] });
    const answer = await deps.ask({ step: 'attest', kind: request.kind, path, digest: request.digest, request: qr, answerTypes: [SIGN_ANSWER] });
    const witnesses = await readVaultWitnesses(answer, requestId, expiredTxBodyHash(keyHash, subject));
    // One witness, by the vault payment key at this index: anything else is not this request's.
    if (witnesses.length !== 1 || witnesses[0].vkey !== vkey) throw new KeystoneVaultError('KEYSTONE_WRONG_KEY');
    return { method: 'expiredTx', vkeyHex: witnesses[0].vkey, signatureHex: witnesses[0].signature };
  }

  const attester = createLedgerAttester({
    connect: () => chrome.runtime.connect({ name: LEDGER_ATTEST_PORT }) as unknown as PagePort,
    sign: attest,
    failure: error => keystoneVaultFailure(error).code,
  });

  return {
    exportOwnKeys,
    attest,
    attester,
    /** The wallet's CIP-1854 account key from the device (Create vault's own keys, recovery). */
    async multisigAccountKey(wallet: KeystoneWallet): Promise<MultisigAccountPublicKey> {
      return multisigAccountPublicKey((await exportOwnKeys(wallet)).multisigAccountKey);
    },
    /** The Keystone credential of one invitation request: the account keys and this page's attester. */
    async keyAuth(wallet: KeystoneWallet): Promise<{ cardanoAccountKey: string; multisigAccountKey: string; attesterId: string }> {
      const keys = await exportOwnKeys(wallet);
      let attesterId: string;
      try {
        attesterId = await attester.id();
      } catch {
        throw new KeystoneVaultError('KEYSTONE_UNREACHABLE');
      }
      return { cardanoAccountKey: keys.cardanoAccountKey, multisigAccountKey: keys.multisigAccountKey, attesterId };
    },
  };
}

/** The page's one Keystone. */
export const keystoneVault = createKeystoneVault();

/** The Keystone credential of one invitation request (`inviteClient.keystoneAuth`). */
export const keystoneKeyAuth = (wallet: KeystoneWallet) => keystoneVault.keyAuth(wallet);

/** The Keystone wallet's CIP-1854 account key, from the device. */
export const keystoneMultisigAccountKey = (wallet: KeystoneWallet) => keystoneVault.multisigAccountKey(wallet);
