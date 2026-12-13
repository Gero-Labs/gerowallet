// The sign panel for a Trezor owner (GV-107): Sign on Trezor for what a Trezor can sign, and for a
// DRep action or a vote the reason in words, with no button, before the device is asked.
import { describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { createVuetify } from 'vuetify';
import { Cardano, Serialization } from '@cardano-sdk/core';
import VaultSignPanel from './VaultSignPanel.vue';

vi.mock('@/shared/components/PassKeyAuthButton.vue', () => ({ default: { template: '<button />' } }));
vi.mock('@/shared/components/PassKeyPasswordField.vue', () => ({ default: { template: '<input />' } }));

const vuetify = createVuetify();
const SCRIPT = 'ab'.repeat(28);

function body(extra: Partial<Cardano.TxBody> = {}): string {
  return Serialization.TransactionBody.fromCore({
    inputs: [{ txId: Cardano.TransactionId('11'.repeat(32)), index: 0 }],
    outputs: [],
    fee: 200_000n,
    ...extra,
  }).toCbor();
}

const VOTE = body({
  votingProcedures: [{
    voter: { __typename: Cardano.VoterType.dRepScriptHash, credential: { type: Cardano.CredentialType.ScriptHash, hash: SCRIPT as never } },
    votes: [{ actionId: { id: Cardano.TransactionId('22'.repeat(32)), actionIndex: 0 }, votingProcedure: { vote: Cardano.Vote.yes, anchor: null } }],
  }],
});
const DREP_RETIRE = body({
  certificates: [{ __typename: Cardano.CertificateType.UnregisterDelegateRepresentative, dRepCredential: { type: Cardano.CredentialType.ScriptHash, hash: SCRIPT as never }, deposit: 500_000_000n }],
});
const VOTE_DELEGATION = body({
  certificates: [{ __typename: Cardano.CertificateType.VoteDelegation, stakeCredential: { type: Cardano.CredentialType.ScriptHash, hash: SCRIPT as never }, dRep: { __typename: 'AlwaysAbstain' } as never }],
});

function render(props: Record<string, unknown>) {
  return mount(VaultSignPanel, {
    props: { support: 'trezor', ...props },
    global: { plugins: [vuetify], mocks: { $t: (key: string) => key } },
  });
}

describe('the sign panel for a Trezor owner', () => {
  it('offers Sign on Trezor, which signs with no password', async () => {
    const w = render({ bodyCbor: VOTE_DELEGATION });
    const button = w.get('[data-test="sign-trezor-button"]');
    expect(button.text()).toContain('gerovault.trezor.sign.button');
    expect(w.find('[data-test="sign-trezor-governance"]').exists()).toBe(false);
    await button.trigger('click');
    expect(w.emitted('sign')).toEqual([['']]);
  });

  it.each([['a vote', VOTE], ['a DRep retirement', DREP_RETIRE]])('says %s is not available on Trezor, with no button', (_name, bodyCbor) => {
    const w = render({ bodyCbor });
    expect(w.get('[data-test="sign-trezor-governance"]').text()).toContain('gerovault.trezor.error.governance');
    expect(w.find('[data-test="sign-trezor-button"]').exists()).toBe(false);
  });

  it('offers the button while the body is not known yet (the device step refuses again)', () => {
    expect(render({}).find('[data-test="sign-trezor-button"]').exists()).toBe(true);
  });
});
