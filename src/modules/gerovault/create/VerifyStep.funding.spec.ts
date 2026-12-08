// The funding row of the create flow's last step: closed until every cosigner is verified, then
// "save first" with Save vault right there (Fund needs the saved vault), then Fund vault.
import { describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import { mount } from '@vue/test-utils';
import { createVuetify } from 'vuetify';
import VerifyStep from './VerifyStep.vue';
import type { CreateVaultFlow } from './useCreateVault';

vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }));

const vuetify = createVuetify();

function flowOf(state: { fundingOpen: boolean; saved: boolean }) {
  const save = vi.fn(async () => null);
  const flow = {
    vault: ref({
      vaultId: 'ab'.repeat(32),
      addresses: { base: 'addr_test1qtest', reward: 'stake_test1test' },
      cosigners: [],
      own: { hashes: { payment: 'cd'.repeat(28) }, paths: { payment: "m/1854'/1815'/0'/0/1" } },
      scripts: { payment: { hash: 'ef'.repeat(28) }, stake: { hash: '01'.repeat(28) } },
    }),
    view: ref(null),
    manifestState: ref(null),
    verification: ref({ verified: 1, cosigners: [], fundingOpen: state.fundingOpen }),
    saved: ref(state.saved ? { vaultId: 'ab'.repeat(32) } : null),
    addressActivity: ref('none'),
    relay: ref(null),
    setup: ref(null),
    saving: ref(false),
    save,
  };
  return { flow: flow as unknown as CreateVaultFlow, save };
}

function render(state: { fundingOpen: boolean; saved: boolean }) {
  const { flow, save } = flowOf(state);
  const wrapper = mount(VerifyStep, {
    props: { flow, details: false },
    global: {
      plugins: [vuetify],
      mocks: { $t: (key: string) => key },
      stubs: { QrScanDialog: true, RegistrationDialog: true, VerificationQr: true, RouterLink: true },
    },
  });
  return { wrapper, save };
}

const byTest = (wrapper: ReturnType<typeof render>['wrapper'], id: string) => wrapper.find(`[data-test="${id}"]`);

describe('the funding row', () => {
  it('warns before every co-owner is verified, and still offers Save, then Fund vault', async () => {
    const { wrapper, save } = render({ fundingOpen: false, saved: false });
    expect(byTest(wrapper, 'create-funding-closed').text()).toContain('gerovault.create.funding.closed');
    await byTest(wrapper, 'create-funding-save').trigger('click');
    expect(save).toHaveBeenCalledTimes(1);
    const saved = render({ fundingOpen: false, saved: true });
    expect(byTest(saved.wrapper, 'create-funding-closed').exists()).toBe(true);
    expect([undefined, 'false']).toContain(byTest(saved.wrapper, 'create-fund').attributes('disabled'));
  });

  it('asks for the save first once everyone is verified, with Save vault right there', async () => {
    const { wrapper, save } = render({ fundingOpen: true, saved: false });
    expect(byTest(wrapper, 'create-funding-open').text()).toContain('gerovault.create.funding.saveFirst');
    expect(byTest(wrapper, 'create-fund').exists()).toBe(false);
    await byTest(wrapper, 'create-funding-save').trigger('click');
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('offers Fund vault once the vault is saved', () => {
    const { wrapper } = render({ fundingOpen: true, saved: true });
    expect(byTest(wrapper, 'create-funding-open').text()).toContain('gerovault.create.funding.open');
    expect(byTest(wrapper, 'create-funding-save').exists()).toBe(false);
    // Rendered as a link to the vault: enabled is no attribute, or "false".
    expect([undefined, 'false']).toContain(byTest(wrapper, 'create-fund').attributes('disabled'));
  });
});
