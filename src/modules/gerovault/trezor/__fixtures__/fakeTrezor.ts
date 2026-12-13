// A stand-in for a Trezor behind Connect, from test entropy (GV-107). Never a real wallet.
//
// It answers as Connect 10 does (`{ success, payload }` or `{ success: false, error: { code } }`) and
// does what the firmware source says (trezor-firmware `main`, 2026-12-03):
// - `cardanoSignMessage` signs `["Signature1", {1: -8, "address": <key hash>}, h'', payload]` with the
//   key at the path (`sign_message.py`), for any 1852'/1854' path;
// - `cardanoSignTransaction` refuses what multisig mode refuses (`multisig_signer.py`), writes the
//   body back from the request's fields in the firmware's order (`sign_tx/signer.py`,
//   `certificates.py`), hashes it, and witnesses each path asked, returning public keys, not paths.
// It shows that what Gero sends and checks agrees with that reading; only a physical device shows the
// firmware agrees too.
import { blake2b } from '@noble/hashes/blake2.js';
import { Cardano } from '@cardano-sdk/core';
import { Bip32PrivateKey, ready } from '@cardano-sdk/crypto';
import { HexBlob } from '@cardano-sdk/util';
import type * as Trezor from '@trezor/connect-webextension';
import { accountXpub, cardanoAccountPath } from '@/shared/utils/walletAccount';
import { encodeCanonicalCbor, type CborWritable } from '@/shared/gerovault/canonicalCbor';
import { bytesToHex, hexToBytes } from '@/shared/gerovault/cbor';
import type { TrezorVaultDevice } from '../trezorVaultDevice';

const H = 0x80000000;

// ---- the firmware's CBOR, as written back from a request ---------------------------------------

type Item = number | bigint | Uint8Array | Item[] | { tag: number; value: Item } | { map: [Item, Item][] } | null;

function head(major: number, value: number | bigint): number[] {
  const v = BigInt(value);
  if (v < 24n) return [(major << 5) | Number(v)];
  const size = v < 0x100n ? 1 : v < 0x10000n ? 2 : v < 0x100000000n ? 4 : 8;
  const out = [(major << 5) | (24 + Math.log2(size))];
  for (let i = size - 1; i >= 0; i--) out.push(Number((v >> BigInt(8 * i)) & 0xffn));
  return out;
}

/** Definite lengths, maps in the order the firmware adds their entries. */
export function encodeItem(item: Item): number[] {
  if (item === null) return [0xf6];
  if (typeof item === 'number' || typeof item === 'bigint') return head(0, item);
  if (item instanceof Uint8Array) return [...head(2, item.length), ...item];
  if (Array.isArray(item)) return [...head(4, item.length), ...item.flatMap(encodeItem)];
  if ('tag' in item) return [...head(6, item.tag), ...encodeItem(item.value)];
  return [...head(5, item.map.length), ...item.map.flatMap(([k, v]) => [...encodeItem(k), ...encodeItem(v)])];
}

const bytes = (hex: string): Uint8Array => hexToBytes(hex) as Uint8Array;
const set = (items: Item[], tagged: boolean): Item => (tagged ? { tag: 258, value: items } : items);
const addressBytes = (address: string): Uint8Array => bytes(Cardano.Address.fromString(address)!.toBytes());

function tokens(groups: readonly Trezor.CardanoAssetGroup[], field: 'amount' | 'mintAmount'): Item {
  return { map: groups.map(g => [bytes(g.policyId), { map: g.tokenAmounts.map(t => [bytes(t.assetNameBytes), BigInt(t[field] as string)] as [Item, Item]) }] as [Item, Item]) };
}

function output(o: Trezor.CardanoOutput): Item {
  if (!('address' in o) || !o.address) throw new Error('Invalid output');
  const address = addressBytes(o.address);
  const value: Item = o.tokenBundle?.length ? [BigInt(o.amount), tokens(o.tokenBundle, 'amount')] : BigInt(o.amount);
  if (o.format === 1) {
    const entries: [Item, Item][] = [[0, address], [1, value]];
    if (o.datumHash) entries.push([2, [0, bytes(o.datumHash)]]);
    else if (o.inlineDatum) entries.push([2, [1, { tag: 24, value: bytes(o.inlineDatum) }]]);
    if (o.referenceScript) entries.push([3, { tag: 24, value: bytes(o.referenceScript) }]);
    return { map: entries };
  }
  return o.datumHash ? [address, value, bytes(o.datumHash)] : [address, value];
}

function stakeCredential(c: Trezor.CardanoCertificate): Item {
  if (c.path || c.keyHash) throw new Error('Invalid certificate');
  if (!c.scriptHash) throw new Error('Invalid certificate');
  return [1, bytes(c.scriptHash)];
}

function drep(d: Trezor.CardanoDRep | undefined): Item {
  if (!d) throw new Error('Invalid certificate');
  if (d.type === 0) return [0, bytes(d.keyHash as string)];
  if (d.type === 1) return [1, bytes(d.scriptHash as string)];
  return [d.type];
}

function certificate(c: Trezor.CardanoCertificate): Item {
  switch (c.type) {
    case 0:
    case 1: return [c.type, stakeCredential(c)];
    case 2: return [2, stakeCredential(c), bytes(c.pool as string)];
    case 7:
    case 8: return [c.type, stakeCredential(c), BigInt(c.deposit as string)];
    case 9: return [9, stakeCredential(c), drep(c.dRep)];
    default: throw new Error('Invalid certificate');
  }
}

function rewardAddress(w: Trezor.CardanoWithdrawal, networkId: number): Uint8Array {
  if (w.path || w.keyHash || !w.scriptHash) throw new Error('Invalid withdrawal');
  return Uint8Array.from([0xf0 | networkId, ...bytes(w.scriptHash)]);
}

/** The body the firmware writes from `request` (`signer.py` `_processs_tx_init`), as bytes. */
export function firmwareBody(request: Trezor.CardanoSignTransaction): Uint8Array {
  const tagged = !!request.tagCborSets;
  const entries: [Item, Item][] = [
    [0, set(request.inputs.map(i => [bytes(i.prev_hash), i.prev_index]), tagged)],
    [1, request.outputs.map(output)],
    [2, BigInt(request.fee)],
  ];
  if (request.ttl !== undefined) entries.push([3, BigInt(request.ttl)]);
  if (request.certificates?.length) entries.push([4, set(request.certificates.map(certificate), tagged)]);
  if (request.withdrawals?.length) entries.push([5, { map: request.withdrawals.map(w => [rewardAddress(w, request.networkId), BigInt(w.amount)] as [Item, Item]) }]);
  if (request.auxiliaryData?.hash) entries.push([7, bytes(request.auxiliaryData.hash)]);
  if (request.validityIntervalStart !== undefined) entries.push([8, BigInt(request.validityIntervalStart)]);
  if (request.mint?.length) entries.push([9, tokens(request.mint, 'mintAmount')]);
  if (request.requiredSigners?.length) entries.push([14, set(request.requiredSigners.map(s => bytes(s.keyHash as string)), tagged)]);
  if (request.includeNetworkId) entries.push([15, request.networkId]);
  return Uint8Array.from(encodeItem({ map: entries }));
}

// ---- the device ---------------------------------------------------------------------------------

const MULTISIG = (path: readonly number[]) => path[0] === H + 1854 && path[1] === H + 1815;

function parsePath(path: string | readonly number[]): number[] {
  if (Array.isArray(path)) return [...path];
  return (path as string).replace(/^m\//, '').split('/').map(p => (p.endsWith("'") ? H + Number(p.slice(0, -1)) : Number(p)));
}

/** Why multisig mode refuses `request` (`multisig_signer.py`), or null. */
function refusedInMultisig(request: Trezor.CardanoSignTransaction): string | null {
  if (request.collateralInputs?.length || request.collateralReturn || request.totalCollateral !== undefined || request.referenceInputs?.length) return 'Invalid tx signing request';
  if (request.inputs.some(i => i.path)) return 'Invalid input';
  if (request.outputs.some(o => 'addressParameters' in o && o.addressParameters)) return 'Invalid output';
  if (request.certificates?.some(c => c.type === 3 || c.path || c.keyHash)) return 'Invalid certificate';
  if (request.withdrawals?.some(w => w.path || w.keyHash)) return 'Invalid withdrawal';
  if ((request.additionalWitnessRequests ?? []).some(p => !MULTISIG(parsePath(p)))) return 'Invalid witness request';
  return null;
}

export interface FakeTrezor extends TrezorVaultDevice {
  readonly cardanoAccountKey: string;
  readonly multisigAccountKey: string;
  /** The wallet record's `publicKey` for this device (bech32 xpub of account #0). */
  readonly walletPublicKey: string;
  /** What Gero asked, in order, by Connect method name. */
  readonly calls: string[];
  /** The firmware the device reports (default 2.13.1), and whether it has Cardano at all. */
  version: { major: number; minor: number; patch: number };
  cardano: boolean;
  /** Set to make the next call fail with this Connect code (`Failure_ActionCancelled`, …). */
  failNext: string | null;
  /** Set to have the device also witness this path, unasked (a misbehaving device or Suite). */
  extraWitness: number[] | null;
  /** The raw key at a path, for checking signatures. */
  publicKeyAt(path: readonly number[]): string;
}

export async function fakeTrezor(fill = 1): Promise<FakeTrezor> {
  await ready();
  const root = Bip32PrivateKey.fromBip39Entropy(Buffer.alloc(16, fill), '');
  const xpub = (path: number[]) => root.derive(path).toPublic().hex();
  const cardanoAccountKey = xpub([H + 1852, H + 1815, H]);
  const ok = <T>(payload: T) => ({ success: true as const, payload });
  const fail = (code: string) => ({ success: false as const, error: { code, message: code } });

  const device: FakeTrezor = {
    cardanoAccountKey,
    multisigAccountKey: xpub([H + 1854, H + 1815, H]),
    walletPublicKey: accountXpub(cardanoAccountKey.slice(0, 64), cardanoAccountKey.slice(64), cardanoAccountPath(0)).publicKey,
    calls: [],
    version: { major: 2, minor: 13, patch: 1 },
    cardano: true,
    failNext: null,
    extraWitness: null,
    publicKeyAt: path => root.derive([...path]).toRawKey().toPublic().hex(),

    async getFeatures() {
      device.calls.push('getFeatures');
      return ok({
        major_version: device.version.major,
        minor_version: device.version.minor,
        patch_version: device.version.patch,
        capabilities: device.cardano ? ['Capability_Bitcoin', 'Capability_Cardano'] : ['Capability_Bitcoin'],
      });
    },

    async cardanoGetPublicKey(params) {
      device.calls.push('cardanoGetPublicKey');
      if (device.failNext) return fail(device.failNext);
      return ok(params.bundle.map(p => ({ xpub: xpub([...p.path]) })));
    },

    async cardanoSignMessage(params) {
      device.calls.push('cardanoSignMessage');
      if (device.failNext) return fail(device.failNext);
      const key = root.derive([...params.path]).toRawKey();
      const publicKey = key.toPublic();
      const keyHash = bytes(publicKey.hash().hex());
      const protectedBytes = encodeCanonicalCbor(new Map<number | string, CborWritable>([[1, -8], ['address', keyHash]]));
      const toSign = encodeCanonicalCbor(['Signature1', protectedBytes, new Uint8Array(0), bytes(params.payload)]);
      return ok({
        signature: key.sign(HexBlob(bytesToHex(toSign))).hex(),
        pubKey: publicKey.hex(),
        payload: params.payload,
        headers: { protected: { 1: -8, address: bytesToHex(keyHash) }, unprotected: { hashed: false, version: 1 } },
      });
    },

    async cardanoSignTransaction(request) {
      device.calls.push('cardanoSignTransaction');
      if (device.failNext) return fail(device.failNext);
      // MULTISIG_TRANSACTION is 2 (messages-cardano.proto).
      if (request.signingMode !== 2) return fail('Failure_DataError');
      if (refusedInMultisig(request)) return fail('Failure_ProcessError');
      let body: Uint8Array;
      try {
        body = firmwareBody(request);
      } catch {
        return fail('Failure_ProcessError');
      }
      const hash = bytesToHex(blake2b(body, { dkLen: 32 }));
      const paths = (request.additionalWitnessRequests ?? []).map(parsePath);
      if (device.extraWitness) paths.push(device.extraWitness);
      return ok({
        hash,
        witnesses: paths.map(path => {
          const key = root.derive(path).toRawKey();
          return { type: 1, pubKey: key.toPublic().hex(), signature: key.sign(HexBlob(hash)).hex(), chainCode: null };
        }),
      });
    },
  };
  return device;
}
