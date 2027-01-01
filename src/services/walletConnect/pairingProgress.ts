import { WC_ERROR, WcError } from './wcErrors';

export const WC_PROGRESS = 'wcPairingProgress';
export const PROPOSAL_WAIT_MS = 25_000;
export type PairingStage = 'reviewing' | 'connected' | 'rejected' | 'failed' | 'timeout';

export function pairingTopic(link: string): string | undefined {
  return /^wc:([\w-]{1,128})@2(?:\?|$)/.exec(link)?.[1];
}

type Notify = (stage: PairingStage) => void;

// Register before pair(): the relay can deliver a proposal before pair() resolves.
// Only the topic stays in memory. Wallet pages correlate updates by request ID.
export class PairingProgress {
  private waiting = new Map<string, { notify: Notify; timer: ReturnType<typeof setTimeout> }>();

  start(uri: string, notify: Notify): () => void {
    const topic = pairingTopic(uri);
    if (!topic) throw new WcError(WC_ERROR.PAIR_FAILED);
    if (this.waiting.has(topic)) throw new WcError(WC_ERROR.PAIR_USED);
    const timer = setTimeout(() => {
      this.waiting.delete(topic);
      notify('timeout');
    }, PROPOSAL_WAIT_MS);
    this.waiting.set(topic, { notify, timer });
    return () => {
      clearTimeout(timer);
      if (this.waiting.get(topic)?.timer === timer) this.waiting.delete(topic);
    };
  }

  take(topic: string): Notify | undefined {
    const attempt = this.waiting.get(topic);
    if (!attempt) return undefined;
    clearTimeout(attempt.timer);
    this.waiting.delete(topic);
    return attempt.notify;
  }
}

// An explicit refusal (including Escape and Reject all) and a wallet change
// are final. Only a panel that can't render the method needs another surface.
export async function requestProposalDecision(
  panel: (() => Promise<{ data?: unknown }>) | undefined,
  popup: () => Promise<boolean>,
): Promise<boolean> {
  if (!panel) return popup();
  try {
    const response = await panel();
    return (response.data as { approved?: boolean } | null)?.approved === true;
  } catch (error) {
    if (error instanceof Error && error.message === 'unsupported_method') return popup();
    return false;
  }
}
