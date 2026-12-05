import { afterEach, describe, expect, it, vi } from 'vitest';
import { DappScore } from '@/models/cardano-shield-types';
import { PENDING_ACKNOWLEDGEMENT_SELECTOR, shieldRiskBadge, warningsBelow } from './approvalCues';

describe('shieldRiskBadge', () => {
  it.each([
    [DappScore.low, 'low'], ['low', 'low'], ['LOW', 'low'],
    [DappScore.medium, 'medium'], ['medium', 'medium'],
    [DappScore.high, 'high'], ['high', 'high'],
  ] as const)('reads %s as %s', (score, label) => {
    expect(shieldRiskBadge(score).label).toBe(label);
  });

  // A failed scan, a timeout or a score the wallet does not know is never shown as safe.
  it.each(['unknown', undefined, null, 7, 'safe'])('reads %s as unverified', (score) => {
    expect(shieldRiskBadge(score)).toEqual({ color: 'var(--g-text-3)', icon: 'mdi-shield-outline', label: 'unverified' });
  });

  it('colours the verdict with tokens, never a theme name (the card also writes it as inline CSS)', () => {
    for (const score of [DappScore.low, DappScore.medium, DappScore.high, 'unknown']) {
      expect(shieldRiskBadge(score).color).toMatch(/^var\(--g-[a-z0-9-]+\)$/);
    }
  });
});

// The markup the selectors are written against: TxApprovalIntents' rows and banners, and the popup's
// decode-failed banner.
const summary = () => {
  const root = document.createElement('div');
  root.innerHTML = `
    <div class="tx-intent-row" id="plain"><div class="white--text">Delegates</div></div>
    <div class="tx-intent-row" id="foreign-stake"><div class="error--text">Not your stake key</div></div>
    <div class="tx-intent-row" id="drep-vote"><span class="warning--text">As your DRep</span></div>
    <div class="tx-intent-row" id="burn"><i class="v-icon text-error"></i><div>Burns</div></div>
    <div class="tx-network-banner" id="network"><input type="checkbox" id="network-ack"></div>
    <div data-testid="tx-decode-failed-banner" id="decode"><input type="checkbox" id="decode-ack" checked></div>
    <input type="checkbox" id="unrelated">`;
  document.body.appendChild(root);
  return root;
};
afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('warningsBelow', () => {
  const placeAt = (tops: Record<string, number>) =>
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return { top: tops[this.id] ?? 0 } as DOMRect;
    });

  it('finds every warning row and banner, and no row that only informs', () => {
    const root = summary();
    placeAt({});
    expect(warningsBelow(root, -Infinity).map((warning) => warning.id)).toEqual(['foreign-stake', 'drep-vote', 'burn', 'network', 'decode']);
  });

  it('keeps only the warnings that start at or below the visible bottom, in document order', () => {
    const root = summary();
    placeAt({ 'foreign-stake': 120, 'drep-vote': 380, burn: 400, network: 520, decode: 700 });
    expect(warningsBelow(root, 400).map((warning) => warning.id)).toEqual(['burn', 'network', 'decode']);
    expect(warningsBelow(root, 800)).toEqual([]);
  });
});

describe('PENDING_ACKNOWLEDGEMENT_SELECTOR', () => {
  it('finds the first unticked acknowledgement, never a ticked one or a checkbox outside a banner', () => {
    const root = summary();
    expect(root.querySelector(PENDING_ACKNOWLEDGEMENT_SELECTOR)?.id).toBe('network-ack');
    (root.querySelector('#network-ack') as HTMLInputElement).checked = true;
    expect(root.querySelector(PENDING_ACKNOWLEDGEMENT_SELECTOR)).toBeNull();
    (root.querySelector('#decode-ack') as HTMLInputElement).checked = false;
    expect(root.querySelector(PENDING_ACKNOWLEDGEMENT_SELECTOR)?.id).toBe('decode-ack');
  });
});
