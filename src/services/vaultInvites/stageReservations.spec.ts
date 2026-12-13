// The release stage's vault count in the worker (GV-37): what counts (stored vaults, keyless rows,
// open setups and joined invitations that have not expired, live reservations), what a request
// completes, which replacement claims the stored record bears out, and fail-closed reads.
// Written against the mainnet count of the current stage, whatever it is.
import { describe, expect, it, vi } from 'vitest';

// A renewal needs a dated backup path; a test record says whether it has one.
vi.mock('@/modules/gerovault/backup/backupCountdown', () => ({
  renewalFrom: (record: { testBackupPath?: boolean; vaultId: string }) => (record.testBackupPath ? { vaultId: record.vaultId } : undefined),
}));
import { Blockchain, type Wallet } from '@/models/types';
import type { KeylessVaultRecord, VaultRecord } from '@/modules/gerovault/contracts';
import { releaseVaultCount } from '@/modules/gerovault/release/releaseCaps';
import type { StoredReceived, StoredSetup } from './inviteRecords';
import { RESERVATION_TTL_MS, createStageReservations, type StageSources } from './stageReservations';

const id = (n: number) => n.toString(16).padStart(2, '0').repeat(32);
const SETUP = 'c1'.repeat(16);
const DAY = 86_400_000;
const NOW = 1_800_000_000_000;

// The mainnet count, and vault numbers kept clear of the 1..MAX range the filled devices use.
const MAX = releaseVaultCount('mainnet')!;
const OLD = 200;
const NEW_A = 207;
const NEW_B = 208;
const SUCCESSOR = 209;

function vault(n: number, over: Partial<VaultRecord> = {}): VaultRecord {
  return { vaultId: id(n), network: 'mainnet', status: 'accepted', ...over } as unknown as VaultRecord;
}

const wallets = {
  1: { id: 1, chain: Blockchain.CARDANO, network: 'mainnet' },
  2: { id: 2, chain: Blockchain.CARDANO, network: 'mainnet' },
  3: { id: 3, chain: Blockchain.CARDANO, network: 'preprod' },
} as unknown as Record<number, Wallet>;

function sources(byWallet: Record<number, VaultRecord[]>, over: Partial<StageSources> & { clock?: { now: number } } = {}): StageSources & { list: ReturnType<typeof vi.fn> } {
  const clock = over.clock ?? { now: NOW };
  let n = 0;
  const list = vi.fn(async (walletId: number, filter?: { network?: string; status?: string }) => (byWallet[walletId] ?? [])
    .filter(r => (!filter?.network || r.network === filter.network) && (!filter?.status || r.status === filter.status)));
  return {
    wallets: async () => wallets,
    vaults: { list, get: async (walletId: number, vaultId: string) => byWallet[walletId]?.find(r => r.vaultId === vaultId) },
    keyless: { list: async () => [] },
    setups: async () => [],
    received: async () => [],
    now: () => clock.now,
    random: () => `t${++n}`,
    ...over,
    list,
  };
}

const setup = (over: Partial<StoredSetup> = {}): StoredSetup => ({ setupId: SETUP, network: 'mainnet', state: 'open', expiresAt: NOW + DAY, ...over } as unknown as StoredSetup);
const joined = (over: Partial<StoredReceived> = {}): StoredReceived => ({
  ref: 'ab'.repeat(16), network: 'cardano-mainnet', state: 'accepted', join: { walletId: 1 }, summary: { expiresAt: Math.floor((NOW + DAY) / 1000) }, ...over,
} as unknown as StoredReceived);

/** Vaults 1..n on mainnet. */
const vaults = (n: number) => Array.from({ length: n }, (_, i) => vault(i + 1));
/** One place left on the device. */
const almostFull = () => ({ 1: vaults(MAX - 1) });

describe('the stage count in the worker', () => {
  it('counts every Cardano wallet on the network once per vault, keyless rows and reservations included', async () => {
    const s = sources({ 1: [vault(1), vault(2)], 2: [vault(2), vault(3, { status: 'candidate' })], 3: [vault(9, { network: 'preprod' })] }, {
      keyless: { list: async (walletId: number) => (walletId === 2 ? [{ vaultId: id(4), network: 'mainnet' } as KeylessVaultRecord] : []) },
      setups: async () => [setup()],
      received: async () => [joined()],
    });
    expect(await createStageReservations(s).check({ network: 'mainnet' })).toMatchObject({ max: MAX, held: 5 });
    expect(s.list.mock.calls.map(c => c[0]).sort()).toEqual([1, 2]);
  });

  it('is full at the stage count', async () => {
    expect(await createStageReservations(sources({ 1: vaults(MAX) })).check({ network: 'mainnet' })).toEqual({ ok: false, reason: 'STAGE_FULL', max: MAX, held: MAX });
    expect(await createStageReservations(sources(almostFull())).check({ network: 'mainnet' })).toEqual({ ok: true, max: MAX, held: MAX - 1 });
  });

  it('stops counting a setup or a joined invitation once it expired, as the overview does (review 2, finding 2)', async () => {
    const clock = { now: NOW };
    const s = sources(almostFull(), { clock, setups: async () => [setup()], received: async () => [joined({ ref: 'cd'.repeat(16) })] });
    const stage = createStageReservations(s);
    expect(await stage.check({ network: 'mainnet' })).toMatchObject({ ok: false, reason: 'STAGE_FULL', held: MAX + 1 });
    // Eight days later both have expired: they hide from the overview and stop counting.
    clock.now = NOW + 8 * DAY;
    expect(await stage.check({ network: 'mainnet' })).toEqual({ ok: true, max: MAX, held: MAX - 1 });
  });

  it('leaves out a closed-out vault, a keyless invitation and a join already stored', async () => {
    const s = sources({ 1: [vault(1, { closeOut: { destination: 'a', startedAt: 1, closedAt: 2 } } as Partial<VaultRecord>), vault(2)] }, {
      received: async () => [joined({ summary: { expiresAt: Math.floor((NOW + DAY) / 1000), role: 'viewer' } } as never), joined({ ref: 'ef'.repeat(16), join: { walletId: 1, vaultId: id(2) } } as never)],
    });
    expect(await createStageReservations(s).check({ network: 'mainnet' })).toEqual({ ok: true, max: MAX, held: 1 });
  });

  it('counts what a request completes once: its own setup, a vault already held', async () => {
    const stage = createStageReservations(sources(almostFull(), { setups: async () => [setup()] }));
    expect(await stage.check({ network: 'mainnet' })).toMatchObject({ ok: false });
    expect(await stage.check({ network: 'mainnet', adding: [`setup:${SETUP}`] })).toEqual({ ok: true, max: MAX, held: MAX - 1 });
    const full = createStageReservations(sources({ 1: vaults(MAX) }));
    expect(await full.check({ network: 'mainnet', adding: [id(3)] })).toMatchObject({ ok: true });
  });

  it('holds a place for a reservation until it is released or lapses', async () => {
    const clock = { now: NOW };
    const stage = createStageReservations(sources(almostFull(), { clock }));
    const first = await stage.reserve({ network: 'mainnet', adding: [id(NEW_A)] });
    expect(first.token).not.toBeNull();
    expect(await stage.reserve({ network: 'mainnet', adding: [id(NEW_B)] })).toMatchObject({ answer: { ok: false, reason: 'STAGE_FULL' }, token: null });
    // The page wrote the vault under its own id: the reservation and the vault are one place.
    stage.release(first.token);
    expect(await stage.check({ network: 'mainnet' })).toMatchObject({ ok: true, held: MAX - 1 });
    await stage.reserve({ network: 'mainnet' });
    expect(await stage.check({ network: 'mainnet' })).toMatchObject({ ok: false });
    clock.now += RESERVATION_TTL_MS;
    expect(await stage.check({ network: 'mainnet' })).toMatchObject({ ok: true });
  });

  describe('a replacement claim (review 2, finding 3)', () => {
    const changing = (over: Partial<VaultRecord> = {}) => vault(OLD, { ownerChange: { startedAt: 1, change: 'k.0.1', walletId: 1 }, ...over } as Partial<VaultRecord>);
    const claim = { kind: 'ownerChange', walletId: 1, vaultId: id(OLD), startedAt: 1 } as const;
    /** The device full, its last place taken by `last`. */
    const fullWith = (...last: VaultRecord[]) => ({ 1: vaults(MAX - 1).concat(last) });

    it('frees the old vault while its change of owners is stored', async () => {
      const stage = createStageReservations(sources(fullWith(changing())));
      expect(await stage.check({ network: 'mainnet', replacing: claim })).toEqual({ ok: true, max: MAX, held: MAX - 1 });
    });

    it('frees nothing once the change was stopped, whatever the page read earlier', async () => {
      const stage = createStageReservations(sources(fullWith(vault(OLD))));
      expect(await stage.check({ network: 'mainnet', replacing: claim })).toMatchObject({ ok: false, reason: 'STAGE_FULL' });
    });

    it('frees nothing for a vault with another successor, of another network, or not this device\'s', async () => {
      const done = createStageReservations(sources(fullWith(changing({ ownerChange: { startedAt: 1, change: 'k.0.1', walletId: 1, successorVaultId: id(SUCCESSOR) } }))));
      expect(await done.check({ network: 'mainnet', replacing: claim })).toMatchObject({ ok: false });
      expect(await done.check({ network: 'mainnet', replacing: claim, adding: [id(SUCCESSOR)] })).toMatchObject({ ok: true });
      const other = createStageReservations(sources(fullWith(vault(OLD))));
      expect(await other.check({ network: 'mainnet', replacing: { ...claim, walletId: 2 } })).toMatchObject({ ok: false });
    });

    it('frees nothing for a change of owners stopped and started again (review 3, finding 2)', async () => {
      const stage = createStageReservations(sources(fullWith(changing({ ownerChange: { startedAt: 2, change: 'k.0.1', walletId: 1 } }))));
      expect(await stage.check({ network: 'mainnet', replacing: claim })).toMatchObject({ ok: false, reason: 'STAGE_FULL' });
      expect(await stage.check({ network: 'mainnet', replacing: { ...claim, startedAt: 2 } })).toMatchObject({ ok: true });
    });

    it('never takes a backup path for a stopped change of owners, nor a change for a renewal (review 3, finding 2)', async () => {
      const renewable = vault(OLD, { testBackupPath: true } as Partial<VaultRecord>);
      const stage = createStageReservations(sources(fullWith(renewable)));
      expect(await stage.check({ network: 'mainnet', replacing: claim })).toMatchObject({ ok: false, reason: 'STAGE_FULL' });
      expect(await stage.check({ network: 'mainnet', replacing: { kind: 'renewal', walletId: 1, vaultId: id(OLD) } })).toMatchObject({ ok: true });
      const changeOnly = createStageReservations(sources(fullWith(changing())));
      expect(await changeOnly.check({ network: 'mainnet', replacing: { kind: 'renewal', walletId: 1, vaultId: id(OLD) } })).toMatchObject({ ok: false, reason: 'STAGE_FULL' });
    });

    it('lets a vault already stored be imported again while the old one drains (review 3, finding 3)', async () => {
      // A full device plus the old vault's saved successor: the device is one over while the move runs.
      const stage = createStageReservations(sources(fullWith(changing({ ownerChange: { startedAt: 1, change: 'k.0.1', walletId: 1, successorVaultId: id(SUCCESSOR) } }), vault(SUCCESSOR))));
      expect(await stage.check({ network: 'mainnet', adding: [id(SUCCESSOR)] })).toMatchObject({ ok: true });
      const token = await stage.reserve({ network: 'mainnet', adding: [id(SUCCESSOR)] });
      expect(token.token).not.toBeNull();
      // A vault not stored yet still finds no place.
      expect(await stage.check({ network: 'mainnet', adding: [id(NEW_B)] })).toMatchObject({ ok: false, reason: 'STAGE_FULL' });
    });

    it('lets one reservation at a time claim it, and never takes the device more than one over', async () => {
      const stage = createStageReservations(sources(fullWith(changing())));
      const first = await stage.reserve({ network: 'mainnet', replacing: claim, adding: [id(SUCCESSOR)] });
      expect(first.answer).toMatchObject({ ok: true });
      expect(first.replacing).toBe(id(OLD));
      // Another window claims the same old vault meanwhile: no place for it.
      expect(await stage.check({ network: 'mainnet', replacing: claim })).toMatchObject({ ok: false, reason: 'STAGE_FULL' });
    });
  });

  it('never misses both a vault written and the place it released during a count (review 3, finding 1)', async () => {
    const byWallet: Record<number, VaultRecord[]> = almostFull();
    let open = () => undefined as void;
    const gate = new Promise<void>(resolve => { open = resolve; });
    let read = () => undefined as void;
    const asked = new Promise<void>(resolve => { read = resolve; });
    let holdNext = false;
    const s = sources(byWallet, {
      // The store answers what it held when asked, and the answer arrives later.
      vaults: {
        list: async (walletId: number) => {
          const rows = [...(byWallet[walletId] ?? [])];
          if (holdNext) { holdNext = false; read(); await gate; }
          return rows;
        },
        get: async () => undefined,
      },
    });
    const stage = createStageReservations(s);
    const first = await stage.reserve({ network: 'mainnet', adding: [id(NEW_A)] });
    expect(first.token).not.toBeNull();
    holdNext = true;
    const second = stage.reserve({ network: 'mainnet', adding: [id(NEW_B)] });
    await asked;
    // Meanwhile the first page writes its vault and gives its place back.
    byWallet[1] = [...byWallet[1], vault(NEW_A)];
    stage.release(first.token);
    open();
    expect(await second).toMatchObject({ answer: { ok: false, reason: 'STAGE_FULL' }, token: null });
  });

  it('refuses when anything cannot be read', async () => {
    const store = createStageReservations({ ...sources(almostFull()), vaults: { list: async () => { throw new Error('closed'); }, get: async () => undefined } });
    expect(await store.check({ network: 'mainnet' })).toEqual({ ok: false, reason: 'COUNT_UNKNOWN', max: MAX });
    const setups = createStageReservations({ ...sources(almostFull()), setups: async () => { throw new Error('closed'); } });
    expect(await setups.check({ network: 'mainnet' })).toMatchObject({ ok: false, reason: 'COUNT_UNKNOWN' });
    const { vaults: _none, ...rest } = sources(almostFull());
    expect(await createStageReservations(rest).check({ network: 'mainnet' })).toMatchObject({ ok: false, reason: 'COUNT_UNKNOWN' });
  });

  it('reads nothing and takes no place on a testnet', async () => {
    const s = sources({ 3: [1, 2, 3, 4, 5, 6].map(n => vault(n, { network: 'preprod' })) });
    const stage = createStageReservations(s);
    expect(await stage.reserve({ network: 'preprod' })).toEqual({ answer: { ok: true, max: null, held: 0 }, token: null });
    expect(s.list).not.toHaveBeenCalled();
  });
});
