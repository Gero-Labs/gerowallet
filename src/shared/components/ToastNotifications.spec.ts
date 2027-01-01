// The snackbar stack and its card: roles by kind, a real close button, at most three cards with the
// newest in front, and the pile that opens into a list (pausing the clocks) while it is in use.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { i18nPlugin } from '@/plugins/i18n';
import snackbar, { DEFAULT_TOAST_MS, dismissToast, setToastsPaused, toastMessages } from '@/plugins/snackbar';
import GToast from './toast/GToast.vue';
import ToastNotifications from './ToastNotifications.vue';

enableAutoUnmount(afterEach);

const stubs = {
  'v-icon': { template: '<i class="v-icon-stub"><slot /></i>' },
  'v-progress-circular': { template: '<span class="spinner-stub" />' },
};

const words = (card: { find: (selector: string) => { text: () => string } }) => card.find('.g-toast__content').text();

function render() {
  return mount(ToastNotifications, { attachTo: document.body, global: { plugins: [i18nPlugin], stubs } });
}

const realMatchMedia = window.matchMedia;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  for (const toast of [...toastMessages]) dismissToast(toast.id);
  for (const reason of ['pointer', 'focus', 'hidden'] as const) setToastsPaused(reason, false);
  window.matchMedia = realMatchMedia;
  vi.useRealTimers();
});

describe('GToast', () => {
  it('announces an error assertively and every other kind politely', () => {
    const role = (theme: 'error' | 'success' | 'info' | 'pending') =>
      mount(GToast, { props: { theme, text: 'x' }, global: { plugins: [i18nPlugin], stubs } }).attributes('role');
    expect(role('error')).toBe('alert');
    expect(role('success')).toBe('status');
    expect(role('info')).toBe('status');
    expect(role('pending')).toBe('status');
  });

  it('draws a spinner for a pending toast and an icon for the others', () => {
    const pending = mount(GToast, { props: { theme: 'pending', text: 'Sending' }, global: { plugins: [i18nPlugin], stubs } });
    expect(pending.find('.g-toast__tile .spinner-stub').exists()).toBe(true);
    const success = mount(GToast, { props: { theme: 'success', text: 'Saved' }, global: { plugins: [i18nPlugin], stubs } });
    expect(success.find('.g-toast__tile--success .v-icon-stub').text()).toBe('mdi-check');
  });

  it('has a real, labelled close button that emits close', async () => {
    const view = mount(GToast, { props: { theme: 'info', text: 'Hello' }, global: { plugins: [i18nPlugin], stubs } });
    const close = view.find('button.g-toast__close');
    expect(close.attributes('type')).toBe('button');
    expect(close.attributes('aria-label')).toBe('Close');
    await close.trigger('click');
    expect(view.emitted('close')).toHaveLength(1);
  });

  it('takes richer content and its own icon through slots, and a role override', () => {
    const view = mount(GToast, {
      props: { theme: 'error', role: 'status', tileClass: ['custom-tile'] },
      slots: { default: '<b class="rich">Rich</b>', icon: '<i class="own-icon" />' },
      global: { plugins: [i18nPlugin], stubs },
    });
    expect(view.attributes('role')).toBe('status');
    expect(view.find('.g-toast__content .rich').text()).toBe('Rich');
    expect(view.find('.g-toast__tile.custom-tile .own-icon').exists()).toBe(true);
  });

  it('shows no tile for a neutral toast without an icon', () => {
    const view = mount(GToast, { props: { text: 'Plain' }, global: { plugins: [i18nPlugin], stubs } });
    expect(view.find('.g-toast__tile').exists()).toBe(false);
    expect(view.find('.g-toast__content').text()).toBe('Plain');
  });
});

describe('ToastNotifications', () => {
  it('keeps the recommendation undo action available for 12 seconds and dismisses on use', async () => {
    const view = render();
    const run = vi.fn();
    snackbar.showAction('Recommendation hidden', { label: 'Undo', run });
    await nextTick();
    vi.advanceTimersByTime(11999);
    await nextTick();
    const action = view.get('.gero-toast__action');
    expect(action.text()).toBe('Undo');
    await action.trigger('click');
    expect(run).toHaveBeenCalledOnce();
    expect(toastMessages).toHaveLength(0);
    snackbar.showAction('Recommendation hidden', { label: 'Undo', run });
    vi.advanceTimersByTime(12000);
    expect(toastMessages).toHaveLength(0);
    expect(run).toHaveBeenCalledOnce();
  });

  it('renders the snackbar calls with their roles and closes a toast from its button', async () => {
    const view = render();
    snackbar.setError('Failed');
    snackbar.fireSuccess('Saved');
    await nextTick();

    const cards = view.findAll('.gero-toast');
    expect(cards.map(words)).toEqual(['Failed', 'Saved']);
    expect(cards[0]!.attributes('role')).toBe('alert');
    expect(cards[0]!.classes()).toContain('gero-toast--error');
    expect(cards[1]!.attributes('role')).toBe('status');

    await cards[0]!.find('button.g-toast__close').trigger('click');
    expect(toastMessages.map((toast) => toast.text)).toEqual(['Saved']);
    expect(view.findAll('.gero-toast').map(words)).toEqual(['Saved']);
  });

  it('shows at most three cards, the newest last (in front) and the others behind it', async () => {
    const view = render();
    for (const text of ['A', 'B', 'C']) snackbar.fireSuccess(text);
    await nextTick();
    expect(view.findAll('.gero-toast').map(words)).toEqual(['A', 'B', 'C']);

    // A fourth shows at once, in front; the oldest leaves.
    snackbar.setError('D');
    await nextTick();
    const cards = view.findAll('.gero-toast');
    expect(cards.map(words)).toEqual(['B', 'C', 'D']);
    expect(cards[2]!.attributes('role')).toBe('alert');
    expect(cards.map((card) => card.classes().includes('gero-toast-stack__item--behind'))).toEqual([true, true, false]);
    expect(cards[0]!.attributes('style')).toContain('--g-toast-pile-scale: 0.9');
    expect(cards[2]!.attributes('style')).toContain('--g-toast-pile-scale: 1');
  });

  it('is a pile at rest and opens into a list while focus is inside, pausing the clocks', async () => {
    const view = render();
    snackbar.fireSuccess('One');
    snackbar.fireSuccess('Two');
    await nextTick();
    const host = view.find('.gero-toast-host');
    expect(host.classes()).not.toContain('gero-toast-host--list');

    (view.findAll('button.g-toast__close')[0]!.element as HTMLElement).focus();
    await host.trigger('focusin');
    expect(host.classes()).toContain('gero-toast-host--list');
    vi.advanceTimersByTime(DEFAULT_TOAST_MS * 3);
    expect(toastMessages).toHaveLength(2);

    (document.activeElement as HTMLElement | null)?.blur();
    await host.trigger('focusout', { relatedTarget: null });
    expect(host.classes()).not.toContain('gero-toast-host--list');
    vi.advanceTimersByTime(DEFAULT_TOAST_MS);
    expect(toastMessages).toHaveLength(0);
  });

  it('opens into a list while the pointer is inside, and closes when it leaves', async () => {
    const view = render();
    snackbar.setError('Failed');
    await nextTick();
    const host = view.find('.gero-toast-host');

    await host.trigger('pointerenter');
    expect(host.classes()).toContain('gero-toast-host--list');
    vi.advanceTimersByTime(DEFAULT_TOAST_MS * 2);
    expect(toastMessages).toHaveLength(1);

    await host.trigger('pointerleave');
    expect(host.classes()).not.toContain('gero-toast-host--list');
    vi.advanceTimersByTime(DEFAULT_TOAST_MS);
    expect(toastMessages).toHaveLength(0);
  });

  it('keeps focus inside the stack open when the focus moves between its cards', async () => {
    const view = render();
    snackbar.fireSuccess('One');
    snackbar.fireSuccess('Two');
    await nextTick();
    const host = view.find('.gero-toast-host');
    const [first, second] = view.findAll('button.g-toast__close');
    await host.trigger('focusin');
    await first!.trigger('focusout', { relatedTarget: second!.element });
    expect(host.classes()).toContain('gero-toast-host--list');
  });

  it('is always a list under reduced motion', async () => {
    window.matchMedia = vi.fn().mockReturnValue({
      matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn(),
    }) as unknown as typeof window.matchMedia;
    const view = render();
    snackbar.fireSuccess('One');
    snackbar.fireSuccess('Two');
    await nextTick();
    expect(view.find('.gero-toast-host').classes()).toContain('gero-toast-host--list');
  });

  it('resumes the clocks when it is unmounted with the pointer inside', async () => {
    const view = render();
    snackbar.fireSuccess('Saved');
    await nextTick();
    await view.find('.gero-toast-host').trigger('pointerenter');
    view.unmount();
    vi.advanceTimersByTime(DEFAULT_TOAST_MS);
    expect(toastMessages).toHaveLength(0);
  });
});
