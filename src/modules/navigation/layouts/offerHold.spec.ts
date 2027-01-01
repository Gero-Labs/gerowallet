// The layout's self-opening offers wait while a page holds a transaction review.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { holdsOffers } from './offerHold';

const layout = readFileSync(resolve(__dirname, 'ContentLayout.vue'), 'utf8').replace(/\r\n/g, '\n');
const suppressedOf = (tag: string) => layout.match(new RegExp('<' + tag + '\\s[^>]*?:suppressed="([^"]*)"'))?.[1] ?? '';

describe('offers held back on a page with a transaction review', () => {
  it('holds them on the developer tools, where an imported transaction is reviewed and signed', () => {
    expect(holdsOffers('devTools')).toBe(true);
  });

  it('holds nothing anywhere else, or for a route with no name', () => {
    for (const name of ['dashboard', 'transactions', 'staking', 'governanceMe', '', undefined, null, Symbol('devTools')]) {
      expect(holdsOffers(name)).toBe(false);
    }
  });

  // Seen on preprod on 2026-12-22: "Turn on wallet alerts?" opened over the import review a few
  // seconds after a fresh wallet's first unlock and covered its tick box.
  it.each(['NotifyIntroPrompt', 'RatingPrompt'])('keeps %s closed on such a page', (tag) => {
    expect(suppressedOf(tag)).toContain("holdsOffers(vmProxy.$route.name)");
  });

  it('imports the rule it uses', () => {
    expect(layout).toMatch(/import \{ holdsOffers \} from '\.\/offerHold';/);
  });
});
