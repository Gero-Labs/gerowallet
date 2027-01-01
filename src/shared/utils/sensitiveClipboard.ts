/** How long a copied secret (2FA backup codes, a recovery phrase) may stay on the clipboard. */
export const SENSITIVE_CLIPBOARD_CLEAR_MS = 60_000;

/**
 * Copy a secret to the clipboard and clear it again after `clearAfterMs`, but
 * only if the clipboard still holds that secret: anything the user copied in
 * the meantime is left alone. Reading the clipboard back uses the extension's
 * `clipboardRead` permission; it needs a focused page, so if the user
 * is elsewhere by then the clear runs when they come back. If the page has
 * closed, it is skipped.
 */
export async function copySensitiveText(text: string, clearAfterMs = SENSITIVE_CLIPBOARD_CLEAR_MS): Promise<void> {
  await navigator.clipboard.writeText(text);
  setTimeout(() => { void clearIfUnchanged(text); }, clearAfterMs);
}

async function clearIfUnchanged(text: string, retryOnFocus = true): Promise<void> {
  try {
    if ((await navigator.clipboard.readText()) === text) await navigator.clipboard.writeText('');
  } catch {
    // Unfocused, usually because the user is pasting it somewhere: once more when they return.
    if (retryOnFocus) window.addEventListener('focus', () => { void clearIfUnchanged(text, false); }, { once: true });
  }
}
