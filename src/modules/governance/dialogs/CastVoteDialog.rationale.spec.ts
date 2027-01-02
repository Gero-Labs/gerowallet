// A DRep voting from its own wallet may attach its reasons (CIP-136): a link and the hash of the
// document there. What is pinned here is what must never ship wrong, because a vote is permanent:
// a vote with no reasons is built exactly as before; a vote with reasons carries the link and the
// hash the review showed; and a link that does not serve the hashed document never reaches the
// builder.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { computed, ref } from 'vue';
import { blake2bHex } from 'blakejs';
import type { GovProposal } from '@/api/governance.types';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import CastVoteDialog from './CastVoteDialog.vue';

const { cast, prepare, handleSign, stillOpen, wallet } = vi.hoisted(() => ({
  cast: vi.fn(), prepare: vi.fn(), handleSign: vi.fn(), stillOpen: vi.fn(), wallet: { canVote: true },
}));
vi.mock('@/modules/governance/composables/useHolderAnswers', () => ({
  useHolderAnswers: () => ({ canAnswer: computed(() => true), prepareAnswers: prepare }),
}));
vi.mock('@/shared/composables/useVoting', () => ({
  useVoting: () => ({ capability: computed(() => ({ canVote: wallet.canVote, canBatch: true })), castVotes: cast }),
}));
vi.mock('@/modules/governance/dialogs/voteLiveness', () => ({ checkActionsStillOpen: stillOpen }));
vi.mock('@/services/usageCounters/trackUsage', () => ({ trackUsage: vi.fn() }));
vi.mock('@/stores/walletStore', async () => ({
  walletStore: (await import('vue')).reactive({ loggedWallet: { id: 1, type: 'Normal', chain: 'Cardano', network: 'Preprod' },
    transactions: [], keys: { drep129: [] } }),
}));
/** Echoes params, so the title a batch error names cannot hide inside a key. */
const translate = (key: string, params?: Record<string, unknown>): string => (params ? `${key}:${JSON.stringify(params)}` : key);
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: translate }) }));
vi.mock('@/shared/composables/useTransactionSigning', () => ({
  useTransactionSigning: () => ({
    resetState: vi.fn(), handleSign, loading: ref(false), isPrfWallet: ref(false), isSubmit: ref(false),
    spendingPassword: ref(''), valid: ref(true), isBT: ref(false),
    requiresRemoteForSend: computed(() => false), canSignOnAnotherDevice: computed(() => false),
    signOnAnotherDevice: vi.fn(),
  }),
}));

const TX = 'ab'.repeat(32);
const actions = [0, 1].map(index => ({ txHash: TX, index, govActionId: `${TX}#${index}`,
  status: 'active', type: 'InfoAction', title: `Action ${index}` } as GovProposal));

const LINK = 'https://raw.githubusercontent.com/example/drep/main/votes/1-no.jsonld';
const DOC = new TextEncoder().encode('{"body":{"comment":"We vote no, and here is why."}}');
const EDITED = new TextEncoder().encode('{"body":{"comment":"We vote no, and here is why!"}}');
const hashOf = (bytes: Uint8Array): string => blake2bHex(bytes, undefined, 32);

/** What the link serves. The wallet reads it through gero-backend; the request is the only one made. */
const fetchMock = vi.fn();
function serve(bytes: Uint8Array | null): void {
  fetchMock.mockImplementation(async () => (bytes
    ? { ok: true, status: 200, headers: { get: () => null },
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }
    : { ok: false, status: 404, headers: { get: () => null } }));
}

let page: VueWrapper;
function open(props: Record<string, unknown> = {}): VueWrapper {
  page = mount(CastVoteDialog, { props: { isOpen: true, mode: 'vote', actions: [actions[0]], ...props }, global: {
    config: { globalProperties: mockGlobalProperties({ $t: translate }) },
    stubs: {
      BaseDialog: { template: '<section><slot /></section>' },
      GButton: { props: ['disabled', 'loading'], template: '<button :disabled="disabled || loading"><slot /></button>' },
      TransactionAuthSection: true, KeystoneSignDialog: true, 'v-icon': true, 'v-progress-circular': true,
      'v-card-text': { template: '<div><slot /></div>' }, 'v-card-actions': { template: '<div><slot /></div>' },
      'v-form': { template: '<form><slot /></form>' },
      'v-text-field': {
        props: ['modelValue', 'error', 'errorMessages'],
        emits: ['update:modelValue', 'blur'],
        template: `<label :data-error="error ? 'true' : 'false'">
          <input :value="modelValue" @input="$emit('update:modelValue', $event.target.value)" @blur="$emit('blur')">
          <span class="messages">{{ (errorMessages || []).join(' ') }}</span>
        </label>`,
      },
    },
  } });
  return page;
}

const review = () => page.get('.cast-vote__cta button');
const choose = async (group = 0, choice = 0) => { await page.findAll('[role="group"][aria-label]')[group].findAll('button')[choice].trigger('click'); };
/** The row under an action's choices: Add your reasons, or that they are attached. */
const row = (index = 0) => page.findAll('[data-test="vote-reasons"]')[index];
const fields = () => page.get('[data-test="vote-reasons-fields"]');
const inReasonsStep = () => page.find('[data-test="vote-reasons-fields"]').exists();
const addReasons = async (index = 0) => { await row(index).get('[data-test="vote-reasons-add"]').trigger('click'); };
const typeLink = async (url: string) => { await fields().get('[data-test="vote-reasons-url"] input').setValue(url); };
async function chooseFile(bytes: Uint8Array): Promise<void> {
  const input = fields().get('[data-test="vote-reasons-file"]');
  Object.defineProperty(input.element, 'files', { configurable: true, value: [{ arrayBuffer: async () => bytes.buffer }] });
  await input.trigger('change');
  await flushPromises();
}
async function attach(): Promise<void> {
  await page.get('[data-test="vote-reasons-save"]').trigger('click');
  await flushPromises();
}
async function pressReview(): Promise<void> {
  await review().trigger('click');
  await flushPromises();
}
const signing = () => page.find('.cast-vote__auth').exists();
/** The line above the step's button (the stubbed icon beside it prints its own name). */
const refusal = () => page.get('[role="alert"] .t-caption').text();

beforeEach(() => {
  vi.clearAllMocks();
  wallet.canVote = true;
  cast.mockResolvedValue({ body: { fee: 180_000n } });
  stillOpen.mockImplementation(async (list: GovProposal[]) => ({ open: list, dropped: [] }));
  serve(DOC);
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  page?.unmount();
  vi.unstubAllGlobals();
});

describe('a vote without reasons', () => {
  it('is built exactly as before: one choice, Review, no anchor and no request', async () => {
    open();
    // The reasons are one quiet button: no field is on screen until it is asked for.
    expect(row().get('[data-test="vote-reasons-add"]').text()).toContain('governance.voteReasons.add');
    expect(inReasonsStep()).toBe(false);
    await choose(0, 0);
    await pressReview();

    expect(cast).toHaveBeenCalledTimes(1);
    expect(cast.mock.calls[0][0]).toEqual([{ govActionId: `${TX}#0`, choice: 'Yes' }]);
    expect('anchor' in cast.mock.calls[0][0][0]).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(signing()).toBe(true);
    expect(page.find('[data-test="cast-vote-reasons"]').exists()).toBe(false);
  });

  it('stays none when the step is left by Back, attached empty, or attached and removed', async () => {
    open();
    await choose();

    // Typed, then Back: nothing was attached.
    await addReasons();
    await typeLink(LINK);
    await chooseFile(DOC);
    await page.get('[data-test="vote-reasons-back"]').trigger('click');
    expect(row().find('[data-test="vote-reasons-attached"]').exists()).toBe(false);

    // Attached with both fields empty: the same as none, and no request for it.
    await addReasons();
    expect((fields().get('[data-test="vote-reasons-url"] input').element as HTMLInputElement).value).toBe('');
    await attach();
    expect(inReasonsStep()).toBe(false);
    expect(row().find('[data-test="vote-reasons-attached"]').exists()).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();

    // Attached, then removed.
    await addReasons();
    await typeLink(LINK);
    await chooseFile(DOC);
    await attach();
    expect(row().find('[data-test="vote-reasons-attached"]').exists()).toBe(true);
    await row().get('[data-test="vote-reasons-remove"]').trigger('click');
    fetchMock.mockClear();

    await pressReview();
    expect(cast.mock.calls[0][0]).toEqual([{ govActionId: `${TX}#0`, choice: 'Yes' }]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('offers no reasons on a holder answer: that flow carries none', async () => {
    prepare.mockResolvedValue({ tx: { body: { fee: 1n } }, expiresAt: null });
    open({ mode: 'answer' });
    expect(page.find('[data-test="vote-reasons"]').exists()).toBe(false);
  });
});

describe('a vote with reasons', () => {
  it('takes the link and the file, checks the link serves that file, and shows both before signing', async () => {
    open();
    await choose(0, 1);
    await addReasons();
    expect(page.text()).toContain('Action 0');
    await typeLink(LINK);
    await chooseFile(DOC);
    // The hash is on screen as soon as the file is chosen, and says where it came from.
    expect(fields().get('[data-test="vote-reasons-hash"]').text()).toContain('governance.voteReasons.hashFromFile');
    expect(fields().get('[data-test="vote-reasons-hash"]').attributes('title')).toBe(hashOf(DOC));
    expect(fetchMock).not.toHaveBeenCalled();

    await attach();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(decodeURIComponent(String(fetchMock.mock.calls[0][0]))).toContain(LINK);
    expect(inReasonsStep()).toBe(false);
    expect(row().get('[data-test="vote-reasons-attached"]').attributes('title')).toBe(LINK);
    // The choice made before the step is still there.
    expect(review().attributes('disabled')).toBeUndefined();

    await pressReview();

    // Fetched again at the review: the check that stands before the build.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(cast.mock.calls[0][0]).toEqual([
      { govActionId: `${TX}#0`, choice: 'No', anchor: { url: LINK, dataHash: hashOf(DOC) } },
    ]);
    expect(signing()).toBe(true);
    // The whole link and the whole hash: what the signature makes permanent.
    expect(page.get('[data-test="cast-vote-reasons-url"]').text()).toBe(LINK);
    expect(page.get('[data-test="cast-vote-reasons-hash"]').text()).toBe(hashOf(DOC));
    expect(page.text()).toContain('governance.voteReasons.matchesFile');
    expect(handleSign).not.toHaveBeenCalled();
  });

  it('refuses a file the link does not serve, in plain words, and attaches nothing', async () => {
    open();
    await choose();
    await addReasons();
    await typeLink(LINK);
    await chooseFile(EDITED);
    await attach();

    expect(inReasonsStep()).toBe(true);
    expect(refusal()).toBe('governance.voteReasons.problem.mismatch');
    expect(fields().get('[data-test="vote-reasons-url"]').attributes('data-error')).toBe('true');

    // Choosing the published file clears the refusal, and the same button goes through.
    await chooseFile(DOC);
    expect(page.find('[role="alert"]').exists()).toBe(false);
    await attach();
    expect(inReasonsStep()).toBe(false);
    await pressReview();
    expect(cast.mock.calls[0][0][0].anchor).toEqual({ url: LINK, dataHash: hashOf(DOC) });
  });

  it('refuses at the review when the link serves another file than when the reasons were attached', async () => {
    open();
    await choose();
    await addReasons();
    await typeLink(LINK);
    await chooseFile(DOC);
    await attach();
    expect(row().find('[data-test="vote-reasons-attached"]').exists()).toBe(true);

    // The file is edited on the host between attaching and reviewing.
    serve(EDITED);
    await pressReview();

    expect(cast).not.toHaveBeenCalled();
    expect(signing()).toBe(false);
    expect(refusal()).toBe('governance.voteReasons.problem.mismatch');
    expect(row().get('[data-test="vote-reasons-attached"]').classes()).toContain('cast-vote__reasons-attached--refused');

    // Removing the reasons clears the refusal, and the vote goes through without them.
    await row().get('[data-test="vote-reasons-remove"]').trigger('click');
    expect(page.find('[role="alert"]').exists()).toBe(false);
    await pressReview();
    expect(cast.mock.calls[0][0]).toEqual([{ govActionId: `${TX}#0`, choice: 'Yes' }]);
  });

  it('refuses a link over 128 characters without fetching it', async () => {
    open();
    await addReasons();
    await typeLink(`https://example.org/${'a'.repeat(109)}`);
    await chooseFile(DOC);
    await attach();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(inReasonsStep()).toBe(true);
    expect(refusal()).toBe('governance.voteReasons.problem.link');
  });

  it('refuses a plain http link without fetching it', async () => {
    open();
    await addReasons();
    await typeLink('http://example.org/why.jsonld');
    await chooseFile(DOC);
    // Said at the field once it is left, before the button is pressed at all.
    await fields().get('[data-test="vote-reasons-url"] input').trigger('blur');
    expect(fields().get('[data-test="vote-reasons-url"] .messages').text()).toBe('governance.voteReasons.problem.link');
    await attach();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(inReasonsStep()).toBe(true);
    expect(refusal()).toBe('governance.voteReasons.problem.link');
  });

  it('refuses when the link cannot be read: an unchecked anchor is never attached', async () => {
    serve(null);
    open();
    await addReasons();
    await typeLink(LINK);
    await chooseFile(DOC);
    await attach();

    expect(inReasonsStep()).toBe(true);
    expect(refusal()).toBe('governance.voteReasons.problem.unreachable');
  });

  it('hashes the file at the link when none was chosen, and says so on the review', async () => {
    open();
    await choose();
    await addReasons();
    await typeLink(LINK);
    await attach();
    expect(inReasonsStep()).toBe(false);

    // Edit shows what was attached, with the hash the link gave.
    await row().get('[data-test="vote-reasons-edit"]').trigger('click');
    expect((fields().get('[data-test="vote-reasons-url"] input').element as HTMLInputElement).value).toBe(LINK);
    expect(fields().get('[data-test="vote-reasons-hash"]').text()).toContain('governance.voteReasons.hashFromLink');
    await page.get('[data-test="vote-reasons-back"]').trigger('click');

    await pressReview();
    expect(cast.mock.calls[0][0][0].anchor).toEqual({ url: LINK, dataHash: hashOf(DOC) });
    expect(page.get('[data-test="cast-vote-reasons-hash"]').text()).toBe(hashOf(DOC));
    expect(page.text()).toContain('governance.voteReasons.matchesLink');

    // Back from the review keeps the reasons attached.
    await page.get('.cast-vote__summary-head button').trigger('click');
    expect(row().find('[data-test="vote-reasons-attached"]').exists()).toBe(true);
  });

  it('reads the hash from the link on request, and drops it when the link changes', async () => {
    open();
    await addReasons();
    const fromLink = () => fields().get('[data-test="vote-reasons-from-link"]');
    expect(fromLink().attributes('disabled')).toBeDefined();
    await typeLink(LINK);
    await fromLink().trigger('click');
    await flushPromises();
    expect(fields().get('[data-test="vote-reasons-hash"]').attributes('title')).toBe(hashOf(DOC));

    // That hash belonged to that link. A file's hash would have stayed.
    await typeLink(`${LINK}x`);
    expect(fields().find('[data-test="vote-reasons-hash"]').exists()).toBe(false);

    serve(null);
    await fromLink().trigger('click');
    await flushPromises();
    expect(fields().get('[data-test="vote-reasons-problem"]').text()).toBe('governance.voteReasons.problem.unreachable');
    expect(inReasonsStep()).toBe(true);
  });

  it('keeps a chosen file\'s hash when the link is corrected', async () => {
    open();
    await addReasons();
    await typeLink(`${LINK}x`);
    await chooseFile(DOC);
    await typeLink(LINK);
    expect(fields().get('[data-test="vote-reasons-hash"]').attributes('title')).toBe(hashOf(DOC));
  });

  it('keeps each action\'s reasons with its own vote in a batch, and names the action it refuses', async () => {
    open({ actions });
    await choose(0, 0);
    await choose(1, 2);
    await addReasons(1);
    expect(page.text()).toContain('Action 1');
    await typeLink(LINK);
    await chooseFile(DOC);
    await attach();
    expect(row(0).find('[data-test="vote-reasons-attached"]').exists()).toBe(false);
    expect(row(1).find('[data-test="vote-reasons-attached"]').exists()).toBe(true);

    serve(EDITED);
    await pressReview();
    expect(cast).not.toHaveBeenCalled();
    expect(refusal()).toBe('common.labelValue:{"label":"Action 1","value":"governance.voteReasons.problem.mismatch"}');

    serve(DOC);
    await pressReview();
    expect(cast.mock.calls[0][0]).toEqual([
      { govActionId: `${TX}#0`, choice: 'Yes' },
      { govActionId: `${TX}#1`, choice: 'Abstain', anchor: { url: LINK, dataHash: hashOf(DOC) } },
    ]);
    expect(page.findAll('[data-test="cast-vote-reasons"]')).toHaveLength(1);
  });

  it('forgets the reasons, attached or half typed, when the dialog is closed and opened again', async () => {
    open();
    await addReasons();
    await typeLink(LINK);
    await chooseFile(DOC);
    await attach();
    // And an edit left half way.
    await row().get('[data-test="vote-reasons-edit"]').trigger('click');
    await typeLink(`${LINK}x`);
    await page.setProps({ isOpen: false });
    await page.setProps({ isOpen: true });
    expect(inReasonsStep()).toBe(false);
    expect(row().find('[data-test="vote-reasons-attached"]').exists()).toBe(false);
    expect(row().find('[data-test="vote-reasons-add"]').exists()).toBe(true);
  });

  it('drops a check that answers after the step was left', async () => {
    let answer!: (response: unknown) => void;
    fetchMock.mockImplementation(() => new Promise(resolve => { answer = resolve; }));
    open();
    await addReasons();
    await typeLink(LINK);
    await chooseFile(DOC);
    await page.get('[data-test="vote-reasons-save"]').trigger('click');
    await page.setProps({ isOpen: false });
    await page.setProps({ isOpen: true });
    answer({ ok: true, status: 200, headers: { get: () => null }, arrayBuffer: async () => DOC.buffer });
    await flushPromises();
    expect(row().find('[data-test="vote-reasons-attached"]').exists()).toBe(false);
  });
});
