/**
 * The one refusal message every CIP-113 signing path reports. Defined here so the four
 * background.ts call sites, WalletBg.signTx and friendlyTxError() cannot drift apart —
 * friendlyTxError matches on this exact string to localise it before it reaches a snackbar.
 */
export const CIP113_SIGN_REFUSAL_MESSAGE = 'Gero cannot sign transfers of CIP-113 programmable tokens';

/** CIP-103 `signTxs` on a hardware wallet: a batch is signed by software wallets only for now (issue 1108). */
export const CIP103_HARDWARE_REFUSAL_MESSAGE = 'Gero signs several transactions at once only with a software wallet';

/**
 * What every Gero NFT market signing path reports once a transaction touching a Gero listing is
 * refused (WalletBg.signTx, the hardware preflight, the dApp paths). Fixed English, thrown from the
 * background (which has no i18n), so a page can map it back to its own copy, as it does for the
 * CIP-113 refusal. Here, not in marketAllowance.ts, so pages can read it without importing the
 * worker's allowance state.
 */
export const NFT_MARKET_SIGN_REFUSAL_MESSAGE = 'Gero cannot sign a market transaction that was not prepared and checked by this wallet';

/**
 * The refusal a dApp gets for a request made while another of its requests is still waiting
 * for approval. Refused (-3) as CIP-30 asks, with text that says the wallet is busy: the
 * generic Refused text ("wallet disconnects") makes a dApp drop its connection.
 */
export const APPROVAL_BUSY_MESSAGE = 'Another request is waiting for approval in Gero. Answer it, then try again.';

/**
 * The refusal a dApp gets for a request still waiting for approval when the wallet locks.
 * Refused (-3); nothing was signed, and the dApp may ask again once the user unlocks.
 */
export const APPROVAL_LOCKED_MESSAGE = 'Gero was locked before this request was approved. Unlock it, then try again.';

/**
 * The refusal for a transaction marked to fail (isValid: false). Such a transaction skips its
 * scripts and forfeits its collateral, and no dApp sends one honestly: listing a wallet UTxO as
 * collateral, and another at the same key as an input, would take it. Same fixed-English-string
 * contract as CIP113_SIGN_REFUSAL_MESSAGE: friendlyTxError() localises it.
 */
export const MARKED_TO_FAIL_SIGN_REFUSAL_MESSAGE = 'Gero does not sign a transaction marked to fail';

/**
 * The Trezor refusal for a body with governance votes, proposals or treasury fields: the device's
 * request cannot carry them, so it would show and sign a different body (trezorWitnesses.ts).
 * Same fixed-English-string contract as CIP113_SIGN_REFUSAL_MESSAGE: friendlyTxError() localises it.
 */
export const TREZOR_GOVERNANCE_REFUSAL_MESSAGE = 'Trezor cannot sign governance votes, proposals or treasury donations';

/**
 * The refusal of every generic signer (software, Ledger, Trezor, Keystone) for a transaction that
 * would get a vault owner's signature outside the vault screen: a CIP-1854 key other than
 * `0/0`, or a transaction that touches a known vault (vaultSignGuard.ts). Same fixed-English-string
 * contract as CIP113_SIGN_REFUSAL_MESSAGE: friendlyTxError() localises it.
 */
/** A Bitcoin message signature asked for an address outside the wallet's own watched set. */
export const BITCOIN_MESSAGE_ADDRESS_NOT_OWNED = 'BITCOIN_MESSAGE_ADDRESS_NOT_OWNED';
export const VAULT_SIGN_REFUSAL_MESSAGE = 'Gero signs a vault transaction only from the vault screen';

/**
 * Fixed marker for "we never learned what happened to this transaction" (5xx, or no
 * response at all) as opposed to the node rejecting it (4xx, where the node's own
 * reason is the useful part). The background has no i18n, so — like
 * CIP113_SIGN_REFUSAL_MESSAGE above — it emits this exact English prefix and
 * friendlyTxError() maps it to a localized message before it reaches a snackbar.
 *
 * Before this existed, a 502 from submit-tx fell through to APIError.InvalidRequest
 * and users were told "Inputs do not conform to this spec" for what was a backend
 * outage (support ticket, mainnet withdrawals, 2026-09-21).
 *
 * It says "not confirmed", never "not sent": a node can accept a transaction and
 * then have its response lost to a timeout, reset or gateway failure, so telling the
 * user it failed invites a second send of a payment that is already on chain.
 */
export const TX_SUBMIT_UNCONFIRMED_MESSAGE = 'Transaction submission could not be confirmed';

/**
 * Submit API failures, thrown from the background as fixed English strings so that
 * friendlyTxError() can map them back to i18n keys (same contract as above).
 */
export const SUBMIT_API_ENDPOINT_PREFIX = 'Your submit endpoint: ';
export const SUBMIT_API_INVALID_MESSAGE = 'Your Submit API setting is invalid. Fix it in Settings > Advanced.';
export const SUBMIT_API_HASH_MISMATCH_MESSAGE =
  'Your submit endpoint returned a different transaction ID. The outcome is unknown, so check your transaction history before sending again.';
export const SUBMIT_API_STORAGE_MESSAGE = "Could not read this wallet's Submit API setting. Nothing was sent.";

export const TARGET = 'gerowallet';
export const SENDER = {
  extension: 'extension',
  webpage: 'webpage',
  options: 'options',
};

export const METHOD = {
  isWhitelisted: 'isWhitelisted',
  blacklisted:'blacklisted',
  enable: 'enable',
  isEnabled: 'isEnabled',
  currentWebpage: 'currentWebpage',
  getNetworkId: 'getNetworkId',
  getBalance: 'getBalance',
  getDelegation: 'getDelegation',
  getUtxos: 'getUtxos',
  getCollateral: 'getCollateral',
  getRewardAddresses: 'getRewardAddresses',
  getUsedAddresses: 'getUsedAddresses',
  getUnusedAddresses: 'getUnusedAddresses',
  getAddress: 'getAddress',
  getAddressBech32: 'getAddressBech32',
  signData: 'signData',
  popupLogin: 'popupLogin',
  signTx: 'signTx',
  // CIP-103: several transactions signed in one approval (issue 1108)
  signTxs: 'signTxs',
  submitTx: 'submitTx',
  //internal
  requestData: 'requestData',
  returnData: 'returnData',
  // cip 95
  getPubDRepKey: 'getPubDRepKey',
  getRegisteredPubStakeKeys: 'getRegisteredPubStakeKeys',
  getUnregisteredPubStakeKeys: 'getUnregisteredPubStakeKeys',
  // cip 104
  getAccountPub: 'getAccountPub',
  // cip 142
  getNetworkMagic: 'getNetworkMagic'
};

export const APIError = {
  InvalidRequest: {
    code: -1,
    info: 'Inputs do not conform to this spec or are otherwise invalid.',
  },
  AccountNotSet: {
    code: -2,
    info: 'No Account Set.',
  },
  InternalError: {
    code: -2,
    info: 'An error occurred during execution of this API call.',
  },
  Refused: {
    code: -3,
    info: 'The request was refused due to lack of access - e.g. wallet disconnects.',
  },
  AccountChange: {
    code: -4,
    info: 'The account has changed. The dApp should call `wallet.enable()` to reestablish connection to the new account. The wallet should not ask for confirmation as the user was the one who initiated the account change in the first place.',
  },
};

export const NETWORKD_ID_NUMBER = {
  mainnet: 1,
  testnet: 0,
  preview: 0,
  preprod: 0,
};

// Midnight DApp Connector (@midnightntwrk/dapp-connector-api v4.1.0). One
// entry per `ConnectedAPI` method, plus `connect` for the `InitialAPI`
// handshake (the spec has no `isEnabled`-style pre-connect status check —
// `getConnectionStatus` on the ALREADY-connected API is the analog, and it's
// whitelist-gated normally since by then the origin is already approved).
// `connect` is the Midnight equivalent of CIP-30's `enable` — the proxy
// controller (messaging.ts) must bypass the isWhitelisted pre-check for it,
// exactly like `enable`, since its OWN handler performs the approval.
export const MIDNIGHT_METHOD = {
  connect: 'midnight_connect',
  getShieldedBalances: 'midnight_getShieldedBalances',
  getUnshieldedBalances: 'midnight_getUnshieldedBalances',
  getDustBalance: 'midnight_getDustBalance',
  getShieldedAddresses: 'midnight_getShieldedAddresses',
  getUnshieldedAddress: 'midnight_getUnshieldedAddress',
  getDustAddress: 'midnight_getDustAddress',
  getTxHistory: 'midnight_getTxHistory',
  getConfiguration: 'midnight_getConfiguration',
  getConnectionStatus: 'midnight_getConnectionStatus',
  submitTransaction: 'midnight_submitTransaction',
  signData: 'midnight_signData',
  makeTransfer: 'midnight_makeTransfer',
  // Funds + fee-pays a dapp's proven, unbound tx after side-panel approval
  // (midnightConnectorBalance.ts / midnightDappBalancer.ts).
  balanceUnsealedTransaction: 'midnight_balanceUnsealedTransaction',
  // Completes another party's sealed transaction (a swap offer) after
  // side-panel approval (midnightSealedBalancer9.ts). Ledger 9 only.
  balanceSealedTransaction: 'midnight_balanceSealedTransaction',
  // Builds a purposefully imbalanced, sealed swap intent after side-panel
  // approval (midnightConnectorIntent.ts / midnightIntentBuilder.ts).
  makeIntent: 'midnight_makeIntent',
  hintUsage: 'midnight_hintUsage',
  // Proving delegation (`getProvingProvider`): the page streams each proof's
  // preimage + circuit key material to the background in chunks, then asks
  // it to run `/check` or `/prove` against the user's proof server. See
  // `midnightProvingBridge.ts` (page) and `midnightDappProving.ts` (BG).
  getProvingProvider: 'midnight_getProvingProvider',
  provingUpload: 'midnight_provingUpload',
  provingCheck: 'midnight_provingCheck',
  provingProve: 'midnight_provingProve',
};

// Error codes from `@midnightntwrk/dapp-connector-api`'s `ErrorCodes` —
// duplicated as plain strings (not imported) so `content.ts`/`inject.ts`
// (page-context bundle) don't need the npm package's runtime import, only
// its types. Values are verified byte-identical against the installed
// 4.1.0 package's `errors.d.ts`.
export const MidnightErrorCode = {
  InternalError: 'InternalError',
  Rejected: 'Rejected',
  InvalidRequest: 'InvalidRequest',
  PermissionRejected: 'PermissionRejected',
  Disconnected: 'Disconnected',
  // 4.1.0: the request is well formed but the wallet lacks the tokens to
  // give or the DUST to pay the fee.
  InsufficientFunds: 'InsufficientFunds',
} as const;

// Solana dApp connection (Wallet Standard, src/chrome/injectSolana.ts), behind the
// `isSolanaEnabled` flag. `available` and `connect` reach the background without the
// relay's isWhitelisted pre-check: `available` only says whether the page may offer Gero,
// and `connect`'s own handler is the approval gate. `signMessage` checks the whitelist in
// its handler (it is fast-pathed to keep the dApp's gesture for sidePanel.open).
/**
 * The page event (`gerowallet` + this) that tells Gero's Solana wallet in every tab that the
 * logged account may have changed. It carries nothing, not even the new address: a connected page
 * re-reads its account with a silent connect, which only answers a site connected to the new
 * account. So the content relay passes it without the whitelist check other events get.
 */
export const SOLANA_ACCOUNT_SIGNAL = 'solanaAccountChange';

export const SOLANA_METHOD = {
  available: 'solana_available',
  connect: 'solana_connect',
  signMessage: 'solana_signMessage',
  // Both park one 'solana_signTransaction' side-panel prompt (with the mode in its payload).
  signTransaction: 'solana_signTransaction',
  signAndSendTransaction: 'solana_signAndSendTransaction',
  // Sign in with Solana: a checked SIWS message, signed in the side panel; connects the site.
  signIn: 'solana_signIn',
};

export const BITCOIN_METHOD = {
  enable: 'bitcoin_enable',
  isEnabled: 'bitcoin_isEnabled',
  getAccounts: 'bitcoin_getAccounts',
  getPublicKey: 'bitcoin_getPublicKey',
  getNetwork: 'bitcoin_getNetwork',
  getBalance: 'bitcoin_getBalance',
  getUtxos: 'bitcoin_getUtxos',
  signPsbt: 'bitcoin_signPsbt',
  signPsbts: 'bitcoin_signPsbts',
  signMessage: 'bitcoin_signMessage',
  pushTx: 'bitcoin_pushTx',
  pushPsbt: 'bitcoin_pushPsbt',
};

export const POPUP = {
  main: 'mainPopup',
  signTx: 'sign-tx',
  // CIP-103 batch prompt (issue 1108)
  signTxs: 'sign-txs',
  dappConnect: 'dapp-connect',
  dappSignData: 'dapp-sign',
  bitcoinSignPsbt: 'sign-bitcoin-psbt',
  bitcoinSignMessage: 'sign-bitcoin-message',
  warning:'warning',
  passKeyAuth: 'passkey-auth',
  wcSessionProposal: 'wc-session-proposal',
};

export const POPUP_WINDOW = {
  top: 50,
  left: 100,
};

export const EVENT = {
  accountChange: 'accountChange',
  networkChange: 'networkChange',
  // TODO
  // connect: 'connect',
  // disconnect: 'disconnect',
  // utxoChange: 'utxoChange',
};

export const NETWORK_ID = {
  mainnet: 'mainnet',
  testnet: 'testnet',
  preview: 'preview',
  preprod: 'preprod',
};

export const DataSignError = {
  ProofGeneration: {
    code: 1,
    info: 'Wallet could not sign the data (e.g. does not have the secret key associated with the address).',
  },
  AddressNotPK: {
    code: 2,
    info: 'Address was not a P2PK address or Reward address and thus had no SK associated with it.',
  },
  UserDeclined: { code: 3, info: 'User declined to sign the data.' },
  InvalidFormat: {
    code: 4,
    info: 'If a wallet enforces data format requirements, this error signifies that the data did not conform to valid formats.',
  },
};

export const TxSendError = {
  Refused: {
    code: 1,
    info: 'Wallet refuses to send the tx (could be rate limiting).',
  },
  Failure: { code: 2, info: 'Wallet could not send the tx.' },
};

export const TxSignError = {
  ProofGeneration: {
    code: 1,
    info: 'User has accepted the transaction sign, but the wallet was unable to sign the transaction (e.g. not having some of the private keys).',
  },
  UserDeclined: { code: 2, info: 'User declined to sign the transaction.' },
};
