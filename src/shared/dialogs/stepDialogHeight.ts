/**
 * The min-height that keeps a multi-step dialog one size from step to step: its tallest step's
 * height, capped by the window (the overlay keeps a 24px margin above and below the card).
 *
 * Pass it to BaseDialog's `min-height`. The card is a flex column whose content area takes the
 * free space, so the action row sits at the card's foot on every step and Back, Continue and
 * Sign stay where they were when a step is shorter, a note appears, or a password field opens.
 * Content taller than this still grows the dialog (up to the window, then its content scrolls).
 */
export function stepDialogMinHeight(tallestStepPx: number): string {
  return `min(${tallestStepPx}px, calc(100vh - 48px))`;
}
