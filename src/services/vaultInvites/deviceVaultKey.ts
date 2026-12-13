/**
 * This device's vault device key (`PROTOCOL.md` 9.1): one random Ed25519 key per device (extension
 * profile), read, and made on first use. It is the `ed25519Pub` of every binding this device makes
 * and signs each one (`deviceSig`). It is not the notify relay key: resetting notifications never
 * re-keys a vault device. The `x25519Pub` of a binding is the device invite key
 * (`deviceInviteKey.ts`).
 *
 * The secret stays in the private store (`inviteRecords.ts`), in the background only: pages get
 * the public key at most, and nothing here goes to `chrome.storage.local`.
 */
import { ed25519 } from '@noble/curves/ed25519';
import { isUsableEd25519Key } from '@/shared/gerovault';
import { bytesToHex, hexToBytes } from '@/shared/gerovault/cbor';
import type { InviteRecords } from './inviteRecords';

export interface DeviceVaultKey {
  readonly secret: Uint8Array;
  readonly publicKey: Uint8Array;
}

export interface DeviceVaultKeyDeps {
  random(n: number): Uint8Array;
  now(): number;
  log?(message: string): void;
}

/** The stored key pair, or null when there is none or it does not read as a usable pair. */
export async function readDeviceVaultKey(records: InviteRecords, log?: (message: string) => void): Promise<DeviceVaultKey | null> {
  const stored = await records.vaultDeviceKey();
  if (!stored) return null;
  const secret = hexToBytes(stored.secret);
  const publicKey = hexToBytes(stored.publicKey);
  if (secret?.length === 32 && publicKey?.length === 32 && isUsableEd25519Key(stored.publicKey) && bytesToHex(ed25519.getPublicKey(secret)) === stored.publicKey) {
    return { secret, publicKey };
  }
  log?.('vault device key unreadable: a new one is made');
  return null;
}

// One creation at a time per store: two requests at worker start must not make two keys.
const creating = new WeakMap<InviteRecords, Promise<DeviceVaultKey | null>>();

/** The device's key pair, made and stored when there is none. Null only when no usable key could be drawn. */
export function ensureDeviceVaultKey(records: InviteRecords, deps: DeviceVaultKeyDeps): Promise<DeviceVaultKey | null> {
  const pending = creating.get(records);
  if (pending) return pending;
  const run = (async (): Promise<DeviceVaultKey | null> => {
    const existing = await readDeviceVaultKey(records, deps.log);
    if (existing) return existing;
    for (let attempt = 0; attempt < 4; attempt++) {
      const secret = deps.random(32);
      const publicKey = ed25519.getPublicKey(secret);
      if (!isUsableEd25519Key(bytesToHex(publicKey))) continue;
      await records.setVaultDeviceKey({ secret: bytesToHex(secret), publicKey: bytesToHex(publicKey), createdAt: deps.now() });
      return { secret, publicKey };
    }
    return null;
  })().finally(() => creating.delete(records));
  creating.set(records, run);
  return run;
}

/** Ed25519 by the vault device key over a 32-byte digest (hex): a binding's `deviceSig`, 64 bytes of hex. */
export function signWithDeviceKey(key: DeviceVaultKey, digestHex: string): string {
  const digest = hexToBytes(digestHex);
  if (digest?.length !== 32) throw new TypeError('A device signature is over a 32-byte digest');
  return bytesToHex(ed25519.sign(digest, key.secret));
}
