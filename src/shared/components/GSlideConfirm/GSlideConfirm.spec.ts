// GSlideConfirm: slide (or press Enter) to confirm the final step of a send. It only emits
// `confirm`, exactly once per completed gesture or key press, and never while it is held by the
// parent (pending, success) or disabled.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, nextTick, ref } from 'vue';
import { enableAutoUnmount, mount, type VueWrapper } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';

vi.mock('@/shared/composables/useTranslation', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key}:${Object.values(params).join(',')}` : key),
  }),
}));

import GSlideConfirm from './GSlideConfirm.vue';

enableAutoUnmount(afterEach);

type Props = Record<string, unknown>;
const LABELS = { pendingLabel: 'Sending…', successLabel: 'Sent', errorLabel: 'Slide to try again' };

/** The track's padding box in px: the thumb travels 302 - 2 x 3 - 56 = 240 px while held. */
const TRACK_WIDTH = 302;
const TRAVEL = 240;

function render(props: Props = {}) {
  const wrapper = mount(GSlideConfirm, {
    props: { label: 'Slide to send', ...props } as never,
    global: { plugins: [createTestVuetify()] },
    attachTo: document.body,
  });
  Object.defineProperty(wrapper.element, 'clientWidth', { configurable: true, value: TRACK_WIDTH });
  return wrapper;
}

const thumb = (w: VueWrapper) => w.get<HTMLElement>('[role="slider"]');
const valueNow = (w: VueWrapper) => thumb(w).attributes('aria-valuenow');
const confirms = (w: VueWrapper) => w.emitted('confirm')?.length ?? 0;
const live = (w: VueWrapper, kind: 'status' | 'alert') => w.get(`[data-g-slide-live="${kind}"]`).text();

async function down(w: VueWrapper, clientX = 0, pointerId = 1) {
  await thumb(w).trigger('pointerdown', { pointerId, clientX, button: 0, pointerType: 'mouse' });
}
async function move(w: VueWrapper, clientX: number, pointerId = 1) {
  await thumb(w).trigger('pointermove', { pointerId, clientX, pointerType: 'mouse' });
}
async function up(w: VueWrapper, clientX: number, pointerId = 1) {
  await thumb(w).trigger('pointerup', { pointerId, clientX, pointerType: 'mouse' });
}
async function key(w: VueWrapper, name: string, init: Record<string, unknown> = {}) {
  await thumb(w).trigger('keydown', { key: name, ...init });
}

describe('GSlideConfirm markup', () => {
  it('is a focusable slider that is not a button (no ARIA role exception), named by its label', () => {
    const w = render({ dataTest: 'send-submit' });
    const control = thumb(w);
    expect(control.element.tagName).toBe('DIV');
    expect(control.attributes('tabindex')).toBe('0');
    expect(control.attributes('type')).toBeUndefined();
    expect(control.attributes('aria-label')).toBe('Slide to send');
    expect(control.attributes('aria-valuemin')).toBe('0');
    expect(control.attributes('aria-valuemax')).toBe('100');
    expect(control.attributes('aria-valuenow')).toBe('0');
    expect(control.attributes('aria-valuetext')).toBe('slideConfirm.progress:0');
    expect(control.attributes('aria-disabled')).toBeUndefined();
    expect(control.attributes('data-test')).toBe('send-submit');
    // The keyboard equivalent is stated, tied to the control.
    const hint = w.get(`#${control.attributes('aria-describedby')}`);
    expect(hint.text()).toBe('slideConfirm.keyboardHint');
    expect(hint.classes()).toContain('g-sr-only');
    // The instruction shows in the track, hidden from AT (it is the control's name).
    expect(w.get('[data-test="g-slide-label"]').text()).toBe('Slide to send');
    expect(w.get('[data-test="g-slide-label"]').attributes('aria-hidden')).toBe('true');
  });

  it('keeps a pointer pressed on the track or the thumb from reaching a BottomSheet behind it', async () => {
    const sheetDown = vi.fn();
    const Host = defineComponent({
      setup: () => () => h('div', { onPointerdown: sheetDown }, [h(GSlideConfirm, { label: 'Slide to send' })]),
    });
    const w = mount(Host, { global: { plugins: [createTestVuetify()] }, attachTo: document.body });
    await w.get('.g-slide').trigger('pointerdown', { pointerId: 1, clientX: 100, button: 0, pointerType: 'touch' });
    await w.get('[role="slider"]').trigger('pointerdown', { pointerId: 2, clientX: 0, button: 0, pointerType: 'touch' });
    expect(sheetDown).not.toHaveBeenCalled();
  });
});

function box(left: number, width: number): DOMRect {
  return { left, right: left + width, width, x: left, top: 0, y: 0, bottom: 48, height: 48, toJSON: () => ({}) } as DOMRect;
}

/** Where a browser has the thumb mid-transition: the track at x 0 with its 1px edge, the thumb at `left`. */
function placeThumb(w: VueWrapper, left: number, width = 56) {
  vi.spyOn(w.element, 'getBoundingClientRect').mockReturnValue(box(0, TRACK_WIDTH + 2));
  Object.defineProperty(w.element, 'clientLeft', { configurable: true, value: 1 });
  vi.spyOn(thumb(w).element, 'getBoundingClientRect').mockReturnValue(box(left, width));
}

// Seen in Chrome: the second drag of a part-way-then-full pair confirmed nothing. The press came
// 8 ms after the first release, while the thumb was still springing home (170 px out), so it
// landed on the bare track; a press that did land on the moving knob dragged it from home, not
// from under the pointer, and fell short of the end.
describe('GSlideConfirm drag while the thumb springs home', () => {
  it('a press at home grabs the thumb that is still on its way back, and a full drag confirms', async () => {
    const w = render();
    await down(w, 10);
    await move(w, 10 + TRAVEL * 0.5);
    await up(w, 10 + TRAVEL * 0.5);
    expect(confirms(w)).toBe(0);
    placeThumb(w, 171);
    await w.get('.g-slide').trigger('pointerdown', { pointerId: 2, clientX: 20, button: 0, pointerType: 'mouse' });
    expect(w.classes()).toContain('g-slide--held');
    expect(valueNow(w)).toBe('0');
    await move(w, 20 + TRAVEL, 2);
    expect(confirms(w)).toBe(1);
  });

  it('a press on the moving knob keeps it under the pointer, and a drag to the end confirms', async () => {
    const w = render();
    await down(w, 10);
    await move(w, 10 + TRAVEL * 0.5);
    await up(w, 10 + TRAVEL * 0.5);
    // The knob's left edge 120 px into the padding box: (120 - 3) / 240 of the way.
    placeThumb(w, 121);
    await down(w, 140, 2);
    expect(valueNow(w)).toBe(String(Math.round(((120 - 3) / TRAVEL) * 100)));
    await move(w, 140 + (TRAVEL - (120 - 3)), 2);
    expect(confirms(w)).toBe(1);
  });

  it('a press on the bare track, away from home and the knob, grabs nothing', async () => {
    const w = render();
    placeThumb(w, 4, 40);
    await w.get('.g-slide').trigger('pointerdown', { pointerId: 1, clientX: 200, button: 0, pointerType: 'mouse' });
    expect(w.classes()).not.toContain('g-slide--held');
    await move(w, 200 + TRAVEL);
    expect(confirms(w)).toBe(0);
  });
});

describe('GSlideConfirm pointer', () => {
  it('springs back below the threshold and confirms nothing', async () => {
    const w = render();
    await down(w, 10);
    expect(w.classes()).toContain('g-slide--held');
    expect(w.classes()).toContain('g-slide--lens');
    await move(w, 10 + TRAVEL * 0.5);
    expect(valueNow(w)).toBe('50');
    await up(w, 10 + TRAVEL * 0.5);
    expect(confirms(w)).toBe(0);
    expect(valueNow(w)).toBe('0');
    expect(w.classes()).not.toContain('g-slide--held');
  });

  it('confirms once when released past the threshold, then goes home if the parent does not hold it', async () => {
    const w = render();
    await down(w);
    await move(w, TRAVEL * 0.95);
    expect(confirms(w)).toBe(0);
    await up(w, TRAVEL * 0.95);
    expect(confirms(w)).toBe(1);
    await nextTick();
    expect(valueNow(w)).toBe('0');
    // Another release of that same pointer does nothing.
    await up(w, TRAVEL);
    expect(confirms(w)).toBe(1);
  });

  it('confirms the moment the thumb reaches the end, once', async () => {
    const w = render();
    await down(w);
    await move(w, TRAVEL * 2);
    expect(confirms(w)).toBe(1);
    expect(w.classes()).not.toContain('g-slide--held');
    await move(w, TRAVEL * 3);
    await up(w, TRAVEL * 3);
    expect(confirms(w)).toBe(1);
  });

  it('honours a lower threshold', async () => {
    const w = render({ threshold: 0.5 });
    await down(w);
    await move(w, TRAVEL * 0.6);
    await up(w, TRAVEL * 0.6);
    expect(confirms(w)).toBe(1);
  });

  it('ignores another pointer, a secondary mouse button, and a cancelled drag', async () => {
    const w = render();
    await thumb(w).trigger('pointerdown', { pointerId: 1, clientX: 0, button: 2, pointerType: 'mouse' });
    expect(w.classes()).not.toContain('g-slide--held');
    await down(w, 0, 1);
    await move(w, TRAVEL, 2);
    expect(valueNow(w)).toBe('0');
    await move(w, TRAVEL * 0.95, 1);
    await thumb(w).trigger('pointercancel', { pointerId: 1, clientX: TRAVEL * 0.95, pointerType: 'mouse' });
    expect(confirms(w)).toBe(0);
    expect(valueNow(w)).toBe('0');
  });

  it('stays at the end while the parent holds it pending, and goes home on error', async () => {
    // A parent that starts its work on confirm, as the send dialogs do.
    const state = ref<'idle' | 'pending' | 'error'>('idle');
    const Host = defineComponent({
      setup: () => () => h(GSlideConfirm, {
        label: 'Slide to send', ...LABELS, state: state.value, onConfirm: () => { state.value = 'pending'; },
      }),
    });
    const host = mount(Host, { global: { plugins: [createTestVuetify()] }, attachTo: document.body });
    Object.defineProperty(host.get('.g-slide').element, 'clientWidth', { configurable: true, value: TRACK_WIDTH });
    const w = host.findComponent(GSlideConfirm);
    await down(w);
    await move(w, TRAVEL);
    await nextTick();
    await nextTick();
    expect(state.value).toBe('pending');
    expect(w.emitted('confirm')).toHaveLength(1);
    expect(valueNow(w)).toBe('100');
    expect(thumb(w).attributes('aria-disabled')).toBe('true');
    state.value = 'error';
    await nextTick();
    expect(valueNow(w)).toBe('0');
    expect(thumb(w).attributes('aria-disabled')).toBeUndefined();
  });
});

describe('GSlideConfirm keyboard', () => {
  it.each(['Enter', ' ', 'End'])('%j confirms at once, once per press', async (name) => {
    const w = render();
    await key(w, name);
    expect(confirms(w)).toBe(1);
    await key(w, name, { repeat: true });
    expect(confirms(w)).toBe(1);
  });

  it('never confirms twice for two presses in the same tick', async () => {
    const w = render();
    const el = thumb(w).element;
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    el.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
    expect(confirms(w)).toBe(1);
  });

  it('moves in tenths with the arrows; reaching the end confirms; Home returns', async () => {
    const w = render();
    for (let i = 0; i < 9; i++) await key(w, 'ArrowRight');
    expect(valueNow(w)).toBe('90');
    expect(thumb(w).attributes('aria-valuetext')).toBe('slideConfirm.progress:90');
    expect(confirms(w)).toBe(0);
    await key(w, 'ArrowLeft');
    await key(w, 'ArrowDown');
    expect(valueNow(w)).toBe('70');
    await key(w, 'ArrowUp');
    expect(valueNow(w)).toBe('80');
    await key(w, 'Home');
    expect(valueNow(w)).toBe('0');
    for (let i = 0; i < 10; i++) await key(w, 'ArrowRight');
    expect(confirms(w)).toBe(1);
  });

  it('a held-down arrow stops one step short: the end needs a fresh press', async () => {
    const w = render();
    for (let i = 0; i < 9; i++) await key(w, 'ArrowRight', { repeat: i > 0 });
    await key(w, 'ArrowRight', { repeat: true });
    expect(confirms(w)).toBe(0);
    expect(valueNow(w)).toBe('90');
    await key(w, 'ArrowRight');
    expect(confirms(w)).toBe(1);
  });

  it('prevents the default of the keys it handles, and leaves Tab alone', async () => {
    const w = render();
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    thumb(w).element.dispatchEvent(enter);
    thumb(w).element.dispatchEvent(tab);
    expect(enter.defaultPrevented).toBe(true);
    expect(tab.defaultPrevented).toBe(false);
  });

  it('a click (a tap without a slide) confirms nothing', async () => {
    const w = render();
    await thumb(w).trigger('click');
    expect(confirms(w)).toBe(0);
  });

  it('goes home when focus leaves it part way', async () => {
    const w = render();
    await key(w, 'ArrowRight');
    await key(w, 'ArrowRight');
    expect(valueNow(w)).toBe('20');
    await thumb(w).trigger('blur');
    expect(valueNow(w)).toBe('0');
  });
});

describe('GSlideConfirm states', () => {
  it.each([
    ['disabled', { disabled: true }],
    ['pending', { state: 'pending', ...LABELS }],
    ['success', { state: 'success', ...LABELS }],
  ])('ignores every input while %s', async (_name, props) => {
    const w = render(props);
    expect(thumb(w).attributes('aria-disabled')).toBe('true');
    for (const name of ['Enter', ' ', 'End', 'ArrowRight']) await key(w, name);
    await down(w);
    await move(w, TRAVEL * 2);
    await up(w, TRAVEL * 2);
    expect(confirms(w)).toBe(0);
    expect(w.classes()).not.toContain('g-slide--held');
  });

  it('disabled: no fill, still focusable', () => {
    const w = render({ disabled: true });
    expect(w.classes()).toContain('g-slide--disabled');
    expect(thumb(w).attributes('disabled')).toBeUndefined();
    expect(valueNow(w)).toBe('0');
  });

  it('pending: full, a spinner and the pending label, busy, announced politely', async () => {
    const w = render({ ...LABELS });
    await w.setProps({ state: 'pending' });
    await nextTick();
    expect(w.classes()).toContain('g-slide--pending');
    expect(valueNow(w)).toBe('100');
    expect(thumb(w).attributes('aria-busy')).toBe('true');
    expect(thumb(w).attributes('aria-label')).toBe('Sending…');
    expect(thumb(w).attributes('aria-valuetext')).toBe('Sending…');
    expect(w.find('.v-progress-circular').exists()).toBe(true);
    expect(w.get('[data-test="g-slide-status"]').text()).toBe('Sending…');
    expect(w.find('[data-test="g-slide-label"]').exists()).toBe(false);
    expect(live(w, 'status')).toBe('Sending…');
    expect(live(w, 'alert')).toBe('');
  });

  it('success: a drawn check and the success label, announced politely', async () => {
    const w = render({ ...LABELS });
    await w.setProps({ state: 'success' });
    await nextTick();
    expect(w.find('.g-slide__check').exists()).toBe(true);
    expect(w.get('[data-test="g-slide-status"]').text()).toBe('Sent');
    expect(thumb(w).attributes('aria-busy')).toBeUndefined();
    expect(live(w, 'status')).toBe('Sent');
  });

  it('error: home, the error label as instruction and name, an alert, and sliding again retries', async () => {
    const w = render({ ...LABELS });
    await w.setProps({ state: 'error' });
    await nextTick();
    expect(w.classes()).toContain('g-slide--error');
    expect(valueNow(w)).toBe('0');
    expect(w.get('[data-test="g-slide-label"]').text()).toBe('Slide to try again');
    expect(thumb(w).attributes('aria-label')).toBe('Slide to try again');
    expect(thumb(w).attributes('aria-disabled')).toBeUndefined();
    expect(live(w, 'alert')).toBe('Slide to try again');
    expect(live(w, 'status')).toBe('');
    await key(w, 'Enter');
    expect(confirms(w)).toBe(1);
  });

  it('falls back to the label when a state has no label of its own', async () => {
    const w = render();
    await w.setProps({ state: 'pending' });
    expect(w.get('[data-test="g-slide-status"]').text()).toBe('Slide to send');
  });
});

describe('GSlideConfirm reduced motion', () => {
  let original: typeof window.matchMedia;
  beforeEach(() => {
    original = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })) as unknown as typeof window.matchMedia;
  });
  afterEach(() => { window.matchMedia = original; });

  it('no lens, no widening, no spring: the still class, and the knob keeps its width while held', async () => {
    const w = render();
    expect(w.classes()).toContain('g-slide--still');
    await down(w);
    expect(w.classes()).toContain('g-slide--held');
    expect(w.classes()).not.toContain('g-slide--lens');
    expect((w.element as HTMLElement).style.getPropertyValue('--slide-w')).toBe('48px');
    // The knob travels its full track at rest width: 302 - 6 - 40 = 256 px.
    await move(w, 256);
    expect(confirms(w)).toBe(1);
  });

  it('without reduced motion the held thumb widens', async () => {
    window.matchMedia = original;
    const w = render();
    expect(w.classes()).not.toContain('g-slide--still');
    expect((w.element as HTMLElement).style.getPropertyValue('--slide-w')).toBe('48px');
    await down(w);
    expect((w.element as HTMLElement).style.getPropertyValue('--slide-w')).toBe('56px');
  });
});
