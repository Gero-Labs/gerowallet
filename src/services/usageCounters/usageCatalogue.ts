/**
 * The one allow-list for anonymous usage counters (gero-backend `POST /api/usage/events`).
 *
 * Anti-goals: no identifier of any kind (install, wallet, device or session id, address, stake key, tx id,
 * amount, token name, dApp origin, error message text) and no free text. Every field is from a closed list
 * here, or `version` matching `USAGE_VERSION`. Anything else is dropped before it can be queued.
 *
 * Adding a type, subject, feature key, error code or a value of a context list is a reviewed change and MUST land in the backend's
 * `UsageEventRules` too (it validates again), and in `catalogue.fixture.json`, which the backend copies.
 */

export const USAGE_SURFACES = ['dashboard', 'sidepanel', 'popup', 'worker'] as const;
export const USAGE_CHAINS = ['cardano', 'bitcoin', 'midnight', 'solana', 'none'] as const;
export const USAGE_NETWORKS = ['mainnet', 'testnet', 'none'] as const;
export const USAGE_LOCALES = ['en-US', 'de-DE', 'es-ES'] as const;
/**
 * How the screen an event happened on was reached: the page was opened at that address (`direct`: a new tab,
 * a reload, a restored tab, a link from outside the wallet), through the wallet's menu, its search, a link or
 * button inside the wallet, or the browser's back and forward. `usageSource.ts` works it out.
 */
export const USAGE_SOURCES = ['direct', 'menu', 'search', 'link', 'history'] as const;
/** The browser family, never a version or the user-agent string. A browser that presents itself as Chrome is `chrome`. */
export const USAGE_BROWSERS = ['chrome', 'brave', 'edge', 'opera', 'other'] as const;
/** The operating system family. */
export const USAGE_SYSTEMS = ['windows', 'macos', 'linux', 'chromeos', 'android', 'other'] as const;
/**
 * What an event says about itself when it does not come from a person using the wallet: `test` for a run of the
 * wallet's own tests (`usageTraffic()`). Left off every other event. The backend stores a marked event apart
 * and no product report reads it.
 */
export const USAGE_TRAFFIC = ['test'] as const;
/** The only types that say how their screen was reached; the backend refuses a source on any other. */
export const SOURCE_TYPES = ['feature_open', 'feature_done'] as const;

export type UsageSurface = (typeof USAGE_SURFACES)[number];
export type UsageChain = (typeof USAGE_CHAINS)[number];
export type UsageNetwork = (typeof USAGE_NETWORKS)[number];
export type UsageLocale = (typeof USAGE_LOCALES)[number];
export type UsageSource = (typeof USAGE_SOURCES)[number];
export type UsageBrowser = (typeof USAGE_BROWSERS)[number];
export type UsageSystem = (typeof USAGE_SYSTEMS)[number];
export type UsageTraffic = (typeof USAGE_TRAFFIC)[number];

export const FEATURE_KEYS = [
  'send', 'receive', 'swap', 'stake_delegate', 'governance_vote', 'nft_list', 'nft_buy', 'vault_create', 'vault_sign',
  'dapp_connect', 'dapp_sign', 'walletconnect_pair', 'card_open', 'cashback_open', 'help_open', 'sidepanel_open',
  'account_add', 'hardware_sign', 'wallet_add', 'realfi_open', 'realfi_stake',
] as const;
export const ERROR_CODES = [
  'send_build_failed', 'send_submit_failed', 'hw_refused', 'hw_not_found', 'sync_stalled', 'login_failed',
  'passkey_failed', 'dapp_sign_refused', 'other',
] as const;
export const FUNNEL_TYPES = [
  'onboarding_start', 'network_chosen', 'create_started', 'restore_started', 'hardware_started', 'passkey_chosen',
  'google_chosen', 'phrase_backed_up', 'wallet_ready', 'first_receive_view', 'first_send_done',
] as const;
export const WALLET_READY_METHODS = ['create', 'restore', 'hardware', 'passkey', 'google'] as const;
export const HARDWARE = ['ledger', 'trezor', 'keystone'] as const;
export const NETWORK_CHOSEN_CHAINS = ['cardano', 'bitcoin', 'midnight', 'solana'] as const;
const ACTIVE_TYPES = ['active_day', 'active_week', 'active_month'] as const;
const LIFECYCLE_TYPES = ['installed', 'updated'] as const;

export type FeatureKey = (typeof FEATURE_KEYS)[number];
export type ErrorCode = (typeof ERROR_CODES)[number];
export type WalletReadyMethod = (typeof WALLET_READY_METHODS)[number];
export type HardwareKind = (typeof HARDWARE)[number];
export type UsageActiveType = (typeof ACTIVE_TYPES)[number];

const ERROR_CODE_SET: ReadonlySet<string> = new Set(ERROR_CODES);

/** The catalogue error code `code` names, or `other` for anything else (a message, an object, an unknown code). */
export function errorCodeOf(code: unknown): ErrorCode {
  return typeof code === 'string' && ERROR_CODE_SET.has(code) ? code as ErrorCode : 'other';
}

/** Strict `major.minor.patch` from the manifest: no pre-release suffix, so no build is singled out. */
export const USAGE_VERSION = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/;
/** ISO week of the install (`2026-W50`), or `pre` for an install that predates the counters. */
export const COHORT = /^(\d{4}-W(0[1-9]|[1-4]\d|5[0-3])|pre)$/;

/** What happened. Every type carries exactly the subject the catalogue allows for it. */
export type UsageEventInput =
  | { type: UsageActiveType | 'installed' | 'updated' | 'onboarding_start' | 'passkey_chosen' | 'google_chosen'
      | 'create_started' | 'restore_started' | 'phrase_backed_up' | 'first_receive_view' | 'first_send_done';
      subject?: undefined }
  | { type: 'network_chosen'; subject: (typeof NETWORK_CHOSEN_CHAINS)[number] }
  | { type: 'hardware_started'; subject: HardwareKind }
  | { type: 'wallet_ready'; subject: WalletReadyMethod }
  | { type: 'feature_open' | 'feature_done'; subject: FeatureKey }
  | { type: 'error'; subject: ErrorCode };

/** Where and in what state it happened. Validated like the event. */
export interface UsageContext {
  surface: UsageSurface;
  chain: UsageChain;
  network: UsageNetwork;
  locale: UsageLocale;
  version: string;
  browser: UsageBrowser;
  os: UsageSystem;
  /** Pages only; kept on a feature's open and done and left off everything else. */
  source?: UsageSource;
  /** Set for a test run and for nothing else; kept on every type. */
  traffic?: UsageTraffic;
}

export interface UsageWireEvent {
  type: string;
  subject?: string;
  surface: UsageSurface;
  chain: UsageChain;
  network: UsageNetwork;
  version: string;
  locale: UsageLocale;
  browser: UsageBrowser;
  os: UsageSystem;
  source?: UsageSource;
  traffic?: UsageTraffic;
  cohort?: string;
}

/** Type -> its allowed subjects (`null` = takes none). The backend keeps the same table. */
const SUBJECTS = new Map<string, ReadonlySet<string> | null>([
  ...ACTIVE_TYPES.map((t): [string, null] => [t, null]),
  ...LIFECYCLE_TYPES.map((t): [string, null] => [t, null]),
  ...FUNNEL_TYPES.map((t): [string, ReadonlySet<string> | null] => [t, null]),
  ['network_chosen', new Set<string>(NETWORK_CHOSEN_CHAINS)],
  ['hardware_started', new Set<string>(HARDWARE)],
  ['wallet_ready', new Set<string>(WALLET_READY_METHODS)],
  ['feature_open', new Set<string>(FEATURE_KEYS)],
  ['feature_done', new Set<string>(FEATURE_KEYS)],
  ['error', new Set<string>(ERROR_CODES)],
]);

const SURFACE_SET: ReadonlySet<string> = new Set(USAGE_SURFACES);
const CHAIN_SET: ReadonlySet<string> = new Set(USAGE_CHAINS);
const NETWORK_SET: ReadonlySet<string> = new Set(USAGE_NETWORKS);
const LOCALE_SET: ReadonlySet<string> = new Set(USAGE_LOCALES);
const ACTIVE_SET: ReadonlySet<string> = new Set(ACTIVE_TYPES);
const SOURCE_SET: ReadonlySet<string> = new Set(USAGE_SOURCES);
const BROWSER_SET: ReadonlySet<string> = new Set(USAGE_BROWSERS);
const SYSTEM_SET: ReadonlySet<string> = new Set(USAGE_SYSTEMS);
const SOURCE_TYPE_SET: ReadonlySet<string> = new Set(SOURCE_TYPES);
const TRAFFIC_SET: ReadonlySet<string> = new Set(USAGE_TRAFFIC);

/** Every type with its allowed subjects (sorted), `null` for none. Serialised into `catalogue.fixture.json`. */
export function usageTypeSubjects(): Record<string, string[] | null> {
  const out: Record<string, string[] | null> = {};
  for (const type of [...SUBJECTS.keys()].sort()) {
    const subjects = SUBJECTS.get(type) ?? null;
    out[type] = subjects ? [...subjects].sort() : null;
  }
  return out;
}

/**
 * `mainnet` (any case: the wallet's own values are `Mainnet`, `Preprod`, ...) stays `mainnet`, an empty id
 * (no wallet) is `none`, every other network collapses to `testnet`.
 */
export function networkClass(networkId: string): UsageNetwork {
  if (!networkId) return 'none';
  return networkId.toLowerCase() === 'mainnet' ? 'mainnet' : 'testnet';
}

/**
 * The wire event, or `null` when any part is outside the catalogue. The cohort is kept only on active
 * pings, where it is required; anywhere else it is left off. The source is kept only on a feature's open
 * and done.
 */
export function toUsageWire(event: UsageEventInput, ctx: UsageContext, cohort?: string): UsageWireEvent | null {
  if (!SUBJECTS.has(event.type)) return null;
  const allowed = SUBJECTS.get(event.type) ?? null;
  const subject: unknown = event.subject;
  if (allowed === null ? subject !== undefined : typeof subject !== 'string' || !allowed.has(subject)) return null;
  if (!SURFACE_SET.has(ctx.surface) || !CHAIN_SET.has(ctx.chain) || !NETWORK_SET.has(ctx.network)
    || !LOCALE_SET.has(ctx.locale) || typeof ctx.version !== 'string' || !USAGE_VERSION.test(ctx.version)) return null;
  if (!BROWSER_SET.has(ctx.browser) || !SYSTEM_SET.has(ctx.os)) return null;
  if (ctx.source !== undefined && !SOURCE_SET.has(ctx.source)) return null;
  // A mark that is not a known one is dropped with its event: sent without it, a test run would count as a person.
  if (ctx.traffic !== undefined && !TRAFFIC_SET.has(ctx.traffic)) return null;
  const wire: UsageWireEvent = {
    type: event.type,
    ...(allowed === null ? {} : { subject: subject as string }),
    surface: ctx.surface, chain: ctx.chain, network: ctx.network, version: ctx.version, locale: ctx.locale,
    browser: ctx.browser, os: ctx.os,
    ...(ctx.source !== undefined && SOURCE_TYPE_SET.has(event.type) ? { source: ctx.source } : {}),
    ...(ctx.traffic !== undefined ? { traffic: ctx.traffic } : {}),
  };
  if (ACTIVE_SET.has(event.type)) {
    if (typeof cohort !== 'string' || !COHORT.test(cohort)) return null;
    wire.cohort = cohort;
  }
  return wire;
}
