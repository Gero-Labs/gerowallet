import { beforeEach, describe, expect, it, vi } from 'vitest';

// bitcoinjs-lib checks buffers against Node's Buffer (see bitcoinSigner.spec.ts)
vi.mock('vite-plugin-node-polyfills/shims/buffer', async () => {
  const { createRequire: requireFrom } = await import('node:module');
  const { Buffer } = requireFrom(import.meta.url)('node:buffer');
  return { default: Buffer, Buffer };
});
import * as bitcoin from 'bitcoinjs-lib';
import { deriveBitcoinAccountXpub, deriveBitcoinAddress } from '@/chains/bitcoin/bitcoinKeyManager';
import { signPsbtWithMnemonic } from '@/chains/bitcoin/bitcoinSigner';
import { addressAnnouncer, planWcBitcoinRequest, type WcBitcoinDeps, type WcBitcoinPlan } from './wcBitcoin';

// BIP-39 test phrase, never used to hold funds.
const PHRASE = `${'abandon '.repeat(11)}about`;
const network = bitcoin.networks.testnet;
const xpub = deriveBitcoinAccountXpub(PHRASE, 'Testnet', 'segwit');
const own = [0, 1].map((i) => deriveBitcoinAddress(xpub, 'Testnet', 'segwit', 0, i));
const OTHER = 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx';

function psbtOf(addresses: string[], value = 10_000) {
  const psbt = new bitcoin.Psbt({ network });
  addresses.forEach((address, i) => psbt.addInput({
    hash: Buffer.alloc(32, i + 1), index: 0, witnessUtxo: { script: bitcoin.address.toOutputScript(address, network), value: 10_000 },
  }));
  return psbt.addOutput({ address: OTHER, value: addresses.length * value - 500 });
}
const signedHex = (base64: string, indices: number[]) =>
  signPsbtWithMnemonic(bitcoin.Psbt.fromBase64(base64, { network }), { mnemonic: PHRASE, passphrase: '' }, 'Testnet', 'segwit', 0, indices).toHex();

const list = [{ address: own[0], publicKey: '02', path: 'm', intention: 'payment' as const }];
let deps: WcBitcoinDeps;
beforeEach(() => {
  deps = {
    baseAddress: own[0], addressType: 'segwit', network: 'Testnet', hardware: false,
    isOwn: (address) => own.includes(address),
    underMaintenance: async () => false,
    addresses: vi.fn(async () => list),
    preparePayment: vi.fn(async () => psbtOf([own[0]]).toHex()),
    broadcast: vi.fn(async (txHex: string) => bitcoin.Transaction.fromHex(txHex).getId()),
  };
});
const plan = (method: string, params: unknown) => planWcBitcoinRequest(method, params, deps);
async function approval(method: string, params: unknown) {
  const result = await plan(method, params);
  if (result.kind !== 'approve') throw new Error(`not an approval: ${JSON.stringify(result)}`);
  return result as Extract<WcBitcoinPlan, { kind: 'approve' }>;
}

describe('getAccountAddresses', () => {
  it('answers the list', async () => {
    expect(await plan('getAccountAddresses', { account: own[0] })).toEqual({ kind: 'answer', result: list });
    expect(await plan('getAccountAddresses', { account: own[0], intentions: ['payment', 'ordinal'] })).toEqual({ kind: 'answer', result: list });
    expect(await plan('getAccountAddresses', { account: own[0], intentions: ['ordinal'] })).toEqual({ kind: 'answer', result: [] });
  });

  it('refuses an account that is not the wallet\'s, for every method', async () => {
    for (const method of ['getAccountAddresses', 'signPsbt', 'signMessage', 'sendTransfer']) {
      expect(await plan(method, { account: OTHER, message: 'x', psbt: psbtOf([own[0]]).toBase64(), recipientAddress: OTHER, amount: '1' }))
        .toMatchObject({ kind: 'error', code: 4100 });
    }
  });

  it('has no plan for a method it does not know', async () => {
    expect(await plan('stealCoins', {})).toMatchObject({ kind: 'error', code: 4200 });
  });
});

describe('signPsbt', () => {
  it('asks for the listed inputs only and answers a base64 PSBT', async () => {
    const psbt = psbtOf(own).toBase64();
    const signInputs = [{ address: own[1], index: 1, sighashTypes: [1] }];
    const { portMethod, payload, finish } = await approval('signPsbt', { account: own[0], psbt, signInputs });
    expect(portMethod).toBe('btcSignPsbt');
    expect(payload).toEqual({ psbtHex: bitcoin.Psbt.fromBase64(psbt).toHex(), options: { autoFinalized: false, toSignInputs: signInputs }, broadcast: false });
    const answer = await finish(signedHex(psbt, [1])) as { psbt: string };
    expect(Object.keys(answer)).toEqual(['psbt']);
    const signed = bitcoin.Psbt.fromBase64(answer.psbt, { network });
    expect(signed.data.inputs.map((input) => input.partialSig?.length ?? 0)).toEqual([0, 1]);
    expect(deps.broadcast).not.toHaveBeenCalled();
  });

  it('gives away no signature the dApp did not ask for, when a device signs every own input', async () => {
    const psbt = psbtOf(own).toBase64();
    const { finish } = await approval('signPsbt', { psbt, signInputs: [{ index: 0 }] });
    const { psbt: answer } = await finish(signedHex(psbt, [0, 1])) as { psbt: string };
    expect(bitcoin.Psbt.fromBase64(answer).data.inputs.map((input) => input.partialSig?.length ?? 0)).toEqual([1, 0]);
  });

  it('means every own input by a missing or empty list', async () => {
    const psbt = psbtOf(own).toBase64();
    for (const signInputs of [undefined, []]) {
      expect((await approval('signPsbt', { psbt, signInputs })).payload['options']).toEqual({ autoFinalized: false });
    }
  });

  it('broadcasts only when asked, and answers the id', async () => {
    const psbt = psbtOf(own).toBase64();
    const { payload, finish } = await approval('signPsbt', { psbt, broadcast: true });
    expect(payload['broadcast']).toBe(true);
    const answer = await finish(signedHex(psbt, [0, 1])) as { psbt: string; txid: string };
    expect(answer.txid).toBe(bitcoin.Transaction.fromHex(vi.mocked(deps.broadcast).mock.calls[0][0]).getId());
    // A dApp's own transaction is not recorded for Speed up: Gero does not know what may change in it
    expect(deps.broadcast).toHaveBeenCalledExactlyOnceWith(expect.any(String));
    expect(answer.psbt).toBeTruthy();
  });

  it('does not offer to send a transaction that others still have to sign', async () => {
    expect(await plan('signPsbt', { psbt: psbtOf([own[0], OTHER]).toBase64(), broadcast: true })).toMatchObject({ kind: 'error' });
    expect(await plan('signPsbt', { psbt: psbtOf(own).toBase64(), signInputs: [{ index: 0 }], broadcast: true })).toMatchObject({ kind: 'error' });
  });

  it('refuses another transaction than the one it asked to sign', async () => {
    const { finish } = await approval('signPsbt', { psbt: psbtOf([own[0]]).toBase64(), broadcast: true });
    await expect(finish(signedHex(psbtOf([own[0]], 9_000).toBase64(), [0]))).rejects.toThrow();
    expect(deps.broadcast).not.toHaveBeenCalled();
  });

  it('refuses to sign for an input that is not there or not the wallet\'s', async () => {
    const psbt = psbtOf([own[0], OTHER]).toBase64();
    for (const index of [1, 2, -1, '0', undefined]) {
      expect(await plan('signPsbt', { psbt, signInputs: [{ index }] })).toMatchObject({ kind: 'error' });
    }
    expect(await plan('signPsbt', { psbt: psbtOf([OTHER]).toBase64() })).toMatchObject({ kind: 'error' });
  });

  it('refuses what is not a PSBT before asking', async () => {
    for (const psbt of [undefined, 7, '', 'nonsense']) expect(await plan('signPsbt', { psbt })).toMatchObject({ kind: 'error' });
    expect(await plan('signPsbt', { psbt: psbtOf(own).toBase64(), signInputs: 'all' })).toMatchObject({ kind: 'error' });
    expect(await plan('signPsbt', null)).toMatchObject({ kind: 'error' });
  });
});

describe('signMessage', () => {
  it('signs with the address named, in the scheme named, and answers hex', async () => {
    const { portMethod, payload, finish } = await approval('signMessage', { account: own[0], address: own[1], message: 'hi', protocol: 'bip322' });
    expect(portMethod).toBe('btcSignMessage');
    expect(payload).toEqual({ message: 'hi', type: 'bip322-simple', address: own[1] });
    expect(await finish(Buffer.from('signature').toString('base64'))).toEqual({ address: own[1], signature: Buffer.from('signature').toString('hex') });
  });

  it('defaults to ECDSA and the account', async () => {
    expect((await approval('signMessage', { account: own[1], message: 'hi' })).payload).toEqual({ message: 'hi', type: 'ecdsa', address: own[1] });
    expect((await approval('signMessage', { message: 'hi' })).payload).toMatchObject({ address: own[0] });
  });

  it('refuses an address, scheme or message it cannot sign for', async () => {
    expect(await plan('signMessage', { address: OTHER, message: 'hi' })).toMatchObject({ kind: 'error', code: 4100 });
    expect(await plan('signMessage', { message: 'hi', protocol: 'schnorr' })).toMatchObject({ kind: 'error' });
    expect(await plan('signMessage', {})).toMatchObject({ kind: 'error' });
    deps.addressType = 'legacy';
    expect(await plan('signMessage', { message: 'hi', protocol: 'bip322' })).toMatchObject({ kind: 'error' });
  });

  it('says that hardware wallets cannot, without asking the user', async () => {
    deps.hardware = true;
    expect(await plan('signMessage', { message: 'hi' })).toMatchObject({ kind: 'error', code: 4200 });
  });
});

describe('sendTransfer', () => {
  it('builds the payment itself, sends it after approval and keeps it for Speed up', async () => {
    const { portMethod, payload, finish } = await approval('sendTransfer', { account: own[0], recipientAddress: OTHER, amount: '9500', changeAddress: OTHER });
    expect(deps.preparePayment).toHaveBeenCalledExactlyOnceWith(OTHER, '9500');
    const psbtHex = psbtOf([own[0]]).toHex();
    expect(portMethod).toBe('btcSignPsbt');
    expect(payload).toEqual({ psbtHex, options: { autoFinalized: false }, broadcast: true, payment: true });
    const { txid } = await finish(signedHex(psbtOf([own[0]]).toBase64(), [0])) as { txid: string };
    expect(txid).toMatch(/^[\da-f]{64}$/);
    expect(deps.broadcast).toHaveBeenCalledExactlyOnceWith(expect.any(String), psbtHex);
  });

  it('refuses a memo rather than send without it', async () => {
    expect(await plan('sendTransfer', { recipientAddress: OTHER, amount: '9500', memo: '00' })).toMatchObject({ kind: 'error' });
    expect(deps.preparePayment).not.toHaveBeenCalled();
  });

  it('tells the dApp nothing of why the wallet could not build it', async () => {
    vi.mocked(deps.preparePayment).mockRejectedValue(new Error('Insufficient funds: have 1234'));
    const refused = await plan('sendTransfer', { recipientAddress: OTHER, amount: '9500' });
    expect(refused).toMatchObject({ kind: 'error' });
    expect(JSON.stringify(refused)).not.toContain('1234');
  });

  it('refuses an amount or recipient it cannot read', async () => {
    for (const amount of [undefined, '0', '-1', '1.5', '0x10', {}]) expect(await plan('sendTransfer', { recipientAddress: OTHER, amount })).toMatchObject({ kind: 'error' });
    expect(await plan('sendTransfer', { recipientAddress: 7, amount: '1000' })).toMatchObject({ kind: 'error' });
    expect(deps.preparePayment).not.toHaveBeenCalled();
  });
});

describe('addressAnnouncer', () => {
  it('tells a session once per change of the coins', async () => {
    const emit = vi.fn(async () => undefined);
    const announcer = addressAnnouncer(emit);
    await announcer.announce(['a'], list, ['tx:0']);
    await announcer.announce(['a', 'b'], list, ['tx:0']);
    expect(emit.mock.calls).toEqual([['a', list], ['b', list]]);
    await announcer.announce(['a'], list, ['tx:1']);
    expect(emit).toHaveBeenCalledTimes(3);
  });

  it('tries again after a failed event, and one session\'s failure holds back no other', async () => {
    const emit = vi.fn(async (topic: string) => { if (topic === 'a') throw new Error('relay down'); });
    const announcer = addressAnnouncer(emit);
    await announcer.announce(['a', 'b'], list, []);
    await announcer.announce(['a', 'b'], list, []);
    expect(emit.mock.calls.map(([topic]) => topic)).toEqual(['a', 'b', 'a']);
  });
});

describe('while Bitcoin is under maintenance', () => {
  beforeEach(() => { deps.underMaintenance = async () => true; });

  it('refuses what can spend, before anything is built or asked', async () => {
    for (const [method, params] of [
      ['sendTransfer', { account: own[0], recipientAddress: OTHER, amount: '1000' }],
      ['signPsbt', { account: own[0], psbt: psbtOf([own[0]]).toBase64() }],
    ] as const) {
      expect(await plan(method, params)).toMatchObject({ kind: 'error', code: 4100, message: expect.stringContaining('maintenance') });
    }
    expect(deps.preparePayment).not.toHaveBeenCalled();
  });

  it('still answers the addresses and signs messages', async () => {
    expect(await plan('getAccountAddresses', { account: own[0] })).toMatchObject({ kind: 'answer' });
    expect(await plan('signMessage', { account: own[0], message: 'hi' })).toMatchObject({ kind: 'approve' });
  });
});
