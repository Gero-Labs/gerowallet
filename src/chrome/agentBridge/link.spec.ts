import { beforeEach, describe, expect, it } from 'vitest';
import { createActivityLog } from './activity';
import { createAgentBridge } from './bridge';
import { AGENT_HANDSHAKE_TIMEOUT_MS, AGENT_PING_INTERVAL_MS, AGENT_RECONNECT_MIN_MS, AGENT_RECONNECT_WAITING_MAX_MS } from './config';
import { createAgentLinks, type LinkSocket } from './link';
import { createPairingStore } from './pairings';
import { deriveMacKey, handshakeMac, parsePairingCode, sealFrame, verifyFrameMac } from './protocol';
import { countingRandom, memoryKv, WALLET } from './testKit';

class FakeSocket implements LinkSocket {
  sent: unknown[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {}
  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }
  close(): void {
    this.closed = true;
  }
  receive(message: unknown): void {
    this.onmessage?.({ data: typeof message === 'string' ? message : JSON.stringify(message) });
  }
}

const flush = () => new Promise<void>(resolve => setTimeout(resolve, 0));

describe('agent links', () => {
  let sockets: FakeSocket[];
  let timers: { fn: () => void; ms: number; live: boolean }[];
  let enabled: boolean;
  let pairings: ReturnType<typeof createPairingStore>;
  let links: ReturnType<typeof createAgentLinks>;
  let key: Uint8Array;
  let pairingId: string;
  let port: number;
  let wanted: number[];
  let ready: boolean;

  /** Runs the pending reconnect timer and says how long it was set for. */
  async function nextRetry(): Promise<number> {
    const timer = timers.filter(t => t.live).at(-1)!;
    timer.live = false;
    timer.fn();
    await flush();
    return timer.ms;
  }

  function fire(ms: number): void {
    for (const timer of timers.filter(t => t.live && t.ms === ms)) {
      timer.live = false;
      timer.fn();
    }
  }

  beforeEach(async () => {
    sockets = [];
    timers = [];
    wanted = [];
    enabled = true;
    ready = true;
    const kv = memoryKv();
    const random = countingRandom();
    const now = () => 1_000;
    pairings = createPairingStore(kv, { now, random });
    const bridge = createAgentBridge({
      pairings, activity: createActivityLog(kv, now), now, random,
      enabled: async () => enabled, wallet: () => null,
      lock: async () => true, openUnlock: async () => ({ closed: new Promise<void>(() => undefined) }),
    });
    const created = await pairings.create(WALLET);
    if (!created.ok) throw new Error('pairing');
    const parsed = parsePairingCode(created.code)!;
    pairingId = parsed.pairingId;
    port = parsed.port;
    key = deriveMacKey(parsed.secret, pairingId);
    links = createAgentLinks({
      bridge, pairings, enabled: async () => enabled, ready: () => ready, random, now,
      openSocket: (url) => {
        const socket = new FakeSocket(url);
        sockets.push(socket);
        return socket;
      },
      setTimer: (fn, ms) => {
        const timer = { fn, ms, live: true };
        timers.push(timer);
        return timer;
      },
      clearTimer: (handle) => { (handle as { live: boolean }).live = false; },
      onWanted: count => wanted.push(count),
    });
  });

  async function handshake(socket: FakeSocket, bv = '0.2.0') {
    const nonceB = 'ab'.repeat(32);
    socket.receive({ v: 1, t: 'challenge', p: pairingId, nonce: nonceB, bv });
    await flush();
    const hello = socket.sent[0] as { s: string; nonce: string; mac: string };
    expect(hello.mac).toBe(handshakeMac(key, 'w', pairingId, nonceB, hello.s, hello.nonce));
    socket.receive({ v: 1, t: 'ready', mac: handshakeMac(key, 'b', pairingId, nonceB, hello.s, hello.nonce) });
    await flush();
    return hello.s;
  }

  it('dials only 127.0.0.1 at the pairing port, and serves once both sides proved', async () => {
    await links.refresh();
    expect(sockets.map(s => s.url)).toEqual([`ws://127.0.0.1:${port}`]);
    const socket = sockets[0];
    const session = await handshake(socket);
    expect(links.connected()).toBe(true);
    socket.receive(sealFrame(key, 'a2w', pairingId, session, 1, { m: 'wallet_status' }));
    await flush();
    await flush();
    const reply = socket.sent[1] as Parameters<typeof verifyFrameMac>[2];
    expect(verifyFrameMac(key, 'w2a', reply)).toBe(true);
    expect(JSON.parse(reply.body)).toEqual({ ok: true, result: { wallet: null } });
  });

  it('serves nothing to a bridge that cannot prove the pairing', async () => {
    await links.refresh();
    const socket = sockets[0];
    socket.receive({ v: 1, t: 'challenge', p: pairingId, nonce: 'ab'.repeat(32), bv: '0.2.0' });
    await flush();
    socket.receive({ v: 1, t: 'ready', mac: 'f'.repeat(64) });
    await flush();
    expect(socket.closed).toBe(true);
    expect(links.connected()).toBe(false);
    expect(links.states()[pairingId]).toBe('refused');
  });

  it('closes on a frame before the handshake, a wrong pairing or a stalled handshake', async () => {
    await links.refresh();
    sockets[0].receive(sealFrame(key, 'a2w', pairingId, 'a'.repeat(32), 1, { m: 'wallet_status' }));
    await flush();
    expect(sockets[0].closed).toBe(true);
    expect(sockets[0].sent).toEqual([]);

    fire(AGENT_RECONNECT_MIN_MS);
    await flush();
    sockets[1].receive({ v: 1, t: 'challenge', p: 'ffffffff', nonce: 'ab'.repeat(32), bv: '0.2.0' });
    await flush();
    expect(sockets[1].closed).toBe(true);
    expect(sockets[1].sent).toEqual([]);

    fire(AGENT_RECONNECT_MIN_MS * 2);
    await flush();
    fire(AGENT_HANDSHAKE_TIMEOUT_MS);
    expect(sockets[2].closed).toBe(true);
  });

  it('tells an outdated bridge so and serves it nothing', async () => {
    await links.refresh();
    const socket = sockets[0];
    await handshake(socket, '0.1.0');
    expect(socket.sent[1]).toEqual({ v: 1, t: 'outdated', min: '0.2.0' });
    expect(socket.closed).toBe(true);
    expect(links.states()[pairingId]).toBe('outdated');
  });

  it('pings while connected and closes everything when switched off', async () => {
    await links.refresh();
    await handshake(sockets[0]);
    fire(AGENT_PING_INTERVAL_MS);
    expect(sockets[0].sent.at(-1)).toEqual({ v: 1, t: 'ping' });
    enabled = false;
    await links.refresh();
    expect(sockets[0].closed).toBe(true);
    expect(links.states()).toEqual({});
  });

  it('keeps looking often while nothing is listening', async () => {
    await links.refresh();
    const waits: number[] = [];
    for (let i = 0; i < 5; i++) {
      // The AI app is closed: the connection fails before it opens.
      sockets.at(-1)!.onerror?.();
      expect(links.states()[pairingId]).toBe('waiting');
      waits.push(await nextRetry());
    }
    expect(waits).toEqual([5_000, 10_000, AGENT_RECONNECT_WAITING_MAX_MS, AGENT_RECONNECT_WAITING_MAX_MS, AGENT_RECONNECT_WAITING_MAX_MS]);
    expect(sockets).toHaveLength(6);
  });

  it('looks again soon after a proven bridge went away', async () => {
    await links.refresh();
    sockets[0].onopen?.();
    await handshake(sockets[0]);
    sockets[0].onclose?.();
    expect(links.connected()).toBe(false);
    expect(await nextRetry()).toBe(AGENT_RECONNECT_MIN_MS);
    expect(sockets).toHaveLength(2);
  });

  it('backs off further from something at the port that is not the bridge', async () => {
    await links.refresh();
    const waits: number[] = [];
    for (let i = 0; i < 5; i++) {
      const socket = sockets.at(-1)!;
      socket.onopen?.();
      socket.receive({ hello: 'not a challenge' });
      await flush();
      expect(links.states()[pairingId]).toBe('refused');
      waits.push(await nextRetry());
    }
    expect(waits).toEqual([5_000, 10_000, 20_000, 40_000, 80_000]);

    // It accepts the connection and then closes it before any challenge: not "nothing listening".
    sockets.at(-1)!.onopen?.();
    sockets.at(-1)!.onclose?.();
    expect(await nextRetry()).toBe(160_000);
  });

  it('says how many pairings want a connection, and none when switched off', async () => {
    await links.refresh();
    expect(wanted).toEqual([1]);
    enabled = false;
    await links.refresh();
    expect(wanted).toEqual([1, 0]);
  });

  it('dials nothing, and decides nothing about the alarm, until the session is checked', async () => {
    ready = false;
    await links.refresh();
    expect(sockets).toHaveLength(0);
    // Not "nobody wants a connection": the alarm that would wake the worker must survive.
    expect(wanted).toEqual([]);
    ready = true;
    await links.refresh();
    expect(sockets).toHaveLength(1);
    expect(wanted).toEqual([1]);
  });

  it('closes its connections when the session stops being checked', async () => {
    await links.refresh();
    await handshake(sockets[0]);
    ready = false;
    await links.refresh();
    expect(sockets[0].closed).toBe(true);
    expect(links.states()).toEqual({});
  });

  it('drops a removed pairing\'s connection at once', async () => {
    await links.refresh();
    await handshake(sockets[0]);
    await pairings.remove(pairingId);
    await links.restart(pairingId);
    expect(sockets[0].closed).toBe(true);
    expect(sockets).toHaveLength(1);
  });
});
