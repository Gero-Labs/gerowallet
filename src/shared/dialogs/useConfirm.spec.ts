// Questions asked from code (useConfirm) and the alert that answers them (ConfirmDialog).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { defineComponent, effectScope, h } from 'vue';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import ConfirmDialog from './ConfirmDialog.vue';
import { useConfirm, type Confirmer, type ConfirmOptions } from './useConfirm';

const REMOVE: ConfirmOptions = { title: 'Remove this contact?', confirmLabel: 'Remove', tone: 'destructive' };
const FORGET: ConfirmOptions = { title: 'Forget this device?', message: 'You can pair it again later.', confirmLabel: 'Forget' };

/** Settles once `promise` has, and says how: a value, or 'pending'. */
async function state<T>(promise: Promise<T>): Promise<T | 'pending'> {
  return Promise.race([promise, flushPromises().then(() => 'pending' as const)]);
}

describe('useConfirm', () => {
  it('opens with the question and resolves true only for the confirming answer', async () => {
    const confirmer = useConfirm();
    const yes = confirmer.confirm(REMOVE);
    expect(confirmer.open).toBe(true);
    expect(confirmer.request).toEqual(REMOVE);
    confirmer.answer(true);
    expect(await yes).toBe(true);
    expect(confirmer.open).toBe(false);

    confirmer.closed();
    const no = confirmer.confirm(REMOVE);
    confirmer.answer(false);
    expect(await no).toBe(false);
  });

  it('counts only the first answer to a question', async () => {
    const confirmer = useConfirm();
    const answer = confirmer.confirm(REMOVE);
    confirmer.answer(false);
    confirmer.answer(true);
    expect(await answer).toBe(false);
  });

  it('keeps the question on screen while the dialog leaves', () => {
    const confirmer = useConfirm();
    void confirmer.confirm(REMOVE);
    confirmer.answer(true);
    expect(confirmer.open).toBe(false);
    expect(confirmer.request).toEqual(REMOVE);
    confirmer.closed();
    expect(confirmer.request).toBeNull();
  });

  it('asks a second question only once the first has closed', async () => {
    const confirmer = useConfirm();
    const first = confirmer.confirm(REMOVE);
    const second = confirmer.confirm(FORGET);
    expect(confirmer.request).toEqual(REMOVE);

    confirmer.answer(true);
    expect(await first).toBe(true);
    // A question asked while the first one leaves waits as well.
    const third = confirmer.confirm(REMOVE);
    expect(confirmer.request).toEqual(REMOVE);
    expect(confirmer.open).toBe(false);
    expect(await state(second)).toBe('pending');

    confirmer.closed();
    expect(confirmer.open).toBe(true);
    expect(confirmer.request).toEqual(FORGET);
    confirmer.answer(false);
    expect(await second).toBe(false);

    confirmer.closed();
    expect(confirmer.request).toEqual(REMOVE);
    confirmer.answer(true);
    expect(await third).toBe(true);
  });

  it('answers every pending question false when the asking component goes away', async () => {
    const scope = effectScope();
    const confirmer = scope.run(() => useConfirm())!;
    const shown = confirmer.confirm(REMOVE);
    const waiting = confirmer.confirm(FORGET);
    scope.stop();
    expect(await shown).toBe(false);
    expect(await waiting).toBe(false);
    expect(confirmer.open).toBe(false);
  });
});

describe('ConfirmDialog', () => {
  const mounted: VueWrapper[] = [];
  afterEach(() => {
    mounted.splice(0).forEach(w => w.unmount());
    document.body.innerHTML = '';
  });

  function mountHost(): Confirmer {
    let confirmer!: Confirmer;
    const Host = defineComponent({
      setup() {
        confirmer = useConfirm();
        return () => h(ConfirmDialog, { confirmer });
      },
    });
    mounted.push(mount(Host, {
      attachTo: document.body,
      global: {
        plugins: [createTestVuetify()],
        config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) },
        stubs: { transition: false },
      },
    }));
    return confirmer;
  }

  const button = (name: 'cancel' | 'confirm') => document.querySelector<HTMLButtonElement>(`[data-test="confirm-dialog-${name}"]`);
  const dialog = () => document.querySelector<HTMLElement>('.v-dialog.v-overlay--active');
  /** Opens the question and waits until focus has landed in it. The answer comes back
   *  wrapped: an async function returning the bare promise would wait for the answer itself. */
  async function ask(confirmer: Confirmer, options: ConfirmOptions): Promise<{ answer: Promise<boolean> }> {
    const answer = confirmer.confirm(options);
    await vi.waitFor(() => expect(document.activeElement).toBe(button('cancel')));
    return { answer };
  }

  it('asks an alert question with Cancel first and the answer in the destructive tier', async () => {
    const confirmer = mountHost();
    const { answer } = await ask(confirmer, REMOVE);
    expect(dialog()?.getAttribute('role')).toBe('alertdialog');
    expect(document.getElementById(dialog()!.getAttribute('aria-labelledby')!)?.textContent?.trim()).toBe(REMOVE.title);
    expect(dialog()!.hasAttribute('aria-describedby')).toBe(false);
    expect(document.querySelector('[data-test="confirm-dialog-message"]')).toBeNull();
    const answers = Array.from(document.querySelectorAll<HTMLElement>('.base-dialog__alert-actions button'));
    expect(answers.map(b => b.textContent?.trim())).toEqual(['Cancel', 'Remove']);
    expect(button('cancel')!.classList).toContain('g-btn--secondary');
    expect(button('confirm')!.classList).toContain('g-btn--destructive');

    button('confirm')!.click();
    expect(await answer).toBe(true);
  });

  it('shows the message and the primary tier for a default answer, and its own Cancel label', async () => {
    const confirmer = mountHost();
    const { answer } = await ask(confirmer, { ...FORGET, cancelLabel: 'Keep it' });
    expect(document.querySelector('[data-test="confirm-dialog-message"]')?.textContent).toBe(FORGET.message);
    expect(document.getElementById(dialog()!.getAttribute('aria-describedby')!)?.textContent?.trim()).toBe(FORGET.message);
    expect(button('cancel')!.textContent?.trim()).toBe('Keep it');
    expect(button('confirm')!.classList).toContain('g-btn--primary');

    button('cancel')!.click();
    expect(await answer).toBe(false);
  });

  it('answers false to Escape', async () => {
    const confirmer = mountHost();
    const { answer } = await ask(confirmer, REMOVE);
    button('cancel')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(await answer).toBe(false);
  });

  it('asks a queued question after the first has left the screen', async () => {
    const confirmer = mountHost();
    const { answer: first } = await ask(confirmer, REMOVE);
    const second = confirmer.confirm(FORGET);
    expect(document.querySelector('.v-dialog .v-list-item-title')?.textContent?.trim()).toBe(REMOVE.title);

    button('confirm')!.click();
    expect(await first).toBe(true);
    await vi.waitFor(() => expect(confirmer.request).toEqual(FORGET));
    await vi.waitFor(() => expect(document.activeElement).toBe(button('cancel')));
    expect(document.querySelector('.v-dialog.v-overlay--active .v-list-item-title')?.textContent?.trim()).toBe(FORGET.title);

    button('confirm')!.click();
    expect(await second).toBe(true);
  });
});
