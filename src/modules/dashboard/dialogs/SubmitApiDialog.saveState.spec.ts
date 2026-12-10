// Settings › Submit API: Save carries its own result (GButton states). Held while the worker
// saves, Done for a moment before the dialog closes (the toast stays the record), Try again
// beside the error, which an edit clears.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import type { SubmitApiConfig } from '@/shared/utils/submitApiConfig';

const mocks = vi.hoisted(() => ({ send: vi.fn(), fireSuccess: vi.fn() }));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: mocks.send } }));
vi.mock('@/plugins/snackbar', () => ({ default: { fireSuccess: mocks.fireSuccess } }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import SubmitApiDialog from './SubmitApiDialog.vue';

enableAutoUnmount(afterEach);

const SAVED: SubmitApiConfig = {
  version: 1,
  url: 'https://node.example/api/submit/tx',
  headerName: 'project_id',
  hasAuth: true,
  fallbackToDefault: false,
};

function render(errorHandler?: (err: unknown) => void) {
  return mount(SubmitApiDialog, {
    props: { isOpen: true, walletId: 7, network: 'Mainnet', saved: SAVED, hasStoredRow: true },
    global: {
      config: errorHandler ? { errorHandler } : {},
      plugins: [createTestVuetify()],
      mocks: { $t: (key: string) => key },
      stubs: { BaseDialog: { template: '<div><slot /></div>' }, ToggleSwitch: true },
    },
    attachTo: document.body,
  });
}

/** Resolves the next worker answer when the spec says so. */
function nextAnswer() {
  let answer!: (value: unknown) => void;
  mocks.send.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
  return (data: unknown) => answer({ data });
}

const saveButton = (w: ReturnType<typeof render>) => w.findAll('button.g-btn').find(b => b.text().includes('common.save'))!;
const shownLabel = (w: ReturnType<typeof render>) => saveButton(w).findAll('.g-btn__face').find(f => f.attributes('aria-hidden') !== 'true')!.text();

beforeEach(() => {
  // setTimeout only: flushPromises runs on setImmediate.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  mocks.send.mockReset();
  mocks.fireSuccess.mockReset();
});
afterEach(() => { vi.useRealTimers(); });

describe('Submit API Save', () => {
  it('is held while saving, shows Done, then closes with the toast', async () => {
    const w = render();
    const answer = nextAnswer();
    await saveButton(w).trigger('click');
    expect(saveButton(w).attributes('aria-busy')).toBe('true');
    expect(saveButton(w).attributes('aria-disabled')).toBe('true');
    expect(saveButton(w).attributes('disabled')).toBeUndefined();
    // A second press while held sends nothing.
    await saveButton(w).trigger('click');
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(mocks.send.mock.calls[0][0]).toMatchObject({ method: 'SET_SUBMIT_API' });

    answer({ success: true });
    await flushPromises();
    expect(shownLabel(w)).toBe('actionState.saved');
    expect(mocks.fireSuccess).toHaveBeenCalledWith('settings.submitApi.saved');
    expect(w.emitted('close')).toBeUndefined();
    vi.advanceTimersByTime(800);
    expect(w.emitted('close')).toHaveLength(1);
  });

  it('a failure stays open: the error, and Try again on Save, which retries', async () => {
    const w = render();
    const answer = nextAnswer();
    await saveButton(w).trigger('click');
    answer({ success: false, error: 'saveFailed' });
    await flushPromises();
    expect(shownLabel(w)).toBe('actionState.notSavedTryAgain');
    expect(saveButton(w).attributes('aria-disabled')).toBeUndefined();
    expect(w.text()).toContain('settings.submitApi.errors.saveFailed');
    expect(mocks.fireSuccess).not.toHaveBeenCalled();

    mocks.send.mockResolvedValueOnce({ data: { success: true } });
    await saveButton(w).trigger('click');
    await flushPromises();
    expect(mocks.send).toHaveBeenCalledTimes(2);
    expect(shownLabel(w)).toBe('actionState.saved');
  });

  it('an edit after a failure puts Save back to Save', async () => {
    const w = render();
    mocks.send.mockResolvedValueOnce({ data: { success: false, error: 'saveFailed' } });
    await saveButton(w).trigger('click');
    await flushPromises();
    expect(shownLabel(w)).toBe('actionState.notSavedTryAgain');
    const url = w.findAll('input').find(i => (i.element as HTMLInputElement).value === SAVED.url)!;
    await url.setValue('https://node.example/api/submit/tx2');
    await flushPromises();
    expect(shownLabel(w)).toBe('common.save');
  });

  it('a request that throws offers the retry rather than staying held', async () => {
    // The error still reaches Vue's handler, as it did before the states.
    const errors: unknown[] = [];
    const w = render(err => errors.push(err));
    mocks.send.mockRejectedValueOnce(new Error('port closed'));
    await saveButton(w).trigger('click');
    await flushPromises();
    expect(shownLabel(w)).toBe('actionState.notSavedTryAgain');
    expect(saveButton(w).attributes('aria-disabled')).toBeUndefined();
    expect(errors).toHaveLength(1);
  });

  it('Default (Gero) with a saved endpoint: the reset shows Done too', async () => {
    const w = render();
    // Choose Default (Gero) through the form's own selector.
    (w.vm as unknown as { selectProvider: (p: string) => void }).selectProvider('default');
    await flushPromises();
    mocks.send.mockResolvedValueOnce({ data: { success: true } });
    await saveButton(w).trigger('click');
    await flushPromises();
    expect(mocks.send.mock.calls[0][0]).toMatchObject({ method: 'CLEAR_SUBMIT_API' });
    // The stored row is gone before the dialog closes; Done still shows, not a disabled Save.
    await w.setProps({ hasStoredRow: false });
    expect(saveButton(w).attributes('disabled')).toBeUndefined();
    expect(shownLabel(w)).toBe('actionState.saved');
    vi.advanceTimersByTime(800);
    expect(w.emitted('close')).toHaveLength(1);
  });
});
