// The limited release's vault count (GV-37) as one device holds it: accepted vaults of every
// Cardano wallet on the network, by distinct id, plus keyless participations; closed-out and
// replaced vaults, candidates and the vault a renewal replaces do not count; an unreadable store
// refuses; testnets read nothing.
import { describe, expect, it, vi } from 'vitest';
import { Blockchain } from '@/models/types';
import type { KeylessVaultRecord, VaultRecord } from '@/modules/gerovault/contracts';
import { STAGE_VAULT_COUNT, releaseVaultCount } from './releaseCaps';
import { checkVaultCount, countsTowardStage, deviceStageVaultIds, stageVaultRoom, vaultCountRefusal, type VaultCountDeps } from './stageVaultCount';

const id = (n: number) => n.toString(16).padStart(2, '0').repeat(32);

function vault(n: number, over: Partial<VaultRecord> = {}): VaultRecord {
  return { vaultId: id(n), network: 'mainnet', status: 'accepted', ...over } as unknown as VaultRecord;
}

function deps(byWallet: Record<number, VaultRecord[]>, keyless: Record<number, KeylessVaultRecord[]> = {}, wallets = [
  { id: 1, chain: Blockchain.CARDANO, network: 'mainnet' },
  { id: 2, chain: Blockchain.CARDANO, network: 'mainnet' },
  { id: 3, chain: Blockchain.CARDANO, network: 'preprod' },
  { id: 4, chain: Blockchain.BITCOIN, network: 'mainnet' },
]): VaultCountDeps & { list: ReturnType<typeof vi.fn> } {
  const list = vi.fn(async (walletId: number, filter?: { network?: string; status?: string }) => (byWallet[walletId] ?? [])
    .filter(r => (!filter?.network || r.network === filter.network) && (!filter?.status || r.status === filter.status)));
  return {
    wallets: async () => wallets as never,
    vaults: { list },
    keyless: { list: async (walletId: number) => keyless[walletId] ?? [] },
    list,
  };
}

describe('the stage vault count', () => {
  it('is 5, 50 and 250 by stage, and none on the testnets', () => {
    expect(STAGE_VAULT_COUNT).toEqual({ 0: 5, 1: 50, 2: 250 });
    expect(releaseVaultCount('mainnet')).toBe(5);
    expect(releaseVaultCount('preprod')).toBeNull();
    expect(releaseVaultCount('preview')).toBeNull();
  });

  it('lets a new vault in below the count and refuses at it', () => {
    expect(checkVaultCount('mainnet', new Set([id(1), id(2), id(3), id(4)]))).toEqual({ ok: true, max: 5, held: 4 });
    expect(checkVaultCount('mainnet', new Set([1, 2, 3, 4, 5].map(id)))).toEqual({ ok: false, reason: 'STAGE_FULL', stage: 0, max: 5, held: 5 });
    expect(checkVaultCount('mainnet', null)).toEqual({ ok: false, reason: 'COUNT_UNKNOWN', stage: 0, max: 5 });
    expect(checkVaultCount('preprod', null)).toMatchObject({ ok: true, max: null });
  });

  it('counts accepted vaults only, and not one closed out or being replaced', () => {
    expect(countsTowardStage(vault(1))).toBe(true);
    expect(countsTowardStage(vault(1, { status: 'candidate' }))).toBe(false);
    expect(countsTowardStage(vault(1, { closeOut: { destination: 'addr', startedAt: 1 } }))).toBe(true);
    expect(countsTowardStage(vault(1, { closeOut: { destination: 'addr', startedAt: 1, closedAt: 2 } }))).toBe(false);
    expect(countsTowardStage(vault(1, { ownerChange: { startedAt: 1, change: 'k.0.1', walletId: 1 } }))).toBe(false);
  });

  it('counts every Cardano wallet on the network once per vault, keyless ones included', async () => {
    const d = deps(
      { 1: [vault(1), vault(2)], 2: [vault(2), vault(3, { status: 'candidate' })], 3: [vault(9, { network: 'preprod' })] },
      { 2: [{ vaultId: id(4), network: 'mainnet' } as KeylessVaultRecord, { vaultId: id(5), network: 'preprod' } as KeylessVaultRecord] },
    );
    expect([...await deviceStageVaultIds('mainnet', undefined, d)].sort()).toEqual([id(1), id(2), id(4)]);
    // Neither the preprod nor the Bitcoin wallet is read for mainnet.
    expect(d.list.mock.calls.map(c => c[0]).sort()).toEqual([1, 2]);
  });

  it('does not count the vault a renewal replaces', async () => {
    const d = deps({ 1: [1, 2, 3, 4, 5].map(n => vault(n)) });
    expect(await stageVaultRoom('mainnet', undefined, d)).toMatchObject({ ok: false, reason: 'STAGE_FULL' });
    expect(await stageVaultRoom('mainnet', id(3), d)).toEqual({ ok: true, max: 5, held: 4 });
  });

  it('refuses when a store cannot be read', async () => {
    const d = { ...deps({}), vaults: { list: async () => { throw new Error('closed'); } } };
    expect(await stageVaultRoom('mainnet', undefined, d)).toMatchObject({ ok: false, reason: 'COUNT_UNKNOWN' });
  });

  it('reads nothing on a testnet', async () => {
    const d = deps({ 3: [1, 2, 3, 4, 5, 6].map(n => vault(n, { network: 'preprod' })) });
    expect(await stageVaultRoom('preprod', undefined, d)).toMatchObject({ ok: true, max: null });
    expect(d.list).not.toHaveBeenCalled();
  });

  it('names a refusal for the screens', () => {
    expect(vaultCountRefusal({ ok: true, max: 5, held: 1 })).toBeNull();
    expect(vaultCountRefusal({ ok: false, reason: 'STAGE_FULL', stage: 0, max: 5, held: 5 })).toEqual({ key: 'gerovault.release.countFull', args: { max: 5 } });
    expect(vaultCountRefusal({ ok: false, reason: 'COUNT_UNKNOWN', stage: 0, max: 5 })).toEqual({ key: 'gerovault.release.countUnknown', args: {} });
  });
});
