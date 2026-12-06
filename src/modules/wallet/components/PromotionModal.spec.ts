import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { defineComponent, h, nextTick } from 'vue';
import i18n, { i18nPlugin, loadLanguage } from '@/plugins/i18n';
import PromotionModal from './PromotionModal.vue';

const BaseDialogStub = defineComponent({
  props: { isOpen: Boolean },
  render() { return this.isOpen ? h('div', this.$slots['default']?.()) : null; },
});

enableAutoUnmount(afterEach);
beforeAll(async () => { await loadLanguage('jp'); });
afterEach(() => { i18n.locale = 'us'; });

function render() {
  return mount(PromotionModal, {
    props: { open: true },
    global: {
      plugins: [i18nPlugin],
      stubs: { BaseDialog: BaseDialogStub, IsoScene: true, 'v-icon': true },
    },
  });
}

// The banner is one message whose {holders} slot is the bold part, so each language places it:
// English keeps it in the middle, Japanese puts the date first and the verb last.
describe('the holder incentives banner', () => {
  it('reads as one English sentence with the holders in bold', () => {
    const banner = render().get('.card-fees__banner > span');
    expect(banner.text()).toBe('Starting May 1st, 2027 $GERO holders will enjoy token incentives in the form of fee waivers');
    expect(banner.get('strong').text()).toBe('$GERO holders');
  });

  it('reads as one Japanese sentence, with no space around the bold part', async () => {
    const wrapper = render();
    i18n.locale = 'jp';
    await nextTick();
    const banner = wrapper.get('.card-fees__banner > span');
    expect(banner.text()).toBe('2027年5月1日から、$GERO保有者は手数料免除の形でトークン特典を受けられます。');
    expect(banner.get('strong').text()).toBe('$GERO保有者');
  });
});

// A tier's price is the {price} slot of one message: Japanese writes it with no space before 相当.
describe('a tier price', () => {
  it('keeps the styled figure inside the sentence in English and Japanese', async () => {
    const wrapper = render();
    const line = (): string => wrapper.get('.card-fees__tier-head > span').text();
    expect(line()).toBe('€15 in $GERO');
    expect(wrapper.get('.card-fees__price').text()).toBe('€15');
    i18n.locale = 'jp';
    await nextTick();
    expect(line()).toBe('€15相当の$GERO');
  });
});
