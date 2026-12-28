/**
 * This worker start, as the requests that arrive during it see it.
 *
 * Chrome stops an idle MV3 worker and starts a new one for the next event. The new worker takes
 * requests as soon as its handlers are registered (workerEventGate.ts), while background.ts is
 * still reading the stored session and logging the open wallet in. Until then the wallet manager
 * holds no wallet, which looks exactly like "nobody is logged in".
 */

/** The longest anything waits for a worker start; after it a request goes on with what there is. */
export const WORKER_START_CAP_MS = 15_000;

const WALLET_POLL_MS = 50;

export interface WorkerStart {
  /** The stored session was dealt with: its wallet is logged in, or there is none (or it failed). */
  finish(): void;
  /** Resolves when the start is over, after `WORKER_START_CAP_MS` at the latest. */
  booted(): Promise<void>;
  /**
   * What a request must wait for before it may read "no wallet" as "logged out": null when there is
   * nothing to wait for, so the caller goes on in the same turn (`chrome.sidePanel.open()` needs the
   * user gesture, which does not survive a wait). Otherwise it resolves once `walletOpen()` holds or
   * the start is over: a wallet's first sync can hold the login long after the wallet is open.
   */
  pending(walletOpen: () => boolean): Promise<void> | null;
}

export function createWorkerStart(): WorkerStart {
  let over = false;
  let settle: () => void = () => {};
  const done = new Promise<void>((resolve) => { settle = resolve; });

  const booted = () => new Promise<void>((resolve) => {
    if (over) { resolve(); return; }
    const timer = setTimeout(resolve, WORKER_START_CAP_MS);
    void done.then(() => { clearTimeout(timer); resolve(); });
  });

  return {
    finish: () => { over = true; settle(); },
    booted,
    pending: (walletOpen) => {
      if (over || walletOpen()) return null;
      return new Promise<void>((resolve) => {
        const poll = setInterval(() => { if (walletOpen()) go(); }, WALLET_POLL_MS);
        const cap = setTimeout(() => go(), WORKER_START_CAP_MS);
        const go = () => { clearInterval(poll); clearTimeout(cap); resolve(); };
        void done.then(go);
      });
    },
  };
}
