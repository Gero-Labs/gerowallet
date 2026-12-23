// Background message-router trust boundary (pure, unit-tested).
//
// The router dispatches options-context messages on a `sender` STRING in the
// message body. That string is not a trust signal: the content script runs in
// every frame of every page, inside the page's renderer process, so code with
// content-script privileges (e.g. a compromised renderer) can send any body it
// likes with the extension's own sender.id. The options channel is therefore
// DEFAULT-DENY: a message is dispatched only when the REAL
// chrome.runtime.MessageSender is one of this extension's own pages, or the
// method is explicitly allowlisted for the content script below.

import { AGENT_BRIDGE_MESSAGES } from './agentBridgeMessages';
import { VAULT_INVITE_MESSAGES } from './vaultInviteMessages';
import { VAULT_PROPOSAL_MESSAGES } from './vaultProposalMessages';

/**
 * Options-context methods that are especially sensitive. Since the channel is
 * default-deny these are already page-only; the list is kept as a tripwire so
 * none of them can ever be added to CONTENT_SCRIPT_OPTIONS_METHODS (asserted in
 * senderTrust.spec.ts and services/cip45/authorization.spec.ts).
 */
export const EXTENSION_PAGE_ONLY_METHODS = new Set<string>([
  // Bitcoin hardware Send: builds and broadcasts the wallet's own payment.
  'BITCOIN_PREPARE_SEND',
  'BITCOIN_SUBMIT_SEND',
  // Replaces one of the wallet's own pending Bitcoin sends with a higher fee.
  'BITCOIN_SPEED_UP_QUOTE',
  'BITCOIN_SPEED_UP',
  'BITCOIN_PREPARE_SPEED_UP',
  // Signs a message with one of the wallet's own Bitcoin addresses (Sign and verify screen).
  'BITCOIN_SIGN_MESSAGE',
  // Silent payment receiving: the address and turning it on (the scan key never leaves the worker).
  'BITCOIN_SP_STATUS',
  'BITCOIN_SP_ENABLE',
  'BITCOIN_SP_DISABLE',
  'CIP45_BEGIN_SESSION',
  'CIP45_END_SESSION',
  'CIP45_VALIDATE_SESSION',
  'CIP45_INVOKE',
  'CIP45_UPDATE_SESSION',
  'SET_REMOTE_SIGNING_ENABLED',
  'SET_CROSS_DEVICE_POLICY',
  'TRUST_CROSS_DEVICE',
  'UNTRUST_CROSS_DEVICE',
  'REQUEST_CROSS_DEVICE_SIGNATURE',
  'PRODUCE_DEVICE_REGISTER_PROOF',
  'SUPPORT_CHAT_AUTH',
  // Signs and submits a SOL transfer from the logged wallet.
  'SEND_SOLANA',
  'SEND_SOLANA_TOKEN',
  'SOLANA_TOKEN_SEND_QUOTE',
  'PREPARE_SOLANA_SEND',
  'SUBMIT_SOLANA_SEND',
  'SIGN_SOLANA_MESSAGE',
  'SIGN_SOLANA_TRANSACTION',
  'SOLANA_SEND_QUOTE',
  // Native staking from the logged Solana account (chrome/solanaStake.ts).
  'SOLANA_STAKE_QUOTE',
  'SOLANA_STAKE',
  'PREPARE_SOLANA_STAKE',
  // Push notifications: subscribe / register / unregister this browser and its wallets.
  'NOTIFY_SET_BROWSER_ENABLED',
  'NOTIFY_ENABLE_WALLET',
  'NOTIFY_DISABLE_WALLET',
  'NOTIFY_ENSURE_VAULT_DEVICE',
  'NOTIFY_SET_VAULT_FINDABLE',
  'NOTIFY_SET_PREFS',
  'NOTIFY_WALLET_REMOVED',
  'NOTIFY_INBOX_READ',
  'NOTIFY_INBOX_CLEAR',
  'NOTIFY_INBOX_SETTLE',
  'NOTIFY_WATCH_ORDERS',
  // Registers a Gero market listing of the logged wallet for sale alerts (market dialogs).
  'NOTIFY_WATCH_LISTINGS',
  'NOTIFY_INTRO_ANSWER',
  // Broadcast announcements: refresh, read marks, banner dismissal and which kinds are wanted.
  // None carries content, but a web page must not be able to mark Gero's notices read or switch
  // them off behind the user's back.
  'ANNOUNCEMENTS_REFRESH',
  'ANNOUNCEMENT_READ',
  'ANNOUNCEMENT_DISMISS_BANNER',
  'ANNOUNCEMENTS_SET_PREFS',
  // Anonymous usage counters: a web page must not be able to count itself as the user opening
  // the wallet or report the browser's privacy signals in the user's place.
  'USAGE_PAGE_OPENED',
  // ... or close the onboarding funnel, or count a first send or receive, in the user's place.
  'USAGE_FUNNEL',
  // The rating prompt's count and answers: a web page must not be able to ask or silence it.
  'RATING_PROMPT',
  // Starts Gero Prover on this computer, runs a test proof in it, switches its graphics
  // processor and deletes its key files: the Proof server page's controls, never a web page's.
  'GERO_PROVER',
  // Part of signing: only the wallet's own pages sign (Ledger, Keystone, Trezor over WebUSB).
  'CIP113_SIGN_PREFLIGHT',
  // Trezor signing in the worker; like the preflight, it honours the CIP-113 Send allowance.
  'TREZOR',
  // Builds the one CIP-113 transfer the worker will sign (Gero's own Send).
  'CIP113_PREPARE_TRANSFER',
  // Builds the one legacy-marketplace cancel the wallet will sign (NFT rescue).
  'LEGACY_LISTING_PREPARE_CANCEL',
  // Builds the one Gero Drops claim the wallet will sign, and registers it for that signature.
  'DROPS_PREPARE_CLAIM',
  // Build the one Gero market transaction (list, reprice, cancel, buy, migrate) the wallet will
  // sign, and grant the one signing allowance for it.
  'NFT_MARKET_PREPARE_LIST',
  'NFT_MARKET_PREPARE_REPRICE',
  'NFT_MARKET_PREPARE_CANCEL',
  'NFT_MARKET_PREPARE_BUY',
  'NFT_MARKET_PREPARE_MIGRATE',
  // Submit API (Settings > Advanced): where the wallet sends its signed transactions, and the auth header value.
  'SET_SUBMIT_API',
  'TEST_SUBMIT_API',
  'CLEAR_SUBMIT_API',
  // GeroVault: the wallet's CIP-1854 account key, and its signature on a vault spend. Both take the
  // spending password and open the root key in the worker (gerovaultHandlers.ts).
  'GEROVAULT_DERIVE_ACCOUNT_KEY',
  'GEROVAULT_SIGN_VAULT_BUNDLE',
  'GEROVAULT_LEDGER_SIGN_PREPARE',
  'GEROVAULT_LEDGER_SIGN_BEGIN',
  'GEROVAULT_LEDGER_SIGN_FINISH',
  'GEROVAULT_KEYSTONE_SIGN_PREPARE',
  'GEROVAULT_KEYSTONE_SIGN_BEGIN',
  'GEROVAULT_KEYSTONE_SIGN_FINISH',
  'GEROVAULT_TREZOR_SIGN_PREPARE',
  'GEROVAULT_TREZOR_SIGN_BEGIN',
  'GEROVAULT_TREZOR_SIGN_FINISH',
  'GEROVAULT_ANNOUNCE_DREP_KEY',
  // GeroVault invitations: the device invite secret, the vault key behind the spending password,
  // and this device's voice on gero-sync (vaultInviteHandlers.ts).
  ...VAULT_INVITE_MESSAGES,
  // GeroVault proposals: this device's keys open them, the wallet's vault key signs them behind
  // its spending password, and this device speaks in a vault room (vaultProposalHandlers.ts).
  ...VAULT_PROPOSAL_MESSAGES,
  // The AI assistant connector: makes and removes pairings (a pairing reads wallet data) and
  // changes what each may read (agentBridge/settings.ts).
  ...AGENT_BRIDGE_MESSAGES,
  // Gero's fee station: seals a send with the wallet's key and spends a voucher of the user's
  // daily allowance. A web page must not be able to do either.
  'MIDNIGHT_STATION_STATUS',
  'MIDNIGHT_STATION_SEAL',
  'MIDNIGHT_STATION_REDEEM',
  // Midnight P2P swap: seals offers and completes them with the wallet's key, spends its DUST,
  // and reads or rewrites its offer records. A web page must not be able to do any of it.
  'MIDNIGHT_SWAP_MAKE_OFFER',
  'MIDNIGHT_SWAP_INSPECT_OFFER',
  'MIDNIGHT_SWAP_TAKE_OFFER',
  'MIDNIGHT_SWAP_WITHDRAW_OFFER',
  'MIDNIGHT_SWAP_LIST_OFFERS',
  'MIDNIGHT_SWAP_MARK_LISTED',
]);

/**
 * This extension's identity as the runtime reports it: its id, and the root of
 * its own page URLs (`chrome-extension://<id>/`). The root is read from
 * `runtime.getURL('')` rather than assembled from the id, so the check follows
 * whatever the browser actually serves the pages from.
 */
export interface OwnExtension {
  id: string | undefined;
  root: string | undefined;
}

/** The running extension's identity (empty, so every check fails closed, outside an extension). */
export function ownExtension(): OwnExtension {
  const runtime = typeof chrome !== 'undefined' ? chrome.runtime : undefined;
  let root: string | undefined;
  try { root = runtime?.getURL?.(''); } catch { root = undefined; }
  return { id: runtime?.id, root };
}

const EXTENSION_PAGE_SCHEMES = new Set(['chrome-extension:']);

/** `<scheme>://<host>/` for a well-formed extension root, else null. */
function normalizedRoot(root: string | undefined): string | null {
  if (!root) return null;
  let parsed: URL;
  try { parsed = new URL(root); } catch { return null; }
  if (!EXTENSION_PAGE_SCHEMES.has(parsed.protocol) || !parsed.host || parsed.pathname !== '/') return null;
  return `${parsed.protocol}//${parsed.host}/`;
}

/**
 * True only for a message from one of this extension's own pages (popup, options,
 * side panel, in a tab or not). The reliable distinguisher from a content script
 * is the URL: an extension page reports a URL/origin under our own extension
 * root, whereas a content script reports the http(s) page URL even though its
 * sender.id is the extension id. (sender.tab is NOT a distinguisher: an
 * extension page opened in a tab, e.g. the dashboard, also carries one.)
 *
 * Also true for this extension's service worker, which reports its own script
 * URL under the same root and no origin or tab (measured in Chromium, 2026-11):
 * a page uses this to accept only what the worker or another own page sent.
 *
 * `own` is passed in (`ownExtension()` at the call site) so this stays pure.
 */
export function isOwnExtensionPageSender(
  sender: chrome.runtime.MessageSender | undefined,
  own: OwnExtension,
): boolean {
  if (!sender || !own.id || sender.id !== own.id) return false;
  const root = normalizedRoot(own.root);
  if (!root) return false;
  const url = typeof sender.url === 'string' ? sender.url : '';
  const origin = typeof (sender as { origin?: string }).origin === 'string'
    ? (sender as { origin?: string }).origin as string
    : '';
  // The root ends in "/", so another extension's page or a look-alike host
  // prefix never matches.
  return url.startsWith(root) || `${origin}/` === root;
}

/**
 * The only options-context methods the content script (or anything else that is
 * not an extension page) may call. Each entry must be safe to call from a
 * hostile renderer:
 * - WC_PAIR: the user clicked a `wc:` link (content.ts); the handler only opens
 *   the pairing approval UI, it approves nothing, and refuses while the wallet is
 *   locked.
 */
export const CONTENT_SCRIPT_OPTIONS_METHODS: ReadonlySet<string> = new Set<string>([
  'WC_PAIR',
]);

/** Router gate for the options channel: own extension page, or an allowlisted content-script method. */
export function isOptionsSenderAllowed(
  method: string,
  sender: chrome.runtime.MessageSender | undefined,
  own: OwnExtension,
): boolean {
  if (isOwnExtensionPageSender(sender, own)) return true;
  return CONTENT_SCRIPT_OPTIONS_METHODS.has(method) && !EXTENSION_PAGE_ONLY_METHODS.has(method);
}

/**
 * Whether an approval panel bound to `panelTabId` may settle a pending dApp
 * request issued from `requestTabId`. A tab's prompt can only be answered by
 * that tab's panel; tabless requests (NaN, e.g. WalletConnect relay events)
 * are delivered to, and may be settled by, any of our panels.
 */
export function panelMaySettleRequest(requestTabId: number, panelTabId: number): boolean {
  return Number.isNaN(requestTabId) || requestTabId === panelTabId;
}
