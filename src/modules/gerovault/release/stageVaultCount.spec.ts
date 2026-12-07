// The limited release's vault count (GV-37) as one device holds it: accepted vaults of every
// Cardano wallet on the network, by distinct id, keyless participations, and the vaults this device
// has reserved but not stored yet (open setups, joined invitations); a finished close-out, candidates
// and a validated replacement do not count; a vault or reservation already counted never raises it;
// an unreadable store refuses; testnets read nothing.
import { describe, expect, it, vi } from 'vitest';
import { Blockchain } from '@/models/types';
import type { KeylessVaultRecord, VaultRecord } from '@/modules/gerovault/contracts';
import { STAGE_VAULT_COUNT, releaseVaultCount } from './releaseCaps';
import {
  candidateAcceptRoom,
  checkVaultCount,
  countsTowardStage,
  deviceStageVaultIds,
  stageVaultRoom,
  vaultCountRefusal,
  type PendingVault,
  type VaultCountDeps,
} from './stageVaultCount';

const id = (n: number) => n.toString(16).padStart(2, '0').repeat(32);
const SETUP = 'c1'.repeat(16);

function vault(n: number, over: Partial<VaultRecord> = {}): VaultRecord {
  return { vaultId: id(n), network: 'mainnet', status: 'accepted', ...over } as unknown as VaultRecord;
}

function deps(byWallet: Record<number, VaultRecord[]>, options: { keyless?: Record<number, KeylessVaultRecord[]>; pending?: PendingVault[] } = {}, wallets = [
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
    keyless: { list: async (walletId: number) => options.keyless?.[walletId] ?? [] },
    pending: async () => options.pending ?? [],
    list,
  };
}

const four = () => deps({ 1: [1, 2, 3, 4].map(n => vault(n)) });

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

  it('counts accepted vaults until their close-out finished, and a vault in a change of owners too', () => {
    expect(countsTowardStage(vault(1))).toBe(true);
    expect(countsTowardStage(vault(1, { status: 'candidate' }))).toBe(false);
    expect(countsTowardStage(vault(1, { closeOut: { destination: 'addr', startedAt: 1 } }))).toBe(true);
    expect(countsTowardStage(vault(1, { closeOut: { destination: 'addr', startedAt: 1, closedAt: 2 } }))).toBe(false);
    // A change of owners that was started, and may be stopped, frees nothing by itself.
    expect(countsTowardStage(vault(1, { ownerChange: { startedAt: 1, change: 'k.0.1', walletId: 1 } }))).toBe(true);
  });

  it('counts every Cardano wallet on the network once per vault, keyless ones included', async () => {
    const d = deps(
      { 1: [vault(1), vault(2)], 2: [vault(2), vault(3, { status: 'candidate' })], 3: [vault(9, { network: 'preprod' })] },
      { keyless: { 2: [{ vaultId: id(4), network: 'mainnet' } as KeylessVaultRecord, { vaultId: id(5), network: 'preprod' } as KeylessVaultRecord] } },
    );
    expect([...await deviceStageVaultIds('mainnet', d)].sort()).toEqual([id(1), id(2), id(4)]);
    // Neither the preprod nor the Bitcoin wallet is read for mainnet.
    expect(d.list.mock.calls.map(c => c[0]).sort()).toEqual([1, 2]);
  });

  it('counts what this device reserved: open setups and joined invitations not stored yet', async () => {
    // Four vaults and one open setup: a second new vault does not fit (review finding 1).
    const d = deps({ 1: [1, 2, 3, 4].map(n => vault(n)) }, { pending: [
      { network: 'mainnet', key: `setup:${SETUP}` },
      { network: 'preprod', key: 'join:ab' },
    ] });
    expect(await stageVaultRoom('mainnet', {}, d)).toMatchObject({ ok: false, reason: 'STAGE_FULL', held: 5 });
    // The setup itself goes on: what it adds is already counted.
    expect(await stageVaultRoom('mainnet', { adding: [`setup:${SETUP}`] }, d)).toMatchObject({ ok: true });
    // A reservation whose vault is stored is counted once.
    const stored = deps({ 1: [1, 2, 3, 4].map(n => vault(n)) }, { pending: [{ network: 'mainnet', key: `setup:${SETUP}`, vaultId: id(4) }] });
    expect(await stageVaultRoom('mainnet', {}, stored)).toMatchObject({ ok: true, held: 4 });
  });

  it('never refuses a vault this device already counts (review finding 5)', async () => {
    const d = deps({ 1: [1, 2, 3, 4, 5].map(n => vault(n)) });
    expect(await stageVaultRoom('mainnet', { adding: [id(3)] }, d)).toMatchObject({ ok: true });
    expect(await stageVaultRoom('mainnet', { adding: [id(6)] }, d)).toMatchObject({ ok: false, reason: 'STAGE_FULL' });
  });

  it('does not count only the vault a validated renewal or change of owners replaces', async () => {
    const d = deps({ 1: [1, 2, 3, 4, 5].map(n => vault(n)) });
    expect(await stageVaultRoom('mainnet', {}, d)).toMatchObject({ ok: false, reason: 'STAGE_FULL' });
    expect(await stageVaultRoom('mainnet', { replacing: id(3) }, d)).toEqual({ ok: true, max: 5, held: 4 });
  });

  it('refuses when a store or the reservations cannot be read', async () => {
    const vaults = { ...four(), vaults: { list: async () => { throw new Error('closed'); } } };
    expect(await stageVaultRoom('mainnet', {}, vaults)).toMatchObject({ ok: false, reason: 'COUNT_UNKNOWN' });
    const pending = { ...four(), pending: async () => { throw new Error('no worker'); } };
    expect(await stageVaultRoom('mainnet', {}, pending)).toMatchObject({ ok: false, reason: 'COUNT_UNKNOWN' });
  });

  it('reads nothing on a testnet', async () => {
    const d = deps({ 3: [1, 2, 3, 4, 5, 6].map(n => vault(n, { network: 'preprod' })) });
    expect(await stageVaultRoom('preprod', {}, d)).toMatchObject({ ok: true, max: null });
    expect(d.list).not.toHaveBeenCalled();
  });

  it('counts a candidate being accepted only when the chain shows it never used', async () => {
    const full = deps({ 1: [1, 2, 3, 4, 5].map(n => vault(n)) });
    const candidate = { vaultId: id(6), network: 'mainnet' as const };
    expect(await candidateAcceptRoom(candidate, { funded: false, used: false }, full)).toMatchObject({ ok: false, reason: 'STAGE_FULL' });
    // A vault in use, or one whose chain could not be read, is a recovery: never counted.
    expect(await candidateAcceptRoom(candidate, { funded: true, used: false }, full)).toMatchObject({ ok: true });
    expect(await candidateAcceptRoom(candidate, {}, full)).toMatchObject({ ok: true });
  });

  it('names a refusal for the screens', () => {
    expect(vaultCountRefusal({ ok: true, max: 5, held: 1 })).toBeNull();
    expect(vaultCountRefusal({ ok: false, reason: 'STAGE_FULL', stage: 0, max: 5, held: 5 })).toBe('gerovault.release.countFull');
    expect(vaultCountRefusal({ ok: false, reason: 'COUNT_UNKNOWN', stage: 0, max: 5 })).toBe('gerovault.release.countUnknown');
  });
});
