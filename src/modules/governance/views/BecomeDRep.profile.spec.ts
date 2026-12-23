// Become a DRep, step 1: the two optional CIP-119 fields the form collects beside the texts. A
// profile picture is published as its link plus the SHA-256 of the file the owner chooses on this
// device (the wallet never opens the link), and links as `references` of type Link or Identity.
// What is asserted is the document that would be hosted, read where step 2 hands it over.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import blockchainApi from '@/api/blockchain-api';
import { networkStore } from '@/stores/networkStore';
import { walletStore } from '@/stores/walletStore';
import { MAX_REFERENCES } from '@/shared/utils/cip119';
import us from '@/plugins/i18n/us';
import { resetOwnDRepForTests } from '@/modules/governance/composables/useOwnDRep';

const DREP_ID = 'drep1ytestkeyhashtestkeyhashtestkeyhashtestkeyhashtestkey';
/** SHA-256 of the three bytes "abc": the published test vector. */
const ABC_SHA256 = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';

vi.mock('vue-router', async importOriginal => ({
  ...(await importOriginal<typeof import('vue-router')>()),
  useRoute: () => ({ params: {}, query: {} }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

import BecomeDRep from './BecomeDRep.vue';

enableAutoUnmount(afterEach);

// The template's `$t` is this stand-in, so what the template prints is the key. What the script
// builds (field errors, the reasons beside Continue) goes through the real translator, so those are
// compared with the English text, read from the language file rather than copied here.
const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);
const english = (key: string): string => (us as Record<string, string>)[key];

beforeEach(() => {
  resetOwnDRepForTests();
  walletStore.loggedWallet = { id: 7, chain: 'Cardano', network: 'Preprod', type: 'Normal' } as never;
  walletStore.keys = { drep129: [{ cred: 'ab'.repeat(28), address: DREP_ID }], payment: [] } as never;
  networkStore.epochParams = { dRepDeposit: 500_000_000 } as never;
  // Not registered: the three-step flow is what renders.
  vi.spyOn(blockchainApi, 'getDRepById').mockResolvedValue(null as never);
});
afterEach(() => {
  vi.restoreAllMocks();
});

async function mountPage(): Promise<VueWrapper> {
  const wrapper = mount(BecomeDRep, {
    global: {
      plugins: [createTestVuetify()],
      config: { globalProperties: mockGlobalProperties({ $t }) },
      stubs: { KeystoneSignDialog: true, TransactionAuthSection: true },
    },
  });
  await flushPromises();
  await flushPromises();
  return wrapper;
}

async function type(wrapper: VueWrapper, hook: string, value: string, tag = 'input'): Promise<void> {
  await wrapper.get(`[data-test="${hook}"] ${tag}`).setValue(value);
}

async function fillTexts(wrapper: VueWrapper): Promise<void> {
  await type(wrapper, 'become-drep-name', 'GeroWallet');
  await type(wrapper, 'become-drep-objectives', 'Fund what builds Cardano.', 'textarea:not(.v-textarea__sizer)');
  await type(wrapper, 'become-drep-motivations', 'We are builders.', 'textarea:not(.v-textarea__sizer)');
  await type(wrapper, 'become-drep-qualifications', 'We ship a wallet.', 'textarea:not(.v-textarea__sizer)');
}

async function chooseImage(wrapper: VueWrapper, file: File): Promise<void> {
  const input = wrapper.get('[data-test="become-drep-image-input"]');
  Object.defineProperty(input.element, 'files', { value: [file], configurable: true });
  await input.trigger('change');
  // arrayBuffer, the digest and the preview's FileReader each take a turn, and how long that is
  // depends on what else the machine is running: wait for the file to be named on the page (the
  // last thing the form sets), not for a fixed number of milliseconds.
  await vi.waitFor(
    () => expect(wrapper.find('[data-test="become-drep-image-file"]').exists()).toBe(true),
    { timeout: 5_000, interval: 10 },
  );
  await flushPromises();
}

/** A file whose bytes are not handed over until `release()`: a large picture still being read. */
function slowFile(name: string, text: string): { file: File; release: () => void } {
  // Not a type the preview draws, so the read ends with the digest and nothing after it.
  const file = new File([new TextEncoder().encode(text)], name, { type: 'application/octet-stream' });
  const read = file.arrayBuffer.bind(file);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  Object.defineProperty(file, 'arrayBuffer', { value: async () => { await gate; return read(); } });
  return { file, release };
}

/** Choose a file and return at once, without waiting for it to be read. */
async function startChoosing(wrapper: VueWrapper, file: File): Promise<void> {
  const input = wrapper.get('[data-test="become-drep-image-input"]');
  Object.defineProperty(input.element, 'files', { value: [file], configurable: true });
  await input.trigger('change');
}

/** Wait until the form has finished with the `nth` digest it asked for, whatever it then did. */
async function digestDone(digest: { mock: { calls: unknown[]; results: Array<{ value: unknown }> } }, nth: number): Promise<void> {
  await vi.waitFor(() => expect(digest.mock.calls.length).toBeGreaterThanOrEqual(nth), { timeout: 5_000, interval: 10 });
  await digest.mock.results[nth - 1].value;
  await flushPromises();
  await flushPromises();
}

async function addLink(wrapper: VueWrapper, label: string, uri: string): Promise<void> {
  await wrapper.get('[data-test="become-drep-link-add"]').trigger('click');
  const row = wrapper.findAll('[data-test="become-drep-link-row"]').at(-1)!;
  if (label) await row.get('[data-test="become-drep-link-label"] input').setValue(label);
  if (uri) await row.get('[data-test="become-drep-link-uri"] input').setValue(uri);
}

const continueButton = (wrapper: VueWrapper) => wrapper.get('.become-drep__footer .g-btn--primary');
const blocked = (wrapper: VueWrapper): string => wrapper.find('.become-drep__blocked').text();

/** The document step 2 hands over for hosting: the exact text its copy button carries. */
async function hostedDocument(wrapper: VueWrapper): Promise<{ body: Record<string, unknown> }> {
  await continueButton(wrapper).trigger('click');
  await flushPromises();
  const text = wrapper
    .findAllComponents({ name: 'CopyButton' })
    .map(button => String(button.props('value') ?? ''))
    .find(value => value.startsWith('{'));
  expect(text).toBeDefined();
  return JSON.parse(text!);
}

describe('Become a DRep: profile picture and links', () => {
  it('keeps the publication warning visible while field guidance uses named tap targets', async () => {
    const wrapper = await mountPage();
    expect(wrapper.text()).toContain('governance.drepProfileStepHint');
    for (const [hook, key] of [
      ['name', 'drepGivenName'], ['objectives', 'drepObjectives'],
      ['motivations', 'drepMotivations'], ['qualifications', 'drepQualifications'],
    ]) {
      const field = wrapper.get(`[data-test="become-drep-${hook}"]`);
      const trigger = field.get('button.info-tooltip__trigger');
      expect(trigger.attributes('aria-label')).toBe(`governance.${key}`);
      expect(trigger.attributes('type')).toBe('button');
      expect(field.text()).not.toContain(`governance.${key}Hint`);
      expect(field.getComponent({ name: 'InfoTooltip' }).props()).toMatchObject({
        text: `governance.${key}Hint`, openOnTap: true,
      });
    }
  });

  it('publishes nothing for either while they are left blank', async () => {
    const wrapper = await mountPage();
    await fillTexts(wrapper);
    expect(continueButton(wrapper).attributes('disabled')).toBeUndefined();
    const { body } = await hostedDocument(wrapper);
    expect('image' in body).toBe(false);
    expect('references' in body).toBe(false);
  });

  it('publishes the picture link with the fingerprint of the chosen file, and the links by type', async () => {
    const wrapper = await mountPage();
    await fillTexts(wrapper);
    await type(wrapper, 'become-drep-image-url', ' https://gerowallet.io/logo.png ');
    await chooseImage(wrapper, new File([new TextEncoder().encode('abc')], 'logo.png', { type: 'image/png' }));
    expect(wrapper.get('[data-test="become-drep-image-file"]').text()).toContain('"name":"logo.png"');

    await addLink(wrapper, 'Website', 'https://gerowallet.io');
    await addLink(wrapper, 'X', 'https://x.com/GeroWallet');
    await wrapper.findAllComponents({ name: 'VSelect' }).at(-1)!.setValue('Identity');

    // The directory preview names what will be published, from the rows as typed.
    expect(wrapper.get('[data-test="become-drep-preview-links"]').text()).toContain('Website');
    expect(wrapper.get('[data-test="become-drep-preview-links"]').text()).toContain('X');

    const { body } = await hostedDocument(wrapper);
    expect(body['image']).toEqual({
      '@type': 'ImageObject',
      contentUrl: 'https://gerowallet.io/logo.png',
      sha256: ABC_SHA256,
    });
    expect(body['references']).toEqual([
      { '@type': 'Link', label: 'Website', uri: 'https://gerowallet.io' },
      { '@type': 'Identity', label: 'X', uri: 'https://x.com/GeroWallet' },
    ]);
  });

  it('holds the step on a picture link with no file, and says it is the picture', async () => {
    const wrapper = await mountPage();
    await fillTexts(wrapper);
    await type(wrapper, 'become-drep-image-url', 'https://gerowallet.io/logo.png');
    expect(continueButton(wrapper).attributes('disabled')).toBeDefined();
    expect(blocked(wrapper)).toContain(english('governance.drepBlockedPicture'));
    expect(blocked(wrapper)).not.toContain(english('governance.drepBlockedProfile'));
    // The missing half is named once the reader has been to the field.
    expect(wrapper.find('[data-test="become-drep-image-missing"]').exists()).toBe(false);
    await wrapper.get('[data-test="become-drep-image-url"] input').trigger('blur');
    expect(wrapper.get('[data-test="become-drep-image-missing"]').text()).toContain('governance.drepImageFileMissing');

    await chooseImage(wrapper, new File([new TextEncoder().encode('abc')], 'logo.png', { type: 'image/png' }));
    expect(continueButton(wrapper).attributes('disabled')).toBeUndefined();
  });

  it('holds the step on a chosen file with no link, and lets the picture be removed whole', async () => {
    const wrapper = await mountPage();
    await fillTexts(wrapper);
    await chooseImage(wrapper, new File([new TextEncoder().encode('abc')], 'logo.png', { type: 'image/png' }));
    expect(continueButton(wrapper).attributes('disabled')).toBeDefined();
    expect(blocked(wrapper)).toContain(english('governance.drepBlockedPicture'));

    await wrapper.get('[data-test="become-drep-image-remove"]').trigger('click');
    expect(wrapper.find('[data-test="become-drep-image-file"]').exists()).toBe(false);
    expect(continueButton(wrapper).attributes('disabled')).toBeUndefined();
    const { body } = await hostedDocument(wrapper);
    expect('image' in body).toBe(false);
  });

  it('keeps the file chosen last when an earlier one is still being read', async () => {
    const wrapper = await mountPage();
    const digest = vi.spyOn(crypto.subtle, 'digest');
    const first = slowFile('first.bin', 'first');
    await startChoosing(wrapper, first.file);
    await chooseImage(wrapper, new File([new TextEncoder().encode('second')], 'second.png', { type: 'image/png' }));
    const named = () => wrapper.get('[data-test="become-drep-image-file"]').text();
    const second = named();
    expect(second).toContain('second.png');

    // The first file finishes now, after the second: its name and fingerprint must not replace
    // the ones beside the link, or the profile would publish a hash for the wrong file.
    first.release();
    await digestDone(digest, 2);
    expect(named()).toBe(second);
    expect(named()).not.toContain('first.bin');
  });

  it('does not bring a removed picture back when its file finishes reading', async () => {
    const wrapper = await mountPage();
    const digest = vi.spyOn(crypto.subtle, 'digest');
    await type(wrapper, 'become-drep-image-url', 'https://gerowallet.io/logo.png');
    const slow = slowFile('logo.bin', 'abc');
    await startChoosing(wrapper, slow.file);
    await wrapper.get('[data-test="become-drep-image-remove"]').trigger('click');

    slow.release();
    await digestDone(digest, 1);
    expect(wrapper.find('[data-test="become-drep-image-file"]').exists()).toBe(false);
    expect((wrapper.get('[data-test="become-drep-image-url"] input').element as HTMLInputElement).value).toBe('');
  });

  it('refuses a picture link with an unusable scheme at once', async () => {
    const wrapper = await mountPage();
    await fillTexts(wrapper);
    await type(wrapper, 'become-drep-image-url', 'javascript:alert(1)');
    expect(wrapper.get('[data-test="become-drep-image-url"]').text()).toContain(english('governance.drepLinkInvalid'));
    expect(continueButton(wrapper).attributes('disabled')).toBeDefined();
  });

  it('holds the step on a half-filled link row, names the row, and clears when it is finished or removed', async () => {
    const wrapper = await mountPage();
    await fillTexts(wrapper);
    await addLink(wrapper, 'Website', '');
    expect(continueButton(wrapper).attributes('disabled')).toBeDefined();
    expect(blocked(wrapper)).toContain(english('governance.drepBlockedLinks'));
    expect(blocked(wrapper)).not.toContain(english('governance.drepBlockedProfile'));

    const row = wrapper.get('[data-test="become-drep-link-row"]');
    await row.get('[data-test="become-drep-link-label"] input').trigger('blur');
    expect(row.get('[data-test="become-drep-link-uri"]').text()).toContain(english('governance.drepLinkUrlRequired'));

    await row.get('[data-test="become-drep-link-uri"] input').setValue('https://gerowallet.io');
    expect(continueButton(wrapper).attributes('disabled')).toBeUndefined();

    await row.get('[data-test="become-drep-link-uri"] input').setValue('');
    expect(continueButton(wrapper).attributes('disabled')).toBeDefined();
    await row.get('[data-test="become-drep-link-remove"]').trigger('click');
    expect(wrapper.findAll('[data-test="become-drep-link-row"]')).toHaveLength(0);
    expect(continueButton(wrapper).attributes('disabled')).toBeUndefined();
  });

  it('says at once that a link address cannot work, before its label is typed', async () => {
    const wrapper = await mountPage();
    await fillTexts(wrapper);
    await addLink(wrapper, '', 'x.com/GeroWallet');
    const row = wrapper.get('[data-test="become-drep-link-row"]');
    expect(row.get('[data-test="become-drep-link-uri"]').text()).toContain(english('governance.drepLinkInvalid'));
    expect(continueButton(wrapper).attributes('disabled')).toBeDefined();
  });

  it('explains a proof of identity and offers the DRep ID only when a link is one', async () => {
    const wrapper = await mountPage();
    await addLink(wrapper, 'X', 'https://x.com/GeroWallet');
    expect(wrapper.find('[data-test="become-drep-identity-note"]').exists()).toBe(false);
    await wrapper.findAllComponents({ name: 'VSelect' }).at(-1)!.setValue('Identity');
    const note = wrapper.get('[data-test="become-drep-identity-note"]');
    expect(note.text()).toContain('governance.drepIdentityHint');
    expect(note.text()).toContain(DREP_ID);
  });

  it('stops at the number of links the standard document carries here, and says why', async () => {
    const wrapper = await mountPage();
    for (let i = 0; i < MAX_REFERENCES; i++) await wrapper.get('[data-test="become-drep-link-add"]').trigger('click');
    expect(wrapper.findAll('[data-test="become-drep-link-row"]')).toHaveLength(MAX_REFERENCES);
    expect(wrapper.get('[data-test="become-drep-link-add"]').attributes('disabled')).toBeDefined();
    expect(wrapper.get('[data-test="become-drep-links"]').text()).toContain(`governance.drepLinksMax {"max":${MAX_REFERENCES}}`);
  });
});
