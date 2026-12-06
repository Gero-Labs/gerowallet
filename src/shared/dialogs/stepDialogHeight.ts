/** The overlay's own margin above and below the card (Vuetify's v-overlay content, 24px each). */
const OVERLAY_MARGINS_PX = 48;

/**
 * One height for a multi-step dialog: its tallest step (measured in English, German and Spanish,
 * plus some room), capped by the window.
 *
 * Pass it to BaseDialog as both `min-height` and `height`, with the dialog's buttons in a
 * `v-card-actions` after its `v-card-text`. The card is a flex column: the content area takes the
 * room the actions leave, so the dialog keeps one size from step to step, and anything taller
 * (a note added later, a longer translation, more recipients) scrolls inside the content area,
 * the dialog's one scroll container, while Back, Continue and Sign stay put.
 *
 * Only the content area gives way. Keep what the action row holds short (the buttons, a password
 * field, one note about the button under it) and put anything long, such as a progress panel,
 * in the content area: an action row taller than the room left, or a window too short for the
 * header and the action row alone, makes the whole card scroll again.
 */
export function stepDialogHeight(tallestStepPx: number): string {
  if (!Number.isFinite(tallestStepPx) || tallestStepPx <= 0) throw new RangeError(`stepDialogHeight: ${tallestStepPx}`);
  return `min(${Math.round(tallestStepPx)}px, calc(100vh - ${OVERLAY_MARGINS_PX}px))`;
}
