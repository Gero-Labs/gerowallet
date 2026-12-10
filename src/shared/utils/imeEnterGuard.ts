/**
 * Enter that confirms an input-method conversion is not Enter for the form.
 *
 * Japanese, Chinese and Korean are typed through an input method (IME): the user
 * types sounds, the IME offers a conversion, and Enter accepts it. The page is
 * still told about that Enter, twice:
 *  - a `keydown` flagged `isComposing` (macOS reports `key: 'Enter'`, so
 *    `@keydown.enter` runs; Windows reports `key: 'Process'`), and
 *  - a `keyup` for Enter AFTER `compositionend`, with `isComposing: false`.
 *    Nothing on that event tells it apart from a deliberate Enter, so
 *    `@keyup.enter` runs on every platform.
 * Either way a search, a rename or a send fires on a half-typed word.
 *
 * The guard listens first (capture, on window) and takes that one key press away
 * from the page, by both of the ways an Enter reaches a form:
 *  - its handlers: both events are stopped before any of them sees it;
 *  - the browser itself, which submits the form a field is in when Enter is
 *    pressed. That is the default action of the keydown, so the keydown is
 *    cancelled.
 * Cancelling costs the IME nothing: it takes its keys before the page is told
 * about them, and the text it committed arrives through `input`.
 * A second, deliberate Enter passes untouched. One install covers every
 * `@keyup.enter` / `@keydown.enter` and every `<form>` in the page, so no handler
 * needs its own check.
 */

/** Chrome flags a key the IME consumed with `isComposing`; 229 is the older signal for the same thing. */
export function isImeKeyEvent(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

// `code` is the physical key: during a conversion Windows reports `key: 'Process'`.
const isEnter = (event: KeyboardEvent): boolean =>
  event.code === 'Enter' || event.code === 'NumpadEnter' || event.key === 'Enter';

type KeyTarget = Pick<Window, 'addEventListener' | 'removeEventListener'>;

/** Install once per page, before the app mounts. Returns the function that removes it. */
export function installImeEnterGuard(target: KeyTarget = window): () => void {
  // True from the keydown that confirmed a conversion until that key is released.
  let confirming = false;

  const onKeyDown = (event: KeyboardEvent): void => {
    if (!isEnter(event)) return;
    // The key is still held: its repeats belong to the same press as the confirmation.
    if (!event.repeat) confirming = isImeKeyEvent(event);
    if (!confirming) return;
    // Not only the handlers: the browser submits the form on an Enter keydown that
    // nobody cancelled. A repeat is an ordinary Enter by the time it arrives, so
    // without this a key held a moment too long submits what was only being typed.
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const onKeyUp = (event: KeyboardEvent): void => {
    if (!isEnter(event) || !confirming) return;
    confirming = false;
    event.stopImmediatePropagation();
  };
  // A key released in another window never reports here: do not hold its state against the next Enter.
  const onBlur = (): void => { confirming = false; };

  target.addEventListener('keydown', onKeyDown, true);
  target.addEventListener('keyup', onKeyUp, true);
  target.addEventListener('blur', onBlur);
  return () => {
    target.removeEventListener('keydown', onKeyDown, true);
    target.removeEventListener('keyup', onKeyUp, true);
    target.removeEventListener('blur', onBlur);
  };
}
