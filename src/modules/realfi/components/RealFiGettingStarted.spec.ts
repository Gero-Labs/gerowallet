import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import GuideSfc from './RealFiGettingStarted.vue';
import IsoSceneSfc from '@/shared/components/iso/IsoScene.vue';

// test-utils v1's mount() typings predate <script setup> components.
const Guide = GuideSfc as unknown as Parameters<typeof mount>[0];

const BASE = {
  mainnet: true,
  hasUsdr: false,
  canStake: true,
  canStakeExternally: false,
  canAcquire: true,
  canSwapUsdrf: true,
  hasUsdcx: false,
  usdcxLabel: '',
  swapStatus: 'available',
  canRetryAvailability: false,
};

function mountGuide(props: Partial<typeof BASE> = {}) {
  return mount(Guide, { props: { ...BASE, ...props }, global: { config: { globalProperties: mockGlobalProperties({
      $t: (key: string, values?: Record<string, unknown>) =>
        values ? `${key}${JSON.stringify(values)}` : key,
    }) }, stubs: { 'v-btn': { emits: ['click'], template: '<button @click="$emit(\'click\')"><slot /></button>' } } } });
}

type Guide = ReturnType<typeof mountGuide>;

/** The swap steps' buttons, in order, as "label (tier)". */
function acquireButtons(guide: Guide): string[] {
  return guide.findAll('.realfi-getting-started__actions button').map((b) => {
    const tier = ['primary', 'secondary', 'tertiary'].find((t) => b.classes(`g-btn--${t}`));
    return `${b.text()} (${tier})`;
  });
}

describe('RealFiGettingStarted: getting USDrf', () => {
  it('without USDCx, recommends swapping ADA for USDCx first, then USDCx for USDrf', () => {
    const guide = mountGuide();
    expect(guide.text()).toContain('realfi.gettingStarted.needUsdcx');
    expect(acquireButtons(guide)).toEqual([
      'realfi.gettingStarted.getUsdcx (secondary)',
      'realfi.gettingStarted.getUsdrf (secondary)',
    ]);
    // Both swaps are offered, so say they are separate and USDCx has to land first.
    expect(guide.text()).toContain('realfi.gettingStarted.getUsdcxNote');
  });

  it('with USDCx, says how much, ticks the USDCx step and leads with the USDrf swap', async () => {
    const guide = mountGuide({ hasUsdcx: true, usdcxLabel: '12.50 USDCx' });
    expect(guide.text()).toContain('realfi.gettingStarted.haveUsdcx{"amount":"12.50 USDCx"}');
    expect(guide.text()).not.toContain('realfi.gettingStarted.needUsdcx');
    // A ticked step drops its button.
    expect(acquireButtons(guide)).toEqual(['realfi.gettingStarted.getUsdrf (secondary)']);
    expect(guide.text()).not.toContain('realfi.gettingStarted.getUsdcxNote');
    await guide.findAll('.realfi-getting-started__actions button').at(0).trigger('click');
    expect(guide.emitted('get-usdrf')).toHaveLength(1);
  });

  it("with USDCx but no USDrf swap in Gero yet, points to RealFi's app", async () => {
    const guide = mountGuide({ hasUsdcx: true, usdcxLabel: '12.50 USDCx', canSwapUsdrf: false });
    expect(acquireButtons(guide)).toEqual(['realfi.start.cta (secondary)']);
    expect(guide.text()).toContain('realfi.gettingStarted.usdrfSwapPending');
    // Not "swap it right here", which is only true with the swap on.
    expect(guide.text()).not.toContain('realfi.gettingStarted.acquireBody');
    await guide.findAll('.realfi-getting-started__actions button').at(0).trigger('click');
    expect(guide.emitted('open-realfi')).toHaveLength(1);
  });

  it('without USDCx and no USDrf swap yet, still leads with the ADA swap', () => {
    const guide = mountGuide({ canSwapUsdrf: false });
    expect(acquireButtons(guide)).toEqual([
      'realfi.gettingStarted.getUsdcx (secondary)',
      'realfi.start.cta (secondary)',
    ]);
    expect(guide.text()).not.toContain('realfi.gettingStarted.getUsdcxNote');
  });

  it('gives each step of the full guide its scene, and keeps the compact guide text-only', () => {
    const scenes = (guide: Guide) => guide.findAllComponents(IsoSceneSfc).map((s) => s.props('name'));
    expect(scenes(mountGuide())).toEqual(['earnUsdcx', 'earnSwap', 'earnStake']);
    expect(scenes(mount(GuideSfc as unknown as Parameters<typeof mount>[0], { props: { ...BASE, compact: true }, global: { config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) }, stubs: { 'v-btn': { template: '<button><slot /></button>' } } } }))).toEqual([]);
  });

  it('says nothing about holdings when Gero cannot swap at all', () => {
    const guide = mountGuide({ canAcquire: false, canSwapUsdrf: false, hasUsdcx: true, swapStatus: 'unavailable' });
    expect(guide.text()).not.toContain('realfi.gettingStarted.haveUsdcx');
    expect(guide.text()).not.toContain('realfi.gettingStarted.needUsdcx');
    // RealFi's own app is then the only way to USDrf.
    expect(acquireButtons(guide)).toEqual(['realfi.start.cta (secondary)']);
    expect(guide.text()).toContain('realfi.gettingStarted.swapStatus.unavailable');
  });
});

describe('RealFiGettingStarted: steps you tick off', () => {
  type Step = { title: string; number: string; done: boolean };

  function steps(guide: Guide): Step[] {
    return guide.findAll('.realfi-getting-started__step').map((li) => ({
      title: li.find('.realfi-getting-started__title').text(),
      number: li.find('.realfi-getting-started__number').text(),
      done: li.classes('realfi-getting-started__step--done'),
    }));
  }

  function step(guide: Guide, title: string) {
    return guide.findAll('.realfi-getting-started__step').find((li) => li.find('.realfi-getting-started__title').text() === title)!;
  }

  it('on mainnet, gets USDCx and USDrf in two steps, neither ticked yet', () => {
    expect(steps(mountGuide())).toEqual([
      { title: 'realfi.gettingStarted.usdcxTitle', number: '1', done: false },
      { title: 'realfi.gettingStarted.acquireTitle', number: '2', done: false },
      { title: 'realfi.gettingStarted.stakeTitle', number: '3', done: false },
    ]);
  });

  it('ticks the USDCx step once the wallet holds USDCx, and tells screen readers', () => {
    const guide = mountGuide({ hasUsdcx: true, usdcxLabel: '12.50 USDCx' });
    expect(steps(guide).map((s) => s.done)).toEqual([true, false, false]);
    const usdcx = step(guide, 'realfi.gettingStarted.usdcxTitle');
    expect(usdcx.find('.realfi-getting-started__number .realfi-getting-started__tick').exists()).toBe(true);
    expect(usdcx.find('.realfi-getting-started__number').text()).toBe('');
    expect(usdcx.find('.realfi-getting-started__sr-only').text()).toBe('common.done');
    expect(step(guide, 'realfi.gettingStarted.acquireTitle').find('.realfi-getting-started__sr-only').exists()).toBe(false);
  });

  it('with USDrf, ticks both swap steps, drops their buttons and offers the stake', async () => {
    const guide = mountGuide({ hasUsdr: true });
    expect(steps(guide).map((s) => s.done)).toEqual([true, true, false]);
    expect(acquireButtons(guide)).toEqual([]);
    expect(guide.text()).not.toContain('realfi.gettingStarted.getUsdcxNote');
    expect(guide.text()).not.toContain('realfi.gettingStarted.routeNote');
    // A ticked USDCx step never says the wallet still needs USDCx.
    expect(guide.text()).not.toContain('realfi.gettingStarted.needUsdcx');
    const stake = step(guide, 'realfi.gettingStarted.stakeTitle').find('button');
    expect(stake.text()).toBe('realfi.start.stakeCta');
    await stake.trigger('click');
    expect(guide.emitted('stake')).toHaveLength(1);
  });

  it('makes every action on mainnet an outlined button, none a bare text button', () => {
    const tiers = (guide: Guide) => guide.findAll('button').map((b) => b.classes().find((c) => c.startsWith('g-btn--') && c !== 'g-btn--compact'));
    expect(tiers(mountGuide())).toEqual(['g-btn--secondary', 'g-btn--secondary']);
    expect(tiers(mountGuide({ canSwapUsdrf: false }))).toEqual(['g-btn--secondary', 'g-btn--secondary']);
    expect(tiers(mountGuide({ canAcquire: false, canSwapUsdrf: false, swapStatus: 'unavailable', canRetryAvailability: true })))
      .toEqual(['g-btn--secondary', 'g-btn--secondary']);
  });

  it('on preprod, has no USDCx step and numbers the rest 1 and 2', () => {
    const guide = mountGuide({ mainnet: false, canAcquire: false, canSwapUsdrf: false });
    expect(steps(guide).map((s) => [s.title, s.number])).toEqual([
      ['realfi.gettingStarted.acquireTitle', '1'],
      ['realfi.gettingStarted.stakeTitle', '2'],
    ]);
  });

  it('with swaps off, explains it at the first step still open', () => {
    const status = 'realfi.gettingStarted.swapStatus.disabled';
    const off = { canAcquire: false, canSwapUsdrf: false, swapStatus: 'disabled', canRetryAvailability: true };
    const fresh = mountGuide(off);
    expect(step(fresh, 'realfi.gettingStarted.usdcxTitle').text()).toContain(status);
    expect(step(fresh, 'realfi.gettingStarted.usdcxTitle').text()).toContain('realfi.gettingStarted.usdcxBody');
    expect(step(fresh, 'realfi.gettingStarted.acquireTitle').text()).not.toContain(status);

    const holding = mountGuide({ ...off, hasUsdcx: true });
    expect(step(holding, 'realfi.gettingStarted.usdcxTitle').text()).not.toContain(status);
    expect(step(holding, 'realfi.gettingStarted.acquireTitle').text()).toContain(status);
    expect(holding.findAll('button').map((b) => b.text())).toContain('realfi.gettingStarted.retryAvailability');
  });
});
