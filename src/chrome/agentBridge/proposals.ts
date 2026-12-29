/**
 * Proposals (phase 2 of the agent connector): an assistant asks the wallet to prepare one payment
 * of the chain's coin, and the wallet's owner approves it or not. Pure over its dependencies.
 *
 * Two doors, and they never meet:
 *   - `propose` and `status` are what an assistant reaches through `bridge.ts`. They take a
 *     recipient and an amount, never transaction bytes, and answer an id and a status. Neither can
 *     sign or submit: the signer and the submitter are used only below.
 *   - `owner` is what a Gero page reaches (`AGENT_PROPOSALS`, extension pages only): list, approve
 *     with the spending password, ask the paired phone, reject, set limits, choose where requests
 *     ask, and, for a PassKey wallet, fetch a request's stored bytes and hand back its signatures.
 *
 * Rules:
 *   - Nothing an assistant says is shown or signed. The transaction is built by Nexus as Send's
 *     is, and accepted only as exactly the asked payment (`proposalVerify.ts`). The page is shown
 *     what those bytes pay.
 *   - No amount is built in. The limits are the owner's own, per wallet; an assistant is told that
 *     they refuse, never what they are. Only an ABSENT entry means no limit: one that cannot be
 *     read refuses everything until the owner saves it again.
 *   - One open proposal per pairing, and a wait after one was refused, left unanswered or
 *     approved, and after the owner's limits refused one: an assistant can neither keep asking
 *     nor search for a limit, and it learns nothing that bounds a balance it may not read.
 *   - What was allowed when a request was made is asked again in the step that lets signed bytes
 *     leave (`finish`), for the password's approval as for the phone's: the wallet open, the flags
 *     and the switch on, the pairing still allowed to propose, the owner's signing policy, and
 *     their limits as they are then. Locking the wallet, switching the connector off, taking the
 *     permission away or saving limits that refuse an open request ends it.
 *   - The 24 hours of the daily limit run from a payment's approval, not from when it was asked
 *     for, and a payment counts until it is KNOWN to have sent nothing.
 *   - A proposal is stored as leaving (`submitting`) before signed bytes go anywhere, and an
 *     assistant is told `submitting`, not sent, until the network answered. A submission whose
 *     answer was lost is `uncertain` and is never sent again: only the chain settles it. Seen in
 *     the wallet's history it is confirmed. It has failed only when that history is complete past
 *     the last slot the transaction could have entered and does not show it; a history still
 *     behind (a sync under way, a wallet opened after a while) proves nothing, and until it does
 *     the payment stays unresolved and stays counted.
 *   - With the `phone` permission a request for an address on the owner's list of allowed
 *     recipients goes to their paired phone as soon as it is built. The phone decodes and shows
 *     the transaction itself, but the plain request shortens the address on one of the phone apps
 *     and cannot say that an assistant asked, so an address the assistant chose freely is shown
 *     in Gero first, in full. The setting's text tells the owner so.
 *   - Where the request can say who asked (`phone.origin`: the approval route is on, and every
 *     paired signing phone said it verifies and shows such a request, with the address whole and
 *     the name the owner gave the paired app), it does, and then an address the owner did not
 *     list may go straight to the phone too. The mark is asked for again right before a request
 *     leaves: if it is gone by then, an unlisted address opens in Gero after all.
 *   - With the approval route on (`routeOn`), WHERE a request asks is the owner's own setting,
 *     "Ask me on" (`route.ts`: Auto, Computer, Phone, Both; stored per wallet, the default
 *     computed), and the two lines above no longer decide it: the pairing's `phone` permission is
 *     ignored, and the list of allowed recipients is only what its name says. The phone is asked
 *     by itself only where it shows the request in full; one that does not is never pushed to,
 *     though the owner can still send it the plain request from Gero. A request is looked at
 *     again whenever the worker has a reason to (`look`), from its stored creation time, so
 *     Auto's step to the phone survives a worker restart; it is sent to the phone by itself at
 *     most once. A signing policy that leaves only the phone wins over the setting, and one that
 *     cannot be read lets this computer approve nothing.
 *   - A PassKey wallet has no spending password: its key is opened by a PassKey prompt in a Gero
 *     page. With the approval route on it approves on this computer too. The page is handed the
 *     bytes stored for the request (`transaction`), signs them with the wallet's ordinary signer,
 *     and hands back a witness set (`witness`). This module never sees key material, and takes
 *     that witness set exactly as it takes the phone's: only signatures by the request's own keys
 *     over the stored transaction count (`requiredSignatures`), and `finish` asks everything
 *     again. Whatever a page signs instead is not used.
 */
import {
  AGENT_PROPOSAL_APPROVED_WAIT_MS, AGENT_PROPOSAL_BUILD_MS, AGENT_PROPOSAL_COOLDOWN_MS, AGENT_PROPOSAL_HISTORY, AGENT_PROPOSAL_MAX_RECIPIENTS,
  AGENT_PAIRING_NAME_MAX, AGENT_PROPOSAL_PHONE_PATIENCE_MS, AGENT_PROPOSAL_RETRY_WAIT_MS, AGENT_PROPOSAL_TTL_MS, AGENT_PROPOSAL_VALIDITY_MS,
  AGENT_ROUTE_AUTO_PUSH_MS,
} from './config';
import { defaultAskMode, isAskMode, modeInForce, route, type AskMode, type Presence, type RouteInput } from './route';
import { pairingName, type AgentKv, type WalletRef } from './pairings';
import { isPairingId, type AgentErrorCode, type AgentResponseBody } from './protocol';
import { isSignOrigin, type SignOrigin } from '@/services/crossDevice/protocol';
import { assembleSigned, type OwnInput, payableAddress, proposalAmount, requiredSignatures, verifyProposedPayment } from './proposalVerify';
import { AgentSettingsError } from './settings';
import {
  APP_LIMITS_PREFIX, APP_ROUTE_PREFIX, appLimitsKey, appLimitsPrefix, appOfKey, appRouteKey, appRoutePrefix,
  proposalLimitsKey, proposalRouteKey, proposalsKey, PROPOSALS_PREFIX, removeProposalRecords,
} from './walletRecords';

export type ProposalState =
  | 'awaiting' // waits for the owner
  | 'submitting' // approved and signed; stored before the bytes left
  | 'submitted' // the network took it
  | 'confirmed' // seen in the wallet's history
  | 'rejected' // the owner said no (in Gero or on the phone), or its pairing was removed
  | 'expired' // nobody answered in time
  | 'failed' // its validity ended without it being seen
  | 'uncertain'; // submitted, answer lost: the chain decides

/**
 * Whether the owner's policy leaves only a trusted device to approve a payment. `unknown`: it
 * could not be read, which is no leave to sign on this computer.
 */
export type TrustedDeviceRule = 'required' | 'not_required' | 'unknown';

/** How a request to the phone went, for the page. */
/**
 * Where a request stands with the owner's phone. `unreachable`: the relay could not wake the
 * phone (no push route, a muted wallet, no single phone to name); the request is still open for
 * it, should the owner open the app there, and Gero was opened on this computer meanwhile.
 * `undelivered`: a request that could name no single phone (several are paired) reached none;
 * that attempt is over, nothing waits anywhere for a phone, and the owner may send it again.
 */
export type PhoneNote = 'waiting' | 'unreachable' | 'undelivered' | 'no_answer' | 'cannot_show';

export interface ProposalRecord {
  id: string;
  pairingId: string;
  walletId: number;
  /** The wallet's identity: an id alone names no wallet (a deleted wallet's id comes back). */
  walletKey: string;
  /** Recipient, amount and fee as the built transaction pays them. */
  to: string;
  amount: string;
  fee: string;
  txCbor: string;
  txId: string;
  /** Hashes of the keys that must sign. */
  signers: string[];
  validUntilSlot: number;
  /** When its validity ends by the clock: past it (and a margin) an unseen transaction has failed. */
  validUntilAt: number;
  /** Names this build: an approval is for the review the owner was shown. */
  reviewId: string;
  createdAt: number;
  expiresAt: number;
  state: ProposalState;
  phone?: PhoneNote;
  settledAt?: number;
  /** When the owner approved it (it was stored as leaving). */
  approvedAt?: number;
  /**
   * When it was first sent to the owner's phone, by the route or by the owner. A request is sent
   * there by itself only while this is absent.
   */
  phoneAsked?: number;
  /** No computer window was opened. If this listener is lost, the next worker owes one fallback. */
  phoneOnly?: true;
}

/**
 * The setting "Ask me on" as a page is told it (approval route on). `mode` is the mode in force:
 * the owner's choice, or the default while they have not chosen, or the one device that can be
 * used when the other cannot. `computer` and `phone` say whether each can be used, and why not:
 * the wallet cannot approve here (`wallet`), its signing policy leaves only the phone (`policy`)
 * or cannot be read (`policy_unknown`); no signing phone is paired (`none`), or the paired
 * phone's app does not show a request in full (`old`). `lacking` names, for `old`, the paired
 * signing devices that have not said they show one, by the label each was paired under: the
 * newest phone may be fine and an older pairing hold it back, and the owner must be able to
 * tell which. Empty otherwise, and when the devices could not be read.
 */
export interface RouteView {
  mode: AskMode;
  chosen: AskMode | null;
  computer: 'ok' | 'wallet' | 'policy' | 'policy_unknown';
  phone: 'ok' | 'none' | 'old';
  lacking: string[];
}

/** The most device names a page is told. */
const MAX_LACKING = 5;

/** What an alert about a waiting request may say: who asked, how much and to whom. No bytes, no keys. */
export type ProposalAlert = Pick<ProposalRecord, 'id' | 'pairingId' | 'amount' | 'to'>;

/** A record as a page sees it: no bytes, no key hashes, no identity digest. */
export type ProposalView = Omit<ProposalRecord, 'txCbor' | 'signers' | 'walletKey' | 'validUntilSlot'>;

export interface ProposalLimits {
  /** Most one payment may send, in the coin's smallest unit. Null: no limit. */
  perPayment: string | null;
  /** Most the payments of any 24 hours may send together. Null: no limit. */
  perDay: string | null;
  /** When not empty, the only addresses a payment may go to. */
  recipients: string[];
}

const NO_LIMITS: ProposalLimits = Object.freeze({ perPayment: null, perDay: null, recipients: [] }) as ProposalLimits;

/**
 * What one paired app has of its own, beside the wallet's settings that every app uses which has
 * none: where its requests ask (null: the wallet's "Ask me on"), and its limits (null: the
 * wallet's, unless `limitsUnreadable` says a stored entry of its own cannot be read, which
 * refuses everything it asks for until its limits are saved again).
 */
export interface AppSettings {
  askOn: AskMode | null;
  limits: ProposalLimits | null;
  limitsUnreadable: boolean;
}

/** The open, unlocked wallet as proposals need it. */
export interface ProposalWallet extends WalletRef {
  /** The network id of its network, from the wallet's network registry. */
  networkId: number;
  /** A wallet a request can be approved for at all: a software wallet, which the owner's phone can hold too. */
  supported: boolean;
  /**
   * Whether the spending password opens its key, so this computer can approve. False for a
   * PassKey wallet, which has none: only the owner's phone approves, and it signs with its own copy.
   */
  password: boolean;
  /**
   * Whether a PassKey prompt in a Gero page opens its key (a PassKey wallet). With the approval
   * route on, such a wallet approves on this computer through the page (`transaction`, `witness`).
   */
  passkey: boolean;
  syncing: boolean;
}

export interface PhoneAnswer {
  decision: 'approved' | 'rejected';
  witnessSetCbor?: string;
  reason?: string;
}

export interface ProposalDeps {
  kv: AgentKv;
  now: () => number;
  newId: () => string;
  /**
   * The approval route's flag (`AGENT_ROUTE_FLAG`). Off, a request goes where it always went:
   * Gero's window, or the phone under the pairing's permission for a listed address.
   */
  routeOn: () => Promise<boolean>;
  /** Whether the owner is at the computer now (`chrome.idle`). */
  presence: () => Promise<Presence>;
  /**
   * Runs `work` once after `ms`. Kept in worker memory only: what it was for is found again from
   * the stored requests whenever the worker looks (`look`).
   */
  later: (work: () => void, ms: number) => void;
  /** The proposals flag (`AGENT_PROPOSALS_FLAG`). */
  flagOn: () => Promise<boolean>;
  /** The logged wallet when it is unlocked and served by the connector, else null. */
  wallet: () => ProposalWallet | null;
  /**
   * The pairing's payment permissions as they are NOW; null when it may no longer propose (the
   * connector is off by its flag or the owner's switch, the pairing is gone or lost the
   * permission). Asked right before a request leaves for the phone and right before signed bytes
   * may leave. It may wait on the pairing store's own write queue, so it is never awaited inside
   * this module's store step.
   */
  pairingNow: (pairingId: string) => Promise<{ phone: boolean } | null>;
  /** What the wallet can spend now: its own addresses, its spendable outputs with their values, their sum. */
  funds: () => { ownAddresses: ReadonlySet<string>; ownInputs: ReadonlyMap<string, OwnInput>; lovelace: bigint } | null;
  /** The least an output to this address must hold, by the network's parameters; null if unknown. */
  minLovelace: (to: string) => bigint | null;
  /** The last slot a transaction built now should be valid in; null when the tip is unknown. */
  validUntil: () => number | null;
  /** The network's fee rule, from its own parameters; null while they are unknown. */
  feeRule: () => { perByte: bigint; constant: bigint } | null;
  /** Has Nexus build the payment. Throws; an error with `code: 'INSUFFICIENT_FUNDS'` says so. */
  build: (to: string, lovelace: bigint, validUntilSlot: number, signal: AbortSignal) => Promise<string>;
  /** The wallet's own signer, with the spending password. Throws on a wrong password. */
  sign: (txCbor: string, password: string) => Promise<string>;
  /** Sends a signed transaction. Resolves with its id. */
  submit: (signedCbor: string) => Promise<string>;
  /** Whether the open wallet's history shows this transaction in a block. */
  confirmed: (txId: string) => boolean;
  /**
   * The slot through which the open wallet's history is complete: the block its sync last
   * applied. Null when unknown, or while the wallet is still catching up to the chain.
   */
  historyThrough: () => number | null;
  /** Opens Gero's window on the proposal. Must not throw. */
  notify: (proposalId: string) => void;
  /**
   * Told, after the write, of the requests that began waiting for the owner in it and of the ones
   * that stopped waiting (answered, run out, ended), whatever device they ask on. For the owner's
   * alerts only: nothing is decided by it, and what it throws is dropped.
   */
  alert?: (started: ProposalAlert[], over: string[]) => void;
  phone: {
    /** Remote signing is on for the wallet and a signing device is paired. */
    available: () => boolean;
    /** Every paired signing phone said it shows a request in full (who asked, the whole address). */
    shows: () => boolean;
    /** The labels of the paired signing phones that have NOT said so, for telling the owner which. */
    lacking: () => string[];
    /**
     * The open wallet's rule, read reliably now. Only `not_required` lets the spending password
     * approve. It may read the wallet's own database, so it is never awaited inside this
     * module's store step.
     */
    rule: (walletId: number) => Promise<TrustedDeviceRule>;
    /**
     * Who asked, as a request to the phone may say it now (`createPhoneOrigin`), or null when
     * the request must go as the plain one: the approval route is off, or a paired signing phone
     * did not say it shows a request that says who asked. It may read the pairing store, so it
     * is never awaited inside this module's store step.
     */
    origin: (pairingId: string, proposalId: string) => Promise<SignOrigin | null>;
    /**
     * One request to the phone. With an `origin` it is the marked request, else today's. `life`:
     * `until` is when the proposal itself runs out (a phone that has to be woken is waited for
     * until then, not for the short wake window, and nothing sent to it is valid past it);
     * `signal` calls the request back when the proposal stops waiting before that.
     */
    request: (unsignedCbor: string, origin: SignOrigin | null, onUnreachable?: () => void, life?: PhoneRequestLife) => Promise<PhoneAnswer>;
  };
}

/**
 * Builds `ProposalDeps['phone'].origin`: who a request to the phone says asked, or null.
 *   - `routeOn`: the approval route's flag (`AGENT_ROUTE_FLAG`).
 *   - `phoneShows`: every paired signing phone of the open wallet said it verifies and shows a
 *     request that says who asked. A phone that did not would drop it.
 *   - `pairingName`: the name the owner gave the pairing; null when they gave none, undefined
 *     when the pairing is gone.
 * The name is the owner's own, never anything an assistant said. Without one the name is empty,
 * and the phone says an AI app asked. Anything a phone would refuse (`isSignOrigin`) is null.
 */
export function createPhoneOrigin(deps: {
  routeOn: () => Promise<boolean>;
  phoneShows: () => boolean;
  pairingName: (pairingId: string) => Promise<string | null | undefined>;
}): ProposalDeps['phone']['origin'] {
  return async (pairingId, proposalId) => {
    if ((await deps.routeOn()) !== true || deps.phoneShows() !== true) return null;
    const name = await deps.pairingName(pairingId);
    if (name === undefined) return null;
    const origin = { kind: 'agent', name: name ?? '', requestId: proposalId };
    return isSignOrigin(origin) ? origin : null;
  };
}

const OPEN: readonly ProposalState[] = ['awaiting', 'submitting', 'uncertain'];
/** Counted against the 24 hour limit: everything not known to have sent nothing. */
const COUNTED: readonly ProposalState[] = ['awaiting', 'submitting', 'submitted', 'confirmed', 'uncertain'];
const DAY_MS = 24 * 60 * 60_000;
/** How long past its validity an unseen transaction is waited for at least: the history can lag the chain. */
const UNSEEN_GRACE_MS = 10 * 60_000;
/** When a row counts against the 24 hours: from its approval once approved, until then from when it was asked for. */
const countedAt = (record: ProposalRecord): number => record.approvedAt ?? record.createdAt;
/** The most a witness set a page hands back may be, in hex characters: far above any plain payment's. */
const MAX_WITNESS_HEX = 16_384;
/** A phone's reasons that mean it could not show this transaction (out of step, or unreadable). */
const PHONE_CANNOT_SHOW: readonly string[] = ['unsupported_tx', 'decode_failed', 'network_mismatch', 'wallet_unsynced'];

const STATUS: Readonly<Record<ProposalState, string>> = {
  awaiting: 'awaiting_approval',
  // Approved, and its bytes are on their way: not sent as far as anyone knows yet.
  submitting: 'submitting',
  submitted: 'submitted',
  confirmed: 'confirmed',
  rejected: 'rejected',
  expired: 'expired',
  failed: 'failed',
  uncertain: 'uncertain',
};

function isRecord(value: unknown): value is ProposalRecord {
  const r = value as Partial<ProposalRecord> | null;
  return !!r && typeof r === 'object'
    && typeof r.id === 'string' && typeof r.pairingId === 'string' && typeof r.walletId === 'number'
    && typeof r.walletKey === 'string' && typeof r.to === 'string' && typeof r.amount === 'string'
    && typeof r.fee === 'string' && typeof r.txCbor === 'string' && typeof r.txId === 'string'
    && Array.isArray(r.signers) && typeof r.validUntilSlot === 'number' && typeof r.validUntilAt === 'number'
    && typeof r.reviewId === 'string' && typeof r.createdAt === 'number' && typeof r.expiresAt === 'number'
    && typeof r.state === 'string' && Object.prototype.hasOwnProperty.call(STATUS, r.state);
}

function viewOf(record: ProposalRecord): ProposalView {
  // `phoneOnly` is told: a page must not bring up by itself what its owner asked to see on the phone.
  const { txCbor: _bytes, signers: _signers, walletKey: _key, validUntilSlot: _slot, ...view } = record;
  return view;
}

const exactKeys = (value: unknown, keys: readonly string[]): value is Record<string, unknown> => !!value && typeof value === 'object'
  && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every(key => Object.prototype.hasOwnProperty.call(value, key));

/** Limits as stored or as a page sends them. Throws for anything that is not limits. */
function readLimits(value: unknown, networkId: number): ProposalLimits {
  if (!exactKeys(value, ['perPayment', 'perDay', 'recipients'])) throw new Error('LIMITS');
  const amount = (raw: unknown): string | null => {
    if (raw === null) return null;
    const parsed = proposalAmount(raw);
    if (parsed === null) throw new Error('LIMITS');
    return parsed.toString();
  };
  const list = value['recipients'];
  if (!Array.isArray(list) || list.length > AGENT_PROPOSAL_MAX_RECIPIENTS) throw new Error('LIMITS');
  const recipients = list.map((entry) => {
    const address = payableAddress(entry, networkId);
    if (!address) throw new Error('LIMITS');
    return address;
  });
  return { perPayment: amount(value['perPayment']), perDay: amount(value['perDay']), recipients: [...new Set(recipients)] };
}

/** How long one request to the phone lives (`ProposalDeps['phone'].request`). */
export interface PhoneRequestLife {
  until: number;
  signal: AbortSignal;
}

export function createProposals(deps: ProposalDeps) {
  // In this worker's memory: what is being signed or submitted, and which proposals have a phone
  // request out. A worker restart forgets both, and `settle` reads the stored state accordingly.
  // `busy` counts its holders: the phone's approval and a password approval of the same proposal
  // can overlap, and the one that gives up must not release the other's hold.
  const busy = new Map<string, number>();
  const hold = (id: string): void => {
    busy.set(id, (busy.get(id) ?? 0) + 1);
  };
  const release = (id: string): void => {
    const left = (busy.get(id) ?? 1) - 1;
    if (left > 0) busy.set(id, left);
    else busy.delete(id);
  };
  const onPhone = new Set<string>();
  // The request each proposal has out for a phone, so it can be called back the moment the
  // proposal stops waiting (answered here, ended, run out). The phone is waited for as long as
  // the proposal is open: left out, a phone that connects minutes later would still be handed a
  // payment to approve that is already decided.
  const phoneCalls = new Map<string, AbortController>();
  // Requests of the approval route whose place is still being decided by THIS worker. Such a row
  // is stored with `phoneOnly` from the start, so no page brings it up by itself before the worker
  // has said it asks here; while it is in this set the fallback for `phoneOnly` leaves it alone.
  // A restart forgets the set, and the next read then opens Gero here: the fallback it is owed.
  const routing = new Set<string>();
  // When each pairing was last turned away by the owner's limits, or by funds it may not know of.
  // In worker memory, like the unlock prompt's: a restart forgets it, which at worst gives one
  // more guess. Cleared when the owner saves their limits: that is their answer, not a guess.
  const turnedAway = new Map<string, number>();

  /**
   * Moves records on by the clock and, where `chain` is given, by the chain. `chain` is the OPEN
   * wallet's view of it (`through`: the slot its history is complete through, null while unknown
   * or while it syncs), and null when these records belong to a wallet that is not the open one
   * (a request's answer can come back after a switch): another wallet's history says nothing
   * about them. Returns whether any changed.
   */
  function settle(records: ProposalRecord[], chain: { through: number | null } | null): boolean {
    const now = deps.now();
    let changed = false;
    for (const record of records) {
      const before = record.state + (record.phone ?? '');
      if (record.state === 'awaiting' && now >= record.expiresAt) {
        record.state = 'expired';
        record.settledAt = record.expiresAt;
        delete record.phone;
      } else if (record.state === 'awaiting' && (record.phone === 'waiting' || record.phone === 'unreachable') && !onPhone.has(record.id)) {
        // A request this worker no longer waits for (it was restarted): its answer reaches nobody.
        // `unreachable` too is a request still out for a phone; left standing it would keep the
        // owner's "Send to my phone" off until the proposal ran out.
        record.phone = 'no_answer';
      } else if (record.state === 'submitting' && !busy.has(record.id)) {
        // Signed bytes may have left before the worker stopped.
        record.state = 'uncertain';
      }
      if (chain && ['submitted', 'uncertain', 'failed'].includes(record.state)) {
        if (deps.confirmed(record.txId)) {
          record.state = 'confirmed';
          record.settledAt = now;
        } else if (record.state !== 'failed' && now > record.validUntilAt + UNSEEN_GRACE_MS
          && chain.through !== null && chain.through > record.validUntilSlot) {
          // Absent from a history that is complete past the last slot it could have entered: it
          // never will be there. An empty history alone is no such proof: until the wallet has
          // caught up the payment stays unresolved, and counted against the owner's limit.
          record.state = 'failed';
          record.settledAt = now;
        }
      }
      if (before !== record.state + (record.phone ?? '')) changed = true;
    }
    return changed;
  }

  /**
   * What is kept: everything still open, everything of the last 24 hours by the time it counts
   * from (`countedAt`: the owner's daily limit is counted over it, so it is never cut short), and
   * older rows up to `AGENT_PROPOSAL_HISTORY`.
   */
  function trimmed(records: ProposalRecord[]): ProposalRecord[] {
    const now = deps.now();
    const sorted = [...records].sort((a, b) => b.createdAt - a.createdAt);
    const kept = sorted.filter(r => OPEN.includes(r.state) || r.state === 'submitted' || now - countedAt(r) < DAY_MS);
    const older = sorted.filter(r => !kept.includes(r)).slice(0, Math.max(0, AGENT_PROPOSAL_HISTORY - kept.length));
    return [...kept, ...older].sort((a, b) => b.createdAt - a.createdAt);
  }

  /**
   * Reads, settles, changes and writes the wallet's records in one step, against the stored state.
   * Rows of another wallet that had this id are dropped. Inside it only the private store is
   * awaited: anything else would end the store's transaction early. Written only when it changed.
   */
  async function update<T>(wallet: WalletRef, work: (records: ProposalRecord[]) => T | Promise<T>): Promise<T> {
    const reopen: string[] = [];
    let started: ProposalAlert[] = [];
    let over: string[] = [];
    const result = await deps.kv.transaction(async () => {
      const stored = await deps.kv.get<unknown>(proposalsKey(wallet.id));
      // Taken before anything below changes the rows it was read into.
      const before = stored === undefined ? '[]' : JSON.stringify(stored);
      const records = (Array.isArray(stored) ? stored.filter(isRecord) : []).filter(r => r.walletId === wallet.id && r.walletKey === wallet.key);
      const waited = new Set(records.filter(r => r.state === 'awaiting').map(r => r.id));
      const open = openWallet(wallet);
      settle(records, open ? { through: open.syncing ? null : deps.historyThrough() } : null);
      const value = await work(records);
      // A read can settle a lost listener before the alarm runs. Consume the fallback
      // in that same write, after checking for rejection or expiry, and notify only after commit.
      for (const record of records) {
        if (!record.phoneOnly || record.phone === 'waiting' || routing.has(record.id)) continue;
        if (record.state === 'awaiting') {
          if (!open || !(await deps.flagOn())) continue;
          reopen.push(record.id);
        }
        delete record.phoneOnly;
      }
      const next = trimmed(records);
      if (JSON.stringify(next) !== before) await deps.kv.set(proposalsKey(wallet.id), next);
      const waiting = next.filter(r => r.state === 'awaiting');
      started = waiting.filter(r => !waited.has(r.id)).map(({ id, pairingId, amount, to }) => ({ id, pairingId, amount, to }));
      over = [...waited].filter(id => !waiting.some(r => r.id === id));
      return value;
    });
    if (reopen.length && openWallet(wallet)) reopen.forEach(id => deps.notify(id));
    alerted(started, over);
    return result;
  }

  /** The owner's alerts are told, after the write that changed what waits. They decide nothing. */
  function alerted(started: ProposalAlert[], over: string[]): void {
    // What no longer waits is called back from the phone, with or without anyone to alert.
    for (const id of over) phoneCalls.get(id)?.abort();
    if (!deps.alert || (!started.length && !over.length)) return;
    try {
      deps.alert(started, over);
    } catch {
      // An alert that could not be shown or cleared changes nothing about the request.
    }
  }

  /** The wallet's records, settled. A read is the same one step, so it never writes over a change. */
  const load = (wallet: WalletRef): Promise<ProposalRecord[]> => update(wallet, records => records.map(record => ({ ...record })));

  /** The wallet's limits, which every app uses that has none of its own. Throws when a stored entry cannot be read as limits. */
  async function limitsOf(wallet: ProposalWallet): Promise<ProposalLimits> {
    const stored = await deps.kv.get<unknown>(proposalLimitsKey(wallet.id));
    if (stored === undefined) return NO_LIMITS;
    return readLimits(stored, wallet.networkId);
  }

  /** The wallet's apps that have limits of their own, by pairing id, with the entry as stored (unread). */
  async function ownLimits(walletId: number): Promise<Map<string, unknown>> {
    const prefix = appLimitsPrefix(walletId);
    return new Map((await deps.kv.entries(prefix)).map(([key, value]) => [key.slice(prefix.length), value]));
  }

  /**
   * The limits one app's payment is judged by, and which of `others` count against their 24
   * hours. An app with limits of its own is judged by them alone and counted alone. Every other
   * app is judged by the wallet's limits and they share one allowance: the rows of every pairing
   * that has none of its own, those of pairings that are gone included. Where an app is counted
   * follows what it has NOW. Throws when the entry that applies cannot be read as limits. Only
   * the private store is read, so this may run inside the store step.
   */
  async function judged(wallet: ProposalWallet, pairingId: string, others: ProposalRecord[]): Promise<{ limits: ProposalLimits; counted: ProposalRecord[] }> {
    const own = await ownLimits(wallet.id);
    if (own.has(pairingId)) return { limits: readLimits(own.get(pairingId), wallet.networkId), counted: others.filter(r => r.pairingId === pairingId) };
    return { limits: await limitsOf(wallet), counted: others.filter(r => !own.has(r.pairingId)) };
  }

  function openWallet(ref: WalletRef): ProposalWallet | null {
    const wallet = deps.wallet();
    return wallet && wallet.id === ref.id && wallet.key === ref.key ? wallet : null;
  }

  /**
   * Whether limits refuse one payment, beside the rows that count against their 24 hours
   * (`judged`). `others` must not hold the payment itself, so an open request is counted once.
   */
  function overLimit(limits: ProposalLimits, to: string, lovelace: bigint, others: ProposalRecord[]): boolean {
    if (limits.perPayment !== null && lovelace > BigInt(limits.perPayment)) return true;
    if (limits.recipients.length > 0 && !limits.recipients.includes(to)) return true;
    if (limits.perDay === null) return false;
    const now = deps.now();
    const day = others.filter(r => COUNTED.includes(r.state) && now - countedAt(r) < DAY_MS).reduce((sum, r) => sum + BigInt(r.amount), 0n);
    return day + lovelace > BigInt(limits.perDay);
  }

  /** The trusted-device rule now. A reader that fails has not found out: `unknown`. */
  const ruleOf = (walletId: number): Promise<TrustedDeviceRule> => deps.phone.rule(walletId).then(
    rule => (rule === 'required' || rule === 'not_required' ? rule : 'unknown'),
    () => 'unknown',
  );
  /** Why the spending password may not approve under a rule that is not `not_required`. */
  const policyStop = (rule: TrustedDeviceRule): string => (rule === 'required' ? 'PHONE_REQUIRED' : 'POLICY_UNKNOWN');

  /**
   * Whether this computer can approve for the wallet at all: its key opens here, with the
   * spending password, or (approval route on) with a PassKey prompt in a Gero page.
   */
  const approvesHere = (wallet: ProposalWallet, routed: boolean): boolean => wallet.password || (routed && wallet.passkey);

  /**
   * The owner's choice of where requests ask; null while they have not chosen, or the entry is no
   * mode. With `pairingId`, that app's own choice when it has one, else the wallet's.
   */
  async function chosenMode(walletId: number, pairingId?: string): Promise<AskMode | null> {
    if (pairingId !== undefined) {
      const own = await deps.kv.get<unknown>(appRouteKey(walletId, pairingId));
      if (isAskMode(own)) return own;
    }
    const stored = await deps.kv.get<unknown>(proposalRouteKey(walletId));
    return isAskMode(stored) ? stored : null;
  }

  /**
   * The paired signing devices that have not said they show a request in full, as a page may be
   * told them. A label is what the device called itself when it was paired: it is cut and cleaned
   * as a pairing's name is, so nothing in it can restyle the line it is shown in, and the list is
   * bounded. A reader that fails names nothing.
   */
  function lackingDevices(): string[] {
    try {
      return deps.phone.lacking()
        .map(label => (typeof label === 'string' ? pairingName([...label].slice(0, AGENT_PAIRING_NAME_MAX).join('')) ?? '' : ''))
        .filter(Boolean).slice(0, MAX_LACKING);
    } catch {
      return [];
    }
  }

  /** Which of the two devices can be asked for the wallet now, and why not (`RouteView`). */
  async function devices(wallet: ProposalWallet): Promise<Pick<RouteView, 'computer' | 'phone' | 'lacking'>> {
    const rule = await ruleOf(wallet.id);
    const phone = !deps.phone.available() ? 'none' : !deps.phone.shows() ? 'old' : 'ok';
    return {
      // Asked only while the approval route is on.
      computer: !approvesHere(wallet, true) ? 'wallet' : rule === 'required' ? 'policy' : rule === 'unknown' ? 'policy_unknown' : 'ok',
      phone,
      lacking: phone === 'old' ? lackingDevices() : [],
    };
  }

  /** The setting as a page is told it. */
  async function routeView(wallet: ProposalWallet): Promise<RouteView> {
    const [chosen, usable] = await Promise.all([chosenMode(wallet.id), devices(wallet)]);
    const mode = modeInForce(chosen ?? defaultAskMode(deps.phone.available()), { phone: usable.phone === 'ok', computer: usable.computer === 'ok' });
    return { mode, chosen, ...usable };
  }

  /**
   * Where a stored request asks now (approval route on). The phone can be used for THIS request
   * only if it can also be told who asked (`origin`): the pairing still there, the phone showing it.
   * Where the owner is counts only under Auto, so a browser that cannot say reads as "here".
   */
  async function routeInput(wallet: ProposalWallet, record: Pick<ProposalRecord, 'id' | 'pairingId' | 'createdAt'>): Promise<RouteInput> {
    const [chosen, usable, origin, presence] = await Promise.all([
      chosenMode(wallet.id, record.pairingId), devices(wallet), originOf(record.pairingId, record.id),
      deps.presence().then(state => (state === 'idle' || state === 'locked' ? state : 'active'), (): Presence => 'active'),
    ]);
    return {
      setting: chosen ?? defaultAskMode(deps.phone.available()),
      phoneUsable: usable.phone === 'ok' && origin !== null,
      computerUsable: usable.computer === 'ok',
      presence,
      waitedMs: deps.now() - record.createdAt,
    };
  }

  /**
   * Whether a pairing still waits after a request of its own that ended with no payment: a moment
   * after one nobody answered and after one refusal, long after a second refusal in a row (the
   * request it made right before that one was refused too). A request that was ended for its
   * owner (a lock, a wallet switch, limits that no longer allow it) is stored as a refusal and
   * reads as one here, which only makes the wait longer.
   */
  function stillWaits(mine: ProposalRecord[], now: number): boolean {
    const newestFirst = [...mine].sort((a, b) => b.createdAt - a.createdAt);
    return newestFirst.some((record, i) => {
      if (record.state !== 'rejected' && record.state !== 'expired') return false;
      const again = record.state === 'rejected' && newestFirst[i + 1]?.state === 'rejected';
      return now - (record.settledAt ?? record.createdAt) < (again ? AGENT_PROPOSAL_COOLDOWN_MS : AGENT_PROPOSAL_RETRY_WAIT_MS);
    });
  }

  /** Ends a request found in the step that reads it: what it was allowed by is gone. */
  function over(record: ProposalRecord): void {
    record.state = 'rejected';
    record.settledAt = deps.now();
    delete record.phone;
  }

  /**
   * Puts the signatures on, stores the proposal as leaving, submits. Never submits twice.
   *
   * This is the one step that lets signed bytes leave, so everything that allowed the request is
   * asked here once more, whoever approved: signing took a while (a password typed, or minutes on
   * a phone), and in it the proposals flag, the pairing, the owner's signing policy or their
   * limits may have changed. `by` is where the owner approved: an approval on this computer is
   * not used while their policy leaves only a trusted device. Resolves with null when the payment left,
   * else with why it did not (the codes a Gero page is told).
   */
  async function finish(wallet: WalletRef, record: ProposalRecord, signatures: Map<string, string>, by: 'password' | 'passkey' | 'phone' | 'routedPhone'): Promise<string | null> {
    // Held before it is stored as leaving and until its outcome is stored: a read in between sees
    // `submitting` with its submission under way, and does not call it uncertain.
    hold(record.id);
    try {
      // Asked outside the store step (see `pairingNow`, `phone.rule`), immediately before it.
      const pairing = await deps.pairingNow(record.pairingId);
      const rule = by === 'password' || by === 'passkey' ? await ruleOf(wallet.id) : 'not_required';
      let signed = '';
      const stop = await update(wallet, async (records) => {
        const found = records.find(r => r.id === record.id);
        if (!found || found.state !== 'awaiting' || found.reviewId !== record.reviewId) return 'EXPIRED';
        if (!(await deps.flagOn())) return 'NOT_AVAILABLE';
        // These two paths exist only under the approval route. Password and plain phone
        // approvals must continue to work when the route is off.
        if ((by === 'passkey' || by === 'routedPhone') && !(await deps.routeOn().catch(() => false))) return 'NOT_AVAILABLE';
        const open = openWallet(wallet);
        if (!open) return 'WRONG_WALLET';
        if (!open.supported) return 'WALLET_NOT_SUPPORTED';
        if (rule !== 'not_required') return policyStop(rule);
        // A pairing that may no longer propose, or limits that now refuse this payment (or cannot
        // be read): the request is over, and the approval is not used. The limits are the app's
        // own if it has any now, else the wallet's.
        let refused = !pairing;
        if (!refused) {
          try {
            const { limits, counted } = await judged(open, found.pairingId, records.filter(r => r !== found));
            refused = overLimit(limits, found.to, BigInt(found.amount), counted);
          } catch {
            refused = true;
          }
        }
        if (refused) {
          over(found);
          return 'EXPIRED';
        }
        signed = assembleSigned(found.txCbor, signatures);
        found.state = 'submitting';
        found.approvedAt = deps.now();
        delete found.phone;
        return null;
      });
      if (stop) return stop;
      let next: ProposalState = 'uncertain';
      try {
        await deps.submit(signed);
        next = 'submitted';
      } catch {
        // Even a refusal can follow a broadcast: only the chain settles it.
      }
      await update(wallet, (records) => {
        const found = records.find(r => r.id === record.id);
        if (found?.state === 'submitting') found.state = next;
      }).catch(() => undefined);
      return null;
    } finally {
      release(record.id);
    }
  }

  /** Who a request to the phone may say asked, now. A reader that fails marks nothing. */
  const originOf = (pairingId: string, proposalId: string): Promise<SignOrigin | null> => deps.phone.origin(pairingId, proposalId).then(
    origin => origin ?? null,
    () => null,
  );

  /** Ends one open proposal: what it was allowed by is gone. */
  function end(wallet: WalletRef, proposalId: string): Promise<void> {
    return update(wallet, (records) => {
      const found = records.find(r => r.id === proposalId);
      if (found?.state === 'awaiting') over(found);
    });
  }

  /**
   * One request to the phone for an open proposal of `pairingId`. Resolves when the phone
   * answered or did not. Without `sent` it is the owner's own "Send to my phone" in Gero. With
   * it, the worker sends the request by itself, and what allowed that is asked again NOW, right
   * before it leaves (building, or waiting, took a while):
   *   - the pairing may still propose, or the request is over;
   *   - without `input`: the pairing must still hold the `phone` permission (the rule while the
   *     approval route is off), or the request opens in Gero, in full, as its owner asked;
   *   - with `input`: the request must be able to say who asked (`phone.origin`), because only then
   *     does the phone show it in full. If the mark is gone by now (the phone's pin changed, the
   *     flag went off), Gero's window opens instead;
   *   - `reopen`: Gero's window was not opened for this request. If the phone brings no usable
   *     answer it opens after all, so the owner is not left with a request nobody told them of.
   * The request says who asked whenever it can, the owner's own included.
   */
  async function askPhone(wallet: WalletRef, proposalId: string, pairingId: string, sent?: { input?: RouteInput; reopen: boolean }): Promise<void> {
    // A request for it is under way already. That one ends the routing, on every way out of it:
    // ending it here would reopen the row to the `phoneOnly` fallback before its route is written.
    if (onPhone.has(proposalId)) return;
    onPhone.add(proposalId);
    // Made before anything is awaited: a proposal that stops waiting while its route is still
    // being worked out is called back too, and then nothing is sent.
    const call = new AbortController();
    phoneCalls.set(proposalId, call);
    try {
      if (sent) {
        const current = await deps.pairingNow(pairingId).catch((error: unknown) => {
          routing.delete(proposalId);
          throw error;
        });
        if (!current) {
          routing.delete(proposalId);
          await end(wallet, proposalId);
          return;
        }
        if (!sent.input && !current.phone) {
          routing.delete(proposalId);
          deps.notify(proposalId);
          return;
        }
      }
      const origin = await originOf(pairingId, proposalId).catch((error: unknown) => {
        routing.delete(proposalId);
        throw error;
      });
      // The step that decides: after it the row says where it is, so its route is no longer open.
      const dispatch = await update(wallet, async (records) => {
        const found = records.find(r => r.id === proposalId);
        if (!found || found.state !== 'awaiting') return null;
        // Two looks may have selected this row before either got here. Only the owner
        // may retry a request that has already gone to the phone.
        if (sent && found.phoneAsked !== undefined) return null;
        if (!(await deps.flagOn()) || !openWallet(wallet)) return null;
        let openHere = false;
        if (sent?.input) {
          // Presence, pairing and origin were asynchronous. Read the setting and flags
          // in the store step that claims the first automatic send.
          if (!origin || !(await deps.routeOn())) {
            delete found.phoneOnly;
            return 'computer' as const;
          }
          const chosen = await chosenMode(wallet.id, pairingId);
          const where = route({
            ...sent.input, setting: chosen ?? defaultAskMode(deps.phone.available()),
            phoneUsable: deps.phone.available() && deps.phone.shows(),
            waitedMs: deps.now() - found.createdAt,
          });
          if (where === 'computer') {
            delete found.phoneOnly;
            return 'computer' as const;
          }
          openHere = sent.reopen && where === 'both';
        }
        found.phone = 'waiting';
        found.phoneAsked ??= deps.now();
        if (sent?.reopen && !openHere) found.phoneOnly = true;
        else delete found.phoneOnly;
        return { record: { ...found }, openHere };
      }).finally(() => routing.delete(proposalId));
      if (!dispatch || !openWallet(wallet)) return;
      if (dispatch === 'computer') {
        if (sent?.reopen) deps.notify(proposalId);
        return;
      }
      const { record, openHere } = dispatch;
      if (openHere) deps.notify(proposalId);
      // The phone is waited for as long as the request is open. One that asks nowhere else does
      // not wait that long in silence: after a while Gero brings it up here as well. Only a
      // prompt, like every timer here: a restarted worker waits for no phone, and `settle` then
      // gives the row its fallback.
      if (record.phoneOnly) {
        deps.later(() => {
          void phoneSlow(wallet, proposalId).catch(() => undefined);
        }, AGENT_PROPOSAL_PHONE_PATIENCE_MS);
      }
      let note: PhoneNote | null = 'no_answer';
      let signatures: Map<string, string> | null = null;
      let refused = false;
      try {
        const answer = await deps.phone.request(record.txCbor, origin, () => {
          void phoneUnreachable(wallet, proposalId).catch(() => undefined);
        }, { until: record.expiresAt, signal: call.signal });
        if (answer.decision === 'approved' && answer.witnessSetCbor) {
          // Only signatures by this wallet's keys over these exact bytes count as an approval.
          signatures = await requiredSignatures(record.txCbor, answer.witnessSetCbor, new Set(record.signers));
          note = null;
        } else if (answer.decision === 'rejected' && !answer.reason) {
          refused = true;
        } else if (answer.reason && PHONE_CANNOT_SHOW.includes(answer.reason)) {
          note = 'cannot_show';
        } else if (answer.reason === 'undelivered') {
          note = 'undelivered';
        }
      } catch {
        // No usable answer.
      }
      if (signatures) {
        // The answer took a while. `finish` uses an approval only for what is still allowed now;
        // one it does not use (answered meanwhile in Gero, expired, or no longer allowed) ends
        // the request if it is still open.
        const stop = await finish(wallet, record, signatures, sent?.input ? 'routedPhone' : 'phone').catch(() => 'EXPIRED');
        if (stop && stop !== 'EXPIRED') await end(wallet, proposalId);
        return;
      }
      await update(wallet, (records) => {
        const found = records.find(r => r.id === proposalId);
        if (!found || found.state !== 'awaiting') return;
        if (refused) over(found);
        else if (note) found.phone = note;
      });
    } finally {
      onPhone.delete(proposalId);
      if (phoneCalls.get(proposalId) === call) phoneCalls.delete(proposalId);
    }
  }

  /**
   * The relay could not wake the phone. The request stays open for it, and the owner must not be
   * left with nothing: the note says so, and a request that had opened no window on this computer
   * opens Gero here now (the write's own fallback for `phoneOnly`, as after "no answer").
   */
  async function phoneUnreachable(wallet: WalletRef, proposalId: string): Promise<void> {
    await update(wallet, (records) => {
      const found = records.find(r => r.id === proposalId);
      if (found?.state === 'awaiting' && found.phone === 'waiting') found.phone = 'unreachable';
    });
  }

  /**
   * The phone has had a request for a while and has not answered. It stays out for the phone,
   * which gets it whenever its owner opens the app while the request is open. But a request that
   * opened nothing on this computer opens Gero here now as well, so it is not left to a
   * notification alone. Nothing is done for a request this worker no longer has out for a
   * phone: the answer it got, or `settle`, dealt with that one.
   */
  async function phoneSlow(wallet: WalletRef, proposalId: string): Promise<void> {
    if (!onPhone.has(proposalId)) return;
    const reopen = await update(wallet, async (records) => {
      const found = records.find(r => r.id === proposalId);
      if (found?.state !== 'awaiting' || !found.phoneOnly || found.phone !== 'waiting') return false;
      if (!openWallet(wallet) || !(await deps.flagOn())) return false;
      delete found.phoneOnly;
      return true;
    });
    if (reopen && openWallet(wallet)) deps.notify(proposalId);
  }

  /**
   * Puts a request that was just stored where the owner's setting says (approval route on):
   * Gero's window, the phone, or both. Asked here for now under Auto, it is looked at again once
   * it has waited `AGENT_ROUTE_AUTO_PUSH_MS`; that timer is only a prompt, `look` decides.
   */
  async function place(wallet: ProposalWallet, record: ProposalRecord): Promise<void> {
    // Where to ask could not be worked out: here, where the owner sees the request in full.
    const input = await routeInput(wallet, record).catch(() => null);
    const where = input ? route(input) : 'computer';
    // It asks here: the row says so before anything is opened, so a page may bring it up.
    if (where !== 'phone') {
      await update(wallet, (records) => {
        const found = records.find(r => r.id === record.id);
        if (found) delete found.phoneOnly;
      }).catch(() => undefined);
    }
    // `askPhone` ends the routing itself, in the step that writes where the request is.
    if (input && where !== 'computer') void askPhone(wallet, record.id, record.pairingId, { input, reopen: where === 'phone' }).catch(() => undefined);
    else routing.delete(record.id);
    if (where !== 'phone') deps.notify(record.id);
    if (where === 'computer') {
      const wait = Math.max(0, record.createdAt + AGENT_ROUTE_AUTO_PUSH_MS - deps.now());
      deps.later(() => {
        void look(wallet).catch(() => undefined);
      }, wait);
    }
  }

  /**
   * Looks again at the open wallet's waiting requests (approval route on): one that was never
   * sent to the phone, and whose route now includes it, is sent there. That is Auto's step after
   * `AGENT_ROUTE_AUTO_PUSH_MS`, counted from the request's stored creation time, and what moves
   * a request when the owner changes the setting. Called by the timer `place` set, by the page's
   * and the assistant's reads, and by the worker's alarm, so a restarted worker does it too.
   * Gero's window is open for such a request already, or was: no second one is opened.
   *
   * Whatever the route says, the look settles the records first: a request that ran out is over,
   * and its alert goes, though no page and no assistant read the list. A request whose route is
   * still being decided (`routing`) is left to the step that decides it.
   */
  async function look(ref: WalletRef): Promise<void> {
    const wallet = openWallet(ref);
    if (!wallet || !(await deps.flagOn())) return;
    const records = await load(wallet);
    if (!(await deps.routeOn())) return;
    const waiting = records.filter(r => r.state === 'awaiting' && r.phoneAsked === undefined && !onPhone.has(r.id) && !routing.has(r.id));
    for (const record of waiting) {
      const input = await routeInput(wallet, record).catch(() => null);
      if (input && route(input) !== 'computer') void askPhone(wallet, record.id, record.pairingId, { input, reopen: false }).catch(() => undefined);
    }
  }

  const fail = (code: AgentErrorCode): AgentResponseBody => ({ ok: false, code });

  /** `propose_send`. The caller (`bridge.ts`) has run every gate of the connector. */
  async function propose(pairing: { id: string; phone: boolean; balance: boolean }, ref: WalletRef, args: unknown): Promise<AgentResponseBody> {
    if (!(await deps.flagOn())) return fail('NOT_AVAILABLE');
    if (!exactKeys(args, ['to', 'amount'])) return fail('BAD_REQUEST');
    const lovelace = proposalAmount(args['amount']);
    if (lovelace === null || typeof args['to'] !== 'string') return fail('BAD_REQUEST');
    const wallet = openWallet(ref);
    if (!wallet) return fail('WALLET_NOT_ALLOWED');
    // Whether the owner's setting decides where this request asks, read once for the request.
    const routed = await deps.routeOn().catch(() => false);
    // A wallet this computer cannot approve for is approved for on the phone only: with no phone
    // to ask, nothing could approve the request, so none is taken.
    if (!wallet.supported || (!approvesHere(wallet, routed) && !deps.phone.available())) return fail('WALLET_NOT_SUPPORTED');
    const to = payableAddress(args['to'], wallet.networkId);
    if (!to) return fail('BAD_RECIPIENT');

    // Whether the owner listed this address: only then may the request go straight to the phone.
    let listed = false;
    /** Turned away by something the assistant must not be able to search: it waits before the next try. */
    const turnAway = (code: AgentErrorCode): AgentErrorCode => {
      turnedAway.set(pairing.id, deps.now());
      return code;
    };
    const refusal = async (records: ProposalRecord[]): Promise<AgentErrorCode | null> => {
      const mine = records.filter(r => r.pairingId === pairing.id);
      if (mine.some(r => OPEN.includes(r.state))) return 'PROPOSAL_PENDING';
      const now = deps.now();
      if (stillWaits(mine, now)) return 'PROPOSAL_COOLDOWN';
      if (mine.some(r => r.approvedAt !== undefined && now - r.approvedAt < AGENT_PROPOSAL_APPROVED_WAIT_MS)) return 'PROPOSAL_COOLDOWN';
      const away = turnedAway.get(pairing.id);
      if (away !== undefined && now - away < AGENT_PROPOSAL_COOLDOWN_MS) return 'PROPOSAL_COOLDOWN';
      // The app's own limits if it has any, else the wallet's.
      let limits: ProposalLimits;
      let counted: ProposalRecord[];
      try {
        ({ limits, counted } = await judged(wallet, pairing.id, records));
      } catch {
        return turnAway('OWNER_LIMIT');
      }
      if (overLimit(limits, to, lovelace, counted)) return turnAway('OWNER_LIMIT');
      listed = limits.recipients.includes(to);
      return null;
    };
    // A pairing that may not read the balance is not told that the funds fall short: it gets the
    // answer of any failed build, and waits, so a row of amounts tells it nothing.
    const short = (): AgentResponseBody => fail(pairing.balance ? 'INSUFFICIENT_FUNDS' : turnAway('BUILD_FAILED'));
    const early = await refusal(await load(wallet));
    if (early) return fail(early);

    const funds = deps.funds();
    const validUntilSlot = deps.validUntil();
    const feeRule = deps.feeRule();
    if (wallet.syncing || !funds || validUntilSlot === null || !feeRule) return fail('BUILD_FAILED');
    const least = deps.minLovelace(to);
    if (least === null) return fail('BUILD_FAILED');
    if (lovelace < least) return fail('AMOUNT_TOO_SMALL');
    if (lovelace >= funds.lovelace) return short();

    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let txCbor: string;
    try {
      txCbor = await Promise.race([
        deps.build(to, lovelace, validUntilSlot, abort.signal),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('build timeout')), AGENT_PROPOSAL_BUILD_MS);
        }),
      ]);
    } catch (error) {
      abort.abort();
      return (error as { code?: unknown } | null)?.code === 'INSUFFICIENT_FUNDS' ? short() : fail('BUILD_FAILED');
    } finally {
      if (timer) clearTimeout(timer);
    }
    let verified: ReturnType<typeof verifyProposedPayment>;
    try {
      verified = verifyProposedPayment(txCbor, {
        to, lovelace, ownAddresses: funds.ownAddresses, ownInputs: funds.ownInputs, validUntilSlot, networkId: wallet.networkId,
        minFee: feeRule,
      });
    } catch {
      return fail('BUILD_FAILED');
    }
    // The build took a moment: the wallet may have been locked or switched in it.
    if (!openWallet(ref)) return fail('WALLET_NOT_ALLOWED');

    const now = deps.now();
    const record: ProposalRecord = {
      id: deps.newId(), pairingId: pairing.id, walletId: wallet.id, walletKey: wallet.key,
      to, amount: lovelace.toString(), fee: verified.fee.toString(), txCbor, txId: verified.txId,
      signers: [...verified.signers], validUntilSlot, validUntilAt: now + AGENT_PROPOSAL_VALIDITY_MS,
      reviewId: deps.newId(), createdAt: now, expiresAt: now + AGENT_PROPOSAL_TTL_MS, state: 'awaiting',
      // Where it asks is decided after the write (the owner's presence is asked for). Until then
      // the row says "not on this computer", so a page that lists it in that moment brings up
      // nothing by itself; `place` takes the mark off when the request asks here.
      ...(routed ? { phoneOnly: true as const } : {}),
    };
    if (routed) routing.add(record.id);
    // Judged again in the step that writes: two requests at the same moment cannot both pass.
    const late = await update(wallet, async (records) => {
      const code = await refusal(records);
      if (!code) records.push(record);
      return code;
    }).catch((error: unknown) => {
      routing.delete(record.id);
      throw error;
    });
    if (late) {
      routing.delete(record.id);
      return fail(late);
    }

    if (routed) {
      // The owner's setting decides where it asks. The pairing's `phone` permission is not looked at.
      await place(wallet, record).catch((error: unknown) => {
        routing.delete(record.id);
        throw error;
      });
    } else {
      // Straight to the phone only for an address the owner listed, for a pairing they allowed.
      // The plain request shortens the address and cannot say an assistant asked, so an address
      // the assistant chose is shown in Gero first. `pairing.phone` is what held when the request
      // came in: `askPhone` asks what holds now.
      const straight = pairing.phone && listed && deps.phone.available();
      if (straight) void askPhone(wallet, record.id, pairing.id, { reopen: true }).catch(() => undefined);
      else deps.notify(record.id);
    }
    return { ok: true, result: { proposalId: record.id, status: STATUS.awaiting, expiresInSeconds: AGENT_PROPOSAL_TTL_MS / 1000 } };
  }

  /** `get_proposal_status`: the pairing's own proposal, by id. */
  async function status(pairing: { id: string }, ref: WalletRef, args: unknown): Promise<AgentResponseBody> {
    if (!(await deps.flagOn())) return fail('NOT_AVAILABLE');
    if (!exactKeys(args, ['proposalId']) || typeof args['proposalId'] !== 'string' || args['proposalId'].length > 64) return fail('BAD_REQUEST');
    const wallet = openWallet(ref);
    if (!wallet) return fail('WALLET_NOT_ALLOWED');
    const record = (await load(wallet)).find(r => r.id === args['proposalId'] && r.pairingId === pairing.id);
    // An assistant that asks how its request is doing is a reason to look at it again.
    void look(wallet).catch(() => undefined);
    if (!record) return fail('NO_PROPOSAL');
    // Its id is told once the network answered or the answer was lost, not while it is being sent.
    const sent = ['submitted', 'confirmed', 'uncertain', 'failed'].includes(record.state);
    return { ok: true, result: { proposalId: record.id, status: STATUS[record.state], ...(sent ? { txId: record.txId } : {}) } };
  }

  /**
   * The owner's actions, from a Gero page. The caller (`settings.ts`) has checked the connector's
   * flag and switch and that `walletId` is the open, unlocked, served wallet.
   */
  async function owner(data: Record<string, unknown>): Promise<unknown> {
    const wallet = deps.wallet();
    if (!wallet || data['walletId'] !== wallet.id) throw new AgentSettingsError('WRONG_WALLET');
    const flag = await deps.flagOn();
    const action = data['action'];
    // `required`: the password is not offered. `unknown`: because the rule could not be read.
    const phone = async () => {
      const rule = await ruleOf(wallet.id);
      return { available: deps.phone.available(), required: rule !== 'not_required', unknown: rule === 'unknown' };
    };

    /** What each app has of its own, by pairing id. An app with nothing of its own is not listed. */
    async function ownSettings(routed: boolean): Promise<Record<string, AppSettings>> {
      const found: Record<string, AppSettings> = {};
      const entry = (id: string): AppSettings => (found[id] ??= { askOn: null, limits: null, limitsUnreadable: false });
      for (const [id, stored] of await ownLimits(wallet!.id)) {
        try {
          entry(id).limits = readLimits(stored, wallet!.networkId);
        } catch {
          entry(id).limitsUnreadable = true;
        }
      }
      // Told only while the approval route is on, as the wallet's own setting is.
      const prefix = appRoutePrefix(wallet!.id);
      if (routed) {
        for (const [key, stored] of await deps.kv.entries(prefix)) {
          if (isAskMode(stored)) entry(key.slice(prefix.length)).askOn = stored;
        }
      }
      return found;
    }

    async function listed() {
      let limits: ProposalLimits | null = null;
      let limitsUnreadable = false;
      try {
        limits = await limitsOf(wallet!);
      } catch {
        limitsUnreadable = true;
      }
      // The setting, while the approval route is on; null while it is off, and the page draws none.
      const routed = await deps.routeOn().catch(() => false);
      const routeNow = routed ? await routeView(wallet!) : null;
      return {
        flag, supported: wallet!.supported, password: wallet!.password,
        // Whether the page may offer a PassKey approval here: a PassKey wallet, and the route on.
        passkey: routed && wallet!.passkey,
        proposals: (await load(wallet!)).map(viewOf), limits, limitsUnreadable,
        phone: await phone(), route: routeNow,
        // The wallet's limits and setting above are every app's; these are the apps that have their own.
        apps: await ownSettings(routed),
      };
    }
    /** The app a setting is for: undefined for the wallet's own, which every app uses that has none. */
    const appOf = (): string | undefined => {
      const raw = data['pairingId'];
      if (raw === undefined) return undefined;
      if (!isPairingId(raw)) throw new AgentSettingsError('BAD_REQUEST');
      return raw;
    };
    if (action === 'list') {
      // The page reads the list every few seconds while it is open: a reason to look again.
      void look(wallet).catch(() => undefined);
      return listed();
    }

    // Where requests ask: the owner's own choice, one of the four modes, or null for "not chosen".
    // With `pairingId` it is that one app's, and null puts the app back on the wallet's setting.
    if (action === 'askOn') {
      if (!(await deps.routeOn())) throw new AgentSettingsError('NOT_AVAILABLE');
      const app = appOf();
      const key = app === undefined ? proposalRouteKey(wallet.id) : appRouteKey(wallet.id, app);
      const mode = data['mode'];
      if (mode === null) await deps.kv.remove(key);
      else if (isAskMode(mode)) await deps.kv.set(key, mode);
      else throw new AgentSettingsError('BAD_REQUEST');
      // A request that waits here goes where the new setting says.
      void look(wallet).catch(() => undefined);
      return listed();
    }

    // The limits: the wallet's, or with `pairingId` that one app's own. An app's own may be taken
    // away (null), which puts it back on the wallet's; "no limit" of its own is kept as such,
    // because for an app only an absent entry means "the wallet's".
    if (action === 'limits') {
      const app = appOf();
      if (app !== undefined && data['limits'] === null) {
        await deps.kv.remove(appLimitsKey(wallet.id, app));
      } else {
        let limits: ProposalLimits;
        try {
          limits = readLimits(data['limits'], wallet.networkId);
        } catch {
          throw new AgentSettingsError('BAD_REQUEST');
        }
        if (app !== undefined) await deps.kv.set(appLimitsKey(wallet.id, app), limits);
        else if (limits.perPayment === null && limits.perDay === null && limits.recipients.length === 0) await deps.kv.remove(proposalLimitsKey(wallet.id));
        else await deps.kv.set(proposalLimitsKey(wallet.id), limits);
      }
      turnedAway.clear();
      // An open request that the limits it is now judged by refuse is over: the owner's later word
      // wins over a review they have not answered, on the computer or on the phone. Each request
      // is judged by its own app's limits (`judged`), so saving one app's leaves the others'
      // requests alone. Newest first, so that of several that pass the day's limit only apart, the
      // oldest stay.
      await update(wallet, async (records) => {
        for (const record of [...records].sort((a, b) => b.createdAt - a.createdAt)) {
          if (record.state !== 'awaiting') continue;
          let refused = true;
          try {
            const { limits, counted } = await judged(wallet, record.pairingId, records.filter(r => r !== record));
            refused = overLimit(limits, record.to, BigInt(record.amount), counted);
          } catch {
            // Limits that cannot be read refuse everything.
          }
          if (refused) over(record);
        }
      });
      return listed();
    }

    const proposalId = data['proposalId'];
    if (typeof proposalId !== 'string') throw new AgentSettingsError('BAD_REQUEST');

    if (action === 'reject') {
      // Works with the flag off too: an open request can always be refused.
      await update(wallet, (records) => {
        const record = records.find(r => r.id === proposalId);
        if (!record || record.state !== 'awaiting') throw new AgentSettingsError('EXPIRED');
        over(record);
      });
      return listed();
    }

    if (action !== 'approve' && action !== 'phone' && action !== 'transaction' && action !== 'witness') throw new AgentSettingsError('BAD_REQUEST');
    if (!flag) throw new AgentSettingsError('NOT_AVAILABLE');
    if (!wallet.supported) throw new AgentSettingsError('WALLET_NOT_SUPPORTED');
    const record = (await load(wallet)).find(r => r.id === proposalId);
    if (!record || record.state !== 'awaiting' || record.reviewId !== data['reviewId']) throw new AgentSettingsError('EXPIRED');
    // A request of a pairing that may no longer propose is over, whoever asks to approve it.
    if (!(await deps.pairingNow(record.pairingId))) {
      await end(wallet, proposalId);
      throw new AgentSettingsError('EXPIRED');
    }

    if (action === 'phone') {
      if (!deps.phone.available()) throw new AgentSettingsError('PHONE_UNAVAILABLE');
      if (busy.has(proposalId)) throw new AgentSettingsError('BUSY');
      // Not awaited: the phone may take minutes, and the page reads the list meanwhile.
      void askPhone(wallet, proposalId, record.pairingId).catch(() => undefined);
      return listed();
    }

    // A PassKey wallet's approval on this computer. The page signs, because the PassKey prompt
    // that opens the key runs in a page: it fetches the bytes stored for this review
    // (`transaction`), has the wallet's ordinary signer sign them, and hands the witness set back
    // (`witness`). Neither message carries key material. What comes back is taken exactly as the
    // phone's answer is: only signatures by this request's own keys over the STORED transaction
    // count, so a page that signed anything else has approved nothing, and `finish` asks once
    // more what allows the payment. Only with the approval route on, for a PassKey wallet, and
    // never against a policy that leaves only the phone or cannot be read.
    if (action === 'transaction' || action === 'witness') {
      if (!(await deps.routeOn().catch(() => false))) throw new AgentSettingsError('NOT_AVAILABLE');
      if (!wallet.passkey) throw new AgentSettingsError('WALLET_NOT_SUPPORTED');
      const allowed = await ruleOf(wallet.id);
      if (allowed !== 'not_required') throw new AgentSettingsError(policyStop(allowed));
      // The bytes are no secret (they go on chain), and the page is already shown what they pay.
      if (action === 'transaction') return { txCbor: record.txCbor };
      const witness = data['witnessSetCbor'];
      if (typeof witness !== 'string' || witness.length === 0 || witness.length > MAX_WITNESS_HEX || !/^(?:[0-9a-f]{2})+$/i.test(witness)) {
        throw new AgentSettingsError('BAD_REQUEST');
      }
      if (busy.has(proposalId)) throw new AgentSettingsError('BUSY');
      hold(proposalId);
      let handed: Map<string, string>;
      try {
        try {
          handed = await requiredSignatures(record.txCbor, witness, new Set(record.signers));
        } catch {
          throw new AgentSettingsError('SIGN_FAILED');
        }
      } finally {
        release(proposalId);
      }
      const held = await finish(wallet, record, handed, 'passkey');
      if (held) throw new AgentSettingsError(held);
      return listed();
    }

    // No spending password opens this wallet's key (a PassKey wallet): whatever a page sends as
    // one, the signer is not asked. Its requests are approved on the phone, or here with a
    // PassKey prompt (above).
    if (!wallet.password) throw new AgentSettingsError('WALLET_NOT_SUPPORTED');
    // Before the password is even asked of the signer: a rule that cannot be read holds it back
    // like one that requires a trusted device.
    const rule = await ruleOf(wallet.id);
    if (rule !== 'not_required') throw new AgentSettingsError(policyStop(rule));
    const password = data['password'];
    if (typeof password !== 'string' || password.length === 0) throw new AgentSettingsError('BAD_REQUEST');
    if (busy.has(proposalId)) throw new AgentSettingsError('BUSY');
    hold(proposalId);
    let signatures: Map<string, string>;
    try {
      try {
        signatures = await requiredSignatures(record.txCbor, await deps.sign(record.txCbor, password), new Set(record.signers));
      } catch {
        throw new AgentSettingsError('SIGN_FAILED');
      }
    } finally {
      release(proposalId);
    }
    // Signing took a moment: `finish` asks again what allows this payment, as it is now.
    const stop = await finish(wallet, record, signatures, 'password');
    if (stop) throw new AgentSettingsError(stop);
    return listed();
  }

  /** A wallet is being deleted: its proposals, limits and setting go with it, each app's own included. */
  async function forgetWallet(walletId: number): Promise<void> {
    // What still waited ends with the wallet: its alerts go too.
    const stored = await deps.kv.get<unknown>(proposalsKey(walletId));
    const waited = (Array.isArray(stored) ? stored.filter(isRecord) : []).filter(r => r.state === 'awaiting').map(r => r.id);
    await deps.kv.remove(proposalsKey(walletId));
    alerted([], waited);
    await deps.kv.remove(proposalLimitsKey(walletId));
    await deps.kv.remove(proposalRouteKey(walletId));
    for (const prefix of [appLimitsPrefix(walletId), appRoutePrefix(walletId)]) {
      for (const [key] of await deps.kv.entries(prefix)) await deps.kv.remove(key);
    }
  }

  /** Removes the apps' own entries that `gone` names by pairing id, in every wallet. */
  async function dropOwn(gone: (pairingId: string) => boolean): Promise<void> {
    await deps.kv.transaction(async () => {
      for (const prefix of [APP_LIMITS_PREFIX, APP_ROUTE_PREFIX]) {
        for (const [key] of await deps.kv.entries(prefix)) {
          const app = appOfKey(key, prefix);
          if (app !== null && gone(app)) await deps.kv.remove(key);
        }
      }
    });
  }

  /** A pairing was removed: what it had of its own goes with it. */
  const forgetPairing = (pairingId: string): Promise<void> => dropOwn(app => app === pairingId);

  /**
   * Drops what was kept for a pairing that is not there any more (one that expired unseen), given
   * the ids of the live ones. Asked before a new pairing is made, so that none ever starts with
   * the limits or the setting of an earlier one that had its id.
   */
  const keepPairings = (live: readonly string[]): Promise<void> => dropOwn(app => !live.includes(app));

  /** Ends every proposal still waiting for the owner that `which` names, in every wallet's list. */
  async function cancel(which: (record: ProposalRecord) => boolean): Promise<void> {
    // What it ended no longer waits: the owner's alerts for it go, once the write is in. This
    // write does not go through `update`, so it tells them itself.
    const ended: string[] = [];
    await deps.kv.transaction(async () => {
      ended.length = 0;
      for (const [key, value] of await deps.kv.entries(PROPOSALS_PREFIX)) {
        if (!Array.isArray(value)) continue;
        const records = value.filter(isRecord);
        const here: string[] = [];
        for (const record of records) {
          if (record.state !== 'awaiting' || !which(record)) continue;
          over(record);
          here.push(record.id);
        }
        if (here.length) {
          await deps.kv.set(key, records);
          ended.push(...here);
        }
      }
    });
    alerted([], ended);
  }

  /** A pairing was removed or lost the permission: what it asked for and nobody answered yet is over. */
  const cancelPairing = (pairingId: string): Promise<void> => cancel(record => record.pairingId === pairingId);

  /**
   * The wallet was locked, switched or logged out, or the connector was switched off: every
   * request still waiting is over, and an approval that comes back for one is not used.
   */
  const cancelAll = (): Promise<void> => cancel(() => true);

  return { propose, status, owner, look, forgetWallet, forgetPairing, keepPairings, cancelPairing, cancelAll };
}

export type Proposals = ReturnType<typeof createProposals>;
export { removeProposalRecords };
