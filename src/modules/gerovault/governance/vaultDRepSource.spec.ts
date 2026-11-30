// The vault's DRep read from Koios (GV-93): the record vaultDRepStatusOf reads, from drep_info and
// drep_votes, with each vote under both id forms; null for a DRep the chain has never seen.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const http = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn(), created: [] as unknown[] }));
vi.mock('axios', () => ({
  default: { create: (config: unknown) => { http.created.push(config); return { post: http.post, get: http.get }; } },
}));

import { Network } from '@/models/types';
import { koiosDRepSource } from './vaultDRepSource';
import { vaultDRepStatusOf, vaultVoteOn } from './drepModel';

const DREP = 'drep1yvyjr88fyprsyc00tzalx5dj9wd8mnm94tsle9afz8eyeysgwk48r';
const TX = 'cd'.repeat(32);

beforeEach(() => {
  http.post.mockReset();
  http.get.mockReset();
  http.created.length = 0;
});

describe('the vault DRep from Koios', () => {
  it('reads a registered DRep, its deposit and its votes', async () => {
    http.post.mockResolvedValue({ data: [{ drep_status: 'registered', deposit: '500000000' }] });
    http.get.mockResolvedValue({ data: [{ proposal_id: 'gov_action1abc', proposal_tx_hash: TX, proposal_index: 2, vote: 'Yes', block_time: 5 }] });
    const record = await koiosDRepSource(Network.PREPROD)(DREP);
    expect(http.created[0]).toMatchObject({ baseURL: 'https://preprod.koios.rest/api/v1' });
    expect(http.post).toHaveBeenCalledWith('/drep_info', { _drep_ids: [DREP] });
    expect(http.get).toHaveBeenCalledWith('/drep_votes', { params: { _drep_id: DREP } });
    const status = vaultDRepStatusOf(record);
    expect(status).toMatchObject({ registered: true, depositLovelace: 500_000_000n });
    expect(vaultVoteOn(status, { govActionId: 'x', txHash: TX, index: 2 })).toBe('yes');
    expect(vaultVoteOn(status, { govActionId: 'GOV_ACTION1ABC', txHash: 'ef'.repeat(32), index: 0 })).toBe('yes');
  });

  it('gives null for a DRep the chain has never seen, and reads a retired one as not registered', async () => {
    http.post.mockResolvedValueOnce({ data: [] });
    expect(await koiosDRepSource(Network.PREPROD)(DREP)).toBeNull();
    expect(http.get).not.toHaveBeenCalled();
    http.post.mockResolvedValueOnce({ data: [{ drep_status: 'retired', deposit: '0' }] });
    http.get.mockResolvedValueOnce({ data: [] });
    expect(vaultDRepStatusOf(await koiosDRepSource(Network.PREPROD)(DREP))).toMatchObject({ registered: false, depositLovelace: null });
  });

  it('refuses an answer that does not read, and a network it has no reader for', async () => {
    http.post.mockResolvedValueOnce({ data: { message: 'error' } });
    await expect(koiosDRepSource(Network.PREPROD)(DREP)).rejects.toThrow();
    await expect(koiosDRepSource('somewhere')(DREP)).rejects.toThrow();
  });
});
