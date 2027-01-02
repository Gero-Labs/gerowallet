/**
 * A governance anchor as a person gives it: a link to a document they host and the blake2b-256 of
 * that document's bytes. One reader for every place that takes one by hand (the vault's DRep
 * certificates and votes, the wallet's own vote), so they agree on what is refused.
 *
 * The limit on the link is the ledger's (`url = tstr .size (0..128)`): 128 BYTES of UTF-8, which a
 * node enforces at submission. A link of 128 characters that holds a non-ASCII one is over it.
 */
import { anchorHashOfBytes } from '@/shared/utils/cip119';
import { MAX_ANCHOR_URL_LENGTH } from '@/shared/gerovault/decode/governance';

export interface AnchorInput {
  readonly url: string;
  /** blake2b-256 of the document's bytes, lower-case hex. */
  readonly dataHash: string;
}

/** The schemes a caller takes. `https` alone is the vault's rule; the wallet's own vote also takes `ipfs`. */
export type AnchorScheme = 'https' | 'ipfs';

export type AnchorRead =
  | { readonly ok: true; readonly anchor?: AnchorInput }
  | { readonly ok: false; readonly problem: 'incomplete' | 'url' | 'hash' };

const HASH = /^[0-9a-f]{64}$/;

/** True for a link an anchor may carry: one of `schemes`, no white space, within the ledger's limit. */
export function isAnchorLink(url: string, schemes: readonly AnchorScheme[] = ['https']): boolean {
  const u = (url ?? '').trim();
  if (!u || u.length > MAX_ANCHOR_URL_LENGTH) return false;
  if (new TextEncoder().encode(u).length > MAX_ANCHOR_URL_LENGTH) return false;
  // Lower-case schemes only, as published links are written: the fetch path reads them that way.
  return schemes.some(scheme => u.startsWith(`${scheme}://`)) && /^[a-z]+:\/\/[^\s]+$/.test(u);
}

/**
 * An anchor as typed: both fields empty is none; one alone, a link of another scheme or over the
 * limit, or a hash that is not 32 bytes of hex is refused.
 */
export function readAnchorInput(url: string, hash: string, schemes: readonly AnchorScheme[] = ['https']): AnchorRead {
  const u = (url ?? '').trim();
  const h = (hash ?? '').trim().toLowerCase();
  if (!u && !h) return { ok: true };
  if (!u || !h) return { ok: false, problem: 'incomplete' };
  if (!isAnchorLink(u, schemes)) return { ok: false, problem: 'url' };
  if (!HASH.test(h)) return { ok: false, problem: 'hash' };
  return { ok: true, anchor: { url: u, dataHash: h } };
}

/** The blake2b-256 of a chosen file, computed here: the file never leaves this device. */
export async function anchorHashOfFile(file: Blob): Promise<string> {
  return anchorHashOfBytes(new Uint8Array(await file.arrayBuffer()));
}
