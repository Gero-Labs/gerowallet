/**
 * The rationale a DRep attaches to its own vote (CIP-136): a link to a document it already
 * published and the blake2b-256 of that document. The wallet writes no document and pins none; it
 * takes the pair and makes sure, before anything is signed, that the pair is true.
 *
 * ## Why the link is fetched before signing
 *
 * The anchor is permanent, and it is checked by everyone who reads the vote: an explorer fetches
 * the link, hashes what it gets and shows the rationale as unverified when the two differ. A typo
 * in the link, a file edited after it was hashed, or a host that serves something else (a web page
 * around the file instead of the file) all end there, and a second vote is the only repair. So the
 * wallet does what the explorers will do, first, and does not build the vote when it fails.
 *
 * The fetch is `loadRationale`'s: through gero-backend (`/api/anchor`, the IPFS proxy), the bytes
 * as served, hashed on this device. The same code reads everyone else's rationales, so a document
 * this accepts is one the wallet will show as verified afterwards.
 */
import { loadRationale } from '@/modules/governance/dialogs/rationaleDoc';
import { isAnchorLink, readAnchorInput, type AnchorInput, type AnchorScheme } from '@/shared/utils/anchorInput';

/** What the wallet's own vote takes as a link: what it can also fetch and check. */
export const VOTE_ANCHOR_SCHEMES: readonly AnchorScheme[] = ['https', 'ipfs'];

/** Where the hash in the form came from. A hash read from the link belongs to that link only. */
export type HashSource = '' | 'file' | 'link';

/** One action's rationale, as typed and as kept once it is attached. Both fields empty is none. */
export interface RationaleDraft {
  url: string;
  hash: string;
  source: HashSource;
}

export function emptyRationale(): RationaleDraft {
  return { url: '', hash: '', source: '' };
}

/**
 * Why a rationale cannot go on the vote. Each maps to one line of copy:
 * `link`: not an https or ipfs link within 128 bytes · `linkMissing`: a hash with no link ·
 * `mismatch`: the document at the link is not the one hashed · `unreachable`: the wallet could not
 * fetch it · `oversize`: over the size the wallet reads · `empty`: nothing in it.
 */
export type RationaleProblem = 'link' | 'linkMissing' | 'mismatch' | 'unreachable' | 'oversize' | 'empty';

export type HashAtLink = { ok: true; hash: string } | { ok: false; problem: RationaleProblem };

export type RationaleCheck =
  /**
   * `anchor: null` (and no `source`) is no rationale: the vote is built exactly as before.
   * Otherwise the document at the link hashes to `anchor.dataHash` right now, and `source` says
   * whether that hash came from the voter's file or from the link itself.
   */
  | { ok: true; anchor: AnchorInput | null; source: HashSource }
  | { ok: false; problem: RationaleProblem };

const FAILURES: Record<'oversize' | 'network' | 'empty', RationaleProblem> = {
  oversize: 'oversize',
  network: 'unreachable',
  empty: 'empty',
};

/** Fetch the document at `url` and hash the bytes that arrive. */
export async function hashAtLink(url: string, fetchImpl?: typeof fetch): Promise<HashAtLink> {
  const link = url.trim();
  if (!isAnchorLink(link, VOTE_ANCHOR_SCHEMES)) return { ok: false, problem: 'link' };
  const result = await loadRationale({ url: link, hash: null, fetchImpl });
  if (result.status === 'failed') return { ok: false, problem: FAILURES[result.reason] };
  return { ok: true, hash: result.hash };
}

/**
 * The check that stands between the form and the vote, run when the reasons are attached and again
 * when the vote is reviewed (a host can change what it serves in between). An empty draft is no
 * rationale. A link with no hash yet is hashed from the link (the same as pressing "Read it from
 * the link"). A link with a hash is fetched again now, and anything but the same bytes refuses.
 */
export async function checkRationale(draft: RationaleDraft, fetchImpl?: typeof fetch): Promise<RationaleCheck> {
  const url = draft.url.trim();
  const hash = draft.hash.trim().toLowerCase();
  if (!url && !hash) return { ok: true, anchor: null, source: '' };
  if (!url) return { ok: false, problem: 'linkMissing' };

  if (!hash) {
    const read = await hashAtLink(url, fetchImpl);
    if (read.ok === false) return read;
    return { ok: true, anchor: { url, dataHash: read.hash }, source: 'link' };
  }

  const typed = readAnchorInput(url, hash, VOTE_ANCHOR_SCHEMES);
  // The hash in the form is one this wallet computed, so a refusal here is the link's.
  if (typed.ok === false || !typed.anchor) return { ok: false, problem: 'link' };
  const result = await loadRationale({ url: typed.anchor.url, hash: typed.anchor.dataHash, fetchImpl });
  if (result.status === 'failed') return { ok: false, problem: FAILURES[result.reason] };
  if (result.status !== 'verified') return { ok: false, problem: 'mismatch' };
  return { ok: true, anchor: typed.anchor, source: draft.source === 'link' ? 'link' : 'file' };
}

/** The i18n key of a problem's line of copy. */
export function rationaleProblemKey(problem: RationaleProblem): string {
  return `governance.voteReasons.problem.${problem}`;
}
