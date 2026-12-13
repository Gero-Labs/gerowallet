/**
 * The worker's side of the agent connector: checks each frame, runs the gates and answers.
 *
 * Order for every frame (anything that fails before the MAC is checked closes the connection,
 * because nobody we know sent it):
 *   1. shape, size and version (`readFrame`)
 *   2. this connection's session id
 *   3. a known pairing, its MAC, a sequence number above the last one seen in this session
 *   4. the body names a method
 * Then, answering with a code instead of closing:
 *   5. the flag and the person's switch
 *   6. `wallet_status` answers here; every other method needs a logged, unlocked Cardano wallet on
 *      a listed network that the pairing names, the pairing's scope for the method, and room in the
 *      pairing's rate window.
 *
 * Phase 1 has no method that builds, signs or submits anything, and nothing here reaches a signer.
 */
import { Blockchain } from '@/models/types';
import { AGENT_BRIDGE_NETWORKS, AGENT_READS_PER_MINUTE } from './config';
import type { ActivityLog } from './activity';
import { needsTouch, type PairingStore } from './pairings';
import {
  type AgentErrorCode,
  type AgentFrame,
  type AgentResponseBody,
  type FrameRejection,
  fromHex,
  readFrame,
  readRequestBody,
  sealFrame,
  toHex,
  verifyFrameMac,
} from './protocol';
import { type AgentWalletSnapshot, READ_TOOLS } from './reads';

/** The logged wallet as the bridge needs it. */
export interface AgentLoggedWallet {
  id: number;
  name: string;
  chain: string;
  network: string;
  accountIndex: number;
  isLocked: boolean;
  snapshot(): AgentWalletSnapshot;
}

export interface AgentBridgeDeps {
  pairings: PairingStore;
  activity: ActivityLog;
  now: () => number;
  random: (length: number) => Uint8Array;
  /** Flag mirror AND the person's switch. */
  enabled: () => Promise<boolean>;
  wallet: () => AgentLoggedWallet | null;
}

export type FrameOutcome =
  | { reply: AgentFrame }
  | { close: FrameRejection };

/** The methods the bridge answers, for the tripwire spec and the helper's tool list. */
export const AGENT_METHODS: readonly string[] = Object.freeze(['wallet_status', ...Object.keys(READ_TOOLS)]);

export function createAgentBridge(deps: AgentBridgeDeps) {
  let session: string | null = null;
  const lastSeq = new Map<string, number>();
  const windows = new Map<string, number[]>();

  function allowRead(pairingId: string): boolean {
    const now = deps.now();
    const recent = (windows.get(pairingId) ?? []).filter(at => now - at < 60_000);
    if (recent.length >= AGENT_READS_PER_MINUTE) {
      windows.set(pairingId, recent);
      return false;
    }
    recent.push(now);
    windows.set(pairingId, recent);
    return true;
  }

  async function answer(pairingId: string, method: string, args: unknown): Promise<AgentResponseBody> {
    const fail = (code: AgentErrorCode): AgentResponseBody => ({ ok: false, code });
    if (!(await deps.enabled())) return fail('NOT_ENABLED');
    const pairing = await deps.pairings.get(pairingId);
    if (!pairing) return fail('NOT_PAIRED');
    const wallet = deps.wallet();

    if (method === 'wallet_status') {
      // Needs no scope on purpose: it is how an assistant learns why the other reads refuse
      // (locked, another wallet, another network). It names the wallet only to a pairing allowed
      // to read it, and counts against the same rate window as every read.
      if (!allowRead(pairingId)) return fail('RATE_LIMITED');
      if (!wallet) return { ok: true, result: { wallet: null } };
      const allowed = pairing.walletIds.includes(wallet.id);
      // A wallet the pairing may not read is named by nothing but its existence.
      return {
        ok: true,
        result: allowed
          ? { wallet: { allowed: true, locked: wallet.isLocked, name: wallet.name.slice(0, 64), chain: wallet.chain, network: wallet.network, account: wallet.accountIndex } }
          : { wallet: { allowed: false, locked: wallet.isLocked } },
      };
    }

    const tool = Object.prototype.hasOwnProperty.call(READ_TOOLS, method) ? READ_TOOLS[method] : undefined;
    if (!tool) return fail('UNKNOWN_METHOD');
    if (!wallet) return fail('NO_WALLET');
    if (!pairing.walletIds.includes(wallet.id)) return fail('WALLET_NOT_ALLOWED');
    if (wallet.isLocked) return fail('LOCKED');
    if (wallet.chain !== Blockchain.CARDANO) return fail('CHAIN_NOT_SUPPORTED');
    if (!AGENT_BRIDGE_NETWORKS.includes(wallet.network)) return fail('NETWORK_NOT_ALLOWED');
    if (!pairing.scopes[tool.scope]) return fail('SCOPE_DENIED');
    if (!allowRead(pairingId)) return fail('RATE_LIMITED');
    return tool.run(wallet.snapshot(), args);
  }

  return {
    /** A new connection: forget the previous session and its sequence numbers. */
    openSession(): string {
      session = toHex(deps.random(16));
      lastSeq.clear();
      return session;
    },

    closeSession(): void {
      session = null;
      lastSeq.clear();
    },

    async handle(raw: unknown): Promise<FrameOutcome> {
      const read = readFrame(raw);
      if ('reason' in read) return { close: read.reason };
      const frame = read.frame;
      if (!session || frame.s !== session) return { close: 'SESSION' };
      const pairing = await deps.pairings.get(frame.p);
      if (!pairing) return { close: 'UNKNOWN_PAIRING' };
      const key = fromHex(pairing.keyHex);
      try {
        if (!verifyFrameMac(key, 'a2w', frame)) return { close: 'BAD_MAC' };
        if (frame.n <= (lastSeq.get(frame.p) ?? 0)) return { close: 'REPLAY' };
        lastSeq.set(frame.p, frame.n);
        if (needsTouch(pairing, deps.now())) await deps.pairings.markUsed(frame.p);

        const body = readRequestBody(frame.body);
        let response: AgentResponseBody;
        if (!body) {
          response = { ok: false, code: 'BAD_REQUEST' };
        } else {
          try {
            response = await answer(frame.p, body.m, body.a);
          } catch {
            response = { ok: false, code: 'INTERNAL' };
          }
        }
        // Logging never decides the answer.
        await deps.activity.record(frame.p, body?.m ?? '?', 'code' in response ? response.code : 'ok').catch(() => undefined);
        return { reply: sealFrame(key, 'w2a', frame.p, frame.s, frame.n, response) };
      } finally {
        key.fill(0);
      }
    },

    /** Drops what the bridge remembers about a removed pairing. */
    forget(pairingId: string): void {
      lastSeq.delete(pairingId);
      windows.delete(pairingId);
    },
  };
}

export type AgentBridge = ReturnType<typeof createAgentBridge>;
