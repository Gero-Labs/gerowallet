import * as Vue from 'vue';
import type { DefineComponent } from 'vue';
import { mount, enableAutoUnmount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import GSegmentedSfc from './GSegmented.vue';

enableAutoUnmount(afterEach);

type Option = { value: string; label?: string; icon?: string; ariaLabel?: string; disabled?: boolean; dataTest?: string };
type SegProps = {
  modelValue: string;
  options: Option[];
  ariaLabel: string;
  size?: 'sm' | 'md';
  block?: boolean;
  'onUpdate:modelValue'?: (value: string) => void;
};
// The SFC is generic; the spec drives it with string values.
const GSegmented = GSegmentedSfc as unknown as DefineComponent<SegProps>;

const OPTIONS: Option[] = [
  { value: 'day', label: '24H', dataTest: 'opt-day' },
  { value: 'week', label: '7D', dataTest: 'opt-week' },
  { value: 'month', label: '1M', dataTest: 'opt-month', disabled: true },
  { value: 'year', label: '1Y', dataTest: 'opt-year' },
];

// Each option's box, keyed by its data-test (happy-dom has no layout).
const BOXES: Record<string, { x: number; w: number }> = {
  'opt-day': { x: 3, w: 40 },
  'opt-week': { x: 43, w: 30 },
  'opt-month': { x: 73, w: 32 },
  'opt-year': { x: 105, w: 28 },
};

const observers: { callback: ResizeObserverCallback; disconnected: boolean }[] = [];
class FakeResizeObserver {
  private entry: { callback: ResizeObserverCallback; disconnected: boolean };
  constructor(callback: ResizeObserverCallback) {
    this.entry = { callback, disconnected: false };
    observers.push(this.entry);
  }
  observe() {}
  unobserve() {}
  disconnect() { this.entry.disconnected = true; }
}

function reducedMotion(on: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: on && query.includes('prefers-reduced-motion: reduce'),
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
}

function mountSeg(props: Partial<SegProps> = {}) {
  const wrapper = mount(GSegmented, {
    attachTo: document.body,
    props: {
      modelValue: 'week',
      options: OPTIONS,
      ariaLabel: 'Range',
      'onUpdate:modelValue': (value: string) => wrapper.setProps({ modelValue: value }),
      ...props,
    },
    global: { stubs: { 'v-icon': { render: () => Vue.h('i', { class: 'icon-stub' }) } } },
  });
  return wrapper;
}

type Wrapper = ReturnType<typeof mountSeg>;
const opt = (wrapper: Wrapper, test: string) => wrapper.get(`[data-test="${test}"]`);
const pill = (wrapper: Wrapper) => wrapper.get('[data-test="g-seg-pill"]');
const emitted = (wrapper: Wrapper) => (wrapper.emitted('update:modelValue') ?? []).map(([v]) => v);

beforeEach(() => {
  observers.length = 0;
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  reducedMotion(false);
  vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (this: HTMLElement) {
    return BOXES[this.dataset['test'] ?? '']?.x ?? 0;
  });
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return BOXES[this.dataset['test'] ?? '']?.w ?? 0;
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('GSegmented', () => {
  it('is a labelled radio group of real buttons, the checked one marked', () => {
    const wrapper = mountSeg();
    const root = wrapper.get('[role="radiogroup"]');
    expect(root.attributes('aria-label')).toBe('Range');
    const radios = wrapper.findAll('[role="radio"]');
    expect(radios).toHaveLength(4);
    for (const radio of radios) {
      expect(radio.element.tagName).toBe('BUTTON');
      expect(radio.attributes('type')).toBe('button');
    }
    expect(radios.map((r) => r.attributes('aria-checked'))).toEqual(['false', 'true', 'false', 'false']);
    expect(opt(wrapper, 'opt-month').attributes('disabled')).toBeDefined();
    // The pill is decoration only.
    expect(pill(wrapper).attributes('aria-hidden')).toBe('true');
  });

  it('names an icon-only option by its ariaLabel', () => {
    const wrapper = mountSeg({
      modelValue: 'pool',
      options: [
        { value: 'pool', icon: 'mdi-server-network', ariaLabel: 'Pools', dataTest: 'pool' },
        { value: 'gov', label: 'Governance', icon: 'mdi-vote', dataTest: 'gov' },
      ],
    });
    expect(opt(wrapper, 'pool').attributes('aria-label')).toBe('Pools');
    expect(opt(wrapper, 'pool').find('.icon-stub').exists()).toBe(true);
    expect(opt(wrapper, 'gov').attributes('aria-label')).toBeUndefined();
    expect(opt(wrapper, 'gov').text()).toBe('Governance');
  });

  it('keeps only the checked option in the tab order', () => {
    const wrapper = mountSeg();
    expect(wrapper.findAll('[role="radio"]').map((r) => r.attributes('tabindex'))).toEqual(['-1', '0', '-1', '-1']);
  });

  it('puts the first enabled option in the tab order when nothing usable is checked', async () => {
    const wrapper = mountSeg({ modelValue: 'none' });
    expect(wrapper.findAll('[role="radio"]').map((r) => r.attributes('tabindex'))).toEqual(['0', '-1', '-1', '-1']);
    await wrapper.setProps({ modelValue: 'month', options: OPTIONS.map((o) => (o.value === 'day' ? { ...o, disabled: true } : o)) });
    expect(wrapper.findAll('[role="radio"]').map((r) => r.attributes('tabindex'))).toEqual(['-1', '0', '-1', '-1']);
  });

  it('updates v-model on click, and not for the checked or a disabled option', async () => {
    const wrapper = mountSeg();
    await opt(wrapper, 'opt-year').trigger('click');
    expect(emitted(wrapper)).toEqual(['year']);
    expect(opt(wrapper, 'opt-year').attributes('aria-checked')).toBe('true');
    expect(opt(wrapper, 'opt-week').attributes('aria-checked')).toBe('false');
    expect(opt(wrapper, 'opt-year').attributes('tabindex')).toBe('0');

    await opt(wrapper, 'opt-year').trigger('click');
    await opt(wrapper, 'opt-month').trigger('click');
    expect(emitted(wrapper)).toEqual(['year']);
  });

  it('moves the choice and the focus with the arrows, skipping a disabled option and wrapping', async () => {
    const wrapper = mountSeg();
    await opt(wrapper, 'opt-week').trigger('keydown', { key: 'ArrowRight' });
    expect(emitted(wrapper)).toEqual(['year']);
    expect(document.activeElement).toBe(opt(wrapper, 'opt-year').element);

    await opt(wrapper, 'opt-year').trigger('keydown', { key: 'ArrowDown' });
    expect(emitted(wrapper)).toEqual(['year', 'day']);
    expect(document.activeElement).toBe(opt(wrapper, 'opt-day').element);

    await opt(wrapper, 'opt-day').trigger('keydown', { key: 'ArrowLeft' });
    expect(emitted(wrapper)).toEqual(['year', 'day', 'year']);

    await opt(wrapper, 'opt-year').trigger('keydown', { key: 'ArrowUp' });
    expect(emitted(wrapper)).toEqual(['year', 'day', 'year', 'week']);
    expect(document.activeElement).toBe(opt(wrapper, 'opt-week').element);
  });

  it('goes to the first and the last enabled option with Home and End', async () => {
    const options = OPTIONS.map((o) => (o.value === 'year' ? { ...o, disabled: true } : o));
    const wrapper = mountSeg({ options });
    await opt(wrapper, 'opt-week').trigger('keydown', { key: 'End' });
    // 'year' is disabled and 'month' too: the last enabled option is 'week' itself.
    expect(emitted(wrapper)).toEqual([]);
    expect(document.activeElement).toBe(opt(wrapper, 'opt-week').element);

    await opt(wrapper, 'opt-week').trigger('keydown', { key: 'Home' });
    expect(emitted(wrapper)).toEqual(['day']);
    expect(document.activeElement).toBe(opt(wrapper, 'opt-day').element);

    await wrapper.setProps({ options: OPTIONS });
    await opt(wrapper, 'opt-day').trigger('keydown', { key: 'End' });
    expect(emitted(wrapper)).toEqual(['day', 'year']);
  });

  it('leaves other keys to the page', async () => {
    const wrapper = mountSeg();
    const event = new KeyboardEvent('keydown', { key: 'Tab', cancelable: true });
    opt(wrapper, 'opt-week').element.dispatchEvent(event);
    await Vue.nextTick();
    expect(event.defaultPrevented).toBe(false);
    expect(emitted(wrapper)).toEqual([]);
  });

  it('places the pill under the checked option, from that option\'s own box', () => {
    const wrapper = mountSeg();
    const style = (pill(wrapper).element as HTMLElement).style;
    expect(style.getPropertyValue('--seg-x')).toBe('43px');
    expect(style.width).toBe('30px');
    expect(style.visibility).toBe('');
    // First render does not leave the transition off.
    expect(style.transition).toBe('');
  });

  it('hides the pill when no option is checked', () => {
    const wrapper = mountSeg({ modelValue: 'none' });
    expect((pill(wrapper).element as HTMLElement).style.visibility).toBe('hidden');
  });

  it('lifts the pill as a lens while it travels, then settles it back', async () => {
    vi.useFakeTimers();
    const wrapper = mountSeg();
    expect(pill(wrapper).classes()).not.toContain('g-seg__pill--lens');

    await opt(wrapper, 'opt-year').trigger('click');
    await Vue.nextTick();
    expect(pill(wrapper).classes()).toContain('g-seg__pill--lens');
    const style = (pill(wrapper).element as HTMLElement).style;
    expect(style.getPropertyValue('--seg-x')).toBe('105px');
    expect(style.width).toBe('28px');

    await vi.advanceTimersByTimeAsync(400);
    expect(pill(wrapper).classes()).toContain('g-seg__pill--lens');
    await vi.advanceTimersByTimeAsync(20);
    expect(pill(wrapper).classes()).not.toContain('g-seg__pill--lens');
  });

  it('restarts the lens when the choice changes again mid-travel', async () => {
    vi.useFakeTimers();
    const wrapper = mountSeg();
    await opt(wrapper, 'opt-year').trigger('click');
    await vi.advanceTimersByTimeAsync(300);
    await opt(wrapper, 'opt-day').trigger('click');
    await vi.advanceTimersByTimeAsync(300);
    // 600 ms after the first change, 300 after the second: still moving.
    expect(pill(wrapper).classes()).toContain('g-seg__pill--lens');
    await vi.advanceTimersByTimeAsync(120);
    expect(pill(wrapper).classes()).not.toContain('g-seg__pill--lens');
  });

  it('travels for a change made by the parent too', async () => {
    vi.useFakeTimers();
    const wrapper = mountSeg();
    await wrapper.setProps({ modelValue: 'day' });
    await Vue.nextTick();
    expect(pill(wrapper).classes()).toContain('g-seg__pill--lens');
    expect((pill(wrapper).element as HTMLElement).style.getPropertyValue('--seg-x')).toBe('3px');
  });

  it('never makes a lens under reduced motion: the pill simply jumps', async () => {
    vi.useFakeTimers();
    reducedMotion(true);
    const wrapper = mountSeg();
    await opt(wrapper, 'opt-year').trigger('click');
    await Vue.nextTick();
    expect(pill(wrapper).classes()).not.toContain('g-seg__pill--lens');
    const style = (pill(wrapper).element as HTMLElement).style;
    expect(style.getPropertyValue('--seg-x')).toBe('105px');
    expect(style.transition).toBe('');
    await vi.advanceTimersByTimeAsync(500);
    expect(pill(wrapper).classes()).not.toContain('g-seg__pill--lens');
  });

  it('measures again on resize, and stops observing on unmount', async () => {
    const wrapper = mountSeg();
    expect(observers).toHaveLength(1);
    BOXES['opt-week'] = { x: 60, w: 50 };
    try {
      observers[0].callback([], {} as ResizeObserver);
      const style = (pill(wrapper).element as HTMLElement).style;
      expect(style.getPropertyValue('--seg-x')).toBe('60px');
      expect(style.width).toBe('50px');
      expect(pill(wrapper).classes()).not.toContain('g-seg__pill--lens');
    } finally {
      BOXES['opt-week'] = { x: 43, w: 30 };
    }
    wrapper.unmount();
    expect(observers[0].disconnected).toBe(true);
  });

  it('fills the width with equal options when block', () => {
    expect(mountSeg({ block: true }).get('[role="radiogroup"]').classes()).toContain('g-seg--block');
    expect(mountSeg({ size: 'sm' }).get('[role="radiogroup"]').classes()).toContain('g-seg--sm');
    expect(mountSeg().get('[role="radiogroup"]').classes()).toContain('g-seg--md');
  });
});
