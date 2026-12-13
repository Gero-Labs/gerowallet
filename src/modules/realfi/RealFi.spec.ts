import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { ref } from 'vue';
import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RealFiOrder } from './types';

// Everything the page reads is mocked at the composable, so these tests cover what
// the Earn page SHOWS for each state — the part a launch-day user actually sees.
const state = {
  isLoading: ref(false),
  unavailableReason: ref<string | null>(null),
  position: ref<Record<string, unknown> | null>(null),
  points: ref({ pointsBalance: null, potentialPoints: null, multiplier: null }),
  referrals: ref<{ code: string | null; invitedCount: number; rewardPoints: number }>({
    code: null,
    invitedCount: 0,
    rewardPoints: 0,
  }),
  orders: ref<RealFiOrder[]>([]),
  protocol: ref<Record<string, unknown> | null>(null),
  actionableOrders: ref<RealFiOrder[]>([]),
  reviewOrders: ref<RealFiOrder[]>([]),
  failedOrders: ref<RealFiOrder[]>([]),
  hasPosition: ref(false),
  hasPointsRecord: ref(false),
  usdrBalance: ref(0),
  hasUsdr: ref(false),
  canTransact: ref(false),
  isRequestingCode: ref(false),
  load: vi.fn(),
  requestReferralCode: vi.fn(),
};

vi.mock('./composables/useRealFi', () => ({ useRealFi: () => state }));

const wallet = { network: 'Mainnet', chain: 'Cardano' };
vi.mock('@/stores/walletStore', () => ({
  default: {
    state: {
      get loggedWallet() {
        return wallet;
      },
    },
  },
}));
vi.mock('@/plugins/i18n', () => ({
  default: {
    locale: 'en-US',
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key}${JSON.stringify(values)}` : key,
  },
  getLocaleCode: () => 'en-US',
}));

import RealFiSfc from './RealFi.vue';
import IsoSceneSfc from '@/shared/components/iso/IsoScene.vue';

// test-utils v1's mount() typings predate <script setup> components.
const RealFi = RealFiSfc as unknown as Parameters<typeof mount>[0];

function mountPage() {
  return mount(RealFi, { global: { config: { globalProperties: mockGlobalProperties({
      $t: (key: string, values?: Record<string, unknown> | number) =>
        typeof values === 'number' ? `${key}(${values})` : values ? `${key}${JSON.stringify(values)}` : key,
    }) }, stubs: {
      'v-layout': { template: '<div><slot /></div>' },
      'v-row': { template: '<div><slot /></div>' },
      'v-col': { template: '<div><slot /></div>' },
      // GButton renders a v-btn and forwards its listeners to it, so stubbing v-btn
      // keeps GButton's own wiring in the path under test.
      'v-btn': { emits: ['click'], template: '<button @click="$emit(\'click\')"><slot /></button>' },
    } } });
}

type Page = ReturnType<typeof mountPage>;

function button(page: Page, label: string) {
  const found = page.findAll('button').find((b) => b.text() === label);
  if (!found) throw new Error(`no button labelled ${label}`);
  return found;
}

const POSITION = {
  totalSUSDr: '1000000000',
  totalUSDrValue: '1010000000',
  principal: '1000000000',
  earned: '10000000',
  yieldPercent: 1,
};

let nextIndex = 0;

/** Each call is a distinct order (same tx, next output), so row keys never collide. */
function order(status: RealFiOrder['status'], action: RealFiOrder['action'] = 'Stake'): RealFiOrder {
  return {
    txHash: 'd26ab71e901bd3375a77e2674bd17fc487b5cf8be2ac0c33e0cf20a6e80690f6',
    outputIndex: nextIndex++,
    action,
    status,
  };
}

/** Put the page in its dashboard state with the given orders. */
function withOrders(orders: RealFiOrder[]) {
  state.position.value = POSITION;
  state.hasPosition.value = true;
  state.orders.value = orders;
}

describe('RealFi Earn page', () => {
  const openSpy = vi.fn();

  beforeEach(() => {
    wallet.network = 'Mainnet';
    state.position.value = null;
    state.hasPosition.value = false;
    state.orders.value = [];
    state.actionableOrders.value = [];
    state.reviewOrders.value = [];
    state.failedOrders.value = [];
    state.hasUsdr.value = false;
    state.usdrBalance.value = 0;
    state.protocol.value = null;
    state.referrals.value = { code: null, invitedCount: 0, rewardPoints: 0 };
    state.points.value = { pointsBalance: null, potentialPoints: null, multiplier: null };
    state.hasPointsRecord.value = false;
    state.requestReferralCode.mockReset();
    openSpy.mockReset();
    vi.stubGlobal('open', openSpy);
  });

  afterEach(() => vi.unstubAllGlobals());

  describe('first look', () => {
    it('greets a wallet with nothing staked instead of rendering $0.00', () => {
      const text = mountPage().text();
      expect(text).toContain('realfi.start.title');
      expect(text).not.toContain('realfi.position.label');
    });

    it('tells a wallet already holding USDrf to stake it, with the amount', () => {
      state.hasUsdr.value = true;
      state.usdrBalance.value = 250;
      const text = mountPage().text();
      expect(text).toContain('realfi.start.readyTitle');
      expect(text).toContain('USDrf');
    });

    it('sends mainnet wallets to RealFi mainnet, never preprod', async () => {
      await button(mountPage(), 'realfi.gettingStarted.eligibilityCta').trigger('click');
      expect(openSpy).toHaveBeenCalledWith('https://app.realfi.co', '_blank', 'noopener,noreferrer');
    });

    it('sends preprod wallets to RealFi preprod', async () => {
      wallet.network = 'Preprod';
      await button(mountPage(), 'realfi.gettingStarted.preprodCta').trigger('click');
      expect(openSpy).toHaveBeenCalledWith('https://preprod.realfi.co', '_blank', 'noopener,noreferrer');
    });

    it('shows the test-funds note on preprod only', () => {
      expect(mountPage().text()).not.toContain('realfi.preview');
      wallet.network = 'Preprod';
      expect(mountPage().text()).toContain('realfi.preview');
    });

    it('shows the position once there is one', () => {
      withOrders([]);
      const text = mountPage().text();
      expect(text).toContain('realfi.position.label');
      expect(text).not.toContain('realfi.start.title');
    });
  });

  describe('start screen art', () => {
    it('shows the animated Earn scene, named for assistive tech, until there is a position', () => {
      const start = mountPage().findAllComponents(IsoSceneSfc)
        .find((scene) => scene.props('name') === 'earnHero');
      expect(start, 'no Earn hero scene').toBeDefined();
      expect(start!.props('animated')).toBe(true);
      expect(start!.props('label')).toBe('realfi.start.artLabel');

      withOrders([]);
      const names = mountPage().findAllComponents(IsoSceneSfc).map((scene) => scene.props('name'));
      expect(names).not.toContain('earnHero');
    });
  });

  describe('before anything is staked', () => {
    // Review finding: the start card replaced the whole dashboard, so points earned
    // some other way, referral results, and the invite link were all unreachable
    // until the user staked.
    it('still shows points and referrals, but no empty activity card', () => {
      const page = mountPage();
      const text = page.text();
      expect(text).toContain('realfi.start.title');
      expect(text).toContain('realfi.points.label');
      expect(text).toContain('realfi.referrals.label');
      expect(text).not.toContain('realfi.activity.label');
    });

    it('shows a points balance held without a stake', () => {
      state.points.value = { pointsBalance: 1240, potentialPoints: null, multiplier: null } as never;
      state.hasPointsRecord.value = true;
      expect(mountPage().text()).toContain('1,240');
    });

    it('lets a new user get an invite code before staking', async () => {
      await button(mountPage(), 'realfi.referrals.get').trigger('click');
      expect(state.requestReferralCode).toHaveBeenCalledTimes(1);
    });
  });

  describe('referral codes', () => {
    // Review finding: invited count and points earned were gated on the code, which
    // is only fetched on tap — so they never showed on a normal page load.
    it('shows referral totals without waiting for the code', () => {
      withOrders([]);
      state.referrals.value = { code: null, invitedCount: 3, rewardPoints: 40 };
      const card = mountPage()
        .findAll('.realfi-card')
        .find((c) => c.text().includes('realfi.referrals.label'));
      expect(card, 'no referrals card').toBeDefined();
      const text = card!.text();
      expect(text).toContain('realfi.referrals.invited');
      expect(text).toContain('3');
      expect(text).toContain('40');
      // ...with the code row still offering the tap, not a blank.
      expect(text).toContain('realfi.referrals.get');
    });

    it('fetches a code only when the user taps for it', async () => {
      withOrders([]);
      const page = mountPage();
      expect(state.requestReferralCode).not.toHaveBeenCalled();

      await button(page, 'realfi.referrals.get').trigger('click');
      expect(state.requestReferralCode).toHaveBeenCalledTimes(1);
    });

    it('shows the code, not the button, once there is one', () => {
      withOrders([]);
      state.referrals.value = { code: 'H1FBW1jAV1Z', invitedCount: 2, rewardPoints: 40 };
      const text = mountPage().text();
      expect(text).toContain('H1FBW1jAV1Z');
      expect(text).not.toContain('realfi.referrals.get');
    });

    describe('invite link', () => {
      const writeText = vi.fn();

      beforeEach(() => {
        writeText.mockReset().mockResolvedValue(undefined);
        Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
      });

      afterEach(() => {
        Reflect.deleteProperty(navigator, 'clipboard');
      });

      it('copies the RealFi address carrying the code as `ref`', async () => {
        state.referrals.value = { code: 'H1FBW1jAV1Z', invitedCount: 0, rewardPoints: 0 };
        const page = mountPage();
        await button(page, 'realfi.referrals.copyLink').trigger('click');
        await page.vm.$nextTick();
        await page.vm.$nextTick();
        expect(writeText).toHaveBeenCalledWith('https://app.realfi.co/?ref=H1FBW1jAV1Z');
        expect(page.text()).toContain('common.copied');
      });

      it("links to RealFi's preprod app from a testnet wallet", async () => {
        wallet.network = 'Preprod';
        state.referrals.value = { code: 'H1FBW1jAV1Z', invitedCount: 0, rewardPoints: 0 };
        await button(mountPage(), 'realfi.referrals.copyLink').trigger('click');
        expect(writeText).toHaveBeenCalledWith('https://preprod.realfi.co/?ref=H1FBW1jAV1Z');
      });

      it('offers no link before there is a code', () => {
        expect(mountPage().text()).not.toContain('realfi.referrals.copyLink');
      });

      it('does not claim a copy the clipboard refused', async () => {
        writeText.mockRejectedValue(new Error('denied'));
        state.referrals.value = { code: 'H1FBW1jAV1Z', invitedCount: 0, rewardPoints: 0 };
        const page = mountPage();
        await button(page, 'realfi.referrals.copyLink').trigger('click');
        await page.vm.$nextTick();
        await page.vm.$nextTick();
        expect(page.text()).not.toContain('common.copied');
      });
    });
  });

  describe('fund APY', () => {
    it('never shows an APY without its date', () => {
      state.protocol.value = { apyPercent: 14, apyAsOf: null };
      expect(mountPage().text()).not.toContain('realfi.apy');
    });

    it('shows no APY at all while RealFi publishes none — the case at launch', () => {
      state.protocol.value = { apyPercent: null, apyAsOf: null };
      expect(mountPage().text()).not.toContain('realfi.apy');
    });

    it('shows rate and date together when RealFi publishes both', () => {
      state.protocol.value = { apyPercent: 14, apyAsOf: '2026-05-08' };
      const text = mountPage().text();
      expect(text).toContain('realfi.apy');
      expect(text).toContain('14.0');
    });
  });

  describe('order states added in SDK 2.18 and 3.1', () => {
    it('labels and colours every status, new ones included', () => {
      withOrders([
        order('HeldForScreening'),
        order('InvalidatedBlockedScreening'),
        order('Failed'),
        order('Rejected'),
        order('Executed'),
      ]);
      const pills = mountPage().findAll('.realfi-pill');
      expect(pills.map((p) => p.text())).toEqual([
        'realfi.statuses.heldForScreening',
        'realfi.statuses.invalidatedBlockedScreening',
        'realfi.statuses.failed',
        'realfi.statuses.rejected',
        'realfi.statuses.executed',
      ]);
      // In review is "still working"; the three failures read as problems.
      expect(pills[0]!.classes()).toContain('realfi-pill--wait');
      expect(pills[1]!.classes()).toContain('realfi-pill--warn');
      expect(pills[2]!.classes()).toContain('realfi-pill--warn');
      expect(pills[3]!.classes()).toContain('realfi-pill--warn');
      expect(pills[4]!.classes()).toContain('realfi-pill--ok');
    });

    it('labels the new DirectMint / DirectBurn actions', () => {
      withOrders([order('Executed', 'DirectMint'), order('Executed', 'DirectBurn')]);
      const text = mountPage().text();
      expect(text).toContain('realfi.actions.directMint');
      expect(text).toContain('realfi.actions.directBurn');
    });

    it('explains an order in compliance review and asks nothing of the user', () => {
      const held = order('HeldForScreening');
      withOrders([held]);
      state.reviewOrders.value = [held];
      const page = mountPage();
      expect(page.text()).toContain('realfi.review.title');
      expect(page.text()).toContain('realfi.review.body(1)');
      // No call to action: there is nothing the user can or should do.
      expect(page.find('.realfi-notice').findAll('button')).toHaveLength(0);
    });

    it('sends a failed order to RealFi support, with the tx id visible to quote', async () => {
      const failed = order('Failed');
      withOrders([failed]);
      state.failedOrders.value = [failed];
      const page = mountPage();

      expect(page.text()).toContain('realfi.failed.body(1)');
      expect(page.text()).toContain('d26ab7…0690f6');
      await button(page, 'realfi.failed.cta').trigger('click');
      expect(openSpy).toHaveBeenCalledWith('https://realfi.co/contact', '_blank', 'noopener,noreferrer');
    });

    it('gives the needs-action banner a way to act, on the right network', async () => {
      const stranded = order('InvalidMinReceived');
      withOrders([stranded]);
      state.actionableOrders.value = [stranded];
      await button(mountPage(), 'realfi.attention.cta').trigger('click');
      expect(openSpy).toHaveBeenCalledWith('https://app.realfi.co', '_blank', 'noopener,noreferrer');
    });

    it('keeps two orders from one transaction apart', () => {
      withOrders([order('Open'), order('Executed')]);
      expect(mountPage().findAll('.realfi-order')).toHaveLength(2);
    });
  });
});
