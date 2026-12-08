// The page's side of a Ledger-held vault key (GV-105): it learns its id from the worker, signs only
// well-formed requests, shows what the device shows while it waits, relays the answer once, and
// refuses keys from a Ledger that does not hold the wallet. The DRep key signs only a DRep key
// announcement (GV-109), at `3/index`, with its own line and the unusual-path note on the sheet.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { fakeLedger, type FakeLedger } from './__fixtures__/fakeLedger';
import { assertOwnLedger, createLedgerAttester, exportOwnLedgerKeys, ledgerPrompt, signOnLedger, type PagePort } from './ledgerAttester';
import { LedgerVaultError } from './ledgerVaultRules';

let device: FakeLedger;
let other: FakeLedger;
beforeAll(async () => {
  device = await fakeLedger(1);
  other = await fakeLedger(2);
});

function fakePort() {
  const onMessage: ((m: unknown) => void)[] = [];
  const onDisconnect: (() => void)[] = [];
  const posted: unknown[] = [];
  const port: PagePort = {
    postMessage: m => { posted.push(m); },
    onMessage: { addListener: l => { onMessage.push(l); } },
    onDisconnect: { addListener: l => { onDisconnect.push(l); } },
  };
  return { port, posted, send: (m: unknown) => onMessage.forEach(l => l(m)), close: () => onDisconnect.forEach(l => l()) };
}

const ID = '0b'.repeat(16);
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe('the page attester', () => {
  it('takes its id from the worker\'s hello and connects once', async () => {
    const p = fakePort();
    const connect = vi.fn(() => p.port);
    const a = createLedgerAttester({ connect, sign: vi.fn() });
    const id = a.id();
    p.send({ type: 'hello', attesterId: ID });
    await expect(id).resolves.toBe(ID);
    await expect(a.id()).resolves.toBe(ID);
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it('signs a request, shows the path and digest meanwhile, and answers once', async () => {
    const p = fakePort();
    let seen: unknown = null;
    const sign = vi.fn(async (index: number, digest: string) => {
      seen = { ...ledgerPrompt.current };
      return device.signMessage({ messageHex: digest, signingPath: [0x80000000 + 1854, 0x80000000 + 1815, 0x80000000, 0, index] });
    });
    const a = createLedgerAttester({ connect: () => p.port, sign: request => signOnLedger(request, sign) });
    const id = a.id();
    p.send({ type: 'hello', attesterId: ID });
    await id;
    p.send({ type: 'attest', reqId: 7, index: 2, kind: 'invite', digest: 'ef'.repeat(32), network: 'preprod' });
    await flush();
    await flush();
    expect(sign).toHaveBeenCalledWith(2, 'ef'.repeat(32), 'payment');
    expect(seen).toEqual({ step: 'attest', kind: 'invite', signer: 'payment', index: 2, path: "m/1854'/1815'/0'/0/2", digest: 'ef'.repeat(32) });
    expect(ledgerPrompt.current).toBeNull();
    expect(p.posted).toEqual([{ type: 'result', reqId: 7, ok: true, signed: expect.objectContaining({ addressFieldHex: expect.any(String) }) }]);
  });

  it('answers a device failure with its code, and ignores malformed requests', async () => {
    const p = fakePort();
    const sign = vi.fn(async () => { throw Object.assign(new Error('denied'), { statusCode: 0x6985 }); });
    const a = createLedgerAttester({ connect: () => p.port, sign });
    const id = a.id();
    p.send({ type: 'hello', attesterId: ID });
    await id;
    p.send({ type: 'attest', reqId: 1, index: -1, kind: 'invite', digest: 'ef'.repeat(32), network: 'preprod' });
    p.send({ type: 'attest', reqId: 2, index: 0, kind: 'invite', digest: 'short', network: 'preprod' });
    p.send({ type: 'attest', reqId: 3, index: 0, kind: 'nonsense', digest: 'ef'.repeat(32), network: 'preprod' });
    p.send({ type: 'attest', reqId: 5, index: 0, kind: 'binding', digest: 'ef'.repeat(32), network: 'testnet' });
    p.send({ type: 'attest', reqId: 4, index: 0, kind: 'binding', digest: 'ef'.repeat(32), network: 'preprod' });
    await flush();
    await flush();
    expect(sign).toHaveBeenCalledTimes(1);
    expect(p.posted).toEqual([{ type: 'result', reqId: 4, ok: false, code: 'LEDGER_REJECTED' }]);
  });

  it('signs the possession proof of a DRep key announcement with the DRep key, and nothing else with it', async () => {
    const p = fakePort();
    const seen: unknown[] = [];
    const sign = vi.fn(async (index: number, digest: string) => {
      seen.push({ ...ledgerPrompt.current });
      return device.signMessage({ messageHex: digest, signingPath: [0x80000000 + 1854, 0x80000000 + 1815, 0x80000000, 3, index] });
    });
    const a = createLedgerAttester({ connect: () => p.port, sign: request => signOnLedger(request, sign) });
    const id = a.id();
    p.send({ type: 'hello', attesterId: ID });
    await id;
    p.send({ type: 'attest', reqId: 1, index: 0, kind: 'invite', digest: 'ef'.repeat(32), network: 'preprod', signer: 'drep' });
    p.send({ type: 'attest', reqId: 2, index: 0, kind: 'drepKey', digest: 'ef'.repeat(32), network: 'preprod', signer: 'stake' });
    p.send({ type: 'attest', reqId: 3, index: 2, kind: 'drepKey', digest: 'ef'.repeat(32), network: 'preprod', signer: 'drep' });
    await flush();
    await flush();
    expect(sign.mock.calls).toEqual([[2, 'ef'.repeat(32), 'drep']]);
    expect(seen).toEqual([{ step: 'attest', kind: 'drepKey', signer: 'drep', index: 2, path: "m/1854'/1815'/0'/3/2", digest: 'ef'.repeat(32) }]);
    // The two other requests are refused at once, without the device, so the worker does not wait.
    expect(p.posted).toEqual([
      { type: 'result', reqId: 1, ok: false, code: 'LEDGER_UNSIGNABLE' },
      { type: 'result', reqId: 2, ok: false, code: 'LEDGER_UNSIGNABLE' },
      { type: 'result', reqId: 3, ok: true, signed: expect.objectContaining({ addressFieldHex: expect.any(String) }) },
    ]);
  });

  it('answers a request whose path cannot be written with a failure, and still answers the next one', async () => {
    const p = fakePort();
    const sign = vi.fn(async (index: number, digest: string) => device.signMessage({ messageHex: digest, signingPath: [0x80000000 + 1854, 0x80000000 + 1815, 0x80000000, 0, index] }));
    // The Ledger's device step (`signOnLedger`) writes the path for the prompt before it asks the device.
    const a = createLedgerAttester({ connect: () => p.port, sign: request => signOnLedger(request, sign) });
    const id = a.id();
    p.send({ type: 'hello', attesterId: ID });
    await id;
    // An index past the unhardened range: no path for the prompt, nothing asked of the device.
    p.send({ type: 'attest', reqId: 1, index: 2 ** 31, kind: 'invite', digest: 'ef'.repeat(32), network: 'preprod' });
    p.send({ type: 'attest', reqId: 2, index: 0, kind: 'invite', digest: 'ef'.repeat(32), network: 'preprod' });
    await vi.waitFor(() => expect(p.posted).toHaveLength(2));
    expect(p.posted[0]).toMatchObject({ type: 'result', reqId: 1, ok: false });
    expect(p.posted[1]).toMatchObject({ type: 'result', reqId: 2, ok: true });
    expect(sign).toHaveBeenCalledTimes(1);
    expect(ledgerPrompt.current).toBeNull();
  });

  it('reconnects after the worker went away', async () => {
    const first = fakePort();
    const second = fakePort();
    const ports = [first, second];
    const a = createLedgerAttester({ connect: () => ports.shift()!.port, sign: vi.fn() });
    const id = a.id();
    first.close();
    await expect(id).rejects.toBeInstanceOf(LedgerVaultError);
    const again = a.id();
    second.send({ type: 'hello', attesterId: ID });
    await expect(again).resolves.toBe(ID);
  });
});

describe('the wallet\'s own Ledger', () => {
  it('takes keys from the device that holds the wallet', async () => {
    const keys = { cardanoAccountKey: device.cardanoAccountKey, multisigAccountKey: device.multisigAccountKey, version: { major: 8, minor: 0, patch: 11 } };
    await expect(exportOwnLedgerKeys({ publicKey: device.walletPublicKey }, async () => keys)).resolves.toBe(keys);
    expect(ledgerPrompt.current).toBeNull();
  });

  it('refuses another Ledger, and the two keys answered the other way round', () => {
    expect(() => assertOwnLedger({ publicKey: device.walletPublicKey }, { cardanoAccountKey: other.cardanoAccountKey })).toThrow(LedgerVaultError);
    expect(() => assertOwnLedger({ publicKey: device.walletPublicKey }, { cardanoAccountKey: device.multisigAccountKey })).toThrow(LedgerVaultError);
  });
});
