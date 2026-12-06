/**
 * The Ledger calls of a vault key held on the device (GV-105), page side: WebUSB needs a page.
 *
 * Every call first reads the Cardano app's version and stops, before anything else is asked of the
 * device, when it is older than `LEDGER_VAULT_MIN_APP`. Nothing here decides what is attested: the
 * worker computes each digest and verifies each signature (`ledgerAttesters.ts`, `inviteKeys.ts`).
 *
 * - `exportVaultAccountKeys`: `m/1852'/1815'/0'` and `m/1854'/1815'/0'` in one request (one
 *   confirmation at most). The answer must hold exactly one well-formed key per path, in the order
 *   asked; the device cannot be made to say which path a key is for, so the 1852' key is then
 *   checked against the wallet's stored account key (`exportOwnLedgerKeys`), and every key the
 *   1854' one gives must sign what the worker verifies.
 * - `signVaultDigest`: CIP-8 over a 32-byte digest with the vault payment key `0/index` (or, for a
 *   DRep key announcement's possession proof, the DRep key `3/index`), the payload not hashed and
 *   shown in hex, the key hash as the address field.
 * - `checkVaultScripts`: the device computes the payment and stake script hashes, showing each of
 *   its own keys as a path, and they must equal the vault record's.
 */
import {
  Ada,
  MessageAddressFieldType,
  NativeScriptHashDisplayFormat,
  NativeScriptType,
  type BIP32Path,
  type NativeScript as LedgerNativeScript,
} from '@cardano-foundation/ledgerjs-hw-app-cardano';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import ledgerUtils from '@/shared/utils/ledger';
import { VaultSpendError } from '@/modules/gerovault/spend/errors';
import { ROLE } from '@/shared/gerovault';
import { vaultKeyPath } from '@/shared/gerovault/paths';
import {
  LedgerVaultError,
  ledgerAppMeetsVaultMinimum,
  ledgerAttestationPath,
  ledgerDRepPossessionPath,
  outdatedApp,
  readSignedDigest,
  type LedgerAppVersion,
  type LedgerDigestSigner,
  type LedgerSignedDigest,
} from './ledgerVaultRules';

/** The device calls this file makes, as ledgerjs's `Ada` has them; tests stand in for it. */
export type LedgerVaultDevice = Pick<Ada, 'getVersion' | 'getExtendedPublicKeys' | 'signMessage' | 'deriveNativeScriptHash' | 'signTransaction'>;

const HARDENED = 0x80000000;
const CARDANO_ACCOUNT_ZERO: BIP32Path = [1852 + HARDENED, 1815 + HARDENED, HARDENED];
const MULTISIG_ACCOUNT: BIP32Path = [1854 + HARDENED, 1815 + HARDENED, HARDENED];

/** Cardano app status words: a refusal on the device (app 8, app 7), the app not open, a locked device. */
const REJECTED = new Set([0x6985, 0x6e09]);
const APP_CLOSED = new Set([0x6e00, 0x6e01, 0x6d00, 0x6511, 0x650f]);

/** Any failure of a device call as a `LedgerVaultError`. */
export function ledgerVaultFailure(error: unknown): LedgerVaultError {
  if (error instanceof LedgerVaultError) return error;
  const e = error as { code?: unknown; statusCode?: unknown } | null;
  const status = typeof e?.statusCode === 'number' ? e.statusCode : typeof e?.code === 'number' ? e.code : undefined;
  if (status !== undefined && REJECTED.has(status)) return new LedgerVaultError('LEDGER_REJECTED');
  if (status !== undefined && APP_CLOSED.has(status)) return new LedgerVaultError('LEDGER_APP_CLOSED');
  return new LedgerVaultError('LEDGER_UNREACHABLE');
}

/** The Cardano app's version, refused below the vault minimum. Throws `LedgerVaultError`. */
export async function assertVaultApp(device: LedgerVaultDevice): Promise<LedgerAppVersion> {
  let version: LedgerAppVersion | undefined;
  try {
    version = (await device.getVersion())?.version;
  } catch (error) {
    throw ledgerVaultFailure(error);
  }
  if (!version) throw new LedgerVaultError('LEDGER_APP_CLOSED');
  if (!ledgerAppMeetsVaultMinimum(version)) throw outdatedApp();
  return { major: version.major, minor: version.minor, patch: version.patch };
}

/**
 * Runs `use` on the logged Ledger over USB: the connection is kept while it runs and released
 * after, so Ledger Live or another wallet can have the device. Every device failure is a
 * `LedgerVaultError`; a `VaultSpendError` thrown by `use` (the worker's answer) passes unchanged.
 */
export async function withLedgerVaultDevice<T>(use: (device: LedgerVaultDevice) => Promise<T>): Promise<T> {
  let transport: Awaited<ReturnType<typeof ledgerUtils.connectViaUSB>> | undefined;
  try {
    return await ledgerUtils.whileInUse(async () => {
      transport = await ledgerUtils.connectViaUSB();
      return use(new Ada(transport));
    });
  } catch (error) {
    // The worker's own answer inside `use` (BEGIN refused, no answer) is not a device failure: it
    // keeps its code instead of reading as "Ledger unreachable".
    if (error instanceof VaultSpendError) throw error;
    throw ledgerVaultFailure(error);
  } finally {
    if (transport) void ledgerUtils.releaseTransport(transport).catch(() => undefined);
  }
}

export interface LedgerVaultAccountKeys {
  /** `m/1852'/1815'/0'`, 128 hex (key and chain code): proves which Ledger answered. */
  readonly cardanoAccountKey: string;
  /** `m/1854'/1815'/0'`, 128 hex: every vault key of the wallet derives from it. */
  readonly multisigAccountKey: string;
  readonly version: LedgerAppVersion;
}

const KEY_HEX = /^[0-9a-f]{64}$/;

/** The two account keys, in one request. Throws `LedgerVaultError`. */
export async function exportVaultAccountKeys(device: LedgerVaultDevice): Promise<LedgerVaultAccountKeys> {
  const version = await assertVaultApp(device);
  let keys: { publicKeyHex: string; chainCodeHex: string }[];
  try {
    keys = await device.getExtendedPublicKeys({ paths: [CARDANO_ACCOUNT_ZERO, MULTISIG_ACCOUNT] });
  } catch (error) {
    throw ledgerVaultFailure(error);
  }
  const read = (n: number): string => {
    const key = keys?.[n];
    const pk = typeof key?.publicKeyHex === 'string' ? key.publicKeyHex.toLowerCase() : '';
    const cc = typeof key?.chainCodeHex === 'string' ? key.chainCodeHex.toLowerCase() : '';
    if (!KEY_HEX.test(pk) || !KEY_HEX.test(cc)) throw new LedgerVaultError('LEDGER_WRONG_DEVICE');
    return pk + cc;
  };
  // One key per path asked, in order: anything else is not an answer to this request.
  if (!Array.isArray(keys) || keys.length !== 2) throw new LedgerVaultError('LEDGER_WRONG_DEVICE');
  return { cardanoAccountKey: read(0), multisigAccountKey: read(1), version };
}

/** The device's CIP-8 signature of `digest` (32 bytes, hex) by the vault payment key (or DRep key) at `index`. */
export async function signVaultDigest(device: LedgerVaultDevice, index: number, digest: string, signer: LedgerDigestSigner = 'payment'): Promise<LedgerSignedDigest> {
  if (!/^[0-9a-f]{64}$/.test(digest)) throw new LedgerVaultError('LEDGER_BAD_SIGNATURE');
  await assertVaultApp(device);
  let answer: unknown;
  try {
    answer = await device.signMessage({
      messageHex: digest,
      signingPath: signer === 'drep' ? ledgerDRepPossessionPath(index) : ledgerAttestationPath(index),
      hashPayload: false,
      preferHexDisplay: true,
      addressFieldType: MessageAddressFieldType.KEY_HASH,
    });
  } catch (error) {
    throw ledgerVaultFailure(error);
  }
  const signed = readSignedDigest(answer);
  if (!signed) throw new LedgerVaultError('LEDGER_BAD_SIGNATURE');
  return signed;
}

/**
 * A vault script in the form `deriveNativeScriptHash` takes. A signature by one of `ownKeys` (key
 * hash to path) is sent as the device's own key, so the device shows its path; every other key as
 * its hash. A guard script (never in a vault) is refused.
 */
export function ledgerNativeScript(script: Cardano.NativeScript, ownKeys: ReadonlyMap<string, BIP32Path>): LedgerNativeScript {
  const all = (scripts: Cardano.NativeScript[]) => scripts.map(s => ledgerNativeScript(s, ownKeys));
  switch (script.kind) {
    case Cardano.NativeScriptKind.RequireSignature: {
      const path = ownKeys.get(script.keyHash.toLowerCase());
      return path
        ? { type: NativeScriptType.PUBKEY_DEVICE_OWNED, params: { path: [...path] } }
        : { type: NativeScriptType.PUBKEY_THIRD_PARTY, params: { keyHashHex: script.keyHash } };
    }
    case Cardano.NativeScriptKind.RequireAllOf:
      return { type: NativeScriptType.ALL, params: { scripts: all(script.scripts) } };
    case Cardano.NativeScriptKind.RequireAnyOf:
      return { type: NativeScriptType.ANY, params: { scripts: all(script.scripts) } };
    case Cardano.NativeScriptKind.RequireNOf:
      return { type: NativeScriptType.N_OF_K, params: { requiredCount: script.required, scripts: all(script.scripts) } };
    case Cardano.NativeScriptKind.RequireTimeAfter:
      return { type: NativeScriptType.INVALID_BEFORE, params: { slot: BigInt(script.slot) } };
    case Cardano.NativeScriptKind.RequireTimeBefore:
      return { type: NativeScriptType.INVALID_HEREAFTER, params: { slot: BigInt(script.slot) } };
    default:
      throw new LedgerVaultError('LEDGER_SCRIPT_MISMATCH');
  }
}

/** Whether the device signs somewhere in this script: a key it owns, at any depth. */
function hasDeviceOwnedKey(script: LedgerNativeScript): boolean {
  if (script.type === NativeScriptType.PUBKEY_DEVICE_OWNED) return true;
  return 'scripts' in script.params && script.params.scripts.some(hasDeviceOwnedKey);
}

export interface VaultScriptsToCheck {
  readonly paymentScriptCbor: string;
  readonly stakeScriptCbor: string;
  readonly paymentScriptHash: string;
  readonly stakeScriptHash: string;
  readonly ownIndex: number;
  /** This wallet's vault key hashes at `ownIndex`. */
  readonly ownKeyHashes: { readonly payment: string; readonly stake: string };
}

/**
 * The device computes both script hashes; each must equal the record's. Each script must also
 * hold one of this wallet's own keys: "Matches your Ledger" says the device is an owner, not only
 * that it hashed someone's script. Throws `LedgerVaultError` (`LEDGER_SCRIPT_MISMATCH` with
 * `details.role`), the second before the device is asked anything.
 */
export async function checkVaultScripts(
  device: LedgerVaultDevice,
  vault: VaultScriptsToCheck,
  onScript?: (role: 'payment' | 'stake', hash: string) => void,
): Promise<void> {
  await assertVaultApp(device);
  const ownKeys = new Map<string, BIP32Path>([
    [vault.ownKeyHashes.payment.toLowerCase(), [...vaultKeyPath(ROLE.PAYMENT, vault.ownIndex)]],
    [vault.ownKeyHashes.stake.toLowerCase(), [...vaultKeyPath(ROLE.STAKE, vault.ownIndex)]],
  ]);
  const checks = [
    { role: 'payment', cbor: vault.paymentScriptCbor, hash: vault.paymentScriptHash },
    { role: 'stake', cbor: vault.stakeScriptCbor, hash: vault.stakeScriptHash },
  ] as const;
  for (const check of checks) {
    const core = Serialization.NativeScript.fromCbor(HexBlob(check.cbor)).toCore();
    const script = ledgerNativeScript(core, ownKeys);
    if (!hasDeviceOwnedKey(script)) throw new LedgerVaultError('LEDGER_SCRIPT_MISMATCH', { role: check.role });
    onScript?.(check.role, check.hash);
    let scriptHashHex: string | undefined;
    try {
      ({ scriptHashHex } = await device.deriveNativeScriptHash({
        script,
        displayFormat: NativeScriptHashDisplayFormat.POLICY_ID,
      }));
    } catch (error) {
      throw ledgerVaultFailure(error);
    }
    if (typeof scriptHashHex !== 'string' || scriptHashHex.toLowerCase() !== check.hash.toLowerCase()) {
      throw new LedgerVaultError('LEDGER_SCRIPT_MISMATCH', { role: check.role });
    }
  }
}
