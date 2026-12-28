import { afterEach, describe, expect, it, vi } from 'vitest';
import { reactive } from 'vue';

vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import { useApprovalAssetInfo } from './useApprovalAssetInfo';
import { tokenMetadataStore } from '@/stores/tokenMetadataStore';

afterEach(() => { tokenMetadataStore.tokens = {}; });

const POLICY = 'ab'.repeat(28);
const hex = (text: string) => Buffer.from(text).toString('hex');

describe('useApprovalAssetInfo', () => {
  it('names a held token by its ticker, with its decimals', () => {
    const info = useApprovalAssetInfo(() => ({ tokens: { [POLICY + hex('x')]: { metadata: { ticker: 'USDM', name: 'Mehen', decimals: 6 } } } }));
    expect(info(POLICY + hex('x'))).toEqual({ name: 'USDM', decimals: 6 });
  });

  it('skips a held name that is only hex', () => {
    const info = useApprovalAssetInfo(() => ({ tokens: { [POLICY + hex('Coin')]: { metadata: { ticker: hex('Coin'), name: 'Coin', decimals: 2 } } } }));
    expect(info(POLICY + hex('Coin'))).toEqual({ name: 'Coin', decimals: 2 });
  });

  it('names programmable tokens and NFTs the wallet holds', () => {
    const info = useApprovalAssetInfo(() => ({
      programmableTokens: { [POLICY + '01']: { metadata: { name: 'Bond', decimals: 6 } } },
      collections: { [POLICY]: { items: [{ unit: POLICY + '02', name: 'Ape 12' }] } },
    }));
    expect(info(POLICY + '01')).toEqual({ name: 'Bond', decimals: 6 });
    expect(info(POLICY + '02')).toEqual({ name: 'Ape 12', decimals: 0 });
  });

  it('reads the asset name of a token the wallet does not hold, without its CIP-67 label', () => {
    const info = useApprovalAssetInfo(() => ({}));
    expect(info(POLICY + hex('Tok1')).name).toBe('Tok1');
    expect(info(`${POLICY}0014df10${hex('USDM')}`).name).toBe('USDM');
  });

  it('scales a verified token the wallet does not hold, and only that exact token', () => {
    const real = `${POLICY}0014df10${hex('USDM')}`;
    const copy = `${'cd'.repeat(28)}0014df10${hex('USDM')}`;
    const unverified = POLICY + hex('Tok1');
    tokenMetadataStore.tokens = {
      [real]: { ticker: 'USDM', decimals: 6, verified: true },
      [unverified]: { ticker: 'ADA', decimals: 6, verified: false },
    };
    const info = useApprovalAssetInfo(() => ({}));
    expect(info(real)).toEqual({ name: 'USDM', decimals: 6 });
    expect(info(copy)).toEqual({ name: 'USDM', decimals: 0 });
    expect(info(unverified)).toEqual({ name: 'Tok1', decimals: 0 });
  });

  it('ignores a registry entry without usable decimals', () => {
    tokenMetadataStore.tokens = { [POLICY + hex('Tok1')]: { ticker: 'TOK', decimals: NaN, verified: true } };
    expect(useApprovalAssetInfo(() => ({}))(POLICY + hex('Tok1'))).toEqual({ name: 'Tok1', decimals: 0 });
  });

  it('recovers an asset name that was hex-encoded twice', () => {
    const tokens = { [POLICY + hex('Coin')]: { metadata: { ticker: 'COIN', decimals: 3 } } };
    expect(useApprovalAssetInfo(() => ({ tokens }))(POLICY + hex(hex('Coin')))).toEqual({ name: 'COIN', decimals: 3 });
    expect(useApprovalAssetInfo(() => ({}))(POLICY + hex(hex('Coin'))).name).toBe('Coin');
  });

  it('says a token is unknown when its name is empty or not printable, never hex', () => {
    const info = useApprovalAssetInfo(() => ({}));
    expect(info(POLICY).name).toBe('midnight.unknownToken');
    expect(info(`${POLICY}00ff01`).name).toBe('midnight.unknownToken');
  });

  it('follows the store once the wallet arrives', () => {
    const store = reactive<{ tokens: Record<string, unknown> }>({ tokens: {} });
    const info = useApprovalAssetInfo(() => store);
    expect(info(`${POLICY}00ff01`).decimals).toBe(0);
    store.tokens = { [`${POLICY}00ff01`]: { metadata: { ticker: 'LATE', decimals: 4 } } };
    expect(info(`${POLICY}00ff01`)).toEqual({ name: 'LATE', decimals: 4 });
  });
});
