/**
 * Reviewed constants of the agent connector (docs/superpowers/specs/2026-12-13-agent-connector-design.md).
 *
 * Phase 1 is read-only: an AI assistant (an MCP client) runs the Gero bridge (`gero-agent`) on this
 * computer, the worker dials it at `ws://127.0.0.1:<pairing port>`, and the assistant may read what
 * the person allowed. No MCP method can build, sign or submit a transaction. x402 checkout is
 * a separate owner action in the wallet UI. The assistant can only read its redacted status.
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
