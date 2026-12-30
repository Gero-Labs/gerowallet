import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';

const mocks = vi.hoisted(() => ({ scanUrl: vi.fn(), query: {} as Record<string, string> }));
vi.mock('vue-router', () => ({ useRoute: () => ({ query: mocks.query }) }));
vi.mock('@/api/cardano-shield-api', () => ({ default: { scanUrl: mocks.scanUrl } }));
vi.mock('@/shared/components/Select.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/utils/assets', () => ({ default: { resolveDappRisk: (risk: number) => `risk-${risk}` } }));
vi.mock('@/shared/composables/useTranslation', async () => {
  const { useMockTranslation } = await import('@test/helpers/translations');
  return { useTranslation: useMockTranslation };
});

import PopupHeader from './PopupHeader.vue';
import InfoTooltip from '@/shared/components/InfoTooltip.vue';
import { DappRisk } from '@/models/cardano-shield-types';

enableAutoUnmount(afterEach);
beforeEach(() => {
  mocks.scanUrl.mockReset().mockResolvedValue('whitelist');
});

async function open(query: Record<string, string>) {
  mocks.query = query;
  const view = mount(PopupHeader, { props: { showWallet: false }, global: {
    stubs: {
      'v-card': { template: '<div><slot /></div>' }, 'v-card-title': { template: '<div><slot /></div>' },
      'v-avatar': { template: '<div><slot /></div>' }, 'v-img': { props: ['src'], template: '<i data-testid="risk" :data-src="src" />' },
      'v-icon': { template: '<i><slot /></i>' }, 'v-progress-circular': true, 'v-tooltip': true,
    },
    config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) },
  } });
  await flushPromises();
  return view;
}
const website = 'https://dapp.example';
const risk = (view: Awaited<ReturnType<typeof open>>) => view.get('[data-testid="risk"]').attributes('data-src');

describe('PopupHeader website', () => {
  it('says a site named by the peer is unverified, and gives it no icon or safe mark', async () => {
    const view = await open({ website, peerNamed: '1' });
    expect(view.get('[data-testid="dapp-origin"]').text()).toBe(website);
    expect(view.getComponent(InfoTooltip).props('text')).toBe('cip45.siteUnverified');
    expect(view.find('img').exists()).toBe(false);
    expect(view.find('[data-testid="risk"]').exists()).toBe(false);
  });

  it('still shows a bad verdict on a site named by the peer', async () => {
    mocks.scanUrl.mockResolvedValue('blacklist');
    expect(risk(await open({ website, peerNamed: '1' }))).toBe(`risk-${DappRisk.blacklist}`);
  });

  it('keeps the icon and the safe mark for a site the browser named', async () => {
    const view = await open({ website });
    expect(view.find('[data-testid="peer-named-site"]').exists()).toBe(false);
    expect(view.find('img').exists()).toBe(true);
    expect(risk(view)).toBe(`risk-${DappRisk.whitelist}`);
  });
});
