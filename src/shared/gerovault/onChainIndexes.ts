/**
 * Which of this wallet's own vault indexes the chain already uses (the `onChain` fact of
 * `indexAllocation.ts`), from the key hashes of registered native scripts.
 *
 * Another wallet holding the same recovery phrase (Eternl, or another Gero install) may already
 * have put this wallet's key at `m/1854'/1815'/0'/0/i`, `.../2/i` or `.../3/i` into a vault. A new
 * vault at that index would share keys with it. The registration scan (`chain/registrationScan.ts`)
 * reads every CIP-0146 registration of the network and keeps only the key hashes they name;
 * matching them against this wallet's own keys happens here, on the device, so no key hash of this
 * wallet is ever sent to a server.
 *
 * What this sees: keys in the scripts a registration transaction carries (auxiliary data, witness
 * set, reference scripts of its outputs) and the keys of its `participants` map. Eternl and Gero
 * register in the creation transaction. What it does not see: a script whose keys were only ever
 * revealed in a spend and never registered (Lace, cardano-cli). Those need a key-hash index on the
 * server.
 *
 * Pure apart from key derivation.
 */
import { Cardano, Serialization } from '@cardano-sdk/core';
import { Bip32PublicKey, ready } from '@cardano-sdk/crypto';
import { HexBlob } from '@cardano-sdk/util';
import { bytesToHex } from './cbor';
import { deriveRoleKeys, deriveVaultKey } from './keys';
import { DISCOVERY_GAP_LIMIT, type ParticipantIndexHistory } from './indexAllocation';
import { DREP_ROLE } from './drep';
import { MAX_VAULT_INDEX, type MultisigAccountPublicKey } from './types';

const TX_HASH = /^[0-9a-f]{64}$/;
const KEY_HASH = /^[0-9a-f]{56}$/;
const KEY_HASH_BYTES = 28;
const REGISTRATION_LABEL = 1854n;

/**
 * Every key hash a native script requires a signature from, at any depth, lowercase hex. Walked
 * with a list rather than recursion: the script is already decoded, so its size is bounded by the
 * transaction's, and no depth limit can drop a key.
 */
export function nativeScriptKeyHashes(script: Cardano.NativeScript): string[] {
  const out: string[] = [];
  const pending: Cardano.NativeScript[] = script ? [script] : [];
  while (pending.length > 0) {
    const next = pending.pop() as Cardano.NativeScript;
    switch (next.kind) {
      case Cardano.NativeScriptKind.RequireSignature:
        out.push(String(next.keyHash).toLowerCase());
        break;
      case Cardano.NativeScriptKind.RequireAllOf:
      case Cardano.NativeScriptKind.RequireAnyOf:
      case Cardano.NativeScriptKind.RequireNOf:
        pending.push(...next.scripts);
        break;
      case Cardano.NativeScriptKind.RequireGuard:
        if (next.credential?.type === Cardano.CredentialType.KeyHash) out.push(String(next.credential.hash).toLowerCase());
        break;
      default:
        break;
    }
  }
  return out;
}

export type TxKeyHashes =
  | { readonly ok: true; readonly keyHashes: readonly string[] }
  | { readonly ok: false; readonly reason: 'undecodable' | 'wrong-transaction' };

/** The key hashes the label 1854 value's `participants` map is keyed by (text hex or 28 bytes). */
function participantKeyHashes(aux: Serialization.AuxiliaryData | undefined): string[] {
  const value = aux?.metadata()?.metadata()?.get(REGISTRATION_LABEL)?.toCore();
  if (!(value instanceof Map)) return [];
  const participants = value.get('participants');
  if (!(participants instanceof Map)) return [];
  const out: string[] = [];
  for (const key of participants.keys()) {
    if (typeof key === 'string' && KEY_HASH.test(key.toLowerCase())) out.push(key.toLowerCase());
    if (key instanceof Uint8Array && key.length === KEY_HASH_BYTES) out.push(bytesToHex(key));
  }
  return out;
}

/**
 * The key hashes `cborHex` names, read only if `cborHex` really is transaction `txHash` (its body
 * hashes to that id, whoever served the bytes): those of every native script it carries, in its
 * auxiliary data (where CIP-0146 puts them), its witness set (where a spend reveals them) or as an
 * output's reference script, and the keys of the label 1854 `participants` map.
 *
 * Only those parts are converted, not the whole transaction, so a part this SDK cannot convert
 * elsewhere in it (a Plutus datum, a certificate of a newer era) does not make it unreadable.
 */
export function transactionKeyHashes(cborHex: string, txHash: string): TxKeyHashes {
  if (typeof txHash !== 'string' || !TX_HASH.test(txHash.toLowerCase())) return { ok: false, reason: 'wrong-transaction' };
  let tx: Serialization.Transaction;
  try {
    tx = Serialization.Transaction.fromCbor(HexBlob(cborHex));
  } catch {
    return { ok: false, reason: 'undecodable' };
  }
  try {
    if (String(tx.getId()).toLowerCase() !== txHash.toLowerCase()) return { ok: false, reason: 'wrong-transaction' };
  } catch {
    return { ok: false, reason: 'undecodable' };
  }
  const keyHashes = new Set<string>();
  try {
    const aux = tx.auxiliaryData();
    const scripts: Serialization.NativeScript[] = [
      ...(aux?.nativeScripts() ?? []),
      ...(tx.witnessSet().nativeScripts()?.values() ?? []),
    ];
    for (const output of tx.body().outputs()) {
      const native = output.scriptRef()?.asNative();
      if (native) scripts.push(native);
    }
    for (const script of scripts) {
      for (const hash of nativeScriptKeyHashes(script.toCore())) keyHashes.add(hash);
    }
    for (const hash of participantKeyHashes(aux)) keyHashes.add(hash);
  } catch {
    return { ok: false, reason: 'undecodable' };
  }
  return { ok: true, keyHashes: [...keyHashes] };
}

/**
 * Why the registration scan gave no answer:
 * - `UNREADABLE`: a page or a listed transaction could not be read, or the scan ran out of time;
 *   trying again later may succeed (the next scan goes on from where this one stopped).
 * - `TOO_MANY`: the network has more registrations than Nexus pages through.
 * - `UNDECODABLE`: a listed transaction was served, and no source served bytes this wallet can
 *   read as it.
 * The last two stay until Gero changes, so trying again does not help.
 */
export type RegistrationScanErrorCode = 'UNREADABLE' | 'TOO_MANY' | 'UNDECODABLE';

export class RegistrationScanError extends Error {
  constructor(readonly code: RegistrationScanErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'RegistrationScanError';
  }
}

/**
 * What the user is told when the scan gave no answer: `CHAIN_UNSUPPORTED` when trying again cannot
 * help, otherwise `CHAIN_UNREADABLE`. Read by the error's code, so it works across bundles.
 */
export function chainScanProblem(error: unknown): 'CHAIN_UNREADABLE' | 'CHAIN_UNSUPPORTED' {
  const code = (error as { code?: unknown } | null)?.code;
  return error instanceof Error && error.name === 'RegistrationScanError' && (code === 'TOO_MANY' || code === 'UNDECODABLE')
    ? 'CHAIN_UNSUPPORTED'
    : 'CHAIN_UNREADABLE';
}

/**
 * This wallet's indexes whose payment (`0/i`), stake (`2/i`) or DRep (`3/i`) key is in
 * `registered`, scanned from index 0 until `DISCOVERY_GAP_LIMIT` consecutive indexes are neither
 * registered, held nor released (the look-ahead CIP-1854 asks of wallets, and the one the rebuild
 * scan of `registration.ts` keeps). Index 0 is reported too when used: the allocator never hands
 * it out anyway.
 */
export async function ownIndexesOnChain(
  account: MultisigAccountPublicKey,
  registered: ReadonlySet<string>,
  history: Pick<ParticipantIndexHistory, 'held' | 'released'>,
): Promise<number[]> {
  const roles = await deriveRoleKeys(account);
  await ready();
  const drepRole = Bip32PublicKey.fromHex(account.hex).derive([DREP_ROLE]);
  const held = new Set((history?.held ?? []).map(h => h?.index));
  const released = new Set((history?.released ?? []).map(r => r?.index));
  const used: number[] = [];
  let quiet = 0;
  for (let i = 0; i <= MAX_VAULT_INDEX && quiet < DISCOVERY_GAP_LIMIT; i++) {
    const [payment, stake] = await Promise.all([deriveVaultKey(roles.payment, i), deriveVaultKey(roles.stake, i)]);
    const drep = drepRole.derive([i]).toRawKey().hash().hex();
    const onChain = [payment.keyHash, stake.keyHash, drep].some(hash => registered.has(hash.toLowerCase()));
    if (onChain) used.push(i);
    quiet = onChain || held.has(i) || released.has(i) ? 0 : quiet + 1;
  }
  return used;
}
