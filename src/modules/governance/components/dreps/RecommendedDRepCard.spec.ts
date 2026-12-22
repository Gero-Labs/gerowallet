// The one card Gero's suggestion is shown with. What it has to get right on every screen: it says
// who is recommending, it offers delegating and checking the record at an ordinary weight, and it
// does nothing by itself.
import { describe, expect, it } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import RecommendedDRepCard from './RecommendedDRepCard.vue';

const ID = 'drep1ygnp6kkhcydfm46jphar96pf2tzaghvlfw7f8f025995l7gsnndg3';
const RECORD = {
  drep_id: ID,
  hex: '261d5ad7c11a9dd7520dfa32e82952c5d45d9f4bbc93a5eaa14b4ff9',
  has_script: false,
  registered: true,
  active: true,
  metadata: { meta_json: { body: { givenName: 'Gero' } } },
};

const $t = (key: string, values?: Record<string, unknown>): string => (values ? `${key}:${JSON.stringify(values)}` : key);

function mountCard(props: Record<string, unknown> = {}): VueWrapper {
  return mount(RecommendedDRepCard, {
    props: { record: RECORD, ...props } as never,
    global: {
      config: { globalProperties: mockGlobalProperties({ $t }) },
      stubs: {
        'v-icon': true,
        'v-btn': { inheritAttrs: false, template: '<button v-bind="$attrs"><slot /></button>' },
      },
    },
  });
}

describe('RecommendedDRepCard', () => {
  it('names the DRep, says Gero is the one recommending it, and gives the one-line reason', () => {
    const card = mountCard();
    expect(card.text()).toContain('Gero');
    expect(card.text()).toContain('governance.recommended.tag');
    expect(card.text()).toContain('governance.recommended.reason');
  });

  it("shows Gero's own mark from the wallet, whatever picture the directory has or lacks", () => {
    const withPicture = { ...RECORD, metadata: { meta_json: { body: { givenName: 'Gero', image: { contentUrl: 'https://example.org/a.png' } } } } };
    for (const record of [RECORD, withPicture]) {
      const mark = mountCard({ record }).get('[data-test="recommended-drep-mark"]');
      expect(mark.attributes('src')).toContain('gero-notext');
      expect(mark.attributes('src')).not.toContain('example.org');
    }
  });

  it('offers delegating at an ordinary weight: never the gradient button', () => {
    const button = mountCard().get('[data-test="recommended-drep-delegate"]');
    expect(button.text()).toContain('governance.recommended.delegate:{"name":"Gero"}');
    expect(button.classes()).toContain('g-btn--secondary');
    expect(button.classes()).not.toContain('g-btn--primary');
  });

  it('does nothing until a button is pressed, then reports which', async () => {
    const card = mountCard();
    expect(card.emitted()).toEqual({});

    await card.get('[data-test="recommended-drep-delegate"]').trigger('click');
    expect(card.emitted('delegate')).toEqual([[RECORD]]);

    await card.get('[data-test="recommended-drep-record"]').trigger('click');
    expect(card.emitted('open')).toEqual([[ID]]);
  });

  it('offers hiding only where the host asks for it', async () => {
    expect(mountCard().find('[data-test="recommended-drep-hide"]').exists()).toBe(false);

    const card = mountCard({ dismissible: true });
    const hide = card.get('[data-test="recommended-drep-hide"]');
    expect(hide.attributes('aria-label')).toBe('governance.recommended.hide');
    await hide.trigger('click');
    expect(card.emitted('hide')).toHaveLength(1);
  });

  it('falls back to the id for a DRep that published no name', () => {
    const card = mountCard({ record: { ...RECORD, metadata: null } });
    expect(card.get('[data-test="recommended-drep-delegate"]').text()).toContain(ID);
  });
});
