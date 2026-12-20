/**
 * The worker's connections to the Gero bridges (one per pairing).
 *
 * The bridge is a small program an AI client runs on this computer; it listens on
 * `ws://127.0.0.1:<pairing port>` and the worker dials it (an extension cannot listen). A connection
 * is open only while the connector is enabled (flag and the person's switch) and the pairing lives.
 *
 * Each connection first runs the handshake of `protocol.ts`: the bridge challenges, the worker
 * proves the pairing key over the bridge's nonce, the bridge proves back over both nonces. Nothing
 * reaches `bridge.handle` before the bridge proved, so a process squatting the port is never served.
 * A connection that does not finish the handshake in time, or sends anything out of turn, is closed.
 *
 * While connected, the worker pings every 20 s: the bridge answers nothing, but an active WebSocket
 * keeps the MV3 worker alive. A closed connection is retried with backoff per pairing. Nothing
 * listening at the port is the normal state while the AI app is closed, so that is looked at again
 * often (5 s doubling to 20 s): the bridge makes an assistant's first question wait about 45 s for
 * this dial. A bridge that answered wrongly backs off further (to 5 min). A stopped worker keeps no
 * timer, so its alarm (`service.ts`, kept only while a pairing wants a connection) wakes it to dial.
 */
import {
  AGENT_CONNECTION_STABLE_MS,
  AGENT_HANDSHAKE_TIMEOUT_MS,
  AGENT_MAX_FRAME_CHARS,
  AGENT_PING_INTERVAL_MS,
  AGENT_PROTOCOL_VERSION,
  AGENT_RECONNECT_MAX_MS,
  AGENT_RECONNECT_MIN_MS,
  AGENT_RECONNECT_WAITING_MAX_MS,
  MIN_BRIDGE_VERSION,
} from './config';
import type { AgentBridge, AgentSession } from './bridge';
import type { PairingRecord, PairingStore } from './pairings';
import { compareVersions, fromHex, hello, readChallenge, readReady, toHex, verifyHandshakeMac } from './protocol';

/** The parts of the browser `WebSocket` the link uses. */
export interface LinkSocket {
  send(data: string): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
}

export interface AgentLinkDeps {
  bridge: AgentBridge;
  pairings: Pick<PairingStore, 'get'> & { records(): Promise<PairingRecord[]> };
  /** Flag mirror AND the person's switch. */
  enabled: () => Promise<boolean>;
  /**
   * Whether the worker's startup has checked the restored session. Until then nothing is dialled,
   * and nothing is decided about the alarm: a refresh then is no evidence that nobody wants a
   * connection. Absent: always.
   */
  ready?: () => boolean;
  openSocket: (url: string) => LinkSocket;
  random: (length: number) => Uint8Array;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  now?: () => number;
  log?: (message: string) => void;
  /** Told after each refresh how many pairings want a connection (0 when switched off). */
  onWanted?: (pairings: number) => void;
}

/** What Settings shows per pairing. */
export type LinkState = 'connecting' | 'connected' | 'waiting' | 'outdated' | 'refused';

type Phase = 'challenge' | 'proving' | 'ready';

interface Link {
  pairingId: string;
  socket: LinkSocket | null;
  /** Whether this socket's connection was established: false means nothing answered at the port. */
  opened: boolean;
  phase: Phase;
  conn: AgentSession | null;
  nonceB: string;
  nonceW: string;
  openedAt: number;
  delay: number;
  retry: unknown;
  deadline: unknown;
  ping: unknown;
  state: LinkState;
}

export function createAgentLinks(deps: AgentLinkDeps) {
  const links = new Map<string, Link>();
  const now = deps.now ?? (() => Date.now());
  // One refresh at a time: a switch flipped twice never opens two connections to one bridge.
  let chain: Promise<void> = Promise.resolve();

  function stopTimers(link: Link): void {
    for (const handle of [link.retry, link.deadline, link.ping]) {
      if (handle !== null) deps.clearTimer(handle);
    }
    link.retry = null;
    link.deadline = null;
    link.ping = null;
  }

  function closeSocket(link: Link): void {
    const socket = link.socket;
    link.socket = null;
    link.conn = null;
    if (link.deadline !== null) deps.clearTimer(link.deadline);
    if (link.ping !== null) deps.clearTimer(link.ping);
    link.deadline = null;
    link.ping = null;
    if (socket) {
      socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
      try {
        socket.close();
      } catch {
        // already closed
      }
    }
  }

  /**
   * `soon`: nothing is listening (the AI app is closed) or a proven bridge went away. That is no
   * fault of anyone's, so the next looks stay close together. Anything else at the port (it
   * answered wrongly, stalled, or is too old) is left alone for longer each time.
   */
  function retryLater(link: Link, state: LinkState = 'waiting', soon = false): void {
    closeSocket(link);
    link.state = state;
    if (link.retry !== null) deps.clearTimer(link.retry);
    const delay = soon ? Math.min(link.delay, AGENT_RECONNECT_WAITING_MAX_MS) : link.delay;
    link.retry = deps.setTimer(() => {
      link.retry = null;
      void refresh();
    }, delay);
    link.delay = Math.min(delay * 2, soon ? AGENT_RECONNECT_WAITING_MAX_MS : AGENT_RECONNECT_MAX_MS);
  }

  function send(link: Link, message: unknown): void {
    link.socket?.send(JSON.stringify(message));
  }

  async function onChallenge(link: Link, socket: LinkSocket, raw: unknown): Promise<void> {
    const challenge = readChallenge(raw);
    if (!challenge || challenge.p !== link.pairingId) {
      deps.log?.('agent bridge sent no valid challenge');
      retryLater(link, 'refused');
      return;
    }
    const pairing = await deps.pairings.get(link.pairingId);
    // The read can outlive the connection: never write this handshake onto a newer socket.
    if (link.socket !== socket) return;
    if (!pairing) {
      closeSocket(link);
      return;
    }
    const conn = deps.bridge.openSession(link.pairingId);
    link.conn = conn;
    link.nonceB = challenge.nonce;
    link.nonceW = toHex(deps.random(32));
    link.phase = 'proving';
    const key = fromHex(pairing.keyHex);
    try {
      send(link, hello(key, challenge, conn.id, link.nonceW));
    } finally {
      key.fill(0);
    }
    if (compareVersions(challenge.bv, MIN_BRIDGE_VERSION) < 0) link.state = 'outdated';
  }

  async function onReady(link: Link, socket: LinkSocket, raw: unknown): Promise<void> {
    const ready = readReady(raw);
    const pairing = await deps.pairings.get(link.pairingId);
    if (link.socket !== socket) return;
    if (!ready || !pairing || !link.conn) {
      deps.log?.('agent bridge did not prove the pairing');
      retryLater(link, 'refused');
      return;
    }
    const key = fromHex(pairing.keyHex);
    let proven = false;
    try {
      proven = verifyHandshakeMac(key, 'b', link.pairingId, link.nonceB, link.conn.id, link.nonceW, ready.mac);
    } finally {
      key.fill(0);
    }
    if (!proven) {
      deps.log?.('agent bridge did not prove the pairing');
      retryLater(link, 'refused');
      return;
    }
    if (link.deadline !== null) deps.clearTimer(link.deadline);
    link.deadline = null;
    if (link.state === 'outdated') {
      // Proven, but too old to serve: say so, then keep away for the longest backoff.
      send(link, { v: AGENT_PROTOCOL_VERSION, t: 'outdated', min: MIN_BRIDGE_VERSION });
      link.delay = AGENT_RECONNECT_MAX_MS;
      retryLater(link, 'outdated');
      return;
    }
    link.phase = 'ready';
    link.state = 'connected';
    const tick = () => {
      link.ping = deps.setTimer(() => {
        if (link.phase !== 'ready' || !link.socket) return;
        send(link, { v: AGENT_PROTOCOL_VERSION, t: 'ping' });
        tick();
      }, AGENT_PING_INTERVAL_MS);
    };
    tick();
  }

  async function onFrame(link: Link, raw: unknown): Promise<void> {
    const conn = link.conn;
    if (!conn) return;
    const outcome = await deps.bridge.handle(conn, raw);
    if (link.conn !== conn) return;
    if ('close' in outcome) {
      deps.log?.(`agent frame refused: ${outcome.close}`);
      retryLater(link, 'refused');
      return;
    }
    // A good answer resets the backoff only once the connection has stayed up a while, so a
    // bridge that sends one good frame and then a bad one still backs off.
    if (now() - link.openedAt >= AGENT_CONNECTION_STABLE_MS) link.delay = AGENT_RECONNECT_MIN_MS;
    send(link, outcome.reply);
  }

  // Messages of one connection are handled in order, one at a time.
  function receive(link: Link, socket: LinkSocket, data: unknown, queue: { chain: Promise<void> }): void {
    queue.chain = queue.chain.then(async () => {
      if (link.socket !== socket) return;
      if (typeof data !== 'string' || data.length > AGENT_MAX_FRAME_CHARS + 1024) {
        retryLater(link, 'refused');
        return;
      }
      let raw: unknown;
      try {
        raw = JSON.parse(data);
      } catch {
        retryLater(link, 'refused');
        return;
      }
      if (link.phase === 'challenge') await onChallenge(link, socket, raw);
      else if (link.phase === 'proving') await onReady(link, socket, raw);
      else await onFrame(link, raw);
    }).catch(() => {
      if (link.socket === socket) retryLater(link, 'refused');
    });
  }

  function open(link: Link, pairing: PairingRecord): void {
    let socket: LinkSocket;
    try {
      socket = deps.openSocket(`ws://127.0.0.1:${pairing.port}`);
    } catch {
      retryLater(link, 'waiting', true);
      return;
    }
    link.socket = socket;
    link.opened = false;
    link.phase = 'challenge';
    link.conn = null;
    link.openedAt = now();
    link.state = 'connecting';
    const queue = { chain: Promise.resolve() };
    link.deadline = deps.setTimer(() => {
      link.deadline = null;
      if (link.socket === socket && link.phase !== 'ready') retryLater(link, link.phase === 'challenge' ? 'waiting' : 'refused');
    }, AGENT_HANDSHAKE_TIMEOUT_MS);
    socket.onopen = () => {
      if (link.socket === socket) link.opened = true;
    };
    socket.onmessage = event => receive(link, socket, event.data, queue);
    // Never connected (no AI app running) or a proven bridge that left: look again soon. A
    // connection that opened and ended before the handshake did is something else at the port.
    const gone = () => {
      if (link.socket === socket) retryLater(link, 'waiting', !link.opened || link.phase === 'ready');
    };
    socket.onclose = gone;
    socket.onerror = gone;
  }

  function drop(pairingId: string): void {
    const link = links.get(pairingId);
    if (!link) return;
    stopTimers(link);
    closeSocket(link);
    links.delete(pairingId);
  }

  function refresh(): Promise<void> {
    chain = chain.then(async () => {
      if (deps.ready && !deps.ready()) {
        for (const id of [...links.keys()]) drop(id);
        return;
      }
      const want = await deps.enabled().catch(() => false);
      const records = want ? await deps.pairings.records().catch(() => []) : [];
      const live = new Set(records.map(record => record.id));
      for (const id of [...links.keys()]) {
        if (!live.has(id)) drop(id);
      }
      for (const record of records) {
        let link = links.get(record.id);
        if (!link) {
          link = {
            pairingId: record.id, socket: null, opened: false, phase: 'challenge', conn: null, nonceB: '', nonceW: '',
            openedAt: 0, delay: AGENT_RECONNECT_MIN_MS, retry: null, deadline: null, ping: null, state: 'waiting',
          };
          links.set(record.id, link);
        }
        if (!link.socket && link.retry === null) open(link, record);
      }
      deps.onWanted?.(records.length);
      // A failed refresh must not end every later one.
    }).catch(() => undefined);
    return chain;
  }

  return {
    /** Opens or closes connections to match the gates and the pairings. */
    refresh,
    /** Whether any bridge is connected and proven. */
    connected: () => [...links.values()].some(link => link.state === 'connected'),
    /** Connection state per pairing id, for Settings. */
    states: (): Record<string, LinkState> => Object.fromEntries([...links].map(([id, link]) => [id, link.state])),
    /** Closes a pairing's connection now, e.g. after it was removed, so its frames stop at once. */
    restart(pairingId?: string): Promise<void> {
      if (pairingId) drop(pairingId);
      else for (const id of [...links.keys()]) drop(id);
      return refresh();
    },
  };
}

export type AgentLinks = ReturnType<typeof createAgentLinks>;
