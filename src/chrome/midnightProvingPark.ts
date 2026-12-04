/**
 * "Proof server needed": park a dApp proof whose server does not answer.
 *
 * On Gero Cloud a dApp proof falls back to the network's default local URL
 * (see resolveDappProvingTarget); when nothing listens there the user only
 * ever saw the dApp's own "deposit failed". This module keeps the proof
 * waiting, asks the panel (retry / cancel), and re-runs the same op when
 * the user has started a server. One prompt per site: concurrent circuits
 * of one transaction share it and retry together.
 *
 * The target is resolved again before every attempt, so a retry follows what
 * the user changed meanwhile (a server started, another proof-server choice).
 * A browser target (midnightDeviceProver.ts) has no server to health-check;
 * it is parked only when the browser prover timed out or stopped.
 *
 * Chrome-free: the health check, the panel prompt and the clock are injected.
 */

import type { DappProvingTarget } from '@/chains/midnight/midnightProvingTarget';

/** How long a proof may wait for a server, from its first failure. A Docker image pull takes minutes. */
export const DAPP_PROVING_PARK_MS = 600_000;

export type ParkAnswer = 'retry' | 'cancel';

export interface ProvingParkPayload {
  website: string;
  /** The server that did not answer; empty for a browser target, whose prompt names no URL. */
  url: string;
  source: DappProvingTarget['source'];
  /** The prover client's own error text or the failed health URL. Never a payload. */
  detail: string;
  attempt: number;
}

export interface ProvingParkContext {
  origin: string;
  tabId: number;
  /** Where the next attempt proves; called before every attempt. */
  resolveTarget: () => Promise<DappProvingTarget>;
}

export interface ParkDeps {
  preflight(target: DappProvingTarget): Promise<boolean>;
  prompt(ctx: ProvingParkContext, payload: ProvingParkPayload): Promise<ParkAnswer>;
  isUnreachable(error: unknown): boolean;
  /**
   * Whether the site still has access (the proving gate's own question). A
   * site that lost it is never prompted again and never retried: a job of it
   * still running, or one whose staged row the release deleted, may fail after
   * `cancelOrigin` and would otherwise open a new prompt.
   */
  allowed(origin: string): boolean;
  now(): number;
}

/** The site lost access (disconnected, wallet locked or switched) while its proof was failing or waiting. */
export class ProvingParkRevoked extends Error {
  constructor() {
    super('the site disconnected');
    this.name = 'ProvingParkRevoked';
  }
}

/** The user cancelled, the wait expired, or the tab closed. `message` is the last failure detail. */
export class ProvingParkCancelled extends Error {
  constructor(detail: string) {
    super(detail);
    this.name = 'ProvingParkCancelled';
  }
}

interface OpenPrompt {
  promise: Promise<ParkAnswer>;
  cancel: () => void;
  tabId: number;
}

export class ProvingPark {
  private readonly prompts = new Map<string, OpenPrompt>();

  constructor(private readonly deps: ParkDeps) {}

  async run<T>(ctx: ProvingParkContext, op: (target: DappProvingTarget) => Promise<T>): Promise<T> {
    let attempt = 0;
    let firstFailureAt: number | undefined;
    for (;;) {
      const target = await ctx.resolveTarget();
      let detail: string;
      // The browser prover has no server to ask; its failures come from the op.
      if (target.source !== 'browser' && !(await this.deps.preflight(target))) {
        detail = `no answer from ${target.url}/health`;
      } else {
        try {
          return await op(target);
        } catch (error) {
          if (!this.deps.isUnreachable(error)) throw error;
          detail = error instanceof Error ? error.message : String(error);
        }
      }
      attempt += 1;
      firstFailureAt ??= this.deps.now();
      if (this.deps.now() - firstFailureAt > DAPP_PROVING_PARK_MS) throw new ProvingParkCancelled(detail);
      // OX Agent: [javascript-authorization-security] A site that lost access is never prompted for nor retried
      if (!this.deps.allowed(ctx.origin)) throw new ProvingParkRevoked();
      const answer = await this.ask(ctx, { website: ctx.origin, url: target.url, source: target.source, detail, attempt });
      // Checked again after the answer: access may have gone while the prompt was up (cancelOrigin answers cancel).
      if (!this.deps.allowed(ctx.origin)) throw new ProvingParkRevoked();
      if (answer === 'cancel') throw new ProvingParkCancelled(detail);
    }
  }

  /** Cancel whatever prompt is parked for a closed tab. */
  cancelTab(tabId: number): void {
    for (const [origin, open] of [...this.prompts]) {
      if (open.tabId !== tabId) continue;
      this.prompts.delete(origin);
      open.cancel();
    }
  }

  /** Cancel the prompt parked for a site that lost access (disconnected, wallet locked or switched). */
  cancelOrigin(origin: string): void {
    const open = this.prompts.get(origin);
    if (!open) return;
    this.prompts.delete(origin);
    open.cancel();
  }

  /** Sites with a prompt parked. */
  origins(): string[] {
    return [...this.prompts.keys()];
  }

  private ask(ctx: ProvingParkContext, payload: ProvingParkPayload): Promise<ParkAnswer> {
    const existing = this.prompts.get(ctx.origin);
    if (existing) return existing.promise;
    let cancel: () => void = () => undefined;
    const cancelled = new Promise<ParkAnswer>((resolve) => { cancel = () => resolve('cancel'); });
    const answered = this.deps.prompt(ctx, payload).catch((): ParkAnswer => 'cancel');
    const open: OpenPrompt = { promise: Promise.race([answered, cancelled]), cancel, tabId: ctx.tabId };
    open.promise = open.promise.finally(() => {
      if (this.prompts.get(ctx.origin) === open) this.prompts.delete(ctx.origin);
    });
    this.prompts.set(ctx.origin, open);
    return open.promise;
  }
}
