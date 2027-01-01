// An address whose coins could not be read keeps the balance the wallet has: it is not an empty one.
import 'fake-indexeddb/auto';
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('@/chrome/storeMessagingBg', () => ({ default: { broadcastUpdate: vi.fn() } }));
vi.mock('@/services/storeMessaging.service', () => ({ default: { subscribe: vi.fn() } }));
vi.mock('@/stores/priceStore', () => ({ default: { initialize: vi.fn(), disconnect: vi.fn() } }));
vi.mock('@/chains/bitcoin/bitcoinKeyManager', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/chains/bitcoin/bitcoinKeyManager')>()),
  deriveBitcoinAddress: vi.fn(() => 'tb1q-derived'),
}));
const getUtxos = vi.hoisted(() => vi.fn());
vi.mock('@/api/bitcoin-api', () => ({ BitcoinApi: class { getUtxos = getUtxos; } }));

import { WalletBg } from './walletBg';
import WalletStore from '@/stores/walletStore';

const syncWallet = (bg: object) => WalletBg.prototype.syncBitcoinWallet.call(bg as WalletBg);
const wallet = () => Object.assign(Object.create(WalletBg.prototype), { chain: 'Bitcoin', network: 'Testnet', publicKey: 'xpub', addressType: 'segwit' });

beforeEach(() => {
  getUtxos.mockReset();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

it('leaves the coins as they are and stops asking when an address could not be read', async () => {
  const setUtxos = vi.spyOn(WalletStore, 'setUtxos').mockImplementation(async () => undefined);
  getUtxos.mockRejectedValue(new Error('timeout'));
  await expect(syncWallet(wallet())).rejects.toThrow('timeout');
  expect(setUtxos).not.toHaveBeenCalled();
  expect(getUtxos).toHaveBeenCalledTimes(1);
});
