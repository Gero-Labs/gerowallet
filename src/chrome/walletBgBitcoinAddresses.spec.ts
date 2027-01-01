// The coin scan without Gero Sync, and the change address the worker picks for a send.
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('vite-plugin-node-polyfills/shims/buffer', async () => {
  const { createRequire: requireFrom } = await import('node:module');
  const { Buffer } = requireFrom(import.meta.url)('node:buffer');
  return { default: Buffer, Buffer };
});
vi.mock('@/chrome/storeMessagingBg', () => ({ default: { broadcastUpdate: vi.fn() } }));
vi.mock('@/services/storeMessaging.service', () => ({ default: { subscribe: vi.fn() } }));
vi.mock('@/stores/priceStore', () => ({ default: { initialize: vi.fn(), disconnect: vi.fn() } }));
const chain = vi.hoisted(() => ({ utxos: new Map<string, unknown[]>(), txs: new Map<string, unknown[]>(), asked: [] as string[] }));
vi.mock('@/api/bitcoin-api', () => ({
  BitcoinApi: class {
    getUtxos = async (address: string) => { chain.asked.push(address); return chain.utxos.get(address) ?? []; };
    getTransactions = async (address: string) => chain.txs.get(address) ?? [];
    getTip = async () => ({ height: 100 });
  },
}));
const config = vi.hoisted(() => ({ rows: new Map<string, string>(), failing: false }));
vi.mock('@/db/wallet-db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/db/wallet-db')>()),
  setWalletConfiguration: vi.fn(async (_id: number, key: string, value: string) => {
    if (config.failing) throw new Error('disk full');
    config.rows.set(key, value);
  }),
}));

import * as bitcoin from 'bitcoinjs-lib';
import { deriveBitcoinAccountXpub, deriveBitcoinAddress, deriveBitcoinRootKey } from '@/chains/bitcoin/bitcoinKeyManager';
import { signBip137 } from '@/chains/bitcoin/bitcoinMessage';
import { recordSend } from '@/chains/bitcoin/sendRecords';
import WalletStore from '@/stores/walletStore';
import { WalletBg } from './walletBg';

// BIP-39 test phrase, never used to hold funds.
const PHRASE = `${'abandon '.repeat(11)}about`;
const NET = 'Testnet';
const xpub = deriveBitcoinAccountXpub(PHRASE, NET, 'segwit');
const at = (c: 0 | 1, index: number) => deriveBitcoinAddress(xpub, NET, 'segwit', c, index);

let id = 500;
function wallet(walletId = ++id) {
  const bg = Object.assign(Object.create(WalletBg.prototype), {
    id: walletId, chain: 'Bitcoin', network: NET, publicKey: xpub, addressType: 'segwit', accountIndex: 0,
    bitcoinWatchDepth: { 0: 20, 1: 20 }, bitcoinNextChange: 0,
    getDb: async () => ({
      table: () => ({ where: ({ key }: { key: string }) => ({ first: async () => (config.rows.has(key) ? { key, value: config.rows.get(key) } : undefined) }) }),
    }),
  });
  return bg as WalletBg;
}
const history = (...addresses: string[]) => addresses.map((address, i) => ({ id: String(i), pending: false, inputs: [], outputs: [{ address, value: 1 }] }));
function txPaying(...addresses: string[]): string {
  const tx = new bitcoin.Transaction();
  tx.addInput(Buffer.alloc(32, Math.floor(Math.random() * 255) + 1), 0);
  for (const address of addresses) tx.addOutput(bitcoin.address.toOutputScript(address, bitcoin.networks.testnet), 1000);
  return tx.toHex();
}
const esploraTx = (n: number, address: string) => ({
  txid: n.toString(16).padStart(64, '0'), version: 2, locktime: 0, size: 100, weight: 400, fee: 100,
  status: { confirmed: true, block_height: 50, block_time: 1 }, vin: [], vout: [{ scriptpubkey_address: address, value: 1000, scriptpubkey: '' }],
});

beforeEach(() => {
  chain.utxos.clear();
  chain.txs.clear();
  chain.asked.length = 0;
  config.rows.clear();
  config.failing = false;
  WalletStore.state.transactions = [] as never;
  WalletStore.state.utxos = [] as never;
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

describe('the coin scan without Gero Sync', () => {
  it('finds a coin behind more than 20 used addresses that are empty now', async () => {
    const setUtxos = vi.spyOn(WalletStore, 'setUtxos').mockImplementation(async () => undefined);
    vi.spyOn(WalletStore, 'setTransactions').mockImplementation(((txs: unknown) => { WalletStore.state.transactions = txs as never; }) as never);
    for (let i = 0; i <= 45; i++) chain.txs.set(at(1, i), [esploraTx(i + 1, at(1, i))]);
    chain.utxos.set(at(1, 45), [{ txid: 'ab'.repeat(32), vout: 0, value: 7000, status: { confirmed: true } }]);

    const bg = wallet();
    await bg.syncBitcoinWalletComplete();

    expect(setUtxos.mock.lastCall![0]).toMatchObject([{ address: at(1, 45), derivationChain: 1, derivationIndex: 45 }]);
    expect(bg.getBitcoinWatchDepth()[1]).toBeGreaterThanOrEqual(56);
    // The next worker start looks as deep from the first scan
    expect(JSON.parse(config.rows.get('bitcoinWatchDepth')!)).toEqual(bg.getBitcoinWatchDepth());
  });
});

describe('when something fails', () => {
  it('still reads the coins when the history cannot be read', async () => {
    const setUtxos = vi.spyOn(WalletStore, 'setUtxos').mockImplementation(async () => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    chain.utxos.set(at(0, 2), [{ txid: 'ab'.repeat(32), vout: 0, value: 7000, status: { confirmed: true } }]);
    const bg = wallet();
    vi.spyOn(bg, 'syncBitcoinTransactions').mockRejectedValue(new Error('no provider answered'));
    setUtxos.mockClear();
    await bg.syncBitcoinWalletComplete();
    expect(setUtxos.mock.lastCall![0]).toMatchObject([{ address: at(0, 2) }]);
  });

  it('says the watched set grew even when the depth could not be saved, so it is subscribed', async () => {
    config.failing = true;
    const bg = wallet();
    await expect(bg.growBitcoinWatchDepth({ 0: 20, 1: 40 })).resolves.toBe(true);
    expect(bg.getBitcoinWatchDepth()).toEqual({ 0: 20, 1: 40 });
  });
});

describe('the change address of a send', () => {
  it('is on the change chain, after the last one used', async () => {
    expect(await wallet().nextBitcoinChange()).toEqual({ address: at(1, 0), chain: 1, index: 0 });
    WalletStore.state.transactions = history(at(1, 0), at(0, 9)) as never;
    WalletStore.state.utxos = [{ address: at(1, 3) }] as never;
    expect(await wallet().nextBitcoinChange()).toMatchObject({ address: at(1, 4), index: 4 });
  });

  it('stays the same until a send that uses it goes out', async () => {
    const bg = wallet();
    expect(await bg.nextBitcoinChange()).toEqual(await bg.nextBitcoinChange());
    await bg.noteBitcoinChange(txPaying('tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx', at(1, 0)));
    expect(await bg.nextBitcoinChange()).toMatchObject({ index: 1 });
    // No change output: nothing used
    await bg.noteBitcoinChange(txPaying('tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx'));
    expect(await bg.nextBitcoinChange()).toMatchObject({ index: 1 });
  });

  it('is remembered across a worker restart, before any sync', async () => {
    await wallet(77).noteBitcoinChange(txPaying(at(1, 6)));
    expect(await wallet(77).nextBitcoinChange()).toMatchObject({ index: 7 });
  });

  it('moves on in this session even when it could not be saved', async () => {
    config.failing = true;
    const bg = wallet();
    await expect(bg.noteBitcoinChange(txPaying(at(1, 0)))).resolves.toBeUndefined();
    expect(await bg.nextBitcoinChange()).toMatchObject({ index: 1 });
  });

  it('skips the change of a recorded send the sync has not shown yet', async () => {
    const bg = wallet();
    await recordSend(bg.id, { network: NET, txHex: txPaying('tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx', at(1, 2)), psbtHex: '00', silentPayment: false });
    expect(await bg.nextBitcoinChange()).toMatchObject({ index: 3 });
  });

  it('never leaves the watched addresses', async () => {
    config.rows.set('bitcoinNextChange', '400');
    expect(await wallet().nextBitcoinChange()).toMatchObject({ address: at(1, 19), index: 19 });
    config.rows.set('bitcoinNextChange', '"nonsense"');
    expect(await wallet().nextBitcoinChange()).toMatchObject({ index: 0 });
  });
});

describe('the address list a connected dApp gets', () => {
  it('is the fixed address, every address with coins, and two unused of each chain, each with its own key', async () => {
    WalletStore.state.transactions = history(at(0, 0), at(0, 3), at(1, 0), at(1, 1)) as never;
    WalletStore.state.utxos = [{ address: at(0, 3) }, { address: at(1, 0) }, { address: at(1, 0) }, { address: 'tb1psilentpaymentcoin' }] as never;
    const list = await wallet().bitcoinAccountAddresses();
    expect(list.map(({ path }) => path)).toEqual([
      "m/84'/1'/0'/0/0", "m/84'/1'/0'/0/3", "m/84'/1'/0'/1/0",
      "m/84'/1'/0'/0/4", "m/84'/1'/0'/0/5", "m/84'/1'/0'/1/2", "m/84'/1'/0'/1/3",
    ]);
    for (const { address, publicKey, path, intention } of list) {
      expect(bitcoin.payments.p2wpkh({ pubkey: Buffer.from(publicKey, 'hex'), network: bitcoin.networks.testnet }).address).toBe(address);
      expect(address).toBe(at(...(path.split('/').slice(-2).map(Number) as [0 | 1, number])));
      expect(intention).toBe('payment');
    }
    expect(JSON.stringify(list)).not.toContain(xpub);
  });

  it('names no address twice and none outside the watched set', async () => {
    WalletStore.state.transactions = history(at(0, 19), at(1, 18)) as never;
    const paths = (await wallet().bitcoinAccountAddresses()).map(({ path }) => path.split('/').slice(-2).join('/'));
    expect(paths).toEqual(['0/0', '1/19']);
  });

  it('knows which addresses are the wallet\'s', () => {
    expect(wallet().isOwnBitcoinAddress(at(1, 19))).toBe(true);
    expect(wallet().isOwnBitcoinAddress('tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx')).toBe(false);
    expect(wallet().isOwnBitcoinAddress('constructor')).toBe(false);
  });
});

describe('a message signed for a dApp', () => {
  const signer = () => Object.assign(wallet(), {
    openBitcoinSeed: async () => ({ mnemonic: PHRASE, passphrase: '' }), assertBitcoinAccount: async () => undefined,
  }) as unknown as WalletBg;
  const signature = (path: string) => {
    const key = deriveBitcoinRootKey(PHRASE).derive(path);
    return signBip137('hello', { privateKey: key.privateKey!, publicKey: key.publicKey! });
  };

  it('uses the key of the address named, the first one without a name', async () => {
    expect(await signer().signBitcoinDappMessage('hello', 'ecdsa', 'pw', undefined, at(1, 3))).toBe(signature("m/84'/1'/0'/1/3"));
    expect(await signer().signBitcoinDappMessage('hello', 'ecdsa', 'pw')).toBe(signature("m/84'/1'/0'/0/0"));
  });

  it('is refused for an address that is not the wallet\'s', async () => {
    await expect(signer().signBitcoinDappMessage('hello', 'ecdsa', 'pw', undefined, 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx')).rejects.toThrow();
  });
});
