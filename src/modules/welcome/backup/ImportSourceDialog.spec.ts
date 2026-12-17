import { describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import Dialog from './ImportSourceDialog.vue';

vi.mock('@/shared/dialogs/BaseDialog.vue', () => ({
  default: { props: ['title', 'subtitle'], emits: ['close'], template: '<section :data-title="title"><slot /></section>' },
}));
vi.mock('@/shared/components/GButton/GButton.vue', () => ({ default: { template: '<button><slot /></button>' } }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

describe('ImportSourceDialog', () => {
  it('lists Eternl as a source, with no Beta mark, and reports the choice, or a cancel', async () => {
    const ui = mount(Dialog, { global: { plugins: [createTestVuetify()] } });
    expect(ui.get('section').attributes('data-title')).toBe('walletImport.otherTitle');
    const eternl = ui.get('.import-source-eternl');
    expect(eternl.text()).toContain('walletImport.sourceEternl');
    expect(eternl.text()).not.toContain('settings.ownership.beta');
    expect(eternl.text()).toContain('walletImport.sourceEternlDesc');
    await eternl.trigger('click');
    expect(ui.emitted('choose')).toEqual([['eternl']]);
    await ui.get('.source-cancel').trigger('click');
    expect(ui.emitted('close')).toHaveLength(1);
  });
});
