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
 *   6. `wallet_status` answers here, and names the wallet only when every later check would pass.
 *      Every other method needs a logged Cardano wallet on a listed network that the pairing names
 *      (`lock_wallet` and `request_unlock` included: the build's network list covers what an
 *      assistant may do, not only what it may read), the pairing's scope for the method, and room
 *      in the pairing's rate window. A read also needs the wallet unlocked.
 *
 * Nothing here reaches a signer. `lock_wallet` locks as the lock button does; `request_unlock`
 * only opens Gero's login window, and the person unlocks there. `propose_send` and
 * `get_proposal_status` (phase 2, `proposals.ts`) ask the wallet to prepare one payment and read
 * what became of it: the bridge is given those two functions and nothing else, and the signing
 * and the submitting are reached only by the owner's own approval from a Gero page. Nothing here touches the auto-lock activity time, so assistant requests
 * never hold off auto-lock (`autoLockTripwire.spec.ts`).
 */
import networks from '@/utils/networks';
import { AGENT_MAX_FRAME_CHARS, AGENT_READS_PER_MINUTE, AGENT_UNLOCK_COOLDOWN_MS, AGENT_UNLOCK_PROMPT_MS } from './config';
import type { ActivityLog } from './activity';
import { namesWallet, needsTouch, type PairingRecord, type PairingStore, type WalletRef } from './pairings';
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
  /** Its identity digest (`walletBindingOf`): a pairing names a wallet by id and by this. */
  key: string;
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
  research?: (walletId: number, method: string, args: unknown) => Promise<AgentResponseBody>;
  /**
   * Proposals: what an assistant may ask of them, and no more. Absent in a build without them.
   * `cancelPairing` ends what a pairing asked for when it turns out to have lost the right to ask.
   */
  proposals?: {
    propose: (pairing: { id: string; phone: boolean; balance: boolean }, wallet: WalletRef, args: unknown) => Promise<AgentResponseBody>;
    status: (pairing: { id: string }, wallet: WalletRef, args: unknown) => Promise<AgentResponseBody>;
    cancelPairing: (pairingId: string) => Promise<void>;
  };
  /**
   * Locks this wallet the way the lock button does, if it is still the logged one. False: another
   * wallet (or none) was open by the time the lock would have been set, and nothing was locked.
   */
  lock: (walletId: number) => Promise<boolean>;
  /**
   * Opens Gero's own login window for this pairing's request. `closed` settles when the person
   * closes it. The assistant puts no text in it.
   */
  openUnlock: (pairingId: string) => Promise<{ closed: Promise<void> }>;
}

interface UnlockPrompt {
  pairingId: string;
  /** The wallet the prompt is for: the pairing's ids and identity. */
  wallet: Pick<PairingRecord, 'walletIds' | 'walletKey'>;
  startedAt: number;
}

function noArgs(args: unknown): boolean {
  return args === undefined || (!!args && typeof args === 'object' && !Array.isArray(args) && Object.keys(args).length === 0);
}

/**
 * Why the connector does not serve a wallet's chain or network, or null when it does. The one
 * rule behind making a pairing (settings.ts) and every method here.
 */
export function unservedReason(wallet: { chain: string; network: string }): 'CHAIN_NOT_SUPPORTED' | 'NETWORK_NOT_ALLOWED' | null {
  // Asked of the wallet's network registry: no chain or network is named here.
  if (networks.resolveAgentAccessSupport(wallet.chain, wallet.network)) return null;
  return networks.resolveAgentAccessChain(wallet.chain) ? 'NETWORK_NOT_ALLOWED' : 'CHAIN_NOT_SUPPORTED';
}

/** One verified bridge connection: the pairing it proved and its own sequence numbers. */
export interface AgentSession {
  readonly id: string;
  readonly pairingId: string;
  lastSeq: number;
}

export type FrameOutcome =
  | { reply: AgentFrame }
  | { close: FrameRejection };

/** The methods the bridge answers, for the tripwire spec and the helper's tool list. */
const RESEARCH = { find_market_assets: 'trading', compare_swap_quotes: 'trading', get_x402_status: 'x402' } as const;
const PROPOSALS: readonly string[] = ['propose_send', 'get_proposal_status'];
export const AGENT_METHODS: readonly string[] = Object.freeze(['wallet_status', 'lock_wallet', 'request_unlock', ...Object.keys(READ_TOOLS), ...Object.keys(RESEARCH), ...PROPOSALS]);

export function createAgentBridge(deps: AgentBridgeDeps) {
  const windows = new Map<string, number[]>();
  // One unlock prompt at a time, whichever pairing asked; a declined one starts that pairing's cooldown.
  let prompt: UnlockPrompt | null = null;
  // In worker memory only: a worker restart forgets them, which at worst lets one more prompt open.
  const declinedAt = new Map<string, number>();
  // When each pairing last locked the wallet itself: it may not ask to unlock again until the
  // cooldown has passed, so lock_wallet + request_unlock cannot keep reopening the login window.
  // On purpose this holds even if the person unlocks on their own in between.
  const lockedAt = new Map<string, number>();

  function unlockedFor(paired: Pick<PairingRecord, 'walletIds' | 'walletKey'>): boolean {
    const wallet = deps.wallet();
    return !!wallet && !wallet.isLocked && namesWallet(paired, wallet);
  }

  /** Ends a prompt that was answered (the wallet is open) or left unanswered too long (declined). */
  function settlePrompt(): void {
    if (!prompt) return;
    if (unlockedFor(prompt.wallet)) {
      prompt = null;
    } else if (deps.now() - prompt.startedAt >= AGENT_UNLOCK_PROMPT_MS) {
      declinedAt.set(prompt.pairingId, prompt.startedAt + AGENT_UNLOCK_PROMPT_MS);
      prompt = null;
    }
  }

  async function requestUnlock(pairingId: string, paired: Pick<PairingRecord, 'walletIds' | 'walletKey'>): Promise<AgentResponseBody> {
    settlePrompt();
    const now = deps.now();
    const declined = declinedAt.get(pairingId);
    const locked = lockedAt.get(pairingId);
    if ((declined !== undefined && now - declined < AGENT_UNLOCK_COOLDOWN_MS)
      || (locked !== undefined && now - locked < AGENT_UNLOCK_COOLDOWN_MS)) {
      return { ok: false, code: 'UNLOCK_COOLDOWN' };
    }
    if (prompt) {
      return prompt.pairingId === pairingId
        ? { ok: true, result: { status: 'prompted' } }
        : { ok: false, code: 'UNLOCK_PENDING' };
    }
    // The one prompt is taken before the window is asked for: opening takes a moment, and a second
    // pairing asking meanwhile would otherwise open a second login window.
    const mine: UnlockPrompt = { pairingId, wallet: { walletIds: [...paired.walletIds], walletKey: paired.walletKey }, startedAt: now };
    prompt = mine;
    let opened: { closed: Promise<void> };
    try {
      opened = await deps.openUnlock(pairingId);
    } catch (error) {
      if (prompt === mine) prompt = null;
      throw error;
    }
    void opened.closed.then(() => {
      if (prompt !== mine) return;
      // Closed with the wallet still shut: the person said no.
      if (!unlockedFor(mine.wallet)) declinedAt.set(pairingId, deps.now());
      prompt = null;
    }, () => undefined);
    return { ok: true, result: { status: 'prompted', expiresInSeconds: AGENT_UNLOCK_PROMPT_MS / 1000 } };
  }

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
      // A wallet the pairing may not read is named by nothing but its existence and the reason:
      // another wallet than the pairing's, or a chain or network this build does not serve.
      const reason = namesWallet(pairing, wallet) ? unservedReason(wallet) : 'WALLET_NOT_ALLOWED';
      return {
        ok: true,
        result: reason
          ? { wallet: { allowed: false, locked: wallet.isLocked, reason } }
          : { wallet: { allowed: true, locked: wallet.isLocked, name: wallet.name.slice(0, 64), chain: wallet.chain, network: wallet.network, account: wallet.accountIndex } },
      };
    }

    if (method === 'lock_wallet') {
      // Needs no scope: it can only take access away. Only the wallet this pairing may read.
      if (!noArgs(args)) return fail('BAD_REQUEST');
      if (!allowRead(pairingId)) return fail('RATE_LIMITED');
      if (!wallet) return { ok: true, result: { status: 'no_wallet' } };
      if (!namesWallet(pairing, wallet)) return fail('WALLET_NOT_ALLOWED');
      const unserved = unservedReason(wallet);
      if (unserved) return fail(unserved);
      if (wallet.isLocked) return { ok: true, result: { status: 'already_locked' } };
      // The checks above are for this wallet, and locking takes a moment: the lock is asked for
      // this wallet by id, never for "whatever is open" once it lands.
      if (!(await deps.lock(wallet.id))) {
        // The person switched wallets or logged out meanwhile. Nothing was locked.
        return deps.wallet() ? fail('WALLET_NOT_ALLOWED') : { ok: true, result: { status: 'no_wallet' } };
      }
      lockedAt.set(pairingId, deps.now());
      return { ok: true, result: { status: 'locked' } };
    }

    if (method === 'request_unlock') {
      // Opens Gero's login window; the person unlocks there or not. The assistant then reads
      // wallet_status. Never another wallet than this pairing's.
      if (!noArgs(args)) return fail('BAD_REQUEST');
      if (!pairing.scopes.unlock) return fail('SCOPE_DENIED');
      if (!allowRead(pairingId)) return fail('RATE_LIMITED');
      if (wallet && !namesWallet(pairing, wallet)) return fail('WALLET_NOT_ALLOWED');
      const unserved = wallet ? unservedReason(wallet) : null;
      if (unserved) return fail(unserved);
      if (wallet && !wallet.isLocked) return { ok: true, result: { status: 'already_unlocked' } };
      return requestUnlock(pairingId, pairing);
    }

    if (PROPOSALS.includes(method)) {
      // The same gates as a read, then the permission. The phone permission alone proposes nothing.
      if (!wallet) return fail('NO_WALLET');
      if (!namesWallet(pairing, wallet)) return fail('WALLET_NOT_ALLOWED');
      if (wallet.isLocked) return fail('LOCKED');
      const unservedWallet = unservedReason(wallet);
      if (unservedWallet) return fail(unservedWallet);
      if (!pairing.scopes.propose) return fail('SCOPE_DENIED');
      if (!allowRead(pairingId)) return fail('RATE_LIMITED');
      if (!deps.proposals) return fail('NOT_AVAILABLE');
      const ref = { id: wallet.id, key: wallet.key };
      if (method === 'get_proposal_status') return deps.proposals.status({ id: pairingId }, ref, args);
      // `balance`: a pairing that may not read the balance is told nothing that bounds it.
      const response = await deps.proposals.propose(
        { id: pairingId, phone: pairing.scopes.phone === true, balance: pairing.scopes.balance === true }, ref, args,
      );
      // Building took a moment. A pairing removed, or stripped of the permission, in it has no
      // open request: whatever was stored for it is ended, and it is told why.
      const latest = await deps.pairings.get(pairingId);
      const lost: AgentErrorCode | null = !latest ? 'NOT_PAIRED' : !latest.scopes.propose ? 'SCOPE_DENIED' : !(await deps.enabled()) ? 'NOT_ENABLED' : null;
      if (lost) {
        await deps.proposals.cancelPairing(pairingId);
        return fail(lost);
      }
      return response;
    }

    const tool = Object.prototype.hasOwnProperty.call(READ_TOOLS, method) ? READ_TOOLS[method] : undefined;
    const scope = tool?.scope ?? (Object.prototype.hasOwnProperty.call(RESEARCH, method) ? RESEARCH[method as keyof typeof RESEARCH] : undefined);
    if (!scope) return fail('UNKNOWN_METHOD');
    if (!wallet) return fail('NO_WALLET');
    if (!namesWallet(pairing, wallet)) return fail('WALLET_NOT_ALLOWED');
    if (wallet.isLocked) return fail('LOCKED');
    const unserved = unservedReason(wallet);
    if (unserved) return fail(unserved);
    // Checkout exists where the registry names an x402 network: elsewhere there is no offer or payment to report.
    if (scope === 'x402' && !networks.resolveX402Network(wallet.chain, wallet.network)) return fail('NETWORK_NOT_ALLOWED');
    if (!pairing.scopes[scope]) return fail('SCOPE_DENIED');
    if (!allowRead(pairingId)) return fail('RATE_LIMITED');
    if (tool) return tool.run(wallet.snapshot(), args);
    if (!deps.research) return fail('UNKNOWN_METHOD');
    const response = await deps.research(wallet.id, method, args);
    // A network read may outlive a revocation, lock, account change or flag change.
    const latest = await deps.pairings.get(pairingId);
    if (!latest) return fail('NOT_PAIRED');
    if (!latest.scopes[scope]) return fail('SCOPE_DENIED');
    if (!(await deps.enabled())) return fail('NOT_ENABLED');
    const open = deps.wallet();
    if (!open || open.id !== wallet.id || open.key !== wallet.key || open.accountIndex !== wallet.accountIndex
      || open.network !== wallet.network || !namesWallet(latest, open) || unservedReason(open)) return fail('WALLET_NOT_ALLOWED');
    return open.isLocked ? fail('LOCKED') : response;
  }

  return {
    /** A new connection for one pairing, with a fresh session id and sequence numbers. */
    openSession(pairingId: string): AgentSession {
      return { id: toHex(deps.random(16)), pairingId, lastSeq: 0 };
    },

    /** Checks and answers one frame of a connection whose bridge already proved the pairing. */
    async handle(conn: AgentSession, raw: unknown): Promise<FrameOutcome> {
      const read = readFrame(raw);
      if ('reason' in read) return { close: read.reason };
      const frame = read.frame;
      if (frame.s !== conn.id || frame.p !== conn.pairingId) return { close: 'SESSION' };
      const pairing = await deps.pairings.get(frame.p);
      if (!pairing) return { close: 'UNKNOWN_PAIRING' };
      const key = fromHex(pairing.keyHex);
      try {
        if (!verifyFrameMac(key, 'a2w', frame)) return { close: 'BAD_MAC' };
        if (frame.n <= conn.lastSeq) return { close: 'REPLAY' };
        conn.lastSeq = frame.n;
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
        // The bridge drops a body above this size without answering, and the assistant would wait
        // for nothing. The reads keep their answers under it (reads.ts); this is the backstop.
        if (JSON.stringify(response).length > AGENT_MAX_FRAME_CHARS) response = { ok: false, code: 'INTERNAL' };
        // Logging never decides the answer.
        await deps.activity.record(frame.p, body?.m ?? '?', 'code' in response ? response.code : 'ok').catch(() => undefined);
        return { reply: sealFrame(key, 'w2a', frame.p, frame.s, frame.n, response) };
      } finally {
        key.fill(0);
      }
    },

    /** Drops what the bridge remembers about a removed pairing. */
    forget(pairingId: string): void {
      windows.delete(pairingId);
      declinedAt.delete(pairingId);
      lockedAt.delete(pairingId);
      if (prompt?.pairingId === pairingId) prompt = null;
    },
  };
}

export type AgentBridge = ReturnType<typeof createAgentBridge>;
