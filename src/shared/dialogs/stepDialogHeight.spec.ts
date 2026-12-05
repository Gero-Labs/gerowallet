import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { afterEach, describe, expect, it } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import { defineComponent } from 'vue';
import { createVuetify } from 'vuetify';
import BaseDialog from './BaseDialog.vue';
import { stepDialogHeight } from './stepDialogHeight';

describe('stepDialogHeight', () => {
  it('is the tallest step, capped by the window less the overlay margins', () => {
    expect(stepDialogHeight(600)).toBe('min(600px, calc(100vh - 48px))');
  });

  it('rounds a fractional measurement', () => {
    expect(stepDialogHeight(579.6)).toBe('min(580px, calc(100vh - 48px))');
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])('refuses %s', (px) => {
    expect(() => stepDialogHeight(px)).toThrow(RangeError);
  });
});

/** Renders like an open overlay, so the card is in the DOM. */
const DialogStub = defineComponent({
  props: { modelValue: Boolean },
  template: '<div v-if="modelValue" class="v-overlay v-overlay--active"><slot /></div>',
});

/** Stands in for v-card, to read what BaseDialog hands it. */
const CardStub = defineComponent({
  props: { minHeight: [Number, String], maxHeight: [Number, String] },
  template: '<div class="base-dialog__card"><slot /></div>',
});

const mounted: VueWrapper[] = [];
afterEach(() => {
  mounted.splice(0).forEach(w => w.unmount());
});

function mountDialog(props: Record<string, unknown>) {
  const wrapper = mount(BaseDialog, {
    props: { isOpen: true, title: 'Quick Send', ...props },
    global: {
      plugins: [createVuetify()],
      config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) },
      stubs: { 'v-dialog': DialogStub, 'v-card': CardStub, 'v-img': true, 'v-icon': true, 'v-tooltip': true, CopyButton: true },
    },
  });
  mounted.push(wrapper);
  return wrapper.findComponent(CardStub);
}

describe('BaseDialog card height', () => {
  it('passes a CSS length to the card as both its min-height and its max-height', () => {
    const height = stepDialogHeight(600);
    const card = mountDialog({ minHeight: height, height });
    expect(card.props('minHeight')).toBe(height);
    expect(card.props('maxHeight')).toBe(height);
  });

  it('still takes pixels', () => {
    const card = mountDialog({ minHeight: 340 });
    expect(card.props('minHeight')).toBe(340);
  });
});
