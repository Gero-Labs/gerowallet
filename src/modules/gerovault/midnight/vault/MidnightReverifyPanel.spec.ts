// The re-verification panel the vault screen hosts: every difference confirmed on its own, a new
// owner's key card checked before anything is accepted, the new number compared, one write at the
// end. One panel on every step, with Back and Continue in the same footer throughout.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import us from '@/plugins/i18n/gerovaultMidnight/vault.us';
import de from '@/plugins/i18n/gerovaultMidnight/vault.de';
import es from '@/plugins/i18n/gerovaultMidnight/vault.es';
import { displayLabel } from '@/shared/gerovault';
import { deriveOwnerKeys, keyCardToBech32, keyCardToJson, ownerKeyCard, verificationNumber } from '@/shared/gerovault/midnight/keys';
import type { MidnightVaultChainState, MidnightVaultRecord, MidnightVaultReverification, MidnightVaultStore } from '../contracts';
import { NOW, OUTSIDER, OWNERS, SEED, agreedSet, approvalKeyOf, ownerSet, readyRecord, readyState } from './__fixtures__/vaultView';
import MidnightReverifyPanel from './MidnightReverifyPanel.vue';
import { MIDNIGHT_CONFIG_DIFFERENCE_KINDS, checkNewOwnerCard } from './vaultReverify';

enableAutoUnmount(afterEach);

const WALLET = 3;
const NEWCOMER = deriveOwnerKeys(SEED, 'preprod', 41);
const keysOf = (owner: (typeof OWNERS)[number]) => ({ approvalKey: approvalKeyOf(owner), upgradeKey: owner.upgrade.publicKey as string });
const upgradeKeys = (owners: readonly (typeof OWNERS)[number][]) => owners.map(owner => owner.upgrade.publicKey as string);

function ownersState(owners: readonly (typeof OWNERS)[number][], threshold: number): MidnightVaultChainState {
  return readyState({ ...ownerSet(owners, threshold) }, { committee: { keys: upgradeKeys(owners), threshold, counter: '2', check: 'owners' } });
}

/** `$t` as the locale would answer: the key, then its parameters, so a test sees both. */
const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);

function fakeStore(record: MidnightVaultRecord) {
  const written: MidnightVaultReverification[] = [];
  const store: Pick<MidnightVaultStore, 'get' | 'reverify'> = {
    get: vi.fn(async () => record),
    reverify: vi.fn(async (_wallet: number, _vault: string, input: MidnightVaultReverification) => {
      written.push(input);
      return { ...record, agreedConfig: input.agreedConfig, participants: input.participants, verifications: input.verifications };
    }),
  };
  return { store, written };
}

function mountPanel(state: MidnightVaultChainState | null, record: MidnightVaultRecord | null = readyRecord()) {
  const { store, written } = fakeStore(record ?? readyRecord());
  const wrapper = mount(MidnightReverifyPanel, {
    props: { walletId: WALLET, vaultId: readyRecord().vaultId, record, state, store, now: () => NOW },
    global: { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t }) } },
  });
  return { wrapper, store, written };
}

type Panel = ReturnType<typeof mountPanel>['wrapper'];
const next = (wrapper: Panel) => wrapper.get('[data-test="gvm-reverify-next"]');
const back = (wrapper: Panel) => wrapper.get('[data-test="gvm-reverify-back"]');
const disabled = (button: ReturnType<typeof next>) => button.attributes('disabled') !== undefined;
const stepOf = (wrapper: Panel) => wrapper.get('[data-test="gvm-reverify-body"]').attributes('data-step');
const tick = (wrapper: Panel, test: string) => wrapper.get(`[data-test="${test}"] input`).setValue(true);

describe('when there is nothing to verify again', () => {
  it.each([
    ['the chain is what this device verified', readyState(), readyRecord()],
    ['there is no state read', null, readyRecord()],
    ['the record is still loading', ownersState(OWNERS, 3), null],
    ['the vault was never verified here', ownersState(OWNERS, 3), readyRecord({ agreedConfig: null })],
    ['the vault is a candidate', ownersState(OWNERS, 3), readyRecord({ status: 'candidate', acceptedAt: null })],
  ] as const)('shows nothing when %s', (_name, state, record) => {
    const { wrapper } = mountPanel(state, record);
    expect(wrapper.find('[data-test="gvm-reverify"]').exists()).toBe(false);
  });
});

describe('a change that adds no owner', () => {
  it('lists every difference, and verifies only once each is confirmed', async () => {
    const state = readyState({ ...ownerSet(OWNERS, 3), changeDelay: 7200 }, { committee: { keys: upgradeKeys(OWNERS), threshold: 3, counter: '2', check: 'owners' } });
    const { wrapper, store, written } = mountPanel(state);
    expect(wrapper.get('[data-test="gvm-reverify-step"]').text()).toBe('gerovaultMidnight.vault.reverify.step {"step":1,"total":1}');
    expect(wrapper.text()).toContain('gerovaultMidnight.vault.reverify.difference.threshold {"from":2,"to":3}');
    // Times are spelled in their two largest units.
    expect(wrapper.text()).toContain('gerovaultMidnight.vault.reverify.difference.change-delay {"from":"gerovaultMidnight.vault.reverify.duration.minutes {\\"n\\":1}","to":"gerovaultMidnight.vault.reverify.duration.hours {\\"n\\":2}"}');
    expect(next(wrapper).text()).toBe('gerovaultMidnight.vault.reverify.finish');
    expect(disabled(next(wrapper))).toBe(true);
    expect(disabled(back(wrapper))).toBe(true);

    await tick(wrapper, 'gvm-reverify-confirm-threshold');
    expect(disabled(next(wrapper))).toBe(true);
    await tick(wrapper, 'gvm-reverify-confirm-change-delay');
    expect(disabled(next(wrapper))).toBe(false);
    expect(store.reverify).not.toHaveBeenCalled();

    await next(wrapper).trigger('click');
    await flushPromises();
    expect(written).toHaveLength(1);
    expect(written[0].verifications).toEqual([]);
    expect(wrapper.emitted('reverified')).toHaveLength(1);
    expect((wrapper.emitted('reverified')![0][0] as MidnightVaultRecord).agreedConfig).toEqual(written[0].agreedConfig);
  });

  it('disappears once the host passes the verified record back', async () => {
    const state = ownersState(OWNERS, 3);
    const { wrapper } = mountPanel(state);
    await tick(wrapper, 'gvm-reverify-confirm-threshold');
    await next(wrapper).trigger('click');
    await flushPromises();
    await wrapper.setProps({ record: wrapper.emitted('reverified')![0][0] as MidnightVaultRecord });
    expect(wrapper.find('[data-test="gvm-reverify"]').exists()).toBe(false);
  });
});

describe('a change that adds an owner', () => {
  const state = ownersState([OWNERS[0], OWNERS[1], OUTSIDER], 2);
  const card = keyCardToJson(ownerKeyCard(OUTSIDER, { label: 'Dana' }));

  async function toCards(wrapper: Panel) {
    await tick(wrapper, 'gvm-reverify-confirm-owner-added');
    await tick(wrapper, 'gvm-reverify-confirm-owner-removed');
    await next(wrapper).trigger('click');
  }

  it('never takes the new owner on the chain\'s word: its key card comes first', async () => {
    const { wrapper, store } = mountPanel(state);
    expect(wrapper.get('[data-test="gvm-reverify-step"]').text()).toContain('"total":3');
    expect(next(wrapper).text()).toBe('common.continue');
    const body = wrapper.get('[data-test="gvm-reverify-body"]').element as HTMLElement;
    expect(body.getAttribute('aria-labelledby')).toBe(wrapper.get('[data-test="gvm-reverify-step"]').attributes('id'));
    body.scrollTop = 100;
    await toCards(wrapper);
    expect(stepOf(wrapper)).toBe('cards');
    expect(body.scrollTop).toBe(0);
    expect(disabled(next(wrapper))).toBe(true);

    // Another owner's card, however valid, is refused, and so is anything that is not a card.
    const field = wrapper.get('[data-test="gvm-reverify-card-2"] input');
    await field.setValue(keyCardToBech32(ownerKeyCard(NEWCOMER)));
    expect(wrapper.get('[data-test="gvm-reverify-card-problem-2"]').text()).toBe('gerovaultMidnight.vault.reverify.cards.problem.OTHER_OWNER');
    expect(disabled(next(wrapper))).toBe(true);
    await field.setValue('not a card');
    expect(wrapper.get('[data-test="gvm-reverify-card-problem-2"]').text()).toBe('gerovaultMidnight.vault.reverify.cards.problem.UNREADABLE');
    expect(disabled(next(wrapper))).toBe(true);

    await field.setValue(card);
    expect(wrapper.get('[data-test="gvm-reverify-card-ok-2"]').text()).toBe('gerovaultMidnight.vault.reverify.cards.ok');
    expect(wrapper.find('[data-test="gvm-reverify-card-problem-2"]').exists()).toBe(false);
    expect(disabled(next(wrapper))).toBe(false);
    expect(store.reverify).not.toHaveBeenCalled();
  });

  it('then has the new number compared with the new owner, and writes once at the end', async () => {
    const { wrapper, store, written } = mountPanel(state);
    await toCards(wrapper);
    await wrapper.get('[data-test="gvm-reverify-card-2"] input').setValue(card);
    await next(wrapper).trigger('click');
    expect(stepOf(wrapper)).toBe('number');
    const onChain = agreedSet({ owners: [OWNERS[0], OWNERS[1], OUTSIDER].map(owner => ({ approvalKey: owner.approval.publicKey, upgradeKey: owner.upgrade.publicKey })) });
    expect(wrapper.get('[data-test="gvm-reverify-number"]').findAll('li').map(li => li.text())).toEqual([...verificationNumber(onChain)]);
    expect(wrapper.text()).toContain('gerovault.create.verify.notRecoveryWords');
    // The card's own label names the owner, shown as a claim (`displayLabel`).
    expect(wrapper.text()).toContain(`gerovaultMidnight.vault.reverify.number.compared ${JSON.stringify({ name: displayLabel('Dana') })}`);
    expect(next(wrapper).text()).toBe('gerovaultMidnight.vault.reverify.finish');
    expect(disabled(next(wrapper))).toBe(true);

    await tick(wrapper, 'gvm-reverify-compared-2');
    expect(disabled(next(wrapper))).toBe(false);
    expect(store.reverify).not.toHaveBeenCalled();
    await next(wrapper).trigger('click');
    await flushPromises();

    expect(written).toHaveLength(1);
    // A one-line field drops the file's line breaks; the card it holds is the same card.
    const stored = written[0].participants.owners[2]!;
    expect(stored).toMatchObject({ ...keysOf(OUTSIDER), label: 'Dana' });
    expect(JSON.parse(stored.card!)).toEqual(JSON.parse(card));
    expect(checkNewOwnerCard(stored.card, 'preprod', keysOf(OUTSIDER)).ok).toBe(true);
    expect(written[0].verifications).toEqual([{ approvalKey: approvalKeyOf(OUTSIDER), method: 'number', verificationDigest: written[0].agreedConfig.digest, at: NOW }]);
    expect(wrapper.emitted('reverified')).toHaveLength(1);
  });

  it('reads a card from a file, and treats an oversized file as no card', async () => {
    const { wrapper } = mountPanel(state);
    await toCards(wrapper);
    const input = wrapper.get('[data-test="gvm-reverify-file-2"]');
    const pick = async (file: File) => {
      Object.defineProperty(input.element, 'files', { value: [file], configurable: true });
      await input.trigger('change');
      await flushPromises();
    };
    await pick(new File(['x'.repeat(5000)], 'big.gvmkey.json'));
    expect(wrapper.get('[data-test="gvm-reverify-card-problem-2"]').text()).toBe('gerovaultMidnight.vault.reverify.cards.problem.UNREADABLE');
    await pick(new File([card], 'dana.gvmkey.json'));
    expect(wrapper.find('[data-test="gvm-reverify-card-ok-2"]').exists()).toBe(true);
    expect(disabled(next(wrapper))).toBe(false);
  });

  it('takes a card the record already holds, and still asks for the number', async () => {
    const holding = readyRecord({ participants: { ...readyRecord().participants, owners: [keysOf(OWNERS[0]), keysOf(OWNERS[1]), { ...keysOf(OUTSIDER), card: card.trim() }, null, null] } });
    const { wrapper } = mountPanel(state, holding);
    await toCards(wrapper);
    expect(wrapper.get('[data-test="gvm-reverify-card-ok-2"]').text()).toBe('gerovaultMidnight.vault.reverify.cards.stored');
    expect(disabled(next(wrapper))).toBe(false);
    await next(wrapper).trigger('click');
    expect(stepOf(wrapper)).toBe('number');
    expect(disabled(next(wrapper))).toBe(true);
  });

  it('keeps one panel, one footer and both buttons on every step, and goes back without losing what was confirmed', async () => {
    const { wrapper } = mountPanel(state);
    const shape = () => ({
      panel: wrapper.findAll('[data-test="gvm-reverify"]').length,
      children: wrapper.get('[data-test="gvm-reverify"]').element.children.length,
      footer: wrapper.get('[data-test="gvm-reverify"]').element.lastElementChild?.className,
      buttons: Array.from(wrapper.get('.gvm-reverify__foot').element.children, child => child.getAttribute('data-test')),
    });
    const first = shape();
    expect(first).toEqual({ panel: 1, children: 3, footer: 'gvm-reverify__foot', buttons: ['gvm-reverify-back', 'gvm-reverify-next'] });
    await toCards(wrapper);
    expect(shape()).toEqual(first);
    await wrapper.get('[data-test="gvm-reverify-card-2"] input').setValue(card);
    await next(wrapper).trigger('click');
    expect(shape()).toEqual(first);
    expect(stepOf(wrapper)).toBe('number');

    await back(wrapper).trigger('click');
    expect(stepOf(wrapper)).toBe('cards');
    expect(wrapper.find('[data-test="gvm-reverify-card-ok-2"]').exists()).toBe(true);
    await back(wrapper).trigger('click');
    expect(stepOf(wrapper)).toBe('review');
    expect(disabled(back(wrapper))).toBe(true);
    expect(disabled(next(wrapper))).toBe(false);
    expect(shape()).toEqual(first);
  });

  it('starts over when the chain moves to another configuration', async () => {
    const { wrapper } = mountPanel(state);
    await toCards(wrapper);
    expect(stepOf(wrapper)).toBe('cards');
    await wrapper.setProps({ state: ownersState([OWNERS[0], OWNERS[1], OUTSIDER], 3) });
    expect(stepOf(wrapper)).toBe('review');
    expect(disabled(next(wrapper))).toBe(true);
  });

  it('says so when the write is refused, and stays where it is', async () => {
    const { wrapper, store } = mountPanel(state);
    (store.reverify as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('STORE_UNAVAILABLE'));
    await toCards(wrapper);
    await wrapper.get('[data-test="gvm-reverify-card-2"] input').setValue(card);
    await next(wrapper).trigger('click');
    await tick(wrapper, 'gvm-reverify-compared-2');
    await next(wrapper).trigger('click');
    await flushPromises();
    expect(wrapper.get('[data-test="gvm-reverify-error"]').text()).toBe('gerovaultMidnight.vault.reverify.error.save');
    expect(stepOf(wrapper)).toBe('number');
    expect(wrapper.emitted('reverified')).toBeUndefined();
  });
});

describe('the panel\'s copy', () => {
  const LOCALES = { us, de, es } as Record<string, Record<string, string>>;
  const P = 'gerovaultMidnight.vault.reverify.';

  it.each(Object.keys(LOCALES))('names every difference, card problem, error and unit in %s', lang => {
    const locale = LOCALES[lang];
    const keys = [
      ...MIDNIGHT_CONFIG_DIFFERENCE_KINDS.flatMap(kind => (kind === 'whitelist-enabled' ? [`difference.${kind}.on`, `difference.${kind}.off`] : [`difference.${kind}`])),
      ...['UNREADABLE', 'WRONG_NETWORK', 'WRONG_ROLE', 'OTHER_OWNER'].map(problem => `cards.problem.${problem}`),
      ...['moved', 'card', 'compare', 'unavailable', 'save'].map(error => `error.${error}`),
      ...['days', 'hours', 'minutes', 'seconds'].map(unit => `duration.${unit}`),
      'scope.any', 'scope.quorumOnly', 'title', 'step', 'intro', 'listLabel', 'unnamed', 'finish',
      'cards.intro', 'cards.field', 'cards.file', 'cards.ok', 'cards.stored', 'number.intro', 'number.compared',
    ];
    for (const key of keys) expect(locale[`${P}${key}`], key).toMatch(/\S/);
    expect(Object.keys(locale).filter(key => key.startsWith(P)).sort()).toEqual(keys.map(key => `${P}${key}`).sort());
  });
});
