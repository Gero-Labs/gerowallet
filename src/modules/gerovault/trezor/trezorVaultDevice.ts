/**
 * The Trezor calls of a vault key held on the device (GV-107), page side: Connect runs through
 * Trezor Suite from an extension page. This is the vault's own entry; the generic signer
 * (`shared/utils/trezor.ts` `signTransaction`, and both of its dispatch routes) keeps refusing every
 * vault key and every vault transaction (`vaultSignGuard.ts`).
 *
 * Every call first reads the device's features and stops, before anything else is asked of it,
 * when the device has no Cardano (Model One) or its firmware is older than
 * `TREZOR_VAULT_MIN_FIRMWARE`. Nothing here decides what is attested or signed: the worker computes
 * each digest and checks each answer (`ledgerAttesters.ts`, `inviteKeys.ts`, `ledgerSignFlow.ts`).
 *
 * - `exportVaultAccountKeys`: `m/1852'/1815'/0'` and `m/1854'/1815'/0'` in one bundled request.
 * - `signVaultDigest`: CIP-8 over a 32-byte digest with the vault payment key `0/index`, shown in
 *   hex, with no address parameters (the address header is the key's hash).
 * - `signVaultTransaction`: the request of `trezorVaultTx.ts`, in multisig mode.
 */
import type * as Trezor from '@trezor/connect-webextension';
import { ROLE } from '@/shared/gerovault';
import { vaultKeyPath } from '@/shared/gerovault/paths';
import { VaultSpendError } from '@/modules/gerovault/spend/errors';
import { debugLog } from '@/utils/debug';
import WalletStore from '@/stores/walletStore';
import { trezorDerivationOf, type TrezorDerivationType } from '@/shared/utils/trezorDerivation';
import type { LedgerSignedDigest } from '@/modules/gerovault/ledger/ledgerVaultRules';
import {
  TrezorVaultError,
  outdatedFirmware,
  trezorFirmwareMeetsVaultMinimum,
  trezorSignedDigest,
  trezorVaultFailure,
  type TrezorFirmwareVersion,
} from './trezorVaultRules';

const HARDENED = 0x80000000;
const CARDANO_ACCOUNT_ZERO = [1852 + HARDENED, 1815 + HARDENED, HARDENED];
const MULTISIG_ACCOUNT = [1854 + HARDENED, 1815 + HARDENED, HARDENED];

/** What one Connect call answers: its payload, or a failure with Connect's code. */
type Answer<T> = { readonly success: true; readonly payload: T } | { readonly success: false; readonly error?: { readonly message?: string; readonly code?: string } };

/** The Trezor witness Connect returns: no path, the public key instead. */
export interface TrezorTxWitness {
  readonly pubKey: string;
  readonly signature: string;
}

/** The Connect calls this file makes; tests stand in for them. */
export interface TrezorVaultDevice {
  getFeatures(): Promise<Answer<{ major_version?: number; minor_version?: number; patch_version?: number; capabilities?: readonly string[] }>>;
  cardanoGetPublicKey(params: { readonly bundle: readonly { readonly path: number[]; readonly showOnTrezor: false; readonly derivationType: number }[] }): Promise<Answer<readonly { readonly xpub?: string }[]>>;
  cardanoSignMessage(params: { readonly path: number[]; readonly payload: string; readonly preferHexDisplay: true; readonly derivationType: number }): Promise<Answer<unknown>>;
  cardanoSignTransaction(params: Trezor.CardanoSignTransaction): Promise<Answer<{ readonly hash?: string; readonly witnesses?: readonly TrezorTxWitness[] }>>;
}

/**
 * A Connect answer's payload, or the call's failure as a `TrezorVaultError`. Connect's own code goes
 * to the debug log, so a support report can name the cause; never its free-text message (which the
 * device or Suite writes) and never the request.
 */
function payloadOf<T>(answer: Answer<T> | null | undefined): T {
  if (!answer) throw new TrezorVaultError('TREZOR_UNREACHABLE');
  if (answer.success === true) return answer.payload;
  const failure = trezorVaultFailure({ code: answer.error?.code });
  debugLog(`GeroVault Trezor: Connect failed with ${answer.error?.code ?? 'no code'} -> ${failure.code}`);
  throw failure;
}

/**
 * Runs `use` with Connect, initialised as the wallet's own Trezor calls are. Every device failure
 * is a `TrezorVaultError`; a `VaultSpendError` thrown by `use` (the worker's answer) passes unchanged.
 */
export async function withTrezorVaultDevice<T>(use: (device: TrezorVaultDevice) => Promise<T>): Promise<T> {
  try {
    const [{ default: trezor, callAfterPopup }, { default: TrezorConnect }] = await Promise.all([
      import('@/shared/utils/trezor'),
      import('@trezor/connect-webextension'),
    ]);
    await trezor.init();
    // Each call may follow another one's Suite popup closing (issue 1653).
    const device: TrezorVaultDevice = {
      getFeatures: () => callAfterPopup(() => TrezorConnect.getFeatures()) as ReturnType<TrezorVaultDevice['getFeatures']>,
      cardanoGetPublicKey: params => callAfterPopup(() => TrezorConnect.cardanoGetPublicKey(params as unknown as Trezor.BundledParams<Trezor.CardanoGetPublicKey>)) as ReturnType<TrezorVaultDevice['cardanoGetPublicKey']>,
      cardanoSignMessage: params => callAfterPopup(() => TrezorConnect.cardanoSignMessage(params as unknown as Trezor.CardanoSignMessage)) as ReturnType<TrezorVaultDevice['cardanoSignMessage']>,
      cardanoSignTransaction: params => callAfterPopup(() => TrezorConnect.cardanoSignTransaction(params)) as ReturnType<TrezorVaultDevice['cardanoSignTransaction']>,
    };
    return await use(device);
  } catch (error) {
    if (error instanceof VaultSpendError) throw error;
    throw trezorVaultFailure(error);
  }
}

/**
 * The derivation type every call names: the logged wallet's own, as it was paired (issue 1495;
 * ICARUS_TREZOR for a wallet paired before the type was stored). Another type derives other
 * keys, which the worker's checks refuse. The logged wallet is the only one a vault key can sign
 * for: the worker's sign steps refuse any other wallet id (`ledgerWallet` in `ledgerSignFlow.ts`),
 * and the attester's key export must match the wallet's account key (`trezorAttester.ts`).
 */
export function vaultDerivationType(): TrezorDerivationType {
  return trezorDerivationOf(WalletStore.state.loggedWallet);
}

/**
 * The firmware's version, refused for a device without Cardano and below the vault minimum.
 * Throws `TrezorVaultError`.
 */
export async function assertVaultFirmware(device: TrezorVaultDevice): Promise<TrezorFirmwareVersion> {
  const features = payloadOf(await device.getFeatures());
  const version = { major: features?.major_version, minor: features?.minor_version, patch: features?.patch_version };
  // Firmware 1.x is the Model One, which has no Cardano; so is any device that does not list it.
  if (version.major === 1 || (Array.isArray(features?.capabilities) && !features.capabilities.includes('Capability_Cardano'))) {
    throw new TrezorVaultError('TREZOR_NO_CARDANO');
  }
  if (!trezorFirmwareMeetsVaultMinimum(version)) throw outdatedFirmware();
  return version as TrezorFirmwareVersion;
}

export interface TrezorVaultAccountKeys {
  /** `m/1852'/1815'/0'`, 128 hex (key and chain code): proves which Trezor answered. */
  readonly cardanoAccountKey: string;
  /** `m/1854'/1815'/0'`, 128 hex: every vault key of the wallet derives from it. */
  readonly multisigAccountKey: string;
  readonly version: TrezorFirmwareVersion;
}

const ACCOUNT_KEY = /^[0-9a-f]{128}$/;

/** The two account keys, in one bundled request. Throws `TrezorVaultError`. */
export async function exportVaultAccountKeys(device: TrezorVaultDevice): Promise<TrezorVaultAccountKeys> {
  const version = await assertVaultFirmware(device);
  const keys = payloadOf(await device.cardanoGetPublicKey({
    bundle: [CARDANO_ACCOUNT_ZERO, MULTISIG_ACCOUNT].map(path => ({ path, showOnTrezor: false, derivationType: vaultDerivationType() })),
  }));
  // One key per path asked, in order: anything else is not an answer to this request.
  if (!Array.isArray(keys) || keys.length !== 2) throw new TrezorVaultError('TREZOR_WRONG_DEVICE');
  const read = (n: number): string => {
    const xpub = typeof keys[n]?.xpub === 'string' ? (keys[n].xpub as string).toLowerCase() : '';
    if (!ACCOUNT_KEY.test(xpub)) throw new TrezorVaultError('TREZOR_WRONG_DEVICE');
    return xpub;
  };
  return { cardanoAccountKey: read(0), multisigAccountKey: read(1), version };
}

/** The device's CIP-8 signature of `digest` (32 bytes, hex) by the vault payment key at `index`, in the Ledger's form. */
export async function signVaultDigest(device: TrezorVaultDevice, index: number, digest: string): Promise<LedgerSignedDigest> {
  if (!/^[0-9a-f]{64}$/.test(digest)) throw new TrezorVaultError('TREZOR_BAD_SIGNATURE');
  await assertVaultFirmware(device);
  const answer = payloadOf(await device.cardanoSignMessage({
    path: [...vaultKeyPath(ROLE.PAYMENT, index)],
    payload: digest,
    preferHexDisplay: true,
    derivationType: vaultDerivationType(),
  }));
  const signed = trezorSignedDigest(answer);
  if (!signed) throw new TrezorVaultError('TREZOR_BAD_SIGNATURE');
  return signed;
}

const TX_ID = /^[0-9a-f]{64}$/;

/** The device's transaction id and witnesses for `request`. Throws `TrezorVaultError`. */
export async function signVaultTransaction(device: TrezorVaultDevice, request: Trezor.CardanoSignTransaction): Promise<{ hash: string; witnesses: TrezorTxWitness[] }> {
  const result = payloadOf(await device.cardanoSignTransaction(request));
  const hash = typeof result?.hash === 'string' ? result.hash.toLowerCase() : '';
  if (!TX_ID.test(hash)) throw new TrezorVaultError('TREZOR_HASH_MISMATCH');
  const witnesses = Array.isArray(result.witnesses) ? result.witnesses : [];
  return {
    hash,
    witnesses: witnesses.map(w => ({
      pubKey: typeof w?.pubKey === 'string' ? w.pubKey.toLowerCase() : '',
      signature: typeof w?.signature === 'string' ? w.signature.toLowerCase() : '',
    })),
  };
}
