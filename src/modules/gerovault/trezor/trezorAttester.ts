/**
 * Page side of a vault key held on a Trezor (GV-107): the page's attester, which the worker asks to
 * have the device sign an attestation, and the Trezor credential of an invitation request.
 *
 * The Ledger's port and protocol (`ledger/ledgerAttester.ts`), with the Trezor's device step: the
 * page signs only what the worker asks, with the vault payment key of the index the worker names,
 * and relays the device's answer in the Ledger's form (the bytes are the same CIP-8 structure). The
 * worker computed the digest and verifies the signature. While the device waits, `trezorPrompt`
 * holds what it shows (the path and the digest in hex), so the screen can show the same.
 */
import type { Wallet } from '@/models/types';
import { Blockchain } from '@/models/types';
import { isSameWalletKey } from '@/db/walletIdentity';
import { accountXpub, cardanoAccountPath } from '@/shared/utils/walletAccount';
import { ROLE, multisigAccountPublicKey, type MultisigAccountPublicKey } from '@/shared/gerovault';
import { formatVaultKeyPath } from '@/shared/gerovault/paths';
import { createLedgerAttester, type AttestRequest, type PagePort } from '@/modules/gerovault/ledger/ledgerAttester';
import { LEDGER_ATTEST_PORT, type LedgerSignedDigest } from '@/modules/gerovault/ledger/ledgerVaultRules';
import { trezorPrompt } from './trezorPrompt';
import { exportVaultAccountKeys, signVaultDigest, withTrezorVaultDevice, type TrezorVaultAccountKeys } from './trezorVaultDevice';
import { TrezorVaultError, trezorVaultFailure } from './trezorVaultRules';

export { trezorPrompt, type TrezorPrompt } from './trezorPrompt';

/** The Trezor's attestation: the sheet shows the path and the digest while the device waits. */
export async function signOnTrezor(
  request: AttestRequest,
  sign: (index: number, digest: string) => Promise<LedgerSignedDigest> = (index, digest) => withTrezorVaultDevice(device => signVaultDigest(device, index, digest)),
): Promise<LedgerSignedDigest> {
  // A request for any other key than the vault payment key (a DRep key proof names its `signer`,
  // #1931) is refused before the device is asked: a Trezor never signs as a vault's DRep, and
  // signing it with the payment key instead would answer something else than what was asked.
  if ((request as { readonly signer?: unknown }).signer !== undefined) throw new TrezorVaultError('TREZOR_GOVERNANCE');
  trezorPrompt.current = {
    step: 'attest',
    kind: request.kind,
    path: formatVaultKeyPath(ROLE.PAYMENT, request.index),
    digest: request.digest,
  };
  try {
    return await sign(request.index, request.digest);
  } finally {
    trezorPrompt.current = null;
  }
}

/** A page's Trezor attester: the shared port, the Trezor's device step and failure codes. */
export function createTrezorAttester(deps: { connect?: () => PagePort; sign?: (request: AttestRequest) => Promise<LedgerSignedDigest> } = {}) {
  return createLedgerAttester({
    connect: deps.connect ?? (() => chrome.runtime.connect({ name: LEDGER_ATTEST_PORT }) as unknown as PagePort),
    sign: deps.sign ?? (request => signOnTrezor(request)),
    failure: error => trezorVaultFailure(error).code,
  });
}

/** The page's one Trezor attester, opened on first use. */
let pageAttester: ReturnType<typeof createTrezorAttester> | null = null;
const trezorAttester = () => (pageAttester ??= createTrezorAttester());

/** Refuses keys from a Trezor that does not hold `wallet`: its account #0 key must be the stored one. */
export function assertOwnTrezor(wallet: Pick<Wallet, 'publicKey'>, keys: Pick<TrezorVaultAccountKeys, 'cardanoAccountKey'>): void {
  let own: string;
  try {
    own = accountXpub(keys.cardanoAccountKey.slice(0, 64), keys.cardanoAccountKey.slice(64), cardanoAccountPath(0)).publicKey;
  } catch {
    throw new TrezorVaultError('TREZOR_WRONG_DEVICE');
  }
  if (!isSameWalletKey(Blockchain.CARDANO, own, wallet.publicKey)) throw new TrezorVaultError('TREZOR_WRONG_DEVICE');
}

/**
 * The wallet's two account keys from its Trezor, after checking the device holds this wallet:
 * its CIP-1852 account #0 key must be the one stored. Throws `TrezorVaultError`.
 */
export async function exportOwnTrezorKeys(
  wallet: Pick<Wallet, 'publicKey'>,
  exportKeys: () => Promise<TrezorVaultAccountKeys> = () => withTrezorVaultDevice(exportVaultAccountKeys),
): Promise<TrezorVaultAccountKeys> {
  trezorPrompt.current = { step: 'export' };
  let keys: TrezorVaultAccountKeys;
  try {
    keys = await exportKeys();
  } finally {
    trezorPrompt.current = null;
  }
  assertOwnTrezor(wallet, keys);
  return keys;
}

/** The Trezor wallet's CIP-1854 account key, from the device (Create vault's own keys, the role keys). */
export async function trezorMultisigAccountKey(wallet: Pick<Wallet, 'publicKey'>): Promise<MultisigAccountPublicKey> {
  return multisigAccountPublicKey((await exportOwnTrezorKeys(wallet)).multisigAccountKey);
}

/** The Trezor credential of one invitation request: the account keys and this page's attester. Throws `TrezorVaultError`. */
export async function trezorKeyAuth(wallet: Pick<Wallet, 'publicKey'>): Promise<{ cardanoAccountKey: string; multisigAccountKey: string; attesterId: string }> {
  const keys = await exportOwnTrezorKeys(wallet);
  let attesterId: string;
  try {
    attesterId = await trezorAttester().id();
  } catch (error) {
    throw trezorVaultFailure(error);
  }
  return { cardanoAccountKey: keys.cardanoAccountKey, multisigAccountKey: keys.multisigAccountKey, attesterId };
}
