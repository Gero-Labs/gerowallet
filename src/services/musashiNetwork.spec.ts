import { afterEach, describe, expect, it, vi } from 'vitest';
import { Blockchain, Network, Provider } from '@/models/types';
import { nexusCollateralApi } from '@/api/nexus-collateral-api';
import { Api } from '@/api/api';
import { backendSource } from '@/shared/utils/provenInputs';
import { getExplorerUrl } from '@/shared/utils/explorer';
import { nexusTxApi, toNexusNetwork } from '@/api/nexus-tx-api';
import webSocketService from '@/services/websocket.service';

vi.mock('@/stores/midnightStore', () => ({ midnightStore: { chainIdentity: null, lastMidnightTxId: null } }));

afterEach(() => {
  webSocketService.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Musashi watch-wallet isolation', () => {
  it('asks the dedicated provider for CBOR and never submits', async () => {
    const api = new Api({ chain: Blockchain.CARDANO, network: Network.MUSASHI }, Provider.NEXUS);
    expect(api.axiosInstance.defaults.baseURL).toBe('http://127.0.0.1:18081');
    const post = vi.spyOn(api.axiosInstance, 'post').mockResolvedValue({ data: [] });
    await api.getTransactionsCbor(['hash']);
    expect(post).toHaveBeenCalledWith('/api/transactions/cbor?chain=CARDANO&network=MUSASHI&provider=NEXUS', ['hash']);
    await expect(api.submitTx('00')).rejects.toThrow('cannot submit');
    await expect(nexusTxApi.buildTransferTx({} as never, Network.MUSASHI)).rejects.toThrow('cannot build');
    expect(post).toHaveBeenCalledTimes(1);
    await expect(nexusCollateralApi.lend('cardano-musashi')).rejects.toThrow('Collateral is unavailable');
    expect(toNexusNetwork(Network.MUSASHI)).toBe('cardano-musashi');
    expect(getExplorerUrl(Blockchain.CARDANO, 'abc#0', 'tx', Network.MUSASHI)).toBe('https://kleioscan.com/#/musashi/tx/abc');
  });

  it('resolves a proof through the same local backend', async () => {
    const request = vi.fn().mockResolvedValue({ ok: true, json: async () => [{ tx_hash: 'ab', cbor: '1234' }] });
    expect((await backendSource(Network.MUSASHI, request)(['ab'])).get('ab')).toBe('1234');
    expect(request.mock.calls[0][0]).toBe('http://127.0.0.1:18081/api/transactions/cbor?chain=CARDANO&network=MUSASHI');
  });

  it('subscribes on the isolated socket and resubscribes after a rollback', async () => {
    const send = vi.fn();
    let socket: { url: string; onopen?: () => void; onmessage?: (event: { data: string }) => Promise<void> } | undefined;
    class MockSocket {
      static OPEN = 1;
      readyState = 1;
      send = send;
      close = vi.fn();
      constructor(public url: string) { socket = this; }
    }
    vi.stubGlobal('WebSocket', MockSocket);
    const onSync = vi.fn().mockResolvedValue(undefined);
    const onRollback = vi.fn().mockResolvedValue(undefined);
    webSocketService.connect('CARDANO', 'MUSASHI', 'stake_test1abc', 99, {
      onSync, onRollback, onForceResync: vi.fn(),
    });
    expect(socket?.url).toBe('ws://127.0.0.1:18082/ws/sync');
    socket?.onopen?.();
    expect(send.mock.calls.map(([frame]) => JSON.parse(frame))).toContainEqual(
      expect.objectContaining({ network: 'MUSASHI', chain: 'CARDANO' }),
    );
    const receive = async (data: object) => socket?.onmessage?.({ data: JSON.stringify(data) });
    const parent = { type: 'SYNC', block: { height: 99, hash: 'parent' }, utxos: [] };
    const payment = { type: 'SYNC', block: { height: 100, hash: 'payment' } };
    await receive(parent);
    await receive(payment);
    await receive(payment);
    await vi.waitFor(() => expect(onSync).toHaveBeenCalledTimes(2));
    await receive({ type: 'ROLLBACK', rollbackToHeight: 99, rollbackToSlot: 101 });
    await vi.waitFor(() => expect(onRollback).toHaveBeenCalledOnce());
    expect(send.mock.calls.filter(([frame]) => JSON.parse(frame).type === 'SUBSCRIBE')).toHaveLength(2);
    expect(JSON.parse(send.mock.calls.at(-1)![0])).toMatchObject({ network: 'MUSASHI', lastSyncedBlock: 99 });
    await receive(parent);
    await receive(payment);
    await vi.waitFor(() => expect(onSync).toHaveBeenCalledTimes(4));
  });
});
