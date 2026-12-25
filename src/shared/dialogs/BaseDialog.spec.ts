import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { afterEach, describe, expect, it } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import { defineComponent, nextTick } from 'vue';
import { createVuetify } from 'vuetify';
import BaseDialog from './BaseDialog.vue';

/**
 * Issue 1594: a keyboard user who opens a dialog and closes it lands back on the
 * control that opened it, and the close button has a name. The dialog stub renders
 * like an open overlay and lets the test end the leave transition.
 */
const DialogStub = defineComponent({
  props: { modelValue: Boolean },
  emits: ['after-leave', 'update:modelValue'],
  template: '<div v-if="modelValue" class="v-overlay v-overlay--active"><slot /></div>',
});

const mounted: VueWrapper[] = [];
afterEach(() => {
  mounted.splice(0).forEach(w => w.unmount());
  document.body.innerHTML = '';
});

function setup() {
  const opener = document.createElement('button');
  opener.textContent = 'Send';
  document.body.appendChild(opener);
  opener.focus();
  const wrapper = mount(BaseDialog, {
    attachTo: document.body,
    props: { isOpen: false, title: 'Quick Send' },
    global: {
      plugins: [createVuetify()],
      config: { globalProperties: mockGlobalProperties({ $t: (key: string) => (key === 'common.close' ? 'Close' : key) }) },
      stubs: { 'v-dialog': DialogStub, 'v-img': true, 'v-icon': true, 'v-tooltip': true, CopyButton: true },
    },
  });
  mounted.push(wrapper);
  const leave = () => wrapper.findComponent(DialogStub).vm.$emit('after-leave');
  return { opener, wrapper, leave };
}

describe('BaseDialog keyboard focus (issue 1594)', () => {
  it('names its close button', async () => {
    const { wrapper } = setup();
    await wrapper.setProps({ isOpen: true });
    expect(wrapper.find('.close-button').attributes('aria-label')).toBe('Close');
  });

  it('returns focus to the control that opened it once it has closed', async () => {
    const { opener, wrapper, leave } = setup();
    await wrapper.setProps({ isOpen: true });
    (wrapper.find('.close-button').element as HTMLElement).focus();
    await wrapper.setProps({ isOpen: false });
    await nextTick();
    leave();
    expect(document.activeElement).toBe(opener);
  });

  it('leaves focus alone when the user has moved it somewhere else', async () => {
    const { wrapper, leave } = setup();
    await wrapper.setProps({ isOpen: true });
    await wrapper.setProps({ isOpen: false });
    const elsewhere = document.createElement('input');
    document.body.appendChild(elsewhere);
    elsewhere.focus();
    leave();
    expect(document.activeElement).toBe(elsewhere);
  });

  it('a dialog opened from inside another returns focus to the control in the first', async () => {
    // Dialog A is still open: its overlay is active and holds the control that opened B.
    const outer = document.createElement('div');
    outer.className = 'v-overlay v-overlay--active';
    const inner = document.createElement('button');
    outer.appendChild(inner);
    document.body.appendChild(outer);
    const { wrapper, leave } = setup();
    inner.focus();
    await wrapper.setProps({ isOpen: true });
    (wrapper.find('.close-button').element as HTMLElement).focus();
    await wrapper.setProps({ isOpen: false });
    await nextTick();
    leave();
    expect(document.activeElement).toBe(inner);
  });

  it('does nothing when the opener is gone', async () => {
    const { opener, wrapper, leave } = setup();
    await wrapper.setProps({ isOpen: true });
    opener.remove();
    await wrapper.setProps({ isOpen: false });
    leave();
    expect(document.activeElement).toBe(document.body);
  });
});

describe('BaseDialog header icon', () => {
  it('draws an icon in the one theme colour, whatever colour a caller asks for', async () => {
    const { wrapper } = setup();
    await wrapper.setProps({ isOpen: true, icon: 'mdi-lock-outline', iconColor: 'warning' } as Record<string, unknown>);
    expect(wrapper.find('.g-list-icon v-icon-stub').attributes('color')).toBe('var(--g-text-0)');
  });

  it('paints a one-colour image through a mask, and shows a picture as it is', async () => {
    const { wrapper } = setup();
    await wrapper.setProps({ isOpen: true, img: 'data:image/svg+xml,x', imgMono: true });
    expect(wrapper.find('.base-dialog-img-mask').exists()).toBe(true);
    expect(wrapper.find('v-img-stub').exists()).toBe(false);
    await wrapper.setProps({ imgMono: false });
    expect(wrapper.find('.base-dialog-img-mask').exists()).toBe(false);
    expect(wrapper.find('v-img-stub').exists()).toBe(true);
  });
});
