/**
 * Which of this wallet's own vault indexes the chain already uses (the `onChain` fact of
 * `indexAllocation.ts`), from the key hashes of registered native scripts.
 *
 * Another wallet holding the same recovery phrase (Eternl, or another Gero install) may already
 * have put this wallet's key at `m/1854'/1815'/0'/0/i` or `.../2/i` into a vault. A new vault at
 * that index would share keys with it. The registration scan (`chain/registrationScan.ts`) reads
 * every CIP-0146 registration of the network and keeps only the key hashes their native scripts
 * name; matching them against this wallet's own keys happens here, on the device, so no key hash
 * of this wallet is ever sent to a server.
 *
 * What this sees: keys in registered scripts (Eternl and Gero register in the creation
 * transaction). What it does not see: a script whose keys were only ever revealed in a spend and
 * never registered (Lace, cardano-cli). Those need a key-hash index on the server.
 *
 * Pure apart from key derivation.
 */
import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { deriveVaultKey } from './keys';
import { DISCOVERY_GAP_LIMIT, type ParticipantIndexHistory } from './indexAllocation';
import { MAX_VAULT_INDEX, type RoleKeys } from './types';

/** Native scripts nest; anything deeper than this is not a script a wallet wrote. */
const MAX_SCRIPT_DEPTH = 16;
const TX_HASH = /^[0-9a-f]{64}$/;

/** Every key hash a native script requires a signature from, at any depth, lowercase hex. */
export function nativeScriptKeyHashes(script: Cardano.NativeScript, depth = 0): string[] {
  if (!script || depth > MAX_SCRIPT_DEPTH) return [];
  switch (script.kind) {
    case Cardano.NativeScriptKind.RequireSignature:
      return [String(script.keyHash).toLowerCase()];
    case Cardano.NativeScriptKind.RequireAllOf:
    case Cardano.NativeScriptKind.RequireAnyOf:
    case Cardano.NativeScriptKind.RequireNOf:
      return script.scripts.flatMap(child => nativeScriptKeyHashes(child, depth + 1));
    default:
      return [];
  }
}

export type TxKeyHashes =
  | { readonly ok: true; readonly keyHashes: readonly string[] }
  | { readonly ok: false; readonly reason: 'undecodable' | 'wrong-transaction' };

/**
 * The key hashes of every native script `cborHex` carries, in its auxiliary data (where CIP-0146
 * puts them) or its witness set (where a spend reveals them), read only if `cborHex` really is
 * transaction `txHash`: its body hashes to that id, whoever served the bytes.
 */
export function transactionKeyHashes(cborHex: string, txHash: string): TxKeyHashes {
  if (typeof txHash !== 'string' || !TX_HASH.test(txHash.toLowerCase())) return { ok: false, reason: 'wrong-transaction' };
  let tx: Serialization.Transaction;
  try {
    tx = Serialization.Transaction.fromCbor(HexBlob(cborHex));
  } catch {
    return { ok: false, reason: 'undecodable' };
  }
  if (String(tx.getId()).toLowerCase() !== txHash.toLowerCase()) return { ok: false, reason: 'wrong-transaction' };
  let core: Cardano.Tx;
  try {
    core = tx.toCore();
  } catch {
    return { ok: false, reason: 'undecodable' };
  }
  const scripts = [...(core.auxiliaryData?.scripts ?? []), ...(core.witness?.scripts ?? [])];
  const keyHashes = new Set<string>();
  for (const script of scripts) {
    if (script.__type !== Cardano.ScriptType.Native) continue;
    for (const hash of nativeScriptKeyHashes(script)) keyHashes.add(hash);
  }
  return { ok: true, keyHashes: [...keyHashes] };
}

/**
 * This wallet's indexes whose payment (`0/i`) or stake (`2/i`) key is in `registered`, scanned from
 * index 0 until `DISCOVERY_GAP_LIMIT` consecutive indexes are neither registered, held nor released
 * (the look-ahead CIP-1854 asks of wallets, and the one the rebuild scan of `registration.ts`
 * keeps). Index 0 is reported too when used: the allocator never hands it out anyway.
 */
export async function ownIndexesOnChain(
  roleKeys: RoleKeys,
  registered: ReadonlySet<string>,
  history: Pick<ParticipantIndexHistory, 'held' | 'released'>,
): Promise<number[]> {
  const held = new Set((history?.held ?? []).map(h => h?.index));
  const released = new Set((history?.released ?? []).map(r => r?.index));
  const used: number[] = [];
  let quiet = 0;
  for (let i = 0; i <= MAX_VAULT_INDEX && quiet < DISCOVERY_GAP_LIMIT; i++) {
    const [payment, stake] = await Promise.all([deriveVaultKey(roleKeys.payment, i), deriveVaultKey(roleKeys.stake, i)]);
    const onChain = registered.has(payment.keyHash.toLowerCase()) || registered.has(stake.keyHash.toLowerCase());
    if (onChain) used.push(i);
    quiet = onChain || held.has(i) || released.has(i) ? 0 : quiet + 1;
  }
  return used;
}
