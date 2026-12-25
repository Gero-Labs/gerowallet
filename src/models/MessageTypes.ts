export enum MessageTypes {
  SIGN_DATA = 'SIGN_DATA',
  SIGN_TX = 'SIGN_TX',
  // CIP-103: the transactions of one dApp batch, signed together in the worker (issue 1108)
  SIGN_TXS = 'SIGN_TXS',
  /** Register a Nexus-pool collateral ref the SERVER lent (first-party dust flows),
   *  so SIGN_TX's cosign loop treats a co-sign failure on it as fatal. */
  MARK_NEXUS_LENT = 'MARK_NEXUS_LENT',
  SIGN_BITCOIN_TX = 'SIGN_BITCOIN_TX',
  SIGN_BITCOIN_TX_HARDWARE = 'SIGN_BITCOIN_TX_HARDWARE',
  SEND_BITCOIN = 'SEND_BITCOIN',
  /** Hardware-wallet Send, step 1: the worker builds and remembers the PSBT (chains/bitcoin/bitcoinHardwareSend.ts). */
  BITCOIN_PREPARE_SEND = 'BITCOIN_PREPARE_SEND',
  /** Step 2: broadcast the device-signed PSBT, only the one step 1 built. */
  BITCOIN_SUBMIT_SEND = 'BITCOIN_SUBMIT_SEND',
  /** Whether a pending send can be sped up, and its fees at given rates (chrome/bitcoinSpeedUp.ts). */
  BITCOIN_SPEED_UP_QUOTE = 'BITCOIN_SPEED_UP_QUOTE',
  /** Software wallet: build, sign and broadcast the replacement. */
  BITCOIN_SPEED_UP = 'BITCOIN_SPEED_UP',
  /** Hardware wallet: build the replacement; BITCOIN_SUBMIT_SEND broadcasts it once signed. */
  BITCOIN_PREPARE_SPEED_UP = 'BITCOIN_PREPARE_SPEED_UP',
  SYNC_BITCOIN = 'SYNC_BITCOIN',
  /** Fee per level for a SOL transfer (chrome/solanaSend.ts). */
  SOLANA_SEND_QUOTE = 'SOLANA_SEND_QUOTE',
  /** Gero's own SOL send: the worker checks, signs and submits (chrome/solanaSend.ts). */
  SEND_SOLANA = 'SEND_SOLANA',
  /** What an SPL token send would do (the worker plans and simulates it; nothing is held). */
  SOLANA_TOKEN_SEND_QUOTE = 'SOLANA_TOKEN_SEND_QUOTE',
  /** Gero's own SPL token send from a password or PassKey wallet (chrome/solanaTokenSend.ts). */
  SEND_SOLANA_TOKEN = 'SEND_SOLANA_TOKEN',
  /** Hardware Solana send, step 1: the worker checks and builds the transfer message for the device. */
  PREPARE_SOLANA_SEND = 'PREPARE_SOLANA_SEND',
  /** Hardware Solana send, step 2: the device's signature over that message; the worker submits. */
  SUBMIT_SOLANA_SEND = 'SUBMIT_SOLANA_SEND',
  /** What a Stake, Unstake or Withdraw would do (the worker plans and simulates it; nothing is held). */
  SOLANA_STAKE_QUOTE = 'SOLANA_STAKE_QUOTE',
  /** Stake, Unstake or Withdraw from a password or PassKey wallet (chrome/solanaStake.ts). */
  SOLANA_STAKE = 'SOLANA_STAKE',
  /** Hardware staking, step 1: the worker builds the message; step 2 is SUBMIT_SOLANA_SEND. */
  PREPARE_SOLANA_STAKE = 'PREPARE_SOLANA_STAKE',
  /** Side panel only: sign a dApp's approved `solana:signMessage` bytes with the logged Solana account. */
  SIGN_SOLANA_MESSAGE = 'SIGN_SOLANA_MESSAGE',
  /** Side panel only: sign a dApp transaction the worker previewed (consumes its allowance). */
  SIGN_SOLANA_TRANSACTION = 'SIGN_SOLANA_TRANSACTION',
  SUBMIT_TX = 'SUBMIT_TX',
  REQUEST_CROSS_DEVICE_SIGNATURE = 'REQUEST_CROSS_DEVICE_SIGNATURE',
  // Remote-signing settings (trusted devices + policy) — Security tab
  GET_CROSS_DEVICE_SETTINGS = 'GET_CROSS_DEVICE_SETTINGS',
  GET_CROSS_DEVICE_DEVICES = 'GET_CROSS_DEVICE_DEVICES',
  SET_REMOTE_SIGNING_ENABLED = 'SET_REMOTE_SIGNING_ENABLED',
  SET_CROSS_DEVICE_POLICY = 'SET_CROSS_DEVICE_POLICY',
  // XDP (Cross-Device Proving) serving switches, master and per paired device: read and changed
  // from a Midnight wallet's settings for its Cardano twin (`phoneProving.ts`).
  GET_PHONE_PROVING = 'GET_PHONE_PROVING',
  SET_PHONE_PROVING = 'SET_PHONE_PROVING',
  TRUST_CROSS_DEVICE = 'TRUST_CROSS_DEVICE',
  UNTRUST_CROSS_DEVICE = 'UNTRUST_CROSS_DEVICE',
  PRODUCE_DEVICE_REGISTER_PROOF = 'PRODUCE_DEVICE_REGISTER_PROOF',
  // QR scan-to-pair: mint the QR payload the phone scans; poll the last pair result.
  GET_PAIRING_QR = 'GET_PAIRING_QR',
  GET_PAIRING_STATUS = 'GET_PAIRING_STATUS',
  VERIFY_SPENDING_PASSWORD = 'VERIFY_SPENDING_PASSWORD',
  // "Add account" for a recovery-phrase or Google wallet: the xpub of another of
  // its accounts. Only the public key comes back; see chrome/addAccountKeys.ts.
  DERIVE_ACCOUNT_XPUB = 'DERIVE_ACCOUNT_XPUB',
  /** GeroVault: the wallet's CIP-1854 account public key, from its root key in the background. */
  GEROVAULT_DERIVE_ACCOUNT_KEY = 'GEROVAULT_DERIVE_ACCOUNT_KEY',
  /** GeroVault: the wallet's own witness file for a vault spend, signed in the background. */
  GEROVAULT_SIGN_VAULT_BUNDLE = 'GEROVAULT_SIGN_VAULT_BUNDLE',
  // GV-106: a vault owner's Ledger signs one checked transaction (ledgerSignFlow.ts)
  GEROVAULT_LEDGER_SIGN_PREPARE = 'GEROVAULT_LEDGER_SIGN_PREPARE',
  GEROVAULT_LEDGER_SIGN_BEGIN = 'GEROVAULT_LEDGER_SIGN_BEGIN',
  GEROVAULT_LEDGER_SIGN_FINISH = 'GEROVAULT_LEDGER_SIGN_FINISH',
  // GV-108: the same three steps for a vault owner's Keystone (ledgerSignFlow.ts, walletType Keystone)
  GEROVAULT_KEYSTONE_SIGN_PREPARE = 'GEROVAULT_KEYSTONE_SIGN_PREPARE',
  GEROVAULT_KEYSTONE_SIGN_BEGIN = 'GEROVAULT_KEYSTONE_SIGN_BEGIN',
  GEROVAULT_KEYSTONE_SIGN_FINISH = 'GEROVAULT_KEYSTONE_SIGN_FINISH',
  // GV-107: the same three steps for a vault owner's Trezor (ledgerSignFlow.ts, walletType Trezor)
  GEROVAULT_TREZOR_SIGN_PREPARE = 'GEROVAULT_TREZOR_SIGN_PREPARE',
  GEROVAULT_TREZOR_SIGN_BEGIN = 'GEROVAULT_TREZOR_SIGN_BEGIN',
  GEROVAULT_TREZOR_SIGN_FINISH = 'GEROVAULT_TREZOR_SIGN_FINISH',
  /** GeroVault: this wallet's DRep key announcement for a vault (GV-93), signed in the background. */
  GEROVAULT_ANNOUNCE_DREP_KEY = 'GEROVAULT_ANNOUNCE_DREP_KEY',
  // Live support chat: one-time-per-wallet identity handshake. BG asks Nexus for a
  // nonce, CIP-8 signs the challenge subject with the wallet's STAKE key (same
  // machinery as PRODUCE_DEVICE_REGISTER_PROOF), and returns the pseudonymous
  // Chatwoot identifier + HMAC + display name. Needs spending auth, so the caller
  // supplies password / PRF privateKeyBytes. See chrome/supportChatAuth.ts.
  SUPPORT_CHAT_AUTH = 'SUPPORT_CHAT_AUTH',
  SIGN_WITH_GOOGLE = 'SIGN_WITH_GOOGLE',
  // MPC "Sign in with Google" wallet (Plan D)
  CREATE_MPC_GOOGLE_WALLET = 'CREATE_MPC_GOOGLE_WALLET',
  UNLOCK_MPC_WALLET = 'UNLOCK_MPC_WALLET',
  RECOVER_MPC_GOOGLE_WALLET = 'RECOVER_MPC_GOOGLE_WALLET',
  CHECK_MPC_ENROLLMENT = 'CHECK_MPC_ENROLLMENT',
  DEREGISTER_MPC_ACCOUNT = 'DEREGISTER_MPC_ACCOUNT',
  HAS_MPC_SESSION = 'HAS_MPC_SESSION',
  STORE_MPC_RECOVERY = 'STORE_MPC_RECOVERY',
  REVEAL_MPC_SRP = 'REVEAL_MPC_SRP',
  SET_RECOVERY_PASSWORD = 'SET_RECOVERY_PASSWORD',
  RESTORE = 'RESTORE',
  LOGIN = 'LOGIN',
  LOGOUT = 'LOGOUT',
  LOCK = 'LOCK',
  UNLOCK = 'UNLOCK',
  BACKGROUND_READY = 'BACKGROUND_READY',
  VERIFY_PRE_LOGIN_UNLOCK = 'VERIFY_PRE_LOGIN_UNLOCK',
  RESYNC = 'RESYNC',
  SYNC_VIA_REST = 'SYNC_VIA_REST',
  REFRESH_STAKE_ACCOUNT = 'REFRESH_STAKE_ACCOUNT',
  TREZOR = 'TREZOR',
  REMOVE_PENDING_TRANSACTION = 'REMOVE_PENDING_TRANSACTION',
  CHECK_AUTO_LOCK = 'CHECK_AUTO_LOCK',
  OPEN_SIDE_PANEL = 'OPEN_SIDE_PANEL',
  SET_OPEN_MINI_GERO_ON_CLICK = 'SET_OPEN_MINI_GERO_ON_CLICK',
  BITCOIN_DAPP_SIGN_PSBT = 'BITCOIN_DAPP_SIGN_PSBT',
  BITCOIN_DAPP_SIGN_MESSAGE = 'BITCOIN_DAPP_SIGN_MESSAGE',
  /** The Sign and verify screen: sign a message with one of the wallet's own addresses. */
  BITCOIN_SIGN_MESSAGE = 'BITCOIN_SIGN_MESSAGE',
  BITCOIN_SP_STATUS = 'BITCOIN_SP_STATUS',
  BITCOIN_SP_ENABLE = 'BITCOIN_SP_ENABLE',
  BITCOIN_SP_DISABLE = 'BITCOIN_SP_DISABLE',
  // Pool Operator (SPO)
  SIGN_TX_WITH_POOL_KEYS = 'SIGN_TX_WITH_POOL_KEYS',
  SPO_NODE_FETCH = 'SPO_NODE_FETCH',
  // WalletConnect
  WC_PAIR = 'WC_PAIR',
  WC_APPROVE_SESSION = 'WC_APPROVE_SESSION',
  WC_REJECT_SESSION = 'WC_REJECT_SESSION',
  WC_DISCONNECT_SESSION = 'WC_DISCONNECT_SESSION',
  WC_GET_SESSIONS = 'WC_GET_SESSIONS',
  CIP45_INVOKE = 'CIP45_INVOKE',
  CIP45_BEGIN_SESSION = 'CIP45_BEGIN_SESSION',
  CIP45_END_SESSION = 'CIP45_END_SESSION',
  CIP45_VALIDATE_SESSION = 'CIP45_VALIDATE_SESSION',
  CIP45_UPDATE_SESSION = 'CIP45_UPDATE_SESSION',
  WC_RESPOND_REQUEST = 'WC_RESPOND_REQUEST',
  // Midnight: persist a re-derived publicKey JSON (3 addresses) for an existing
  // Midnight wallet. Used by the legacy-wallet upgrade path when the persisted
  // publicKey is missing the dust address (created before SDK integration).
  UPDATE_MIDNIGHT_PUBLIC_KEY = 'UPDATE_MIDNIGHT_PUBLIC_KEY',
  // Midnight: sign a list of intent-hash segments with the user's role-derived
  // key (NightExternal for unshielded, Zswap for shielded). Browser passes raw
  // segment bytes; BG decrypts the mnemonic, derives the role key, signs each
  // segment (BIP-340), wipes the key, returns signatures. The SDK's signSegment
  // callback is implemented as a thin wrapper around this BG round-trip.
  SIGN_MIDNIGHT_SEGMENTS = 'SIGN_MIDNIGHT_SEGMENTS',
  // Midnight: take the unproven unshielded NIGHT-transfer tx Nexus built,
  // add DUST fee inputs locally (needs the user's real dust secret to derive
  // spend nullifiers), sign each input with NightExternal, return the
  // signed-but-unproven hex. Sidecar's /tx/finalize then proves + binds +
  // submits. The build step (NIGHT input/output/change) is on Nexus because
  // those UTxOs are public; the indexer-backed view there is canonical.
  BALANCE_AND_SIGN_MIDNIGHT_UNSHIELDED_TX = 'BALANCE_AND_SIGN_MIDNIGHT_UNSHIELDED_TX',
  // Midnight: build + sign a shielded NIGHT transfer entirely in BG. Unlike
  // unshielded, shielded notes are encrypted to the user's Zswap viewing key
  // so only the wallet can build the tx. BG: decrypts mnemonic, derives
  // ZswapSecretKeys, runs ShieldedWallet.transferTransaction, returns
  // signed-but-unproven tx hex. Markers: SignatureEnabled / PreProof /
  // PreBinding. Sidecar's /tx/prove-and-submit takes it from there.
  //
  // Privacy: the returned hex carries witness data linking the user's notes
  // to this spend. Caller (UI) must surface the explicit consent for routing
  // it through Gero Cloud proving — see ShieldedProvingConsentDialog.
  BUILD_AND_SIGN_MIDNIGHT_SHIELDED_TX = 'BUILD_AND_SIGN_MIDNIGHT_SHIELDED_TX',
  START_MIDNIGHT_PRIVATE_SYNC = 'START_MIDNIGHT_PRIVATE_SYNC',
  // Midnight: build + sign the SHIELD direction of a shield/unshield
  // conversion (public NIGHT -> private/shielded NIGHT, always between the
  // wallet's OWN two addresses — no recipient field). BG merges a
  // Nexus-built unshielded half (swap mode) with a client-side
  // ShieldedWallet.initSwap shielded half, balances DUST once against the
  // combined tx, and returns signed-but-unproven hex by default (or
  // finalized hex when `proving` is supplied). Unshield is
  // not wired yet (ground rule 16).
  BUILD_AND_SIGN_MIDNIGHT_SHIELD_TX = 'BUILD_AND_SIGN_MIDNIGHT_SHIELD_TX',
  // Midnight: record the user's consent to ship shielded-tx witness data to
  // Gero Cloud for proving. Browser routes the consent click here so BG can
  // persist + broadcast to every connected browser context (the user
  // accepting in options should also unlock the popup's send dialog).
  ACCEPT_MIDNIGHT_SHIELDED_PROVING_CONSENT = 'ACCEPT_MIDNIGHT_SHIELDED_PROVING_CONSENT',
  // Midnight: persist the user's proof-server preference (Gero Cloud vs a
  // local self-hosted docker proof server). Browser routes the Settings UI's
  // proof-server section here so BG can persist + broadcast to every
  // connected browser context, mirroring ACCEPT_MIDNIGHT_SHIELDED_PROVING_CONSENT
  // above. See midnightStore.setProofServer.
  SET_MIDNIGHT_PROOF_SERVER = 'SET_MIDNIGHT_PROOF_SERVER',
  /** Gero Prover (desktop helper for Midnight proofs): status and controls. Extension pages only. */
  GERO_PROVER = 'GERO_PROVER',
  // Midnight: submit a fully-signed (and proven, for shielded) transaction via
  // Nexus's /tx/submit relay. Nexus forwards to the Midnight RPC node and
  // returns the txHash + status (Submitted / InBlock / Finalized).
  SUBMIT_MIDNIGHT_TX = 'SUBMIT_MIDNIGHT_TX',
  // Midnight: retrieve the wallet's publicKeyHex + addressHex needed by the
  // Nexus sidecar for seedless wallet construction. Fast path: returns cached
  // values from the wallet record without decryption. Slow path (legacy wallets
  // that were created before this field was stored): decrypts mnemonic once,
  // derives the keys, persists them back to DB, returns them.
  GET_MIDNIGHT_WALLET_KEYS = 'GET_MIDNIGHT_WALLET_KEYS',
  // Midnight: sign + submit a Cardano-side DUST registration tx using the
  // wallet's same mnemonic. The wallet has both Midnight and CIP-1852 Cardano
  // keys derived from one BIP39 phrase (matching the reference implementation). This BG message:
  //   1. Decrypts the mnemonic (password or PRF secret).
  //   2. Derives the Cardano payment key at CIP-1852 / 1815' / account / 0 / 0.
  //   3. Signs the supplied Cardano tx CBOR with that key.
  //   4. Submits the signed tx to the Cardano network corresponding to the
  //      Midnight wallet's network (midnight-preview → cardano-preview, etc.).
  // Returns the tx hash. Used by `DustRegistrationDialog` for native registration.
  SIGN_AND_SUBMIT_DUST_REGISTRATION_TX = 'SIGN_AND_SUBMIT_DUST_REGISTRATION_TX',
  // Midnight: force a full re-sync from block 0. Clears both halves of the warm
  // state (gero-sync WS cursor + store snapshot, and the persisted SDK
  // wallet-state blobs) so a stuck/stale local view can be recovered without
  // reinstalling. User-triggered from the portfolio page's reset action;
  // delegates to `midnightSyncService.forceResync()` (BG-side, where the WS lives).
  RESYNC_MIDNIGHT = 'RESYNC_MIDNIGHT',
  // Insert a locally-known pending Midnight tx into the store immediately after
  // submit, so the send shows in history without waiting for gero-sync to index
  // and push it back. Deduplicated by hash: the confirmed entry from gero-sync
  // replaces it when it arrives.
  ADD_MIDNIGHT_PENDING_TX = 'ADD_MIDNIGHT_PENDING_TX',
  DISMISS_MIDNIGHT_PENDING_TX = 'DISMISS_MIDNIGHT_PENDING_TX',
  CHECK_MIDNIGHT_PENDING_TX = 'CHECK_MIDNIGHT_PENDING_TX',
  // DApp Connector: called by DAppOverlay.vue's Midnight signData branch
  // (side-panel bundle, after the user approves + authenticates) to actually
  // sign the dapp's data with the mandatory midnight_signed_message: prefix.
  // See walletBg.signMidnightConnectorData.
  SIGN_MIDNIGHT_CONNECTOR_DATA = 'SIGN_MIDNIGHT_CONNECTOR_DATA',
  // DApp Connector balanceUnsealedTransaction: the side panel hands the
  // dapp's proven, unbound tx + the user's credential to the background,
  // which funds, fee-pays, signs and seals it (walletBg.balanceMidnightConnectorTransaction).
  BALANCE_MIDNIGHT_CONNECTOR_TX = 'BALANCE_MIDNIGHT_CONNECTOR_TX',
  // Side panel → background: build, sign and seal the DApp Connector
  // `makeIntent` swap intent the user approved. The worker re-validates the
  // request and answers `{ tx, segmentId }`.
  BUILD_MIDNIGHT_CONNECTOR_INTENT = 'BUILD_MIDNIGHT_CONNECTOR_INTENT',
  // Gero's fee station (Gero pays the DUST fee of a send for an ADA staker, midnightStation.ts).
  // STATUS: can it be offered (no credential). SEAL: check, sign and seal the send with no fee,
  // getting the day's vouchers first when none is held. REDEEM: spend one voucher on the sealed bytes.
  MIDNIGHT_STATION_STATUS = 'MIDNIGHT_STATION_STATUS',
  MIDNIGHT_STATION_SEAL = 'MIDNIGHT_STATION_SEAL',
  MIDNIGHT_STATION_REDEEM = 'MIDNIGHT_STATION_REDEEM',
  // Direct P2P swap of public Midnight tokens (midnightSwap9.ts), extension pages only.
  // MAKE: seal an offer from the logged wallet's coins (payFees false) and record it.
  // INSPECT: read an offer's terms from its bytes, for the taker. TAKE: complete a reviewed
  // offer, pay the DUST fee and submit. WITHDRAW: re-send the offered coins to the wallet
  // itself. LIST: the wallet's own offers with their status. LISTED: note an offer as listed with Gero.
  MIDNIGHT_SWAP_MAKE_OFFER = 'MIDNIGHT_SWAP_MAKE_OFFER',
  MIDNIGHT_SWAP_INSPECT_OFFER = 'MIDNIGHT_SWAP_INSPECT_OFFER',
  MIDNIGHT_SWAP_TAKE_OFFER = 'MIDNIGHT_SWAP_TAKE_OFFER',
  MIDNIGHT_SWAP_WITHDRAW_OFFER = 'MIDNIGHT_SWAP_WITHDRAW_OFFER',
  MIDNIGHT_SWAP_LIST_OFFERS = 'MIDNIGHT_SWAP_LIST_OFFERS',
  MIDNIGHT_SWAP_MARK_LISTED = 'MIDNIGHT_SWAP_MARK_LISTED',
  // Sent by ChangePasswordDialog after a spending-password change. The DB
  // ciphertext is rotated, but the in-memory copies still hold the OLD blob:
  // the background WalletBg (used to sign) and walletStore.loggedWallet (used to
  // reveal the seed). The BG handler re-reads the fresh record and refreshes both
  // — WalletStore.setLoggedWallet broadcasts the new blob back to the options
  // store too — so the OLD password stops working immediately, no re-login.
  REFRESH_LOGGED_WALLET_SECRET = 'REFRESH_LOGGED_WALLET_SECRET',
  // Push notifications (handover B2). The worker owns every subscription and every
  // signed call; the UI only asks. Mutating ones are extension-page-only (senderTrust).
  NOTIFY_GET_STATE = 'NOTIFY_GET_STATE',
  NOTIFY_SET_BROWSER_ENABLED = 'NOTIFY_SET_BROWSER_ENABLED',
  NOTIFY_ENABLE_WALLET = 'NOTIFY_ENABLE_WALLET', // carries auth (password | privateKeyBytes) for the proof
  NOTIFY_DISABLE_WALLET = 'NOTIFY_DISABLE_WALLET',
  NOTIFY_ENSURE_VAULT_DEVICE = 'NOTIFY_ENSURE_VAULT_DEVICE',
  NOTIFY_SET_VAULT_FINDABLE = 'NOTIFY_SET_VAULT_FINDABLE',
  NOTIFY_SET_PREFS = 'NOTIFY_SET_PREFS',
  NOTIFY_WALLET_REMOVED = 'NOTIFY_WALLET_REMOVED', // sent BEFORE GeroStore.removeWallet
  FORGET_MIDNIGHT_WALLET_DATA = 'FORGET_MIDNIGHT_WALLET_DATA', // sent BEFORE GeroStore.removeWallet (PRIV-01)
  NOTIFY_PRESENT = 'NOTIFY_PRESENT', // worker -> page (B-M2)
  NOTIFY_INBOX_READ = 'NOTIFY_INBOX_READ', // page -> worker: one e, or all (B-M3 bell)
  NOTIFY_INBOX_CLEAR = 'NOTIFY_INBOX_CLEAR',
  NOTIFY_INBOX_SETTLE = 'NOTIFY_INBOX_SETTLE', // page -> worker: the bell opened; answered vault rows leave "Needs you"
  NOTIFY_WATCH_ORDERS = 'NOTIFY_WATCH_ORDERS', // swap widget -> worker: register a submitted swap for fill/cancel alerts
  // Market dialog -> worker, after a list, reprice or move went through: have gero-sync watch the new Gero
  // listing for a sale (`nft_sold`). `{ walletId?, ownerPkh?, listingRefs }`; the worker uses the LOGGED wallet and
  // a listing it verified itself, and only compares what the page names (listingWatch.ts). Extension pages only.
  NOTIFY_WATCH_LISTINGS = 'NOTIFY_WATCH_LISTINGS',
  NOTIFY_INTRO_ANSWER = 'NOTIFY_INTRO_ANSWER', // page -> worker: the offer to turn notifications on was answered (notifyIntro.ts)
  // Broadcast announcements (services/announcements). Extension pages only. The worker is the only
  // one that fetches, verifies and stores them; a page can only ask for a refresh, mark one read,
  // dismiss the banner and set which kinds it wants. No message carries announcement content.
  ANNOUNCEMENTS_REFRESH = 'ANNOUNCEMENTS_REFRESH',
  ANNOUNCEMENT_READ = 'ANNOUNCEMENT_READ', // { id } or {} for all
  ANNOUNCEMENT_DISMISS_BANNER = 'ANNOUNCEMENT_DISMISS_BANNER', // { id }
  ANNOUNCEMENTS_SET_PREFS = 'ANNOUNCEMENTS_SET_PREFS', // { off: ('product' | 'news')[] }
  // Anonymous usage counters (services/usageCounters/usageWorker.ts). Extension pages only.
  // A wallet page opened: { surface, chain, network, locale, privacySignal }, every field from the
  // catalogue's closed lists and checked again by the worker. Answers { success: true } always.
  USAGE_PAGE_OPENED = 'USAGE_PAGE_OPENED',
  // An onboarding funnel step: { event: { type, subject? }, report } with report as USAGE_PAGE_OPENED's.
  // The worker decides whether it counts. Answers { success: true } always.
  USAGE_FUNNEL = 'USAGE_FUNNEL',
  // The rating prompt (services/ratingPrompt): { action: 'success' | 'check' | 'rated' | 'dismissed' }.
  // Answers { success: true, result: { due } }. Extension pages only.
  RATING_PROMPT = 'RATING_PROMPT',
  // The CIP-113 signing refusal for a signer outside the worker (Trezor over WebUSB,
  // trezorDispatch.ts): the refusal index lives in the worker, so it asks before signing.
  // Answers { success, refused }. Extension-page-only (senderTrust).
  CIP113_SIGN_PREFLIGHT = 'CIP113_SIGN_PREFLIGHT',
  // Gero's own Send of a CIP-113 token: { unit, quantity, recipientAddress } → the worker
  // chooses the inputs, has Nexus build, verifies, and allows that one transaction id to be
  // signed once. Answers { success, result: { txCbor, txId, summary } } or { success: false,
  // error, errorCode }. Extension-page-only (senderTrust).
  CIP113_PREPARE_TRANSFER = 'CIP113_PREPARE_TRANSFER',
  // NFT rescue: cancel the wallet's own stuck listings and offers at the closed marketplace's
  // two legacy contracts. { refs: ['txHash#index', ...] } (1 to 10) → the worker checks the
  // refs belong to the wallet, has Nexus build the cancel, and verifies the CBOR (legacyCancelVerify).
  // Answers { success, result: { txCbor, txId, summary } } or { success: false, error, errorCode }.
  // The page then signs those exact bytes. Extension-page-only (senderTrust).
  LEGACY_LISTING_PREPARE_CANCEL = 'LEGACY_LISTING_PREPARE_CANCEL',
  // Gero Drops: build and verify the one claim the wallet will sign (extension pages only).
  DROPS_PREPARE_CLAIM = 'DROPS_PREPARE_CLAIM',
  // Gero NFT market: the worker turns what the user asked for into one verified, unsigned market
  // transaction (nftMarket/marketPrepare.ts) and allows exactly that transaction id to be signed
  // once. The page sends the thing and the price, never an address, key or input:
  //   LIST     { unit, priceLovelace (decimal text), confirmRoyaltyAboveCap? }
  //   REPRICE  { ref: 'txHash#index', priceLovelace, confirmRoyaltyAboveCap? }
  //   CANCEL   { ref }
  //   BUY      { ref }
  //   MIGRATE  { legacyRef, priceLovelace, confirmRoyaltyAboveCap? }   (mainnet only)
  // Answers { success, result: { txCbor, txId, summary } } or { success: false, error, errorCode,
  // ...details }; the page then signs those exact bytes. Extension-page-only (senderTrust).
  NFT_MARKET_PREPARE_LIST = 'NFT_MARKET_PREPARE_LIST',
  NFT_MARKET_PREPARE_REPRICE = 'NFT_MARKET_PREPARE_REPRICE',
  NFT_MARKET_PREPARE_CANCEL = 'NFT_MARKET_PREPARE_CANCEL',
  NFT_MARKET_PREPARE_BUY = 'NFT_MARKET_PREPARE_BUY',
  NFT_MARKET_PREPARE_MIGRATE = 'NFT_MARKET_PREPARE_MIGRATE',
  // Submit API (Settings → Advanced): the per-wallet custom Cardano submit endpoint.
  // Extension-page-only (addToOptions, default-deny for content scripts); each acts on
  // the logged-in wallet and refuses a request naming another wallet id.
  SET_SUBMIT_API = 'SET_SUBMIT_API',
  TEST_SUBMIT_API = 'TEST_SUBMIT_API',
  CLEAR_SUBMIT_API = 'CLEAR_SUBMIT_API',
}
