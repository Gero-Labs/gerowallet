// The vault page's cap meter (GV-37): nothing on an uncapped network; on a capped one the value at
// this wallet's price, tokens said to be uncounted, a full vault said so, no price said so.
import { afterEach, describe, expect, it, vi } from 'vitest';
// No network has a dollar cap (decided 8 Dec 2026); the meter is kept for a cap set later, and is
// drawn here against a $1,000 cap on mainnet.
vi.mock('@/modules/gerovault/release/releaseCaps', async (original) => ({
  ...(await original<typeof import('@/modules/gerovault/release/releaseCaps')>()),
  releaseCapUsd: (network: string) => (network === 'mainnet' ? 1_000 : null),
}));
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import type { VaultNetwork } from '@/shared/gerovault';
import VaultCapMeter from './VaultCapMeter.vue';
import { releaseCapUsd, releaseStage, usdText } from './releaseCaps';

/** The ADA price at which 2,000 ADA is exactly the mainnet cap. */
const PRICE = releaseCapUsd('mainnet')! / 2_000;

enableAutoUnmount(afterEach);

const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);
const ADA = 1_000_000n;

function meter(network: VaultNetwork, lovelace: bigint, assets: number, adaUsd: number | null) {
  return mount(VaultCapMeter, {
    props: { network, lovelace, assets, adaUsd },
    global: { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t }) } },
  });
}

describe('the cap meter', () => {
  it('shows nothing on an uncapped network', () => {
    expect(meter('preprod', 5_000n * ADA, 0, 0.5).find('[data-test="vault-cap-meter"]').exists()).toBe(false);
  });

  it('shows the value against the stage’s cap, tokens not counted', () => {
    const w = meter('mainnet', 1_480n * ADA, 1, PRICE);
    expect(w.get('[data-test="vault-cap-stage"]').text()).toBe(`gerovault.release.stage${releaseStage('mainnet')}`);
    expect(w.get('[data-test="vault-cap-value"]').text()).toBe(usdText(1_480 * PRICE));
    expect(w.text()).toContain('gerovault.release.unpriced {"n":1}');
    expect(w.text()).toContain('gerovault.release.exposureLimit');
    expect(w.find('[data-test="vault-cap-full"]').exists()).toBe(false);
  });

  it('says when the vault is full, and when ADA has no price', () => {
    expect(meter('mainnet', 2_000n * ADA, 0, PRICE).find('[data-test="vault-cap-full"]').exists()).toBe(true);
    expect(meter('mainnet', 2_000n * ADA, 0, null).find('[data-test="vault-cap-no-price"]').exists()).toBe(true);
  });
});
