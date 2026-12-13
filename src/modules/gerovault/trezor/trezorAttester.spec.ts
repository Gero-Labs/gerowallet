// The page's side of a Trezor-held vault key (GV-107): the shared attestation port with the Trezor's
// device step (the sheet shows the path and the digest while the device waits, the answer goes back
// in the Ledger's form), its own failure codes, and keys refused from a Trezor that does not hold
// the wallet.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { PagePort } from '@/modules/gerovault/ledger/ledgerAttester';
import { fakeTrezor, type FakeTrezor } from './__fixtures__/fakeTrezor';
import { assertOwnTrezor, createTrezorAttester, exportOwnTrezorKeys, signOnTrezor, trezorPrompt } from './trezorAttester';
import { signVaultDigest } from './trezorVaultDevice';
import { TrezorVaultError } from './trezorVaultRules';

let device: FakeTrezor;
let other: FakeTrezor;
beforeAll(async () => {
  device = await fakeTrezor(1);
  other = await fakeTrezor(2);
});

function fakePort() {
  const onMessage: ((m: unknown) => void)[] = [];
  const posted: unknown[] = [];
  const port: PagePort = {
    postMessage: m => { posted.push(m); },
    onMessage: { addListener: l => { onMessage.push(l); } },
    onDisconnect: { addListener: () => undefined },
  };
  return { port, posted, send: (m: unknown) => onMessage.forEach(l => l(m)) };
}

const ID = '0c'.repeat(16);
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const request = { type: 'attest' as const, reqId: 5, index: 2, kind: 'invite' as const, digest: 'ef'.repeat(32), network: 'preprod' as const };

describe('the Trezor attester', () => {
  it('signs what the worker asks through the device, showing the path and the digest meanwhile', async () => {
    const p = fakePort();
    let seen: unknown = null;
    const sign = vi.fn(async (index: number, digest: string) => {
      seen = { ...trezorPrompt.current };
      return signVaultDigest(device, index, digest);
    });
    const a = createTrezorAttester({ connect: () => p.port, sign: r => signOnTrezor(r, sign) });
    const id = a.id();
    p.send({ type: 'hello', attesterId: ID });
    await id;
    p.send(request);
    await flush();
    await flush();
    expect(sign).toHaveBeenCalledWith(2, 'ef'.repeat(32));
    expect(seen).toEqual({ step: 'attest', kind: 'invite', path: "m/1854'/1815'/0'/0/2", digest: 'ef'.repeat(32) });
    expect(trezorPrompt.current).toBeNull();
    expect(p.posted).toEqual([expect.objectContaining({ type: 'result', reqId: 5, ok: true, signed: expect.objectContaining({ signatureHex: expect.stringMatching(/^[0-9a-f]{128}$/) }) })]);
  });

  it('refuses a request for another key (a DRep key proof) before the device is asked', async () => {
    const p = fakePort();
    const sign = vi.fn(async (index: number, digest: string) => signVaultDigest(device, index, digest));
    const a = createTrezorAttester({ connect: () => p.port, sign: r => signOnTrezor(r, sign) });
    const id = a.id();
    p.send({ type: 'hello', attesterId: ID });
    await id;
    p.send({ ...request, kind: 'drepKey', signer: 'drep' });
    await flush();
    await flush();
    expect(sign).not.toHaveBeenCalled();
    expect(trezorPrompt.current).toBeNull();
    expect(p.posted).toEqual([{ type: 'result', reqId: 5, ok: false, code: 'TREZOR_GOVERNANCE' }]);
  });

  it('answers a failure with the Trezor\'s own code', async () => {
    const p = fakePort();
    const a = createTrezorAttester({ connect: () => p.port, sign: async () => { throw { code: 'Failure_ActionCancelled' }; } });
    const id = a.id();
    p.send({ type: 'hello', attesterId: ID });
    await id;
    p.send(request);
    await flush();
    await flush();
    expect(p.posted).toEqual([{ type: 'result', reqId: 5, ok: false, code: 'TREZOR_REJECTED' }]);
  });
});

describe('the wallet\'s own Trezor', () => {
  it('gives the two account keys, after showing the export step', async () => {
    let seen: unknown = null;
    const keys = await exportOwnTrezorKeys({ publicKey: device.walletPublicKey }, async () => {
      seen = trezorPrompt.current;
      return { cardanoAccountKey: device.cardanoAccountKey, multisigAccountKey: device.multisigAccountKey, version: { major: 2, minor: 13, patch: 1 } };
    });
    expect(seen).toEqual({ step: 'export' });
    expect(keys.multisigAccountKey).toBe(device.multisigAccountKey);
  });

  it('refuses keys from a Trezor that does not hold the wallet (another seed, another passphrase)', async () => {
    expect(() => assertOwnTrezor({ publicKey: device.walletPublicKey }, { cardanoAccountKey: other.cardanoAccountKey })).toThrow(TrezorVaultError);
    const thrown = await exportOwnTrezorKeys({ publicKey: device.walletPublicKey }, async () => ({ cardanoAccountKey: other.cardanoAccountKey, multisigAccountKey: other.multisigAccountKey, version: { major: 2, minor: 13, patch: 1 } })).catch((e: unknown) => e);
    expect(thrown).toMatchObject({ code: 'TREZOR_WRONG_DEVICE' });
    expect(trezorPrompt.current).toBeNull();
  });
});
