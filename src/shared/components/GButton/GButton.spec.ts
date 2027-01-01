// GButton's result states: pending, success and error on the button itself. A button that does
// not opt in (no `state`, no state label) must render and behave exactly as it always has.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineComponent, h } from 'vue';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import GButton from './GButton.vue';

enableAutoUnmount(afterEach);

type State = 'idle' | 'pending' | 'success' | 'error';

// The template GButton had before the states, kept here to prove the default path unchanged.
const LegacyGButton = defineComponent({
  inheritAttrs: false,
  props: {
    tier: { type: String, default: 'secondary' },
    compact: Boolean,
    block: Boolean,
    disabled: Boolean,
    loading: Boolean,
  },
  template: `<v-btn :class="['g-btn', 'g-btn--' + tier, { 'g-btn--compact': compact }]" :disabled="disabled || loading"
    :loading="loading" :block="block" variant="flat" v-bind="$attrs"><slot /></v-btn>`,
});

const LABELS = { pendingLabel: 'Sending', successLabel: 'Sent', errorLabel: 'Not sent. Try again' };

function render(props: Record<string, unknown> = {}, attrs: Record<string, unknown> = {}, slot = 'Send') {
  return mount(GButton, {
    props: props as never,
    attrs,
    slots: { default: () => slot },
    global: { plugins: [createTestVuetify()] },
    attachTo: document.body,
  });
}

const button = (w: ReturnType<typeof render>) => w.get('button');
const visibleFaces = (w: ReturnType<typeof render>) => w.findAll('.g-btn__face').filter(f => f.attributes('aria-hidden') !== 'true');
const live = (w: ReturnType<typeof render>, kind: 'status' | 'alert') => w.get(`[data-g-btn-live="${kind}"]`);
// The markup without Vue's scope attributes, which differ between an SFC and an inline component.
const markup = (html: string) => html.replace(/\sdata-v-[0-9a-f]+(="")?/g, '');

describe('GButton without a state', () => {
  const cases: [string, Record<string, unknown>, Record<string, unknown>][] = [
    ['secondary by default', {}, {}],
    ['primary, compact, block', { tier: 'primary', compact: true, block: true }, {}],
    ['disabled destructive', { tier: 'destructive', disabled: true }, { 'data-test': 'remove' }],
    ['loading tertiary', { tier: 'tertiary', loading: true }, { class: 'extra', type: 'submit' }],
  ];

  it.each(cases)('renders exactly as before: %s', (_name, props, attrs) => {
    const now = render(props, attrs);
    const before = mount(LegacyGButton, {
      props: props as never,
      attrs,
      slots: { default: () => 'Send' },
      global: { plugins: [createTestVuetify()] },
    });
    expect(markup(now.html())).toBe(markup(before.html()));
    expect(now.find('.g-btn__faces').exists()).toBe(false);
    expect(now.find('[role="status"]').exists()).toBe(false);
    expect(button(now).attributes('aria-disabled')).toBeUndefined();
  });

  it('passes clicks straight through', async () => {
    const onClick = vi.fn();
    const w = render({}, { onClick });
    await button(w).trigger('click');
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('keeps `loading`: disabled, Vuetify spinner, aria-busy, no click', async () => {
    const onClick = vi.fn();
    const w = render({ loading: true }, { onClick });
    expect(button(w).attributes('disabled')).toBeDefined();
    expect(button(w).classes()).toContain('v-btn--loading');
    expect(button(w).attributes('aria-busy')).toBe('true');
    expect(w.find('.v-btn__loader .v-progress-circular').exists()).toBe(true);
    await button(w).trigger('click');
    expect(onClick).not.toHaveBeenCalled();
  });
});

describe('GButton states', () => {
  it('idle: the slot label, clickable, nothing announced', async () => {
    const onClick = vi.fn();
    const w = render({ state: 'idle', ...LABELS }, { onClick });
    expect(visibleFaces(w).map(f => f.text())).toEqual(['Send']);
    expect(button(w).attributes('aria-disabled')).toBeUndefined();
    expect(button(w).attributes('aria-busy')).toBeUndefined();
    await button(w).trigger('click');
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(live(w, 'status').text()).toBe('');
    expect(live(w, 'alert').text()).toBe('');
  });

  it('pending: a spinner and its label, busy and held but focusable, clicks ignored', async () => {
    const onClick = vi.fn();
    const w = render({ state: 'pending', ...LABELS }, { onClick });
    const el = button(w);
    expect(el.attributes('aria-busy')).toBe('true');
    expect(el.attributes('aria-disabled')).toBe('true');
    expect(el.attributes('disabled')).toBeUndefined();
    (el.element as HTMLButtonElement).focus();
    expect(document.activeElement).toBe(el.element);
    const [face] = visibleFaces(w);
    expect(face.text()).toBe('Sending');
    expect(face.find('.v-progress-circular').exists()).toBe(true);
    await el.trigger('click');
    expect(onClick).not.toHaveBeenCalled();
  });

  it('pending without its own label shows the idle label beside the spinner', () => {
    const w = render({ state: 'pending' });
    const [face] = visibleFaces(w);
    expect(face.text()).toBe('Send');
    expect(face.find('.v-progress-circular').exists()).toBe(true);
  });

  it('success: a check and its label, held, clicks ignored', async () => {
    const onClick = vi.fn();
    const w = render({ state: 'success', ...LABELS }, { onClick });
    const el = button(w);
    expect(el.attributes('aria-disabled')).toBe('true');
    expect(el.attributes('aria-busy')).toBeUndefined();
    expect(el.attributes('disabled')).toBeUndefined();
    const [face] = visibleFaces(w);
    expect(face.text()).toBe('Sent');
    expect(face.find('.g-btn__check').exists()).toBe(true);
    await el.trigger('click');
    expect(onClick).not.toHaveBeenCalled();
  });

  it('error: an alert icon and the retry label, clickable again', async () => {
    const onClick = vi.fn();
    const w = render({ state: 'error', ...LABELS }, { onClick });
    const el = button(w);
    expect(el.attributes('aria-disabled')).toBeUndefined();
    expect(el.attributes('aria-busy')).toBeUndefined();
    expect(visibleFaces(w).map(f => f.text())).toEqual(['Not sent. Try again']);
    await el.trigger('click');
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('a held press neither submits a form nor reaches the row behind it', () => {
    const onRow = vi.fn();
    const w = render({ state: 'pending' }, { type: 'submit' });
    button(w).element.parentElement!.addEventListener('click', onRow);
    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    button(w).element.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(onRow).not.toHaveBeenCalled();
  });

  it('keeps every label in the DOM, in one grid cell, with only the current one visible', async () => {
    const w = render({ state: 'idle', ...LABELS });
    const faces = w.findAll('.g-btn__face');
    expect(faces.map(f => f.text())).toEqual(['Send', 'Sending', 'Sent', 'Not sent. Try again']);
    for (const state of ['idle', 'pending', 'success', 'error'] as State[]) {
      await w.setProps({ state } as never);
      const shown = faces.filter(f => f.attributes('aria-hidden') !== 'true');
      expect(shown).toHaveLength(1);
      expect(shown[0].classes()).toContain('g-btn__face--on');
      expect(faces.filter(f => f.classes('g-btn__face--off'))).toHaveLength(3);
      // The button's name is the visible label alone.
      expect(shown[0].text()).toBe({ idle: 'Send', pending: 'Sending', success: 'Sent', error: 'Not sent. Try again' }[state]);
    }
  });

  it('announces each state: politely for pending and success, as an alert for an error', async () => {
    const w = render({ state: 'idle', ...LABELS });
    expect(live(w, 'status').attributes('role')).toBe('status');
    expect(live(w, 'alert').attributes('role')).toBe('alert');
    // Beside the button, never inside it: a button's content is its accessible name.
    expect(button(w).find('[role="status"]').exists()).toBe(false);

    await w.setProps({ state: 'pending' } as never);
    expect(live(w, 'status').text()).toBe('Sending');
    expect(live(w, 'alert').text()).toBe('');
    await w.setProps({ state: 'success' } as never);
    expect(live(w, 'status').text()).toBe('Sent');
    await w.setProps({ state: 'error' } as never);
    expect(live(w, 'status').text()).toBe('');
    expect(live(w, 'alert').text()).toBe('Not sent. Try again');
    await w.setProps({ state: 'idle' } as never);
    expect(live(w, 'status').text()).toBe('');
    expect(live(w, 'alert').text()).toBe('');
  });

  it('announces the shown label when a state has none of its own', async () => {
    const w = render({ state: 'idle' });
    await w.setProps({ state: 'pending' } as never);
    expect(live(w, 'status').text()).toBe('Send');
  });

  it('wears the state look only while live: disabled or loading keeps their own', async () => {
    const onClick = vi.fn();
    const w = render({ state: 'error', ...LABELS }, { onClick });
    expect(button(w).classes()).toContain('g-btn--state-error');
    await w.setProps({ disabled: true } as never);
    expect(button(w).classes().filter(c => c.startsWith('g-btn--state-'))).toEqual([]);
    expect(button(w).attributes('disabled')).toBeDefined();
    await button(w).trigger('click');
    expect(onClick).not.toHaveBeenCalled();
    await w.setProps({ disabled: false, loading: true } as never);
    expect(button(w).classes().filter(c => c.startsWith('g-btn--state-'))).toEqual([]);
    expect(button(w).classes()).toContain('v-btn--loading');
  });

  it('draws the state layer in the button\'s own shape, so the success ring surrounds the pill', () => {
    // The button clips its content to its radius: a square layer lost the ring at the rounded ends.
    const sfc = readFileSync(join(__dirname, 'GButton.vue'), 'utf8');
    const at = sfc.indexOf('.v-btn.g-btn.g-btn--stateful::before {');
    expect(at).toBeGreaterThan(-1);
    const layer = sfc.slice(at, sfc.indexOf('}', at));
    expect(layer).toContain('inset: 0;');
    expect(layer).toContain('border-radius: inherit;');
    expect(layer).toContain('box-shadow: var(--g-btn-state-ring, none);');
  });

  it("keeps the caller's scoped-style attribute on the button", () => {
    const Caller = defineComponent({
      __scopeId: 'data-v-caller',
      render: () => h(GButton, { state: 'idle', class: 'caller-class' }, { default: () => 'Send' }),
    });
    const w = mount(Caller, { global: { plugins: [createTestVuetify()] } });
    const el = w.get('button');
    expect(el.classes()).toContain('caller-class');
    expect(el.attributes()).toHaveProperty('data-v-caller');
  });
});
