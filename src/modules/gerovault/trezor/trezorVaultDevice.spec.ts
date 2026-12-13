// The Trezor calls of a vault key (GV-107), against a fake device from test entropy: the firmware is
// checked before anything else is asked, both account keys come in one bundled request, and the
// device's CIP-8 answer becomes an attestation that verifies against the participant's credential
// with the Ledger's own rebuild (`ledgerAttestationOf`), so the worker needs nothing new to check it.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { deriveRoleKeys, deriveVaultPublicKeys, multisigAccountPublicKey, vaultKeyHashes, verifyAttestation, type AttestedDigest } from '@/shared/gerovault';
import { ledgerAttestationOf } from '@/modules/gerovault/ledger/ledgerVaultRules';
import { fakeTrezor, type FakeTrezor } from './__fixtures__/fakeTrezor';
import { assertVaultFirmware, exportVaultAccountKeys, signVaultDigest } from './trezorVaultDevice';
import { TrezorVaultError, trezorFirmwareMeetsVaultMinimum, trezorSignedDigest, trezorVaultFailure } from './trezorVaultRules';

const H = 0x80000000;
let device: FakeTrezor;

beforeAll(async () => {
  device = await fakeTrezor(3);
});

beforeEach(() => {
  device.calls.length = 0;
  device.version = { major: 2, minor: 13, patch: 1 };
  device.cardano = true;
  device.failNext = null;
});

async function codeOf(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  }
}

describe('the firmware', () => {
  it('needs 2.9.1 or later: message signing came then', () => {
    expect(trezorFirmwareMeetsVaultMinimum({ major: 2, minor: 9, patch: 1 })).toBe(true);
    expect(trezorFirmwareMeetsVaultMinimum({ major: 2, minor: 13, patch: 0 })).toBe(true);
    expect(trezorFirmwareMeetsVaultMinimum({ major: 3, minor: 0, patch: 0 })).toBe(true);
    expect(trezorFirmwareMeetsVaultMinimum({ major: 2, minor: 9, patch: 0 })).toBe(false);
    expect(trezorFirmwareMeetsVaultMinimum({ major: 2, minor: 8, patch: 10 })).toBe(false);
    expect(trezorFirmwareMeetsVaultMinimum({ major: 2 })).toBe(false);
    expect(trezorFirmwareMeetsVaultMinimum(null)).toBe(false);
  });

  it('is checked before anything else is asked of the device', async () => {
    device.version = { major: 2, minor: 9, patch: 0 };
    const error = await exportVaultAccountKeys(device).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TrezorVaultError);
    expect(error).toMatchObject({ code: 'TREZOR_FIRMWARE_OUTDATED', details: { required: '2.9.1' } });
    expect(await codeOf(signVaultDigest(device, 0, 'ab'.repeat(32)))).toBe('TREZOR_FIRMWARE_OUTDATED');
    expect(device.calls).toEqual(['getFeatures', 'getFeatures']);
  });

  it('refuses a device without Cardano (the Model One)', async () => {
    device.version = { major: 1, minor: 12, patch: 1 };
    expect(await codeOf(assertVaultFirmware(device))).toBe('TREZOR_NO_CARDANO');
    device.version = { major: 2, minor: 13, patch: 1 };
    device.cardano = false;
    expect(await codeOf(assertVaultFirmware(device))).toBe('TREZOR_NO_CARDANO');
  });
});

describe('the account keys', () => {
  it('come in one bundled request, each for the exact path asked', async () => {
    const asked: unknown[] = [];
    const keys = await exportVaultAccountKeys({ ...device, cardanoGetPublicKey: async (params) => { asked.push(params); return device.cardanoGetPublicKey(params); } });
    expect(keys).toMatchObject({ cardanoAccountKey: device.cardanoAccountKey, multisigAccountKey: device.multisigAccountKey, version: { major: 2, minor: 13, patch: 1 } });
    expect(asked).toEqual([{ bundle: [
      { path: [H + 1852, H + 1815, H], showOnTrezor: false, derivationType: 2 },
      { path: [H + 1854, H + 1815, H], showOnTrezor: false, derivationType: 2 },
    ] }]);
  });

  it('refuse an answer of another shape', async () => {
    const short = { ...device, cardanoGetPublicKey: async () => ({ success: true as const, payload: [{ xpub: device.cardanoAccountKey }] }) };
    expect(await codeOf(exportVaultAccountKeys(short))).toBe('TREZOR_WRONG_DEVICE');
    const garbled = { ...device, cardanoGetPublicKey: async () => ({ success: true as const, payload: [{ xpub: 'zz' }, { xpub: 'zz' }] }) };
    expect(await codeOf(exportVaultAccountKeys(garbled))).toBe('TREZOR_WRONG_DEVICE');
  });
});

describe('an attestation', () => {
  it('is the device\'s CIP-8 signature at the vault payment key, which verifies against the participant\'s credential', async () => {
    const asked: unknown[] = [];
    const digest = '7c'.repeat(32);
    const signed = await signVaultDigest({ ...device, cardanoSignMessage: async (params) => { asked.push(params); return device.cardanoSignMessage(params); } }, 4, digest);
    expect(asked).toEqual([{ path: [H + 1854, H + 1815, H, 0, 4], payload: digest, preferHexDisplay: true, derivationType: 2 }]);

    const keys = await deriveVaultPublicKeys(await deriveRoleKeys(multisigAccountPublicKey(device.multisigAccountKey)), 4);
    const credential = (await vaultKeyHashes(keys)).payment;
    const subject: AttestedDigest = { kind: 'invite', digest, network: 'preprod' };
    expect(await verifyAttestation(ledgerAttestationOf(signed, subject), credential, subject)).toEqual({ ok: true });
    // Signed at another index: a valid signature, but not this participant's key.
    const other = await signVaultDigest(device, 5, digest);
    expect(await verifyAttestation(ledgerAttestationOf(other, subject), credential, subject)).toMatchObject({ ok: false, code: 'WRONG_KEY' });
  });

  it('refuses an answer that is not the device\'s CIP-8 form, and a digest that is not 32 bytes', async () => {
    expect(trezorSignedDigest({ signature: 'ab'.repeat(64), pubKey: 'cd'.repeat(32), headers: { protected: { address: '00e1'.repeat(14) } } })).not.toBeNull();
    // An address header that is a whole address, not a key hash: refused.
    expect(trezorSignedDigest({ signature: 'ab'.repeat(64), pubKey: 'cd'.repeat(32), headers: { protected: { address: '60' + 'e1'.repeat(28) } } })).toBeNull();
    expect(trezorSignedDigest({ signature: 'ab', pubKey: 'cd'.repeat(32), headers: { protected: { address: 'e1'.repeat(28) } } })).toBeNull();
    expect(trezorSignedDigest(null)).toBeNull();
    expect(await codeOf(signVaultDigest(device, 0, 'short'))).toBe('TREZOR_BAD_SIGNATURE');
  });
});

describe('a failed call', () => {
  it.each([
    ['Failure_ActionCancelled', 'TREZOR_REJECTED'],
    ['Failure_PinCancelled', 'TREZOR_REJECTED'],
    ['Method_Cancel', 'TREZOR_REJECTED'],
    ['Method_Interrupted', 'TREZOR_REJECTED'],
    // Reached and refused: never "could not reach".
    ['Failure_DataError', 'TREZOR_REFUSED'],
    ['Failure_ProcessError', 'TREZOR_REFUSED'],
    ['Failure_PinInvalid', 'TREZOR_REFUSED'],
    ['Method_InvalidParameter', 'TREZOR_REFUSED'],
    // The session's passphrase is not the wallet's.
    ['Device_InvalidState', 'TREZOR_WRONG_DEVICE'],
    ['Device_Disconnected', 'TREZOR_UNREACHABLE'],
    ['Transport_Missing', 'TREZOR_UNREACHABLE'],
  ])('%s is %s', async (connectCode, code) => {
    expect(trezorVaultFailure({ code: connectCode }).code).toBe(code);
    device.failNext = connectCode;
    expect(await codeOf(signVaultDigest(device, 0, 'ab'.repeat(32)))).toBe(code);
  });

  it('keeps its own code once it is one', () => {
    const error = new TrezorVaultError('TREZOR_WRONG_DEVICE');
    expect(trezorVaultFailure(error)).toBe(error);
    expect(trezorVaultFailure(new Error('x')).code).toBe('TREZOR_UNREACHABLE');
  });
});
