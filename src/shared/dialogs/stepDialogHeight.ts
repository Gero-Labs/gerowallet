/** The overlay's own margin above and below the card (Vuetify's v-overlay content, 24px each). */
const OVERLAY_MARGINS_PX = 48;

/**
 * One height for a multi-step dialog: its tallest step (measured in English, German and Spanish,
 * plus some room), capped by the window.
 *
 * Pass it to BaseDialog as both `min-height` and `height`, with the dialog's buttons in a
 * `v-card-actions` after its `v-card-text`. The card is a flex column: the content area takes the
 * room the actions leave, so the dialog never changes size between steps, and Back, Continue
 * and Sign stay in one place whatever note or error appears. Anything taller than this (a note
 * added later, a longer translation, more recipients) scrolls inside the content area, the
 * dialog's one scroll container.
 */
export function stepDialogHeight(tallestStepPx: number): string {
  if (!Number.isFinite(tallestStepPx) || tallestStepPx <= 0) throw new RangeError(`stepDialogHeight: ${tallestStepPx}`);
  return `min(${Math.round(tallestStepPx)}px, calc(100vh - ${OVERLAY_MARGINS_PX}px))`;
}
