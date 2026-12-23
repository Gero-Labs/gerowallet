import { mount } from '@vue/test-utils';
import { nextTick, reactive } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import FestiveLogo from './FestiveLogo.vue';
import FestiveSnow from './FestiveSnow.vue';
import { isFestiveSeason, showFestiveLook } from './festiveSeason';

const flags = reactive({ festive: true });
vi.mock('@/stores/featureFlagsStore', () => ({ featureFlagsStore: { isFestiveLookEnabled: () => flags.festive } }));

const XMAS = new Date(2026, 11, 25, 12);
const SUMMER = new Date(2026, 6, 1, 12);

function setWebdriver(value: boolean): void {
  vi.stubGlobal('navigator', { webdriver: value, userAgent: 'test' });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  setWebdriver(false);
  flags.festive = true;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('festive season', () => {
  it.each([
    [new Date(2026, 10, 30, 23, 59), false],
    [new Date(2026, 11, 1), true],
    [new Date(2026, 11, 31, 23, 59), true],
    [new Date(2027, 0, 6, 23, 59), true],
    [new Date(2027, 0, 7), false],
    [new Date(2027, 11, 24), true],
  ])('%s -> %s', (date, expected) => expect(isFestiveSeason(date)).toBe(expected));

  it('is off in a scripted browser, so captures stay byte-exact', () => {
    expect(showFestiveLook(XMAS)).toBe(true);
    setWebdriver(true);
    expect(showFestiveLook(XMAS)).toBe(false);
  });

  it('is off while the flag is off', () => {
    flags.festive = false;
    expect(showFestiveLook(XMAS)).toBe(false);
  });
});

describe('FestiveLogo', () => {
  const slots = { default: '<img class="logo" alt="Gero" />' };

  it('adds a decorative hat in season', () => {
    vi.setSystemTime(XMAS);
    const hat = mount(FestiveLogo, { slots }).get('.festive-logo__hat');
    expect(hat.attributes('alt')).toBe('');
  });

  it('renders the logo alone out of season', () => {
    vi.setSystemTime(SUMMER);
    const wrapper = mount(FestiveLogo, { slots });
    expect(wrapper.find('.logo').exists()).toBe(true);
    expect(wrapper.find('.festive-logo').exists()).toBe(false);
  });
});

describe('FestiveSnow', () => {
  const withMotion = (reduced: boolean) => vi.stubGlobal('matchMedia', () => ({ matches: reduced, addEventListener() {}, removeEventListener() {} }));

  it('follows the flag while the page is open', async () => {
    vi.setSystemTime(XMAS);
    withMotion(false);
    flags.festive = false;
    const start = vi.spyOn(window, 'requestAnimationFrame');
    const cancel = vi.spyOn(window, 'cancelAnimationFrame');
    const snow = mount(FestiveSnow);
    const logo = mount(FestiveLogo, { slots: { default: '<img class="logo" alt="Gero" />' } });
    expect(snow.find('canvas').exists()).toBe(false);
    expect(start).not.toHaveBeenCalled();

    flags.festive = true;
    await nextTick();
    expect(snow.find('canvas').exists()).toBe(true);
    expect(logo.find('.festive-logo__hat').exists()).toBe(true);
    expect(start).toHaveBeenCalled();

    cancel.mockClear();
    flags.festive = false;
    await nextTick();
    expect(snow.find('canvas').exists()).toBe(false);
    expect(logo.find('.festive-logo__hat').exists()).toBe(false);
    expect(logo.find('.logo').exists()).toBe(true);
    expect(cancel).toHaveBeenCalled();
    snow.unmount();
  });

  it('snows in season, and stops its loop on unmount', () => {
    vi.setSystemTime(XMAS);
    withMotion(false);
    const cancel = vi.spyOn(window, 'cancelAnimationFrame');
    const wrapper = mount(FestiveSnow);
    expect(wrapper.find('canvas').attributes('aria-hidden')).toBe('true');
    wrapper.unmount();
    expect(cancel).toHaveBeenCalled();
  });

  it('draws nothing out of season or with reduced motion', () => {
    withMotion(false);
    vi.setSystemTime(SUMMER);
    expect(mount(FestiveSnow).find('canvas').exists()).toBe(false);
    withMotion(true);
    vi.setSystemTime(XMAS);
    expect(mount(FestiveSnow).find('canvas').exists()).toBe(false);
  });
});
