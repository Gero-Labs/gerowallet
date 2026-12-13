import { publicMessageText } from '@/shared/utils/cip20';
import { displayLabel } from '@/shared/gerovault/labels';
import type { NoteView } from '@/modules/gerovault/proposals/proposalClient';
import type { HistoryProposal } from './historyDisplay';

type NoteText = Pick<NoteView, 'text' | 'reference'> & Partial<Pick<NoteView, 'proof'>>;
export type MetadataNote = NoteText & Pick<NoteView, 'credential' | 'pending'>;

/** Tags are ordinary words in the sealed text, so every device can still read the whole note. */
const TAG = /^[\p{L}\p{N}][\p{L}\p{M}\p{N}_-]*$/u;

/** A separate tags input accepts "rent, Q1" or "#rent #Q1". Never silently discard a bad tag. */
export function parseTags(input: string): string[] | undefined {
  const tags = input.split(/[\s,]+/).filter(Boolean).map(word => word.replace(/^#/, ''));
  return tags.every(tag => TAG.test(tag)) ? [...new Set(tags)] : undefined;
}

/** Only whole hashtag words count. A transaction id followed by an output index is not a tag. */
function transactionTags(memo?: string, notes: readonly NoteText[] = []): string[] {
  const tags = new Set<string>();
  for (const text of [memo ?? '', ...notes.map(n => n.text)]) {
    for (const word of text.split(/[\s,]+/)) {
      if (word.startsWith('#') && TAG.test(word.slice(1))) tags.add(word.slice(1));
    }
  }
  return [...tags];
}

/** A compact hint below the transaction title. Keep the original amounts and title visible. */
export function metadataPreview(proposal: Pick<TransactionMetadata, 'memo' | 'reference'> | undefined, notes: readonly NoteText[]): string {
  if (!proposal && !notes.length) return '';
  const signed = notes.filter(n => !n.proof || n.proof === 'signed');
  const tags = transactionTags(proposal?.memo, signed);
  const reference = proposal?.reference ?? signed.find(n => n.reference)?.reference;
  return [reference, tags.length ? tags.map(tag => `#${tag}`).join(' ') : signed[0]?.text].filter(Boolean).map(displayLabel).join(' · ');
}

export interface TransactionMetadata {
  /** Public CIP-20 text stays separate from owner notes, tags and references. */
  readonly publicMessage?: readonly string[];
  readonly memo?: string;
  readonly reference?: string;
  readonly tags?: readonly string[];
  readonly notes?: readonly {
    readonly author?: string;
    readonly text: string;
    readonly reference?: string;
    readonly proof?: 'removed_device' | 'invalid';
    readonly pending?: true;
  }[];
}

/** One representation for ledger and tax downloads. Keep device and credential IDs out of files. */
export function metadataOf(
  proposal: Pick<HistoryProposal, 'memo' | 'reference'> | undefined,
  notes: readonly MetadataNote[] | undefined,
  ownerName: (credential: string) => string,
): TransactionMetadata {
  const tags = transactionTags(proposal?.memo, notes?.filter(n => !n.proof || n.proof === 'signed'));
  const comments = notes?.map(n => ({
    ...(n.proof && n.proof !== 'signed' ? { proof: n.proof } : { author: ownerName(n.credential) }),
    text: n.text,
    ...(n.reference ? { reference: n.reference } : {}),
    ...(n.pending ? { pending: n.pending } : {}),
  }));
  return {
    ...(proposal?.memo ? { memo: proposal.memo } : {}),
    ...(proposal?.reference ? { reference: proposal.reference } : {}),
    ...(tags.length ? { tags } : {}),
    ...(comments?.length ? { notes: comments } : {}),
  };
}

/** JSON keeps a comment's text from reading as another comment or author. */
export const notesText = (r: TransactionMetadata): string => (r.notes?.length ? JSON.stringify(r.notes) : '');

/** Deposits have no proposal. Keep their references easy to find outside the notes JSON as well. */
export function referencesText(r: TransactionMetadata): string {
  const refs = new Set<string>();
  if (r.reference) refs.add(r.reference);
  for (const n of r.notes ?? []) if (!n.proof && n.reference) refs.add(n.reference);
  return [...refs].join('; ');
}

/** Koinly has one description column. Tags are already in the original text. */
export const metadataDescription = (r: TransactionMetadata): string => [
  r.memo, r.reference, notesText(r), r.publicMessage?.length ? `CIP-20 · ${publicMessageText(r.publicMessage)}` : '',
].filter(Boolean).join(' · ');
