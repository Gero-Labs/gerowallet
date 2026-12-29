/**
 * What happens to a WalletConnect request after the user approved it. A Bitcoin approval may send
 * money, so nothing is finished for a request the dApp has already given up on: it would ask again,
 * and the user would pay twice.
 */
export interface WcRelease {
  /** The session is live and still names the same, open, unlocked wallet */
  authorized(): boolean;
  /** The dApp still waits for this request's answer */
  pending(): boolean;
  /** Turns the approval into the answer. The only step that may broadcast. */
  finish(approved: unknown): Promise<unknown>;
  succeed(answer: unknown): Promise<void>;
  fail(message: string): Promise<void>;
  /** The approval screen has closed by now, so what did not work is told in a notification */
  tellUser(key: string): void;
}

export async function releaseApproved(approved: unknown, release: WcRelease): Promise<void> {
  if (!release.authorized()) {
    await release.fail('Unauthorized: the session or active wallet changed during approval');
    return;
  }
  if (!release.pending()) {
    release.tellUser('walletConnect.requestExpired');
    return;
  }
  let answer: unknown;
  try {
    answer = await release.finish(approved);
  } catch (error) {
    console.error('WC: an approved request could not be completed:', error instanceof Error ? error.name : typeof error);
    release.tellUser('walletConnect.requestFailed');
    // OX Agent: [javascript-sensitive-data-protection] the dApp gets a fixed text, never the wallet's or a server's error
    await release.fail('The approved request could not be completed');
    return;
  }
  // Done, and maybe sent: from here it is never answered as refused, or the dApp would ask again
  try {
    await release.succeed(answer);
  } catch {
    await release.succeed(answer).catch(() => console.error('WC: the answer to an approved request could not be delivered'));
  }
}
