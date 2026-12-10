// The pages' side of the release stage's vault count (GV-37): the counting is the worker's
// (`services/vaultInvites/stageReservations.spec.ts`); a page asks, takes a place around its own
// write and gives it back, and treats a worker it cannot ask as an unknown count, which refuses.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const worker = vi.hoisted(() => ({ stageCheck: vi.fn(), stageReserve: vi.fn(), stageRelease: vi.fn() }));
vi.mock('@/modules/gerovault/invites/inviteClient', () => ({ inviteClient: worker }));

import { STAGE_VAULT_COUNT, releaseStage, releaseVaultCount } from './releaseCaps';
import { isNeverUsed, stageVaultRoom, vaultCountRefusal, withStageReservation, workerStageReservation } from './stageVaultCount';

const id = (n: number) => n.toString(16).padStart(2, '0').repeat(32);
const STAGE = releaseStage('mainnet');
const MAX = releaseVaultCount('mainnet')!;
const FULL = { ok: false, reason: 'STAGE_FULL', max: MAX, held: MAX };

beforeEach(() => {
  for (const fn of Object.values(worker)) fn.mockReset();
  worker.stageRelease.mockResolvedValue({ released: true });
});

describe('the stage vault count, from a page', () => {
  it('is 5, 50 and 250 by stage, and none on the testnets', () => {
    expect(STAGE_VAULT_COUNT).toEqual({ 0: 5, 1: 50, 2: 250 });
    expect(releaseVaultCount('mainnet')).toBe(50);
    expect(releaseVaultCount('preprod')).toBeNull();
  });

  it('asks the worker, with what the request completes and the replacement it claims', async () => {
    worker.stageCheck.mockResolvedValue(FULL);
    expect(await stageVaultRoom('mainnet', { adding: [id(1)], replacing: { kind: 'renewal', walletId: 3, vaultId: id(2) } })).toEqual({ ...FULL, stage: STAGE });
    expect(worker.stageCheck).toHaveBeenCalledWith({ network: 'mainnet', adding: [id(1)], replacing: { kind: 'renewal', walletId: 3, vaultId: id(2) } });
  });

  it('refuses when the worker cannot be asked', async () => {
    worker.stageCheck.mockRejectedValue(new Error('no worker'));
    expect(await stageVaultRoom('mainnet')).toEqual({ ok: false, reason: 'COUNT_UNKNOWN', stage: STAGE, max: MAX });
    worker.stageReserve.mockRejectedValue(new Error('no worker'));
    expect((await workerStageReservation.reserve('mainnet', {})).check).toMatchObject({ ok: false, reason: 'COUNT_UNKNOWN' });
  });

  it('asks nothing on a testnet', async () => {
    expect(await stageVaultRoom('preprod')).toEqual({ ok: true, max: null, held: 0 });
    expect(await workerStageReservation.reserve('preprod', {})).toEqual({ check: { ok: true, max: null, held: 0 }, token: null });
    expect(worker.stageCheck).not.toHaveBeenCalled();
    expect(worker.stageReserve).not.toHaveBeenCalled();
  });

  it('writes only with a place taken, and gives it back whether the write worked or not', async () => {
    worker.stageReserve.mockResolvedValue({ answer: { ok: true, max: MAX, held: MAX - 1 }, token: 't1' });
    const write = vi.fn(async () => 'stored');
    expect(await withStageReservation('mainnet', { adding: [id(1)] }, write)).toEqual({ ok: true, value: 'stored' });
    expect(worker.stageRelease).toHaveBeenCalledWith('t1');

    worker.stageRelease.mockClear();
    await expect(withStageReservation('mainnet', {}, async () => { throw new Error('store'); })).rejects.toThrow('store');
    expect(worker.stageRelease).toHaveBeenCalledWith('t1');

    worker.stageReserve.mockResolvedValue({ answer: FULL, token: null });
    write.mockClear();
    expect(await withStageReservation('mainnet', {}, write)).toEqual({ ok: false, check: { ...FULL, stage: STAGE } });
    expect(write).not.toHaveBeenCalled();
  });

  it('counts a vault as new only when the chain was read and shows it never used', () => {
    expect(isNeverUsed({ funded: false, used: false })).toBe(true);
    expect(isNeverUsed({ funded: true, used: false })).toBe(false);
    expect(isNeverUsed({})).toBe(false);
  });

  it('names a refusal for the screens', () => {
    expect(vaultCountRefusal({ ok: true, max: 5, held: 1 })).toBeNull();
    expect(vaultCountRefusal({ ok: false, reason: 'STAGE_FULL', stage: 0, max: 5, held: 5 })).toBe('gerovault.release.countFull');
    expect(vaultCountRefusal({ ok: false, reason: 'COUNT_UNKNOWN', stage: 0, max: 5 })).toBe('gerovault.release.countUnknown');
  });
});
