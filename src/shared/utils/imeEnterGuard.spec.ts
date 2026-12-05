import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installImeEnterGuard, isImeKeyEvent } from './imeEnterGuard';

type KeyInit = { key?: string; code?: string; isComposing?: boolean; keyCode?: number; repeat?: boolean };

/** A key event as Chrome reports it. The fields are set directly, whatever the DOM library's constructor keeps. */
function key(type: 'keydown' | 'keyup', init: KeyInit = {}): KeyboardEvent {
  const event = new KeyboardEvent(type, { bubbles: true, cancelable: true });
  const fields = { key: 'Enter', code: 'Enter', isComposing: false, keyCode: 13, repeat: false, ...init };
  for (const [name, value] of Object.entries(fields)) Object.defineProperty(event, name, { value, configurable: true });
  return event;
}

describe('the input-method Enter guard', () => {
  let input: HTMLInputElement;
  let remove: () => void;
  const onKeyDown = vi.fn();
  const onKeyUp = vi.fn();

  beforeEach(() => {
    remove = installImeEnterGuard();
    input = document.createElement('input');
    document.body.append(input);
    // What `@keydown.enter` and `@keyup.enter` compile to: listeners on the field itself.
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') onKeyDown(); });
    input.addEventListener('keyup', (e) => { if (e.key === 'Enter') onKeyUp(); });
  });
  afterEach(() => {
    remove();
    input.remove();
    onKeyDown.mockClear();
    onKeyUp.mockClear();
  });

  it('lets a plain Enter through, down and up', () => {
    input.dispatchEvent(key('keydown'));
    input.dispatchEvent(key('keyup'));
    expect(onKeyDown).toHaveBeenCalledTimes(1);
    expect(onKeyUp).toHaveBeenCalledTimes(1);
  });

  it('hides the Enter that confirms a conversion on macOS: keydown is flagged, keyup is not', () => {
    input.dispatchEvent(key('keydown', { isComposing: true, keyCode: 229 }));
    input.dispatchEvent(new Event('compositionend', { bubbles: true }));
    input.dispatchEvent(key('keyup'));
    expect(onKeyDown).not.toHaveBeenCalled();
    expect(onKeyUp).not.toHaveBeenCalled();
  });

  it('hides it on Windows too, where the keydown is reported as Process', () => {
    input.dispatchEvent(key('keydown', { key: 'Process', isComposing: true, keyCode: 229 }));
    input.dispatchEvent(key('keyup'));
    expect(onKeyUp).not.toHaveBeenCalled();
  });

  it('goes by keyCode 229 where isComposing is not set', () => {
    input.dispatchEvent(key('keydown', { keyCode: 229 }));
    input.dispatchEvent(key('keyup'));
    expect(onKeyDown).not.toHaveBeenCalled();
    expect(onKeyUp).not.toHaveBeenCalled();
  });

  it('lets the next, deliberate Enter submit', () => {
    input.dispatchEvent(key('keydown', { isComposing: true, keyCode: 229 }));
    input.dispatchEvent(key('keyup'));
    input.dispatchEvent(key('keydown'));
    input.dispatchEvent(key('keyup'));
    expect(onKeyDown).toHaveBeenCalledTimes(1);
    expect(onKeyUp).toHaveBeenCalledTimes(1);
  });

  it('lets through an Enter the browser sends again once the text is committed', () => {
    // Korean: Enter ends the syllable and is then delivered as an ordinary Enter, a second
    // keydown that is no longer flagged. That one submits, once.
    input.dispatchEvent(key('keydown', { isComposing: true, keyCode: 229 }));
    input.dispatchEvent(new Event('compositionend', { bubbles: true }));
    input.dispatchEvent(key('keydown'));
    input.dispatchEvent(key('keyup'));
    expect(onKeyDown).toHaveBeenCalledTimes(1);
    expect(onKeyUp).toHaveBeenCalledTimes(1);
  });

  it('treats the repeats of a held confirming Enter as the same press', () => {
    input.dispatchEvent(key('keydown', { isComposing: true, keyCode: 229 }));
    input.dispatchEvent(key('keydown', { repeat: true }));
    input.dispatchEvent(key('keydown', { repeat: true }));
    input.dispatchEvent(key('keyup'));
    expect(onKeyDown).not.toHaveBeenCalled();
    expect(onKeyUp).not.toHaveBeenCalled();
  });

  it('still repeats a held plain Enter', () => {
    input.dispatchEvent(key('keydown'));
    input.dispatchEvent(key('keydown', { repeat: true }));
    input.dispatchEvent(key('keyup'));
    expect(onKeyDown).toHaveBeenCalledTimes(2);
    expect(onKeyUp).toHaveBeenCalledTimes(1);
  });

  it('covers the numeric keypad Enter', () => {
    input.dispatchEvent(key('keydown', { code: 'NumpadEnter', isComposing: true, keyCode: 229 }));
    input.dispatchEvent(key('keyup', { code: 'NumpadEnter' }));
    expect(onKeyUp).not.toHaveBeenCalled();
  });

  it('leaves every other key alone, composing or not', () => {
    const others = vi.fn();
    input.addEventListener('keydown', others);
    input.addEventListener('keyup', others);
    input.dispatchEvent(key('keydown', { key: 'a', code: 'KeyA', isComposing: true, keyCode: 229 }));
    input.dispatchEvent(key('keyup', { key: 'a', code: 'KeyA', keyCode: 65 }));
    input.dispatchEvent(key('keydown', { key: 'Escape', code: 'Escape', isComposing: true, keyCode: 229 }));
    expect(others).toHaveBeenCalledTimes(3);
  });

  it('forgets a confirmation whose key was released in another window', () => {
    input.dispatchEvent(key('keydown', { isComposing: true, keyCode: 229 }));
    window.dispatchEvent(new Event('blur'));
    input.dispatchEvent(key('keyup'));
    expect(onKeyUp).toHaveBeenCalledTimes(1);
  });

  it('never cancels the key: the input method still receives it', () => {
    const down = key('keydown', { isComposing: true, keyCode: 229 });
    const up = key('keyup');
    input.dispatchEvent(down);
    input.dispatchEvent(up);
    expect(down.defaultPrevented).toBe(false);
    expect(up.defaultPrevented).toBe(false);
  });

  it('stops guarding once removed', () => {
    remove();
    input.dispatchEvent(key('keydown', { isComposing: true, keyCode: 229 }));
    input.dispatchEvent(key('keyup'));
    expect(onKeyDown).toHaveBeenCalledTimes(1);
    expect(onKeyUp).toHaveBeenCalledTimes(1);
  });
});

describe('isImeKeyEvent', () => {
  it('reads either signal', () => {
    expect(isImeKeyEvent(key('keydown', { isComposing: true }))).toBe(true);
    expect(isImeKeyEvent(key('keydown', { keyCode: 229 }))).toBe(true);
    expect(isImeKeyEvent(key('keydown'))).toBe(false);
  });
});
