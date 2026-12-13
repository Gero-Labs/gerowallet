/**
 * Reviewed constants of the agent connector (docs/superpowers/specs/2026-12-13-agent-connector-design.md).
 *
 * Phase 1 is read-only: an AI assistant (an MCP client) reaches the worker through the
 * `gero-agent` native messaging host and may read what the person allowed. Nothing here can
 * build, sign or submit a transaction.
 */
import { Network } from '@/models/types';

/**
 * Networks the connector answers for. A build-time gate beside the `isAgentAccessEnabled` flag and
 * the person's own switch: a wallet on any other network gets `NETWORK_NOT_ALLOWED`. Empty means
 * the connector answers nothing but `wallet_status`.
 */
export const AGENT_BRIDGE_NETWORKS: readonly string[] = [Network.PREPROD];

/** The native messaging host Chrome starts (`gero-agent host`); its manifest lists only our extension id. */
export const AGENT_HOST_NAME = 'io.gerowallet.agent';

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

/** Most pairings kept at once. */
/** A pairing no assistant used for this long is dropped, like an unused one. */
export const AGENT_PAIRING_IDLE_TTL_MS = 90 * 24 * 60 * 60 * 1000;
/** `lastUsedAt` is rewritten at most this often, so a busy pairing is not a write per frame. */
export const AGENT_PAIRING_TOUCH_MS = 60 * 60 * 1000;
/** A connection must stay up this long before a good answer resets the reconnect backoff. */
export const AGENT_CONNECTION_STABLE_MS = 60 * 1000;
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

/** Reconnect backoff for the native port. */
export const AGENT_RECONNECT_MIN_MS = 5_000;
export const AGENT_RECONNECT_MAX_MS = 5 * 60_000;
