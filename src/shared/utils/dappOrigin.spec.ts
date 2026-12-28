import { describe, expect, it } from 'vitest';
import { dappOriginParts } from './dappOrigin';

const shown = (website: string) => {
  const { scheme, sub, root, port } = dappOriginParts(website);
  return scheme + sub + root + port;
};

describe('dappOriginParts', () => {
  it('tells scheme and port variants of a site apart', () => {
    const variants = ['https://app.dapp.example', 'http://app.dapp.example', 'https://app.dapp.example:8443'];
    expect(variants.map(shown)).toEqual(variants);
  });

  it('separates the registrable domain and drops the path', () => {
    expect(dappOriginParts('https://pay.site.co.uk/a?b=1')).toEqual({ scheme: 'https://', sub: 'pay.', root: 'site.co.uk', port: '', suspicious: false });
  });

  it('keeps a plain name, and copes with nothing', () => {
    expect(shown('CIP-45')).toBe('CIP-45');
    expect(shown('')).toBe('');
  });

  it('flags punycode and non-ASCII hosts', () => {
    expect(dappOriginParts('https://xn--pple-43d.com').suspicious).toBe(true);
    expect(dappOriginParts('https://аpple.com').suspicious).toBe(true);
  });
});
