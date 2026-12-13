// The public message field and card (CIP-20): where the focus goes, when the field folds away,
// and which caption each reader gets.
import { afterEach, describe, expect, it } from 'vitest';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import i18n from '@/plugins/i18n';
// @ts-ignore: tsconfig ships no `*.vue` shim; vite resolves this fine.
import PublicMessageField from './PublicMessageField.vue';
// @ts-ignore: tsconfig ships no `*.vue` shim; vite resolves this fine.
import PublicMessage from './PublicMessage.vue';

enableAutoUnmount(afterEach);

const $t = (key: string): string => key;
const global = () => ({ plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t }) } });

/** Mounted in the document (focus needs it), with the model fed back as a parent would. */
function mountField(props: Record<string, unknown> = {}) {
  const wrapper = mount(PublicMessageField, {
    attachTo: document.body,
    props: {
      modelValue: '',
      'onUpdate:modelValue': (value: string) => { void wrapper.setProps({ modelValue: value }); },
      ...props,
    },
    global: global(),
  });
  return wrapper;
}

const ADD = '[data-test="add-public-message"]';
const INPUT = '[data-test="public-message-input"] textarea';
const REMOVE = '[data-test="remove-public-message"]';

describe('PublicMessageField', () => {
  it('puts the caret in the field when the button is pressed', async () => {
    const w = mountField();
    expect(w.find(INPUT).exists()).toBe(false);

    await w.get(ADD).trigger('click');
    await w.vm.$nextTick();

    expect(document.activeElement).toBe(w.get(INPUT).element);
  });

  it('goes back to the button when the message is removed, and gives it the focus', async () => {
    const w = mountField();
    await w.get(ADD).trigger('click');
    await w.get(INPUT).setValue('Invoice 42');
    expect(w.props('modelValue')).toBe('Invoice 42');

    await w.get(REMOVE).trigger('click');
    await w.vm.$nextTick();

    expect(w.props('modelValue')).toBe('');
    expect(w.find(INPUT).exists()).toBe(false);
    expect(document.activeElement).toBe(w.get(ADD).element);
  });

  it('folds away when the page clears a message nobody is typing in', async () => {
    // A message filled in from outside (a rebuilt request) shows the field at once.
    const w = mountField({ modelValue: 'Invoice 42' });
    expect(w.find(INPUT).exists()).toBe(true);

    await w.setProps({ modelValue: '' });

    expect(w.find(INPUT).exists()).toBe(false);
    expect(w.find(ADD).exists()).toBe(true);
  });

  it('stays open while it is being typed in, even when emptied', async () => {
    const w = mountField();
    await w.get(ADD).trigger('click');
    await w.vm.$nextTick();
    await w.get(INPUT).trigger('focus');
    await w.get(INPUT).setValue('a');
    await w.get(INPUT).setValue('');

    expect(w.find(INPUT).exists()).toBe(true);
  });

  it('always shows the warning, and for a vault that older versions cannot open the request', async () => {
    const plain = mountField();
    await plain.get(ADD).trigger('click');
    expect(plain.text()).toContain(i18n.t('publicMessage.warning'));
    expect(plain.text()).not.toContain(i18n.t('publicMessage.vaultVersion'));

    const vault = mountField({ vault: true });
    await vault.get(ADD).trigger('click');
    expect(vault.text()).toContain(i18n.t('publicMessage.warning'));
    expect(vault.text()).toContain(i18n.t('publicMessage.vaultVersion'));
  });
});

describe('PublicMessage', () => {
  const note = (props: Record<string, unknown>) =>
    mount(PublicMessage, { props: { lines: ['Invoice 42'], ...props }, global: global() }).get('[data-test="public-message-note"]').text();

  it('says whose text it is, for each reader', () => {
    expect(note({ context: 'draft' })).toBe('publicMessage.warning');
    expect(note({ context: 'approval' })).toBe('publicMessage.approval');
    // Signed by this wallet or vault: no warning about a stranger's links.
    expect(note({ context: 'sent' })).toBe('publicMessage.approval');
    // A transaction on chain: the sender's text, unchecked. This is the default, so no screen
    // shows a stranger's message without it.
    expect(note({})).toBe('publicMessage.received');
  });

  it('renders nothing without a message', () => {
    expect(mount(PublicMessage, { props: { lines: [] }, global: global() }).find('[data-test="public-message"]').exists()).toBe(false);
  });
});
