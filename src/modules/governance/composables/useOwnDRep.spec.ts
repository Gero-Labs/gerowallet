// The shared state behind "is this wallet's own DRep registered": which wallet it belongs to, what
// it remembers across a reload, and that a failed lookup is never taken for an answer.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import blockchainApi from '@/api/blockchain-api';
import { walletStore } from '@/stores/walletStore';
import { resetOwnDRepForTests, useOwnDRep } from './useOwnDRep';

const OWN = 'ab'.repeat(28);
const DREP_ID = 'drep1ytestkeyhashtestkeyhashtestkeyhashtestkeyhashtestkey';
const TX = '9'.repeat(64);

function logIn(cred = OWN, network = 'Preprod'): void {
  walletStore.loggedWallet = { id: 7, chain: 'Cardano', network, type: 'Normal' } as never;
  walletStore.keys = { drep129: [{ cred, address: DREP_ID }], payment: [] } as never;
  walletStore.transactions = [] as never;
}

let lookup: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  resetOwnDRepForTests();
  logIn();
  lookup = vi.spyOn(blockchainApi, 'getDRepById').mockResolvedValue({ registered: true, drep_id: DREP_ID } as never);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('useOwnDRep', () => {
  it('knows nothing before a lookup, and asks nothing by being read', () => {
    const own = useOwnDRep();
    expect(own.standing.value).toEqual({ registered: null, source: 'none', directoryBehind: false });
    expect(own.registeredHint.value).toBeNull();
    expect(lookup).not.toHaveBeenCalled();
  });

  it('takes the directory’s answer, once, for every reader on the page', async () => {
    const page = useOwnDRep();
    const menu = useOwnDRep();
    await Promise.all([page.refresh(), page.refresh()]);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledWith(DREP_ID, 'Cardano', 'Preprod');
    expect(menu.standing.value).toEqual({ registered: true, source: 'directory', directoryBehind: false });
    expect(menu.record.value).toMatchObject({ drep_id: DREP_ID });
  });

  it('does not take a failed lookup for "not registered", and keeps what it had', async () => {
    const own = useOwnDRep();
    lookup.mockRejectedValueOnce(new Error('offline'));
    await own.refresh();
    expect(own.standing.value.registered).toBeNull();
    expect(own.lookup.value).toMatchObject({ loaded: false, failed: true });

    await own.refresh();
    expect(own.standing.value.registered).toBe(true);
    lookup.mockRejectedValueOnce(new Error('offline'));
    await own.refresh();
    expect(own.standing.value.registered).toBe(true);
    expect(own.lookup.value).toMatchObject({ loaded: true, failed: true });
  });

  it('is registered by the wallet’s own history while the directory still has no row', async () => {
    lookup.mockResolvedValue(null as never);
    const own = useOwnDRep();
    await own.refresh();
    expect(own.standing.value.registered).toBe(false);

    own.noteSubmission({ txId: TX, act: 'register', at: Date.now(), anchorHash: '11'.repeat(32) });
    expect(own.standing.value.registered).toBe(false);
    walletStore.transactions = [{ id: TX, tx_hash: TX, pending: false, block_height: 50, tx_timestamp: 1, cbor: null }] as never;
    expect(own.standing.value).toEqual({ registered: true, source: 'history', directoryBehind: true });
  });

  it('remembers its notes and the directory’s last answer across a reload, as a hint only', async () => {
    const before = useOwnDRep();
    await before.refresh();
    before.noteSubmission({ txId: TX, act: 'retire', at: Date.now() });

    // A reload: the page state is gone, what was remembered is not.
    const remembered = localStorage.getItem('gero.ownDRep.v1');
    resetOwnDRepForTests();
    localStorage.setItem('gero.ownDRep.v1', remembered!);
    logIn();
    const after = useOwnDRep();
    expect(after.registeredHint.value).toBe(true);
    // The gate of a transaction flow does not read the hint.
    expect(after.standing.value.registered).toBeNull();
    // And the note still speaks once its transaction is confirmed.
    walletStore.transactions = [{ id: TX, tx_hash: TX, pending: false, block_height: 50, tx_timestamp: 1, cbor: null }] as never;
    expect(after.standing.value).toMatchObject({ registered: false, source: 'history' });
    expect(after.registeredHint.value).toBe(false);
  });

  it('keeps one wallet’s answer away from another', async () => {
    const own = useOwnDRep();
    await own.refresh();
    expect(own.registeredHint.value).toBe(true);

    logIn('cd'.repeat(28));
    expect(own.standing.value.registered).toBeNull();
    expect(own.registeredHint.value).toBeNull();
    expect(own.record.value).toBeNull();

    logIn(OWN, 'Mainnet');
    expect(own.registeredHint.value).toBeNull();
    logIn();
    expect(own.registeredHint.value).toBe(true);
  });

  it('drops an answer that arrives after the wallet changed', async () => {
    let answer!: (record: unknown) => void;
    lookup.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }) as never);
    const own = useOwnDRep();
    const pending = own.refresh();
    logIn('cd'.repeat(28));
    answer({ registered: true });
    await pending;
    expect(own.standing.value.registered).toBeNull();
    expect(own.record.value).toBeNull();
  });

  it('is nothing at all for a wallet with no DRep key, or not on Cardano', async () => {
    walletStore.keys = { drep129: [], payment: [] } as never;
    const own = useOwnDRep();
    await own.refresh();
    expect(lookup).not.toHaveBeenCalled();
    expect(own.credentialHex.value).toBe('');

    logIn();
    walletStore.loggedWallet = { id: 7, chain: 'Bitcoin', network: 'Mainnet', type: 'Normal' } as never;
    await own.refresh();
    expect(lookup).not.toHaveBeenCalled();
    expect(own.registeredHint.value).toBeNull();
  });
});
