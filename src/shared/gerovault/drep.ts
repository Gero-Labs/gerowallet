/**
 * A vault as a DRep (GV-93). Decided on #1719 (30 Nov 2026): the vault's DRep credential is its own
 * script, `atLeast t` over the owners' role-3 keys at `m/1854'/1815'/0'/3/i` (CIP-0105's DRep role in
 * the 1854' tree, as CIP-0146, Mesh multisig and the Ledger app use it), never the stake script. Owners
 * only: backup holders do not vote. The key hashes are sorted by bytes, as a new vault's are.
 */
import { Cardano, Serialization } from '@cardano-sdk/core';
import { Ed25519KeyHashHex, Hash28ByteBase16 } from '@cardano-sdk/crypto';
import { bech32 } from 'bech32';

/** CIP-0105's DRep role, under 1854'. */
export const DREP_ROLE = 3 as const;

/** CIP-0129 header byte of a DRep script id. */
const DREP_SCRIPT_HEADER = 0x23;

export interface VaultDRepScript {
  readonly script: Cardano.NativeScript;
  /** The script's hash: the vault's DRep credential. */
  readonly hash: string;
  /** Its CIP-0129 DRep id (`drep1…`). */
  readonly drepId: string;
}

/** The CIP-0129 id of a DRep script hash. */
export function drepScriptId(hash: string): string {
  const bytes = [DREP_SCRIPT_HEADER, ...(hash.match(/../g) ?? []).map(byte => parseInt(byte, 16))];
  return bech32.encode('drep', bech32.toWords(bytes), 1023);
}

/** The vault's DRep script for `threshold` of the owners' DRep key hashes. */
export function vaultDRepScript(threshold: number, ownerDRepKeyHashes: readonly string[]): VaultDRepScript {
  const keys = [...ownerDRepKeyHashes].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const script: Cardano.NativeScript = {
    __type: Cardano.ScriptType.Native,
    kind: Cardano.NativeScriptKind.RequireNOf,
    required: threshold,
    scripts: keys.map(keyHash => ({ __type: Cardano.ScriptType.Native, kind: Cardano.NativeScriptKind.RequireSignature, keyHash: Ed25519KeyHashHex(keyHash) })),
  };
  const hash = String(Hash28ByteBase16(Serialization.NativeScript.fromCore(script).hash()));
  return Object.freeze({ script, hash, drepId: drepScriptId(hash) });
}
