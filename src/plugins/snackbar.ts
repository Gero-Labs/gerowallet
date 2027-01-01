// The app's toasts: one model behind every `snackbar.setError` / `snackbar.fireSuccess`, rendered
// by ToastNotifications.vue (bottom right). At most MAX_VISIBLE_TOASTS are on screen, and a new
// toast shows at once: in a wallet an error that appears seconds late is wrong. When the screen is
// full, the oldest visible toast that is not pending leaves early (through dismissToast, so it
// animates out). Pending toasts are never pushed out; only when all visible ones are pending does a
// newcomer wait, with its clock stopped, for a place. A visible toast's clock also stops while the
// pointer or keyboard focus is inside the stack, and while the page is hidden.
import { reactive } from 'vue';

interface ToastAction {
  label: string;
  run: () => void;
}

/** `pending` shows a spinner and stays until it is updated or dismissed. */
export type ToastTheme = 'error' | 'success' | 'info' | 'pending';
export type ToastId = number | string;

export interface ToastMessage {
  id: ToastId;
  text: string;
  theme: ToastTheme;
  action?: ToastAction;
}

export interface ToastOptions {
  text: string;
  theme: ToastTheme;
  action?: ToastAction;
  /**
   * Milliseconds on screen once visible. Without one, a pending toast stays and any other kind
   * gets the plugin's `timeout`. `Infinity` (or anything that is not a positive number) keeps the
   * toast until it is updated or dismissed.
   */
  duration?: number;
  /** A toast still showing or waiting under this id is updated in place instead of added. */
  id?: ToastId;
}

export type ToastPatch = Partial<Omit<ToastOptions, 'id'>>;

export interface ToastPromiseMessages<T> {
  pending: string;
  success: string | ((value: T) => string);
  error: string | ((error: unknown) => string);
}

/** Why the clocks are stopped: the pointer or focus is in the stack, or the page is hidden. */
export type ToastPauseReason = 'pointer' | 'focus' | 'hidden';

export const MAX_VISIBLE_TOASTS = 3;
export const DEFAULT_TOAST_MS = 7000;
const ACTION_TIMEOUT_MS = 12000;

/**
 * Every toast in display order: the first MAX_VISIBLE_TOASTS are on screen (the last of them in
 * front), the rest wait. A newcomer that takes a place goes in ahead of the waiting ones.
 */
export const toastMessages = reactive<ToastMessage[]>([]);

interface Clock {
  /** The duration the caller asked for, kept across updates that do not name a new one. */
  requested?: number;
  /** Milliseconds left; Infinity for a toast that waits to be updated or dismissed. */
  remaining: number;
  startedAt: number;
  handle?: ReturnType<typeof setTimeout>;
}

const clocks = new Map<ToastId, Clock>();
const pauses = new Set<ToastPauseReason>();
let nextId = 0;

function lifetime(theme: ToastTheme, requested: number | undefined, fallback: number): number {
  if (requested === undefined) return theme === 'pending' ? Infinity : fallback;
  return requested > 0 ? requested : Infinity;
}

function stopClock(clock: Clock): void {
  if (clock.handle === undefined) return;
  clearTimeout(clock.handle);
  clock.handle = undefined;
  clock.remaining = Math.max(0, clock.remaining - (Date.now() - clock.startedAt));
}

/** Run the clocks of the visible toasts unless something pauses them; stop every other clock. */
function syncClocks(): void {
  toastMessages.forEach((toast, index) => {
    const clock = clocks.get(toast.id);
    if (!clock) return;
    const run = index < MAX_VISIBLE_TOASTS && pauses.size === 0 && Number.isFinite(clock.remaining);
    if (run && clock.handle === undefined) {
      const id = toast.id;
      clock.startedAt = Date.now();
      clock.handle = setTimeout(() => dismissToast(id), clock.remaining);
    } else if (!run) {
      stopClock(clock);
    }
  });
}

function freshId(): number {
  let id = ++nextId;
  while (clocks.has(id)) id = ++nextId;
  return id;
}

export function dismissToast(id: ToastId): void {
  const clock = clocks.get(id);
  if (clock?.handle !== undefined) clearTimeout(clock.handle);
  clocks.delete(id);
  const index = toastMessages.findIndex(message => message.id === id);
  if (index !== -1) toastMessages.splice(index, 1);
  syncClocks();
}

/** Stop or restart the visible toasts' clocks for one reason; they run when no reason is left. */
export function setToastsPaused(reason: ToastPauseReason, paused: boolean): void {
  if (paused) pauses.add(reason);
  else pauses.delete(reason);
  syncClocks();
}

if (typeof document !== 'undefined') {
  if (document.hidden) pauses.add('hidden');
  document.addEventListener('visibilitychange', () => setToastsPaused('hidden', document.hidden));
}

export class SnackbarPlugin {
  timeout = DEFAULT_TOAST_MS;

  /**
   * Show a toast at once, in front, or update the one still showing or waiting under `options.id`
   * (an update never pushes anything out).
   */
  show(options: ToastOptions): ToastId {
    if (options.id !== undefined && clocks.has(options.id)) {
      const { id, ...patch } = options;
      this.update(id, patch);
      return id;
    }
    const id = options.id ?? freshId();
    const toast: ToastMessage = { id, text: options.text, theme: options.theme };
    if (options.action) toast.action = options.action;
    if (toastMessages.length < MAX_VISIBLE_TOASTS) {
      toastMessages.push(toast);
    } else {
      const outgoing = toastMessages.slice(0, MAX_VISIBLE_TOASTS).find((shown) => shown.theme !== 'pending');
      if (outgoing) {
        dismissToast(outgoing.id);
        // The front place, ahead of any toast still waiting for one.
        toastMessages.splice(MAX_VISIBLE_TOASTS - 1, 0, toast);
      } else {
        toastMessages.push(toast);
      }
    }
    clocks.set(id, {
      requested: options.duration,
      remaining: lifetime(options.theme, options.duration, this.timeout),
      startedAt: 0,
    });
    syncClocks();
    return id;
  }

  /** Change a toast in place; its countdown starts again. False when no such toast is left. */
  update(id: ToastId, patch: ToastPatch): boolean {
    const toast = toastMessages.find(message => message.id === id);
    const clock = clocks.get(id);
    if (!toast || !clock) return false;
    if (patch.text !== undefined) toast.text = patch.text;
    if (patch.theme !== undefined) toast.theme = patch.theme;
    if ('action' in patch) toast.action = patch.action;
    if ('duration' in patch) clock.requested = patch.duration;
    stopClock(clock);
    clock.remaining = lifetime(toast.theme, clock.requested, this.timeout);
    syncClocks();
    return true;
  }

  dismiss(id: ToastId): void { dismissToast(id); }

  /**
   * A pending toast while `promise` runs, turned into a success or an error toast when it
   * settles (shown again if it was closed meanwhile, so a failure is never silent). Returns
   * `promise` itself, so the caller still handles its result and its rejection.
   */
  promise<T>(promise: Promise<T>, messages: ToastPromiseMessages<T>): Promise<T> {
    const id = this.show({ text: messages.pending, theme: 'pending' });
    promise.then(
      (value) => {
        const text = typeof messages.success === 'function' ? messages.success(value) : messages.success;
        this.show({ id, text, theme: 'success' });
      },
      (error: unknown) => {
        const text = typeof messages.error === 'function' ? messages.error(error) : messages.error;
        this.show({ id, text, theme: 'error' });
      },
    );
    return promise;
  }

  showAction(text: string, action: ToastAction): ToastId {
    return this.show({ text, theme: 'info', action, duration: ACTION_TIMEOUT_MS });
  }
  setError(text: string): ToastId { return this.show({ text, theme: 'error' }); }
  fireSuccess(text: string): ToastId { return this.show({ text, theme: 'success' }); }
  setTimeout(value: number) { this.timeout = value; }
}

export default new SnackbarPlugin();
