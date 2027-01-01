import { describe, expect, it } from 'vitest';
import { DappScore, type ScanReason } from '@/models/cardano-shield-types';
import { highRiskBannerKey, highRiskTextKey, ownOutputPositions, shieldReasons } from './shieldScan';

const keys = (reasons: unknown, score: unknown = 'high') =>
  shieldReasons({ score, reasons: reasons as ScanReason[] }).map(({ key }) => key);

describe('ownOutputPositions', () => {
  it('gives the positions of the own outputs in the transaction', () => {
    expect(ownOutputPositions([{ isOwn: false }, { isOwn: true }, { isOwn: false }, { isOwn: true }])).toEqual([1, 3]);
  });

  it('names none when no output is the wallet\'s own, or there is no summary', () => {
    expect(ownOutputPositions([{ isOwn: false }])).toBeUndefined();
    expect(ownOutputPositions(undefined)).toBeUndefined();
  });
});

describe('shieldReasons', () => {
  it('turns each code into its sentence, with its share', () => {
    expect(shieldReasons({
      score: 'high',
      reasons: [{ code: 'drains_wallet', share: 95 }, { code: 'receives_nothing' }],
    })).toEqual([
      { key: 'signTx.reason.sendsShare', params: { share: 95 } },
      { key: 'signTx.reason.receivesNothing', params: {} },
    ]);
    expect(keys([{ code: 'sends_large_share', share: 60 }])).toEqual(['signTx.reason.sendsShare']);
    expect(keys([{ code: 'sends_collectibles' }])).toEqual(['signTx.reason.sendsCollectibles']);
    expect(keys([{ code: 'unproven_own_address', share: 50 }])).toEqual(['signTx.reason.unprovenOwnAddress']);
    expect(keys([{ code: 'unreadable_order', share: 50 }])).toEqual(['signTx.reason.unreadableOrder']);
    expect(shieldReasons({ score: 'medium', reasons: [{ code: 'receives_little', share: 95 }] }))
      .toEqual([{ key: 'signTx.reason.receivesLittle', params: { share: 95 } }]);
  });

  it('shows none for a low or missing score: an ordinary payment also receives nothing', () => {
    for (const score of ['low', DappScore.low, 'unknown', null]) {
      expect(keys([{ code: 'receives_nothing' }], score)).toEqual([]);
    }
    expect(keys([{ code: 'receives_nothing' }], DappScore.medium)).toHaveLength(1);
    expect(shieldReasons(null)).toEqual([]);
  });

  it('leaves out what it cannot read and keeps the rest', () => {
    expect(keys([
      null, 'drains_wallet', { code: 'a_later_code', share: 10 }, { code: 'toString' },
      { code: 'drains_wallet' }, { code: 'drains_wallet', share: '95' }, { code: 'drains_wallet', share: 950 },
      { code: 'receives_nothing' }, { code: 'receives_nothing' },
    ])).toEqual(['signTx.reason.receivesNothing']);
    expect(keys('drains_wallet')).toEqual([]);
    expect(keys(undefined)).toEqual([]);
  });
});

it('does not blame the destination when the reasons are about the value sent', () => {
  expect(highRiskTextKey([])).toBe('signTx.risk.highTooltip');
  expect(highRiskTextKey([{ key: 'signTx.reason.sendsShare', params: { share: 95 } }])).toBe('signTx.risk.highReasonsTooltip');
  expect(highRiskBannerKey([])).toBe('signTx.risk.highTooltip');
  expect(highRiskBannerKey([{ key: 'signTx.reason.sendsShare', params: { share: 95 } }])).toBe('signTx.risk.highReasonsBody');
});
