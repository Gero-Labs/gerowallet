/**
 * Bounds the CIP-30 `enable()` connect prompt per tab and requesting site
 * (background.ts `METHOD.enable`).
 *
 * - Repeated `enable()` calls while a prompt is up join it, so the user sees one
 *   prompt and every call gets the same answer.
 * - Once the user declines, further `enable()` calls from that page are refused
 *   without a prompt, until the tab loads a new document (a navigation or a
 *   reload) or closes. Without this a dApp that retries `enable()` after a
 *   refusal reopens the prompt every time the user clicks Decline.
 */
export class CardanoEnableGate<T> {
  private readonly inFlight = new Map<string, Promise<T>>();
  private readonly declinedKeys = new Set<string>();

  private static key(tabId: number, origin: string): string {
    return `${tabId}|${origin}`;
  }

  /** The answer of this tab and site's open prompt, starting one with `prompt` when there is none. */
  join(tabId: number, origin: string, prompt: () => Promise<T>): Promise<T> {
    const key = CardanoEnableGate.key(tabId, origin);
    const existing = this.inFlight.get(key);
    if (existing) return existing;
    const pending: Promise<T> = prompt().finally(() => {
      if (this.inFlight.get(key) === pending) this.inFlight.delete(key);
    });
    this.inFlight.set(key, pending);
    return pending;
  }

  /** True when the user already declined this site's connect prompt on this page. */
  declined(tabId: number | undefined, origin: string): boolean {
    return typeof tabId === 'number' && this.declinedKeys.has(CardanoEnableGate.key(tabId, origin));
  }

  /** Remembers the user's Decline for this tab and site. */
  recordDecline(tabId: number | undefined, origin: string): void {
    if (typeof tabId !== 'number') return;
    this.declinedKeys.add(CardanoEnableGate.key(tabId, origin));
  }

  /** Forgets a tab (it closed or loaded a new document): its next `enable()` prompts again. */
  forgetTab(tabId: number): void {
    const prefix = `${tabId}|`;
    for (const key of this.inFlight.keys()) if (key.startsWith(prefix)) this.inFlight.delete(key);
    for (const key of this.declinedKeys) if (key.startsWith(prefix)) this.declinedKeys.delete(key);
  }
}
