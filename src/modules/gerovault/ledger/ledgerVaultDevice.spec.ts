// The Ledger calls of a vault key held on the device (GV-105), against a mocked device: the version
// check comes first and stops everything below the minimum, the exact paths are asked, a refusal is
// told apart from a lost device, and the script check compares the device's hashes with the record.
import { describe, expect, it, vi } from 'vitest';
import { MessageAddressFieldType, NativeScriptHashDisplayFormat, NativeScriptType } from '@cardano-foundation/ledgerjs-hw-app-cardano';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { Ed25519KeyHashHex } from '@cardano-sdk/crypto';
import {
  checkVaultScripts,
  exportVaultAccountKeys,
  ledgerNativeScript,
  ledgerVaultFailure,
  signVaultDigest,
  type LedgerVaultDevice,
} from './ledgerVaultDevice';
import { LedgerVaultError } from './ledgerVaultRules';

const H = 0x80000000;
const KEY = (n: number) => ({ publicKeyHex: n.toString(16).padStart(2, '0').repeat(32), chainCodeHex: 'cc'.repeat(32) });

function device(version = { major: 8, minor: 0, patch: 11 }, overrides: Partial<Record<keyof LedgerVaultDevice, unknown>> = {}) {
  return {
    getVersion: vi.fn(async () => ({ version: { ...version, flags: { isDebug: false } }, compatibility: {} })),
    getExtendedPublicKeys: vi.fn(async () => [KEY(1), KEY(2)]),
    signMessage: vi.fn(async () => ({ signatureHex: 'aa'.repeat(64), signingPublicKeyHex: 'bb'.repeat(32), addressFieldHex: 'cc'.repeat(28) })),
    deriveNativeScriptHash: vi.fn(async () => ({ scriptHashHex: 'dd'.repeat(28) })),
    ...overrides,
  };
}

async function codeOf(work: Promise<unknown>): Promise<string | undefined> {
  try {
    await work;
    return undefined;
  } catch (error) {
    return error instanceof LedgerVaultError ? error.code : 'OTHER';
  }
}

describe('the version check', () => {
  it('stops below 8.0.4: no other device call is made', async () => {
    const d = device({ major: 8, minor: 0, patch: 3 });
    const thrown = await exportVaultAccountKeys(d as unknown as LedgerVaultDevice).catch((e: unknown) => e);
    expect(thrown).toBeInstanceOf(LedgerVaultError);
    expect((thrown as LedgerVaultError).code).toBe('LEDGER_APP_OUTDATED');
    expect((thrown as LedgerVaultError).details).toEqual({ required: '8.0.4' });
    expect(await codeOf(signVaultDigest(d as unknown as LedgerVaultDevice, 0, 'ab'.repeat(32)))).toBe('LEDGER_APP_OUTDATED');
    expect(d.getExtendedPublicKeys).not.toHaveBeenCalled();
    expect(d.signMessage).not.toHaveBeenCalled();
  });

  it('reads a closed app as such', async () => {
    const d = device(undefined, { getVersion: vi.fn(async () => { throw Object.assign(new Error('CLA'), { statusCode: 0x6e01 }); }) });
    expect(await codeOf(exportVaultAccountKeys(d as unknown as LedgerVaultDevice))).toBe('LEDGER_APP_CLOSED');
  });
});

describe('exporting the account keys', () => {
  it('asks m/1852\'/1815\'/0\' and m/1854\'/1815\'/0\' in one request', async () => {
    const d = device();
    const keys = await exportVaultAccountKeys(d as unknown as LedgerVaultDevice);
    expect(d.getExtendedPublicKeys).toHaveBeenCalledWith({ paths: [[H + 1852, H + 1815, H], [H + 1854, H + 1815, H]] });
    expect(keys.cardanoAccountKey).toBe('01'.repeat(32) + 'cc'.repeat(32));
    expect(keys.multisigAccountKey).toBe('02'.repeat(32) + 'cc'.repeat(32));
  });

  it('refuses an answer with another number of keys or a malformed key', async () => {
    for (const answer of [[KEY(1)], [KEY(1), KEY(2), KEY(3)], [KEY(1), { publicKeyHex: 'zz', chainCodeHex: 'cc'.repeat(32) }]]) {
      const d = device(undefined, { getExtendedPublicKeys: vi.fn(async () => answer) });
      expect(await codeOf(exportVaultAccountKeys(d as unknown as LedgerVaultDevice))).toBe('LEDGER_WRONG_DEVICE');
    }
  });
});

describe('signing a digest', () => {
  it('signs the 32 bytes as given with the vault payment key, key hash as the address field, shown in hex', async () => {
    const d = device();
    await signVaultDigest(d as unknown as LedgerVaultDevice, 3, 'ab'.repeat(32));
    expect(d.signMessage).toHaveBeenCalledWith({
      messageHex: 'ab'.repeat(32),
      signingPath: [H + 1854, H + 1815, H, 0, 3],
      hashPayload: false,
      preferHexDisplay: true,
      addressFieldType: MessageAddressFieldType.KEY_HASH,
    });
  });

  it('signs with the DRep key at 3/index for a DRep key announcement', async () => {
    const d = device();
    await signVaultDigest(d as unknown as LedgerVaultDevice, 2, 'ab'.repeat(32), 'drep');
    expect(d.signMessage).toHaveBeenCalledWith(expect.objectContaining({ signingPath: [H + 1854, H + 1815, H, 3, 2], addressFieldType: MessageAddressFieldType.KEY_HASH }));
  });

  it('refuses anything that is not a 32-byte digest before the device is asked', async () => {
    const d = device();
    expect(await codeOf(signVaultDigest(d as unknown as LedgerVaultDevice, 0, 'ab'.repeat(33)))).toBe('LEDGER_BAD_SIGNATURE');
    expect(d.getVersion).not.toHaveBeenCalled();
  });
});

describe('device failures', () => {
  it('tells a refusal on the device (app 8 and app 7) from a closed app and a lost device', () => {
    expect(ledgerVaultFailure({ code: 0x6985 }).code).toBe('LEDGER_REJECTED');
    expect(ledgerVaultFailure({ code: 0x6e09 }).code).toBe('LEDGER_REJECTED');
    expect(ledgerVaultFailure({ statusCode: 0x6985 }).code).toBe('LEDGER_REJECTED');
    expect(ledgerVaultFailure({ statusCode: 0x6d00 }).code).toBe('LEDGER_APP_CLOSED');
    expect(ledgerVaultFailure(new Error('No device selected')).code).toBe('LEDGER_UNREACHABLE');
    const own = new LedgerVaultError('LEDGER_WRONG_DEVICE');
    expect(ledgerVaultFailure(own)).toBe(own);
  });
});

describe('the script check', () => {
  const own = Ed25519KeyHashHex('11'.repeat(28));
  const ownStake = Ed25519KeyHashHex('22'.repeat(28));
  const other = Ed25519KeyHashHex('33'.repeat(28));
  const sig = (keyHash: Ed25519KeyHashHex): Cardano.NativeScript => ({ __type: Cardano.ScriptType.Native, kind: Cardano.NativeScriptKind.RequireSignature, keyHash });
  const payment: Cardano.NativeScript = {
    __type: Cardano.ScriptType.Native,
    kind: Cardano.NativeScriptKind.RequireAnyOf,
    scripts: [
      { __type: Cardano.ScriptType.Native, kind: Cardano.NativeScriptKind.RequireNOf, required: 2, scripts: [sig(own), sig(other)] },
      {
        __type: Cardano.ScriptType.Native,
        kind: Cardano.NativeScriptKind.RequireAllOf,
        scripts: [sig(other), { __type: Cardano.ScriptType.Native, kind: Cardano.NativeScriptKind.RequireTimeAfter, slot: Cardano.Slot(1000) }],
      },
    ],
  };
  const stake: Cardano.NativeScript = { __type: Cardano.ScriptType.Native, kind: Cardano.NativeScriptKind.RequireAllOf, scripts: [sig(ownStake), sig(other)] };
  const record = {
    paymentScriptCbor: Serialization.NativeScript.fromCore(payment).toCbor(),
    stakeScriptCbor: Serialization.NativeScript.fromCore(stake).toCbor(),
    paymentScriptHash: Serialization.NativeScript.fromCore(payment).hash(),
    stakeScriptHash: Serialization.NativeScript.fromCore(stake).hash(),
    ownIndex: 2,
    ownKeyHashes: { payment: own, stake: ownStake },
  };

  it('sends each own key as the device\'s path and the others as hashes, time locks included', () => {
    const ownKeys = new Map([[own, [H + 1854, H + 1815, H, 0, 2]]]);
    expect(ledgerNativeScript(payment, ownKeys)).toEqual({
      type: NativeScriptType.ANY,
      params: {
        scripts: [
          {
            type: NativeScriptType.N_OF_K,
            params: {
              requiredCount: 2,
              scripts: [
                { type: NativeScriptType.PUBKEY_DEVICE_OWNED, params: { path: [H + 1854, H + 1815, H, 0, 2] } },
                { type: NativeScriptType.PUBKEY_THIRD_PARTY, params: { keyHashHex: other } },
              ],
            },
          },
          {
            type: NativeScriptType.ALL,
            params: { scripts: [{ type: NativeScriptType.PUBKEY_THIRD_PARTY, params: { keyHashHex: other } }, { type: NativeScriptType.INVALID_BEFORE, params: { slot: 1000n } }] },
          },
        ],
      },
    });
  });

  it('passes when the device computes the record\'s hashes', async () => {
    const hashes = [record.paymentScriptHash, record.stakeScriptHash];
    const derive = vi.fn(async (_request: unknown) => ({ scriptHashHex: hashes.shift() }));
    const d = device(undefined, { deriveNativeScriptHash: derive });
    const seen: string[] = [];
    await checkVaultScripts(d as unknown as LedgerVaultDevice, record, role => seen.push(role));
    expect(seen).toEqual(['payment', 'stake']);
    expect(derive.mock.calls[1][0]).toMatchObject({
      displayFormat: NativeScriptHashDisplayFormat.POLICY_ID,
      script: { type: NativeScriptType.ALL, params: { scripts: [{ type: NativeScriptType.PUBKEY_DEVICE_OWNED, params: { path: [H + 1854, H + 1815, H, 2, 2] } }, expect.anything()] } },
    });
  });

  it('names the script the device disagrees on', async () => {
    const hashes = [record.paymentScriptHash, 'ee'.repeat(28)];
    const d = device(undefined, { deriveNativeScriptHash: vi.fn(async () => ({ scriptHashHex: hashes.shift() })) });
    const thrown = await checkVaultScripts(d as unknown as LedgerVaultDevice, record).catch((e: unknown) => e);
    expect(thrown).toBeInstanceOf(LedgerVaultError);
    expect(thrown).toMatchObject({ code: 'LEDGER_SCRIPT_MISMATCH', details: { role: 'stake' } });
  });

  it('refuses a script that holds none of this wallet\'s keys before the device is asked', async () => {
    const theirs: Cardano.NativeScript = { __type: Cardano.ScriptType.Native, kind: Cardano.NativeScriptKind.RequireAllOf, scripts: [sig(other)] };
    const derive = vi.fn(async () => ({ scriptHashHex: record.paymentScriptHash }));
    const d = device(undefined, { deriveNativeScriptHash: derive });
    const foreign = { ...record, stakeScriptCbor: Serialization.NativeScript.fromCore(theirs).toCbor(), stakeScriptHash: Serialization.NativeScript.fromCore(theirs).hash() };
    const thrown = await checkVaultScripts(d as unknown as LedgerVaultDevice, foreign).catch((e: unknown) => e);
    expect(thrown).toMatchObject({ code: 'LEDGER_SCRIPT_MISMATCH', details: { role: 'stake' } });
    // The payment script was asked; the stake script never reached the device.
    expect(derive).toHaveBeenCalledTimes(1);
  });
});
