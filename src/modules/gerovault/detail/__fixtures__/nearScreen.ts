import { vi } from 'vitest';

/**
 * happy-dom's IntersectionObserver never calls back, so a card that reads its drill once it comes
 * near the screen (`useCardDrill`) would never read. This one says every observed element is on
 * screen at once, as a browser does for cards in view. Undo with `vi.unstubAllGlobals()`.
 */
export function stubEverythingOnScreen(): void {
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private readonly callback: IntersectionObserverCallback) {}
    observe(target: Element): void {
      this.callback([{ isIntersecting: true, target } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
    }
    disconnect(): void {}
    unobserve(): void {}
    takeRecords(): IntersectionObserverEntry[] {
      return [];
    }
  });
}
