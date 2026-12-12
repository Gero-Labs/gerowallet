import { mockGlobalProperties } from '@test/helpers/globalProperties';
import * as Vue from 'vue';
import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ state: { mode: 'dark', theme: 'dark' } }));

vi.mock('@/shared/appearance/useAppearance', async () => {
  const { computed, reactive } = await import('vue');
  const state = (h.state = reactive(h.state));
  return {
    appearanceMode: computed(() => state.mode),
    resolvedTheme: computed(() => state.theme),
  };
});
vi.mock('@/stores/geroStore', () => ({
  default: { setAppearance: vi.fn(async () => undefined) },
}));

import AppearanceSwitchSfc from './AppearanceSwitch.vue';
import GeroStore from '@/stores/geroStore';

enableAutoUnmount(afterEach);

const AppearanceSwitch = AppearanceSwitchSfc as unknown as Parameters<typeof mount>[0];
function mountSwitch() {
  return mount(AppearanceSwitch, {
    attachTo: document.body,
    global: {
      config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) },
      stubs: { 'v-icon': { render: () => Vue.h('i') } },
    },
  });
}
const radio = (wrapper: ReturnType<typeof mountSwitch>, value: 'dark' | 'light') => wrapper.find(`[data-test="appearance-switch-${value}"]`);

describe('AppearanceSwitch', () => {
  beforeEach(() => {
    h.state.mode = 'dark';
    h.state.theme = 'dark';
    vi.mocked(GeroStore.setAppearance).mockClear();
  });

  it('is a radio group of two labelled radios', () => {
    const wrapper = mountSwitch();
    expect(wrapper.find('[role="radiogroup"]').attributes('aria-label')).toBe('settings.appearance');
    const radios = wrapper.findAll('[role="radio"]');
    expect(radios).toHaveLength(2);
    expect(radio(wrapper, 'dark').attributes('aria-label')).toBe('settings.appearanceDark');
    expect(radio(wrapper, 'light').attributes('aria-label')).toBe('settings.appearanceLight');
  });

  it('switches to light when the sun is clicked in the dark theme', async () => {
    const wrapper = mountSwitch();
    expect(radio(wrapper, 'dark').attributes('aria-checked')).toBe('true');
    expect(radio(wrapper, 'light').attributes('aria-checked')).toBe('false');
    await radio(wrapper, 'light').trigger('click');
    await flushPromises();
    expect(GeroStore.setAppearance).toHaveBeenCalledWith('light');
  });

  it('checks the sun when the mode follows a light system', () => {
    h.state.mode = 'system';
    h.state.theme = 'light';
    const wrapper = mountSwitch();
    expect(radio(wrapper, 'light').attributes('aria-checked')).toBe('true');
    expect(radio(wrapper, 'dark').attributes('aria-checked')).toBe('false');
  });

  it('moves the choice with the arrow keys', async () => {
    const wrapper = mountSwitch();
    await radio(wrapper, 'dark').trigger('keydown', { key: 'ArrowRight' });
    await flushPromises();
    expect(GeroStore.setAppearance).toHaveBeenCalledWith('light');
  });

  it('keeps the shown theme and says so when the save fails', async () => {
    vi.mocked(GeroStore.setAppearance).mockRejectedValueOnce(new Error('db'));
    const wrapper = mountSwitch();
    expect(wrapper.find('[role="status"]').text()).toBe('');
    expect(wrapper.find('[data-test="appearance-switch-error"]').exists()).toBe(false);
    await radio(wrapper, 'light').trigger('click');
    await flushPromises();
    expect(radio(wrapper, 'dark').attributes('aria-checked')).toBe('true');
    expect(wrapper.find('[role="status"]').text()).toBe('settings.appearanceSaveFailed');
    expect(wrapper.find('[data-test="appearance-switch-error"]').text()).toBe('settings.appearanceSaveFailed');
  });

  it('clears the failure while a new save is under way, so a second failure is announced again', async () => {
    vi.mocked(GeroStore.setAppearance).mockRejectedValueOnce(new Error('db'));
    const wrapper = mountSwitch();
    await radio(wrapper, 'light').trigger('click');
    await flushPromises();
    let fail: (error: Error) => void = () => {};
    vi.mocked(GeroStore.setAppearance).mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
    await radio(wrapper, 'light').trigger('click');
    expect(wrapper.find('[role="status"]').text()).toBe('');
    fail(new Error('db'));
    await flushPromises();
    expect(wrapper.find('[role="status"]').text()).toBe('settings.appearanceSaveFailed');
  });

  it('does nothing when the theme already shown is clicked in system mode', async () => {
    h.state.mode = 'system';
    h.state.theme = 'light';
    const wrapper = mountSwitch();
    await radio(wrapper, 'light').trigger('click');
    await flushPromises();
    expect(GeroStore.setAppearance).not.toHaveBeenCalled();
  });
});
