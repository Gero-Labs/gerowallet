// The way back for a vault saved with its key closed: one approval from the vault's own screen.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { InviteClientError } from '@/modules/gerovault/invites/inviteClient';
import { inviteProblemKey } from '@/modules/gerovault/invites/messages';
import LinkDeviceDialog from './LinkDeviceDialog.vue';

enableAutoUnmount(afterEach);

function open(props: Record<string, unknown>) {
  return mount(LinkDeviceDialog, {
    props: { isOpen: true, keySource: 'password', link: async () => undefined, ...props } as never,
    global: { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t: (k: string) => k }) } },
    attachTo: document.body,
  });
}

async function type(text: string): Promise<void> {
  const field = document.querySelector('[data-test="link-device-password"] input') as HTMLInputElement;
  field.value = text;
  field.dispatchEvent(new Event('input'));
  await flushPromises();
}

const button = () => document.querySelector('[data-test="link-device-submit"]') as HTMLButtonElement;

describe('LinkDeviceDialog', () => {
  it('hands the typed password to the link request once, and keeps none of it', async () => {
    const link = vi.fn(async () => undefined);
    open({ link });
    await flushPromises();
    expect(button().disabled).toBe(true);
    await type('secret');
    button().click();
    await flushPromises();
    expect(link).toHaveBeenCalledTimes(1);
    expect(link).toHaveBeenCalledWith('secret');
    expect((document.querySelector('[data-test="link-device-password"] input') as HTMLInputElement).value).toBe('');
  });

  it('says why it failed, in the same place, and can be tried again', async () => {
    const link = vi.fn(async () => { throw new InviteClientError('WRONG_PASSWORD'); });
    open({ link });
    await type('nope');
    button().click();
    await flushPromises();
    expect(document.querySelector('[data-test="link-device-problem"]')?.textContent).toContain(inviteProblemKey('WRONG_PASSWORD'));
    expect(button().disabled).toBe(true);
  });

  it('a PassKey or Google wallet has nothing to type; a wallet that cannot hold vault keys cannot press it', async () => {
    const link = vi.fn(async () => undefined);
    const w = open({ keySource: 'session', link });
    await flushPromises();
    expect(document.querySelector('[data-test="link-device-password"]')).toBeNull();
    button().click();
    await flushPromises();
    expect(link).toHaveBeenCalledWith('');
    await w.setProps({ keySource: null });
    expect(button().disabled).toBe(true);
  });
});
