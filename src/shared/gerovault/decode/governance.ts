import { decodeHash28 } from './address';
import { fromHex, isNull, readArray, readBytes, readDistinctMap, readText, readUint, toHex, type Bytes } from './cbor';
import type { DecodeContext } from './context';
import { FieldRefusal } from './refusals';

/**
 * Conway governance in a vault body (GV-93): the anchors DRep certificates and votes carry, and the
 * voting procedures (body key 19). Rendered strictly, as every other field: a voter, an action id or
 * a vote that does not read is `field_malformed`. Which voter a vault may vote as is the review's
 * rule (only its own DRep script), not the decoder's.
 */

/** The ledger's limit on an anchor URL (`url = tstr .size (0..128)`). */
export const MAX_ANCHOR_URL_LENGTH = 128;

export interface AnchorView {
  url: string;
  /** blake2b-256 of the document, lower-case hex. */
  dataHash: string;
}

export type VoteChoice = 'no' | 'yes' | 'abstain';

export interface VoterView {
  kind: 'committee_key' | 'committee_script' | 'drep_key' | 'drep_script' | 'pool';
  /** The voter's key or script hash, lower-case hex. */
  hash: string;
}

export interface VoteView {
  voter: VoterView;
  /** The governance action voted on: the transaction that proposed it, and its index there. */
  actionTxId: string;
  actionIndex: number;
  vote: VoteChoice;
  anchor: AnchorView | null;
}

const VOTER_KINDS: readonly VoterView['kind'][] = ['committee_key', 'committee_script', 'drep_key', 'drep_script', 'pool'];
const VOTES: readonly VoteChoice[] = ['no', 'yes', 'abstain'];

/** `anchor / null`: `[url, data_hash]`. */
export function decodeAnchor(item: Bytes, path: string): AnchorView | null {
  if (isNull(item)) return null;
  const parts = readArray(item, path);
  if (parts.length !== 2) throw new FieldRefusal('field_malformed', path, 'anchor');
  const url = readText(parts[0], `${path}.url`);
  if (url.length > MAX_ANCHOR_URL_LENGTH) throw new FieldRefusal('field_malformed', `${path}.url`, 'anchor_url_too_long');
  return { url, dataHash: toHex(readBytes(parts[1], `${path}.data_hash`, 32)) };
}

function decodeVoter(item: Bytes, path: string): VoterView {
  const parts = readArray(item, path);
  if (parts.length !== 2) throw new FieldRefusal('field_malformed', path, 'voter');
  const tag = readUint(parts[0], path);
  if (tag > 4n) throw new FieldRefusal('field_malformed', path, 'voter');
  return { kind: VOTER_KINDS[Number(tag)], hash: decodeHash28(parts[1], path) };
}

function decodeActionId(item: Bytes, path: string): { actionTxId: string; actionIndex: number } {
  const parts = readArray(item, path);
  if (parts.length !== 2) throw new FieldRefusal('field_malformed', path, 'gov_action_id');
  const index = readUint(parts[1], path);
  if (index > 0xffffn) throw new FieldRefusal('field_malformed', path, 'gov_action_index');
  return { actionTxId: toHex(readBytes(parts[0], path, 32)), actionIndex: Number(index) };
}

function decodeProcedure(item: Bytes, path: string): { vote: VoteChoice; anchor: AnchorView | null } {
  const parts = readArray(item, path);
  if (parts.length !== 2) throw new FieldRefusal('field_malformed', path, 'voting_procedure');
  const vote = readUint(parts[0], path);
  if (vote > 2n) throw new FieldRefusal('field_malformed', path, 'vote');
  return { vote: VOTES[Number(vote)], anchor: decodeAnchor(parts[1], `${path}.anchor`) };
}

/** Body key 19: `{ + voter => { + gov_action_id => voting_procedure } }`, each vote rendered on its own. */
export function decodeVotingProcedures(item: Bytes, path: string, ctx: DecodeContext): VoteView[] {
  const votes: VoteView[] = [];
  const voters = readDistinctMap(item, path, (key) => toHex(key));
  if (voters.length === 0) throw new FieldRefusal('field_malformed', path, 'empty');
  voters.forEach(([voterKey, procedures], v) => {
    const at = `${path}[${v}]`;
    ctx.refusals.guard(at, () => {
      const voter = decodeVoter(fromHex(voterKey), at);
      const actions = readDistinctMap(procedures, at, (key) => toHex(key));
      if (actions.length === 0) throw new FieldRefusal('field_malformed', at, 'empty');
      actions.forEach(([actionKey, procedure], a) => {
        const actionPath = `${at}[${a}]`;
        const view = ctx.refusals.guard(actionPath, () => ({
          voter,
          ...decodeActionId(fromHex(actionKey), actionPath),
          ...decodeProcedure(procedure, actionPath),
        }));
        if (view) votes.push(view);
      });
      return true;
    });
  });
  return votes;
}
