import { describe, expect, it, vi } from 'vitest';
import type { AgentBridge } from './bridge';
import { AGENT_CONNECTION_STABLE_MS, AGENT_HOST_NAME, AGENT_RECONNECT_MIN_MS } from './config';
import { createAgentPort, type NativePort } from './port';

function fakePort() {
  const messageListeners: Array<(m: unknown) => void> = [];
  const disconnectListeners: Array<() => void> = [];
  const port = {
    sent: [] as unknown[],
    disconnected: false,
    postMessage(message: unknown) { this.sent.push(message); },
    disconnect() { this.disconnected = true; },
    onMessage: { addListener: (l: (m: unknown) => void) => messageListeners.push(l) },
    onDisconnect: { addListener: (l: () => void) => disconnectListeners.push(l) },
    receive: (m: unknown) => messageListeners.forEach(l => l(m)),
    drop: () => disconnectListeners.forEach(l => l()),
  };
  return port;
}

type Outcome = Awaited<ReturnType<AgentBridge['handle']>>;

function setup(first: Outcome, ...rest: Outcome[]) {
  const outcomes = [first, ...rest];
  let clock = 0;
  let want = true;
  const ports: ReturnType<typeof fakePort>[] = [];
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const bridge = {
    openSession: vi.fn(() => 'c'.repeat(32)),
    closeSession: vi.fn(),
    handle: vi.fn(async () => (outcomes.length > 1 ? outcomes.shift()! : outcomes[0])),
    forget: vi.fn(),
  } as unknown as AgentBridge;
  const port = createAgentPort({
    bridge,
    shouldConnect: async () => want,
    connect: (host) => {
      expect(host).toBe(AGENT_HOST_NAME);
      const p = fakePort();
      ports.push(p);
      return p as unknown as NativePort;
    },
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimer: () => undefined,
    now: () => clock,
  });
  return { port, ports, timers, bridge, setWant: (value: boolean) => { want = value; }, advance: (ms: number) => { clock += ms; } };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe('agent native port', () => {
  it('opens with a hello and answers frames', async () => {
    const reply = { v: 1, p: 'x', s: 'y', n: 1, body: '{}', mac: 'z' };
    const { port, ports } = setup({ reply });
    await port.refresh();
    expect(port.connected()).toBe(true);
    expect(ports[0].sent).toEqual([{ v: 1, t: 'hello', s: 'c'.repeat(32) }]);
    ports[0].receive({ any: 'frame' });
    await flush();
    expect(ports[0].sent[1]).toEqual(reply);
  });

  it('closes on a refused frame and retries later with a new session', async () => {
    const { port, ports, timers, bridge } = setup({ close: 'BAD_MAC' });
    await port.refresh();
    ports[0].receive({});
    await flush();
    expect(ports[0].disconnected).toBe(true);
    expect(port.connected()).toBe(false);
    expect(timers.at(-1)?.ms).toBe(AGENT_RECONNECT_MIN_MS);
    timers.at(-1)?.fn();
    await flush();
    expect(ports).toHaveLength(2);
    expect(bridge.openSession).toHaveBeenCalledTimes(2);
  });

  it('backs off when the host keeps going away, and stays closed when the gates say so', async () => {
    const { port, ports, timers, setWant } = setup({ close: 'BAD_MAC' });
    await port.refresh();
    ports[0].drop();
    expect(timers.at(-1)?.ms).toBe(AGENT_RECONNECT_MIN_MS);
    timers.at(-1)?.fn();
    await flush();
    ports[1].drop();
    expect(timers.at(-1)?.ms).toBe(AGENT_RECONNECT_MIN_MS * 2);
    setWant(false);
    timers.at(-1)?.fn();
    await flush();
    expect(ports).toHaveLength(2);
    expect(port.connected()).toBe(false);
  });

  it('keeps backing off when a helper sends a good frame and then a bad one', async () => {
    const reply = { v: 1, p: 'x', s: 'y', n: 1, body: '{}', mac: 'z' };
    const { port, ports, timers } = setup({ reply }, { close: 'BAD_MAC' }, { reply }, { close: 'BAD_MAC' });
    await port.refresh();
    ports[0].receive({});
    await flush();
    ports[0].receive({});
    await flush();
    expect(timers.at(-1)?.ms).toBe(AGENT_RECONNECT_MIN_MS);
    timers.at(-1)?.fn();
    await flush();
    ports[1].receive({});
    await flush();
    ports[1].receive({});
    await flush();
    expect(timers.at(-1)?.ms).toBe(AGENT_RECONNECT_MIN_MS * 2);
  });

  it('resets the backoff once a connection has stayed up', async () => {
    const reply = { v: 1, p: 'x', s: 'y', n: 1, body: '{}', mac: 'z' };
    const { port, ports, timers, advance } = setup({ reply });
    await port.refresh();
    ports[0].drop();
    timers.at(-1)?.fn();
    await flush();
    ports[1].drop();
    timers.at(-1)?.fn();
    await flush();
    ports[2].receive({});
    await flush();
    advance(AGENT_CONNECTION_STABLE_MS);
    ports[2].receive({});
    await flush();
    ports[2].drop();
    expect(timers.at(-1)?.ms).toBe(AGENT_RECONNECT_MIN_MS);
  });

  it('does not open a second connection when refreshed twice', async () => {
    const { port, ports } = setup({ close: 'BAD_MAC' });
    await Promise.all([port.refresh(), port.refresh()]);
    expect(ports).toHaveLength(1);
  });
});
