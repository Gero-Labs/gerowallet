// The Keystone's QR codes for a vault key (GV-108): the key export is a version 1 call for exactly the
// two account paths; a vault sign request is always the full request, with the 1852' placeholder
// first under a fingerprint the device does not sign for; and an answer is taken only when it is
// this request's and every signature verifies over the transaction id.
import { beforeAll, describe, expect, it } from 'vitest';
import { Bip32PublicKey, Bip32PublicKeyHex } from '@cardano-sdk/crypto';
import { CryptoHDKey, CryptoKeypath, CryptoMultiAccounts, QRHardwareCall } from '@keystonehq/bc-ur-registry';
import { Curve, DerivationAlgorithm, KeystoneSDK } from '@keystonehq/keystone-sdk';
import { CardanoSignRequest, CardanoSignature } from '@keystonehq/bc-ur-registry-cardano';
import { Serialization } from '@cardano-sdk/core';
import { NativeBuffer, fakeKeystone, type FakeKeystone } from './__fixtures__/fakeKeystone';
import {
  keystoneWire,
  readVaultKeyExport,
  readVaultWitnesses,
  txIdOf,
  vaultKeyExportRequest,
  vaultSignRequest,
  vaultTxForDevice,
} from './keystoneVaultDevice';
import { KEYSTONE_MAX_TX_BYTES } from './keystoneVaultRules';
import { simpleBody } from './__fixtures__/simpleBody';

let device: FakeKeystone;
let vaultKeyHash: string;
const PATH = "m/1854'/1815'/0'/0/2";

beforeAll(async () => {
  // The UR registry checks its bytes are Node Buffers under Vitest; in the extension one Buffer serves all.
  keystoneWire.bytes = data => (typeof data === 'string' ? NativeBuffer.from(data, 'hex') : NativeBuffer.from(data));
  device = await fakeKeystone(1);
  vaultKeyHash = Bip32PublicKey.fromHex(Bip32PublicKeyHex(device.multisigAccountKey)).derive([0, 2]).toRawKey().hash().hex();
});

const code = (run: () => unknown) => {
  try {
    run();
    return 'ok';
  } catch (error) {
    return (error as { code?: string; message?: string }).code ?? (error as Error).message;
  }
};

describe('the key export', () => {
  it('asks a version 1 call for the two account keys, and takes each for its exact path', () => {
    const request = vaultKeyExportRequest();
    const call = QRHardwareCall.fromCBOR(NativeBuffer.from(request.cbor, 'hex'));
    expect(call.getVersion()).toBe(1);
    expect(call.getParams().getSchemas().map(s => s.getKeypath().getPath())).toEqual(["1852'/1815'/0'", "1854'/1815'/0'"]);
    const keys = readVaultKeyExport(device.answer(request));
    expect(keys).toEqual({ cardanoAccountKey: device.cardanoAccountKey, multisigAccountKey: device.multisigAccountKey, xfp: device.xfp });
  });

  it('refuses another QR code, and an answer without both paths', () => {
    expect(code(() => readVaultKeyExport({ type: 'cardano-signature', cbor: new Uint8Array([0xa0]) }))).toBe('KEYSTONE_WRONG_QR');
    expect(code(() => readVaultKeyExport({ type: 'crypto-multi-accounts', cbor: new Uint8Array([0x01]) }))).toBe('KEYSTONE_WRONG_QR');
    // The device asked for account #0 only (as pairing does): no 1854' key in the answer.
    const pairing = new KeystoneSDK().generateKeyDerivationCall({
      schemas: [{ path: "m/1852'/1815'/0'", curve: Curve.ed25519, algo: DerivationAlgorithm.bip32ed25519 }],
    });
    const onlyOne = device.answer({ type: pairing.type, cbor: NativeBuffer.from(pairing.cbor).toString('hex') });
    expect(code(() => readVaultKeyExport(onlyOne))).toBe('KEYSTONE_WRONG_DEVICE');
  });
});

describe('the key export: each key under the answering device’s fingerprint', () => {
  /** The honest answer with the 1854' key's own origin fingerprint replaced (`null`: left out). */
  function withMultisigOrigin(fingerprint: string | null) {
    const honest = device.answer(vaultKeyExportRequest());
    const accounts = CryptoMultiAccounts.fromCBOR(NativeBuffer.from(honest.cbor));
    const keys = accounts.getKeys().map(key => {
      const origin = key.getOrigin();
      if (!origin?.getPath()?.startsWith("1854'")) return key;
      return new CryptoHDKey({
        isMaster: false,
        key: key.getKey(),
        chainCode: key.getChainCode(),
        origin: new CryptoKeypath(origin.getComponents(), fingerprint === null ? undefined : NativeBuffer.from(fingerprint, 'hex')),
      });
    });
    const ur = new CryptoMultiAccounts(accounts.getMasterFingerprint(), keys, 'Keystone 3 Pro', undefined, '4.0.2').toUR();
    return { type: ur.type, cbor: ur.cbor };
  }

  it('refuses a key that names another device as its source', () => {
    expect(code(() => readVaultKeyExport(withMultisigOrigin('deadbeef')))).toBe('KEYSTONE_WRONG_DEVICE');
  });

  it('takes a key under the same fingerprint, and one that names no source (the attestation proves it)', () => {
    expect(readVaultKeyExport(withMultisigOrigin(device.xfp)).multisigAccountKey).toBe(device.multisigAccountKey);
    expect(readVaultKeyExport(withMultisigOrigin(null)).multisigAccountKey).toBe(device.multisigAccountKey);
  });
});

describe('the sign request', () => {
  it('is a full request: no UTxOs, the placeholder first under a flipped fingerprint, then the vault key', () => {
    const txCbor = vaultTxForDevice(simpleBody());
    const { request, requestId } = vaultSignRequest({ txCbor, xfp: device.xfp, signers: [{ keyHash: vaultKeyHash, path: PATH }] });
    expect(request.type).toBe('cardano-sign-request');
    const parsed = CardanoSignRequest.fromCBOR(NativeBuffer.from(request.cbor, 'hex'));
    expect(parsed.getSignData().toString('hex')).toBe(txCbor);
    expect(parsed.getUtxos()).toEqual([]);
    const signers = parsed.getAdditionalSigners();
    expect(signers.map(s => s.getKeyPath())).toEqual(["1852'/1815'/0'/2/0", "1854'/1815'/0'/0/2"]);
    const fingerprints = signers.map(s => (s as unknown as { keyPath: { getSourceFingerprint(): Buffer } }).keyPath.getSourceFingerprint().toString('hex'));
    expect(fingerprints).toEqual(['5e4d3c2b', device.xfp]);
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('stays a full request above the SDK\'s 2048 bytes, and refuses what the firmware cannot read', () => {
    const big = vaultTxForDevice(simpleBody(4000));
    expect(NativeBuffer.from(big, 'hex').length).toBeGreaterThan(2048);
    expect(vaultSignRequest({ txCbor: big, xfp: device.xfp, signers: [{ keyHash: vaultKeyHash, path: PATH }] }).request.type).toBe('cardano-sign-request');
    const tooBig = vaultTxForDevice(simpleBody(KEYSTONE_MAX_TX_BYTES));
    expect(code(() => vaultSignRequest({ txCbor: tooBig, xfp: device.xfp, signers: [{ keyHash: vaultKeyHash, path: PATH }] }))).toBe('KEYSTONE_TOO_LARGE');
    expect(code(() => vaultSignRequest({ txCbor: big, xfp: 'nope', signers: [{ keyHash: vaultKeyHash, path: PATH }] }))).toBe('KEYSTONE_NO_FINGERPRINT');
  });

  it('is signed by the device for the vault key only; without the placeholder the device refuses it', async () => {
    const body = simpleBody();
    const { request, requestId } = vaultSignRequest({ txCbor: vaultTxForDevice(body), xfp: device.xfp, signers: [{ keyHash: vaultKeyHash, path: PATH }] });
    const witnesses = await readVaultWitnesses(device.answer(request), requestId, txIdOf(body));
    expect(device.lastSigned()).toEqual(["1854'/1815'/0'/0/2"]);
    expect(witnesses).toHaveLength(1);
    expect(Bip32PublicKey.fromHex(Bip32PublicKeyHex(device.multisigAccountKey)).derive([0, 2]).toRawKey().hex()).toBe(witnesses[0].vkey);

    const bare = CardanoSignRequest.constructCardanoSignRequest(NativeBuffer.from(vaultTxForDevice(body), 'hex'), [], [{ keyHash: vaultKeyHash, xfp: device.xfp, keyPath: PATH }]).toUR();
    expect(() => device.answer({ type: bare.type, cbor: NativeBuffer.from(bare.cbor).toString('hex') })).toThrow('invalid utxo');
  });
});

describe('reading the answer', () => {
  it('refuses another request\'s answer, a hash-only answer and a signature over another transaction', async () => {
    const body = simpleBody();
    const { request, requestId } = vaultSignRequest({ txCbor: vaultTxForDevice(body), xfp: device.xfp, signers: [{ keyHash: vaultKeyHash, path: PATH }] });
    const answer = device.answer(request);
    await expect(readVaultWitnesses(answer, crypto.randomUUID(), txIdOf(body))).rejects.toMatchObject({ code: 'KEYSTONE_WRONG_QR' });
    await expect(readVaultWitnesses({ ...answer, type: 'crypto-psbt' }, requestId, txIdOf(body))).rejects.toMatchObject({ code: 'KEYSTONE_WRONG_QR' });
    // A hash-only request is answered with the bare witness set and no request id.
    const witnessSet = CardanoSignature.fromCBOR(NativeBuffer.from(answer.cbor)).getWitnessSet();
    await expect(readVaultWitnesses({ type: 'cardano-signature', cbor: witnessSet }, requestId, txIdOf(body))).rejects.toMatchObject({ code: 'KEYSTONE_WRONG_QR' });
    await expect(readVaultWitnesses(answer, requestId, txIdOf(simpleBody(400)))).rejects.toMatchObject({ code: 'KEYSTONE_BAD_SIGNATURE' });
    const empty = new CardanoSignature(NativeBuffer.from(new Serialization.TransactionWitnessSet().toCbor(), 'hex'), NativeBuffer.from(requestId.replace(/-/g, ''), 'hex')).toUR();
    await expect(readVaultWitnesses({ type: empty.type, cbor: empty.cbor }, requestId, txIdOf(body))).rejects.toMatchObject({ code: 'KEYSTONE_BAD_SIGNATURE' });
    // A key that is not 32 bytes cannot be verified: the same refusal as a wrong signature.
    const short = new CardanoSignature(
      NativeBuffer.from(Serialization.TransactionWitnessSet.fromCore({ signatures: new Map([['ab'.repeat(31), 'cd'.repeat(64)]]) } as never).toCbor(), 'hex'),
      NativeBuffer.from(requestId.replace(/-/g, ''), 'hex'),
    ).toUR();
    await expect(readVaultWitnesses({ type: short.type, cbor: short.cbor }, requestId, txIdOf(body))).rejects.toMatchObject({ code: 'KEYSTONE_BAD_SIGNATURE' });
  });
});
