/**
 * The native messaging connection to `gero-agent host`.
 *
 * Open only while the connector is enabled (flag, switch, a live pairing) and the optional
 * `nativeMessaging` permission is granted, the same permission Gero Prover asks for. A dropped
 * connection is retried with backoff (5 s doubling to 5 min) while it should be open. A frame the
 * bridge refuses closes the connection; Chrome then ends the helper process, and the next attempt
 * starts a new session.
 */
import { AGENT_CONNECTION_STABLE_MS, AGENT_HOST_NAME, AGENT_RECONNECT_MAX_MS, AGENT_RECONNECT_MIN_MS } from './config';
import type { AgentBridge } from './bridge';
import { hello } from './protocol';

export interface NativePort {
  postMessage(message: unknown): void;
  disconnect(): void;
  onMessage: { addListener(listener: (message: unknown) => void): void };
  onDisconnect: { addListener(listener: () => void): void };
}

export interface AgentPortDeps {
  bridge: AgentBridge;
  /** Everything that must hold for the connection to be open. */
  shouldConnect: () => Promise<boolean>;
  connect: (host: string) => NativePort;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  now?: () => number;
  log?: (message: string) => void;
}

export function createAgentPort(deps: AgentPortDeps) {
  let port: NativePort | null = null;
  let timer: unknown = null;
  let delay = AGENT_RECONNECT_MIN_MS;
  let openedAt = 0;
  const now = deps.now ?? (() => Date.now());
  // One refresh at a time: a switch flipped twice never opens two connections.
  let chain: Promise<void> = Promise.resolve();

  function cancelRetry(): void {
    if (timer !== null) deps.clearTimer(timer);
    timer = null;
  }

  function retryLater(): void {
    cancelRetry();
    timer = deps.setTimer(() => {
      timer = null;
      void refresh();
    }, delay);
    delay = Math.min(delay * 2, AGENT_RECONNECT_MAX_MS);
  }

  function close(): void {
    const current = port;
    port = null;
    deps.bridge.closeSession();
    if (current) {
      try {
        current.disconnect();
      } catch {
        // already gone
      }
    }
  }

  function open(): void {
    let opened: NativePort;
    try {
      opened = deps.connect(AGENT_HOST_NAME);
    } catch {
      deps.log?.('agent host could not be started');
      retryLater();
      return;
    }
    port = opened;
    openedAt = now();
    const session = deps.bridge.openSession();
    opened.onDisconnect.addListener(() => {
      if (port !== opened) return;
      port = null;
      deps.bridge.closeSession();
      retryLater();
    });
    opened.onMessage.addListener((message) => {
      if (port !== opened) return;
      void deps.bridge.handle(message).then((outcome) => {
        if (port !== opened) return;
        if ('close' in outcome) {
          deps.log?.(`agent frame refused: ${outcome.close}`);
          close();
          retryLater();
          return;
        }
        // A good answer resets the backoff only once the connection has stayed up a while, so a
        // helper that sends one good frame and then a bad one still backs off.
        if (now() - openedAt >= AGENT_CONNECTION_STABLE_MS) delay = AGENT_RECONNECT_MIN_MS;
        opened.postMessage(outcome.reply);
      }).catch(() => {
        if (port === opened) {
          close();
          retryLater();
        }
      });
    });
    opened.postMessage(hello(session));
  }

  function refresh(): Promise<void> {
    chain = chain.then(async () => {
      const want = await deps.shouldConnect().catch(() => false);
      if (!want) {
        cancelRetry();
        delay = AGENT_RECONNECT_MIN_MS;
        close();
        return;
      }
      if (!port) {
        cancelRetry();
        open();
      }
    });
    return chain;
  }

  return {
    /** Opens or closes the connection to match the current gates. */
    refresh,
    connected: () => port !== null,
    /** Closes now, e.g. after a pairing was removed, so its frames stop at once. */
    restart(): Promise<void> {
      close();
      return refresh();
    },
  };
}

export type AgentPort = ReturnType<typeof createAgentPort>;
