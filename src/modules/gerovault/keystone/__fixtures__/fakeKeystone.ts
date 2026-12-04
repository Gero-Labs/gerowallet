// A stand-in for a Keystone 3's Cardano app, from test entropy, behaving as keystone3-firmware 4.0.2
// reads (GV-108): a version 1 key-derivation call answers `crypto-multi-accounts` with a key for each
// path asked; a full sign request is refused when its first extra signer is not under 1852'/1815'
// and no 1852' UTxO is listed (`cardano_get_path`), and otherwise signs the raw body's hash with
// every extra signer under the device's own fingerprint, once per key. It shows that what Gero
// sends and reads agrees with that reading; only a physical device shows the firmware agrees too.
// Never a real wallet.
import { Serialization } from '@cardano-sdk/core';
import { Bip32PrivateKey, ready } from '@cardano-sdk/crypto';
import { HexBlob } from '@cardano-sdk/util';
import { CryptoHDKey, CryptoKeypath, CryptoMultiAccounts, PathComponent, QRHardwareCall } from '@keystonehq/bc-ur-registry';
import { CardanoSignRequest, CardanoSignature } from '@keystonehq/bc-ur-registry-cardano';
import { blake2b } from '@noble/hashes/blake2.js';
import { createRequire } from 'node:module';
import { accountXpub, cardanoAccountPath } from '@/shared/utils/walletAccount';
import type { QrRequest } from '../keystoneVaultDevice';
import type { ScannedUR } from '../keystonePrompt';

const H = 0x80000000;
// Vitest externalizes the CJS registry, which uses Node Buffer: wire bytes are made with it too
// (as `src/shared/utils/keystone.spec.ts` does).
export const NativeBuffer = (createRequire(import.meta.url)('node:buffer') as typeof import('node:buffer')).Buffer;

export interface FakeKeystone {
  readonly xfp: string;
  readonly cardanoAccountKey: string;
  readonly multisigAccountKey: string;
  /** The wallet record's `publicKey` for this device (bech32 xpub of account #0). */
  readonly walletPublicKey: string;
  /** What the device shows the camera after reading `request`. Throws what the firmware refuses. */
  answer(request: QrRequest): ScannedUR;
  /** The extra-signer paths of the last sign request the device signed for. */
  lastSigned(): readonly string[];
  /** Paths (`1854'/1815'/0'/…`) a tampered answer signs too, though the request did not list them. */
  alsoSign: string[];
}

function parsePath(path: string): number[] {
  return path.replace(/^m\//, '').split('/').map(part => (part.endsWith("'") ? Number(part.slice(0, -1)) + H : Number(part)));
}

export async function fakeKeystone(fill = 1, xfp = 'a1b2c3d4'): Promise<FakeKeystone> {
  await ready();
  const root = Bip32PrivateKey.fromBip39Entropy(Buffer.alloc(16, fill), '');
  const xpub = (path: number[]) => root.derive(path).toPublic().hex();
  const cardanoAccountKey = xpub([H + 1852, H + 1815, H]);
  let signed: string[] = [];

  function exportKeys(request: QrRequest): ScannedUR {
    const call = QRHardwareCall.fromCBOR(NativeBuffer.from(request.cbor, 'hex'));
    // Version 0 refuses every path that does not contain 1852'/1815' ("invaild_ada_path").
    const schemas = call.getParams().getSchemas();
    const version = call.getVersion();
    const keys = schemas.map(schema => {
      const path = schema.getKeypath().getPath() ?? '';
      if (version !== 1 && !path.includes("1852'/1815'")) throw new Error('invaild_ada_path');
      const key = xpub(parsePath(path));
      const components = parsePath(path).map(n => new PathComponent({ index: n >= H ? n - H : n, hardened: n >= H }));
      return new CryptoHDKey({
        isMaster: false,
        key: NativeBuffer.from(key.slice(0, 64), 'hex'),
        chainCode: NativeBuffer.from(key.slice(64), 'hex'),
        origin: new CryptoKeypath(components, NativeBuffer.from(xfp, 'hex')),
      });
    });
    const ur = new CryptoMultiAccounts(NativeBuffer.from(xfp, 'hex'), keys, 'Keystone 3 Pro', undefined, '4.0.2').toUR();
    return { type: ur.type, cbor: ur.cbor };
  }

  function sign(request: QrRequest): ScannedUR {
    const req = CardanoSignRequest.fromCBOR(NativeBuffer.from(request.cbor, 'hex'));
    const signers = req.getAdditionalSigners();
    const firstPath = signers[0]?.getKeyPath() ?? '';
    const utxoPath = req.getUtxos()[0]?.getKeyPath() ?? '';
    // cardano_get_path: the first extra signer's account under 1852'/1815', else the first UTxO's.
    if (!firstPath.startsWith("1852'/1815'/") && !utxoPath.startsWith("1852'/1815'/")) throw new Error('invalid utxo');
    // ParsedCardanoTx::verify: some extra signer must carry the device's fingerprint.
    const own = signers.filter(s => (s as unknown as { keyPath: CryptoKeypath }).keyPath.getSourceFingerprint()?.toString('hex') === xfp);
    if (!own.length && !req.getUtxos().length) throw new Error('no input related to this account');
    const tx = Serialization.Transaction.fromCbor(Serialization.TxCBOR(req.getSignData().toString('hex')));
    // FixedTransaction keeps the body's own bytes: the hash is over them, not a re-encoding.
    const bodyHex = tx.body().toCbor();
    const hash = NativeBuffer.from(blake2b(NativeBuffer.from(bodyHex, 'hex'), { dkLen: 32 })).toString('hex');
    const byKey = new Map<string, string>();
    signed = [];
    for (const signer of own) {
      const key = root.derive(parsePath(signer.getKeyPath())).toRawKey();
      const vkey = key.toPublic().hex();
      if (byKey.has(vkey)) continue;
      byKey.set(vkey, key.sign(HexBlob(hash)).hex());
      signed.push(signer.getKeyPath());
    }
    for (const path of device.alsoSign) {
      const key = root.derive(parsePath(path)).toRawKey();
      byKey.set(key.toPublic().hex(), key.sign(HexBlob(hash)).hex());
    }
    const witnessSet = Serialization.TransactionWitnessSet.fromCore({ signatures: new Map([...byKey]) } as never);
    const ur = new CardanoSignature(NativeBuffer.from(witnessSet.toCbor(), 'hex'), req.getRequestId()).toUR();
    return { type: ur.type, cbor: ur.cbor };
  }

  const device: FakeKeystone = {
    xfp,
    cardanoAccountKey,
    multisigAccountKey: xpub([H + 1854, H + 1815, H]),
    walletPublicKey: accountXpub(cardanoAccountKey.slice(0, 64), cardanoAccountKey.slice(64), cardanoAccountPath(0)).publicKey,
    answer(request) {
      if (request.type === 'qr-hardware-call') return exportKeys(request);
      if (request.type === 'cardano-sign-request') return sign(request);
      throw new Error(`unexpected request ${request.type}`);
    },
    lastSigned: () => signed,
    alsoSign: [],
  };
  return device;
}
