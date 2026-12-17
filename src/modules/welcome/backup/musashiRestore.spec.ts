import 'fake-indexeddb/auto';
import { expect, it, vi } from 'vitest';
import { Blockchain, Network, WalletType } from '@/models/types';
import networks from '@/utils/networks';
import { runArchiveTask } from '@/shared/utils/archiveTask';
import { beginWalletRestore } from './restore';

vi.mock('@/utils/musashi', async original => ({
  ...await original<typeof import('@/utils/musashi')>(), MUSASHI_ENABLED: true,
}));
vi.mock('@/db/gero-db', () => ({ getAllWallets: async () => [] }));
vi.mock('@/shared/utils/archiveTask', () => ({ runArchiveTask: vi.fn() }));

it('blocks an archive signing account on watch-only Musashi while allowing Preview', async () => {
  expect(networks.resolveNetwork(Blockchain.CARDANO, Network.MUSASHI)).toBeDefined();
  // A file opened from a different network can still contain a Musashi entry.
  vi.mocked(runArchiveTask).mockResolvedValueOnce(
    [Network.MUSASHI, Network.PREVIEW].map((network, index) => ({
      rows: [{
        id: index + 1,
        type: WalletType.Normal,
        chain: Blockchain.CARDANO,
        network,
        name: network,
        accountIndex: 0,
      }],
    })),
  );
  const restore = await beginWalletRestore('fixture', 'fixture', new AbortController().signal);
  expect(restore.choices.map(choice => choice.issue)).toEqual(['unavailable', undefined]);
  await expect(restore.verify(0, '')).rejects.toThrow('Invalid wallet archive or selection');
  await expect(restore.save([0])).rejects.toThrow('Invalid wallet archive or selection');
  expect(runArchiveTask).toHaveBeenCalledOnce();
});
