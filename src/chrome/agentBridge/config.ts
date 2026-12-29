/**
 * Reviewed constants of the agent connector (docs/superpowers/specs/2026-12-13-agent-connector-design.md).
 *
 * An AI assistant (an MCP client) runs the Gero bridge (`gero-agent`) on this computer, the worker
 * dials it at `ws://127.0.0.1:<pairing port>`, and the assistant may read what the person allowed.
 * No MCP method can sign or submit a transaction. x402 checkout is a separate owner action in the
 * wallet UI, and the assistant can only read its redacted status. Phase 2 (`proposals.ts`, its own
 * flag below) lets an assistant ask the wallet to prepare one payment: the wallet builds it, and
 * only the owner's approval, in Gero or on their paired phone, signs and sends it.
 */

/**
 * No chain or network is named in the connector. Which wallets it serves, and where the owner's
 * x402 checkout exists and under what name, is asked of the wallet's network registry
 * (`utils/networks.ts`: `agentAccessSupport`, `x402Network`), beside the `isAgentAccessEnabled`
 * flag and the person's own switch. A wallet the registry does not serve gets
 * `CHAIN_NOT_SUPPORTED` or `NETWORK_NOT_ALLOWED` (`unservedReason` in `bridge.ts`). Checkout
 * is the only thing in Agentic Wallet that builds a payment; on Mainnet it pays real ADA.
 */

/** The feature flag, read by the worker from the private-store mirror. Default off. */
export const AGENT_ACCESS_FLAG = 'isAgentAccessEnabled';

/**
 * The flag of phase 2, proposals: an assistant asks the wallet to prepare a payment and the owner
 * approves it (`proposals.ts`). Its own flag beside `AGENT_ACCESS_FLAG`, read from the same
 * private-store mirror; both must be on. Default off.
 */
export const AGENT_PROPOSALS_FLAG = 'isAgentProposalsEnabled';

/**
 * The flag of the approval route (docs/superpowers/specs/2026-12-23-agent-approval-route-design.md):
 * where an assistant's payment request asks for the owner's approval. Read from the same
 * private-store mirror, beside the two flags above. Default off, and off the connector behaves
 * exactly as without it. Its first part: a paired app has a name the owner gave it, and a request
 * sent to a phone that understands it says who asked (`SignOrigin`), so the phone shows it in full
 * and the request need not open on the computer first.
 */
export const AGENT_ROUTE_FLAG = 'isAgentApprovalRouteEnabled';

/**
 * The most characters the name of a paired app may have. Forty characters are at most 160 bytes,
 * what a request may carry (`SIGN_ORIGIN_NAME_MAX_BYTES`), and what both phone apps show uncut.
 */
export const AGENT_PAIRING_NAME_MAX = 40;

/**
 * Under the setting Auto, a request that has waited this long unanswered on the computer is sent to
 * the owner's phone as well, and stays open on both. Counted from when the request was stored, so
 * a worker that was restarted in between still does it.
 */
export const AGENT_ROUTE_AUTO_PUSH_MS = 20_000;
/**
 * No input for this many seconds, and the owner is not at the computer (`chrome.idle`): Auto then
 * asks on the phone. A locked screen always counts as away. Chrome takes 15 at the least.
 */
export const AGENT_ROUTE_IDLE_SECONDS = 60;

/** How long a proposal waits for the owner. Past it, it reads as expired. */
export const AGENT_PROPOSAL_TTL_MS = 10 * 60_000;
/**
 * The long wait before a pairing may propose again: after the owner refused it twice in a row
 * (an app that keeps asking must not wear an approval out of anyone), and after the owner's
 * limits, or funds it may not know of, turned it away (so neither can be searched for).
 */
export const AGENT_PROPOSAL_COOLDOWN_MS = 10 * 60_000;
/**
 * The short wait before a pairing may propose again: after a request nobody answered, and after
 * one refusal. The owner who missed a request, or had the assistant put an amount right, asks
 * again at once; ten minutes of "wait" for that was the owner's own complaint (2026-12-29).
 * Only one request of a pairing is open at a time and it stays open `AGENT_PROPOSAL_TTL_MS`, so
 * an app nobody answers still cannot ask more often than that.
 */
export const AGENT_PROPOSAL_RETRY_WAIT_MS = 60_000;
/**
 * After the owner approved a pairing's proposal, that pairing may not propose again for this
 * long: a second request right behind a yes ("it asked again") is how a payment gets approved twice.
 */
export const AGENT_PROPOSAL_APPROVED_WAIT_MS = 60_000;
/**
 * How long after its building a proposed transaction stays valid on chain. Longer than the
 * proposal's own life, so an approval at the last moment can still be included, and short enough
 * that a transaction nobody approved, or whose submission was lost, ends by itself.
 */
export const AGENT_PROPOSAL_VALIDITY_MS = 15 * 60_000;
/**
 * Longest the worker waits for the build. The bridge waits 15 s for the answer to one call
 * (`ANSWER_MS` in gero-agent), so `propose_send` must be answered well inside it.
 */
export const AGENT_PROPOSAL_BUILD_MS = 10_000;
/**
 * How long the phone has to answer once the request is on its screen, as Send's "Sign on another
 * device". A phone that has to be woken first is waited for as long as the request itself is
 * open (`until` in `crossDeviceSigning.service.ts`), and gets a fresh request when it connects.
 */
export const AGENT_PROPOSAL_PHONE_TTL_MS = 180_000;
/**
 * How long a request that asked on the phone only waits there before Gero brings it up on this
 * computer as well. The phone still gets it afterwards, for as long as the request is open.
 */
export const AGENT_PROPOSAL_PHONE_PATIENCE_MS = 120_000;
/** Proposals kept per wallet: the open ones and the most recent settled ones. */
export const AGENT_PROPOSAL_HISTORY = 30;
/** Most addresses in the owner's list of allowed recipients. */
export const AGENT_PROPOSAL_MAX_RECIPIENTS = 50;

/** Protocol version carried by every frame. */
export const AGENT_PROTOCOL_VERSION = 1;

/** Largest frame the worker reads, in characters of its JSON body. */
export const AGENT_MAX_FRAME_CHARS = 64 * 1024;

/** Reads one pairing may make per rolling minute. */
export const AGENT_READS_PER_MINUTE = 30;

/** A pairing never used by an assistant is dropped after this long. */
export const AGENT_PAIRING_UNUSED_TTL_MS = 10 * 60_000;

/** A pairing no assistant used for this long is dropped, like an unused one. */
export const AGENT_PAIRING_IDLE_TTL_MS = 90 * 24 * 60 * 60 * 1000;
/** `lastUsedAt` is rewritten at most this often, so a busy pairing is not a write per frame. */
export const AGENT_PAIRING_TOUCH_MS = 60 * 60 * 1000;
/** A connection must stay up this long before a good answer resets the reconnect backoff. */
export const AGENT_CONNECTION_STABLE_MS = 60 * 1000;
/** Most pairings kept at once. */
export const AGENT_MAX_PAIRINGS = 5;

/** An unlock prompt nobody answered within this long counts as declined. */
export const AGENT_UNLOCK_PROMPT_MS = 5 * 60_000;
/** After a declined unlock prompt, that pairing may not open another for this long. */
export const AGENT_UNLOCK_COOLDOWN_MS = 10 * 60_000;

/** Activity entries kept per pairing, and for how long. */
export const AGENT_ACTIVITY_MAX_ENTRIES = 500;
export const AGENT_ACTIVITY_MAX_AGE_MS = 90 * 24 * 60 * 60_000;

/** Largest page of `list_transactions`. */
export const AGENT_MAX_TX_PAGE = 50;

/**
 * Most characters the items of one list answer may take as JSON. The bridge drops an answer body
 * above `AGENT_MAX_FRAME_CHARS` without telling the assistant, which then waits until it times
 * out, so a long token list or history page is cut here and says so (`truncated`, `nextCursor`).
 * The rest of the frame's room is for the answer's other fields.
 */
export const AGENT_MAX_LIST_CHARS = AGENT_MAX_FRAME_CHARS - 2048;

/** Reconnect backoff per bridge connection. */
export const AGENT_RECONNECT_MIN_MS = 5_000;
export const AGENT_RECONNECT_MAX_MS = 5 * 60_000;
/**
 * Longest wait between looks at a port where nothing is listening (the AI app is closed). The
 * bridge makes an assistant's first question wait `WAIT_FOR_GERO_MS` (45 s) for this dial, so keep
 * it well below that. A refused loopback connection costs nothing.
 */
export const AGENT_RECONNECT_WAITING_MAX_MS = 20_000;

/**
 * Longest a settings request from a page waits for the worker's startup to have checked the
 * restored session (`startAgentBridge`). Past it the request is answered as if no wallet were open.
 */
export const AGENT_STARTUP_WAIT_MS = 15_000;

/** A bridge that has not finished the handshake within this long is dropped. */
export const AGENT_HANDSHAKE_TIMEOUT_MS = 10_000;

/** Ping interval on a proven connection: an active WebSocket keeps the MV3 worker alive. */
export const AGENT_PING_INTERVAL_MS = 20_000;

/**
 * The worker's alarm that re-dials bridges after the worker was stopped. It exists only while the
 * connector is on and a pairing lives (`service.ts`): it wakes the worker twice a minute, which
 * nobody else should pay for. A logout keeps it (`SYSTEM_ALARMS` in walletStore.ts).
 */
export const AGENT_LINK_ALARM = 'agentBridgeLink';
export const AGENT_LINK_ALARM_MINUTES = 0.5;

/**
 * Oldest bridge the worker serves; an older one is told `outdated` and gets nothing. Raise it only
 * with a reason (a protocol or security fix in the bridge).
 */
export const MIN_BRIDGE_VERSION = '0.2.0';
/** Newest bridge this build knows; Settings suggests an update below it. */
export const RECOMMENDED_BRIDGE_VERSION = '0.3.0';

/** The bridge's npm package, as the pairing steps name it. */
export const AGENT_BRIDGE_PACKAGE = '@gerowallet/agent-bridge';
/** Where the pairing steps send people for the full setup (the package page shows the bridge's README). */
export const AGENT_BRIDGE_GUIDE_URL = 'https://www.npmjs.com/package/@gerowallet/agent-bridge';
