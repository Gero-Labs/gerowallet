import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { createTestVuetify } from '@test/helpers/vuetify';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import networks from '@/utils/networks';
import { Blockchain, Network } from '@/models/types';
import Bip39PassphraseField from './Bip39PassphraseField.vue';
import StepSeedPhrase from './StepSeedPhrase.vue';
import { MAX_BIP39_PASSPHRASE_LENGTH } from '@/shared/utils/seedSecret';

const mounted: Array<{ unmount: () => void }> = [];
const global = {
  plugins: [createTestVuetify()],
  config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) },
};

/** The field with its v-model wired the way the steps wire it. */
function render(mode: 'create' | 'restore') {
  const wrapper = mount(Bip39PassphraseField, {
    props: {
      mode,
      modelValue: '',
      'onUpdate:modelValue': (value: string) => wrapper.setProps({ modelValue: value }),
    },
    global,
  });
  mounted.push(wrapper);
  return wrapper;
}

const lastValid = (wrapper: ReturnType<typeof render>): boolean | undefined =>
  (wrapper.emitted('update:valid')?.at(-1) as [boolean] | undefined)?.[0];

async function typeInto(wrapper: ReturnType<typeof render>, selector: string, value: string): Promise<void> {
  await wrapper.find(`${selector} input`).setValue(value);
  await flushPromises();
}

afterEach(() => {
  mounted.splice(0).forEach((wrapper) => wrapper.unmount());
});

describe('Bip39PassphraseField', () => {
  it('starts closed under Advanced, empty and valid, so the wallet is the one the words alone give', () => {
    const wrapper = render('create');

    const toggle = wrapper.find('[data-test="passphrase-toggle"]');
    expect(toggle.text()).toContain('settings.advanced');
    expect(toggle.attributes('aria-expanded')).toBe('false');
    expect(wrapper.find('[data-test="passphrase-input"]').exists()).toBe(false);
    expect(lastValid(wrapper)).toBe(true);
  });

  it('on create, asks for the passphrase twice and the loss acknowledged before the step may go on', async () => {
    const wrapper = render('create');
    await wrapper.find('[data-test="passphrase-toggle"]').trigger('click');
    expect(wrapper.find('[data-test="passphrase-toggle"]').attributes('aria-expanded')).toBe('true');
    expect(wrapper.find('[data-test="passphrase-input"] input').attributes('type')).toBe('password');

    await typeInto(wrapper, '[data-test="passphrase-input"]', 'TREZOR');
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['TREZOR']);
    expect(wrapper.find('[data-test="passphrase-warning"]').text()).toContain('welcome.passphraseWarning');
    expect(lastValid(wrapper)).toBe(false);

    await typeInto(wrapper, '[data-test="passphrase-repeat"]', 'TREZO');
    await wrapper.find('[data-test="passphrase-ack"] input').setValue(true);
    await flushPromises();
    expect(lastValid(wrapper)).toBe(false);

    await typeInto(wrapper, '[data-test="passphrase-repeat"]', 'TREZOR');
    expect(lastValid(wrapper)).toBe(true);
  });

  it('on restore, takes the passphrase once and says a wrong one opens an empty wallet', async () => {
    const wrapper = render('restore');
    await wrapper.find('[data-test="passphrase-toggle"]').trigger('click');
    await typeInto(wrapper, '[data-test="passphrase-input"]', 'TREZOR');

    expect(wrapper.find('[data-test="passphrase-repeat"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="passphrase-restore-hint"]').text()).toContain('welcome.passphraseRestoreHint');
    expect(lastValid(wrapper)).toBe(true);
  });

  it('points out spaces at either end, which are part of the passphrase', async () => {
    const wrapper = render('restore');
    await wrapper.find('[data-test="passphrase-toggle"]').trigger('click');
    await typeInto(wrapper, '[data-test="passphrase-input"]', 'TREZOR ');

    expect(wrapper.find('[data-test="passphrase-spaces"]').exists()).toBe(true);
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['TREZOR ']);
  });

  it('refuses a passphrase over the length bound', async () => {
    const wrapper = render('restore');
    await wrapper.find('[data-test="passphrase-toggle"]').trigger('click');
    await typeInto(wrapper, '[data-test="passphrase-input"]', 'x'.repeat(MAX_BIP39_PASSPHRASE_LENGTH + 1));

    expect(lastValid(wrapper)).toBe(false);
  });

  it('drops what was typed when Advanced is closed, so no hidden passphrase is used', async () => {
    const wrapper = render('create');
    const toggle = wrapper.find('[data-test="passphrase-toggle"]');
    await toggle.trigger('click');
    await typeInto(wrapper, '[data-test="passphrase-input"]', 'TREZOR');
    await toggle.trigger('click');
    await flushPromises();

    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['']);
    expect(lastValid(wrapper)).toBe(true);
  });
});

describe('StepSeedPhrase passphrase', () => {
  function renderStep(blockchain: string) {
    const wrapper = mount(StepSeedPhrase, {
      props: { network: networks.resolveNetwork(blockchain, Network.MAINNET) },
      global: { ...global, stubs: { MnemonicAutocomplete: true } },
    });
    mounted.push(wrapper);
    return wrapper;
  }

  it('offers it on a Bitcoin restore and reports what is typed', async () => {
    const wrapper = renderStep(Blockchain.BITCOIN);
    expect(wrapper.emitted('passphrase')?.at(-1)).toEqual(['']);

    await wrapper.find('[data-test="passphrase-toggle"]').trigger('click');
    await wrapper.find('[data-test="passphrase-input"] input').setValue('TREZOR');
    await flushPromises();
    expect(wrapper.emitted('passphrase')?.at(-1)).toEqual(['TREZOR']);
  });

  it.each([Blockchain.CARDANO, Blockchain.MIDNIGHT, Blockchain.SOLANA])('never offers it on %s', (blockchain) => {
    expect(renderStep(blockchain).find('[data-test="passphrase-toggle"]').exists()).toBe(false);
  });
});
