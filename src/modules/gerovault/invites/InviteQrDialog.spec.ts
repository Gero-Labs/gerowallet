// Review finding P1: in a two-owner vault a join through the in-person QR counts as verified, so the
// dialog must never show or copy that code's own URL. "Can't scan?" makes a separate one-time link
// (kind `link`), which never verifies.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { ref } from 'vue';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import InviteQrDialog from './InviteQrDialog.vue';
import type { LinkAnswer } from './inviteClient';

vi.mock('@/modules/gerovault/create/verificationQr', () => ({ drawVerificationQr: async () => undefined }));

enableAutoUnmount(afterEach);

const QR_URL = 'https://gerowallet.io/vault-invite#gvi1-in-person-code';
const LINK_URL = 'https://gerowallet.io/vault-invite#gvi1-separate-link';
const setup = { name: 'Ops', threshold: 2, owners: 2, slots: [{ n: 0, status: 'open' }] };
const answer = (url: string): LinkAnswer => ({ setup: setup as never, joinTokenHash: 'ab'.repeat(32), payload: url.split('#')[1], url, expiresAt: Date.now() + 600_000 });

function flow() {
  const makeLink = vi.fn(async (kind: 'qr' | 'link') => answer(kind === 'qr' ? QR_URL : LINK_URL));
  return {
    makeLink,
    flow: { setup: ref(setup), makeLink, withdrawLink: vi.fn(async () => undefined), setFastPoll: vi.fn(), inviteProblem: ref(null), busyUntil: ref(null) },
  };
}

describe('InviteQrDialog', () => {
  it('never shows or copies the QR\'s own URL; "Copy link" makes a separate link invitation', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const { flow: f, makeLink } = flow();
    mount(InviteQrDialog, {
      props: { isOpen: true, flow: f as never, network: 'preprod' },
      global: { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t: (k: string) => k }) } },
      attachTo: document.body,
    });
    await flushPromises();
    expect(makeLink).toHaveBeenCalledWith('qr');
    expect(document.body.textContent).not.toContain(QR_URL);

    (document.querySelector('[data-test="invite-qr-copy-link"]') as HTMLButtonElement).click();
    await flushPromises();
    expect(makeLink).toHaveBeenLastCalledWith('link');
    expect(writeText).toHaveBeenCalledWith(LINK_URL);
    expect(writeText).not.toHaveBeenCalledWith(QR_URL);
    expect(document.querySelector('[data-test="invite-qr-link-copied"]')).not.toBeNull();
  });
});
