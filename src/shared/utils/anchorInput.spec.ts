// An anchor as a person gives it, for the vault's votes (https only) and the wallet's own vote
// (https or ipfs): what is taken, what is refused, and the hash of a chosen file.
import { describe, expect, it } from 'vitest';
import { blake2bHex } from 'blakejs';
import { anchorHashOfFile, isAnchorLink, readAnchorInput } from './anchorInput';

const HASH = 'ab'.repeat(32);
const CID = 'bafybeickzy3mupolsvukd2pt7huyba7a3wkln7vcfr47wnjkna7no6g72u';

describe('a link an anchor may carry', () => {
  it('is https by default, and ipfs only where the caller takes it', () => {
    expect(isAnchorLink('https://example.org/why.jsonld')).toBe(true);
    expect(isAnchorLink(`ipfs://${CID}`)).toBe(false);
    expect(isAnchorLink(`ipfs://${CID}`, ['https', 'ipfs'])).toBe(true);
  });

  it.each([
    ['plain http', 'http://example.org/why.jsonld'],
    ['another scheme', 'javascript://example.org/%0aalert(1)'],
    ['no scheme', 'example.org/why.jsonld'],
    ['white space inside', 'https://example.org/my reasons.jsonld'],
    ['a scheme and nothing else', 'https://'],
    ['upper case in the scheme', 'HTTPS://example.org/why.jsonld'],
    ['nothing', '   '],
  ])('refuses %s', (_, url) => {
    expect(isAnchorLink(url, ['https', 'ipfs'])).toBe(false);
  });

  it('takes 128 characters and refuses 129: the ledger\'s limit', () => {
    const at = `https://example.org/${'a'.repeat(108)}`;
    expect(at).toHaveLength(128);
    expect(isAnchorLink(at)).toBe(true);
    expect(isAnchorLink(`${at}a`)).toBe(false);
  });

  it('counts the limit in bytes, as a node does: 128 characters holding a two-byte one are over it', () => {
    const url = `https://example.org/${'a'.repeat(107)}é`;
    expect(url).toHaveLength(128);
    expect(new TextEncoder().encode(url)).toHaveLength(129);
    expect(isAnchorLink(url)).toBe(false);
  });
});

describe('an anchor as typed', () => {
  it('is none when both fields are empty, and the trimmed pair with a lower-case hash otherwise', () => {
    expect(readAnchorInput('', '  ')).toEqual({ ok: true });
    expect(readAnchorInput(` ipfs://${CID} `, HASH.toUpperCase(), ['https', 'ipfs'])).toEqual({
      ok: true,
      anchor: { url: `ipfs://${CID}`, dataHash: HASH },
    });
  });

  it('refuses half a pair, a link the caller does not take, and a hash that is not 32 bytes', () => {
    expect(readAnchorInput('https://example.org/a', '')).toEqual({ ok: false, problem: 'incomplete' });
    expect(readAnchorInput('', HASH)).toEqual({ ok: false, problem: 'incomplete' });
    expect(readAnchorInput(`ipfs://${CID}`, HASH)).toEqual({ ok: false, problem: 'url' });
    expect(readAnchorInput('http://example.org/a', HASH, ['https', 'ipfs'])).toEqual({ ok: false, problem: 'url' });
    expect(readAnchorInput('https://example.org/a', `${HASH}00`)).toEqual({ ok: false, problem: 'hash' });
  });
});

describe('the hash of a chosen file', () => {
  it('is the blake2b-256 of its bytes as they are, not of its text re-encoded', async () => {
    // A byte-order mark and a CRLF: both are lost by a decode and re-encode, and both are hashed.
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('{"body":{"comment":"why"}}\r\n')]);
    const file = { arrayBuffer: async () => bytes.buffer } as unknown as Blob;
    expect(await anchorHashOfFile(file)).toBe(blake2bHex(bytes, undefined, 32));
  });
});
