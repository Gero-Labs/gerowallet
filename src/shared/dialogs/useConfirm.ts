import { computed, getCurrentScope, onScopeDispose, reactive, shallowRef } from 'vue';

/** 'destructive' when the answer destroys something the user chose to destroy. */
export type ConfirmTone = 'default' | 'destructive';

/**
 * A question asked before an irreversible action. The writing rules: the title says what
 * happens, as a question ("Remove this wallet?"); a message only when it adds something; the
 * answer is a verb ("Remove"), never "Yes" or "OK".
 */
export interface ConfirmOptions {
  title: string;
  message?: string;
  confirmLabel: string;
  /** "Cancel" (`common.cancel`) when absent. */
  cancelLabel?: string;
  tone?: ConfirmTone;
}

/** What `useConfirm()` returns: `confirm()` for the code that asks, the rest for ConfirmDialog. */
export interface Confirmer {
  /** Shows the question; true only for the confirming answer. Cancel, Escape and the asking
   *  component going away answer false. A question asked while another is on screen waits
   *  until that one has closed. */
  confirm(options: ConfirmOptions): Promise<boolean>;
  /** The dialog is open: a question is on screen and unanswered. */
  readonly open: boolean;
  /** The question on screen; it stays set while the dialog leaves, so its text does not vanish. */
  readonly request: ConfirmOptions | null;
  /** ConfirmDialog: the user answered. Only the first answer to a question counts. */
  answer(confirmed: boolean): void;
  /** ConfirmDialog: the dialog has left the screen, so the next question may open. */
  closed(): void;
}

interface Question {
  options: ConfirmOptions;
  resolve: (confirmed: boolean) => void;
}

/**
 * Questions asked from code, answered in a ConfirmDialog the caller places once in its own
 * template:
 *
 *   const confirmer = useConfirm();
 *   // <ConfirmDialog :confirmer="confirmer" />
 *   if (await confirmer.confirm({ title, confirmLabel: t('common.remove'), tone: 'destructive' })) remove();
 */
export function useConfirm(): Confirmer {
  const waiting: Question[] = [];
  const shown = shallowRef<Question | null>(null);
  const open = shallowRef(false);

  function showNext(): void {
    const next = waiting.shift() ?? null;
    shown.value = next;
    open.value = next !== null;
  }

  function confirm(options: ConfirmOptions): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      waiting.push({ options, resolve });
      if (!shown.value) showNext();
    });
  }

  function answer(confirmed: boolean): void {
    const question = shown.value;
    if (!question || !open.value) return;
    open.value = false;
    question.resolve(confirmed);
  }

  function closed(): void {
    if (open.value) return;
    showNext();
  }

  // Nobody is left to answer: every question still pending is a "no".
  if (getCurrentScope()) {
    onScopeDispose(() => {
      shown.value?.resolve(false);
      waiting.splice(0).forEach(question => question.resolve(false));
      shown.value = null;
      open.value = false;
    });
  }

  const confirmer: Confirmer = reactive({
    confirm,
    answer,
    closed,
    open: computed(() => open.value),
    request: computed(() => shown.value?.options ?? null),
  });
  return confirmer;
}
