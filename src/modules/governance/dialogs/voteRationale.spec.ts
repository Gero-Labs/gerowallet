// The check between the rationale form and the vote, without a DOM: a vote carries an anchor only
// when the document at its link, fetched now, is the one its hash is of.
import { describe, expect, it, vi } from 'vitest';
import { blake2bHex } from 'blakejs';
import { checkRationale, emptyRationale, hashAtLink, rationaleProblemKey, type RationaleDraft } from './voteRationale';

const LINK = 'https://raw.githubusercontent.com/example/drep/main/votes/1-no.jsonld';
const CID = 'bafybeickzy3mupolsvukd2pt7huyba7a3wkln7vcfr47wnjkna7no6g72u';
const DOC = new TextEncoder().encode('{"body":{"comment":"We vote no, and here is why."}}');
const OTHER = new TextEncoder().encode('{"body":{"comment":"We vote no, and here is why!"}}');
const hashOf = (bytes: Uint8Array): string => blake2bHex(bytes, undefined, 32);

function serving(bytes: Uint8Array, options: { ok?: boolean; status?: number } = {}) {
  return vi.fn().mockResolvedValue({
    ok: options.ok ?? true,
    status: options.status ?? 200,
    headers: { get: () => null },
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  }) as unknown as typeof fetch;
}

const draft = (over: Partial<RationaleDraft> = {}): RationaleDraft => ({ ...emptyRationale(), ...over });

describe('checkRationale', () => {
  it('is no rationale, and no request, when the form is empty', async () => {
    const fetchImpl = serving(DOC);
    expect(await checkRationale(emptyRationale(), fetchImpl)).toEqual({ ok: true, anchor: null, source: '' });
    expect(await checkRationale(draft({ url: '   ', hash: ' ' }), fetchImpl)).toEqual({ ok: true, anchor: null, source: '' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('accepts a file whose bytes the link serves, and names the pair that goes on chain', async () => {
    const fetchImpl = serving(DOC);
    expect(await checkRationale(draft({ url: ` ${LINK} `, hash: hashOf(DOC).toUpperCase(), source: 'file' }), fetchImpl)).toEqual({
      ok: true,
      anchor: { url: LINK, dataHash: hashOf(DOC) },
      source: 'file',
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('refuses a file the link does not serve: one changed byte is another document', async () => {
    expect(await checkRationale(draft({ url: LINK, hash: hashOf(OTHER), source: 'file' }), serving(DOC))).toEqual({
      ok: false,
      problem: 'mismatch',
    });
  });

  it('refuses a hash read from the link earlier when the link serves something else now', async () => {
    expect(await checkRationale(draft({ url: LINK, hash: hashOf(DOC), source: 'link' }), serving(OTHER))).toEqual({
      ok: false,
      problem: 'mismatch',
    });
  });

  it('hashes the document at the link when no file was chosen', async () => {
    expect(await checkRationale(draft({ url: LINK }), serving(DOC))).toEqual({
      ok: true,
      anchor: { url: LINK, dataHash: hashOf(DOC) },
      source: 'link',
    });
  });

  it('takes an ipfs link', async () => {
    const fetchImpl = serving(DOC);
    const check = await checkRationale(draft({ url: `ipfs://${CID}`, hash: hashOf(DOC), source: 'file' }), fetchImpl);
    expect(check).toEqual({ ok: true, anchor: { url: `ipfs://${CID}`, dataHash: hashOf(DOC) }, source: 'file' });
    expect(String(vi.mocked(fetchImpl).mock.calls[0][0])).toContain(CID);
  });

  it.each([
    ['plain http', 'http://example.org/why.jsonld'],
    ['over 128 characters', `https://example.org/${'a'.repeat(109)}`],
    ['not a link', 'my reasons'],
  ])('refuses a link that is %s without fetching it, with or without a hash', async (_, url) => {
    const fetchImpl = serving(DOC);
    expect(await checkRationale(draft({ url, hash: hashOf(DOC), source: 'file' }), fetchImpl)).toEqual({ ok: false, problem: 'link' });
    expect(await checkRationale(draft({ url }), fetchImpl)).toEqual({ ok: false, problem: 'link' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('refuses a hash with no link', async () => {
    expect(await checkRationale(draft({ hash: hashOf(DOC), source: 'file' }), serving(DOC))).toEqual({ ok: false, problem: 'linkMissing' });
  });

  it('refuses when the link cannot be read, is too large or holds nothing: nothing was checked', async () => {
    const chosen = draft({ url: LINK, hash: hashOf(DOC), source: 'file' });
    expect(await checkRationale(chosen, serving(DOC, { ok: false, status: 404 }))).toEqual({ ok: false, problem: 'unreachable' });
    expect(await checkRationale(chosen, vi.fn().mockRejectedValue(new Error('offline')) as unknown as typeof fetch)).toEqual({ ok: false, problem: 'unreachable' });
    expect(await checkRationale(chosen, serving(DOC, { ok: false, status: 413 }))).toEqual({ ok: false, problem: 'oversize' });
    expect(await checkRationale(chosen, serving(new Uint8Array()))).toEqual({ ok: false, problem: 'empty' });
    expect(await checkRationale(draft({ url: LINK }), serving(DOC, { ok: false, status: 500 }))).toEqual({ ok: false, problem: 'unreachable' });
  });
});

describe('hashAtLink', () => {
  it('gives the hash of the bytes as served', async () => {
    expect(await hashAtLink(LINK, serving(DOC))).toEqual({ ok: true, hash: hashOf(DOC) });
  });

  it('does not fetch a link a vote could not carry', async () => {
    const fetchImpl = serving(DOC);
    expect(await hashAtLink('http://example.org/why.jsonld', fetchImpl)).toEqual({ ok: false, problem: 'link' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('a problem\'s copy', () => {
  it('has one key per problem', () => {
    expect(rationaleProblemKey('mismatch')).toBe('governance.voteReasons.problem.mismatch');
  });
});
