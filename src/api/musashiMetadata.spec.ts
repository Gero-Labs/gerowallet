import { expect, it, vi } from 'vitest';
import { Blockchain, Network } from '@/models/types';
import api from './blockchain-api';

const get = vi.hoisted(() => vi.fn());
vi.mock('axios', () => ({ default: { create: () => ({ get }) } }));
vi.mock('./signedResponses', () => ({ installSignedResponses: vi.fn() }));

it('keeps Musashi delegation metadata out of shared pool and DRep lookups', async () => {
  get.mockResolvedValue({ status: 200, data: { name: 'demo' } });
  expect(await api.getPoolById('pool1test', Blockchain.CARDANO, Network.MUSASHI)).toBeNull();
  expect(await api.getDRepById('drep1test', Blockchain.CARDANO, Network.MUSASHI)).toBeNull();
  expect(get).not.toHaveBeenCalled();

  expect(await api.getPoolById('pool1test', Blockchain.CARDANO, Network.PREPROD)).toEqual({ name: 'demo' });
  expect(await api.getDRepById('drep1test', Blockchain.CARDANO, Network.MAINNET)).toEqual({ name: 'demo' });
  expect(get).toHaveBeenCalledTimes(2);
});
