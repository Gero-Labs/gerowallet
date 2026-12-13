/**
 * The vault's DRep as the chain has it now, read from Koios (`drep_info`, `drep_votes`), as the SPO
 * dashboard reads pools. Not gero-backend's `/api/dreps/{id}`: that table is refreshed by a sweep
 * every few hours, so a vault that just registered read as unregistered there (found on the GV-93
 * preprod run: still a 404 after the registration was on chain), and its new votes went unmarked.
 *
 * Answers the record `vaultDRepStatusOf` reads: `{ registered, deposit, active, expires_epoch_no,
 * votes }`, or null for a DRep the chain has never seen. Each vote carries both id forms (CIP-129 as
 * `proposal_id`, `<txHash>#<index>` as `proposal_ref`) and its rationale link.
 * A display and a builder input, never proof: the ledger refuses a second registration, and a
 * retirement that does not refund exactly the deposit paid.
 */
import axios from 'axios';
import { KOIOS_URLS } from '@/api/spo-api';

export type DRepSource = (drepId: string) => Promise<unknown>;

interface KoiosVote {
  readonly proposal_id?: unknown;
  readonly proposal_tx_hash?: unknown;
  readonly proposal_index?: unknown;
  readonly vote?: unknown;
  readonly block_time?: unknown;
  readonly meta_url?: unknown;
}

export function koiosDRepSource(network: string): DRepSource {
  return async drepId => {
    const baseURL = KOIOS_URLS[network];
    if (!baseURL) throw new Error('No chain reader for this network');
    const client = axios.create({ baseURL, timeout: 15_000, headers: { 'Content-Type': 'application/json' } });
    const { data: infos } = await client.post('/drep_info', { _drep_ids: [drepId] });
    if (!Array.isArray(infos)) throw new TypeError('The DRep record does not read');
    const info = infos[0] as { drep_status?: unknown; deposit?: unknown; active?: unknown; expires_epoch_no?: unknown } | undefined;
    if (!info) return null;
    const { data: votes } = await client.get('/drep_votes', { params: { _drep_id: drepId } });
    const rows = (Array.isArray(votes) ? votes : []) as KoiosVote[];
    return {
      registered: info.drep_status === 'registered',
      deposit: info.deposit,
      active: info.active,
      expires_epoch_no: info.expires_epoch_no,
      votes: rows.map(v => ({
        proposal_id: v.proposal_id,
        proposal_ref: typeof v.proposal_tx_hash === 'string' && Number.isSafeInteger(v.proposal_index) ? `${v.proposal_tx_hash}#${String(v.proposal_index)}` : undefined,
        vote: v.vote,
        block_time: v.block_time,
        meta_url: v.meta_url,
      })),
    };
  };
}
