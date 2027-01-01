// Keep first: adds the push, onConnect and onMessage listeners before the bundle's first top-level
// await, or the push, port or request that wakes the worker is lost (workerEventGate.ts;
// scripts/worker-listener-guard.mjs).
import { addWorkerConnectHandler, addWorkerInstalledHandler, openWorkerGates } from './workerEventGate';
// Then: lands every locale before its reader (see backgroundLocales.ts).
import './backgroundLocales';
// Next: wraps fetch before anything can call it (signed-response check).
import '@/api/signedFetchInstall';
import { validateMidnightConnectorTransfer, syncedMidnightShieldedBalances, transferOutputTotals } from '@/chains/midnight/midnightConnectorTransfer';
import { captureMidnightSigningSession } from '@/chains/midnight/midnightSigningSession';
import {
  acceptMidnightProverPort,
  dappJobOrigins,
  dropDappJobsForOrigin,
  makeDappBrowserProvingProvider,
  runDeviceSelfTest,
} from '@/chains/midnight/midnightDeviceProver';
import { deleteDappJobsForOrigin } from '@/chains/midnight/midnightDappProvingStaging';
import { dappBrowserProvingOffered, threadedProvingOffered } from '@/chains/midnight/midnightProvingFlags';
import { midnightShieldedKeysHosted } from '@/chains/midnight/midnightZkKeys';
// Static, not `await import()`: see scripts/check-bundle-tdz.mjs (the background is one iife).
import {
  helperProofProcessor, helperStatus, removeHelperKeys, runHelperSelfTest, setHelperAccelerator,
} from '@/chains/midnight/midnightHelperProver';
import { midnightTxIdentifiers } from '@/chains/midnight/midnightTxIdentifiers';
import { decodeSilentPaymentAddress, looksLikeSilentPaymentAddress, type SilentPaymentRecipient } from '@/chains/bitcoin/silentPayments';
import { SILENT_PAYMENT_HARDWARE_ERROR, silentPaymentPlaceholderAddress } from '@/chains/bitcoin/silentPaymentPsbt';
import { SILENT_PAYMENTS_UNAVAILABLE } from '@/chains/bitcoin/silentPaymentFlag';
import { midnightTimer } from '@/chains/midnight/midnightTiming';
import type { WalletProvingRequest } from '@/chains/midnight/midnightProvingTarget';
import { Buffer } from 'buffer';
import Loading from '@/stores/loading';
import { Messaging, popupBusyError } from '@/chrome/messaging';
import { getErrorMessage } from '@/shared/utils/errorHandler';
import { mergeWitnessSets } from '@/shared/utils/witnessSets';
import { isStakeKeyRegistered, StakeAccountError } from '@/shared/utils/stakeRegistration';
import { describeUnexpectedSubmitResponse } from '@/chrome/submitErrors';
import { dappRoutedError, describeRoutedFailure, fromFetchSubmit, submitCardanoTx } from '@/chrome/submitRouter';
import { resetSubmitApi, saveSubmitApi, testSubmitApi } from '@/chrome/submitApiSettings';
import type { SubmitApiSettingsError } from '@/shared/utils/submitApiConfig';
import { BatchDecodeError, batchFailureMessage, chainedOwnUtxos, decodeBatch, parseSignTxsRequest } from '@/shared/utils/cip103Batch';
import { isHardwareWalletType } from '@/utils/nftMarketDeployments';
import { APIError, BITCOIN_METHOD, CIP103_HARDWARE_REFUSAL_MESSAGE, CIP113_SIGN_REFUSAL_MESSAGE, DataSignError, MARKED_TO_FAIL_SIGN_REFUSAL_MESSAGE, MIDNIGHT_METHOD, SOLANA_METHOD, MidnightErrorCode, METHOD, NFT_MARKET_SIGN_REFUSAL_MESSAGE, POPUP, SENDER, TARGET, TxSendError, TxSignError } from '@/chrome/config';
import { toDappError } from '@/chrome/dappError';
import { applyDappRequestBadge } from '@/chrome/dappRequestBadge';
import { isOwnExtensionPageSender, ownExtension } from '@/chrome/senderTrust';
import { admitPanelPort, attachPanelPort, panelLiveRequestIds, rejectOtherWalletRequests, type PanelChannel } from '@/chrome/dappPanelSettlement';
import { createPanelPlaces } from '@/chrome/panelPlaces';
import { connectApprovedAccount, readConnectApproval, type ConnectApproval } from '@/chrome/connectApproval';
import { CardanoEnableGate } from '@/chrome/cardanoEnableGate';
import { createWorkerStart } from '@/chrome/workerStart';
import { decideSignTxPopup } from '@/chrome/signTxPopupPolicy';
import { approvalStillValid } from '@/chrome/approvalRelease';
import { buildNodeRequest } from '@/chrome/nodeRequest';
import { pinRequestConsent } from '@/chrome/requestConsent';
import { unlockAfterStartup } from '@/chrome/unlockStartup';
import { UnlockThrottledError, isStrayLock, mustLockAfterLogin, preLoginGrants, setUnlockThrottleMessage, throttledOpen, verifySecondFactor, withUnlockThrottle } from '@/chrome/unlockGuards';
import { createDexieDeviceShareStore, upgradeMpcDeviceShare } from '@/chrome/mpcDeviceShareUpgrade';
import { ANSWER_FAILED_CODE } from '@/services/walletConnect/answerSize';
import { cardanoUtxosAnswer } from '@/services/walletConnect/cardanoUtxosAnswer';
import { authorizationStillHolds, sessionAuthorizesWallet } from '@/services/walletConnect/sessionBinding';
import { refusedWhileLocked } from '@/services/walletConnect/lockedRequests';
import { assessWcVerification, wcScanTargets, wcVerificationQuery, type WcVerification } from '@/services/walletConnect/verifyContext';
import { WC_ERROR, pairErrorKey, wcErrorCode } from '@/services/walletConnect/wcErrors';
import { PairingProgress, requestProposalDecision, WC_PROGRESS, type PairingStage } from '@/services/walletConnect/pairingProgress';
import backgroundStoreMessaging from '@/chrome/storeMessagingBg';
import { assessProposal } from '@/services/walletConnect/proposalChains';
import { embeddingSite, promptSite } from '@/chrome/originBinding';
import { answerBalanceUnsealedTransaction } from '@/chrome/midnightBalanceUnsealed';
import { replyOnce } from '@/chrome/connectorReply';
import { mayReleaseAddress, readBringOptOut } from '@/chrome/bringAddressSharing';
import { INVALID_SIGN_DATA_PAYLOAD_MESSAGE, RESERVED_SIGN_DATA_MESSAGE, signDataRefusal } from '@/shared/utils/reservedSigningDomains';
import { readFeatureFlagMirror } from '@/shared/utils/featureFlagMirror';
import { installMoonpayFrameRule } from '@/chrome/moonpayFrameRule';
import { bringInitBackground } from '@bringweb3/chrome-extension-kit';
import {
  focusOrCreatePopup,
  getBalance,
  getCollateral,
  getDrepKey,
  getPublicKey,
  getRewardAddress,
  getStakeKey,
  getUnusedAddresses,
  getUsedAddresses,
  getUtxos,
  isRecentNexusLent,
  markNexusLent,
  submitTx,
  urlScan,
} from '@/chrome/serialization';
import { Blockchain, Paginate, WalletType } from '@/models/types';
import { canReplaceWalletKey } from '@/db/walletIdentity';
import networks from '@/utils/networks';
import { isOnRemovedNetwork } from '@/shared/utils/supportedWallet';
import coinGeckoStore from '@/stores/coinGeckoStore';
import { getDomain } from 'tldts';
import { MessageTypes } from '@/models/MessageTypes';
import { signInWithGoogle } from '@/chrome/auth';
import { loadConfig, loadWallets } from '@/plugins/geroLoader';
import i18n, { loadLanguage } from '@/plugins/i18n';
import { installLocaleFor } from '@/chrome/installLocale';
import { clearRetiredOwnershipPairing } from '@/chrome/ownershipUpgrade';
import GeroStore from '@/stores/geroStore';
import WalletStore, { hydrateWalletStore, matchesDappWhitelistEntry, walletStore } from '@/stores/walletStore';
import { walletManager } from '@/services/walletManager.service';
import { announcementActions, announcementsRefresh, getNotifyState, installNotifyListeners, notifyActions, notifyIntroWanted, onNotifyAlarm, openNotifySettings, reassert as notifyReassert, vaultInviteTransport, vaultReminders } from '@/services/notify/notifyBackground';
import { createVaultInviteBackground, inviteRecords, privateInviteKv } from '@/services/vaultInvites/vaultInviteBackground';
import { createLedgerAttesterRegistry } from '@/services/vaultInvites/ledgerAttesters';
import { vaultInviteHooks } from '@/services/vaultInvites/vaultInviteHooks';
import { vaultInviteHandler } from '@/chrome/vaultInviteHandlers';
import { VAULT_INVITE_MESSAGES } from '@/chrome/vaultInviteMessages';
import { createVaultProposalBackground } from '@/services/vaultProposals/vaultProposalBackground';
import { vaultProposalHooks } from '@/services/vaultProposals/vaultProposalHooks';
import { VAULT_REMINDER_ALARM, VAULT_REMINDER_PERIOD_MINUTES } from '@/services/vaultProposals/proposalReminders';
import { vaultProposalHandler } from '@/chrome/vaultProposalHandlers';
import { VAULT_PROPOSAL_MESSAGES } from '@/chrome/vaultProposalMessages';
import { AGENT_BRIDGE_MESSAGES } from '@/chrome/agentBridgeMessages';
import { agentBridgeHandler, assistantLockHolds, startAgentBridge } from '@/chrome/agentBridge/service';
import { setTrustedDevicePolicy } from '@/chrome/agentBridge/signingPolicy';
import { checkAutoLock, scheduleAutoLock } from '@/services/autoLock';
import { nexusCollateralApi } from '@/api/nexus-collateral-api';
import { nexusTxApi, toNexusNetwork } from '@/api/nexus-tx-api';
import { isMidnightServerSideFailure, readableMidnightError } from '@/api/midnightApiError';
import { midnightWriteBlock } from '@/chains/midnight/midnightWriteGate';
import { grantCip113SignAllowance, hasCip113SignAllowance } from '@/chrome/cip113Allowance';
import { grantMarketSignAllowance, hasMarketAuthorization } from '@/chrome/nftMarket/marketAllowance';
import { marketPrepareHandler, type MarketHandlerDeps } from '@/chrome/nftMarket/marketPrepare';
import { rememberVerifiedListing, watchListingsHandler, type ListingWatchDeps } from '@/chrome/nftMarket/listingWatch';
import { fetchListingUtxoProven } from '@/chrome/nftMarket/listingChainUtxo';
import { nftMarketApi } from '@/api/nft-market-api';
import NetworkStore, { isBitcoinTip } from '@/stores/networkStore';
import { openDappMarketPass } from '@/chrome/nftMarket/dappMarketPass';
import { transactionFromSignRequest } from '@/chrome/signTxRequest';
import { AGENT_PROPOSAL_PHONE_TTL_MS } from '@/chrome/agentBridge/config';
import { readTrustedDeviceRule } from '@/chrome/agentBridge/proposalWiring';
import { hasPairedSigner } from '@/services/crossDevice/crossDeviceTrust';
import { createPhoneProving } from '@/services/crossDevice/phoneProving';
import { readRemoteSigningSettings, saveRemoteSigningSettings } from '@/services/crossDevice/crossDeviceSettings';
import { Cip113PrepareError, ownKeys, prepareCip113Transfer } from '@/chrome/cip113PrepareTransfer';
import { legacyCancelPrepareHandler } from '@/chrome/legacyCancelPrepare';
import { currentTipSlot as currentDropTipSlot, dropClaimPrepareHandler } from '@/chrome/dropClaimPrepare';
import { registerDropClaimSigning } from '@/chrome/dropClaimSigning';
import { buildDropClaim } from '@/api/drops-api';
import { backendSource, historySource } from '@/shared/utils/provenInputs';
import { fetchLegacyListings } from '@/api/legacy-listings-api';
import { cip113TransferNeedsOwnKey } from '@/chrome/cip113Guard';
import { isMarkedToFailCbor, keyAtAddress } from '@/shared/utils/keyCreds';
import { debugLog } from '@/utils/debug';
import type { walletConnectService } from '@/services/walletConnect/walletConnect.service';
import type { Cip45Session } from '@/services/cip45/types';
import type { Cip45Authorization, Cip45WalletContext } from '@/services/cip45/types';
import { Cip45AuthorizationRegistry, walletContext } from '@/services/cip45/authorization';
import { watch } from 'vue';
// The background is one IIFE; import the store statically to preserve initialization order.
import Cip45Store from '@/stores/cip45Store';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { deserializeCardanoJsSdkTx } from '@/chrome/cardanoJsSdkCbor';
import { HexBlob } from '@cardano-sdk/util';
import trezor from '@/shared/utils/trezor';
import { assertAccountIndices, secretsWallet, secretsWalletId } from '@/shared/utils/walletAccount';
import { isTrezorDerivationType, TREZOR_DERIVATION_PROBE_ORDER, trezorDerivationOf } from '@/shared/utils/trezorDerivation';
import type { IUnifiedUtxo } from '@/chains/common/interfaces';
import { mpcSessionCache } from '@/chrome/mpcSessionCache';
import { deriveAccountXpubFlow } from '@/chrome/addAccountKeys';
import { OWNERSHIP_ENABLED } from '@/chains/cardano/ownership/buildFlags';
import { createOwnershipProofPort } from '@/chrome/ownershipProof';
import { runOwnershipProof } from '@/chrome/ownershipRunner';
import { isOwnershipEnabled, onOwnershipEnabledChange } from '@/chains/cardano/ownership/preference';
import { decryptPrivateKey as decryptOwnershipRoot } from '@/shared/utils/crypto';
import { openVaultKey } from '@/services/vaultInvites/inviteKeys';
import { gerovaultAnnounceDRepKeyHandler, gerovaultDeriveAccountKeyHandler, gerovaultLedgerSignHandler, gerovaultSignVaultBundleHandler } from '@/chrome/gerovaultHandlers';
import { beginLedgerVaultSign, createLedgerVaultAllowances, finishLedgerVaultSign, prepareLedgerVaultSign, type LedgerVaultSignDeps } from '@/modules/gerovault/spend/ledgerSignFlow';
import { signVaultBundleFlow, slotOnNetwork, type SignVaultBundleDeps } from '@/modules/gerovault/spend/signBundleFlow';
import { readDustProtocol } from '@/modules/gerovault/dust/protocol';
import { wasBuiltHere } from '@/modules/gerovault/dust/builtOperations';
import { vaultStore } from '@/db/vaultStore';
import { keylessVaultStore } from '@/db/keylessVaultStore';
import { mpcLoginShareCache } from '@/chrome/mpcLoginShareCache';
// Static, deliberately. The background is bundled as ONE iife
// (vite.config.background.mts: format 'iife', manualChunks undefined), so a
// dynamic `import()` here cannot produce a separate chunk — Rollup inlines the
// module and hands back a namespace `const` declared wherever that module lands
// in the emitted order. `midnightSync_service` was landing ~90k lines AFTER the
// code that read it, so an evaluation that reached a reader before the
// declaration threw `Cannot access 'midnightSync_service' before
// initialization` and killed wallet login. A static import makes the order a
// guarantee rather than a coincidence: an imported module is fully evaluated
// before its importer's body. Verified safe: nothing this module reaches
// imports walletManager (no cycle), its top level only constructs a
// field-initialised singleton, and it is absent from the options graph, so it
// cannot bloat that bundle. scripts/check-bundle-tdz.mjs fails the build if a
// namespace const regresses behind its first reader.
import midnightSyncService, { NIGHT_TOKEN_TYPE_NULL } from '@/services/midnight-sync.service';
// Already evaluated before this module: midnight-sync.service imports it
// statically. makeIntent reads it synchronously so its pre-prompt checks
// keep the dapp's click as the gesture that opens the panel.
import { midnightStore as midnightStoreSync } from '@/stores/midnightStore';
// Same reasoning, same guard. Each of these is background-only (absent from the
// options graph) and none reaches back to this module. Their own ledger wasm
// imports stay lazy inside them.
import * as shieldedAddressCodecs from '@midnightntwrk/wallet-sdk-address-format';
import { connectorShieldedAddresses } from '@/chains/midnight/midnightConnectorAddresses';
import { connectorConfiguration } from '@/chains/midnight/midnightConnectorConfiguration';
import { isMidnightNetworkMismatch, midnightSdkNetworkId } from '@/chains/midnight/midnightSdkNetwork';
import { isMidnightReadOnlyNetwork } from '@/chains/midnight/midnightConfig';
import {
  connectorBalancePrompt,
  classifyConnectorSubmission,
  otherLedgerSubmissionReason,
  validateConnectorBalanceRequest,
} from '@/chains/midnight/midnightConnectorBalance';
import { sealedBalancePrompt, sealedSelectableUtxos } from '@/chains/midnight/midnightSealedBalancer9';
import { resolveMidnightLedger } from '@/chains/midnight/midnightChainLedger';
import {
  CONNECTOR_INTENT_TTL_MS,
  CONNECTOR_NOT_SYNCED_REASON,
  connectorIntentSyncReady,
  uncoveredIntentInput,
  validateConnectorIntentRequest,
} from '@/chains/midnight/midnightConnectorIntent';
import { buildFailureReply } from '@/chains/midnight/midnightBuildFailure';
import { registerMidnightSwapHandlers } from '@/chrome/midnightSwapHandlers';
// Static, not `await import`: the worker is one iife, and a dynamic import of a module that is
// in it anyway only adds a load-order hazard (scripts/check-bundle-tdz.mjs).
import { MidnightStationError } from '@/chains/midnight/midnightStationConfig';
import {
  ensureStationVouchers, midnightStationStatus, redeemSealedWithStation, rememberSealedForStation,
} from '@/chrome/midnightStation';
import { isNewTopDocument, ParkedConnects, takeParkedRequests, takeParkedSiteRequests } from '@/chrome/midnightParkedPrompts';
import {
  SolanaDappErrorCode,
  bytesFromWire,
  encodeSolanaPanelError,
  parseSolanaPanelError,
  solanaChainId,
  solanaDappError,
  type SolanaDappErrorShape,
} from '@/chains/solana/solanaDappProtocol';
import { SOLANA_SIGN_MESSAGE_MAX_BYTES, solanaSignMessageRefusal, type SolanaSignMessageRefusal } from '@/chains/solana/solanaSignMessage';
import { verifySolanaSignature } from '@/chains/solana/solanaTransaction';
import { checkSolanaSignIn, solanaSignInMessageText, solanaSignInTimeRefusal, type SolanaSignInRefusal } from '@/chains/solana/solanaSignIn';
import { SOLANA_MAX_TRANSACTION_BYTES, decodeSolanaTransaction, withSolanaSignature } from '@/chains/solana/solanaTxWire';
import {
  SolanaDappTxError,
  bytesToBase64,
  isSignedByWalletOnly,
  prepareSolanaDappTransaction,
  solanaMessageKey,
  type PreparedSolanaTx,
} from '@/chrome/solanaDappTx';
import { grantSolanaTxAllowance, hasSolanaTxAllowance, releaseSolanaTxAllowance } from '@/chrome/solanaTxAllowance';
import { SolanaApi } from '@/api/solana-api';
import { base58Decode } from '@/chains/solana/solanaBase58';
import { knownMidnightLedger } from '@/chains/midnight/midnightLedger';
import * as midnightDappProving from '@/chrome/midnightDappProving';
import * as privateBalanceGateModule from '@/chrome/midnightPrivateBalanceGate';
import * as provingParkModule from '@/chrome/midnightProvingPark';
import { watchMidnightProvingAccess } from '@/chrome/midnightProvingAccess';
import { connectorDustBalance } from '@/chrome/midnightConnectorDust';
import {
  createMpcGoogleWalletFlow,
  unlockMpcWalletFlow,
  recoverMpcGoogleWalletFlow,
  storeRecoveryShareFlow,
  revealMpcSrpFlow,
  setRecoveryPasswordFlow,
  subFromIdToken,
  resolveSignPrivateKeyBytes,
  assertMpcActionSupported,
  MpcCredentialRejectedError,
} from '@/chrome/mpcWalletHandlers';
import type { DeviceShareSecret } from '@/shared/utils/mpc';
import { bitcoinAccountPath } from '@/chains/bitcoin/bitcoinPaths';
import { addressAnnouncer, planWcBitcoinRequest, type WcBitcoinDeps } from '@/chrome/wcBitcoin';
import { releaseApproved } from '@/chrome/wcRelease';
import { getBitcoinFeeEstimatorFor } from '@/chains/bitcoin/bitcoinFeeEstimator';
import { resolveCAIP2Chain } from '@/services/walletConnect/chainUtils';
import { completePreparedSend, isBitcoinHardwareType, releasePreparedSend, rememberPreparedSend, takePreparedSend } from '@/chains/bitcoin/bitcoinHardwareSend';
import * as bitcoin from 'bitcoinjs-lib';
import { canPayjoinWallet } from '@/chains/bitcoin/payjoin/payjoinEligibility';
import { parsePayjoinEndpoint, type PayjoinEndpoint } from '@/chains/bitcoin/payjoin/payjoinEndpoint';
import { sendWithPayjoin } from '@/chains/bitcoin/payjoin/payjoinSend';
import { refreshAfterSend, startAfterSendRefresh } from '@/chains/bitcoin/afterSendRefresh';
import webSocketService from '@/services/websocket.service';
import { recordSend } from '@/chains/bitcoin/sendRecords';
import { SpeedUpError } from '@/chains/bitcoin/replacementTx';
import { assertStillReplaceable, canSpeedUp, prepareSpeedUp, quoteSpeedUp, type SpeedUpContext } from '@/chrome/bitcoinSpeedUp';
import type { UnifiedTransaction } from '@/chains/bitcoin/bitcoinTransactionParser';
import type { WalletBg } from '@/chrome/walletBg';
import {
  prepareSolanaHardwareSend,
  prepareSolanaHardwareTokenSend,
  quoteSolanaTokenSend,
  sendSolanaToken,
  quoteSolanaSend,
  sendSolana,
  SolanaSendError,
  solanaSendErrorCode,
  submitSolanaHardwareSend,
} from '@/chrome/solanaSend';
import { prepareSolanaHardwareStake, quoteSolanaStake, sendSolanaStake } from '@/chrome/solanaStake';
import { isSolanaHardware } from '@/chains/solana/solanaHardwarePolicy';
import { usageWorker } from '@/services/usageCounters/usageWorker';
import { noteRatingInstall, ratingPromptAction } from '@/services/ratingPrompt/ratingPromptWorker';

type WalletConnectServiceInstance = typeof walletConnectService;

if (import.meta.hot) {
  // @ts-expect-error for background HMR
  import('/@vite/client').catch(console.error)
  // load latest content script
  import('./contentScriptHMR').catch(console.error)
}

loadConfig().then(() => {
  // Config loaded
})

// Browsers without the Side Panel API (Opera exposes its own sidebarAction
// instead). Every chrome.sidePanel touch must be gated on this — an unguarded
// call throws and, at top level, would kill the whole service worker.
const sidePanelSupported = !!chrome.sidePanel;

// Broadcast announcements: read the public feed once per worker start. Not awaited, and behind no
// login: it is the same public feed for everyone, and only what verifies against the keys pinned
// in this build is kept. A slow or failing feed delays nothing.
void announcementsRefresh('start');

// Restore side panel behavior from its own chrome.storage key
chrome.storage.local.get('openMiniGeroOnClick', (result) => {
  if (result['openMiniGeroOnClick'] && sidePanelSupported) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error);
  }
});
/** Over once the wallets are loaded, the store is hydrated and the active wallet is logged in.
 *  NOTIFY_* answers wait for this (`booted`, capped), so a Settings tab opened right after an
 *  extension reload does not get an empty state from a worker that is still starting. */
const workerStart = createWorkerStart();

/**
 * Settles once this worker start has dealt with the session it restored from storage: true when
 * the wallet is one the database still holds, on a network this build has, an overdue auto-lock
 * has been applied and the wallet is logged in again (or no wallet was open); false when any of
 * that failed. The AI assistant connector (agentBridge/service.ts) knows no wallet and dials no
 * bridge before it, or after a false: the store hydrated from storage can read "open and unlocked"
 * for a session that is about to be locked or logged out.
 */
let settleSessionChecked: (ok: boolean) => void = () => {};
const sessionChecked = new Promise<boolean>((resolve) => { settleSessionChecked = resolve; });
const booted = workerStart.booted;

/** True when gero-db holds a wallet record with this id. A read error answers true: login decides. */
async function isStoredWallet(id: unknown): Promise<boolean> {
  if (typeof id !== 'number') return false;
  try {
    const { getDb } = await import('@/db/gero-db');
    return (await (await getDb())['wallets'].get(id)) != null;
  } catch {
    return true;
  }
}

loadWallets().then(async () => {
  // PRIV-01: older releases stored the Midnight viewing key in plaintext on the
  // wallet record. Scrub it before anything reads the records; the live query
  // behind loadWallets then rewrites geroStore's copy as well.
  try {
    const { getDb } = await import('@/db/gero-db');
    const { scrubStoredMidnightViewingKeys } = await import('@/chains/midnight/midnightRecordScrub');
    await scrubStoredMidnightViewingKeys((await getDb())['wallets']);
  } catch { /* non-fatal: retried on the next worker start */ }

  // A previous import may have committed just before the browser closed.
  void import('@/db/gero-db')
    .then(({ initializeImportedWallets }) => initializeImportedWallets())
    .catch(() => debugLog('Could not resume pending wallet settings.'));

  // Wait for the wallet store to be hydrated from Chrome storage
  await hydrateWalletStore();

  // ...and the logged-in wallet's copy in walletStore, which is hydrated from
  // chrome.storage.local rather than the record.
  if (typeof walletStore.loggedWallet?.publicKey === 'string') {
    const { stripViewingKeyFromPublicKey } = await import('@/chains/midnight/midnightRecordScrub');
    const scrubbed = stripViewingKeyFromPublicKey(walletStore.loggedWallet.publicKey);
    if (scrubbed !== walletStore.loggedWallet.publicKey) {
      WalletStore.setLoggedWallet({ ...walletStore.loggedWallet, publicKey: scrubbed });
    }
  }

  // Push notifications: re-assert the registration on every worker start (§8.2). Not
  // awaited, and it needs no logged-in wallet; the opt-out rule inside makes it a no-op
  // (queue flush only) while the user has not turned notifications on.
  void notifyReassert('start');

  // The logged wallet comes back from storage; only a wallet the database still holds
  // is logged in again (login then takes its keys and secrets from that record).
  if (walletStore.loggedWallet && !(await isStoredWallet(walletStore.loggedWallet.id))) {
    WalletStore.logout();
  }
  // Nor a wallet on a network this build no longer has: the wallet lists hide it
  // (useAvailableWallets), so a session left open on one ends here.
  if (walletStore.loggedWallet && (await recordIsOnRemovedNetwork(walletStore.loggedWallet))) {
    WalletStore.logout();
  }

  if (walletStore.loggedWallet) {
    // Safety: clear stale isLocked if no unlock method is configured
    // Prevents users from being trapped on lock screen (e.g. after a bug or reset)
    if (walletStore.isLocked) {
      try {
        const { getDb } = await import('@/db/wallet-db');
        // An added account's lock is its account #0's.
        const db = await getDb(secretsWalletId(walletStore.loggedWallet));
        const configTable = db.table('config');
        const unlockMethodConfig = await configTable.where({ key: 'unlockMethod' }).first();
        // Clear a stray lock when no unlock method is configured (incl. MPC set to
        // None) so the user is never trapped on a lock screen they can't dismiss.
        // A lock an AI assistant asked for (lock_wallet) is not a stray one: it holds
        // until the person unlocks or logs out. Its note is read inside this try, so
        // an unreadable store leaves the wallet locked.
        if (isStrayLock({
          hasUnlockMethod: !!unlockMethodConfig?.value,
          keptForAssistant: await assistantLockHolds(walletStore.loggedWallet.id),
        })) {
          WalletStore.setLocked(false);
          console.log('🔓 Cleared stale lock — no unlock method configured');
        }
      } catch (e) {
        // Fail CLOSED: if the unlock method can't be read, stay locked. A
        // database error must never be what unlocks a wallet; once the database
        // is readable again the normal unlock (or the no-method clear above,
        // on the next start) applies.
        console.warn('Failed to check unlock method for stale lock:', e);
      }
    }

    // CRITICAL: Check auto-lock BEFORE logging in to catch expired sessions
    // This prevents the activity tracker from resetting lastActivityTimestamp
    const autoLockChecked = await runAutoLockCheck();

    await walletManager.login(walletStore.loggedWallet);
    // An auto-lock check that could not run leaves the session unchecked (see sessionChecked).
    settleSessionChecked(autoLockChecked);

    // Initialize WalletConnect in background (non-blocking), gated by the flag.
    if (await isWalletConnectEnabled()) {
      import('@/services/walletConnect/walletConnect.service').then(({ walletConnectService }) => {
        walletConnectService.initialize()
          .then(() => setupWalletConnectCallbacks(walletConnectService))
          .catch(e => console.warn('⚠️ WC init failed:', e));
      });
    }
  } else {
    Loading.setLoading(false)
    settleSessionChecked(true);
  }
}).finally(() => {
  workerStart.finish();
  // Reached without an answer above: the start failed part-way. A second call changes nothing.
  settleSessionChecked(false);
}).catch((e) => console.warn('⚠️ worker boot failed:', e));

// MoonPay frame headers: stripped only for frames this extension opens. Session
// rules don't survive a browser restart, so (re)install on every worker start.
installMoonpayFrameRule().catch((e) => debugLog('MoonPay frame rule not installed:', e));

// A back-off error's message is shown as-is by some pages (signing flows): give it
// the user's language. Read at throw time, so a later language change applies.
setUnlockThrottleMessage((seconds) => String(i18n.t('unlockGuard.tooManyAttempts', { seconds })));

// Midnight SDK state used to sit in chrome.storage.local, readable by every content
// script. It now lives in its own IndexedDB; delete the old copies once, even for a
// profile that no longer uses Midnight.
void import('@/chains/midnight/midnightWalletStatePersistence')
  .then(({ purgeLegacyChromeWalletState }) => purgeLegacyChromeWalletState())
  .catch((e) => debugLog('Legacy Midnight wallet state not purged:', e));

(async () => {
  // Skip cashback init without its env vars — the SDK throws on missing config.
  const cashbackIdentifier = import.meta.env['VITE_CASHBACK_IDENTIFIER'];
  const cashbackEnvironment = import.meta.env['VITE_CASHBACK_ENVIRONMENT'];
  if (!cashbackIdentifier || !cashbackEnvironment) {
    debugLog('Bring cashback disabled: VITE_CASHBACK_* not configured in this build');
    return;
  }
  try {
    await bringInitBackground({
      isEnabledByDefault: true,
      identifier: cashbackIdentifier,
      apiEndpoint: cashbackEnvironment,
      cashbackPagePath: '/index.html#/cashback'
    })
  } catch (e) {
    console.warn('⚠️ Bring cashback init failed:', e);
  }
})();

// Initialize background store messaging (the import alone initializes it)
//@ts-ignore
const isBeta: boolean = import.meta.env.VITE_IS_BETA === 'true';
const currentVersion: string = chrome.runtime.getManifest().version;

// The worker's i18n is still on its 'us' default when onInstalled fires (gero-db
// config has not loaded yet), so the saved language is read directly.
async function workerLocale(): Promise<string> {
  let locale = 'us';
  try {
    const saved = (await chrome.storage.local.get('geroStore')) as { geroStore?: { config?: { locale?: string } } };
    locale = saved.geroStore?.config?.locale || 'us';
    await loadLanguage(locale);
  } catch { /* fall back to English */ }
  return locale;
}

async function showUpdateNotification(): Promise<void> {
  const locale = await workerLocale();
  chrome.notifications.create('updateNotification', {
    type: 'image',
    title: String(i18n.t('common.extensionUpdatedTitle', locale)),
    message: String(i18n.t('common.extensionUpdatedMessage', locale, { version: currentVersion })),
    iconUrl: chrome.runtime.getURL('public/logo128.png'),
    imageUrl: chrome.runtime.getURL('public/v2.8.5.png'),
  });
}

const NOTIFY_INTRO_NOTIFICATION = 'notifyIntroNotification';

// The offer to turn push notifications on (notifyIntro.ts): once per install, after an
// update, while no wallet is linked yet. Waits for the wallet list, since the gate needs
// to know whether any installed wallet could be registered at all. A click lands on
// Settings > Notifications with the enable step started.
async function showNotifyIntroNotification(): Promise<void> {
  try {
    await booted();
    if (!(await notifyIntroWanted())) return;
    const locale = await workerLocale();
    chrome.notifications.create(NOTIFY_INTRO_NOTIFICATION, {
      type: 'basic',
      title: String(i18n.t('notify.intro.title', locale)),
      message: String(i18n.t('notify.intro.message', locale)),
      iconUrl: chrome.runtime.getURL('public/logo128.png'),
    });
    await notifyActions.introShown();
  } catch (e) {
    debugLog('notify intro notification skipped:', e);
  }
}

if (!isBeta) {
  addWorkerInstalledHandler((details) => {
    if (details.reason !== 'update') return;
    void showUpdateNotification();
    void showNotifyIntroNotification();
  });
  chrome.notifications.onClicked.addListener(function(notificationId) {
    if (notificationId === 'updateNotification') {
      // Perform your action here, for example, open a URL in a new tab
      chrome.tabs.create({ url: chrome.runtime.getURL("index.html#/?changeLog=true") });

      // Optionally, clear the notification if needed
      chrome.notifications.clear(notificationId);
    } else if (notificationId === NOTIFY_INTRO_NOTIFICATION) {
      void openNotifySettings();
      chrome.notifications.clear(notificationId);
    }
  });
}

// Run lifecycle tasks in beta and release builds. Only a fresh install adopts
// the browser language through the selector's normal storage path.
addWorkerInstalledHandler((details) => {
  void clearRetiredOwnershipPairing(details.reason);
  // Older versions persisted a four-hour alarm with no refresh handler.
  if (details.reason === 'update') void chrome.alarms.clear('refreshStakingPools');
  // Install cohort and installed/updated; nothing is sent until a wallet page opens.
  void usageWorker.noteInstall(details.reason, details.previousVersion);
  // The rating prompt's first-week rule counts from the install.
  if (details.reason === 'install') void noteRatingInstall();
  const locale = installLocaleFor(details.reason, chrome.i18n?.getUILanguage?.());
  if (!locale) return;
  GeroStore.setLocale(locale).catch((error) => debugLog('🌐', `install locale not applied: ${getErrorMessage(error)}`));
});

// Shared shapes used throughout the dApp pipeline. Handlers receive `request`
// objects with a loose shape from `Messaging`/`app.add`, and they routinely
// build replies via helpers that only ever send `{ data?, error? }`.
interface BackgroundResponse {
  data?: unknown;
  error?: unknown;
  method?: string;
  tabId?: number;
  target?: string;
  sender?: string;
  id?: string;
}
interface ReplyOpts {
  data?: unknown;
  error?: unknown;
}
type DAppRequestResolver = (response: BackgroundResponse) => void;

function errorMessage(err: unknown): string | undefined {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  if (err && typeof err === 'object' && 'message' in err) {
    const m = (err as { message?: unknown }).message;
    return typeof m === 'string' ? m : undefined;
  }
  return undefined;
}

// Returns true only if the side panel is (now) open for this tab: already
// connected, or opened successfully here. Returns false when it couldn't be
// opened — chrome.sidePanel.open() requires a user gesture, so a programmatic
// (website-initiated) call can't open it. Callers MUST check this and fall back
// to a popup window instead of waiting on a panel that will never appear.
export async function openSidebar(tabId: number, path: string): Promise<boolean> {
  if (typeof tabId !== 'number') {
    return false;
  }
  // If this tab's panel is already connected, it's open — do NOT rewrite its
  // path (setOptions reloads the panel document and destroys whatever the user
  // was doing) and don't re-open it.
  if (miniGeroPorts.has(tabId)) {
    return true;
  }
  // Append tabId so the side panel can identify which tab it belongs to
  const separator = path.includes('?') ? '&' : '?';
  const fullPath = `${path}${separator}tabId=${tabId}`;
  // No Side Panel API (Opera) — run the mini-gero SPA in a popup window
  // instead. The tabId in the URL makes the panel register its dApp port
  // under the requesting tab (see dappRequestHub.resolveTabId), so exact-tab
  // request routing and parked-request redelivery work unchanged.
  if (!sidePanelSupported) {
    try {
      await focusOrCreatePopup(chrome.runtime.getURL(fullPath), 470, 852);
      return true;
    } catch (e) {
      console.warn('mini-gero window fallback failed:', errorMessage(e));
      return false;
    }
  }
  chrome.sidePanel.setOptions({
    tabId,
    path: fullPath,
    enabled: true
  });
  try {
    await chrome.sidePanel.open({ tabId });
    return true;
  } catch (e) {
    // No user gesture (e.g. website-initiated) — cannot open the side panel.
    const message = e instanceof Error ? e.message : String(e);
    console.debug('sidePanel.open skipped (no user gesture):', message);
    return false;
  }
}

// Mini-gero: default to dashboard on icon click, restored from config after loadConfig()
if (sidePanelSupported) {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false });
}

// Mini-gero DApp channel — per-tab port routing
// Port name format: "mini-gero-dapp-channel" or "mini-gero-dapp-channel:${tabId}"
const miniGeroPorts = new Map<number, chrome.runtime.Port>();
// The window each open side panel sits in (panelPlaces.ts): the tab key above is only the tab
// that was showing when the panel loaded.
const panelPlaces = createPanelPlaces();
// Synthetic key generator for panels that connect without a resolvable tab id
// (opened manually / pinned). Decrements so keys stay negative and never collide
// with real chrome tab ids.
let syntheticPortSeq = -1;

// requestId → pending entry. `payload`/`method` are kept so a request can be
// RE-DELIVERED when a panel port (re)connects: closing the panel, locking it,
// or switching tabs PARKS requests instead of rejecting them. Only an explicit
// user response (approve/reject) or a NACK settles the dApp's promise.
// `walletId` snapshots the wallet the request was issued against so a mid-
// request wallet switch cannot silently have the NEW wallet's keys answer it.
type PendingDAppEntry = {
  resolve: DAppRequestResolver;
  tabId: number;
  method: string;
  payload: unknown;
  walletId?: string;
};
const pendingDAppRequests = new Map<string, PendingDAppEntry>();

/** The toolbar badge mirrors how many dApp prompts are parked (see dappRequestBadge.ts). */
function syncDappRequestBadge(): void {
  applyDappRequestBadge(pendingDAppRequests.size);
}

const panelChannel: PanelChannel = {
  ports: miniGeroPorts,
  pending: pendingDAppRequests,
  activeWalletId: () => (WalletStore.state.loggedWallet as { id?: string } | null)?.id,
  onSettled: syncDappRequestBadge,
};
// A wallet switch declines the signing prompts of the wallet left behind.
watch(() => walletStore.loggedWallet?.id, () => rejectOtherWalletRequests(panelChannel), { flush: 'sync' });

// The offscreen Midnight prover document's port (midnightDeviceProver.ts).
addWorkerConnectHandler((port) => { acceptMidnightProverPort(port); });

// Dedicated, one-shot dashboard channel. Never route a spending password or a
// master key through a dApp handler, the generic message bus or the store.
if (OWNERSHIP_ENABLED) addWorkerConnectHandler(createOwnershipProofPort({
  own: ownExtension(),
  booted,
  store: walletStore,
  current: () => walletManager.getWallet(),
  wallets: async () => (await import('@/db/gero-db')).getAllWallets(),
  enabled: isOwnershipEnabled,
  watchEnabled: onOwnershipEnabledChange,
  secondFactor: async (groupId, code, password) => {
    const { getDb } = await import('@/db/wallet-db');
    return verifySecondFactor((await getDb(groupId)).table('config'), code, password);
  },
  decryptRootKey: decryptOwnershipRoot,
  prove: runOwnershipProof,
}));

// The vault pages that reach a Ledger wallet's device, for its vault key's attestations (GV-105,
// services/vaultInvites/ledgerAttesters.ts). Our own extension pages only.
const ledgerAttesters = createLedgerAttesterRegistry({
  own: ownExtension,
  random: (n) => globalThis.crypto.getRandomValues(new Uint8Array(n)),
});
addWorkerConnectHandler((port) => { ledgerAttesters.accept(port); });

addWorkerConnectHandler((port) => {
  // Our own panel pages only; a panel without a tab gets a synthetic negative
  // key (see admitPanelPort), which never collides with a real chrome tab id.
  const tabId = admitPanelPort(port, ownExtension(), () => syntheticPortSeq--);
  if (tabId === null) return;

  // Where this panel is, as it says itself: a payment request is brought up in the Gero Mini
  // that is open, in whatever window it is (agentBridge/proposalAlert.ts).
  panelPlaces.follow(port);
  // The panel is open now, so a "waiting for you" notification is stale.
  clearDappParkedNotification(tabId);
  // Settles answers once, parks requests when the panel closes and re-delivers
  // them on reconnect (see attachPanelPort). The wallet-switch guard keeps an
  // approval from being honoured silently for another wallet.
  attachPanelPort(panelChannel, port, tabId);
});

function sendToMiniGero(method: string, payload: unknown, tabId?: number): Promise<BackgroundResponse> {
  // Exact-port routing for tab-originated requests: rendering tab A's
  // approval in tab B's panel is a trust bug, so a tab with no connected port
  // does NOT fall back to some other tab's panel. Tabless requests (no
  // tabId — WalletConnect relay events, which are never tied to a browser
  // tab) use any connected panel instead: whichever panel the user has open
  // is the only one that could possibly show it, and there is no tab to open
  // one on if none is connected — callers must check miniGeroPorts.size > 0
  // themselves and fall back to a popup when it's empty.
  const port = typeof tabId === 'number'
    ? miniGeroPorts.get(tabId)
    : miniGeroPorts.values().next().value;
  const sendingTabId = typeof tabId === 'number' ? tabId : NaN;
  return new Promise((resolve, reject) => {
    const requestId = crypto.randomUUID();
    // No timeout — user interaction can take as long as needed. Requests are
    // parked across disconnects and settled only by an explicit response/NACK.
    pendingDAppRequests.set(requestId, {
      tabId: sendingTabId,
      method,
      payload,
      walletId: (WalletStore.state.loggedWallet as { id?: string } | null)?.id,
      resolve: (response) => {
        if (response.error) reject(new Error(String(response.error)));
        else resolve(response);
      },
    });
    syncDappRequestBadge();
    if (port) {
      try {
        port.postMessage({ type: 'dapp-request', method, requestId, payload });
      } catch {
        // Port died between lookup and post: the entry stays parked and will
        // be re-delivered on the next connect.
      }
    }
    // No port: stays parked; openSidebar + the panel's own connect handles delivery.
  });
}

/**
 * Wait for the mini-gero side panel to connect its DApp channel port for a specific tab.
 * Resolves once the port for `tabId` is set, rejects after `timeoutMs`.
 */
// How long a dApp request (enable/signTx/signData) waits for the side-panel drawer
// to connect its port. Long enough to sit through a lock screen while the user
// signs in — the port connects instantly once the panel is unlocked, so this only
// matters while locked. Prevents falling back to a legacy popup window.
const DAPP_PANEL_PORT_WAIT_MS = 5 * 60 * 1000;

function waitForMiniGeroPort(timeoutMs = 5000, tabId?: number): Promise<void> {
  const hasPort = () => typeof tabId === 'number' ? miniGeroPorts.has(tabId) : miniGeroPorts.size > 0;
  if (hasPort()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const interval = setInterval(() => {
      if (hasPort()) {
        clearInterval(interval);
        clearTimeout(timer);
        resolve();
      }
    }, 100);
    const timer = setTimeout(() => {
      clearInterval(interval);
      reject(new Error('mini-gero port connection timeout'));
    }, timeoutMs);
  });
}

/**
 * Park a Midnight connector prompt until this tab's panel connects. Every
 * Midnight prompt goes through here (connect, signData, makeTransfer,
 * makeIntent, balanceUnsealedTransaction, balanceSealedTransaction), since any of them may arrive
 * without a user gesture or while the panel sits on the lock screen. A refused
 * `sidePanel.open()` is not a failure: the entry stays parked, the badge shows
 * it, and `redeliverParkedRequests` delivers it when the user opens the panel.
 * It leaves the queue on an answer, when the tab closes, or when the tab's top
 * frame commits a new document (`settleParkedMidnightRequests`).
 */
function parkMidnightRequest(method: string, payload: unknown, tabId: number): Promise<BackgroundResponse> {
  const pending = sendToMiniGero(method, payload, tabId);
  if (!miniGeroPorts.has(tabId)) {
    void openSidebar(tabId, 'sidepanel/index.html')
      .then((opened) => {
        // No gesture, so the panel stayed closed: the badge alone is easy to
        // miss while the dApp shows "waiting for your approval".
        if (!opened && !miniGeroPorts.has(tabId)) void showDappParkedNotification(tabId, payload);
      })
      .catch(() => undefined);
  }
  return pending;
}

// One notification per tab (repeated parks replace it). A click is a user
// gesture, so it can open the side panel the parked request is waiting in.
const DAPP_PARKED_NOTIFICATION_PREFIX = 'dappParked:';

/** Hostname of the payload's `website` origin only; never anything else from the payload. */
function parkedRequestDomain(payload: unknown): string | undefined {
  const website = payload && typeof payload === 'object' ? (payload as { website?: unknown }).website : undefined;
  if (typeof website !== 'string') return undefined;
  try {
    return new URL(website).hostname || undefined;
  } catch {
    return undefined;
  }
}

async function showDappParkedNotification(tabId: number, payload: unknown): Promise<void> {
  try {
    const locale = await workerLocale();
    // The panel may have connected while the locale loaded. Its connect hook
    // already cleared this id, so creating the notification now would leave a
    // stale "waiting for you" toast that nothing clears. Recheck after every
    // await, and clear again if the panel arrived during the create itself.
    if (miniGeroPorts.has(tabId)) return;
    const domain = parkedRequestDomain(payload);
    await chrome.notifications.create(`${DAPP_PARKED_NOTIFICATION_PREFIX}${tabId}`, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('public/logo128.png'),
      title: domain
        ? String(i18n.t('midnight.connector.parkedNotificationTitle', locale, { domain }))
        : String(i18n.t('midnight.connector.parkedNotificationTitleNoSite', locale)),
      message: String(i18n.t('midnight.connector.parkedNotificationMessage', locale)),
    });
    if (miniGeroPorts.has(tabId)) clearDappParkedNotification(tabId);
  } catch (e) {
    debugLog('dApp parked notification skipped:', errorMessage(e));
  }
}

function clearDappParkedNotification(tabId: number): void {
  try {
    void chrome.notifications.clear(`${DAPP_PARKED_NOTIFICATION_PREFIX}${tabId}`).catch(() => undefined);
  } catch { /* best effort */ }
}

chrome.notifications?.onClicked.addListener((notificationId) => {
  if (!notificationId.startsWith(DAPP_PARKED_NOTIFICATION_PREFIX)) return;
  const tabId = Number(notificationId.slice(DAPP_PARKED_NOTIFICATION_PREFIX.length));
  if (Number.isInteger(tabId) && tabId >= 0) {
    if (sidePanelSupported) {
      // Called before any await so the click still counts as the gesture.
      // openSidebar already set this tab's panel path when the park began.
      chrome.sidePanel.open({ tabId }).catch((e: unknown) => debugLog('dApp parked notification: side panel not opened:', errorMessage(e)));
    } else {
      void openSidebar(tabId, 'sidepanel/index.html').catch(() => undefined);
    }
    chrome.tabs.update(tabId, { active: true }, (tab) => {
      if (chrome.runtime.lastError || !tab) return;
      chrome.windows.update(tab.windowId, { focused: true }, () => void chrome.runtime.lastError);
    });
  }
  void chrome.notifications.clear(notificationId).catch(() => undefined);
});

const processedDomains: Set<string> = new Set<string>();

// Own/trusted domains — registrable domain (tldts getDomain), covers all subdomains.
// Always approved: skip the urlScan blacklist check.
// 'trezor.io' covers suite.trezor.io — the Suite Web connect-popup tab that
// Trezor Connect 10 opens when Suite desktop is not running.
// Skips the phishing url-scan/overlay so it can't disrupt the Trezor handshake.
const TRUSTED_DOMAINS: Set<string> = new Set<string>(['gerowallet.io', 'trezor.io']);

// Sites the user let past the phishing check. In chrome.storage.session, which content
// scripts cannot reach (chrome.storage.local is theirs to write, and a domain added
// there would skip the check). Older releases kept the list in chrome.storage.local.
chrome.storage.session.get(['processedDomains'], (result) => {
  const domains = result['processedDomains'];
  if (Array.isArray(domains)) domains.forEach((domain: string) => processedDomains.add(domain));
});
void chrome.storage.local.remove(['processedDomains', 'lastCleared']).catch(() => undefined);

// Cleanup: drop the orphaned `realFiStore` key. It cached price candles for the removed
// legacy price-candles store; nothing reads or writes it now, but existing installs still
// carry a per-token candle blob under this key. Read first so the common case — an MV3
// service-worker restart long after the key is gone — costs a read instead of a pointless
// write, and so the log only fires on a real removal. Same shape as
// removeLegacyPassKeyMasterKey() in shared/utils/security.ts.
chrome.storage.local.get('realFiStore', (result) => {
  if (chrome.runtime.lastError || !result['realFiStore']) return;
  chrome.storage.local.remove('realFiStore', () => {
    if (chrome.runtime.lastError) {
      debugLog('Failed to remove legacy realFiStore key:', chrome.runtime.lastError);
    } else {
      debugLog('🗑️ Removed orphaned realFiStore key from chrome.storage.local');
    }
  });
});

function clearProcessedDomains() {
  processedDomains.clear();
  chrome.storage.session.remove(['processedDomains'], () => {
    if (chrome.runtime.lastError) {
      console.error('Error removing processedDomains from storage:', chrome.runtime.lastError);
    }
  });
}

// Set an interval to clear the processed domains every 24 hours (86,400,000 milliseconds)
// const oneDayInMilliseconds = 24 * 60 * 60 * 1000;

/** One auto-lock tick (see checkAutoLock in services/autoLock.ts). False when it could not run. */
async function runAutoLockCheck(): Promise<boolean> {
  try {
    const { getDb } = await import('@/db/wallet-db');
    await checkAutoLock({
      loggedWallet: () => walletStore.loggedWallet,
      isLocked: () => walletStore.isLocked,
      settingsWalletId: (wallet) => secretsWalletId(wallet),
      readConfig: async (walletId, key) => {
        const db = await getDb(walletId);
        // A wallet DB that will not open must not read as "no activity": log it.
        if (!db) throw new Error(`wallet ${walletId} database unavailable`);
        return db.table('config').where({ key }).first();
      },
      lock: () => lockWallet(),
      now: () => Date.now(),
    });
    return true;
  } catch (error) {
    console.error('❌ Error checking auto-lock:', error);
    return false;
  }
}

// Use Chrome alarms API for reliable cleanup in service workers
chrome.alarms.create('clearProcessedDomains', {
  delayInMinutes: 24 * 60, // 24 hours
  periodInMinutes: 24 * 60 // repeat every 24 hours
});

// Auto-lock check every minute (see scheduleAutoLock).
scheduleAutoLock(chrome.alarms, () => { void runAutoLockCheck(); });

// Populate the CoinGecko price cache. Nothing else calls updatePrices(), so
// without this the cache stays {} and every consumer that reads it (the ADA
// market cap in the tokens table) shows 0. Fetch once on startup, then
// refresh on an alarm (cache is considered stale >5min).
coinGeckoStore.updatePrices().catch(() => {});
chrome.alarms.create('refreshCoinGeckoPrices', {
  delayInMinutes: 5,
  periodInMinutes: 5
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'clearProcessedDomains') {
    clearProcessedDomains();
  } else if (alarm.name === 'refreshCoinGeckoPrices') {
    coinGeckoStore.updatePrices().catch(error => {
      console.warn('❌ Error refreshing CoinGecko prices:', error);
    });
  } else if (alarm.name === VAULT_REMINDER_ALARM) {
    // A vault request still waiting for this owner's signature reminds them again (GV-30).
    void vaultReminders();
  } else if (alarm.name === 'wc-keepalive') {
    import('@/services/walletConnect/walletConnect.service').then(({ walletConnectService }) => {
      walletConnectService.pingAll().catch(() => {});
    }).catch(() => {});
  } else {
    // notify-reassert (daily) and notify-retry (after a long Retry-After). The same beat sends again
    // whatever a vault's device binding exchange still owes (services/vaultInvites).
    if (onNotifyAlarm(alarm.name)) {
      void vaultInviteHooks.resume().catch(() => undefined);
      // And every vault room is joined and read again (services/vaultProposals).
      void vaultProposalHooks.resume().catch(() => undefined);
    }
  }
});

let lastFullscreenTabId = -1;

const app = Messaging.createBackgroundController();
// Midnight P2P swap (MIDNIGHT_SWAP_*, extension pages only).
registerMidnightSwapHandlers(app);
const cip45Authorization = new Cip45AuthorizationRegistry();
// Invalidate in the authoritative context, synchronously, including A -> logout -> A.
watch(() => [walletStore.loggedWallet?.id, walletStore.loggedWallet?.chain,
  walletStore.loggedWallet?.network, walletStore.isLocked], () => {
  if (cip45Authorization.setWallet(walletStore.isLocked ? null : walletContext(walletStore.loggedWallet))) {
    Cip45Store.clear();
  }
}, { immediate: true, flush: 'sync' });

function cip45Owner(sender: chrome.runtime.MessageSender): string {
  // documentId distinguishes reloads in the same tab. The tab fallback supports older Chrome.
  return sender.documentId || `tab:${sender.tab?.id}:${sender.url}`;
}

function assertCip45SigningRequest(data: { cip45Authorization?: Cip45Authorization }): void {
  if (data.cip45Authorization) cip45Authorization.assert(data.cip45Authorization);
}

async function handleBlacklisted(request: { id: string; origin: string }, tabId: number) {
  // Check if website protection is enabled
  const websiteProtectionEnabled = walletStore.config?.websiteProtection !== undefined
    ? walletStore.config.websiteProtection
    : true; // Default to enabled
  if (!websiteProtectionEnabled) {
    return 'skip';
  }

  let urlStatus;
  try {
    const response = await urlScan(request.origin);
    urlStatus = await response.json();
    if (urlStatus === 'blacklist'
      // || urlStatus === 'suspicious'
    ) {
      // Send the overlay message immediately
      await chrome.tabs.sendMessage(tabId, { action: 'showOverlay', url: request.origin });

      const popupURL = chrome.runtime.getURL(`index.html#/${POPUP.warning}?website=${encodeURIComponent(request.origin)}`);
      return (await focusOrCreatePopup(popupURL, 470, 600)
        .then(tab => Messaging.sendToPopupInternal(tab.id, request))) as BackgroundResponse;
    }
    return 'approved';
  } catch (error) {
    return error;
  }
}

chrome.webNavigation?.onCommitted.addListener(async (details) => {
  if (details.frameId === 0) { // Only consider top-level navigation
    const url = new URL(details.url);
    const origin = url.origin;
    const domain = getDomain(url.hostname);
    if (!domain) {
      return;
    }

    // Own/trusted domain — always approved, skip blacklist scan.
    if (TRUSTED_DOMAINS.has(domain)) {
      return;
    }

    const request = {
      id: 'unique_id_' + Date.now(), // Generate a unique id
      origin: origin
    };
    if (domain && !processedDomains.has(domain)) {
      const res = await handleBlacklisted(request, details.tabId);
      if (res['data'] === 'proceed') {
        processedDomains.add(domain);
        await chrome.storage.session.set({ processedDomains: Array.from(processedDomains) });
        await chrome.tabs.sendMessage(details.tabId, { action: 'removeOverlay', url: request.origin });
      } else if (res['data'] === 'safety') {
        await chrome.tabs.update(details.tabId, { url: 'https://www.google.com' });
      } else if (res['data'] === 'report') {
        await chrome.tabs.update(details.tabId, { url: chrome.runtime.getURL(`index.html#/transactions?website=${request.origin}`) });
      } else if (res === 'approved') {
        processedDomains.add(domain);
        await chrome.storage.session.set({ processedDomains: Array.from(processedDomains) });
      } else if (res === 'skip') {
        // nothing
      } else {
        // urlScan failed (endpoint/network error) — handleBlacklisted returned the
        // raw error. The site is NOT confirmed blacklisted, so fail open (don't block
        // it); just log the real reason instead of res['error'] (undefined on an Error).
        console.error('[websiteProtection] blacklist scan failed:', res instanceof Error ? res.message : res);
      }
    }
  }
});

/**
 * Wallet-data reads stay closed while the wallet is locked: a connected dApp
 * must not keep reading UTxOs, addresses or account keys behind the lock
 * screen. Midnight's handlers already behave this way (requireMidnightWallet).
 */
function refuseWhileLocked(request: { id?: unknown }, sendResponse: (r: unknown) => void): boolean {
  if (!walletStore.isLocked) return false;
  sendResponse({ id: request.id, error: APIError.Refused, target: TARGET, sender: SENDER.extension });
  return true;
}

/**
 * Security settings of the logged-in wallet (Submit API endpoint, cross-device
 * trust and policy, push-notification registration and preferences) and new dApp
 * sessions (WalletConnect, CIP-45) cannot change behind the lock screen, nor can a
 * Google account's MPC registration be deleted. Options handlers only; answers
 * `{ success: false, error }` in the shape those handlers use.
 */
function refuseSettingsWhileLocked(request: { id?: unknown }, sendResponse: (r: unknown) => void, error: string = 'locked'): boolean {
  if (!walletStore.isLocked) return false;
  sendResponse({ id: request.id, data: { success: false, error }, target: TARGET, sender: SENDER.extension });
  return true;
}

app.add(METHOD.getBalance, async (request, sendResponse) => {
  if (refuseWhileLocked(request, sendResponse)) return;
  // Server-side whitelist enforcement (defense-in-depth): the content relay
  // pre-checks the whitelist client-side, but the background must not depend on
  // that. CIP-30 read methods are only reachable after enable(), so a legit
  // connected dApp always passes.
  if (!WalletStore.isWhitelisted(request.origin)) {
    sendResponse({ id: request.id, error: APIError.Refused, target: TARGET, sender: SENDER.extension });
    return;
  }
  try {
    const collateral = WalletStore.state.collateral;
    const utxosFromStorage = WalletStore.state.utxos;
    const balance = getBalance(utxosFromStorage as Cardano.Utxo[], collateral)
    sendResponse({
      id: request.id,
      data: balance.toCbor(),
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (e) {
    sendResponse({
      id: request.id,
      error: toDappError(e),
      target: TARGET,
      sender: SENDER.extension,
    });
  }
});

/**
 * Connects `origin` to the account an approved connect prompt names, switching
 * to it first when the user picked another account of the logged wallet (#1331).
 * Returns that wallet; null (the dApp is refused) when there is none to connect.
 */
function connectApproved(approval: ConnectApproval, shownForId: number | undefined, origin: string) {
  return connectApprovedAccount(approval, shownForId, origin, {
    loggedWallet: () => walletManager.getWallet(),
    wallets: async () => (await import('@/db/gero-db')).getAllWallets(),
    login: loginWallet,
    addConnectedDapp: (walletId, site) => WalletStore.addConnectedDapp(walletId, site),
  });
}

/** One CIP-30 connect prompt per tab and site, and no new one after a Decline (cardanoEnableGate.ts). */
const cardanoEnableGate = new CardanoEnableGate<ReplyOpts>();

app.add(METHOD.enable, (request, sendResponse) => {
  const { id, origin, send } = request;
  const tabId = send.tab?.id;
  const reply = (opts: ReplyOpts) => {
    sendResponse({
      id,
      ...opts,
      target: TARGET,
      sender: SENDER.extension,
    });
  };

  const favIconUrl = send.tab?.favIconUrl;
  // Only what the browser says about the site: page data in here could draw the prompt's own
  // notices, such as WalletConnect's "domain verified".
  const enablePayload = promptSite(origin, send);

  // CIP-30 is Cardano's API: a Bitcoin, Midnight or Solana wallet is never
  // offered to a Cardano dApp (the read handlers refuse it the same way).
  const cardanoLogged = () => walletManager.getWallet()?.chain === Blockchain.CARDANO;

  // Only an explicit approval connects; anything else is the user's Decline.
  const settleApproval = async (response: BackgroundResponse, shownForId: number | undefined): Promise<ReplyOpts> => {
    const approval = readConnectApproval(response);
    if (!approval) {
      cardanoEnableGate.recordDecline(tabId, origin);
      // CIP-30: a declined enable() rejects with APIError Refused.
      return { error: APIError.Refused };
    }
    // A cold-start prompt may have logged in a wallet of another chain.
    if (!cardanoLogged()) return { error: APIError.Refused };
    return (await connectApproved(approval, shownForId, origin)) ? { data: true } : { error: APIError.Refused };
  };

  const handleMiniGeroEnable = (): Promise<ReplyOpts> => {
    // Prefer this tab's panel port, else any open panel (same rationale as
    // handleMiniGeroSignTx — the panel may register under a different tab).
    const deliverTabId = typeof tabId === 'number' && miniGeroPorts.has(tabId) ? tabId : undefined;
    // Read the wallet fresh: a cold-start request may have logged a wallet in
    // between the initial check and the prompt.
    const shownForId = walletManager.getWallet()?.id;
    return sendToMiniGero('enable', enablePayload, deliverTabId)
      .then((response) => settleApproval(response, shownForId))
      .catch((err: unknown): ReplyOpts => {
        const message = errorMessage(err);
        // The panel's Reject answers with the hub's default reason.
        if (message === 'user_rejected') cardanoEnableGate.recordDecline(tabId, origin);
        return { error: message || APIError.InternalError };
      });
  };

  const openPopupForEnable = (): Promise<ReplyOpts> => {
    // Legacy popup window — only when the side panel itself can't open.
    const popupURL = chrome.runtime.getURL(
      `index.html#/${POPUP.dappConnect}?website=${encodeURIComponent(origin)}` +
        (favIconUrl ? `&favIconUrl=${encodeURIComponent(favIconUrl)}` : '')
    );
    // The popup may log a wallet in first (cold start); its group is read at the answer then.
    const shownForId = walletManager.getWallet()?.id;
    return focusOrCreatePopup(popupURL, 470, 600)
      // The popup shows the same embedding-site warning as the side panel.
      .then(newTab => Messaging.sendToPopupInternal(newTab.id, { ...request, embeddedIn: enablePayload.embeddedIn }))
      .then((response: BackgroundResponse) => settleApproval(response, shownForId))
      .catch((err): ReplyOpts => ({ error: toDappError(err) }));
  };

  const openSidePanelAndSend = async (): Promise<ReplyOpts> => {
    if (typeof tabId !== 'number') {
      return { error: APIError.InternalError };
    }
    // Phase 1: open the panel. A website-initiated enable carries no user
    // gesture, so chrome.sidePanel.open() can't open it — only a user action
    // may. When it can't open, show the prompt in a popup window instead of
    // waiting on a panel that never appears (that was the connecting-spinner
    // hang). The side panel is still used when the user already has it open
    // (routeEnable delivers to the existing port before reaching here).
    const opened = await openSidebar(tabId, 'sidepanel/index.html');
    if (!opened) {
      return openPopupForEnable();
    }
    // Phase 2: wait for ANY panel port (through a lock screen, up to the long
    // cap — not a 5s race that dumps the user into a popup while the wallet is
    // still locked or the panel registered under another tab).
    try {
      await waitForMiniGeroPort(DAPP_PANEL_PORT_WAIT_MS);
    } catch {
      return { error: APIError.Refused };
    }
    // Phase 3: deliver via the connected panel.
    return handleMiniGeroEnable();
  };

  // Primary: route through the drawer if ANY panel is open (handleMiniGeroEnable
  // prefers this tab's port, falls back to any). Only open a fresh panel when
  // none is connected.
  const prompt = () => (miniGeroPorts.size > 0 ? handleMiniGeroEnable() : openSidePanelAndSend());

  // The answer for a logged-in request when no prompt is needed; null when the user must be asked.
  const answerWithoutPrompt = (): ReplyOpts | null => {
    // OX Agent: [javascript-authorization-security] Refuses a Cardano dApp unless the logged wallet is a Cardano wallet
    if (!cardanoLogged()) return { error: APIError.Refused };
    if (WalletStore.isWhitelisted(origin)) return { data: true };
    // The user declined this site on this page: no new prompt until a reload.
    if (cardanoEnableGate.declined(tabId, origin)) return { error: APIError.Refused };
    return null;
  };

  const failed = (err: unknown) => reply({ error: errorMessage(err) || APIError.InternalError });

  const routeEnable = () => {
    const now = answerWithoutPrompt();
    if (now) return reply(now);
    // A repeated enable() while the prompt is up joins it instead of stacking another.
    const answer = typeof tabId === 'number' ? cardanoEnableGate.join(tabId, origin, prompt) : prompt();
    answer.then(reply, failed);
  };

  const coldStartEnable = () => {
    // Cold start: open the panel so the user can log in, then continue the
    // enable flow. Mirrors the popupLogin machinery (login wait, 5 min cap)
    // instead of returning AccountNotSet before any UI ever opens.
    if (typeof tabId !== 'number') {
      return reply({ error: APIError.AccountNotSet });
    }
    // A Decline holds while logged out too.
    if (cardanoEnableGate.declined(tabId, origin)) {
      return reply({ error: APIError.Refused });
    }
    const coldStart = (): Promise<ReplyOpts> => openSidebar(tabId, 'sidepanel/index.html')
      .then((opened): Promise<ReplyOpts> => {
        // No user gesture → the side panel can't open; log in and connect via
        // the popup window instead of waiting on a panel that never appears.
        if (!opened) return openPopupForEnable();
        return new Promise<boolean>((resolve) => {
          const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
          const started = Date.now();
          const interval = setInterval(() => {
            if (WalletStore.state.loggedWallet) {
              clearInterval(interval);
              resolve(true);
            } else if (Date.now() - started >= LOGIN_TIMEOUT_MS) {
              clearInterval(interval);
              resolve(false);
            }
          }, 250);
        }).then((loggedIn): ReplyOpts | Promise<ReplyOpts> => {
          if (!loggedIn) return { error: APIError.Refused };
          return answerWithoutPrompt() ?? prompt();
        });
      })
      .catch((): ReplyOpts => ({ error: APIError.InternalError }));
    // Repeated enable() calls while logged out share one login and one prompt;
    // a call made after the login joins it through routeEnable.
    cardanoEnableGate.join(tabId, origin, coldStart).then(reply, failed);
  };

  const route = () => {
    if (!walletManager.getWallet()) return coldStartEnable();
    routeEnable();
  };

  // A worker that just started has not logged its wallet back in: that is not a logged-out user,
  // and the site may be connected already, so nothing opens before the login is done.
  const starting = workerStart.pending(() => !!walletManager.getWallet());
  if (starting) starting.then(route).catch(failed);
  else route();

  // IMPORTANT: Return true so that Chrome knows we'll call sendResponse asynchronously
  return true;
});

app.add(METHOD.isEnabled, (request, sendResponse) => {
  // The connected sites are the open wallet's: a starting worker may not have read them yet.
  const starting = workerStart.pending(() => !!walletManager.getWallet());
  (starting ?? Promise.resolve())
    .then(() => isWhitelisted(request.origin))
    .then((whitelisted) => {
      sendResponse({
        id: request.id,
        data: whitelisted,
        target: TARGET,
        sender: SENDER.extension,
      });
    })
    .catch(() => {
      sendResponse({
        id: request.id,
        error: APIError.InternalError,
        target: TARGET,
        sender: SENDER.extension,
      });
    });
});

app.add(METHOD.getAddress, async (request, sendResponse) => {
  if (refuseWhileLocked(request, sendResponse)) return;
  if (!WalletStore.isWhitelisted(request.origin)) {
    sendResponse({ id: request.id, error: APIError.Refused, target: TARGET, sender: SENDER.extension });
    return;
  }
  const loggedWallet = WalletStore.state.loggedWallet
  if (!loggedWallet) {
    sendResponse({
      id: request.id,
      error: APIError.AccountNotSet,
      target: TARGET,
      sender: SENDER.extension,
    });
    return;
  }
  // The dApp API supports Cardano wallets only
  if (loggedWallet.chain !== Blockchain.CARDANO) {
    sendResponse({
      id: request.id,
      error: APIError.Refused,
      target: TARGET,
      sender: SENDER.extension,
    });
    return;
  }
  sendResponse({
    id: request.id,
    data: Cardano.Address.fromBech32(loggedWallet.baseAddress).toBytes(),
    target: TARGET,
    sender: SENDER.extension,
  });
});

app.add(METHOD.getAddressBech32, async (request, sendResponse) => {
  // dApp (CIP-30) callers need the whitelist; page requests always carry the
  // relay-stamped origin. The one origin-less caller is our own content script,
  // handing the address to Bring cashback (content.ts getWalletAddress): it gets
  // it only while the user has cashback on. Nobody gets it while locked.
  if (refuseWhileLocked(request, sendResponse)) return;
  const releasable = await mayReleaseAddress({
    origin: request.origin,
    locked: walletStore.isLocked,
    isWhitelisted: (origin) => WalletStore.isWhitelisted(origin),
    bringOptedOut: () => readBringOptOut(),
  });
  if (!releasable) {
    sendResponse({ id: request.id, error: APIError.Refused, target: TARGET, sender: SENDER.extension });
    return;
  }
  const loggedWallet = WalletStore.state.loggedWallet;
  if (!loggedWallet || !loggedWallet.baseAddress) {
    sendResponse({
      id: request.id,
      error: APIError.AccountNotSet,
      target: TARGET,
      sender: SENDER.extension,
    });
    return;
  }
  sendResponse({
    id: request.id,
    data: loggedWallet.baseAddress,
    target: TARGET,
    sender: SENDER.extension,
  });
});

app.add(METHOD.isWhitelisted, async (request, sendResponse) => {
  try {
    const whitelisted = await isWhitelisted(request.origin);
    if (whitelisted) {
      sendResponse({
        data: whitelisted,
        target: TARGET,
        sender: SENDER.extension,
      });
    } else {
      sendResponse({
        error: APIError.Refused,
        target: TARGET,
        sender: SENDER.extension,
      });
    }
  } catch (e) {
    console.error('[isWhitelisted] handler error:', e);
    sendResponse({
      error: APIError.InternalError,
      target: TARGET,
      sender: SENDER.extension,
    });
  }
});

interface WhitelistedEntry {
  domain: string;
  id: number;
}

async function isWhitelisted(origin: string): Promise<boolean> {
  const whitelisted: WhitelistedEntry[] = WalletStore.state.connectedDapps || [];
  return whitelisted.some(el => el.domain && matchesDappWhitelistEntry(origin, String(el.domain)));
}

app.add(METHOD.getNetworkId, async (request, sendResponse) => {
  if (!WalletStore.isWhitelisted(request.origin)) {
    sendResponse({ id: request.id, error: APIError.Refused, target: TARGET, sender: SENDER.extension });
    return;
  }
  const loggedWallet = WalletStore.state.loggedWallet
  if (!loggedWallet) {
    sendResponse({
      id: request.id,
      error: APIError.AccountNotSet,
      target: TARGET,
      sender: SENDER.extension,
    });
  } else {
    sendResponse({
      id: request.id,
      data: networks.resolveNetworkId(loggedWallet['chain'], loggedWallet['network']),
      target: TARGET,
      sender: SENDER.extension,
    });
  }
});

app.add(METHOD.getRewardAddresses, async (request, sendResponse) => {
  if (refuseWhileLocked(request, sendResponse)) return;
  if (!WalletStore.isWhitelisted(request.origin)) {
    sendResponse({ id: request.id, error: APIError.Refused, target: TARGET, sender: SENDER.extension });
    return;
  }
  const loggedWallet = WalletStore.state.loggedWallet
  if (!loggedWallet) {
    sendResponse({
      id: request.id,
      error: APIError.AccountNotSet,
      target: TARGET,
      sender: SENDER.extension,
    });
  } else {
    const address = getRewardAddress(loggedWallet.publicKey, loggedWallet.chain, loggedWallet.network);
    sendResponse({
      id: request.id,
      data: [address.toBytes()],
      target: TARGET,
      sender: SENDER.extension,
    });
  }
});

app.add(METHOD.getUtxos, async (request, sendResponse) => {
  if (refuseWhileLocked(request, sendResponse)) return;
  if (!WalletStore.isWhitelisted(request.origin)) {
    sendResponse({ id: request.id, error: APIError.Refused, target: TARGET, sender: SENDER.extension });
    return;
  }
  try {
    const utxosFromStorage = WalletStore.state.utxos as Cardano.Utxo[];
    const collateral = WalletStore.state.collateral;
    const utxos = getUtxos(request.data.amount, request.data.paginate, utxosFromStorage, collateral)
    let res: string[] | null;
    if (utxos) {
      // LEGACY support => TODO change in the future
      res = utxos.map((utxo) => utxo.toCbor())
    } else {
      res = null
    }
    sendResponse({
      id: request.id,
      data: res,
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (e) {
    sendResponse({
      id: request.id,
      error: toDappError(e),
      target: TARGET,
      sender: SENDER.extension,
    });
  }
});

/**
 * The Nexus shared-pool collateral is Gero's own ADA, so only TRUSTED dApps may
 * draw from it. A dApp qualifies only when its origin is BOTH (a) on Gero's
 * curated allowlist — served by the feature-flag service (`collateralTrustedDapps`)
 * and mirrored to chrome.storage.local for the background — AND (b) already
 * connected/whitelisted by the user. Dev convenience: on a non-mainnet network,
 * localhost origins pass the allowlist half so the preprod test harness works
 * without touching the remote list (never applies on mainnet).
 */
async function isTrustedCollateralDapp(origin?: string): Promise<boolean> {
  if (!origin) return false;
  // Canonicalize to scheme+host+port. A gate on Gero's own ADA must match origins
  // EXACTLY — never substring/startsWith/endsWith, which "https://app.minswap.org"
  // would let "https://app.minswap.org.evil.com" (or "…minswap.org#@x") bypass.
  let reqOrigin: string;
  try {
    reqOrigin = new URL(origin).origin;
  } catch {
    return false; // unparseable origin → untrusted
  }
  // (b) user must have connected/whitelisted the dApp.
  if (!WalletStore.isWhitelisted(origin)) return false;
  // (a) Gero-curated allowlist — entries are full origins, compared by exact equality.
  try {
    const list = (await readFeatureFlagMirror())['collateralTrustedDapps'];
    if (Array.isArray(list) && list.some((e) => {
      if (typeof e !== 'string' || e.length === 0) return false;
      try {
        return new URL(e).origin === reqOrigin;
      } catch {
        return false; // malformed allowlist entry → ignore, never match
      }
    })) {
      return true;
    }
  } catch (e) {
    debugLog('[collateral] trusted-dapp allowlist read failed:', e);
  }
  // Dev-only fallback: localhost harness on an EXPLICIT non-mainnet network.
  // Require a logged-in wallet whose network resolves to a known testnet id — a
  // null/unknown wallet must NOT enable the bypass (fail closed).
  const wallet = WalletStore.state.loggedWallet;
  const netId = wallet ? networks.resolveNetworkId(wallet.chain, wallet.network) : undefined;
  const isNonMainnet = typeof netId === 'number' && netId !== 1;
  const isLocalDev = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(reqOrigin);
  return isNonMainnet && isLocalDev;
}

app.add(METHOD.getCollateral, async (request, sendResponse) => {
  // This handler ends `return true`, so its early exits must return a value too.
  if (refuseWhileLocked(request, sendResponse)) return true;
  // Server-side whitelist gate (defense-in-depth), mirroring getBalance:
  // only a connected dApp may read collateral UTxOs.
  if (!WalletStore.isWhitelisted(request.origin)) {
    sendResponse({ id: request.id, error: APIError.Refused, target: TARGET, sender: SENDER.extension });
    return true;
  }
  const storedUtxos = WalletStore.state.utxos;
  try {
    const allowNexusFallback = await isTrustedCollateralDapp(request.origin);
    const utxos: string[] = await getCollateral(request.data.params, storedUtxos as Cardano.Utxo[], { allowNexusFallback })
    sendResponse({
      id: request.id,
      data: utxos,
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (e) {
    console.error('[CIP-30] getCollateral error:', e);
    sendResponse({
      id: request.id,
      error: toDappError(e),
      target: TARGET,
      sender: SENDER.extension,
    });
  }
  return true; // IMPORTANT: return true for async handlers
});

app.add(METHOD.getUsedAddresses, async (request, sendResponse) => {
  if (refuseWhileLocked(request, sendResponse)) return;
  if (!WalletStore.isWhitelisted(request.origin)) {
    sendResponse({ id: request.id, error: APIError.Refused, target: TARGET, sender: SENDER.extension });
    return;
  }
  try {
    const loggedWallet = WalletStore.state.loggedWallet
    if (!loggedWallet) {
      sendResponse({
        id: request.id,
        error: APIError.AccountNotSet,
        target: TARGET,
        sender: SENDER.extension,
      })
    }
    const addresses = getUsedAddresses(WalletStore.state.keys, request?.data?.paginate);
    sendResponse({
      id: request.id,
      data: addresses,
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (e) {
    sendResponse({
      id: request.id,
      error: toDappError(e),
      target: TARGET,
      sender: SENDER.extension,
    });
  }
});

app.add(METHOD.getUnusedAddresses, async (request, sendResponse) => {
  if (refuseWhileLocked(request, sendResponse)) return;
  if (!WalletStore.isWhitelisted(request.origin)) {
    sendResponse({ id: request.id, error: APIError.Refused, target: TARGET, sender: SENDER.extension });
    return;
  }
  try {
    const loggedWallet = WalletStore.state.loggedWallet
    if (!loggedWallet) {
      sendResponse({
        id: request.id,
        error: APIError.AccountNotSet,
        target: TARGET,
        sender: SENDER.extension,
      })
    }
    const addressesRes = getUnusedAddresses(loggedWallet.publicKey, loggedWallet.chain, loggedWallet.network, WalletStore.state.keys);
    sendResponse({
      id: request.id,
      data: addressesRes,
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (e) {
    console.error(e)
    sendResponse({
      id: request.id,
      error: toDappError(e),
      target: TARGET,
      sender: SENDER.extension,
    });
  }
});

/**
 * popupLogin — open the side panel so the user can pick a wallet.
 *
 * The side panel's own SPA (`sidepanel/index.html`) already renders
 * `WalletSelector` whenever no wallet is active, and auto-flips to the
 * mini-Gero UI once one becomes active. Rather than route to a bespoke
 * `Login.vue` page and round-trip through a port, we simply open the
 * side panel and poll `WalletStore.loggedWallet` until it is set (or the
 * user walks away and we time out).
 */
app.add(METHOD.popupLogin, async (request, sendResponse) => {
  const reply = (opts: ReplyOpts) =>
    sendResponse({ id: request.id, ...opts, target: TARGET, sender: SENDER.extension });

  // Our own content script calls this without an origin (Bring's "log in"
  // button, reachable only from Bring's own iframe). A page request always
  // carries one and must come from a connected site.
  if (request.origin !== undefined && !WalletStore.isWhitelisted(request.origin)) {
    return reply({ error: APIError.Refused });
  }

  // If somehow already logged in, resolve immediately.
  if (WalletStore.state.loggedWallet) {
    return reply({ data: 'login' });
  }

  const tabId = request.send?.tab?.id;
  const canUseSidePanel = !!request.data?.userGesture && typeof tabId === 'number';

  try {
    const panelOpened = canUseSidePanel && (await openSidebar(tabId as number, 'sidepanel/index.html'));
    if (!panelOpened) {
      // Fallback: open the side-panel SPA in a popup window when no user
      // gesture is present (chrome.sidePanel.open requires one) or the
      // browser has no Side Panel API at all (Opera).
      const popupURL = chrome.runtime.getURL('sidepanel/index.html');
      await focusOrCreatePopup(popupURL, 470, 600);
    }
  } catch (e) {
    console.error('[popupLogin] failed to open side panel', e);
    return reply({ error: APIError.InternalError });
  }

  // Wait for the user to pick a wallet. Resolves once `loggedWallet` flips
  // from null to a wallet, rejects after 5 minutes of inactivity.
  const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
  const POLL_MS = 250;
  const ok = await new Promise<boolean>((resolve) => {
    const started = Date.now();
    const interval = setInterval(() => {
      if (WalletStore.state.loggedWallet) {
        clearInterval(interval);
        resolve(true);
      } else if (Date.now() - started >= LOGIN_TIMEOUT_MS) {
        clearInterval(interval);
        resolve(false);
      }
    }, POLL_MS);
  });

  if (ok) {
    reply({ data: 'login' });
  } else {
    reply({ error: APIError.Refused });
  }
});

/** Active wallet id, as the side-panel wallet-switch guard reads it. */
function activeWalletId(): string | undefined {
  return (WalletStore.state.loggedWallet as { id?: string } | null)?.id;
}

/**
 * Build a reply that only releases a signing result while the consent behind it
 * still holds (origin connected, same wallet as at request time); otherwise the
 * dApp gets Refused. Covers the side panel and the popup path alike.
 */
function guardedSignReply(
  request: { id?: unknown; origin?: string },
  sendResponse: (r: unknown) => void,
): (opts: ReplyOpts) => void {
  const ctx = { origin: request.origin, walletIdAtRequest: activeWalletId() };
  return (opts: ReplyOpts) => {
    const releasing = opts.data !== undefined && opts.error == null;
    const safe = releasing && !approvalStillValid(ctx, (o) => WalletStore.isWhitelisted(o), activeWalletId())
      ? { error: APIError.Refused }
      : opts;
    sendResponse({ id: request.id, ...safe, target: TARGET, sender: SENDER.extension });
  };
}

app.add(METHOD.signData, (request, sendResponse) => {
  // Releases the signature only while the origin is still connected and the
  // wallet is unchanged since the request (revoke / switch during the prompt).
  const signDataReply = guardedSignReply(request, sendResponse);
  // The content relay now fast-paths sign requests straight to background
  // (see messaging.ts) so the user gesture survives to sidePanel.open();
  // enforce the whitelist here instead of in that pre-check round-trip.
  if (!WalletStore.isWhitelisted(request.origin)) {
    return signDataReply({ error: APIError.Refused });
  }
  // Gero's own proofs (device registration, support login) are signData too, and a
  // payload that is not plain hex could smuggle one past that check.
  const signDataRefused = signDataRefusal(request.data?.payload);
  if (signDataRefused === 'invalid') {
    return signDataReply({ error: { code: APIError.InvalidRequest.code, info: INVALID_SIGN_DATA_PAYLOAD_MESSAGE } });
  }
  if (signDataRefused === 'reserved') {
    return signDataReply({ error: { code: APIError.Refused.code, info: RESERVED_SIGN_DATA_MESSAGE } });
  }

  // Explicit fields only: never spread page-supplied data into the approval
  // payload, or extra fields (e.g. a decoy `message`) reach the prompt and can
  // change what the user is shown without changing what gets signed.
  const signDataRequest = (request.data ?? {}) as { address?: unknown; payload?: unknown };
  const signDataPayload = {
    address: typeof signDataRequest.address === 'string' ? signDataRequest.address : '',
    payload: typeof signDataRequest.payload === 'string' ? signDataRequest.payload : '',
    website: request.origin,
    favIconUrl: request.send?.tab?.favIconUrl,
    embeddedIn: embeddingSite(request.origin, request.send),
  };
  const tabId = request.send?.tab?.id;

  const handleMiniGeroSignData = () => {
    return sendToMiniGero('signData', signDataPayload, tabId)
      .then((response) => signDataReply({ data: response.data }));
  };

  const openSidePanelForSignData = () => {
    if (typeof tabId !== 'number') {
      return signDataReply({ error: APIError.InternalError });
    }
    openSidebar(tabId, 'sidepanel/index.html')
      // No user gesture → the panel can't open; skip the 5s port wait and fall
      // straight to the popup window (via the catch below).
      .then((opened) => opened ? waitForMiniGeroPort(5000, tabId) : Promise.reject(new Error('side panel needs a user gesture')))
      .then(() => handleMiniGeroSignData())
      .catch(() => {
        // Fallback: popup window
        const popupURL = chrome.runtime.getURL(`index.html#/${POPUP.dappSignData}?website=${encodeURIComponent(request.origin)}`);
        focusOrCreatePopup(popupURL, 470, 600)
          // embeddedIn: same embedding-site warning as the side panel.
          .then((tab) => Messaging.sendToPopupInternal(tab.id, { ...request, embeddedIn: signDataPayload.embeddedIn }))
          .then((response: BackgroundResponse) => {
            if (response.data) signDataReply({ data: response.data });
            else if (response.error) signDataReply({ error: response.error });
            else signDataReply({ error: APIError.InternalError });
          })
          .catch((e) => signDataReply({ error: toDappError(e) }));
      });
  };

  // Primary: route through mini-gero side panel drawer
  if (typeof tabId === 'number' && miniGeroPorts.has(tabId)) {
    handleMiniGeroSignData()
      .catch((err: unknown) => {
        signDataReply({ error: errorMessage(err) || APIError.InternalError });
      });
  } else {
    openSidePanelForSignData();
  }
});

/**
 * CIP-113 preflight: refuse to sign a transaction spending one of this wallet's
 * programmable UTxOs. Keeping them out of walletStore.utxos already stops Gero
 * selecting or disclosing them, but a caller that derives the address itself can
 * still hand over a complete transaction.
 *
 * Runs at REQUEST ENTRY, before the approval UI, so it covers every downstream signer
 * for anything already known to be programmable. It is NOT a signature-time check: a
 * UTxO first learned while the prompt is open is re-checked right before signing by
 * WalletBg.signTx on the software path, by the TREZOR handler, and through
 * CIP113_SIGN_PREFLIGHT by the signers that run in a document (Ledger, Keystone, Trezor
 * over WebUSB).
 *
 * Also refuses a CIP-113 transfer needing one of this wallet's keys (cip113Guard.ts), which
 * covers a programmable UTxO created since the last sync. Never reads the Send allowance
 * (cip113Allowance.ts): every dApp path stays refused.
 *
 * Returns a reason string when the transaction must be refused, else null.
 */
function refusalForProgrammableInputs(txCbor: unknown): string | null {
  if (typeof txCbor !== 'string' || !txCbor) return null;
  const wallet = walletManager.getWallet();
  if (!wallet?.findProgrammableInputs) return null;
  const globalScripts = new Set(networks.resolveCip113GlobalScriptHashes(wallet.chain, wallet.network));
  // Before the parse, not after: with CIP-113 off there is nothing to refuse, and every
  // signTx on such a network takes this branch. deserializeCardanoJsSdkTx() on the request
  // path is not free.
  if (globalScripts.size === 0 && wallet.hasProgrammableInputs && !wallet.hasProgrammableInputs()) return null;
  try {
    const tx = deserializeCardanoJsSdkTx(txCbor);
    const hits = wallet.findProgrammableInputs(tx);
    if (hits.length > 0) return `CIP-113: refusing to sign, transaction spends programmable-token UTxOs ${hits.join(', ')}`;
    // A programmable UTxO not synced yet is missing from the index; a transfer that needs
    // one of this wallet's keys is moving it all the same (cip113Guard.ts).
    if (cip113TransferNeedsOwnKey(tx, globalScripts, ownKeys(WalletStore.state.keys).keyHashes)) {
      return "CIP-113: refusing to sign, transaction runs a programmable-token transfer that needs this wallet's key";
    }
    return null;
  } catch (e) {
    // Unparseable here means the signer would fail anyway — don't refuse spuriously.
    debugLog('CIP-113 preflight could not parse transaction:', e);
    return null;
  }
}

/**
 * The refusal at a dApp signing entry, before the approval UI opens. Returns the fixed message the
 * entry sends back (friendlyTxError() localises each), or null:
 * - a transaction marked to fail (isValid: false), read from its CBOR. It only forfeits its
 *   collateral, which an input's witness can authorise; no dApp sends one honestly, and no Gero
 *   flow builds one;
 * - a CIP-113 programmable input (refusalForProgrammableInputs).
 * Never reads the Send allowance: every dApp path stays refused.
 */
function dappSignRefusal(txCbor: unknown): string | null {
  if (isMarkedToFailCbor(txCbor)) return MARKED_TO_FAIL_SIGN_REFUSAL_MESSAGE;
  const programmable = refusalForProgrammableInputs(txCbor);
  if (programmable) debugLog(programmable);
  return programmable ? CIP113_SIGN_REFUSAL_MESSAGE : null;
}

/** Why a hardware signer was refused: `reason` for the log, `message` for the page that asked. */
interface HardwareSignRefusal {
  reason: string;
  message: string;
}

/**
 * The market half of the hardware refusal: a transaction that creates a Gero listing or spends
 * one of this wallet's own is signed on a device only with an authorization for its exact id
 * (marketAllowance.ts): the allowance a market prepare handler granted, or the pass a dApp
 * signing entry opened for the request (whose approval screen previews the listing). It is
 * only read here: the device may still be declined, and both go on their own.
 */
function marketSignRefusal(txCbor: unknown): string | null {
  if (typeof txCbor !== 'string' || !txCbor) return null;
  const wallet = walletManager.getWallet();
  if (!wallet?.findMarketTouch) return null;
  try {
    const tx = deserializeCardanoJsSdkTx(txCbor);
    const hits = wallet.findMarketTouch(tx);
    // OX Agent: Authorization prevented by refusing a device signature for a market transaction without an allowance or dApp pass
    if (hits.length > 0 && !hasMarketAuthorization(wallet.id, tx.id, hits)) {
      return `NFT market: refusing to sign, unverified market transaction ${hits.join(', ')}`;
    }
    return null;
  } catch (e) {
    // Unparseable here means the signer would fail anyway, as for CIP-113 above.
    debugLog('NFT market preflight could not parse transaction:', e);
    return null;
  }
}

/**
 * The refusals for a hardware signer, which Gero's own flows reach through an extension page
 * only: the one CIP-113 transfer CIP113_PREPARE_TRANSFER verified passes
 * (refusalForProgrammableInputs otherwise), and so does a market transaction that holds an
 * allowance or a dApp pass (marketSignRefusal). None is used up here (the device may still be
 * declined); they expire on their own. A transaction marked to fail is refused whatever it holds.
 * A refusal says which message the page reports.
 */
function hardwareSignRefusal(txCbor: unknown): HardwareSignRefusal | null {
  if (isMarkedToFailCbor(txCbor)) {
    return { reason: 'refusing to sign a transaction marked to fail', message: MARKED_TO_FAIL_SIGN_REFUSAL_MESSAGE };
  }
  const refusal = refusalForProgrammableInputs(txCbor);
  if (refusal) {
    const wallet = walletManager.getWallet();
    let allowed = false;
    try {
      const tx = deserializeCardanoJsSdkTx(txCbor as string);
      if (wallet && hasCip113SignAllowance(wallet.id, tx.id, wallet.findProgrammableInputs(tx))) allowed = true;
    } catch {
      // Unparseable: keep the refusal.
    }
    if (!allowed) return { reason: refusal, message: CIP113_SIGN_REFUSAL_MESSAGE };
  }
  const market = marketSignRefusal(txCbor);
  return market ? { reason: market, message: NFT_MARKET_SIGN_REFUSAL_MESSAGE } : null;
}

// What the Gero NFT market's prepare handlers need from the worker. The page sends the NFT or the
// listing and a price; everything else (the wallet's addresses, keys, UTxOs, listings and the
// protocol parameter) is read here, never from the request.
const marketPrepareDeps: MarketHandlerDeps = {
  booted,
  getWallet: () => walletManager.getWallet(),
  // Cardano only: the handlers refuse any other chain.
  getState: () => ({
    utxos: (WalletStore.state.utxos ?? []) as Cardano.Utxo[],
    keys: WalletStore.state.keys,
    collateral: WalletStore.state.collateral,
    listedListings: WalletStore.state.listedListings,
    coinsPerUtxoByte: NetworkStore.state.epochParams?.coinsPerUtxoByte,
  }),
  deployments: (chain, network) => networks.resolveNftMarketDeployments(chain, network),
  build: {
    list: (buildRequest, network) => nexusTxApi.buildNftMarketList(buildRequest, network),
    reprice: (buildRequest, network) => nexusTxApi.buildNftMarketReprice(buildRequest, network),
    cancel: (buildRequest, network) => nexusTxApi.buildNftMarketCancel(buildRequest, network),
    buy: (buildRequest, network) => nexusTxApi.buildNftMarketBuy(buildRequest, network),
    migrate: (buildRequest, network) => nexusTxApi.buildNftMarketMigrate(buildRequest, network),
  },
  lookupListing: (ref, network) => nftMarketApi.listing(ref, network),
  lookupChainUtxo: (ref, network) => fetchListingUtxoProven(ref, network),
  lookupLegacy: (ownerPkhs, network) => fetchLegacyListings(ownerPkhs, network),
  royalties: (policyId, network) => nftMarketApi.royalties(policyId, network),
  markNexusLent,
  grantAllowance: grantMarketSignAllowance,
  // The listing a verified list, reprice or move creates, for the sale alert (NOTIFY_WATCH_LISTINGS).
  rememberListing: rememberVerifiedListing,
};

// The same refusal for a signer outside the worker: Ledger, Keystone and Trezor over WebUSB
// sign in a document (ledger.ts, keystone.ts, trezorDispatch.ts), which cannot read the
// refusal index, so they ask here first.
app.addToOptions(MessageTypes.CIP113_SIGN_PREFLIGHT, async (request, sendResponse) => {
  // A worker this message woke may not have restored the wallet yet, and without it the
  // check would pass everything.
  await booted();
  // `message` names the refusal, so the page shows why (assertCip113SignAllowed).
  const refusal = hardwareSignRefusal(request.data?.txCbor);
  if (refusal) debugLog(refusal.reason);
  // `message` is what the page throws: CIP-113's or the market's, so each flow can map its own.
  sendResponse({
    id: request.id,
    data: { success: true, refused: refusal !== null, ...(refusal ? { message: refusal.message } : {}) },
    target: TARGET,
    sender: SENDER.extension,
  });
});

// Gero's own Send of a CIP-113 token. The page sends only what the user asked for; the
// worker chooses the inputs, has Nexus build, verifies the result, and only then allows
// that exact transaction to be signed once (WalletBg.signTx). The CBOR goes back untouched:
// the page signs and submits these bytes, never a re-encoding.
app.addToOptions(MessageTypes.CIP113_PREPARE_TRANSFER, async (request, sendResponse) => {
  const reply = (data: unknown) => sendResponse({ id: request.id, data, target: TARGET, sender: SENDER.extension });
  try {
    await booted();
    const wallet = walletManager.getWallet();
    if (!wallet) throw new Cip113PrepareError('WALLET_UNSUPPORTED', 'Wallet instance not available');
    const prepared = await prepareCip113Transfer(request.data, {
      walletId: wallet.id,
      chain: wallet.chain,
      network: wallet.network,
      walletType: wallet.type,
      programmableUtxos: wallet.cip113TransferCandidates(),
      // Cardano only: prepareCip113Transfer refuses any other chain.
      ownUtxos: (WalletStore.state.utxos ?? []) as Cardano.Utxo[],
      keys: WalletStore.state.keys,
      reservedCollateral: WalletStore.state.collateral,
      changeAddress: wallet.baseAddress,
      build: (buildRequest, network) => nexusTxApi.buildCip113Transfer(buildRequest, network),
    });
    // Checked again here: the wallet may have switched while Nexus was building.
    if (walletManager.getWallet()?.id !== wallet.id) {
      throw new Cip113PrepareError('WALLET_UNSUPPORTED', 'The wallet changed while the transfer was being built');
    }
    grantCip113SignAllowance(wallet.id, prepared.txId, prepared.programmableRefs);
    // A failed co-signature of Nexus pool collateral is then fatal in SIGN_TX, as for DUST.
    if (prepared.sponsoredCollateralRef) markNexusLent(prepared.sponsoredCollateralRef);
    reply({ success: true, result: { txCbor: prepared.txCbor, txId: prepared.txId, summary: prepared.summary } });
  } catch (error) {
    const prepareError = error instanceof Cip113PrepareError ? error : null;
    debugLog('CIP-113 prepare refused:', prepareError?.code ?? 'UNEXPECTED');
    reply({
      success: false,
      error: getErrorMessage(error),
      errorCode: prepareError?.code ?? 'BUILD_FAILED',
      ...(prepareError?.maxSingleTransfer ? { maxSingleTransfer: prepareError.maxSingleTransfer } : {}),
    });
  }
});

// NFT rescue: cancel the wallet's own stuck listings and offers at the closed marketplace's
// legacy contracts. The page sends only the refs. The worker checks they belong to the wallet,
// has Nexus build the cancel, verifies the CBOR (legacyCancelVerify) and returns it untouched
// for the page to sign. No CIP-113 allowance: a legacy cancel spends no programmable input.
app.addToOptions(MessageTypes.LEGACY_LISTING_PREPARE_CANCEL, legacyCancelPrepareHandler({
  booted,
  getWallet: () => walletManager.getWallet(),
  // Cardano only: prepareLegacyCancel refuses any other chain.
  getState: () => ({
    utxos: (WalletStore.state.utxos ?? []) as Cardano.Utxo[],
    keys: WalletStore.state.keys,
    collateral: WalletStore.state.collateral,
  }),
  lookup: (ownerPkhs, network) => fetchLegacyListings(ownerPkhs, network),
  build: (buildRequest, network) => nexusTxApi.buildLegacyCancel(buildRequest, network),
  markNexusLent,
}));

// Gero Drops: claim the GERO (and other project tokens) the wallet's stake earned. The page sends
// only the project ids. The worker picks proven fee inputs at its own key addresses, has Nexus
// build, proves every other input from its creating transaction, verifies the CBOR
// (dropClaimVerify) and registers that exact claim for its one signature (dropClaimSigning):
// WalletBg.signTx then plans witnesses from the verified inputs and keys only.
app.addToOptions(MessageTypes.DROPS_PREPARE_CLAIM, dropClaimPrepareHandler({
  booted,
  getWallet: () => walletManager.getWallet(),
  // Cardano only: prepareDropClaim refuses any other chain.
  getState: () => ({
    keys: WalletStore.state.keys,
    collateral: WalletStore.state.collateral as Cardano.Utxo | null,
  }),
  build: (buildRequest, network) => buildDropClaim(buildRequest, network),
  cborSources: (network) => [historySource(WalletStore.state.transactions as unknown[]), backendSource(network)],
  registerSigning: registerDropClaimSigning,
  // The tip Gero Sync pushed to this worker, never Nexus's: bounds the claim's validity.
  tipSlot: (network) => currentDropTipSlot(network, NetworkStore.state.tip, Date.now()),
}));

// Gero NFT market: list, reprice, cancel, buy and move a legacy listing. The worker chooses every
// address, key and input, has Nexus build, verifies the CBOR (verifyListing, verifyBuy,
// verifyMigrate), allows that exact transaction id to be signed once (marketAllowance) and
// returns the bytes untouched for the page to sign. Extension pages only (senderTrust).
app.addToOptions(MessageTypes.NFT_MARKET_PREPARE_LIST, marketPrepareHandler('list', marketPrepareDeps));
app.addToOptions(MessageTypes.NFT_MARKET_PREPARE_REPRICE, marketPrepareHandler('reprice', marketPrepareDeps));
app.addToOptions(MessageTypes.NFT_MARKET_PREPARE_CANCEL, marketPrepareHandler('cancel', marketPrepareDeps));
app.addToOptions(MessageTypes.NFT_MARKET_PREPARE_BUY, marketPrepareHandler('buy', marketPrepareDeps));
app.addToOptions(MessageTypes.NFT_MARKET_PREPARE_MIGRATE, marketPrepareHandler('migrate', marketPrepareDeps));

// The sale alert for a listing the wallet just made (list, reprice, move): the page asks, the worker
// decides. The wallet is the logged one, the listing one the worker verified (or one of the wallet's own
// verified listings), the owner that listing's datum owner and a key of this account (listingWatch.ts).
// Non-fatal for the page: `{ result: 'ok' | 'not_registered' | 'failed' }`. Extension pages only (senderTrust).
const listingWatchDeps: ListingWatchDeps = {
  booted,
  getWallet: () => walletManager.getWallet(),
  getState: () => ({
    keys: WalletStore.state.keys,
    listedListings: WalletStore.state.listedListings,
  }),
  // The same union of keys the wallet recognises its own listings by (WalletBg.ownListingIdentity).
  derivedPaymentKeyHashes: () => walletManager.getWallet()?.derivePaymentCredentials() ?? [],
  watch: (input) => notifyActions.watchListings(input),
};
app.addToOptions(MessageTypes.NOTIFY_WATCH_LISTINGS, watchListingsHandler(listingWatchDeps));

/** A dApp request as `app.add` hands it to a handler. */
type DappSignRequest = Parameters<Parameters<typeof app.add>[1]>[0];

/**
 * Shows a dApp's sign prompt and relays its answer: the side panel when one is open (or can be
 * opened with the page's gesture), otherwise a popup window on `popupRoute`. Shared by CIP-30
 * `signTx` and CIP-103 `signTxs`, so both take the same path and the same busy rule.
 */
function routeDappSignPrompt(
  request: DappSignRequest,
  reply: (opts: ReplyOpts) => void,
  panelMethod: 'signTx' | 'signTxs',
  payload: { embeddedIn?: string } & Record<string, unknown>,
  popupRoute: string,
): void {
  const tabId = request.send?.tab?.id;

  const handleMiniGero = () => {
    // Prefer this tab's panel port, but fall back to any open panel. The panel
    // registers its port under whatever tab was active when it connected (see
    // dappRequestHub.resolveTabId), which isn't always the dApp's tab — with a
    // single side panel open, routing to it is correct and beats hanging.
    const deliverTabId = typeof tabId === 'number' && miniGeroPorts.has(tabId) ? tabId : undefined;
    return sendToMiniGero(panelMethod, payload, deliverTabId)
      .then((response) => reply({ data: response.data }));
  };

  // Pop a popup window on the sign route, send the request, and wire the
  // response back to the dApp. Used as the fallback when opening the side panel fails.
  const openPopup = async () => {
    // embeddedIn: the browser-derived embedding site, so the popup warns like the side panel.
    // A CIP-103 batch popup gets the validated payload as its data, never the dApp's raw `txs`,
    // so it reviews and sends exactly the CBOR the entry checks were run on.
    const requestCopy = {
      ...JSON.parse(JSON.stringify(request)),
      ...(panelMethod === 'signTxs' ? { data: payload } : {}),
      embeddedIn: payload.embeddedIn,
    };
    // A pending sign prompt belongs to its origin: another origin's request
    // is refused rather than allowed to close it and take its place. The same
    // origin may supersede its own pending prompt on the same route. Both sign
    // routes count, so a batch never opens over another site's single prompt.
    const windows = await chrome.windows.getAll({ populate: true });
    const popupTabs = windows
      .filter((w) => w.type === 'popup')
      .flatMap((w) => (w.tabs ?? []).map((tab) => ({ windowId: w.id, url: tab.url })));
    const pageUrl = chrome.runtime.getURL('index.html');
    const urls = popupTabs.map((t) => t.url);
    const decision = decideSignTxPopup(urls, request.origin ?? '', popupRoute, pageUrl);
    const otherRoute = popupRoute === POPUP.signTx ? POPUP.signTxs : POPUP.signTx;
    if (decision.action === 'busy' || decideSignTxPopup(urls, request.origin ?? '', otherRoute, pageUrl).action === 'busy') {
      return reply({ error: popupBusyError(request) });
    }
    for (const t of popupTabs) {
      if (t.url && decision.closeTabUrls.includes(t.url) && typeof t.windowId === 'number') {
        await chrome.windows.remove(t.windowId);
      }
    }
    const popupURL = chrome.runtime.getURL(
      `index.html#/${popupRoute}?website=${encodeURIComponent(request.origin ?? '')}`
    );
    return focusOrCreatePopup(popupURL, 470, 852)
      .then((tab) => Messaging.sendToPopupInternal(tab.id, requestCopy))
      .then((response: BackgroundResponse) => {
        if (response.data) reply({ data: response.data });
        else if (response.error) reply({ error: response.error });
        else reply({ error: APIError.InternalError });
      })
      .catch((e) => reply({ error: toDappError(e) }));
  };

  const openSidePanel = async () => {
    if (typeof tabId !== 'number') {
      return reply({ error: APIError.InternalError });
    }

    // Phase 1: open the side panel. A website-initiated request has no user
    // gesture, so the side panel can't open (Chrome requires one) — the popup
    // window is then the only way to show the prompt. Fall back to it instead of
    // waiting on a panel that never appears.
    const opened = await openSidebar(tabId, 'sidepanel/index.html');
    if (!opened) {
      return openPopup();
    }

    // Phase 2: wait for the mini-gero port. When the wallet is LOCKED the panel
    // shows its lock screen and never registers the port until the user signs
    // in, so wait through the unlock (5 min cap, mirroring the enable/login
    // wait) instead of racing a 5s timeout into a useless welcome popup that
    // can't sign anyway. Already-unlocked is the common case — the port
    // connects in well under a second, so the long cap only bites while locked.
    try {
      // Wait for ANY panel port, not this tab's specifically — the panel may
      // register under a different active-tab id, and handleMiniGero
      // falls back to whatever panel is open.
      await waitForMiniGeroPort(DAPP_PANEL_PORT_WAIT_MS);
    } catch {
      // Panel opened but no port ever connected (user never unlocked, or
      // closed the panel). Fail the request cleanly rather than spawning a
      // second, unusable window on top of the panel.
      return reply({ error: APIError.Refused });
    }

    // Phase 3: deliver via the connected port. Errors here (incl. the user
    // clicking Reject) are real responses relayed back to the dApp.
    handleMiniGero().catch((err: unknown) => {
      reply({ error: errorMessage(err) || APIError.InternalError });
    });
  };

  // Primary: route through the mini-gero side panel drawer if ANY panel is open
  // (handleMiniGero prefers this tab's port, falls back to any). Only open
  // a fresh panel when none is connected at all.
  if (miniGeroPorts.size > 0) {
    handleMiniGero()
      .catch((err: unknown) => {
        reply({ error: errorMessage(err) || APIError.InternalError });
      });
  } else {
    void openSidePanel();
  }
}

app.add(METHOD.signTx, async (request, sendResponse) => {
  // Same consent re-check as signData before the witness set is released.
  let signTxReply = guardedSignReply(request, sendResponse);
  // Same fast-path/whitelist split as signData above. Use ONLY the relay-set
  // `request.origin` (stamped to the true window.origin in messaging.ts) — never
  // the page-supplied `request.data.origin`, which a malicious site can set to a
  // whitelisted dApp to bypass the connect gate and spoof the approval dialog.
  // (The WalletConnect internal caller has its own flow in routeWcSigningRequest
  // and never reaches this handler.)
  if (!WalletStore.isWhitelisted(request.origin)) {
    return signTxReply({ error: APIError.Refused });
  }

  const signRefusal = dappSignRefusal(request.data?.tx);
  if (signRefusal) {
    // Counted by code only: never the dApp's origin, the transaction or the reason's text.
    void usageWorker.error('dapp_sign_refused');
    // Refused, like the whitelist check above: this returns before the approval UI opens
    // and Gero does hold the key, so the wallet is declining by policy.
    return signTxReply({ error: { code: APIError.Refused.code, info: signRefusal } });
  }

  // A transaction creating a Gero listing or spending one of the wallet's own is not refused
  // here: the approval screen previews it. The worker holds a pass for exactly this CBOR while
  // the prompt is open, so the page's SIGN_TX of it can be signed, and drops it when the request
  // is answered, however it ends (approved, rejected, or no answer at all: the pass also expires).
  const dropMarketPass = openDappMarketPass(walletManager.getWallet(), request.data?.tx);
  const answerSignTx = signTxReply;
  signTxReply = (opts) => {
    dropMarketPass();
    answerSignTx(opts);
  };

  // Explicit fields only (see signData): the prompt must be built from the tx
  // the page asked to sign, not from extra page-supplied fields.
  const signTxRequest = (request.data ?? {}) as { tx?: unknown; partialSign?: unknown };
  const signTxPayload = {
    tx: typeof signTxRequest.tx === 'string' ? signTxRequest.tx : '',
    partialSign: signTxRequest.partialSign === true,
    website: request.origin,
    favIconUrl: request.send?.tab?.favIconUrl,
    embeddedIn: embeddingSite(request.origin, request.send),
  };
  routeDappSignPrompt(request, signTxReply, 'signTx', signTxPayload, POPUP.signTx);
});

// CIP-103 `api.cip103.signTxs` (issue 1108): several transactions, possibly chained, signed in
// one approval. Every check signTx runs runs here for EACH transaction, before any prompt opens,
// and the answer is all or nothing: one witness set per transaction, in order, or an error naming
// the transaction that failed. Software wallets only for now: a hardware wallet is refused.
app.add(METHOD.signTxs, async (request, sendResponse) => {
  let signTxsReply = guardedSignReply(request, sendResponse);
  // Only the relay-set origin (see signTx): never a page-supplied one.
  if (!WalletStore.isWhitelisted(request.origin)) {
    return signTxsReply({ error: APIError.Refused });
  }

  const parsed = parseSignTxsRequest((request.data as { txs?: unknown } | undefined)?.txs);
  if ('reason' in parsed) {
    return signTxsReply({ error: { code: APIError.InvalidRequest.code, info: parsed.reason } });
  }
  try {
    decodeBatch(parsed.txs.map((t) => t.cbor));
  } catch (e) {
    const info = e instanceof BatchDecodeError ? e.message : 'the transactions could not be decoded';
    return signTxsReply({ error: { code: APIError.InvalidRequest.code, info } });
  }

  if (isHardwareWalletType(WalletStore.state.loggedWallet?.type)) {
    return signTxsReply({ error: { code: TxSignError.ProofGeneration.code, info: CIP103_HARDWARE_REFUSAL_MESSAGE } });
  }

  for (let i = 0; i < parsed.txs.length; i++) {
    const refusal = dappSignRefusal(parsed.txs[i].cbor);
    if (refusal) {
      void usageWorker.error('dapp_sign_refused');
      return signTxsReply({ error: { code: APIError.Refused.code, info: batchFailureMessage(i, refusal) } });
    }
  }

  // One market pass per transaction (see signTx), all dropped when the request is answered.
  const drops = parsed.txs.map((t) => openDappMarketPass(walletManager.getWallet(), t.cbor));
  const answer = signTxsReply;
  signTxsReply = (opts) => {
    drops.forEach((drop) => drop());
    answer(opts);
  };

  // Explicit fields only: the prompt shows exactly the transactions that will be signed.
  const signTxsPayload = {
    txs: parsed.txs.map((t) => ({ tx: t.cbor, partialSign: t.partialSign })),
    website: request.origin,
    favIconUrl: request.send?.tab?.favIconUrl,
    embeddedIn: embeddingSite(request.origin, request.send),
  };
  routeDappSignPrompt(request, signTxsReply, 'signTxs', signTxsPayload, POPUP.signTxs);
});

app.add(METHOD.submitTx, async (request, sendResponse) => {
  // Server-side whitelist gate (defense-in-depth): the content relay pre-checks
  // too, but nothing reaching the background may skip it.
  if (!WalletStore.isWhitelisted(request.origin)) {
    sendResponse({ id: request.id, error: APIError.Refused, target: TARGET, sender: SENDER.extension });
    return;
  }
  try {
    const loggedWallet = WalletStore.state.loggedWallet;
    if (!loggedWallet || !loggedWallet.publicKey) {
      sendResponse({
        id: request.id,
        error: APIError.AccountNotSet,
        target: TARGET,
        sender: SENDER.extension,
      });
      return;
    }
    const outcome = await submitCardanoTx({
      cbor: request.data.tx,
      walletId: loggedWallet.id,
      network: loggedWallet['network'],
      defaultSubmit: fromFetchSubmit(() => submitTx(request.data.tx, loggedWallet['chain'], loggedWallet['network'])),
    });
    if (outcome.ok === false) {
      // The node's rejection reason is in the BODY, not in statusText -- reading it is
      // the difference between "value not conserved" and a bare "Bad Request". Never
      // let a failed read of it mask the real failure.
      const error = dappRoutedError(outcome);
      console.error("Error in submitTx:", error);
      sendResponse({
        id: request.id,
        error,
        target: TARGET,
        sender: SENDER.extension,
      });
      return;
    }
    const txCbor = request.data.tx
    const txIdResponse = outcome.body as string;

    // Validate txId format (must be 64 hex characters)
    const isValidTxId = /^[a-f0-9]{64}$/i.test(txIdResponse);
    if (!isValidTxId) {
      console.error(txIdResponse);
      sendResponse({
        id: request.id,
        error: { ...TxSendError.Failure, info: describeUnexpectedSubmitResponse(txIdResponse) },
        target: TARGET,
        sender: SENDER.extension,
      });
      // Without this, the invalid body was stored as a pending tx in the wallet's history.
      return;
    }

    if (txIdResponse) {
      // A pending row only for the wallet's own transaction: a dApp may submit anyone's.
      await walletManager.getWallet()?.recordSubmittedTx(txIdResponse, txCbor);
    }
    sendResponse({
      id: request.id,
      data: txIdResponse,
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (e) {
    console.error("Error in submitTx:", e);
    sendResponse({
      id: request.id,
      error: toDappError(e),
      target: TARGET,
      sender: SENDER.extension,
    });
  }
});

app.add(METHOD.getPubDRepKey, async (request, sendResponse) => {
  // Server-side whitelist gate (defense-in-depth): the content relay pre-checks
  // too, but nothing reaching the background may skip it.
  if (!WalletStore.isWhitelisted(request.origin)) {
    sendResponse({ id: request.id, error: APIError.Refused, target: TARGET, sender: SENDER.extension });
    return;
  }
  if (refuseWhileLocked(request, sendResponse)) return;
  const loggedWallet = WalletStore.state.loggedWallet;
  if (!loggedWallet || !loggedWallet.publicKey) {
    sendResponse({
      id: request.id,
      error: APIError.AccountNotSet,
      target: TARGET,
      sender: SENDER.extension,
    });
    return;
  }
  try {
    const key = getDrepKey(loggedWallet.publicKey, 0);
    sendResponse({
      id: request.id,
      data: key.hex(),
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (error) {
    console.error("Error deserializing Drep key:", error);
    sendResponse({
      id: request.id,
      error: APIError.InternalError,
      target: TARGET,
      sender: SENDER.extension,
    });
  }
});

app.add(METHOD.getRegisteredPubStakeKeys, async (request, sendResponse) => {
  // Server-side whitelist gate (defense-in-depth): the content relay pre-checks
  // too, but nothing reaching the background may skip it.
  if (!WalletStore.isWhitelisted(request.origin)) {
    sendResponse({ id: request.id, error: APIError.Refused, target: TARGET, sender: SENDER.extension });
    return;
  }
  if (refuseWhileLocked(request, sendResponse)) return;
  try {
    const account = WalletStore.state.account;
    if (!account) {
      sendResponse({
        id: request.id,
        error: APIError.Refused,
        target: TARGET,
        sender: SENDER.extension,
      });
      return;
    }
    if (isStakeKeyRegistered(account)) {
      const loggedWallet = WalletStore.state.loggedWallet;
      if (!loggedWallet || !loggedWallet.publicKey) {
        sendResponse({
          id: request.id,
          error: APIError.AccountNotSet,
          target: TARGET,
          sender: SENDER.extension,
        });
        return;
      }
      const key: string = getStakeKey(loggedWallet.publicKey, 0).hex()
      if (key) {
        sendResponse({
          id: request.id,
          data: [key],
          target: TARGET,
          sender: SENDER.extension,
        });
      } else {
        sendResponse({
          id: request.id,
          data: [],
          target: TARGET,
          sender: SENDER.extension,
        });
      }
    } else {
      // CIP-95: an unregistered stake key simply means there are no
      // registered keys to report — an empty array is the correct answer.
      sendResponse({
        id: request.id,
        data: [],
        target: TARGET,
        sender: SENDER.extension,
      });
    }
  } catch (error) {
    console.error("Error in getRegisteredPubStakeKeys:", error);
    sendResponse({
      id: request.id,
      error: APIError.InternalError,
      target: TARGET,
      sender: SENDER.extension,
    });
  }
});

app.add(METHOD.getUnregisteredPubStakeKeys, async (request, sendResponse) => {
  // Server-side whitelist gate (defense-in-depth): the content relay pre-checks
  // too, but nothing reaching the background may skip it.
  if (!WalletStore.isWhitelisted(request.origin)) {
    sendResponse({ id: request.id, error: APIError.Refused, target: TARGET, sender: SENDER.extension });
    return;
  }
  if (refuseWhileLocked(request, sendResponse)) return;
  try {
    const account = WalletStore.state.account;
    if (!account) {
      sendResponse({
        id: request.id,
        error: APIError.Refused,
        target: TARGET,
        sender: SENDER.extension,
      });
      return;
    }
    if (!isStakeKeyRegistered(account)) {
      const loggedWallet = WalletStore.state.loggedWallet;
      if (!loggedWallet || !loggedWallet.publicKey) {
        sendResponse({
          id: request.id,
          error: APIError.AccountNotSet,
          target: TARGET,
          sender: SENDER.extension,
        });
        return;
      }
      const key: string = getStakeKey(loggedWallet.publicKey, 0).hex()
      if (key) {
        sendResponse({
          id: request.id,
          data: [key],
          target: TARGET,
          sender: SENDER.extension,
        });
      } else {
        sendResponse({
          id: request.id,
          data: [],
          target: TARGET,
          sender: SENDER.extension,
        });
      }
    } else {
      // CIP-95: the stake key is registered, so there are no unregistered
      // keys to report — an empty array is the correct answer.
      sendResponse({
        id: request.id,
        data: [],
        target: TARGET,
        sender: SENDER.extension,
      });
    }
  } catch (error) {
    console.error("Error in getUnregisteredPubStakeKeys:", error);
    sendResponse({
      id: request.id,
      error: APIError.InternalError,
      target: TARGET,
      sender: SENDER.extension,
    });
  }
});

app.add(METHOD.getAccountPub, async (request, sendResponse) => {
  // Server-side whitelist gate (defense-in-depth): the content relay pre-checks
  // too, but nothing reaching the background may skip it.
  if (!WalletStore.isWhitelisted(request.origin)) {
    sendResponse({ id: request.id, error: APIError.Refused, target: TARGET, sender: SENDER.extension });
    return;
  }
  if (refuseWhileLocked(request, sendResponse)) return;
  const loggedWallet = WalletStore.state.loggedWallet;
  if (!loggedWallet || !loggedWallet.publicKey) {
    sendResponse({
      id: request.id,
      error: APIError.AccountNotSet,
      target: TARGET,
      sender: SENDER.extension,
    });
    return;
  }
  try {
    const key = getPublicKey(loggedWallet.publicKey).toRawKey().hex();
    sendResponse({
      id: request.id,
      data: key,
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (error) {
    console.error("Error deserializing public key:", error);
    sendResponse({
      id: request.id,
      error: APIError.InternalError,
      target: TARGET,
      sender: SENDER.extension,
    });
  }
});

app.add(METHOD.getNetworkMagic, async (request, sendResponse) => {
  // Server-side whitelist gate (defense-in-depth): the content relay pre-checks
  // too, but nothing reaching the background may skip it.
  if (!WalletStore.isWhitelisted(request.origin)) {
    sendResponse({ id: request.id, error: APIError.Refused, target: TARGET, sender: SENDER.extension });
    return;
  }
  const loggedWallet = WalletStore.state.loggedWallet;
  try {
    sendResponse({
      id: request.id,
      data: networks.resolveNetworkMagic(loggedWallet['chain'], loggedWallet['network']),
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (error) {
    console.error("Error deserializing public key:", error);
    sendResponse({
      id: request.id,
      error: APIError.InternalError,
      target: TARGET,
      sender: SENDER.extension,
    });
  }
});

// Check if a specific tab is open
// Find an already-open dashboard tab (root index.html), regardless of hash route.
// Query by URL so it survives service-worker restarts, where lastFullscreenTabId
// (in-memory) is reset to -1 and can't be trusted.
const findDashboardTab = (): Promise<chrome.tabs.Tab | undefined> => {
  return new Promise((resolve) => {
    const dashboardUrl = `${chrome.runtime.getURL("index.html")}*`;
    chrome.tabs.query({ url: dashboardUrl }, (tabList) => {
      // Prefer the last-known tab if it's still open, else the first match.
      const known = tabList.find((tab) => tab.id === lastFullscreenTabId);
      resolve(known ?? tabList[0]);
    });
  });
};

// Open the dashboard in a new tab or focus on an existing tab
const openDashboard = () => {
  return new Promise((resolve) => {
    findDashboardTab().then((existingTab) => {
      if (!existingTab || existingTab.id == null) {
        chrome.tabs.create({
          url: chrome.runtime.getURL("index.html"),
          active: true
        }, (tab) => {
          lastFullscreenTabId = tab?.id ?? -1;
          const popupTabId = lastFullscreenTabId;
          const handleRemove = (tabId) => {
            if (tabId === popupTabId) {
              chrome.tabs.onRemoved.removeListener(handleRemove);
            }
          };
          chrome.tabs.onRemoved.addListener(handleRemove);
          return resolve(true);
        });
      } else {
        lastFullscreenTabId = existingTab.id;
        chrome.tabs.update(existingTab.id, { active: true });
        if (existingTab.windowId != null) {
          chrome.windows.update(existingTab.windowId, { focused: true });
        }
        resolve(true);
      }
    });
  });
};

app.addToOptions(MessageTypes.SIGN_WITH_GOOGLE, async (request, sendResponse) => {
  try {
    const tokens = await signInWithGoogle();
    if (tokens) {
      sendResponse({
        id: request.id,
        data: { success: true, tokens },
        target: TARGET,
        sender: SENDER.extension,
      });
    } else {
      sendResponse({
        id: request.id,
        data: { success: false },
        target: TARGET,
        sender: SENDER.extension,
      })
    }
  } catch (err) {
    sendResponse({
      id: request.id,
      data: { success: false },
      target: TARGET,
      sender: SENDER.extension,
      error: err,
    })
  }
});

/**
 * Detect a backend "already enrolled" (HTTP 409) response without logging the
 * raw error (which may echo request details). `Api` throws a JSON-stringified
 * blob (see parseHttpError) rather than an Error instance on HTTP failures.
 */
function isMpcConflictError(error: unknown): boolean {
  const raw = typeof error === 'string' ? error : getErrorMessage(error, '');
  return raw.includes('"status":409');
}

/** Build a DeviceShareSecret from a request payload (passkey PRF or password). Never logged. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- request.data payload shape varies per handler (see Message.data in messaging.ts)
function buildDeviceShareSecret(data: any): { secret: DeviceShareSecret; webAuthnCredentialId?: string; mpcPrfSaltId?: string } {
  if (data?.prfOutputHex && data?.webAuthnCredentialId && data?.mpcPrfSaltId) {
    const prfOutput = Uint8Array.from(Buffer.from(data.prfOutputHex, 'hex'));
    return {
      secret: { kind: 'prf', prfOutput, credentialId: data.webAuthnCredentialId, saltId: data.mpcPrfSaltId },
      webAuthnCredentialId: data.webAuthnCredentialId,
      mpcPrfSaltId: data.mpcPrfSaltId,
    };
  }
  if (data?.spendingPassword) {
    return { secret: { kind: 'password', password: data.spendingPassword } };
  }
  throw new Error('A passkey or spending password is required');
}

app.addToOptions(MessageTypes.CREATE_MPC_GOOGLE_WALLET, async (request, sendResponse) => {
  try {
    // Note: Never log request.data — contains idToken/spendingPassword/prfOutputHex
    const { name, icon, theme, chain, network, idToken } = request.data || {};
    if (!idToken) throw new Error('idToken is required');
    const { secret, webAuthnCredentialId, mpcPrfSaltId } = buildDeviceShareSecret(request.data);

    const { prepareMpcWalletCreation, encryptDeviceShare } = await import('@/shared/utils/mpc');
    const { createMpcGoogleWallet } = await import('@/db/gero-db');
    const { Api } = await import('@/api/api');
    const api = new Api(undefined, undefined);

    const { walletId, recoveryShare, publicKey } = await createMpcGoogleWalletFlow(
      { name, icon, theme, chain, network, idToken, secret, webAuthnCredentialId, mpcPrfSaltId },
      {
        prepareMpcWalletCreation,
        encryptDeviceShare,
        enrollLoginShare: (idTok, ch, net, loginShare) => api.mpc.enroll(idTok, ch, net, loginShare),
        createMpcGoogleWallet,
        subFromIdToken,
      },
    );

    sendResponse({
      id: request.id,
      // recoveryShare is returned to the caller for the encrypted-download backup step —
      // it is never logged or persisted by this handler. publicKey (xpub, not secret)
      // is embedded in the recovery-file envelope as the restore-time anchor.
      data: { success: true, walletId, recoveryShare, publicKey },
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (error) {
    const alreadyEnrolled = isMpcConflictError(error);
    const message = alreadyEnrolled
      ? 'This Google account is already enrolled for an MPC wallet.'
      : getErrorMessage(error, 'Failed to create MPC wallet');
    console.error('Error creating MPC Google wallet:', message);
    sendResponse({
      id: request.id,
      // `code: 'already_enrolled'` lets the UI key off a stable machine-readable
      // signal (rather than string-matching the human-readable `error`) to offer
      // the "reset this Google account" flow (DEREGISTER_MPC_ACCOUNT) below.
      data: { success: false, error: message, ...(alreadyEnrolled ? { code: 'already_enrolled' } : {}) },
      target: TARGET,
      sender: SENDER.extension,
    });
  }
  return true; // Required for async Chrome message handlers
});

/**
 * Encrypt the recovery share under the user's recovery passphrase and upload it
 * (+ xpub anchor) to the backend, keyed by the verified Google subject. NON-FATAL:
 * the wallet is already created and usable on THIS device (device + login = 2 of
 * 3), so a failed upload only means cross-device restore isn't armed yet — the
 * onboarding backup step (StepGoogleBackup.vue) surfaces a retry instead of
 * blocking wallet creation.
 */
app.addToOptions(MessageTypes.STORE_MPC_RECOVERY, async (request, sendResponse) => {
  try {
    // Note: Never log request.data — contains idToken/recoveryShare/recoveryPassword.
    const { idToken, chain, network, recoveryShare, recoveryPassword, publicKey } = request.data || {};
    if (!idToken) throw new Error('idToken is required');
    if (!recoveryShare) throw new Error('recoveryShare is required');
    if (!recoveryPassword) throw new Error('recoveryPassword is required');
    if (!publicKey) throw new Error('publicKey is required');

    const { encryptRecoveryShare } = await import('@/shared/utils/mpc');
    const { Api } = await import('@/api/api');
    const api = new Api(undefined, undefined);

    const { stored } = await storeRecoveryShareFlow(
      { idToken, chain, network, recoveryShare, recoveryPassword, publicKey },
      {
        encryptRecoveryShare,
        storeRecovery: (idTok, ch, net, blob, pub) => api.mpc.storeRecovery(idTok, ch, net, blob, pub),
      },
    );

    sendResponse({
      id: request.id,
      data: { success: true, stored },
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (error) {
    // NON-FATAL: the wallet is already created and usable on THIS device (device + login
    // = 2 of 3). A failed recovery upload only means cross-device restore isn't armed yet;
    // the onboarding backup step surfaces a retry. Log only the message — never the
    // recovery blob/share/password.
    console.error('Error storing MPC recovery share:', getErrorMessage(error, 'store recovery failed'));
    sendResponse({
      id: request.id,
      data: { success: false, error: getErrorMessage(error, 'Failed to store recovery backup') },
      target: TARGET,
      sender: SENDER.extension,
    });
  }
  return true; // Required for async Chrome message handlers
});

/**
 * The record an MPC request's wallet keeps its shares and session under: an
 * account added under another record holds none and uses its account #0's.
 */
async function mpcSecretsWalletId(walletId: number): Promise<number> {
  const { getAllWallets } = await import('@/db/gero-db');
  const wallets = await getAllWallets();
  const wallet = wallets[walletId];
  return wallet ? secretsWallet(wallet, wallets).id : walletId;
}

app.addToOptions(MessageTypes.UNLOCK_MPC_WALLET, async (request, sendResponse) => {
  try {
    // Note: Never log request.data — contains idToken/spendingPassword/prfOutputHex
    const { walletId: requestedWalletId, idToken } = request.data || {};
    if (!requestedWalletId) throw new Error('walletId is required');
    // Like UNLOCK: let startup hydrate the store first, or its persisted lock
    // would overwrite the unlock below.
    await booted();
    const walletId = await mpcSecretsWalletId(requestedWalletId);
    // Two ways in: a fresh Google idToken (first unlock of the session) OR a
    // login share already cached from an earlier unlock this session (re-unlock
    // after a lock, no repeat Google sign-in). One of them must be present.
    const hasCachedLoginShare = await mpcLoginShareCache.has(walletId);
    if (!idToken && !hasCachedLoginShare) {
      // No fresh Google token and no cached session (e.g. the service worker
      // restarted). Surface guidance the UI can show and fall back to Google.
      throw new Error('MPC session expired. Sign in with Google');
    }
    const { secret } = buildDeviceShareSecret(request.data);

    const { reconstructRootKeyBytes } = await import('@/shared/utils/mpc');
    const { getAllWallets, promoteMpcDeviceShareNext } = await import('@/db/gero-db');
    const { Api } = await import('@/api/api');
    const api = new Api(undefined, undefined);

    // With an idToken: fetch the login share from the backend. Without one:
    // reuse the cached share (device + cached-login = 2 of 3, still gated by the
    // device secret the user just supplied). Never log the share. The freshly
    // fetched share is cached only AFTER reconstruct+validate succeeds below, so
    // a wrong device secret / wrong account can never seed the Google-free path.
    let fetchedLoginShare: string | null = null;
    const getLoginShare = idToken
      ? async (idTok: string, ch: string, net: string): Promise<string> => {
          const share = await api.mpc.getLoginShare(idTok, ch, net);
          fetchedLoginShare = share;
          return share;
        }
      : async (): Promise<string> => {
          const cached = await mpcLoginShareCache.get(walletId);
          if (!cached) throw new Error('MPC session expired. Sign in with Google');
          return cached;
        };

    // One back-off with every other check of this wallet group's secrets: a wrong
    // 2FA code or a device secret that does not reconstruct the key counts; a
    // Google or network failure does not.
    await withUnlockThrottle(walletId, async () => {
      // 2FA, when the wallet has it, applies here as on every other unlock path.
      // Never log request.data: it carries the TOTP code and the spending password.
      const { getDb } = await import('@/db/wallet-db');
      const configTable = (await getDb(walletId)).table('config');
      if (!(await verifySecondFactor(configTable, request.data?.totpCode, request.data?.spendingPassword))) {
        throw new MpcCredentialRejectedError('Invalid 2FA code');
      }
      await unlockMpcWalletFlow(
        { walletId, idToken: idToken || '', secret },
        {
          getWallet: async (id) => {
            const wallets = await getAllWallets();
            return wallets[id];
          },
          getLoginShare,
          reconstructRootKeyBytes,
          sessionCache: mpcSessionCache,
          promoteMpcDeviceShareNext,
          upgradeDeviceShare: (walletId, secret) => upgradeMpcDeviceShare(
            walletId, secret, createDexieDeviceShareStore(async () => (await import('@/db/gero-db')).getDb()),
          ),
        },
      );
    }, { rejected: () => false, rejection: (error) => error instanceof MpcCredentialRejectedError });

    // Reconstruct+validate passed — only now is it safe to cache the freshly
    // fetched login share so later re-unlocks this session can skip Google.
    if (fetchedLoginShare) {
      await mpcLoginShareCache.set(walletId, fetchedLoginShare);
    }

    // Flip the global lock the same way walletManager.unlock() does. Without
    // this, an already-logged-in MPC wallet that was re-locked stays stuck:
    // the dashboard router guard (needsAuth && isLocked) bounces to /welcome
    // and the side panel keeps rendering LockScreen (both gate on isLocked).
    // The flag belongs to the logged-in wallet, re-checked after the async
    // reconstruction: a pre-switch or onboarding unlock authenticates another
    // wallet, whose LOGIN then unlocks it from mpcSessionCache. The accounts of
    // one wallet share its session, so any of them logged in is unlocked.
    if (walletStore.loggedWallet && secretsWalletId(walletStore.loggedWallet) === walletId) WalletStore.setLocked(false);

    sendResponse({
      id: request.id,
      data: { success: true },
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (error) {
    if (error instanceof UnlockThrottledError) {
      sendResponse({ id: request.id, data: { success: false, retryAfterMs: error.retryAfterMs, error: error.message }, target: TARGET, sender: SENDER.extension });
      return true;
    }
    console.error('Error unlocking MPC wallet:', getErrorMessage(error, 'unlock failed'));
    sendResponse({
      id: request.id,
      data: { success: false, error: getErrorMessage(error, 'Failed to unlock MPC wallet') },
      target: TARGET,
      sender: SENDER.extension,
    });
  }
  return true; // Required for async Chrome message handlers
});

/**
 * Whether this MPC wallet has a login share cached this session — i.e. it was
 * unlocked with Google earlier and can be re-unlocked with just the device
 * secret (passkey/spending password), skipping a repeat Google sign-in. Returns
 * false after the service worker restarts or the wallet logs out (cache gone),
 * so the unlock UI falls back to Google. No secrets are returned.
 */
app.addToOptions(MessageTypes.HAS_MPC_SESSION, async (request, sendResponse) => {
  const { walletId } = request.data || {};
  const hasSession = !!walletId && (await mpcLoginShareCache.has(await mpcSecretsWalletId(walletId)));
  sendResponse({
    id: request.id,
    data: { success: true, hasSession },
    target: TARGET,
    sender: SENDER.extension,
  });
  return true;
});

app.addToOptions(MessageTypes.RECOVER_MPC_GOOGLE_WALLET, async (request, sendResponse) => {
  try {
    // Note: Never log request.data — contains idToken/recoveryPassword/spendingPassword/prfOutputHex
    const { name, icon, theme, chain, network, idToken, recoveryPassword } = request.data || {};
    if (!idToken || !chain || !network || !recoveryPassword) {
      throw new Error('idToken, chain, network and recoveryPassword are required');
    }
    const { secret: newSecret, webAuthnCredentialId, mpcPrfSaltId } = buildDeviceShareSecret(request.data);

    const { decryptRecoveryShare, reconstructAndValidateEntropy, encryptDeviceShare } = await import('@/shared/utils/mpc');
    const { createMpcGoogleWallet } = await import('@/db/gero-db');
    const { Api } = await import('@/api/api');
    const api = new Api(undefined, undefined);

    const { walletId, publicKey } = await recoverMpcGoogleWalletFlow(
      {
        name, icon, theme, chain, network, idToken, recoveryPassword, newSecret,
        webAuthnCredentialId, mpcPrfSaltId,
      },
      {
        fetchRecovery: (idTok, ch, net) => api.mpc.fetchRecovery(idTok, ch, net),
        decryptRecoveryShare,
        getLoginShare: (idTok, ch, net) => api.mpc.getLoginShare(idTok, ch, net),
        reconstructAndValidateEntropy,
        encryptDeviceShare,
        createMpcGoogleWallet,
        subFromIdToken,
      },
    );

    sendResponse({
      id: request.id,
      data: { success: true, walletId, publicKey },
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (error) {
    // Anchor mismatch (wrong Google account for this recovery) surfaces as a
    // clean message; the raw MpcValidationError is not leaked.
    const { MpcValidationError, NoRecoveryBackupError } = await import('@/shared/utils/mpc');
    const { DuplicateWalletError } = await import('@/db/gero-db');
    let message: string;
    let code: string | undefined;
    // The wallet already on this device, which the restore step logs in to instead.
    let walletId: number | undefined;
    if (error instanceof NoRecoveryBackupError) {
      message = 'No recovery backup found for this Google account';
      code = 'no_recovery_backup';
    } else if (error instanceof MpcValidationError) {
      message = "This recovery doesn't match this Google account.";
    } else if (error instanceof DuplicateWalletError) {
      message = 'This wallet is already on this device';
      code = 'wallet_exists';
      walletId = error.existingWallet.id;
    } else {
      message = getErrorMessage(error, 'Failed to recover MPC wallet');
    }
    console.error('Error recovering MPC Google wallet:', message);
    sendResponse({
      id: request.id,
      data: { success: false, error: message, code, walletId },
      target: TARGET,
      sender: SENDER.extension,
    });
  }
  return true; // Required for async Chrome message handlers
});

/**
 * Set / change the recovery password from an unlocked wallet. NEVER asks for the
 * old password (by design): device + login reconstruct the entropy, then a
 * crash-safe re-split rotates all three shares and stores a fresh recovery blob
 * under the new password. Requires device-secret re-auth (secret in request.data).
 * Never log request.data — it carries idToken / newRecoveryPassword / device secret.
 */
app.addToOptions(MessageTypes.SET_RECOVERY_PASSWORD, async (request, sendResponse) => {
  try {
    const { walletId, idToken, newRecoveryPassword } = request.data || {};
    if (!walletId || !idToken || !newRecoveryPassword) {
      throw new Error('walletId, idToken and newRecoveryPassword are required');
    }
    const { secret } = buildDeviceShareSecret(request.data);

    const {
      decryptDeviceShare,
      encryptDeviceShare,
      encryptRecoveryShare,
      createMpcShareSet,
      reconstructAndValidateEntropy,
    } = await import('@/shared/utils/mpc');
    const { getAllWallets, setMpcDeviceShareNext, promoteMpcDeviceShareNext } = await import('@/db/gero-db');
    const { Api } = await import('@/api/api');
    const api = new Api(undefined, undefined);

    await setRecoveryPasswordFlow(
      { walletId, idToken, newRecoveryPassword, secret },
      {
        getWallet: async (id) => (await getAllWallets())[id],
        getLoginShare: (idTok, ch, net) => api.mpc.getLoginShare(idTok, ch, net),
        // Counted with every other check of this wallet's secrets; a wait refuses.
        decryptDeviceShare: throttledOpen(walletId, decryptDeviceShare),
        reconstructAndValidateEntropy,
        createMpcShareSet,
        encryptDeviceShare,
        encryptRecoveryShare,
        setMpcDeviceShareNext,
        rotate: (idTok, ch, net, loginShare) => api.mpc.rotate(idTok, ch, net, loginShare),
        promoteMpcDeviceShareNext,
        storeRecovery: (idTok, ch, net, blob, pub) => api.mpc.storeRecovery(idTok, ch, net, blob, pub),
        clearLoginShareCache: (id) => mpcLoginShareCache.clear(id),
      },
    );

    sendResponse({
      id: request.id,
      data: { success: true },
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (error) {
    // storeRecovery (the LAST step) failed after rotate+promote already succeeded —
    // the wallet is already live on the new split, but the new recovery backup wasn't
    // saved (and the OLD recovery password is now dead too). Flag this distinctly so
    // the dialog doesn't tell the user "nothing changed" when something did.
    const { RecoveryBackupStoreError } = await import('@/shared/utils/mpc');
    const backupNotStored = error instanceof RecoveryBackupStoreError;
    console.error('Error setting MPC recovery password:', getErrorMessage(error, 'set recovery password failed'));
    sendResponse({
      id: request.id,
      data: {
        success: false,
        error: getErrorMessage(error, 'Failed to set recovery password'),
        ...(backupNotStored ? { code: 'recovery_backup_not_stored' } : {}),
      },
      target: TARGET,
      sender: SENDER.extension,
    });
  }
  return true; // Required for async Chrome message handlers
});

/**
 * Check whether this Google account is already enrolled for an MPC wallet on the
 * backend (for a fresh device with no local wallet). Probes the login-share
 * endpoint: a stored share (idempotent retrieval) means enrolled; a 404 means not.
 * The JWT is verified server-side; the login share is never logged.
 */
app.addToOptions(MessageTypes.CHECK_MPC_ENROLLMENT, async (request, sendResponse) => {
  try {
    // Note: Never log request.data — contains idToken
    const { idToken, chain, network } = request.data || {};
    if (!idToken || !chain || !network) {
      throw new Error('idToken, chain and network are required');
    }
    const { Api } = await import('@/api/api');
    const api = new Api(undefined, undefined);

    let enrolled = false;
    try {
      await api.mpc.getLoginShare(idToken, chain, network);
      enrolled = true; // share returned → enrolled
    } catch (probeError) {
      const raw = typeof probeError === 'string' ? probeError : getErrorMessage(probeError, '');
      if (raw.includes('"status":404')) {
        enrolled = false; // no share stored → not enrolled
      } else {
        throw probeError; // unknown error — don't misreport as "not enrolled"
      }
    }

    sendResponse({
      id: request.id,
      data: { success: true, enrolled },
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (error) {
    console.error('Error checking MPC enrollment:', getErrorMessage(error, 'check failed'));
    sendResponse({
      id: request.id,
      data: { success: false, error: getErrorMessage(error, 'Failed to check enrollment') },
      target: TARGET,
      sender: SENDER.extension,
    });
  }
  return true; // Required for async Chrome message handlers
});

/**
 * Reset (deregister) this Google account's MPC enrollment on the backend — deletes
 * the account's stored login + recovery shares so a subsequent CREATE_MPC_GOOGLE_WALLET
 * for the same account no longer 409s. Onboarding surfaces this ONLY after CREATE_MPC_GOOGLE_WALLET
 * fails with `code: 'already_enrolled'`, gated behind an explicit user confirmation
 * (StepGoogleSecure.vue) — never auto-triggered from here.
 * Never log request.data — contains idToken.
 */
app.addToOptions(MessageTypes.DEREGISTER_MPC_ACCOUNT, async (request, sendResponse) => {
  try {
    // Reachable from the welcome page while locked: say why, in the user's language.
    if (refuseSettingsWhileLocked(request, sendResponse, String(i18n.t('welcome.resetGoogleAccountLocked')))) return true;
    const { idToken, chain, network } = request.data || {};
    if (!idToken || !chain || !network) {
      throw new Error('idToken, chain and network are required');
    }
    const { Api } = await import('@/api/api');
    const api = new Api(undefined, undefined);

    const { deregistered } = await api.mpc.deregister(idToken, chain, network);

    sendResponse({
      id: request.id,
      data: { success: true, deregistered },
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (error) {
    console.error('Error deregistering MPC account:', getErrorMessage(error, 'deregister failed'));
    sendResponse({
      id: request.id,
      data: { success: false, error: getErrorMessage(error, 'Failed to reset this Google account') },
      target: TARGET,
      sender: SENDER.extension,
    });
  }
  return true; // Required for async Chrome message handlers
});

/**
 * Reveal the MPC wallet's BIP39 seed phrase (escape hatch) after a device-secret
 * re-auth, even in an unlocked session. Reconstructs entropy from device+login,
 * validates the xpub, and returns the mnemonic to the UI EXACTLY ONCE.
 *
 * Secret hygiene: never log request.data (idToken / spendingPassword / prfOutputHex)
 * and never log the mnemonic. The mnemonic is returned only in this response body
 * for one-time display; it is not persisted or cached anywhere.
 */
app.addToOptions(MessageTypes.REVEAL_MPC_SRP, async (request, sendResponse) => {
  try {
    const { walletId, idToken } = request.data || {};
    if (!walletId) throw new Error('walletId is required');
    // Unlocked-session reveal: a fresh Google idToken OR a login share cached
    // this session must be present (device secret alone is below threshold).
    const hasCachedLoginShare = await mpcLoginShareCache.has(walletId);
    if (!idToken && !hasCachedLoginShare) {
      throw new Error('MPC session expired. Sign in with Google');
    }
    const { secret } = buildDeviceShareSecret(request.data);

    const { decryptDeviceShare, reconstructAndValidateEntropy, entropyToMnemonic } = await import('@/shared/utils/mpc');
    const { getAllWallets } = await import('@/db/gero-db');
    const { Api } = await import('@/api/api');
    const api = new Api(undefined, undefined);

    const getLoginShare = idToken
      ? async (idTok: string, ch: string, net: string): Promise<string> => api.mpc.getLoginShare(idTok, ch, net)
      : async (): Promise<string> => {
          const cached = await mpcLoginShareCache.get(walletId);
          if (!cached) throw new Error('MPC session expired. Sign in with Google');
          return cached;
        };

    const { mnemonic } = await revealMpcSrpFlow(
      { walletId, idToken: idToken || '', secret },
      {
        getWallet: async (id) => {
          const wallets = await getAllWallets();
          return wallets[id];
        },
        getLoginShare,
        // Counted with every other check of this wallet's secrets; a wait refuses.
        decryptDeviceShare: throttledOpen(walletId, decryptDeviceShare),
        reconstructAndValidateEntropy,
        entropyToMnemonic,
      },
    );

    sendResponse({
      id: request.id,
      data: { success: true, mnemonic },
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (error) {
    // getErrorMessage only — never let a share/mnemonic reach the log or response.
    console.error('Error revealing MPC seed phrase:', getErrorMessage(error, 'reveal failed'));
    sendResponse({
      id: request.id,
      data: { success: false, error: getErrorMessage(error, 'Failed to reveal seed phrase') },
      target: TARGET,
      sender: SENDER.extension,
    });
  }
  return true; // Required for async Chrome message handlers
});

// "Add account": the xpub of another account of a recovery-phrase or Google
// wallet. Never log request.data (spending password). Only the public key leaves.
app.addToOptions(MessageTypes.DERIVE_ACCOUNT_XPUB, async (request, sendResponse) => {
  try {
    const { getAllWallets } = await import('@/db/gero-db');
    const { decrypt, decryptPrivateKey, SecretPurpose } = await import('@/shared/utils/crypto');
    const publicKey = await deriveAccountXpubFlow(request.data || {}, {
      getWallets: getAllWallets,
      sessionRootKey: (walletId) => mpcSessionCache.get(walletId),
      decryptRootKey: decryptPrivateKey,
      decryptMnemonic: (encryptedMnemonic, password) => decrypt(encryptedMnemonic, password, SecretPurpose.Mnemonic),
      throttled: (walletId, open) => throttledOpen(walletId, open)(),
    });
    sendResponse({ id: request.id, data: { success: true, publicKey }, target: TARGET, sender: SENDER.extension });
  } catch (error) {
    if (error instanceof UnlockThrottledError) {
      sendResponse({ id: request.id, data: { success: false, error: 'throttled', retryAfterMs: error.retryAfterMs }, target: TARGET, sender: SENDER.extension });
      return true;
    }
    const code = (error as { code?: string })?.code ?? 'not-supported';
    sendResponse({ id: request.id, data: { success: false, error: code }, target: TARGET, sender: SENDER.extension });
  }
  return true;
});

// GeroVault: the wallet's CIP-1854 account public key (m/1854'/1815'/0'), for the create flow and
// the recovery package, with the same dependencies as DERIVE_ACCOUNT_XPUB; and the wallet's own
// witness file for a vault spend, signed here so no page holds the root key (gerovaultHandlers.ts).
// Never log request.data (spending password). Only a public key or a witness file leaves.
app.addToOptions(MessageTypes.GEROVAULT_DERIVE_ACCOUNT_KEY, gerovaultDeriveAccountKeyHandler(async () => {
  const { getAllWallets } = await import('@/db/gero-db');
  const { decryptPrivateKey } = await import('@/shared/utils/crypto');
  return {
    getWallets: getAllWallets,
    sessionRootKey: (walletId) => mpcSessionCache.get(walletId),
    decryptRootKey: decryptPrivateKey,
    // A wrong password counts toward the wallet's unlock back-off, and a wait refuses (review P1).
    throttle: (walletId, attempt, outcome) => withUnlockThrottle(walletId, attempt, outcome),
  };
}));

// The same dependencies sign a proposal that came through a vault room (services/vaultProposals).
const vaultSignDeps = async (): Promise<SignVaultBundleDeps> => {
  const { decryptPrivateKey } = await import('@/shared/utils/crypto');
  const walletBg = walletManager.getWallet();
  return {
    wallet: () => walletBg ?? null,
    verifyPassword: (password) => walletBg.verifySpendingPassword(password),
    decryptRootKey: decryptPrivateKey,
    getVault: (walletId, vaultId) => vaultStore.get(walletId, vaultId),
    acceptedVaults: (walletId, network) => vaultStore.list(walletId, { status: 'accepted', network }),
    // The stored tip carries no network: a slot that is not this network's now (another
    // network's tip, or a long stale one) reads as no tip, and the sheet then refuses.
    currentSlot: (network) => {
      const tip = NetworkStore.state.tip;
      return tip && !isBitcoinTip(tip) ? slotOnNetwork(network, Number(tip.slot), Date.now()) : null;
    },
    dustProtocol: readDustProtocol,
    builtHere: (walletId, txId) => wasBuiltHere(walletId, txId),
  };
};
app.addToOptions(MessageTypes.GEROVAULT_SIGN_VAULT_BUNDLE, gerovaultSignVaultBundleHandler(vaultSignDeps));

// GeroVault on a Ledger (GV-106): the vault owner's device signs only through these three steps, for
// the one transaction the worker checked and allowed (ledgerSignFlow.ts). The generic Ledger signer
// keeps refusing every vault key (vaultSignGuard.ts).
const ledgerVaultAllowances = createLedgerVaultAllowances();
const ledgerVaultSignDeps = async (): Promise<LedgerVaultSignDeps> => ({ ...(await vaultSignDeps()), allowances: ledgerVaultAllowances });
app.addToOptions(MessageTypes.GEROVAULT_LEDGER_SIGN_PREPARE, gerovaultLedgerSignHandler(async (data) => prepareLedgerVaultSign(data, await ledgerVaultSignDeps())));
app.addToOptions(MessageTypes.GEROVAULT_LEDGER_SIGN_BEGIN, gerovaultLedgerSignHandler(async (data) => beginLedgerVaultSign(data, await ledgerVaultSignDeps())));
app.addToOptions(MessageTypes.GEROVAULT_LEDGER_SIGN_FINISH, gerovaultLedgerSignHandler(async (data) => finishLedgerVaultSign(data, await ledgerVaultSignDeps())));
// GeroVault on a Keystone (GV-108): the same three steps, for a Keystone wallet only, with allowances
// of their own. The generic Keystone signer keeps refusing every vault key (vaultSignGuard.ts).
const keystoneVaultAllowances = createLedgerVaultAllowances();
const keystoneVaultSignDeps = async (): Promise<LedgerVaultSignDeps> => ({ ...(await vaultSignDeps()), allowances: keystoneVaultAllowances, walletType: WalletType.Keystone });
app.addToOptions(MessageTypes.GEROVAULT_KEYSTONE_SIGN_PREPARE, gerovaultLedgerSignHandler(async (data) => prepareLedgerVaultSign(data, await keystoneVaultSignDeps())));
app.addToOptions(MessageTypes.GEROVAULT_KEYSTONE_SIGN_BEGIN, gerovaultLedgerSignHandler(async (data) => beginLedgerVaultSign(data, await keystoneVaultSignDeps())));
app.addToOptions(MessageTypes.GEROVAULT_KEYSTONE_SIGN_FINISH, gerovaultLedgerSignHandler(async (data) => finishLedgerVaultSign(data, await keystoneVaultSignDeps())));
// A Trezor signs through the same three steps (GV-107), under its own messages and allowances.
const trezorVaultAllowances = createLedgerVaultAllowances();
const trezorVaultSignDeps = async (): Promise<LedgerVaultSignDeps> => ({ ...(await vaultSignDeps()), allowances: trezorVaultAllowances, walletType: WalletType.Trezor });
app.addToOptions(MessageTypes.GEROVAULT_TREZOR_SIGN_PREPARE, gerovaultLedgerSignHandler(async (data) => prepareLedgerVaultSign(data, await trezorVaultSignDeps())));
app.addToOptions(MessageTypes.GEROVAULT_TREZOR_SIGN_BEGIN, gerovaultLedgerSignHandler(async (data) => beginLedgerVaultSign(data, await trezorVaultSignDeps())));
app.addToOptions(MessageTypes.GEROVAULT_TREZOR_SIGN_FINISH, gerovaultLedgerSignHandler(async (data) => finishLedgerVaultSign(data, await trezorVaultSignDeps())));

// GeroVault DRep keys (GV-93): this wallet's role-3 key for a vault, announced with its vault payment
// key's attestation, from the same key material as invitations. Never log request.data.
app.addToOptions(MessageTypes.GEROVAULT_ANNOUNCE_DREP_KEY, gerovaultAnnounceDRepKeyHandler(async () => {
  const { getAllWallets } = await import('@/db/gero-db');
  const { decryptPrivateKey } = await import('@/shared/utils/crypto');
  return {
    getVault: (walletId, vaultId) => vaultStore.get(walletId, vaultId),
    openKey: (walletId, auth, index) => openVaultKey(walletId, auth, index, {
      getWallets: getAllWallets,
      sessionRootKey: (id) => mpcSessionCache.get(id),
      decryptRootKey: decryptPrivateKey,
      // A wrong password counts toward the wallet's unlock back-off, and a wait refuses.
      throttle: (id, attempt, outcome) => withUnlockThrottle(id, attempt, outcome),
      // A Ledger wallet's device signs through its page (GV-109).
      ledgerAttester: (attesterId) => ledgerAttesters.get(attesterId),
    }),
    storeDRepKey: (walletId, vaultId, announcement) => vaultStore.update(walletId, vaultId, { drepKey: announcement }),
  };
}));

// GeroVault cosigner invitations (services/vaultInvites): the device invite key, gero-sync's
// invitation routes, and this wallet's vault key behind its credential, all in the worker. Pages
// get views without secrets. Never log request.data (spending password, PassKey root key bytes).
const vaultInvites = createVaultInviteBackground({
  transport: vaultInviteTransport,
  keys: async () => {
    const { getAllWallets } = await import('@/db/gero-db');
    const { decryptPrivateKey } = await import('@/shared/utils/crypto');
    return {
      getWallets: getAllWallets,
      sessionRootKey: (walletId) => mpcSessionCache.get(walletId),
      decryptRootKey: decryptPrivateKey,
      throttle: (walletId, attempt, outcome) => withUnlockThrottle(walletId, attempt, outcome),
      // A Ledger wallet's vault key signs on the device, through the page that reaches it (GV-105).
      ledgerAttester: (attesterId) => ledgerAttesters.get(attesterId),
    };
  },
  publishDevice: () => { void notifyReassert('settings'); },
  ensureDevice: async () => (await notifyActions.ensureVaultDevice()) === 'ready',
  log: (message) => debugLog('🔐', message),
});
for (const method of VAULT_INVITE_MESSAGES) app.addToOptions(method, vaultInviteHandler(method, vaultInvites));
// A worker restart must not lose a setup state or a binding that was still to be sent.
void vaultInviteHooks.resume().catch(() => undefined);

// GeroVault proposals (services/vaultProposals): this device's side of every vault room on
// gero-sync. Frames are checked and opened here with the device's own keys; pages get views
// without a room token or a content key. Never log request.data (spending password).
const vaultProposals = createVaultProposalBackground({
  transport: vaultInviteTransport,
  kv: privateInviteKv,
  inviteRecords,
  walletIds: async () => {
    const { getAllWallets } = await import('@/db/gero-db');
    return (Object.values((await getAllWallets()) ?? {}) as { id?: unknown }[]).map(wallet => wallet.id).filter((id): id is number => typeof id === 'number');
  },
  vaults: vaultStore,
  keylessVaults: keylessVaultStore,
  manifestVerified: async (walletId, vaultId) => (await vaultInvites()).fundingVerifiedFor({ walletId, vaultId }),
  signBundle: async (input) => signVaultBundleFlow(input, await vaultSignDeps()),
  log: (message) => debugLog('🔐', message),
});
for (const method of VAULT_PROPOSAL_MESSAGES) app.addToOptions(method, vaultProposalHandler(method, vaultProposals));
// AI assistant connector (agentBridge/): read-only answers to a paired assistant through the local
// Gero bridge (ws://127.0.0.1, dialled by the worker), behind the isAgentAccessEnabled flag, the person's switch and a pairing. Never log
// request.data (it can carry a pairing code in the answer) or a frame.
for (const method of AGENT_BRIDGE_MESSAGES) app.addToOptions(method, agentBridgeHandler(method));
// Proposals (agentBridge/proposals.ts): an assistant may ask for one payment to be prepared; only
// the owner's approval from a Gero page reaches the signer, the submitter or the paired phone.
startAgentBridge({
  lock: lockWalletForAssistant,
  sessionChecked,
  // The owner's alerts for a waiting payment request: the worker's texts, and where Gero Mini is open.
  alerts: {
    say: async (key, params) => String(i18n.t(key, await workerLocale(), params)),
    panels: () => panelPlaces.list(),
  },
  proposals: {
    // The wallet's own signer, as SIGN_TX uses it: the transaction comes from its bytes and nothing
    // else, and every guard of `WalletBg.signTx` applies. Never log the password.
    sign: async (txCbor, password) => {
      const walletBg = walletManager.getWallet();
      const keys = WalletStore.state.keys;
      if (!walletBg || !keys) throw new Error('Wallet instance not available');
      const signed = await walletBg.signTx(transactionFromSignRequest({ txCbor }), password, (WalletStore.state.utxos ?? []) as Cardano.Utxo[], keys);
      return signed.witnesses;
    },
    submit: async (signedCbor) => {
      const walletBg = walletManager.getWallet();
      if (!walletBg) throw new Error('Wallet instance not available');
      return walletBg.submitTx(signedCbor, WalletStore.state.utxos ?? []);
    },
    phone: {
      available: () => !!walletManager.getCrossDeviceSigning() && hasPairedSigner(walletManager.getRemoteSigningSettings()),
      // Three answers, not two: settings that could not be read are no leave to sign here.
      rule: walletId => readTrustedDeviceRule(walletId, walletManager.getRemoteSigningSettings()),
      // Whether the request may say who asked: every paired signing phone said it shows that.
      showsAgentRequests: () => walletManager.phoneShowsAgentRequests(),
      // And which paired devices have not said so, for the settings to name them.
      lackingAgentRequests: () => walletManager.phonesLackingAgentRequests(),
      // The request Send's "Sign on another device" makes (REQUEST_CROSS_DEVICE_SIGNATURE): the
      // phone decodes and shows the transaction itself, and answers with a witness set or a no.
      // With an `origin` it also says who asked, inside its signature (crossDevice/envelope.ts);
      // proposals pass one only for a phone that shows it. A page's own request never carries one.
      // `onUnreachable`: the relay could not wake the phone, so the request opens here meanwhile.
      // `life.until`: when the proposal runs out. A phone that has to be woken is waited for
      // until then; `ttlMs` is its time to answer once the request is on its screen.
      // `life.signal`: the proposal stopped waiting, so the request is called back.
      request: async (unsignedCbor, origin, onUnreachable, life) => {
        const signing = walletManager.getCrossDeviceSigning();
        if (!signing) return { decision: 'rejected', reason: 'unavailable' };
        if (dappSignRefusal(unsignedCbor)) return { decision: 'rejected', reason: 'unsupported_tx' };
        return signing.requestSignature({
          unsignedCbor,
          stakeAddress: walletManager.getWallet()?.stakeAddress,
          ttlMs: AGENT_PROPOSAL_PHONE_TTL_MS,
          to: walletManager.getDefaultCrossDeviceTarget() || undefined,
          ...(origin ? { origin } : {}),
          ...(onUnreachable ? { onUnreachable } : {}),
          ...(life ? { until: life.until, signal: life.signal } : {}),
        });
      },
    },
  },
});
// The connector signs nothing on this computer while the owner requires a trusted device for a
// send, or while that rule is not reliably known. Asked of the wallet manager, never of a page.
setTrustedDevicePolicy(() => walletManager.trustedDeviceRuleForSend());
// A worker start joins and reads every vault room, and sends what a proposal still owes.
void vaultProposalHooks.resume().catch(() => undefined);
// Repeat reminders of vault requests (GV-30). Created only when missing: a worker restarts far more
// often than the period, and re-creating the alarm on every start would keep pushing it back.
void chrome.alarms.get(VAULT_REMINDER_ALARM).then((existing) => {
  if (!existing) void chrome.alarms.create(VAULT_REMINDER_ALARM, { delayInMinutes: 1, periodInMinutes: VAULT_REMINDER_PERIOD_MINUTES });
}).catch(() => undefined);

app.addToOptions(MessageTypes.REFRESH_LOGGED_WALLET_SECRET, async (request, sendResponse) => {
  try {
    // After a spending-password change the DB ciphertext is rotated, but the
    // in-memory copies still hold the OLD blob the OLD password can decrypt.
    // Re-read the fresh record and refresh both the signing instance (WalletBg)
    // and the reveal store (walletStore.loggedWallet). setLoggedWallet runs in
    // the background context, so its broadcast also updates the options store.
    // Only ciphertext is touched here — never plaintext secrets, never logged.
    const walletId = request.data?.walletId;
    const { getAllWallets } = await import('@/db/gero-db');
    const wallets = await getAllWallets();
    const fresh = walletId != null ? wallets?.[walletId] : undefined;
    if (fresh) {
      // An added account holds its account #0's secrets, so a rotation of
      // account #0 refreshes it too.
      const walletBg = walletManager.getWallet();
      if (walletBg && secretsWalletId(walletBg) === walletId) {
        walletBg.encryptedPrivateKey = fresh.encryptedPrivateKey;
        walletBg.encryptedMnemonic = fresh.encryptedMnemonic;
      }
      if (walletStore.loggedWallet && secretsWalletId(walletStore.loggedWallet) === walletId) {
        WalletStore.setLoggedWallet({
          ...walletStore.loggedWallet,
          encryptedPrivateKey: fresh.encryptedPrivateKey,
          encryptedMnemonic: fresh.encryptedMnemonic,
        });
      }
    }
    sendResponse({
      id: request.id,
      data: { success: true },
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (error) {
    console.error('Error refreshing logged wallet secret:', error);
    sendResponse({
      id: request.id,
      data: { success: false, error: getErrorMessage(error) },
      target: TARGET,
      sender: SENDER.extension,
    });
  }
  return true;
});

app.addToOptions(MessageTypes.VERIFY_SPENDING_PASSWORD, async (request, sendResponse) => {
  try {
    // Note: Never log password data
    const walletBg = walletManager.getWallet();
    if (walletBg) {
      // Counted toward the wallet's back-off; throws UnlockThrottledError during a wait.
      const isValid = await walletBg.verifySpendingPassword(request.data.password);
      sendResponse({
        id: request.id,
        data: { success: isValid, error: isValid ? undefined : 'Invalid spending password' },
        target: TARGET,
        sender: SENDER.extension,
      });
    } else {
      sendResponse({
        id: request.id,
        data: { success: false, error: 'Wallet instance not available' },
        target: TARGET,
        sender: SENDER.extension,
      });
    }
  } catch (error) {
    if (error instanceof UnlockThrottledError) {
      sendResponse({ id: request.id, data: { success: false, retryAfterMs: error.retryAfterMs, error: error.message }, target: TARGET, sender: SENDER.extension });
      return true;
    }
    console.error('Error verifying spending password:', error);
    sendResponse({
      id: request.id,
      data: { success: false, error: getErrorMessage(error) },
      target: TARGET,
      sender: SENDER.extension,
    });
  }
  return true; // Required for async Chrome message handlers
});

app.addToOptions(MessageTypes.SIGN_DATA, async (request, sendResponse) => {
  try {
    assertCip45SigningRequest(request.data);
    // Note: Never log request - contains password
    const walletBg = walletManager.getWallet();
    if (walletBg) {
      // Convert privateKeyBytes array back to Uint8Array if passed (PRF wallets).
      // Mirrors the SIGN_TX handler convention (number[] over the wire).
      const privateKeyBytes = resolveSignPrivateKeyBytes(
        WalletStore.state.loggedWallet,
        request.data.privateKeyBytes ? new Uint8Array(request.data.privateKeyBytes) : undefined
      );

      const res = await walletBg.signData(
        request.data.address,
        request.data.payload,
        request.data.password,
        WalletStore.state.keys,
        privateKeyBytes, // Pass pre-decrypted root key for PRF wallets
        () => assertCip45SigningRequest(request.data),
      );
      assertCip45SigningRequest(request.data);
      sendResponse({
        id: request.id,
        data: res,
        target: TARGET,
        sender: SENDER.extension,
      });
    } else {
      sendResponse({
        id: request.id,
        data: { error: 'Wallet instance not available' },
        target: TARGET,
        sender: SENDER.extension,
      });
    }
  } catch (error) {
    console.error('Error signing Data:', error);
    sendResponse({
      id: request.id,
      data: { error: getErrorMessage(error) },
      target: TARGET,
      sender: SENDER.extension,
    });
  }
});

/**
 * Register a collateral ref that NEXUS lent server-side (first-party DUST flows, where
 * the wallet never calls /lend itself). Without this the SIGN_TX cosign loop can't tell
 * a Gero-provided pool UTxO from the user's own, so `isRecentNexusLent` is false and a
 * genuine co-sign failure is swallowed — producing an under-signed tx that only fails
 * opaquely at the node. Marking is advisory: it only ever makes failures LOUDER.
 */
app.addToOptions(MessageTypes.MARK_NEXUS_LENT, async (request, sendResponse) => {
  const ref = (request.data as { utxoRef?: unknown })?.utxoRef;
  if (typeof ref === 'string' && /^[0-9a-fA-F]{64}#\d+$/.test(ref)) {
    markNexusLent(ref);
  }
  sendResponse({ id: request.id, data: { success: true }, target: TARGET, sender: SENDER.extension });
  return true;
});

/**
 * The user's witness set with the Nexus shared-pool collateral witness merged in, when the
 * transaction puts up collateral the pool lent. Shared by SIGN_TX and SIGN_TXS.
 */
async function withNexusCollateralCosign(transaction: Cardano.Tx, txCbor: string | undefined, userWitnesses: string): Promise<string> {
  let witnesses = userWitnesses;
  // Nexus shared-pool collateral co-sign. If the tx's collateralInputs include
  // any UTxO from the Nexus enterprise pool, request the hot wallet's witness
  // for it and merge it with the user's witness. We don't track which inputs
  // are "ours" (no client-side cache) — we just ask Nexus, which returns 404
  // for any ref that isn't in its pool, and merge witnesses from the ones
  // that succeed.
  if (txCbor && transaction?.body?.collaterals?.length) {
    // Route the cosign to the wallet's network so Nexus uses that network's hot
    // wallet key/pool (one Nexus serves preprod / preview / mainnet).
    const cosignNetwork = toNexusNetwork(WalletStore.state.loggedWallet?.network);
    for (const c of transaction.body.collaterals) {
      const ref = `${c.txId}#${c.index}`;
      const weLentThisRef = isRecentNexusLent(ref);
      try {
        const { witness } = await nexusCollateralApi.cosign(txCbor, ref, cosignNetwork);
        witnesses = await mergeWitnessSets(witnesses, witness);
        debugLog('🔗 Merged Nexus collateral cosign for', ref);
      } catch (cosignErr: unknown) {
        const err = cosignErr as { response?: { status?: number }; message?: string };
        const status = err?.response?.status;
        if (weLentThisRef) {
          // We handed this UTxO to the dApp from the Nexus pool, so the tx
          // CANNOT be submitted without the hot wallet's witness. Surface the
          // failure instead of returning an under-signed witness that would
          // fail opaquely at the node.
          debugLog('⛔ Nexus cosign failed for lent ref', ref, status, err?.message);
          throw new Error(getErrorMessage(cosignErr) || 'Collateral co-signing failed');
        }
        // Otherwise the ref is a user-owned UTxO we never lent: 404 (not in
        // pool) / 400 (adversarial-tx guard) are expected — swallow them.
        if (status !== 404 && status !== 400) {
          debugLog('⚠️ Nexus cosign failed for', ref, status, err?.message);
        }
      }
    }
  }
  return witnesses;
}

// CIP-103 (issue 1108): the transactions of one dApp batch, in order, after the user approved
// them all. A later transaction may spend an output of an earlier one: those outputs come from the
// batch's own CBOR (chainedOwnUtxos), never from the page, and only those at the wallet's own
// addresses. The wallet's UTxOs and keys are the worker's. All or nothing: any failure answers an
// error naming the transaction and no witness at all.
app.addToOptions(MessageTypes.SIGN_TXS, async (request, sendResponse) => {
  const reply = (data: { witnesses: string[] } | { error: string }) =>
    sendResponse({ id: request.id, data, target: TARGET, sender: SENDER.extension });
  try {
    // Note: never log request - contains password
    const walletBg = walletManager.getWallet();
    if (!walletBg) return reply({ error: 'Wallet instance not available' });
    const wallet = WalletStore.state.loggedWallet;
    if (isHardwareWalletType(wallet?.type)) return reply({ error: CIP103_HARDWARE_REFUSAL_MESSAGE });

    const cbors: unknown = request.data?.txCbors;
    const parsed = parseSignTxsRequest(Array.isArray(cbors) ? cbors.map((cbor) => ({ cbor })) : cbors);
    if ('reason' in parsed) return reply({ error: parsed.reason });
    const batch = decodeBatch(parsed.txs.map((t) => t.cbor));
    // The entry refusals again, on the CBOR this handler signs: the page is not trusted to send
    // back only what the dApp entry checked.
    for (let i = 0; i < batch.length; i++) {
      const refusal = dappSignRefusal(batch[i].cbor);
      if (refusal) return reply({ error: batchFailureMessage(i, refusal) });
    }

    const keys = WalletStore.state.keys;
    if (!keys) return reply({ error: 'Wallet keys not available' });
    const collateral = WalletStore.state.collateral;
    const walletUtxos = [...(WalletStore.state.utxos ?? []), ...(collateral ? [collateral] : [])] as Cardano.Utxo[];
    const isOwn = (address: string) => !!keyAtAddress(keys, address);

    // A PassKey wallet's key, sent by the page for this one request: wiped when the batch is done.
    // An MPC wallet's key is the session cache's own copy and is never wiped here.
    const pageKeyBytes = request.data?.privateKeyBytes ? new Uint8Array(request.data.privateKeyBytes) : undefined;
    try {
      const privateKeyBytes = resolveSignPrivateKeyBytes(wallet, pageKeyBytes);
      const witnesses: string[] = [];
      for (let i = 0; i < batch.length; i++) {
        try {
          const utxos = [...walletUtxos, ...chainedOwnUtxos(batch, i, isOwn)];
          const signed = await walletBg.signTx(batch[i].tx, request.data?.password, utxos, keys, privateKeyBytes);
          witnesses.push(await withNexusCollateralCosign(batch[i].tx, batch[i].cbor, signed.witnesses));
        } catch (e) {
          return reply({ error: batchFailureMessage(i, getErrorMessage(e) || 'could not be signed') });
        }
      }
      reply({ witnesses });
    } finally {
      pageKeyBytes?.fill(0);
    }
  } catch (error) {
    reply({ error: getErrorMessage(error) || 'The transactions could not be signed' });
  }
});

app.addToOptions(MessageTypes.SIGN_TX, async (request, sendResponse) => {
  try {
    assertCip45SigningRequest(request.data);
    // Note: Never log request - contains password
    const walletBg = walletManager.getWallet();
    if (walletBg) {
      // The transaction comes from its CBOR and nothing else: signTx signs `transaction.id` while
      // the CIP-113 and market guards read `transaction.body`, so the id must be the hash of the
      // body parsed here. A request carrying a transaction object (the old `tx` field) is refused.
      const transaction = transactionFromSignRequest(request.data);

      // Convert privateKeyBytes array back to Uint8Array if passed (PRF wallets)
      const privateKeyBytes = resolveSignPrivateKeyBytes(
        WalletStore.state.loggedWallet,
        request.data.privateKeyBytes ? new Uint8Array(request.data.privateKeyBytes) : undefined
      );

      let witnessResult = await walletBg.signTx(
        transaction,
        request.data.password,
        request.data.utxos,
        request.data.addresses,
        privateKeyBytes, // Pass pre-decrypted private key for PRF wallets
        () => assertCip45SigningRequest(request.data),
      );

      assertCip45SigningRequest(request.data);

      witnessResult = { witnesses: await withNexusCollateralCosign(transaction, request.data.txCbor, witnessResult.witnesses) };

      assertCip45SigningRequest(request.data);
      sendResponse({
        id: request.id,
        data: witnessResult,
        target: TARGET,
        sender: SENDER.extension,
      });
    } else {
      sendResponse({
        id: request.id,
        data: { error: 'Wallet instance not available' },
        target: TARGET,
        sender: SENDER.extension,
      });
    }
  } catch (error) {
    console.error('Error signing transaction:', error);
    sendResponse({
      id: request.id,
      data: { error: getErrorMessage(error) },
      target: TARGET,
      sender: SENDER.extension,
    });
  }
});

// Cross-device signing (requester side). Hands an UNSIGNED tx CBOR to the
// cross-device bridge, which relays it to another registered device for
// approval + local signing, and returns a SignDecision. Dark unless the
// isCrossDeviceSigningEnabled flag is on (getCrossDeviceSigning() returns null).
app.addToOptions(MessageTypes.REQUEST_CROSS_DEVICE_SIGNATURE, async (request, sendResponse) => {
  try {
    const signing = walletManager.getCrossDeviceSigning();
    if (!signing) {
      sendResponse({
        id: request.id,
        data: { decision: 'rejected', reason: 'Cross-device signing is not available' },
        target: TARGET,
        sender: SENDER.extension,
      });
      return;
    }

    const { unsignedCbor, intent, stakeAddress, ttlMs } = request.data;

    // The relay only forwards CBOR, so the receiving device never sees our index.
    const crossDeviceRefusal = dappSignRefusal(unsignedCbor);
    if (crossDeviceRefusal) {
      sendResponse({
        id: request.id,
        data: { decision: 'rejected', reason: crossDeviceRefusal },
        target: TARGET,
        sender: SENDER.extension,
      });
      return;
    }
    // Route to a specific device when the caller named one, else to the sole
    // online trusted signer; null => broadcast (backward-compatible).
    const to = (typeof request.data?.to === 'string' && request.data.to)
      || walletManager.getDefaultCrossDeviceTarget()
      || undefined;
    const decision = await signing.requestSignature({ unsignedCbor, intent, stakeAddress, ttlMs, to });

    sendResponse({
      id: request.id,
      data: decision,
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (error) {
    console.error('Error requesting cross-device signature:', error);
    sendResponse({
      id: request.id,
      data: { decision: 'rejected', reason: getErrorMessage(error) },
      target: TARGET,
      sender: SENDER.extension,
    });
  }
});

// ---- Remote-signing settings (Security tab) --------------------------------
// Read + mutate per-wallet trusted devices + policy. Mutations are auth-gated in
// the UI (the Security verification overlay). Each responds with the fresh
// settings so the UI store stays in sync.
function crossDeviceReply(id: string, data: unknown) {
  return { id, data, target: TARGET, sender: SENDER.extension };
}

/** The reply envelope of an extension-page handler that belongs to no one feature. */
function optionsReply(id: string, data: unknown) {
  return { id, data, target: TARGET, sender: SENDER.extension };
}

// ---- Push notifications (handover B2) -------------------------------------
// The worker owns the subscription, the relay-key signatures and every call to the
// notify API; the UI only sends these. The mutators are extension-page-only
// (senderTrust.ts). NOTIFY_ENABLE_WALLET carries the spending auth that signs the
// wallet-control proof when none is cached (same path as remote signing).
app.addToOptions(MessageTypes.NOTIFY_GET_STATE, async (request, sendResponse) => {
  try {
    await booted();
    sendResponse(crossDeviceReply(request.id, { success: true, state: await getNotifyState({ refreshConfig: request.data?.refreshConfig === true, syncServer: request.data?.syncServer === true }) }));
  } catch (error) {
    sendResponse(crossDeviceReply(request.id, { success: false, error: getErrorMessage(error) }));
  }
});

app.addToOptions(MessageTypes.NOTIFY_SET_BROWSER_ENABLED, async (request, sendResponse) => {
  try {
    await booted();
    if (refuseSettingsWhileLocked(request, sendResponse)) return;
    const result = await notifyActions.setBrowserEnabled(request.data?.enabled === true);
    sendResponse(crossDeviceReply(request.id, { success: true, result, state: await getNotifyState() }));
  } catch (error) {
    sendResponse(crossDeviceReply(request.id, { success: false, error: getErrorMessage(error) }));
  }
});

app.addToOptions(MessageTypes.NOTIFY_ENABLE_WALLET, async (request, sendResponse) => {
  try {
    await booted();
    if (refuseSettingsWhileLocked(request, sendResponse)) return;
    const password = typeof request.data?.password === 'string' ? request.data.password : undefined;
    const pkBytes = request.data?.privateKeyBytes;
    const privateKeyBytes = Array.isArray(pkBytes) ? Uint8Array.from(pkBytes) : undefined;
    const auth = password !== undefined || privateKeyBytes ? { password, privateKeyBytes } : undefined;
    const result = await notifyActions.enableWallet(auth);
    sendResponse(crossDeviceReply(request.id, { success: true, result, state: await getNotifyState() }));
  } catch (error) {
    sendResponse(crossDeviceReply(request.id, { success: false, error: getErrorMessage(error) }));
  }
});

app.addToOptions(MessageTypes.NOTIFY_DISABLE_WALLET, async (request, sendResponse) => {
  try {
    await booted();
    if (refuseSettingsWhileLocked(request, sendResponse)) return;
    await notifyActions.disableWallet(Number(request.data?.walletId));
    sendResponse(crossDeviceReply(request.id, { success: true, state: await getNotifyState() }));
  } catch (error) {
    sendResponse(crossDeviceReply(request.id, { success: false, error: getErrorMessage(error) }));
  }
});

// GeroVault invitations, apart from browser alerts: the device's invite key on gero-sync, and the
// logged wallet in its directory (the link carries a wallet proof, signed under the same auth).
app.addToOptions(MessageTypes.NOTIFY_ENSURE_VAULT_DEVICE, async (request, sendResponse) => {
  try {
    await booted();
    const result = await notifyActions.ensureVaultDevice();
    sendResponse(crossDeviceReply(request.id, { success: true, result, state: await getNotifyState() }));
  } catch (error) {
    sendResponse(crossDeviceReply(request.id, { success: false, error: getErrorMessage(error) }));
  }
});

app.addToOptions(MessageTypes.NOTIFY_SET_VAULT_FINDABLE, async (request, sendResponse) => {
  try {
    await booted();
    if (refuseSettingsWhileLocked(request, sendResponse)) return;
    const password = typeof request.data?.password === 'string' ? request.data.password : undefined;
    const pkBytes = request.data?.privateKeyBytes;
    const privateKeyBytes = Array.isArray(pkBytes) ? Uint8Array.from(pkBytes) : undefined;
    const auth = password !== undefined || privateKeyBytes ? { password, privateKeyBytes } : undefined;
    const result = await notifyActions.setVaultFindable(request.data?.on === true, auth);
    sendResponse(crossDeviceReply(request.id, { success: true, result, state: await getNotifyState() }));
  } catch (error) {
    sendResponse(crossDeviceReply(request.id, { success: false, error: getErrorMessage(error) }));
  }
});

app.addToOptions(MessageTypes.NOTIFY_SET_PREFS, async (request, sendResponse) => {
  try {
    await booted();
    if (refuseSettingsWhileLocked(request, sendResponse)) return;
    const result = await notifyActions.setPrefs(Number(request.data?.walletId), request.data?.prefs ?? {});
    sendResponse(crossDeviceReply(request.id, { success: result === 'ok', result, state: await getNotifyState() }));
  } catch (error) {
    sendResponse(crossDeviceReply(request.id, { success: false, error: getErrorMessage(error) }));
  }
});

// B8: the page's in-app toast closed, so the silent system notification with that tag can go.
// Sent by the Advanced tab BEFORE GeroStore.removeWallet, so the DELETE is queued
// durably while the wallet still exists (§8.5).
app.addToOptions(MessageTypes.NOTIFY_INBOX_READ, async (request, sendResponse) => {
  try {
    await booted();
    await notifyActions.inboxRead(typeof request.data?.e === 'string' ? request.data.e : null);
    sendResponse(crossDeviceReply(request.id, { success: true }));
  } catch (error) {
    sendResponse(crossDeviceReply(request.id, { success: false, error: getErrorMessage(error) }));
  }
});

// ---- broadcast announcements (extension pages only: senderTrust.ts) ----
// No handler takes or returns announcement content. Pages read what the worker verified from the
// private store; these only ask for a refresh and record read marks, a banner dismissal and which
// kinds the user wants. Every argument is validated again inside announcementActions.
app.addToOptions(MessageTypes.ANNOUNCEMENTS_REFRESH, async (request, sendResponse) => {
  try {
    await announcementActions.refresh();
    sendResponse(crossDeviceReply(request.id, { success: true }));
  } catch (error) {
    sendResponse(crossDeviceReply(request.id, { success: false, error: getErrorMessage(error) }));
  }
});

app.addToOptions(MessageTypes.ANNOUNCEMENT_READ, async (request, sendResponse) => {
  try {
    await announcementActions.read(request.data?.id);
    sendResponse(crossDeviceReply(request.id, { success: true }));
  } catch (error) {
    sendResponse(crossDeviceReply(request.id, { success: false, error: getErrorMessage(error) }));
  }
});

app.addToOptions(MessageTypes.ANNOUNCEMENT_DISMISS_BANNER, async (request, sendResponse) => {
  try {
    await announcementActions.dismissBanner(request.data?.id);
    sendResponse(crossDeviceReply(request.id, { success: true }));
  } catch (error) {
    sendResponse(crossDeviceReply(request.id, { success: false, error: getErrorMessage(error) }));
  }
});

app.addToOptions(MessageTypes.ANNOUNCEMENTS_SET_PREFS, async (request, sendResponse) => {
  try {
    const prefs = await announcementActions.setPrefs(request.data?.off);
    sendResponse(crossDeviceReply(request.id, { success: true, result: prefs }));
  } catch (error) {
    sendResponse(crossDeviceReply(request.id, { success: false, error: getErrorMessage(error) }));
  }
});

// ---- anonymous usage counters (extension pages only: senderTrust.ts) ----
// A wallet page opened. The worker re-validates the report and drops it when any field is outside
// the catalogue; the page is never told anything but success.
app.addToOptions(MessageTypes.USAGE_PAGE_OPENED, async (request, sendResponse) => {
  await usageWorker.pageOpened(request.data);
  sendResponse(optionsReply(request.id, { success: true }));
});

// An onboarding funnel step. The worker re-validates the step and the report and alone decides
// whether it counts (new installs, still onboarding, first-ever); the page is told only success.
app.addToOptions(MessageTypes.USAGE_FUNNEL, async (request, sendResponse) => {
  const data = (request.data ?? {}) as { event?: unknown; report?: unknown };
  await usageWorker.funnel(data.event, data.report);
  sendResponse(optionsReply(request.id, { success: true }));
});

// The rating prompt (ratingPromptWorker.ts): a success to count, a page asking whether it is due,
// or the user's answer. The worker alone keeps the state; nothing leaves the device.
app.addToOptions(MessageTypes.RATING_PROMPT, async (request, sendResponse) => {
  const result = await ratingPromptAction((request.data as { action?: unknown } | undefined)?.action);
  sendResponse(optionsReply(request.id, { success: true, result }));
});

// The bell opened: vault rows whose invitation or proposal was answered leave "Needs you".
app.addToOptions(MessageTypes.NOTIFY_INBOX_SETTLE, async (request, sendResponse) => {
  try {
    await booted();
    await notifyActions.inboxSettle();
    sendResponse(crossDeviceReply(request.id, { success: true }));
  } catch (error) {
    sendResponse(crossDeviceReply(request.id, { success: false, error: getErrorMessage(error) }));
  }
});

app.addToOptions(MessageTypes.NOTIFY_INBOX_CLEAR, async (request, sendResponse) => {
  try {
    await booted();
    await notifyActions.inboxClear();
    sendResponse(crossDeviceReply(request.id, { success: true }));
  } catch (error) {
    sendResponse(crossDeviceReply(request.id, { success: false, error: getErrorMessage(error) }));
  }
});

app.addToOptions(MessageTypes.NOTIFY_WATCH_ORDERS, async (request, sendResponse) => {
  try {
    await booted();
    const txHashes = Array.isArray(request.data?.txHashes) ? request.data.txHashes.map(String) : [];
    const result = await notifyActions.watchOrders({
      walletId: Number(request.data?.walletId),
      ownerPkh: String(request.data?.ownerPkh ?? ''),
      txHashes,
    });
    sendResponse(crossDeviceReply(request.id, { success: result.result !== 'failed', result }));
  } catch (error) {
    sendResponse(crossDeviceReply(request.id, { success: false, error: getErrorMessage(error) }));
  }
});

// The offer to turn notifications on was answered on the dashboard (notifyIntro.ts).
app.addToOptions(MessageTypes.NOTIFY_INTRO_ANSWER, async (request, sendResponse) => {
  try {
    await booted();
    const walletId = typeof request.data?.walletId === 'number' ? request.data.walletId : undefined;
    await notifyActions.introAnswer({ ...(walletId !== undefined ? { walletId } : {}), dismiss: request.data?.dismiss === true });
    sendResponse(crossDeviceReply(request.id, { success: true }));
  } catch (error) {
    sendResponse(crossDeviceReply(request.id, { success: false, error: getErrorMessage(error) }));
  }
});

app.addToOptions(MessageTypes.NOTIFY_WALLET_REMOVED, async (request, sendResponse) => {
  try {
    await booted();
    await notifyActions.walletRemoved(Number(request.data?.walletId));
    sendResponse(crossDeviceReply(request.id, { success: true }));
  } catch (error) {
    sendResponse(crossDeviceReply(request.id, { success: false, error: getErrorMessage(error) }));
  }
});

// PRIV-01: a deleted Midnight wallet must leave none of its coin state, history
// or balances on the device. Sent by the Advanced tab BEFORE GeroStore.removeWallet,
// so the address is read from the wallet's own record here, never from the page.
app.addToOptions(MessageTypes.FORGET_MIDNIGHT_WALLET_DATA, async (request, sendResponse) => {
  try {
    const walletId = Number(request.data?.walletId);
    const { getAllWallets } = await import('@/db/gero-db');
    const record = (await getAllWallets())[walletId] as { chain?: string; publicKey?: string } | undefined;
    if (record?.chain === Blockchain.MIDNIGHT && typeof record.publicKey === 'string') {
      let unshielded = '';
      try { unshielded = String(JSON.parse(record.publicKey)?.unshielded ?? ''); } catch { /* malformed record */ }
      const { midnightActions } = await import('@/stores/midnightStore');
      const { clearAllWalletState } = await import('@/chains/midnight/midnightWalletStatePersistence');
      const { deleteStoreCacheScope } = await import('@/utils/storeCache');
      if (unshielded) {
        midnightActions.forgetWallet(unshielded);
        await deleteStoreCacheScope(unshielded);
      }
      // The SDK state blobs are keyed by a hash of the seed, so this wallet's
      // cannot be told apart without it: drop them all. Other Midnight wallets
      // only pay a cold resync for it.
      await clearAllWalletState();
    }
    sendResponse({ id: request.id, data: { success: true }, target: TARGET, sender: SENDER.extension });
  } catch (error) {
    sendResponse({ id: request.id, data: { success: false, error: getErrorMessage(error) }, target: TARGET, sender: SENDER.extension });
  }
});

app.addToOptions(MessageTypes.GET_CROSS_DEVICE_SETTINGS, async (request, sendResponse) => {
  sendResponse(crossDeviceReply(request.id, {
    success: true,
    settings: walletManager.getRemoteSigningSettings(),
    // Remote signing is on but no valid wallet-control proof rides this device's
    // DEVICE_REGISTER: the Security tab asks the user to re-confirm (handover A1).
    needsProof: walletManager.getNeedsProof(),
  }));
});

app.addToOptions(MessageTypes.GET_CROSS_DEVICE_DEVICES, async (request, sendResponse) => {
  sendResponse(crossDeviceReply(request.id, { success: true, devices: walletManager.getCrossDeviceDevices() }));
});

app.addToOptions(MessageTypes.SET_REMOTE_SIGNING_ENABLED, async (request, sendResponse) => {
  if (refuseSettingsWhileLocked(request, sendResponse)) return;
  try {
    const settings = await walletManager.setRemoteSigningEnabled(!!request.data?.enabled);
    sendResponse(crossDeviceReply(request.id, { success: true, settings }));
  } catch (error) {
    sendResponse(crossDeviceReply(request.id, { success: false, error: getErrorMessage(error) }));
  }
});

app.addToOptions(MessageTypes.SET_CROSS_DEVICE_POLICY, async (request, sendResponse) => {
  if (refuseSettingsWhileLocked(request, sendResponse)) return;
  try {
    const policy = request.data?.policy === 'require_remote' ? 'require_remote' : 'ask';
    const settings = await walletManager.setCrossDevicePolicy(policy);
    sendResponse(crossDeviceReply(request.id, { success: true, settings }));
  } catch (error) {
    sendResponse(crossDeviceReply(request.id, { success: false, error: getErrorMessage(error) }));
  }
});

// "Prove for your phone" (XDP serving: the master switch and one per paired device). Shown and
// changed only in a MIDNIGHT wallet's settings, though it is kept with that wallet's Cardano twin,
// whose phone pairing the proving runs over (`phoneProving.ts`). Extension pages only.
const phoneProving = createPhoneProving({
  openMidnight: async () => {
    const walletBg = walletManager.getWallet();
    if (!walletBg || walletBg.chain !== Blockchain.MIDNIGHT) return null;
    try {
      return { network: walletBg.network, cardanoXpub: (await walletBg.getMidnightWalletKeys()).cardanoXpub };
    } catch {
      // A record with no derived keys names no Cardano side: the page says there is no wallet to pair.
      return { network: walletBg.network };
    }
  },
  wallets: async () => (await import('@/db/gero-db')).getAllWallets(),
  read: readRemoteSigningSettings,
  save: saveRemoteSigningSettings,
});

app.addToOptions(MessageTypes.GET_PHONE_PROVING, async (request, sendResponse) => {
  try {
    sendResponse(crossDeviceReply(request.id, { success: true, proving: await phoneProving.get() }));
  } catch (error) {
    sendResponse(crossDeviceReply(request.id, { success: false, error: getErrorMessage(error) }));
  }
});

app.addToOptions(MessageTypes.SET_PHONE_PROVING, async (request, sendResponse) => {
  if (refuseSettingsWhileLocked(request, sendResponse)) return;
  try {
    const deviceId = typeof request.data?.deviceId === 'string' ? request.data.deviceId : undefined;
    const proving = await phoneProving.set({ enabled: request.data?.enabled === true, deviceId });
    sendResponse(crossDeviceReply(request.id, { success: true, proving }));
  } catch (error) {
    sendResponse(crossDeviceReply(request.id, { success: false, error: getErrorMessage(error) }));
  }
});

app.addToOptions(MessageTypes.TRUST_CROSS_DEVICE, async (request, sendResponse) => {
  if (refuseSettingsWhileLocked(request, sendResponse)) return;
  try {
    const deviceId = String(request.data?.deviceId ?? '');
    const settings = await walletManager.trustCrossDevice(deviceId);
    // Pairing no-ops if the device left the registry between listing and click.
    const pinned = !!settings.trustedDevices[deviceId];
    sendResponse(crossDeviceReply(request.id, pinned
      ? { success: true, settings }
      : { success: false, error: 'device_unavailable', settings }));
  } catch (error) {
    sendResponse(crossDeviceReply(request.id, { success: false, error: getErrorMessage(error) }));
  }
});

app.addToOptions(MessageTypes.UNTRUST_CROSS_DEVICE, async (request, sendResponse) => {
  if (refuseSettingsWhileLocked(request, sendResponse)) return;
  try {
    const settings = await walletManager.untrustCrossDevice(String(request.data?.deviceId ?? ''));
    sendResponse(crossDeviceReply(request.id, { success: true, settings }));
  } catch (error) {
    sendResponse(crossDeviceReply(request.id, { success: false, error: getErrorMessage(error) }));
  }
});

// Sign the one-time wallet-control proof endorsing this device's relay-auth key.
// Requires spending auth (the wallet stake key COSE-signs), so the UI collects the
// password / passkey at enable-time and passes it here; the proof is then cached and
// rides every DEVICE_REGISTER. See the internal authenticated-device-register contract.
app.addToOptions(MessageTypes.PRODUCE_DEVICE_REGISTER_PROOF, async (request, sendResponse) => {
  try {
    const password = typeof request.data?.password === 'string' ? request.data.password : undefined;
    const pkBytes = request.data?.privateKeyBytes;
    const privateKeyBytes = Array.isArray(pkBytes) ? Uint8Array.from(pkBytes) : undefined;
    const ok = await walletManager.produceDeviceRegisterProof({ password, privateKeyBytes });
    sendResponse(crossDeviceReply(request.id, { success: ok }));
  } catch (error) {
    sendResponse(crossDeviceReply(request.id, { success: false, error: getErrorMessage(error) }));
  }
});

// QR scan-to-pair: mint the payload the desktop renders as a QR (identity + proof +
// a fresh single-use nonce). Returns success:false when the wallet can't be paired
// (no cached proof / no stake) so the UI can prompt to re-enable.
app.addToOptions(MessageTypes.GET_PAIRING_QR, async (request, sendResponse) => {
  try {
    // A relay that enforces registrations drops the phone's PAIR_CONFIRM for a session
    // it did not register: the phone would show "Paired" and this browser would never
    // hear of it. Say why instead of showing a code that cannot work; no nonce is minted.
    const refusal = await walletManager.getRelayRefusal();
    if (refusal) {
      sendResponse(crossDeviceReply(request.id, { success: false, refusal }));
      return;
    }
    const payload = await walletManager.buildPairingQrPayload();
    sendResponse(crossDeviceReply(request.id, { success: !!payload, payload }));
  } catch (error) {
    sendResponse(crossDeviceReply(request.id, { success: false, error: getErrorMessage(error) }));
  }
});

// QR scan-to-pair: the last device paired via a scan (consumed on read), for the
// settings dialog's success poll.
app.addToOptions(MessageTypes.GET_PAIRING_STATUS, async (request, sendResponse) => {
  sendResponse(crossDeviceReply(request.id, { success: true, paired: walletManager.getPairingStatus() }));
});

// ---- Live support chat: one-time-per-wallet identity handshake ---------------
// Nexus issues a nonce, the wallet's STAKE key CIP-8 signs the challenge subject
// (the same path PRODUCE_DEVICE_REGISTER_PROOF uses), and Nexus returns a
// pseudonymous Chatwoot identifier + HMAC. Requires spending auth, so the caller
// passes the password / PRF privateKeyBytes it already collected — nothing is
// cached here, and neither the password nor the identifier is ever logged.
// Capability guards (Cardano + reward address) live in walletManager.runSupportChatAuth
// -> authenticateSupportChat; this handler is only the envelope + key hygiene.
app.addToOptions(MessageTypes.SUPPORT_CHAT_AUTH, async (request, sendResponse) => {
  const pkBytes = request.data?.privateKeyBytes;
  // Our own copy of the PRF root key — zeroed in the finally below so it does not
  // linger in the service worker's heap after the signature is produced.
  const privateKeyBytes = Array.isArray(pkBytes) ? Uint8Array.from(pkBytes) : undefined;
  try {
    const password = typeof request.data?.password === 'string' ? request.data.password : '';
    const identity = await walletManager.runSupportChatAuth({ password, privateKeyBytes });
    sendResponse(crossDeviceReply(request.id, { success: true, identity }));
  } catch (error) {
    sendResponse(crossDeviceReply(request.id, { success: false, error: getErrorMessage(error) }));
  } finally {
    privateKeyBytes?.fill(0);
  }
});

// Pool operator transaction signing handler (cold key + wallet keys)
app.addToOptions(MessageTypes.SIGN_TX_WITH_POOL_KEYS, async (request, sendResponse) => {
  try {
    const walletBg = walletManager.getWallet();
    if (!walletBg) {
      sendResponse({ id: request.id, data: { error: 'Wallet instance not available' }, target: TARGET, sender: SENDER.extension });
      return;
    }

    const { txCbor, password, utxos, addresses, privateKeyBytes, coldKeyOnly } = request.data;

    // Step 1: Sign with wallet keys (payment + stake) using existing signTx
    let transaction;
    if (txCbor) {
      transaction = deserializeCardanoJsSdkTx(txCbor);
    } else {
      throw new Error('No transaction data provided');
    }

    // Skip wallet-key signing for Ledger wallets (coldKeyOnly): there are no
    // decryptable software payment/stake keys — the Ledger owner witness is
    // produced in the popup context, and only the cold-key witness is built here.
    let walletWitnesses: { witnesses: string } | undefined;
    if (!coldKeyOnly) {
      // Route through resolveSignPrivateKeyBytes so an MPC Google wallet (SPO
      // cold-key import permits WalletType.Google) signs with its cached
      // root-key bytes instead of hitting decrypt(undefined). PRF/password
      // wallets are unaffected (explicit bytes / undefined pass straight through).
      const prfSecret = resolveSignPrivateKeyBytes(
        WalletStore.state.loggedWallet,
        privateKeyBytes ? new Uint8Array(privateKeyBytes) : undefined
      );
      walletWitnesses = await walletBg.signTx(transaction, password, utxos, addresses, prfSecret);
    }

    // Step 2: Decrypt cold key from wallet DB and sign with it
    const { getDb } = await import('@/db/wallet-db');
    const db = await getDb(walletBg.id);
    const configTable = db.table('config');
    const encryptedColdKeyEntry = await configTable.where({ key: 'spo_encryptedColdKey' }).first();
    const coldKeyEncryptionEntry = await configTable.where({ key: 'spo_coldKeyEncryption' }).first();

    if (!encryptedColdKeyEntry?.value) {
      throw new Error('No cold key configured. Import your cold key first.');
    }

    // Decrypt the cold key based on encryption method
    let coldKeyBytes: Buffer | Uint8Array;
    const coldKeyEncryption = coldKeyEncryptionEntry?.value || 'password';

    if (coldKeyEncryption === 'prf') {
      // PRF wallet: decrypt with PRF-derived key
      const { decryptPrivateKeyWithPrf } = await import('@/shared/utils/webauthn-prf');
      const wallet = walletManager.getWallet();
      if (!wallet?.webAuthnCredentialId) {
        throw new Error('PRF wallet credentials not available');
      }
      coldKeyBytes = await decryptPrivateKeyWithPrf(
        encryptedColdKeyEntry.value,
        wallet.webAuthnCredentialId,
        wallet.id.toString()
      );
    } else {
      // Normal wallet: decrypt with spending password
      const { decryptKeyBlob, SecretPurpose } = await import('@/shared/utils/crypto');
      coldKeyBytes = decryptKeyBlob(encryptedColdKeyEntry.value, password, SecretPurpose.ColdKey);
    }

    // Step 3: Sign the transaction hash with the cold key
    const { ed25519 } = await import('@noble/curves/ed25519');
    const { Serialization } = await import('@cardano-sdk/core');

    // Get the transaction body hash (what we sign). `TransactionBody.hash()` is
    // the SDK's own blake2b-256 tx-body hash (the same value SUBMIT_TX's
    // integrity guard compares) — using it directly here fixes a bug where the
    // previous manual blake2b call fed `toCbor()`'s hex STRING into a library
    // that asserts `instanceof Uint8Array`, throwing before ever signing.
    const txBody = Serialization.TransactionBody.fromCore(transaction.body);
    const txBodyHash = Buffer.from(txBody.hash(), 'hex');

    // Sign with the cold key
    const coldKeySignature = ed25519.sign(txBodyHash, new Uint8Array(coldKeyBytes));
    const coldPubKey = ed25519.getPublicKey(new Uint8Array(coldKeyBytes));

    // Step 4: Build cold key VKeyWitness and merge with wallet witnesses
    const coldPubKeyHex = Array.from(coldPubKey).map(b => b.toString(16).padStart(2, '0')).join('');
    const coldSigHex = Array.from(coldKeySignature).map(b => b.toString(16).padStart(2, '0')).join('');

    sendResponse({
      id: request.id,
      data: {
        witnesses: coldKeyOnly ? undefined : (walletWitnesses.witnesses || walletWitnesses),
        coldKeyWitness: {
          vkey: coldPubKeyHex,
          signature: coldSigHex,
        },
      },
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (error) {
    console.error('Error signing pool operator transaction:', error);
    sendResponse({
      id: request.id,
      data: { error: getErrorMessage(error) },
      target: TARGET,
      sender: SENDER.extension,
    });
  }
});

// SPO Node Monitor — proxy fetch through background (also subject to extension CSP)
app.addToOptions(MessageTypes.SPO_NODE_FETCH, async (request, sendResponse) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const { url, timeout } = request.data;
    // Never logged: the catch below reports errorMessage(error), and fetch
    // failures do not carry the request's headers or body.
    const options = buildNodeRequest(request.data);
    const controller = new AbortController();
    timer = setTimeout(() => controller.abort(), timeout || 10000);
    const response = await fetch(url, { ...options, signal: controller.signal });
    // An authenticated agent can return JSON for 401/403/5xx too. Do not let
    // callers interpret those bodies as successful status or operation data.
    if (!response.ok) throw new Error(`Node request failed (HTTP ${response.status})`);
    const data = await response.json();
    sendResponse({
      id: request.id,
      data: { success: true, status: response.status, body: data },
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (error: unknown) {
    sendResponse({
      id: request.id,
      data: { success: false, error: errorMessage(error) || 'Fetch failed' },
      target: TARGET,
      sender: SENDER.extension,
    });
  } finally {
    clearTimeout(timer);
  }
});

// Submit API (Settings → Advanced). Extension pages only; the logic and its tests
// live in submitApiSettings.ts. A thrown error answers a generic code, never the error text.
function submitApiWallet() {
  const wallet = WalletStore.state.loggedWallet;
  return wallet ? { id: wallet.id, chain: wallet.chain, network: wallet.network } : null;
}

function registerSubmitApiHandler(
  method: MessageTypes,
  run: (wallet: ReturnType<typeof submitApiWallet>, data: Record<string, unknown>) => Promise<unknown>,
  failure: SubmitApiSettingsError,
) {
  app.addToOptions(method, async (request, sendResponse) => {
    if (refuseSettingsWhileLocked(request, sendResponse, failure)) return;
    let data: unknown;
    try {
      data = await run(submitApiWallet(), (request.data ?? {}) as Record<string, unknown>);
    } catch {
      // OX Agent: Sensitive Data Protection prevented - errors answer a generic code, never their text
      data = { success: false, error: failure };
    }
    sendResponse({ id: request.id, data, target: TARGET, sender: SENDER.extension });
  });
}

registerSubmitApiHandler(MessageTypes.SET_SUBMIT_API, saveSubmitApi, 'saveFailed');
registerSubmitApiHandler(MessageTypes.TEST_SUBMIT_API, testSubmitApi, 'testFailed');
registerSubmitApiHandler(MessageTypes.CLEAR_SUBMIT_API, resetSubmitApi, 'saveFailed');

// Bitcoin transaction signing handler (software wallets)
app.addToOptions(MessageTypes.SIGN_BITCOIN_TX, async (request, sendResponse) => {
  try {
    const walletBg = walletManager.getWallet();
    if (walletBg && walletBg.chain === Blockchain.BITCOIN) {
      // Defense-in-depth: MPC wallets are Cardano-only, so chain-gating above
      // already excludes them, but guard the Bitcoin-specific signer explicitly.
      assertMpcActionSupported(WalletStore.state.loggedWallet, 'Bitcoin signing');
      const { psbtHex, password, prfSecret } = request.data;

      // Sign Bitcoin transaction
      const signedTx = await walletBg.signBitcoinTransaction(psbtHex, password, prfSecret);

      sendResponse({
        id: request.id,
        data: { success: true, ...signedTx },
        target: TARGET,
        sender: SENDER.extension,
      });
    } else {
      sendResponse({
        id: request.id,
        data: { error: 'Not a Bitcoin wallet or wallet not available' },
        target: TARGET,
        sender: SENDER.extension,
      });
    }
  } catch (error) {
    console.error('Error signing Bitcoin transaction:', error);
    sendResponse({
      id: request.id,
      data: { error: getErrorMessage(error) },
      target: TARGET,
      sender: SENDER.extension,
    });
  }
});

// Bitcoin hardware wallet signing handler
app.addToOptions(MessageTypes.SIGN_BITCOIN_TX_HARDWARE, async (request, sendResponse) => {
  try {
    const walletBg = walletManager.getWallet();
    if (walletBg && walletBg.chain === Blockchain.BITCOIN) {
      // Sign Bitcoin transaction with hardware wallet
      const result = await walletBg.signBitcoinTransactionWithHardware();

      sendResponse({
        id: request.id,
        data: result,
        target: TARGET,
        sender: SENDER.extension,
      });
    } else {
      sendResponse({
        id: request.id,
        data: { success: false, error: 'Not a Bitcoin wallet or wallet not available' },
        target: TARGET,
        sender: SENDER.extension,
      });
    }
  } catch (error) {
    console.error('Error signing Bitcoin transaction with hardware wallet:', error);
    sendResponse({
      id: request.id,
      data: { success: false, error: getErrorMessage(error) },
      target: TARGET,
      sender: SENDER.extension,
    });
  }
});

// Bitcoin sync handler (manual refresh)
app.addToOptions(MessageTypes.SYNC_BITCOIN, async (request, sendResponse) => {
  try {
    const walletBg = walletManager.getWallet();
    if (!walletBg || walletBg.chain !== Blockchain.BITCOIN) {
      sendResponse({
        id: request.id,
        data: { success: false, error: 'Not a Bitcoin wallet or wallet not available' },
        target: TARGET,
        sender: SENDER.extension,
      });
      return;
    }

    // Route through walletManager so the refresh uses the active sync path: a
    // gero-sync WS resubscribe (applied under tipMutex) when enabled, or the Esplora
    // one-shot fetch only in kill-switch mode. Prevents a manual refresh from racing
    // the WS apply or making a direct 3rd-party call when WS is the source.
    await walletManager.refreshBitcoin();

    sendResponse({
      id: request.id,
      data: { success: true },
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (error) {
    console.error('Error syncing Bitcoin wallet:', error);
    sendResponse({
      id: request.id,
      data: { success: false, error: getErrorMessage(error) },
      target: TARGET,
      sender: SENDER.extension,
    });
  }
});

/**
 * The silent payment recipient a send names (BIP-352 `sp1…` / `tsp1…`), or null for an
 * ordinary address. A silent payment address of another network, or a malformed one, is refused.
 */
function silentPaymentRecipientOf(walletBg: WalletBg, recipientAddress: unknown): SilentPaymentRecipient | null {
  if (typeof recipientAddress !== 'string' || !looksLikeSilentPaymentAddress(recipientAddress)) return null;
  const recipient = decodeSilentPaymentAddress(recipientAddress, walletBg.network);
  if (!recipient) throw new Error('Invalid recipient address');
  return recipient;
}

/**
 * The PSBT for a plain Bitcoin send from the logged wallet: SEND_BITCOIN and
 * BITCOIN_PREPARE_SEND build it the same way. The page names recipient, amount
 * and fee rate only; inputs, change and key paths come from the worker.
 */
async function buildBitcoinSendPsbt(
  walletBg: WalletBg,
  data: { recipientAddress?: unknown; amount?: unknown; feeRate?: unknown },
  silentPayment: SilentPaymentRecipient | null = null,
  payjoin = false,
) {
  const { buildSimpleSendPsbt } = await import('@/chains/bitcoin/bitcoinPsbtBuilder');
  const { amount, feeRate } = data ?? {};
  const named = data?.recipientAddress;
  if (typeof named !== 'string' || !named) throw new Error('Invalid recipient address');
  let recipientAddress = named;
  if (silentPayment) {
    // Coins are chosen for a placeholder of the real output's size; the signer swaps it
    // (silentPaymentPsbt.ts)
    recipientAddress = silentPaymentPlaceholderAddress(silentPayment, walletBg.network);
  }
  if ((typeof amount !== 'number' && typeof amount !== 'string') || !/^\d+$/.test(String(amount))) throw new Error('Invalid amount');
  if (typeof feeRate !== 'number') throw new Error('Invalid fee rate');

  // WalletBg doesn't hold UTXOs directly
  const utxos = WalletStore.state.utxos;
  if (!utxos || utxos.length === 0) {
    throw new Error('No UTXOs available');
  }

  return buildSimpleSendPsbt(
    utxos as IUnifiedUtxo[],
    recipientAddress,
    BigInt(amount),
    // A new address for each send's change, so its payments are not linked by it
    await walletBg.nextBitcoinChange(),
    feeRate,
    walletBg.network,
    // Each input names its key by the wallet's master fingerprint and full path
    {
      xpub: walletBg.publicKey,
      path: bitcoinAccountPath(walletBg.network, walletBg.addressType, walletBg.accountIndex),
      masterFingerprint: walletBg.xfp,
    },
    // Anti-fee-sniping from the chain tip while it is current: a locktime as Bitcoin Core
    // sets, or for Taproot coins sometimes one input's relative lock (BIP-326), never for a
    // Payjoin, whose inputs must all have one sequence
    { tip: bitcoinTipForLocktime(), now: Date.now(), relativeLock: !payjoin },
  );
}

/**
 * The Payjoin endpoint a SEND_BITCOIN request names, read again here (never the page's reading),
 * or null for a plain send: no endpoint, one that does not parse, or a wallet that may not use it.
 */
function payjoinEndpointOf(walletBg: WalletBg, value: unknown): PayjoinEndpoint | null {
  if (typeof value !== 'string' || !value) return null;
  // OX Agent: [javascript-ssrf] the worker contacts only an endpoint parsePayjoinEndpoint accepts (https, public host)
  if (!canPayjoinWallet(walletBg.type)) return null;
  const parsed = parsePayjoinEndpoint(value);
  return parsed.ok ? parsed.endpoint : null;
}

/** The Bitcoin chain tip gero-sync last pushed, for a send's locktime. */
function bitcoinTipForLocktime(): { height: number; time: number } | null {
  const tip = NetworkStore.state.tip;
  return isBitcoinTip(tip) ? { height: tip.height, time: tip.time } : null;
}

async function broadcastBitcoinTx(walletBg: WalletBg, txHex: string): Promise<string> {
  const { BitcoinApi } = await import('@/api/bitcoin-api');
  const bitcoinApi = new BitcoinApi(
    { chain: walletBg.chain, network: walletBg.network },
    walletBg.provider
  );
  const txId = await bitcoinApi.broadcastTransaction(txHex);
  // Every kind of send ends here (Payjoin and speed up too), so none can use a change address twice
  await walletBg.noteBitcoinChange(txHex);
  return txId;
}

async function refreshBitcoinAfterSend(walletBg: WalletBg): Promise<void> {
  await refreshAfterSend({
    pushed: await walletManager.isBitcoinGeroSyncEnabled(),
    ask: () => { if (walletManager.getWallet() === walletBg) webSocketService.checkNow(); },
    poll: () => walletBg.syncBitcoinWalletComplete(),
  });
}

/**
 * Keeps what a broadcast send needs to be sped up later (sendRecords.ts). The payment is out: a
 * failed write only means that this one cannot be.
 */
async function rememberBitcoinSend(walletBg: WalletBg, txHex: string, psbtHex: string, silentPayment: boolean): Promise<void> {
  try {
    await recordSend(walletBg.id, { network: walletBg.network, txHex, psbtHex, silentPayment });
  } catch {
    console.warn('Bitcoin send not recorded: it cannot be sped up');
  }
}

async function broadcastBitcoinSend(walletBg: WalletBg, txHex: string): Promise<string> {
  const txId = await broadcastBitcoinTx(walletBg, txHex);
  // Sent: the page is answered now, the balance catches up on its own
  startAfterSendRefresh(() => refreshBitcoinAfterSend(walletBg));
  return txId;
}

/** The logged Bitcoin hardware wallet, or an answer to the page saying why not. */
function bitcoinHardwareWallet(request: { id?: unknown }, sendResponse: (response: unknown) => void): WalletBg | null {
  const walletBg = walletManager.getWallet();
  // OX Agent: [javascript-authorization-security] only the logged Bitcoin hardware wallet may prepare or submit a hardware send
  if (!walletBg || walletBg.chain !== Blockchain.BITCOIN || !isBitcoinHardwareType(walletBg.type)) {
    sendResponse({
      id: request.id,
      data: { success: false, error: 'Not a Bitcoin hardware wallet or wallet not available' },
      target: TARGET,
      sender: SENDER.extension,
    });
    return null;
  }
  return walletBg;
}

// Bitcoin Send from a hardware wallet, step 1 (bitcoinHardwareSend.ts): the worker
// builds the PSBT and remembers it; the page has the device sign it.
app.addToOptions(MessageTypes.BITCOIN_PREPARE_SEND, async (request, sendResponse) => {
  try {
    const walletBg = bitcoinHardwareWallet(request, sendResponse);
    if (!walletBg) return;
    // OX Agent: [javascript-authorization-security] no hardware signer Gero supports implements
    // BIP-352: a silent payment address is refused before anything is built, never paid as
    // the placeholder output
    if (silentPaymentRecipientOf(walletBg, request.data?.recipientAddress)) {
      sendResponse({ id: request.id, data: { success: false, error: SILENT_PAYMENT_HARDWARE_ERROR }, target: TARGET, sender: SENDER.extension });
      return;
    }
    const unsignedTx = await buildBitcoinSendPsbt(walletBg, request.data);
    rememberPreparedSend(String(walletBg.id), unsignedTx.raw.hex);
    sendResponse({
      id: request.id,
      data: { success: true, psbtHex: unsignedTx.raw.hex, fee: unsignedTx.fee.toString() },
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (error) {
    sendResponse({ id: request.id, data: { success: false, error: getErrorMessage(error) }, target: TARGET, sender: SENDER.extension });
  }
});

// Step 2: broadcast the device-signed PSBT, only if it is the transaction step 1 built.
app.addToOptions(MessageTypes.BITCOIN_SUBMIT_SEND, async (request, sendResponse) => {
  try {
    const walletBg = bitcoinHardwareWallet(request, sendResponse);
    if (!walletBg) return;
    // OX Agent: [javascript-authorization-security] broadcasts only the transaction the worker prepared for this wallet
    const signedTx = takePreparedSend(String(walletBg.id), request.data?.signedPsbt, walletBg.network);
    let txId: string;
    try {
      // A speed up: the original may have confirmed, or been spent from, while the device signed
      if (signedTx.replaces) await assertStillReplaceable(await speedUpContext(walletBg), signedTx.replaces);
      txId = await (signedTx.replaces
        ? broadcastBitcoinTx(walletBg, signedTx.txHex).catch(asSendFailed)
        : broadcastBitcoinTx(walletBg, signedTx.txHex));
    } catch (error) {
      releasePreparedSend(signedTx.psbtHex);
      throw error;
    }
    // Out: used up before the refresh, which neither delays the answer nor turns it into an error
    completePreparedSend(signedTx.psbtHex);
    // No hardware send pays a silent payment address (refused at prepare)
    await rememberBitcoinSend(walletBg, signedTx.txHex, signedTx.psbtHex, false);
    startAfterSendRefresh(() => refreshBitcoinAfterSend(walletBg));
    sendResponse({ id: request.id, data: { success: true, txId }, target: TARGET, sender: SENDER.extension });
  } catch (error) {
    console.error('Error sending Bitcoin transaction:', getErrorMessage(error));
    sendResponse({ id: request.id, data: { success: false, error: getErrorMessage(error) }, target: TARGET, sender: SENDER.extension });
  }
});

// Bitcoin send transaction handler (complete flow: build, sign, broadcast)
app.addToOptions(MessageTypes.SEND_BITCOIN, async (request, sendResponse) => {
  try {
    const walletBg = walletManager.getWallet();
    if (!walletBg || walletBg.chain !== Blockchain.BITCOIN) {
      sendResponse({
        id: request.id,
        data: { success: false, error: 'Not a Bitcoin wallet or wallet not available' },
        target: TARGET,
        sender: SENDER.extension,
      });
      return;
    }

    // Defense-in-depth: MPC wallets are Cardano-only (chain-gated out above);
    // guard the Bitcoin send path explicitly so MPC never hits decrypt(undefined).
    assertMpcActionSupported(WalletStore.state.loggedWallet, 'Bitcoin signing');

    const { password, privateKeyBytes } = request.data;

    // Convert privateKeyBytes array back to Uint8Array if passed (PRF wallets)
    const prfSecret = privateKeyBytes ? new Uint8Array(privateKeyBytes) : undefined;

    // Steps 1-2: build the PSBT from the store's UTxOs (a silent payment address is paid
    // through a placeholder output the signer fills in from the inputs' keys)
    const silentPayment = silentPaymentRecipientOf(walletBg, request.data?.recipientAddress);
    const payjoinEndpoint = silentPayment ? null : payjoinEndpointOf(walletBg, request.data?.payjoin);
    const unsignedTx = await buildBitcoinSendPsbt(walletBg, request.data, silentPayment, payjoinEndpoint !== null);

    // Step 3: Sign PSBT
    const signedTx = await walletBg.signBitcoinTransaction(
      unsignedTx.raw.hex,
      password,
      prfSecret,
      silentPayment ? [silentPayment] : undefined,
    );

    // Payjoin (BIP-78/77) when the payment link named an endpoint: the Original above is
    // what is sent whenever the receiver's proposal cannot be used.
    // Never for a silent payment: its output is derived from the inputs, and a receiver adds some.
    if (payjoinEndpoint) {
      const { getBitcoinNetwork } = await import('@/chains/bitcoin/bitcoinPsbtBuilder');
      const network = getBitcoinNetwork(walletBg.network);
      const result = await sendWithPayjoin({
        endpoint: payjoinEndpoint,
        unsigned: bitcoin.Psbt.fromHex(unsignedTx.raw.hex, { network }),
        signedOriginal: bitcoin.Transaction.fromHex(signedTx.txHex),
        payeeScript: bitcoin.address.toOutputScript(String(request.data.recipientAddress), network),
        feeRate: Number(request.data.feeRate),
        network,
        isOwnScript: (script) => walletBg.isOwnBitcoinScript(script),
        signInputs: (psbt, inputIndices) => walletBg.signBitcoinPayjoinInputs(psbt, inputIndices, password, prfSecret),
        broadcast: (txHex) => broadcastBitcoinTx(walletBg, txHex),
        fetch: (input, init) => fetch(input, init),
      });
      // Messaging from the page has no timeout, so the page waits for the receiver's answer too
      if (result.payjoin === 'fallback') {
        debugLog(`Payjoin not used (${result.reason}); sent the Original`);
        await rememberBitcoinSend(walletBg, result.txHex, unsignedTx.raw.hex, false);
      }
      startAfterSendRefresh(() => refreshBitcoinAfterSend(walletBg));
      sendResponse({
        id: request.id,
        data: { success: true, txId: result.txId, txHex: result.txHex, payjoin: result.payjoin },
        target: TARGET,
        sender: SENDER.extension,
      });
      return;
    }

    // Steps 4-5: broadcast; the wallet refresh then runs without being waited for
    const txId = await broadcastBitcoinSend(walletBg, signedTx.txHex);
    await rememberBitcoinSend(walletBg, signedTx.txHex, unsignedTx.raw.hex, silentPayment !== null);

    sendResponse({
      id: request.id,
      data: { success: true, txId, txHex: signedTx.txHex },
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (error) {
    console.error('Error sending Bitcoin transaction:', error);
    sendResponse({
      id: request.id,
      data: { success: false, error: getErrorMessage(error) },
      target: TARGET,
      sender: SENDER.extension,
    });
  }
});

// ── Speed up (BIP-125): replace one of the wallet's own pending sends at a higher fee ──

/** What bitcoinSpeedUp.ts works from: the logged wallet and its synced state, never the page. */
async function speedUpContext(walletBg: WalletBg): Promise<SpeedUpContext> {
  return {
    walletId: walletBg.id,
    network: walletBg.network,
    firstAddress: walletBg.baseAddress,
    nextChange: await walletBg.nextBitcoinChange(),
    account: {
      xpub: walletBg.publicKey,
      path: bitcoinAccountPath(walletBg.network, walletBg.addressType, walletBg.accountIndex),
      masterFingerprint: walletBg.xfp,
    },
    // Bitcoin records share the store's fields, typed for Cardano
    transactions: (WalletStore.state.transactions ?? []) as unknown as UnifiedTransaction[],
    utxos: (WalletStore.state.utxos ?? []) as IUnifiedUtxo[],
    spendState: async (txid) => {
      const { BitcoinApi } = await import('@/api/bitcoin-api');
      return new BitcoinApi({ chain: walletBg.chain, network: walletBg.network }, walletBg.provider).getSpendState(txid);
    },
  };
}

/** A replacement whose broadcast failed or went unanswered: the page has one fixed text for it. */
function asSendFailed(error: unknown): never {
  console.error('Bitcoin speed up was not accepted:', getErrorMessage(error));
  throw new SpeedUpError('SEND_FAILED');
}

/** Answers with `result`, or with a fixed code: no provider or signer text reaches the page. */
async function answerSpeedUp(
  request: { id?: unknown },
  sendResponse: (response: unknown) => void,
  hardware: boolean | null,
  run: (walletBg: WalletBg) => Promise<unknown>,
): Promise<void> {
  try {
    const walletBg = walletManager.getWallet();
    // OX Agent: [javascript-authorization-security] only the logged Bitcoin wallet, of the kind this message is for
    if (!walletBg || walletBg.chain !== Blockchain.BITCOIN
      || (hardware !== null && isBitcoinHardwareType(walletBg.type) !== hardware)) {
      throw new SpeedUpError('NOT_AVAILABLE');
    }
    sendResponse({ id: request.id, data: { success: true, result: await run(walletBg) }, target: TARGET, sender: SENDER.extension });
  } catch (error) {
    const code = error instanceof SpeedUpError ? error.code : 'FAILED';
    if (!(error instanceof SpeedUpError)) console.error('Bitcoin speed up failed:', getErrorMessage(error));
    sendResponse({ id: request.id, data: { success: false, error: code }, target: TARGET, sender: SENDER.extension });
  }
}

// Without `feeRates`: whether to offer Speed up, from this device alone. With them: the fees.
app.addToOptions(MessageTypes.BITCOIN_SPEED_UP_QUOTE, async (request, sendResponse) => {
  await answerSpeedUp(request, sendResponse, null, async (walletBg) => {
    const { txid, feeRates } = request.data ?? {};
    return feeRates === undefined
      ? { available: await canSpeedUp(await speedUpContext(walletBg), txid) }
      : quoteSpeedUp(await speedUpContext(walletBg), txid, feeRates);
  });
});

app.addToOptions(MessageTypes.BITCOIN_SPEED_UP, async (request, sendResponse) => {
  const { password, privateKeyBytes } = request.data ?? {};
  const prfSecret = Array.isArray(privateKeyBytes) ? new Uint8Array(privateKeyBytes) : undefined;
  await answerSpeedUp(request, sendResponse, false, async (walletBg) => {
    assertMpcActionSupported(WalletStore.state.loggedWallet, 'Bitcoin signing');
    const replacement = await prepareSpeedUp(await speedUpContext(walletBg), request.data);
    let signed: { txHex: string; txId: string };
    try {
      // A silent payment's output is already the real one: same inputs, same output
      signed = await walletBg.signBitcoinTransaction(replacement.psbtHex, typeof password === 'string' ? password : undefined, prfSecret);
    } catch {
      throw new SpeedUpError('SIGNING_FAILED');
    }
    const txId = await broadcastBitcoinSend(walletBg, signed.txHex).catch(asSendFailed);
    await rememberBitcoinSend(walletBg, signed.txHex, replacement.psbtHex, replacement.silentPayment);
    return { txId };
  });
  prfSecret?.fill(0);
});

// The device signs in the page; BITCOIN_SUBMIT_SEND then broadcasts only this transaction.
app.addToOptions(MessageTypes.BITCOIN_PREPARE_SPEED_UP, async (request, sendResponse) => {
  await answerSpeedUp(request, sendResponse, true, async (walletBg) => {
    const { txid, psbtHex, fee } = await prepareSpeedUp(await speedUpContext(walletBg), request.data);
    rememberPreparedSend(String(walletBg.id), psbtHex, Date.now(), txid);
    return { psbtHex, fee };
  });
});

// Solana send (chrome/solanaSend.ts): the page names recipient, amount and fee level only.
app.addToOptions(MessageTypes.SOLANA_SEND_QUOTE, async (request, sendResponse) => {
  try {
    const result = await quoteSolanaSend(walletManager.getWallet());
    sendResponse({ id: request.id, data: { success: true, result }, target: TARGET, sender: SENDER.extension });
  } catch (error) {
    sendResponse({ id: request.id, data: { success: false, error: solanaSendErrorCode(error) }, target: TARGET, sender: SENDER.extension });
  }
});

app.addToOptions(MessageTypes.SEND_SOLANA, async (request, sendResponse) => {
  try {
    assertMpcActionSupported(WalletStore.state.loggedWallet, 'Solana signing');
    const result = await sendSolana(walletManager.getWallet(), request.data ?? {});
    sendResponse({ id: request.id, data: { success: true, result }, target: TARGET, sender: SENDER.extension });
  } catch (error) {
    console.error('Solana send failed:', solanaSendErrorCode(error));
    sendResponse({ id: request.id, data: { success: false, error: solanaSendErrorCode(error) }, target: TARGET, sender: SENDER.extension });
  }
});

// SPL token send (chrome/solanaTokenSend.ts): the page names the mint, recipient, raw amount and
// fee level; the worker picks the source, reads the chain, builds and simulates the transfer.
app.addToOptions(MessageTypes.SOLANA_TOKEN_SEND_QUOTE, async (request, sendResponse) => {
  try {
    if (refuseSettingsWhileLocked(request, sendResponse)) return;
    const result = await quoteSolanaTokenSend(walletManager.getWallet(), request.data ?? {});
    sendResponse({ id: request.id, data: { success: true, result }, target: TARGET, sender: SENDER.extension });
  } catch (error) {
    sendResponse({ id: request.id, data: { success: false, error: solanaSendErrorCode(error) }, target: TARGET, sender: SENDER.extension });
  }
});

app.addToOptions(MessageTypes.SEND_SOLANA_TOKEN, async (request, sendResponse) => {
  try {
    if (refuseSettingsWhileLocked(request, sendResponse)) return;
    assertMpcActionSupported(WalletStore.state.loggedWallet, 'Solana signing');
    const result = await sendSolanaToken(walletManager.getWallet(), request.data ?? {});
    sendResponse({ id: request.id, data: { success: true, result }, target: TARGET, sender: SENDER.extension });
  } catch (error) {
    console.error('Solana token send failed:', solanaSendErrorCode(error));
    sendResponse({ id: request.id, data: { success: false, error: solanaSendErrorCode(error) }, target: TARGET, sender: SENDER.extension });
  }
});

// Hardware Solana send (chrome/solanaSend.ts): the worker builds the message, the page has the
// device sign it, and the worker checks that signature over its own message before submitting.
app.addToOptions(MessageTypes.PREPARE_SOLANA_SEND, async (request, sendResponse) => {
  try {
    if (refuseSettingsWhileLocked(request, sendResponse)) return;
    if (!isSolanaHardware(WalletStore.state.loggedWallet?.type)) throw new SolanaSendError('NOT_SOLANA');
    // With a mint it is a token transfer (solanaTokenSend.ts), else a SOL transfer.
    const data = request.data ?? {};
    const result = data.mint !== undefined
      ? await prepareSolanaHardwareTokenSend(walletManager.getWallet(), data)
      : await prepareSolanaHardwareSend(walletManager.getWallet(), data);
    sendResponse({ id: request.id, data: { success: true, result }, target: TARGET, sender: SENDER.extension });
  } catch (error) {
    sendResponse({ id: request.id, data: { success: false, error: solanaSendErrorCode(error) }, target: TARGET, sender: SENDER.extension });
  }
});

app.addToOptions(MessageTypes.SUBMIT_SOLANA_SEND, async (request, sendResponse) => {
  try {
    if (refuseSettingsWhileLocked(request, sendResponse)) return;
    if (!isSolanaHardware(WalletStore.state.loggedWallet?.type)) throw new SolanaSendError('NOT_SOLANA');
    const result = await submitSolanaHardwareSend(walletManager.getWallet(), request.data ?? {});
    sendResponse({ id: request.id, data: { success: true, result }, target: TARGET, sender: SENDER.extension });
  } catch (error) {
    console.error('Solana hardware send failed:', solanaSendErrorCode(error));
    sendResponse({ id: request.id, data: { success: false, error: solanaSendErrorCode(error) }, target: TARGET, sender: SENDER.extension });
  }
});

// Solana native staking (chrome/solanaStake.ts): the page names the action, the validator or
// stake account, an amount (Stake) and a fee level; the worker reads, builds and simulates.
app.addToOptions(MessageTypes.SOLANA_STAKE_QUOTE, async (request, sendResponse) => {
  try {
    if (refuseSettingsWhileLocked(request, sendResponse)) return;
    const result = await quoteSolanaStake(walletManager.getWallet(), request.data ?? {});
    sendResponse({ id: request.id, data: { success: true, result }, target: TARGET, sender: SENDER.extension });
  } catch (error) {
    sendResponse({ id: request.id, data: { success: false, error: solanaSendErrorCode(error) }, target: TARGET, sender: SENDER.extension });
  }
});

app.addToOptions(MessageTypes.SOLANA_STAKE, async (request, sendResponse) => {
  try {
    if (refuseSettingsWhileLocked(request, sendResponse)) return;
    assertMpcActionSupported(WalletStore.state.loggedWallet, 'Solana signing');
    const result = await sendSolanaStake(walletManager.getWallet(), request.data ?? {});
    sendResponse({ id: request.id, data: { success: true, result }, target: TARGET, sender: SENDER.extension });
  } catch (error) {
    console.error('Solana staking failed:', solanaSendErrorCode(error));
    sendResponse({ id: request.id, data: { success: false, error: solanaSendErrorCode(error) }, target: TARGET, sender: SENDER.extension });
  }
});

app.addToOptions(MessageTypes.PREPARE_SOLANA_STAKE, async (request, sendResponse) => {
  try {
    if (refuseSettingsWhileLocked(request, sendResponse)) return;
    if (!isSolanaHardware(WalletStore.state.loggedWallet?.type)) throw new SolanaSendError('NOT_SOLANA');
    const result = await prepareSolanaHardwareStake(walletManager.getWallet(), request.data ?? {});
    sendResponse({ id: request.id, data: { success: true, result }, target: TARGET, sender: SENDER.extension });
  } catch (error) {
    sendResponse({ id: request.id, data: { success: false, error: solanaSendErrorCode(error) }, target: TARGET, sender: SENDER.extension });
  }
});

// ═════════════════════════════════════════════════════════════════════════
// Solana dApp connection, phase 1 (Wallet Standard: connect and signMessage; the page side
// is injectSolana.ts). Behind the `isSolanaEnabled` flag: with it off the page registers
// nothing and every method here refuses. Prompts park in the side panel as Midnight's do
// (parkMidnightRequest). Connections live in the Solana account's own `connected_dapps`.
// ═════════════════════════════════════════════════════════════════════════

async function isSolanaDappEnabled(): Promise<boolean> {
  try {
    return (await readFeatureFlagMirror())['isSolanaEnabled'] === true;
  } catch {
    return false;
  }
}

/** The logged, unlocked Solana wallet, or the error a dApp gets instead. */
function solanaDappWallet(): { wallet: NonNullable<ReturnType<typeof walletManager.getWallet>> } | { error: SolanaDappErrorShape } {
  const wallet = walletManager.getWallet();
  if (!wallet || wallet.chain !== Blockchain.SOLANA) {
    return { error: solanaDappError(SolanaDappErrorCode.Unauthorized, 'No Solana wallet is active in Gero') };
  }
  if (walletStore.isLocked) return { error: solanaDappError(SolanaDappErrorCode.Unauthorized, 'Gero is locked') };
  return { wallet };
}

const SOLANA_NOT_AVAILABLE = solanaDappError(SolanaDappErrorCode.Unauthorized, 'Solana is not available in Gero');
const SOLANA_USER_REJECTED = solanaDappError(SolanaDappErrorCode.UserRejected, 'User rejected the request.');

/** The parked Solana prompts (connect, signMessage) a tab's navigation settles. */
const PARKED_SOLANA_METHODS: ReadonlySet<string> = new Set([SOLANA_METHOD.connect, SOLANA_METHOD.signMessage, SOLANA_METHOD.signTransaction, SOLANA_METHOD.signIn]);

/** One parked connect prompt per tab and site; a dApp's repeated connect() joins it. */
const parkedSolanaConnects = new ParkedConnects<ReplyOpts>();

// A new top document is not the page that asked: its parked prompts end unanswered, and a
// connect approved there would connect a site no longer on screen (as for Midnight).
function settleSolanaPromptsOnNavigation(details: { tabId: number; frameId: number; documentLifecycle?: string }): void {
  if (!isNewTopDocument(details)) return;
  parkedSolanaConnects.forgetTab(details.tabId);
  const taken = takeParkedRequests(pendingDAppRequests, details.tabId, PARKED_SOLANA_METHODS);
  if (!taken.length) return;
  const encoded = encodeSolanaPanelError(SolanaDappErrorCode.Unauthorized, 'The page left before the request was answered');
  taken.forEach((entry) => entry.resolve({ error: encoded }));
  syncDappRequestBadge();
}
chrome.webNavigation?.onCommitted?.addListener(settleSolanaPromptsOnNavigation);

app.add(SOLANA_METHOD.available, (request, sendResponse) => {
  void isSolanaDappEnabled().then((enabled) => {
    sendResponse({ id: request.id, data: enabled, target: TARGET, sender: SENDER.extension });
  });
  return true;
});

/**
 * Wallet Standard `standard:connect`. An already connected site gets the account at once; a
 * `silent` call never prompts. Otherwise the side panel asks, with the account picker; the
 * account the user picks is switched to (connectApproved) and is the one returned.
 */
app.add(SOLANA_METHOD.connect, (request, sendResponse) => {
  const { id, origin, send, data } = request;
  const reply = (opts: ReplyOpts) => sendResponse({ id, ...opts, target: TARGET, sender: SENDER.extension });
  void (async (): Promise<ReplyOpts> => {
    if (!(await isSolanaDappEnabled())) return { error: SOLANA_NOT_AVAILABLE };
    // A worker that just started has not logged its wallet back in: that is not "no Solana wallet".
    const starting = workerStart.pending(() => !!walletManager.getWallet());
    if (starting) await starting;
    const active = solanaDappWallet();
    if ('error' in active) return { error: active.error };
    const { wallet } = active;
    if (WalletStore.isWhitelisted(origin)) {
      return { data: { address: wallet.publicKey, chain: solanaChainId(wallet.network) } };
    }
    if ((data as { silent?: unknown } | undefined)?.silent === true) {
      return { error: solanaDappError(SolanaDappErrorCode.Unauthorized, 'This site is not connected') };
    }
    const tabId = send.tab?.id;
    if (typeof tabId !== 'number') return { error: solanaDappError(SolanaDappErrorCode.Internal, 'No tab context for this request') };
    const payload = promptSite(origin, send);
    return parkedSolanaConnects.join(tabId, origin, () => parkMidnightRequest(SOLANA_METHOD.connect, payload, tabId)
      .then(async (response: BackgroundResponse): Promise<ReplyOpts> => {
        const approval = readConnectApproval(response);
        if (!approval) return { error: SOLANA_USER_REJECTED };
        if (!(await connectApproved(approval, wallet.id, origin))) {
          return { error: solanaDappError(SolanaDappErrorCode.Internal, 'Could not switch to the chosen account') };
        }
        // The picked account, which connectApproved has made the logged one.
        const now = walletManager.getWallet();
        if (!now || now.chain !== Blockchain.SOLANA) {
          return { error: solanaDappError(SolanaDappErrorCode.Internal, 'The chosen account is not a Solana account') };
        }
        return { data: { address: now.publicKey, chain: solanaChainId(now.network) } };
      })
      .catch((err): ReplyOpts => ({
        error: parseSolanaPanelError(err, solanaDappError(SolanaDappErrorCode.Internal, 'Failed to complete the connection request')),
      })));
  })().then(reply, () => reply({ error: solanaDappError(SolanaDappErrorCode.Internal, 'Failed to complete the connection request') }));
  return true;
});

function solanaMessageRefusalText(refusal: SolanaSignMessageRefusal): string {
  switch (refusal) {
    case 'EMPTY': return 'The message is empty';
    case 'TOO_LARGE': return 'The message is too large';
    case 'LOOKS_LIKE_TRANSACTION': return 'This is a transaction, not a message: Gero will not sign it through signMessage';
  }
}

/**
 * Wallet Standard `solana:signMessage`, for a connected site and the connected account only.
 * Bytes that parse as a transaction are refused before any prompt (a signature over them would
 * sign that transaction). The panel's signature is checked against the account's key and the
 * exact bytes before the dApp gets it, and only while the same account is still logged.
 */
app.add(SOLANA_METHOD.signMessage, (request, sendResponse) => {
  const { id, origin, send, data } = request;
  const reply = (opts: ReplyOpts) => sendResponse({ id, ...opts, target: TARGET, sender: SENDER.extension });
  void (async (): Promise<ReplyOpts> => {
    if (!(await isSolanaDappEnabled())) return { error: SOLANA_NOT_AVAILABLE };
    if (!WalletStore.isWhitelisted(origin)) {
      return { error: solanaDappError(SolanaDappErrorCode.Unauthorized, 'This site is not connected') };
    }
    const active = solanaDappWallet();
    if ('error' in active) return { error: active.error };
    const { wallet } = active;
    const { address, message } = (data ?? {}) as { address?: unknown; message?: unknown };
    if (address !== wallet.publicKey) {
      return { error: solanaDappError(SolanaDappErrorCode.Unauthorized, 'That account is not connected') };
    }
    const bytes = bytesFromWire(message, SOLANA_SIGN_MESSAGE_MAX_BYTES + 1);
    if (!bytes) return { error: solanaDappError(SolanaDappErrorCode.InvalidParams, 'message must be bytes') };
    const refusal = solanaSignMessageRefusal(bytes);
    if (refusal) return { error: solanaDappError(SolanaDappErrorCode.InvalidParams, solanaMessageRefusalText(refusal)) };
    const tabId = send.tab?.id;
    if (typeof tabId !== 'number') return { error: solanaDappError(SolanaDappErrorCode.Internal, 'No tab context for this request') };

    const payload = { ...promptSite(origin, send), address: wallet.publicKey, solanaMessage: Array.from(bytes) };
    try {
      const response = await parkMidnightRequest(SOLANA_METHOD.signMessage, payload, tabId);
      const signature = bytesFromWire((response as { data?: unknown } | undefined)?.data, 64);
      const still = walletManager.getWallet();
      if (!still || still.id !== wallet.id || !WalletStore.isWhitelisted(origin)) {
        return { error: solanaDappError(SolanaDappErrorCode.Unauthorized, 'The wallet changed before the message was signed') };
      }
      if (!signature || !verifySolanaSignature(signature, bytes, base58Decode(wallet.publicKey))) {
        return { error: solanaDappError(SolanaDappErrorCode.Internal, 'Failed to sign the message') };
      }
      return { data: { signature: Array.from(signature) } };
    } catch (err) {
      return { error: parseSolanaPanelError(err, solanaDappError(SolanaDappErrorCode.Internal, 'Failed to sign the message')) };
    }
  })().then(reply, () => reply({ error: solanaDappError(SolanaDappErrorCode.Internal, 'Failed to sign the message') }));
  return true;
});

function solanaSignInRefusalText(reason: SolanaSignInRefusal): string {
  switch (reason) {
    case 'DOMAIN_MISMATCH': return 'The sign-in is for another site';
    case 'ADDRESS_MISMATCH': return 'The sign-in is for another account';
    case 'CHAIN_MISMATCH': return 'The sign-in is for another network';
    case 'EXPIRED': return 'The sign-in request has expired';
    case 'NOT_YET_VALID': return 'The sign-in request is not valid yet';
    case 'INVALID': return 'The sign-in request is malformed';
  }
}

/**
 * Wallet Standard `solana:signIn` (Sign in with Solana). The worker checks the dApp's fields
 * (solanaSignIn.ts: the domain is this site, the address this account, the chain this network,
 * no field forges a line, not expired) and builds the message text itself; the side panel shows
 * it and signs it as a message (SIGN_SOLANA_MESSAGE re-checks the bytes). The signature is
 * checked against the account before the dApp gets it, and approving connects a site that was
 * not connected yet, as standard:connect would (the logged account).
 */
app.add(SOLANA_METHOD.signIn, (request, sendResponse) => {
  const { id, origin, send, data } = request;
  const reply = (opts: ReplyOpts) => sendResponse({ id, ...opts, target: TARGET, sender: SENDER.extension });
  void (async (): Promise<ReplyOpts> => {
    if (!(await isSolanaDappEnabled())) return { error: SOLANA_NOT_AVAILABLE };
    const active = solanaDappWallet();
    if ('error' in active) return { error: active.error };
    const { wallet } = active;
    let originHost = '';
    try {
      originHost = new URL(origin).host;
    } catch { /* below */ }
    if (!originHost) return { error: solanaDappError(SolanaDappErrorCode.InvalidParams, 'No site to sign in to') };
    const chain = solanaChainId(wallet.network);
    const check = checkSolanaSignIn((data as { input?: unknown } | undefined)?.input, { originHost, address: wallet.publicKey, chain });
    if ('reason' in check) return { error: solanaDappError(SolanaDappErrorCode.InvalidParams, solanaSignInRefusalText(check.reason)) };
    const bytes = new TextEncoder().encode(solanaSignInMessageText(check.fields));
    if (solanaSignMessageRefusal(bytes)) return { error: solanaDappError(SolanaDappErrorCode.InvalidParams, 'The sign-in request is too large') };
    const tabId = send.tab?.id;
    if (typeof tabId !== 'number') return { error: solanaDappError(SolanaDappErrorCode.Internal, 'No tab context for this request') };

    const connected = WalletStore.isWhitelisted(origin);
    const payload = {
      ...promptSite(origin, send), address: wallet.publicKey, solanaMessage: Array.from(bytes), signIn: check.fields, connects: !connected,
    };
    try {
      const response = await parkMidnightRequest(SOLANA_METHOD.signIn, payload, tabId);
      const signature = bytesFromWire((response as { data?: unknown } | undefined)?.data, 64);
      const still = walletManager.getWallet();
      if (!still || still.id !== wallet.id) {
        return { error: solanaDappError(SolanaDappErrorCode.Unauthorized, 'The wallet changed before signing in') };
      }
      if (!signature || !verifySolanaSignature(signature, bytes, base58Decode(wallet.publicKey))) {
        return { error: solanaDappError(SolanaDappErrorCode.Internal, 'Failed to sign in') };
      }
      // The prompt may have waited past the request's window: the dApp would reject it anyway.
      const lateRefusal = solanaSignInTimeRefusal(check.fields);
      if (lateRefusal) return { error: solanaDappError(SolanaDappErrorCode.InvalidParams, solanaSignInRefusalText(lateRefusal)) };
      // Read again: the site may have been connected while the prompt was open.
      // The logged account (an empty approval names no other one).
      if (!WalletStore.isWhitelisted(origin) && !(await connectApproved({}, wallet.id, origin))) {
        return { error: solanaDappError(SolanaDappErrorCode.Internal, 'Failed to connect the site') };
      }
      return { data: { address: wallet.publicKey, chain, signedMessage: Array.from(bytes), signature: Array.from(signature) } };
    } catch (err) {
      return { error: parseSolanaPanelError(err, solanaDappError(SolanaDappErrorCode.Internal, 'Failed to sign in')) };
    }
  })().then(reply, () => reply({ error: solanaDappError(SolanaDappErrorCode.Internal, 'Failed to sign in') }));
  return true;
});

/** The side panel signs an approved `solana:signMessage` (password or PassKey); checked again here. */
app.addToOptions(MessageTypes.SIGN_SOLANA_MESSAGE, async (request, sendResponse) => {
  if (refuseSettingsWhileLocked(request, sendResponse)) return;
  const fail = (error: string) => sendResponse({ id: request.id, data: { success: false, error }, target: TARGET, sender: SENDER.extension });
  const wallet = walletManager.getWallet();
  if (!wallet || wallet.chain !== Blockchain.SOLANA) return fail('No Solana wallet is active');
  const { message, password, prfSecret } = (request.data ?? {}) as { message?: unknown; password?: unknown; prfSecret?: unknown };
  const bytes = bytesFromWire(message, SOLANA_SIGN_MESSAGE_MAX_BYTES);
  if (!bytes || solanaSignMessageRefusal(bytes)) return fail('This message cannot be signed');
  if (password !== undefined && typeof password !== 'string') return fail('Invalid request');
  const prf = prfSecret === undefined ? undefined : bytesFromWire(prfSecret, 1024);
  if (prf === null) return fail('Invalid request');
  try {
    const signature = await wallet.signSolanaMessage(bytes, password as string | undefined, prf);
    sendResponse({ id: request.id, data: { success: true, signature: Array.from(signature) }, target: TARGET, sender: SENDER.extension });
  } catch (error) {
    // The panel shows its own text; a wrong password reads as such there.
    debugLog('Solana message signing failed:', errorMessage(error));
    fail(errorMessage(error) ?? 'Signing failed');
  } finally {
    prf?.fill(0);
  }
});

/**
 * Wallet Standard `solana:signTransaction` and `solana:signAndSendTransaction`, for a connected
 * site and the connected account only. The worker decodes the dApp's transaction, simulates it
 * through Nexus and parks a side-panel prompt with the preview (solanaDappTx.ts). It changes
 * nothing in the transaction. The panel's signature is accepted only if it changed nothing but
 * the wallet's own slot; then the dApp gets the signed transaction, or Gero submits it.
 */
function handleSolanaTransactionRequest(
  request: Parameters<Parameters<typeof app.add>[1]>[0],
  sendResponse: (r: unknown) => void,
  mode: 'sign' | 'signAndSend',
): true {
  const { id, origin, send, data } = request;
  const reply = (opts: ReplyOpts) => sendResponse({ id, ...opts, target: TARGET, sender: SENDER.extension });
  const failed = mode === 'sign' ? 'Failed to sign the transaction' : 'Failed to send the transaction';
  void (async (): Promise<ReplyOpts> => {
    if (!(await isSolanaDappEnabled())) return { error: SOLANA_NOT_AVAILABLE };
    if (!WalletStore.isWhitelisted(origin)) {
      return { error: solanaDappError(SolanaDappErrorCode.Unauthorized, 'This site is not connected') };
    }
    const active = solanaDappWallet();
    if ('error' in active) return { error: active.error };
    const { wallet } = active;
    const { address, transaction, chain } = (data ?? {}) as { address?: unknown; transaction?: unknown; chain?: unknown };
    if (address !== wallet.publicKey) {
      return { error: solanaDappError(SolanaDappErrorCode.Unauthorized, 'That account is not connected') };
    }
    if (chain !== undefined && chain !== solanaChainId(wallet.network)) {
      return { error: solanaDappError(SolanaDappErrorCode.InvalidParams, `The wallet is on ${solanaChainId(wallet.network)}`) };
    }
    const bytes = bytesFromWire(transaction, SOLANA_MAX_TRANSACTION_BYTES);
    if (!bytes) return { error: solanaDappError(SolanaDappErrorCode.InvalidParams, 'transaction must be the serialized transaction bytes') };
    const tabId = send.tab?.id;
    if (typeof tabId !== 'number') return { error: solanaDappError(SolanaDappErrorCode.Internal, 'No tab context for this request') };

    const api = new SolanaApi(wallet.network);
    let prepared: PreparedSolanaTx;
    try {
      prepared = await prepareSolanaDappTransaction(bytes, wallet.publicKey, api);
    } catch (e) {
      if (e instanceof SolanaDappTxError && e.reason !== 'LOOKUP_UNAVAILABLE') {
        return { error: solanaDappError(SolanaDappErrorCode.InvalidParams, e.message) };
      }
      return { error: solanaDappError(SolanaDappErrorCode.Internal, 'Gero could not read this transaction. Try again.') };
    }

    grantSolanaTxAllowance(wallet.id, prepared.messageKey);
    const payload = { ...promptSite(origin, send), mode, address: wallet.publicKey, transaction: Array.from(bytes), preview: prepared.preview };
    try {
      const response = await parkMidnightRequest(SOLANA_METHOD.signTransaction, payload, tabId);
      const signed = bytesFromWire((response as { data?: unknown } | undefined)?.data, SOLANA_MAX_TRANSACTION_BYTES);
      const still = walletManager.getWallet();
      if (!still || still.id !== wallet.id || !WalletStore.isWhitelisted(origin)) {
        return { error: solanaDappError(SolanaDappErrorCode.Unauthorized, 'The wallet changed before the transaction was signed') };
      }
      if (!signed || !isSignedByWalletOnly(prepared, signed, wallet.publicKey)) {
        return { error: solanaDappError(SolanaDappErrorCode.Internal, failed) };
      }
      if (mode === 'sign') return { data: { signedTransaction: Array.from(signed) } };
      try {
        await submitSolanaDappTransaction(api, signed);
      } catch (e) {
        debugLog('Solana dApp transaction submit failed:', errorMessage(e));
        // Nexus answered (a preflight refusal): nothing was sent. No answer (a timeout, the
        // network): it may have landed, so the site must not simply resend it.
        const refused = !!(e as { response?: unknown } | null)?.response;
        return {
          error: solanaDappError(SolanaDappErrorCode.Internal, refused
            ? 'The network refused the transaction. Nothing was sent.'
            : 'Gero could not confirm the transaction was sent. Check the account’s activity before sending it again.'),
        };
      }
      // A transaction's id is its first signature.
      return { data: { signature: Array.from(decodeSolanaTransaction(signed).signatures[0]) } };
    } catch (err) {
      return { error: parseSolanaPanelError(err, solanaDappError(SolanaDappErrorCode.Internal, failed)) };
    } finally {
      releaseSolanaTxAllowance(wallet.id, prepared.messageKey);
    }
  })().then(reply, () => reply({ error: solanaDappError(SolanaDappErrorCode.Internal, failed) }));
  return true;
}

/** Submits through Nexus (with preflight: a transaction that would fail is refused, not sent). */
async function submitSolanaDappTransaction(api: SolanaApi, signed: Uint8Array): Promise<string> {
  return api.submit(bytesToBase64(signed));
}

/** SIGN_SOLANA_TRANSACTION's answer when no preview prompt holds the message: the panel says it expired. */
const SOLANA_TX_EXPIRED_CODE = 'SOLANA_TX_EXPIRED';

app.add(SOLANA_METHOD.signTransaction, (request, sendResponse) => {
  return handleSolanaTransactionRequest(request, sendResponse, 'sign');
});

app.add(SOLANA_METHOD.signAndSendTransaction, (request, sendResponse) => {
  return handleSolanaTransactionRequest(request, sendResponse, 'signAndSend');
});

/**
 * The side panel signs an approved dApp transaction (password or PassKey). Only a message whose
 * preview prompt is open is signed (the allowance the transaction handler granted); a wrong
 * password can be retried while the prompt stays open.
 */
app.addToOptions(MessageTypes.SIGN_SOLANA_TRANSACTION, async (request, sendResponse) => {
  if (refuseSettingsWhileLocked(request, sendResponse)) return;
  const fail = (error: string) => sendResponse({ id: request.id, data: { success: false, error }, target: TARGET, sender: SENDER.extension });
  const wallet = walletManager.getWallet();
  if (!wallet || wallet.chain !== Blockchain.SOLANA) return fail('No Solana wallet is active');
  const { transaction, password, prfSecret } = (request.data ?? {}) as { transaction?: unknown; password?: unknown; prfSecret?: unknown };
  const bytes = bytesFromWire(transaction, SOLANA_MAX_TRANSACTION_BYTES);
  if (!bytes) return fail('Invalid request');
  if (password !== undefined && typeof password !== 'string') return fail('Invalid request');
  const prf = prfSecret === undefined ? undefined : bytesFromWire(prfSecret, 1024);
  if (prf === null) return fail('Invalid request');
  try {
    const tx = decodeSolanaTransaction(bytes);
    const signerIndex = tx.message.staticKeys.indexOf(wallet.publicKey);
    if (signerIndex < 0 || signerIndex >= tx.message.numRequiredSignatures) return fail('Invalid request');
    // Checked before the password is used: nothing is decrypted for a message nobody previewed.
    if (!hasSolanaTxAllowance(wallet.id, solanaMessageKey(tx.messageBytes))) return fail(SOLANA_TX_EXPIRED_CODE);
    const signature = await wallet.signSolanaDappTransaction(tx.messageBytes, password as string | undefined, prf);
    const signed = withSolanaSignature(bytes, tx, signerIndex, signature);
    sendResponse({ id: request.id, data: { success: true, signedTransaction: Array.from(signed) }, target: TARGET, sender: SENDER.extension });
  } catch (error) {
    debugLog('Solana dApp transaction signing failed:', errorMessage(error));
    fail(errorMessage(error) ?? 'Signing failed');
  } finally {
    prf?.fill(0);
  }
});

app.addToOptions(MessageTypes.SUBMIT_TX, async (request, sendResponse) => {
  try {
    const walletBg = walletManager.getWallet();
    if (walletBg) {
      // Handle different transaction input formats
      let txCbor: string;
      if (request.data.txCbor && request.data.witnessHex) {
        const serializableTx: Serialization.Transaction = Serialization.Transaction.fromCbor(HexBlob(request.data.txCbor));
        // Integrity guard: capture the tx body hash BEFORE merging the external
        // witness set. Merging a VKey witness set must never alter body bytes;
        // this defends the cross-device signing path (and any external cosigner)
        // against a swapped body sneaking in with the returned witnesses.
        const bodyHashBefore = serializableTx.body().hash();
        const existingWitness = serializableTx.witnessSet();
        const existingWitnessCore = existingWitness.toCore();
        const newWitnesses: Cardano.Witness = Serialization.TransactionWitnessSet.fromCbor(request.data.witnessHex).toCore();

        // Merge existing signatures with new signatures
        const mergedSignatures = new Map([
          ...(existingWitnessCore.signatures?.entries() || []),
          ...newWitnesses.signatures.entries()
        ]);

        existingWitness.setVkeys(
          Serialization.CborSet.fromCore(
            [...mergedSignatures.entries()],
            Serialization.VkeyWitness.fromCore,
          ),
        );
        serializableTx.setWitnessSet(existingWitness);
        // Re-check the body hash after applying witnesses. If it changed, the
        // merge touched body bytes: refuse to submit rather than sign something
        // the user never confirmed.
        const bodyHashAfter = serializableTx.body().hash();
        if (bodyHashBefore !== bodyHashAfter) {
          throw new Error('Transaction body changed while applying witness set; refusing to submit');
        }
        txCbor = serializableTx.toCbor();
      } else if (request.data.txCbor) {
        // CBOR hex string format (already signed)
        txCbor = request.data.txCbor;
      } else if (request.data.tx) {
        // Legacy Transaction object or Cardano.Tx object
        txCbor = request.data.tx;
      } else {
        throw new Error('No transaction data provided (neither tx nor txCbor)');
      }

      const txId = await walletBg.submitTx(
        txCbor,
        request.data.utxos || []
      );

      sendResponse({
        id: request.id,
        data: { txId: txId },
        target: TARGET,
        sender: SENDER.extension,
      });
    } else {
      sendResponse({
        id: request.id,
        data: { error: 'Wallet instance not available' },
        target: TARGET,
        sender: SENDER.extension,
      });
    }
  } catch (error) {
    console.error('Error submitting transaction:', error);
    sendResponse({
      id: request.id,
      data: { error: getErrorMessage(error) },
      target: TARGET,
      sender: SENDER.extension,
    });
  }
});

app.addToOptions(MessageTypes.RESTORE, async (request, sendResponse) => {
  try {
    const currentWallet = await walletManager.restore(request.data.wallet);
    if (currentWallet) {
      sendResponse({
        id: request.id,
        data: { success: true },
        target: TARGET,
        sender: SENDER.extension,
      });
    } else {
      sendResponse({
        id: request.id,
        data: { success: false },
        target: TARGET,
        sender: SENDER.extension,
      })
    }
  } catch (err) {
    console.log('login error', err)
    sendResponse({
      id: request.id,
      data: { success: false },
      target: TARGET,
      sender: SENDER.extension,
      error: err,
    })
  }
});

/**
 * Logs a wallet in, then starts what follows every login: the push-notification
 * link and WalletConnect. The wallet list, the account switcher and a dApp
 * connect that picked another account (connectApproved) all log in here.
 */
/**
 * Whether a LOGIN must leave `requested` locked (see `mustLockAfterLogin`): a
 * locked or logged-out session is never unlocked by a LOGIN alone. The previous
 * state is read before anything awaits. If the target's lock settings cannot be
 * read, a locked or logged-out session stays locked.
 */
async function loginRequiresUnlock(requested: { id?: unknown } | null | undefined): Promise<boolean> {
  const priorLoggedIn = !!walletStore.loggedWallet;
  const priorLocked = walletStore.isLocked;
  try {
    const { getAllWallets } = await import('@/db/gero-db');
    const wallets = await getAllWallets();
    const record = typeof requested?.id === 'number' ? wallets[requested.id] : undefined;
    if (!record) return !priorLoggedIn || priorLocked;
    const group = secretsWallet(record, wallets);
    const { getDb } = await import('@/db/wallet-db');
    const unlockMethod = await (await getDb(group.id)).table('config').where({ key: 'unlockMethod' }).first();
    return mustLockAfterLogin({
      targetIsMpc: group.encryptionMethod === 'mpc',
      hasUnlockMethod: !!unlockMethod?.value,
      preLoginVerified: preLoginGrants.consume(group.id),
      priorLoggedIn,
      priorLocked,
    });
  } catch (e) {
    console.warn('Could not read lock settings for login:', getErrorMessage(e, 'unknown'));
    return !priorLoggedIn || priorLocked;
  }
}

/**
 * Whether the wallet is on a network this build no longer has. The stored record
 * decides, as it does at login (walletManager takes chain and network from it,
 * never from the object passed in): a request naming another chain, or none,
 * cannot open such a record, and a stale copy in walletStore cannot close a
 * record a migration has since moved. With no record, or none readable, the
 * object given is judged.
 */
async function recordIsOnRemovedNetwork(wallet: { id?: unknown; chain?: string; network?: string } | null | undefined): Promise<boolean> {
  let stored: { chain?: string; network?: string } | undefined;
  if (typeof wallet?.id === 'number') {
    try {
      const { getDb } = await import('@/db/gero-db');
      stored = await (await getDb())['wallets'].get(wallet.id);
    } catch { /* unreadable: judge what was given */ }
  }
  return isOnRemovedNetwork(stored ?? wallet);
}

async function loginWallet(wallet: Parameters<typeof walletManager.login>[0]) {
  if (await recordIsOnRemovedNetwork(wallet)) return null;
  const requireUnlock = await loginRequiresUnlock(wallet);
  const walletBg = await walletManager.login(wallet, { requireUnlock });
  if (walletBg) {
    // Push notifications: the opened wallet may need its link re-sent (§8.2 (c)).
    void notifyReassert('login');
    // Initialize WalletConnect in background (non-blocking), gated by the flag.
    if (await isWalletConnectEnabled()) {
      import('@/services/walletConnect/walletConnect.service').then(({ walletConnectService }) => {
        walletConnectService.initialize()
          .then(() => setupWalletConnectCallbacks(walletConnectService))
          .catch(e => console.warn('⚠️ WC init failed:', e));
      });
    }
  }
  return walletBg;
}

app.addToOptions(MessageTypes.LOGIN, async (request, sendResponse) => {
  try {
    const walletBg = await loginWallet(request.data.wallet);
    if (walletBg) {
      sendResponse({
        id: request.id,
        data: { success: true },
        target: TARGET,
        sender: SENDER.extension,
      });
    } else {
      sendResponse({
        id: request.id,
        data: { success: false },
        target: TARGET,
        sender: SENDER.extension,
      })
      void usageWorker.error('login_failed');
    }
  } catch (err) {
    console.log('login error', err)
    sendResponse({
      id: request.id,
      data: { success: false },
      target: TARGET,
      sender: SENDER.extension,
      error: err,
    })
    void usageWorker.error('login_failed');
  }
});

app.addToOptions(MessageTypes.LOGOUT, async (request, sendResponse) => {
  try {
    // Disconnect all WC sessions on logout (non-blocking)
    import('@/services/walletConnect/walletConnect.service').then(async ({ walletConnectService }) => {
      await walletConnectService.disconnectAllSessions();
      const { default: WCStore } = await import('@/stores/walletConnectStore');
      // Not emptied blindly: the next login may have connected a dApp meanwhile
      WCStore.setActiveSessions(walletConnectService.getActiveSessions());
    }).catch(() => {});

    await walletManager.logout();
    sendResponse({
      id: request.id,
      data: { success: true },
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (err) {
    console.log('logout error', err)
    sendResponse({
      id: request.id,
      data: { success: false },
      target: TARGET,
      sender: SENDER.extension,
      error: err,
    })
  }
});

/**
 * Lock the wallet, then answer every dApp request still waiting in an approval popup
 * (issue 1592): otherwise the popup falls back to the wallet list and the dApp waits
 * until the user finds and closes that window. Every lock (the button, auto-lock) goes here.
 */
async function lockWallet(): Promise<void> {
  try {
    await walletManager.lock();
  } finally {
    Messaging.declinePopupApprovalsOnLock();
  }
}

/**
 * `lock_wallet` from a paired AI assistant: the same lock, for the one wallet the request was
 * checked for. The person may switch wallets while it is on its way, so it locks only while that
 * wallet is still the logged one (asked in the step that sets the lock) and says whether it did.
 * A lock that was held back leaves the open wallet's waiting approvals alone.
 */
async function lockWalletForAssistant(walletId: number): Promise<boolean> {
  let heldBack = false;
  try {
    heldBack = !(await walletManager.lockIfLogged(walletId));
    return !heldBack;
  } finally {
    if (!heldBack) Messaging.declinePopupApprovalsOnLock();
  }
}

app.addToOptions(MessageTypes.LOCK, async (request, sendResponse) => {
  try {
    await lockWallet();
    sendResponse({
      id: request.id,
      data: { success: true },
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (err) {
    console.error('lock error', err);
    sendResponse({
      id: request.id,
      data: { success: false },
      target: TARGET,
      sender: SENDER.extension,
      error: err,
    });
  }
});

// Read-only wake probe. Credential-bearing requests are sent only after the
// message router is listening; UNLOCK itself also waits for wallet hydration,
// capped like the other boot-gated handlers (an unfinished boot then fails closed:
// no initialized wallet, or a different one, cannot be unlocked).
app.addToOptions(MessageTypes.BACKGROUND_READY, (request, sendResponse) => {
  sendResponse({ id: request.id, data: { ready: true }, target: TARGET, sender: SENDER.extension });
});

/** The PRF output a PassKey unlock carries (`passKeyPrf`, a number[]), or undefined for any other unlock. */
function passKeyPrfOf(data: { passKeyPrf?: unknown } | undefined): number[] | undefined {
  return Array.isArray(data?.passKeyPrf) ? (data.passKeyPrf as number[]) : undefined;
}

app.addToOptions(MessageTypes.UNLOCK, async (request, sendResponse) => {
  // A PassKey unlock carries the PassKey's PRF output; wiped once checked. Never logged.
  const passKeyPrf = passKeyPrfOf(request.data);
  try {
    const { unlockCredential, totpCode, password, unlockMethod } = request.data;
    const success = await unlockAfterStartup(
      booted(),
      request.data.walletId,
      () => walletStore.loggedWallet?.id,
      () => walletManager.unlock(unlockCredential, totpCode, password, unlockMethod, passKeyPrf),
    );
    sendResponse({
      id: request.id,
      data: { success },
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (err) {
    if (err instanceof UnlockThrottledError) {
      // Too many wrong attempts: say how long to wait instead of checking anything.
      sendResponse({ id: request.id, data: { success: false, retryAfterMs: err.retryAfterMs }, target: TARGET, sender: SENDER.extension });
      return;
    }
    console.error('unlock error', err);
    // A string survives messaging (an Error serializes to {}); the UI shows a
    // generic failure for any error instead of a wrong-credential message.
    sendResponse({
      id: request.id,
      data: { success: false },
      target: TARGET,
      sender: SENDER.extension,
      error: getErrorMessage(err, 'unlock-failed'),
    });
  } finally {
    passKeyPrf?.fill(0);
  }
});

app.addToOptions(MessageTypes.VERIFY_PRE_LOGIN_UNLOCK, async (request, sendResponse) => {
  const passKeyPrf = passKeyPrfOf(request.data);
  try {
    const { walletId, unlockCredential, totpCode, password, unlockMethod } = request.data;
    const success = await walletManager.verifyPreLoginUnlock(walletId, unlockCredential, totpCode, password, unlockMethod, passKeyPrf);
    // The LOGIN that follows a verified pre-login unlock may open the wallet unlocked.
    // Granted per secrets record (account #0 of a group; not MPC-specific despite the helper's name).
    if (success && typeof walletId === 'number') preLoginGrants.grant(await mpcSecretsWalletId(walletId));
    sendResponse({
      id: request.id,
      data: { success },
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (err) {
    if (err instanceof UnlockThrottledError) {
      sendResponse({ id: request.id, data: { success: false, retryAfterMs: err.retryAfterMs }, target: TARGET, sender: SENDER.extension });
      return;
    }
    console.error('pre-login unlock verification error', err);
    // A string survives messaging; an Error serializes to {}.
    sendResponse({
      id: request.id,
      data: { success: false },
      target: TARGET,
      sender: SENDER.extension,
      error: getErrorMessage(err, 'unlock-failed'),
    });
  } finally {
    passKeyPrf?.fill(0);
  }
});

app.addToOptions(MessageTypes.CHECK_AUTO_LOCK, async (request, sendResponse) => {
  try {
    // Trigger immediate auto-lock check
    await runAutoLockCheck();
    sendResponse({
      id: request.id,
      data: { success: true },
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (err) {
    console.error('check auto-lock error', err);
    sendResponse({
      id: request.id,
      data: { success: false },
      target: TARGET,
      sender: SENDER.extension,
      error: err,
    });
  }
});

app.addToOptions(MessageTypes.REFRESH_STAKE_ACCOUNT, async (request, sendResponse) => {
  try {
    const wallet = walletManager.getWallet();
    if (!wallet || wallet.id !== request.data?.walletId ||
        wallet.stakeAddress !== request.data?.stakeAddress || wallet.network !== request.data?.network) {
      throw new Error(StakeAccountError.WalletChanged);
    }
    const account = await wallet.syncService.refreshStakeAccountInfo();
    if (walletManager.getWallet() !== wallet) {
      throw new Error(StakeAccountError.WalletChanged);
    }
    sendResponse({ id: request.id, data: account, target: TARGET, sender: SENDER.extension });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    sendResponse({
      id: request.id,
      error: Object.values(StakeAccountError).some(key => key === message) ? message : StakeAccountError.LookupFailed,
      target: TARGET,
      sender: SENDER.extension,
    });
  }
  return true;
});

app.addToOptions(MessageTypes.SYNC_VIA_REST, async (request, sendResponse) => {
  try {
    const currentWallet = walletManager.getWallet();
    if (currentWallet) {
      await currentWallet.syncService.syncViaRest();
      sendResponse({
        id: request.id,
        data: { success: true },
        target: TARGET,
        sender: SENDER.extension,
      });
    } else {
      sendResponse({
        id: request.id,
        data: { success: false, error: 'No wallet loaded' },
        target: TARGET,
        sender: SENDER.extension,
      });
    }
  } catch (err) {
    console.error('SYNC_VIA_REST error:', err);
    sendResponse({
      id: request.id,
      data: { success: false },
      target: TARGET,
      sender: SENDER.extension,
    });
  }
  return true;
});

app.addToOptions(MessageTypes.RESYNC, async (request, sendResponse) => {
  try {
    const currentWallet = walletManager.getWallet();
    if (currentWallet) {
      await currentWallet.syncService.resync();
      sendResponse({
        id: request.id,
        data: { success: true },
        target: TARGET,
        sender: SENDER.extension,
      });
    } else {
      sendResponse({
        id: request.id,
        data: { success: false },
        target: TARGET,
        sender: SENDER.extension,
      })
    }
  } catch (err) {
    console.log('resync error', err)
    sendResponse({
      id: request.id,
      data: { success: false },
      target: TARGET,
      sender: SENDER.extension,
      error: err,
    })
  }
});

app.addToOptions(MessageTypes.REMOVE_PENDING_TRANSACTION, async (request, sendResponse) => {
  try {
    const currentWallet = walletManager.getWallet();
    if (currentWallet) {
      const { txId } = request.data;
      const { removePendingTransaction } = await import('@/db/wallet-db');

      // Remove from database - the TransactionsLoader subscription will auto-update the UI
      const success = await removePendingTransaction(currentWallet.id, txId);

      sendResponse({
        id: request.id,
        data: { success },
        target: TARGET,
        sender: SENDER.extension,
      });
    } else {
      sendResponse({
        id: request.id,
        data: { success: false, error: 'Wallet instance not available' },
        target: TARGET,
        sender: SENDER.extension,
      });
    }
  } catch (err) {
    console.error('Error removing pending transaction:', err);
    sendResponse({
      id: request.id,
      data: { success: false, error: getErrorMessage(err) },
      target: TARGET,
      sender: SENDER.extension,
    });
  }
});

app.addToOptions(MessageTypes.TREZOR, async (request, sendResponse) => {
  try {
    assertCip45SigningRequest(request.data);
    if (request.data.method === 'initTrezor') {
      const network = networks.resolveNetwork(request.data.chain, request.data.network);

      let coldWalletProps;
      if (network.blockchain === Blockchain.CARDANO) {
        // { productName, btSupported, derivations }. The indices and the type come from a page,
        // so they are checked before the device is asked. Without a type, pairing asks for all
        // three and the page keeps the one with history (issue 1495, trezorDerivation.ts).
        const accountIndices = assertAccountIndices(request.data.accountIndices ?? [0]);
        const asked = request.data.derivationType;
        if (asked !== undefined && !isTrezorDerivationType(asked)) throw new Error('Unknown Trezor derivation type');
        coldWalletProps = await trezor.getCardanoAccounts(accountIndices, asked === undefined ? TREZOR_DERIVATION_PROBE_ORDER : [asked]);
      } else if (network.blockchain === Blockchain.BITCOIN) {
        // Bitcoin wallet - use default SegWit address type
        coldWalletProps = await trezor.initBitcoinTrezor('segwit', 0, network.network);

        // Format Bitcoin response to match expected structure
        if (coldWalletProps) {
          const { xpub, deviceLabel, firmwareVersion } = coldWalletProps;
          coldWalletProps = {
            productName: deviceLabel,
            hwPublicKey: xpub,
            keys: [{ publicKey: xpub, chainCode: '', path: bitcoinAccountPath(network.network, 'segwit', 0) }],
            btSupported: true,
            version: firmwareVersion
          };
        }
      }

      sendResponse({
        id: request.id,
        data: { success: true, coldWalletProps },
        target: TARGET,
        sender: SENDER.extension,
      });
    } else if (request.data.method === 'signData') {
      const { address, payload } = request.data;
      const currentWallet = walletManager.getWallet();
      const network = networks.resolveNetwork(currentWallet.chain, currentWallet.network);


      // Sign data with Trezor
      const signatureData: {
        signatureHex: string;
        signingPublicKeyHex: string;
        addressFieldHex: string;
      } = request.data.rewardAddressHeader === true
        // Only Gero's own proofs ask for it (History › Tax); a dApp's signData never does.
        ? await trezor.signData(address, payload, network.networkId, WalletStore.state.keys, trezorDerivationOf(currentWallet), { protocolMagic: network.networkParams.networkMagic })
        : await trezor.signData(address, payload, network.networkId, WalletStore.state.keys, trezorDerivationOf(currentWallet));

      assertCip45SigningRequest(request.data);
      sendResponse({
        id: request.id,
        data: { success: true, signatureData },
        target: TARGET,
        sender: SENDER.extension,
      });
    } else if (request.data.method === 'signTx') {
      const { txCbor } = request.data;

      // Trezor signs here rather than through WalletBg.signTx, so it needs its own check.
      const trezorRefusal = hardwareSignRefusal(txCbor);
      if (trezorRefusal) {
        debugLog(trezorRefusal.reason);
        throw new Error(trezorRefusal.message);
      }

      const tx = deserializeCardanoJsSdkTx(txCbor);

      // For partial transactions, strip existing witnesses before signing with Trezor
      // This prevents Trezor from seeing/including witnesses from the partial transaction
      const txWithoutWitnesses: Cardano.Tx = {
        ...tx,
        witness: {
          signatures: new Map(),
          // Preserve other witness fields that Trezor needs (scripts, datums, redeemers)
          ...(tx.witness?.scripts && { scripts: tx.witness.scripts }),
          ...(tx.witness?.datums && { datums: tx.witness.datums }),
          ...(tx.witness?.redeemers && { redeemers: tx.witness.redeemers }),
        }
      };

      const utxos = WalletStore.state.utxos as Cardano.Utxo[];

      // Get current wallet and network info
      const currentWallet = walletManager.getWallet();
      const network = networks.resolveNetwork(currentWallet.chain, currentWallet.network);

      // Sign transaction with Trezor SDK (includes witness filtering)
      // Pass original CBOR to preserve exact transaction hash computation
      const signatures: Cardano.Signatures = await trezor.signTransaction(
        txWithoutWitnesses,
        WalletStore.state.keys,
        utxos,
        false,
        network,
        WalletStore.state.loggedWallet.publicKey,
        // OX Agent: [javascript-authorization-security] The derivation comes from the logged wallet's record, never from the request
        trezorDerivationOf(currentWallet),
        txCbor  // Pass original CBOR for correct hash computation
      );

      // Convert Map to array for Chrome messaging (Maps don't serialize properly)
      const signaturesArray = Array.from(signatures.entries());

      assertCip45SigningRequest(request.data);
      sendResponse({
        id: request.id,
        data: { success: true, signatures: signaturesArray },
        target: TARGET,
        sender: SENDER.extension,
      });
    } else if (request.data.method === 'verifyBitcoinAddress') {
      // Verify Bitcoin address on Trezor device
      const { addressType, accountIndex, addressIndex, isChange, network } = request.data;

      const verifiedAddress = await trezor.verifyBitcoinAddress(
        addressType || 'segwit',
        accountIndex || 0,
        addressIndex || 0,
        isChange || false,
        network || 'Mainnet'
      );

      sendResponse({
        id: request.id,
        data: { success: true, address: verifiedAddress },
        target: TARGET,
        sender: SENDER.extension,
      });
    }
  } catch (err) {
    console.error('[TREZOR Background] Error:', err);
    sendResponse({
      id: request.id,
      data: { success: false, error: (err instanceof Error ? err.message : 'Trezor operation failed') },
      target: TARGET,
      sender: SENDER.extension,
    })
  }
  return true; // Important: return true for async handlers
});

app.addToOptions(MessageTypes.OPEN_SIDE_PANEL, async (request, sendResponse) => {
  try {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (activeTab?.id) {
      await openSidebar(activeTab.id, 'sidepanel/index.html');
    }
    sendResponse({
      id: request.id,
      data: { success: true },
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (err) {
    console.error('open side panel error', err);
    sendResponse({
      id: request.id,
      data: { success: false },
      target: TARGET,
      sender: SENDER.extension,
      error: err,
    });
  }
});

// ─── Bitcoin DApp API (Unisat-compatible) ──────────────────────────────────────

app.add(BITCOIN_METHOD.enable, (request, sendResponse) => {
  const { id, origin, send } = request;
  const tabId = send.tab?.id;
  const reply = (opts: ReplyOpts) =>
    sendResponse({ id, ...opts, target: TARGET, sender: SENDER.extension });

  const currentWallet = walletManager.getWallet();
  if (!currentWallet || currentWallet.chain !== Blockchain.BITCOIN) {
    return reply({ error: APIError.AccountNotSet });
  }

  if (WalletStore.isWhitelisted(origin)) {
    return reply({ data: [currentWallet.baseAddress] });
  }

  if (typeof tabId !== 'number') {
    return reply({ error: APIError.InternalError });
  }

  const handleResponse = async (response: BackgroundResponse) => {
    // Only an explicit approval connects: the popup's Decline must never be
    // read as consent (it used to send a truthy `{}`).
    const approval = readConnectApproval(response);
    if (!approval) {
      reply({ error: response?.error || APIError.Refused });
      return;
    }
    // The account the user picked, switched to first when it isn't the logged one.
    const wallet = await connectApproved(approval, currentWallet.id, origin);
    if (!wallet) {
      reply({ error: APIError.Refused });
      return;
    }
    // Immediately update the background's in-memory whitelist so that subsequent
    // calls (getPublicKey, getNetwork, etc.) pass the whitelist check without
    // waiting for the Dexie live-query subscription to fire asynchronously.
    if (!WalletStore.isWhitelisted(origin)) {
      try {
        // Full origin, never the bare hostname (see matchesDappWhitelistEntry).
        const fullOrigin = new URL(origin).origin;
        const currentDapps = WalletStore.state.connectedDapps || [];
        WalletStore.setConnectedDapps([...currentDapps, { domain: fullOrigin }]);
      } catch {}
    }
    reply({ data: [wallet.baseAddress] });
  };

  // Browser-derived top-level site when a cross-origin frame asks; both the
  // side panel and the popup warn with it, as on the Cardano paths.
  const embeddedIn = embeddingSite(origin, send);

  const handleMiniGeroBtcEnable = () => {
    // Browser-derived fields only, as on the Cardano path.
    sendToMiniGero('enable', promptSite(origin, send), tabId)
      .then(handleResponse)
      .catch((err: unknown) => reply({ error: errorMessage(err) || APIError.InternalError }));
  };

  // Primary: route through mini-gero side panel drawer
  if (miniGeroPorts.has(tabId)) {
    handleMiniGeroBtcEnable();
  } else {
    openSidebar(tabId, 'sidepanel/index.html')
      // No user gesture → panel can't open; skip the 5s wait, use the popup.
      .then((opened) => opened ? waitForMiniGeroPort(5000, tabId) : Promise.reject(new Error('side panel needs a user gesture')))
      .then(() => handleMiniGeroBtcEnable())
      .catch(() => {
        // Fallback: popup window
        const popupURL = chrome.runtime.getURL(
          `index.html#/${POPUP.dappConnect}?website=${encodeURIComponent(origin)}`
        );
        focusOrCreatePopup(popupURL, 470, 600)
          .then(tab => Messaging.sendToPopupInternal(tab.id, { ...request, embeddedIn }))
          .then(handleResponse)
          .catch(err => reply({ error: toDappError(err) }));
      });
  }

  return true;
});

app.add(BITCOIN_METHOD.isEnabled, (request, sendResponse) => {
  isWhitelisted(request.origin)
    .then(whitelisted => {
      sendResponse({
        id: request.id,
        data: whitelisted,
        target: TARGET,
        sender: SENDER.extension,
      });
    })
    .catch(() => {
      sendResponse({ id: request.id, error: APIError.InternalError, target: TARGET, sender: SENDER.extension });
    });
  return true;
});

app.add(BITCOIN_METHOD.getAccounts, async (request, sendResponse) => {
  if (refuseWhileLocked(request, sendResponse)) return;
  const walletBg = walletManager.getWallet();
  if (!walletBg || walletBg.chain !== Blockchain.BITCOIN) {
    return sendResponse({ id: request.id, error: APIError.AccountNotSet, target: TARGET, sender: SENDER.extension });
  }
  if (!WalletStore.isWhitelisted(request.origin)) {
    return sendResponse({ id: request.id, error: APIError.Refused, target: TARGET, sender: SENDER.extension });
  }
  sendResponse({ id: request.id, data: [walletBg.baseAddress], target: TARGET, sender: SENDER.extension });
});

app.add(BITCOIN_METHOD.getPublicKey, async (request, sendResponse) => {
  if (refuseWhileLocked(request, sendResponse)) return;
  const walletBg = walletManager.getWallet();
  if (!walletBg || walletBg.chain !== Blockchain.BITCOIN) {
    return sendResponse({ id: request.id, error: APIError.AccountNotSet, target: TARGET, sender: SENDER.extension });
  }
  if (!WalletStore.isWhitelisted(request.origin)) {
    return sendResponse({ id: request.id, error: APIError.Refused, target: TARGET, sender: SENDER.extension });
  }
  try {
    const pubkey = await walletBg.getBitcoinPublicKey();
    sendResponse({ id: request.id, data: pubkey, target: TARGET, sender: SENDER.extension });
  } catch (e) {
    sendResponse({ id: request.id, error: APIError.InternalError, target: TARGET, sender: SENDER.extension });
  }
  return true;
});

app.add(BITCOIN_METHOD.getNetwork, (request, sendResponse) => {
  const walletBg = walletManager.getWallet();
  if (!walletBg || walletBg.chain !== Blockchain.BITCOIN) {
    return sendResponse({ id: request.id, error: APIError.AccountNotSet, target: TARGET, sender: SENDER.extension });
  }
  if (!WalletStore.isWhitelisted(request.origin)) {
    return sendResponse({ id: request.id, error: APIError.Refused, target: TARGET, sender: SENDER.extension });
  }
  const network = walletBg.network.toLowerCase() === 'mainnet' ? 'mainnet' : 'testnet';
  sendResponse({ id: request.id, data: network, target: TARGET, sender: SENDER.extension });
});

app.add(BITCOIN_METHOD.getBalance, (request, sendResponse) => {
  if (refuseWhileLocked(request, sendResponse)) return;
  const walletBg = walletManager.getWallet();
  if (!walletBg || walletBg.chain !== Blockchain.BITCOIN) {
    return sendResponse({ id: request.id, error: APIError.AccountNotSet, target: TARGET, sender: SENDER.extension });
  }
  if (!WalletStore.isWhitelisted(request.origin)) {
    return sendResponse({ id: request.id, error: APIError.Refused, target: TARGET, sender: SENDER.extension });
  }
  const bal = WalletStore.state.bitcoinBalance;
  const total = Number(bal?.total ?? 0);
  const confirmed = Number(bal?.available ?? 0);
  sendResponse({
    id: request.id,
    data: { confirmed, unconfirmed: total - confirmed, total },
    target: TARGET,
    sender: SENDER.extension,
  });
});

app.add(BITCOIN_METHOD.getUtxos, (request, sendResponse) => {
  if (refuseWhileLocked(request, sendResponse)) return;
  const walletBg = walletManager.getWallet();
  if (!walletBg || walletBg.chain !== Blockchain.BITCOIN) {
    return sendResponse({ id: request.id, error: APIError.AccountNotSet, target: TARGET, sender: SENDER.extension });
  }
  if (!WalletStore.isWhitelisted(request.origin)) {
    return sendResponse({ id: request.id, error: APIError.Refused, target: TARGET, sender: SENDER.extension });
  }
  sendResponse({ id: request.id, data: WalletStore.state.utxos || [], target: TARGET, sender: SENDER.extension });
});

app.add(BITCOIN_METHOD.signPsbt, (request, sendResponse) => {
  const walletBg = walletManager.getWallet();
  if (!walletBg || walletBg.chain !== Blockchain.BITCOIN) {
    return sendResponse({ id: request.id, error: APIError.AccountNotSet, target: TARGET, sender: SENDER.extension });
  }
  if (!WalletStore.isWhitelisted(request.origin)) {
    return sendResponse({ id: request.id, error: APIError.Refused, target: TARGET, sender: SENDER.extension });
  }

  // Only what a page may say: `broadcast` and `payment` are WalletConnect's (wcBitcoin.ts), and would mislead here
  request.data = { psbtHex: request.data?.psbtHex, options: request.data?.options };

  // Same fast-path/whitelist split and primary(mini-gero port)/fallback(popup)
  // shape as METHOD.signTx above.
  const signPsbtReply = (opts: ReplyOpts) => {
    sendResponse({ id: request.id, ...opts, target: TARGET, sender: SENDER.extension });
  };
  const btcSignPsbtPayload = { ...request.data, website: request.origin, favIconUrl: request.send?.tab?.favIconUrl, embeddedIn: embeddingSite(request.origin, request.send) };
  const tabId = request.send?.tab?.id;

  const handleMiniGeroSignPsbt = () => {
    return sendToMiniGero('btcSignPsbt', btcSignPsbtPayload, tabId)
      .then((response) => signPsbtReply({ data: response.data }));
  };

  const openPopupForSignPsbt = () => {
    const popupURL = chrome.runtime.getURL(
      `index.html#/${POPUP.bitcoinSignPsbt}?website=${encodeURIComponent(request.origin)}`
    );
    return focusOrCreatePopup(popupURL, 470, 600)
      .then(tab => Messaging.sendToPopupInternal(tab.id, { ...request, embeddedIn: btcSignPsbtPayload.embeddedIn }))
      .then((response: BackgroundResponse) => {
        if (response.data !== undefined) signPsbtReply({ data: response.data });
        else signPsbtReply({ error: response.error ?? APIError.InternalError });
      })
      .catch((e) => signPsbtReply({ error: toDappError(e) }));
  };

  const openSidePanelForSignPsbt = () => {
    if (typeof tabId !== 'number') {
      return signPsbtReply({ error: APIError.InternalError });
    }
    return openSidebar(tabId, 'sidepanel/index.html')
      // No user gesture → panel can't open; skip the 5s wait, use the popup.
      .then((opened) => opened ? waitForMiniGeroPort(5000, tabId) : Promise.reject(new Error('side panel needs a user gesture')))
      .then(() => handleMiniGeroSignPsbt())
      .catch(() => openPopupForSignPsbt());
  };

  if (typeof tabId === 'number' && miniGeroPorts.has(tabId)) {
    handleMiniGeroSignPsbt().catch((err: unknown) => {
      signPsbtReply({ error: errorMessage(err) || APIError.InternalError });
    });
  } else {
    openSidePanelForSignPsbt();
  }
  return true;
});

app.add(BITCOIN_METHOD.signPsbts, async (request, sendResponse) => {
  const walletBg = walletManager.getWallet();
  if (!walletBg || walletBg.chain !== Blockchain.BITCOIN) {
    return sendResponse({ id: request.id, error: APIError.AccountNotSet, target: TARGET, sender: SENDER.extension });
  }
  if (!WalletStore.isWhitelisted(request.origin)) {
    return sendResponse({ id: request.id, error: APIError.Refused, target: TARGET, sender: SENDER.extension });
  }

  const { psbtHexs, options: batchOptions } = request.data;
  const tabId = request.send?.tab?.id;
  const favIconUrl = request.send?.tab?.favIconUrl;
  const embeddedIn = embeddingSite(request.origin, request.send);

  // Signs one PSBT in the batch via the mini-gero port (primary), an
  // auto-opened side panel (secondary), or a standalone popup (fallback, when
  // no panel connects) — same primary/fallback shape as the singular
  // signPsbt handler above, extracted here since this handler drives it once
  // per PSBT in a sequential loop (matching the popup-only version's original
  // one-popup-per-PSBT behavior).
  const signOne = async (psbtHex: string, options: unknown): Promise<string> => {
    const singleRequest = { ...request, data: { psbtHex, options }, embeddedIn };

    const viaPopup = async (): Promise<string> => {
      const popupURL = chrome.runtime.getURL(
        `index.html#/${POPUP.bitcoinSignPsbt}?website=${encodeURIComponent(request.origin)}`
      );
      const tab = await focusOrCreatePopup(popupURL, 470, 600);
      const response = await Messaging.sendToPopupInternal(tab.id, singleRequest) as BackgroundResponse;
      if (response.data !== undefined) return response.data as string;
      throw response.error ?? APIError.InternalError;
    };

    const viaMiniGero = async (): Promise<string> => {
      try {
        const response = await sendToMiniGero('btcSignPsbt', { psbtHex, options, website: request.origin, favIconUrl, embeddedIn }, tabId);
        return response.data as string;
      } catch (err) {
        throw errorMessage(err) || APIError.InternalError;
      }
    };

    if (typeof tabId === 'number' && miniGeroPorts.has(tabId)) return viaMiniGero();
    if (typeof tabId !== 'number') throw APIError.InternalError;
    // No user gesture → panel can't open; go straight to the popup instead of
    // waiting on a port that never connects.
    const opened = await openSidebar(tabId, 'sidepanel/index.html');
    if (!opened) return viaPopup();
    try {
      await waitForMiniGeroPort(5000, tabId);
    } catch {
      return viaPopup();
    }
    return viaMiniGero();
  };

  const signedHexs: string[] = [];
  try {
    for (const [i, psbtHex] of (psbtHexs as string[]).entries()) {
      // Unisat signPsbts takes one options object per PSBT.
      signedHexs.push(await signOne(psbtHex, Array.isArray(batchOptions) ? batchOptions[i] : batchOptions));
    }
    sendResponse({ id: request.id, data: signedHexs, target: TARGET, sender: SENDER.extension });
  } catch (err) {
    sendResponse({ id: request.id, error: toDappError(err), target: TARGET, sender: SENDER.extension });
  }
  return true;
});

app.add(BITCOIN_METHOD.signMessage, (request, sendResponse) => {
  const walletBg = walletManager.getWallet();
  if (!walletBg || walletBg.chain !== Blockchain.BITCOIN) {
    return sendResponse({ id: request.id, error: APIError.AccountNotSet, target: TARGET, sender: SENDER.extension });
  }
  if (!WalletStore.isWhitelisted(request.origin)) {
    return sendResponse({ id: request.id, error: APIError.Refused, target: TARGET, sender: SENDER.extension });
  }

  // Only what a page may say: it signs with the connected address, never one it names
  request.data = { message: request.data?.message, type: request.data?.type };

  const signMessageReply = (opts: ReplyOpts) => {
    sendResponse({ id: request.id, ...opts, target: TARGET, sender: SENDER.extension });
  };
  const btcSignMessagePayload = { ...request.data, website: request.origin, favIconUrl: request.send?.tab?.favIconUrl, embeddedIn: embeddingSite(request.origin, request.send) };
  const tabId = request.send?.tab?.id;

  const handleMiniGeroSignMessage = () => {
    return sendToMiniGero('btcSignMessage', btcSignMessagePayload, tabId)
      .then((response) => signMessageReply({ data: response.data }));
  };

  const openPopupForSignMessage = () => {
    const popupURL = chrome.runtime.getURL(
      `index.html#/${POPUP.bitcoinSignMessage}?website=${encodeURIComponent(request.origin)}`
    );
    return focusOrCreatePopup(popupURL, 470, 600)
      .then(tab => Messaging.sendToPopupInternal(tab.id, { ...request, embeddedIn: btcSignMessagePayload.embeddedIn }))
      .then((response: BackgroundResponse) => {
        if (response.data !== undefined) signMessageReply({ data: response.data });
        else signMessageReply({ error: response.error ?? APIError.InternalError });
      })
      .catch((e) => signMessageReply({ error: toDappError(e) }));
  };

  const openSidePanelForSignMessage = () => {
    if (typeof tabId !== 'number') {
      return signMessageReply({ error: APIError.InternalError });
    }
    return openSidebar(tabId, 'sidepanel/index.html')
      // No user gesture → panel can't open; skip the 5s wait, use the popup.
      .then((opened) => opened ? waitForMiniGeroPort(5000, tabId) : Promise.reject(new Error('side panel needs a user gesture')))
      .then(() => handleMiniGeroSignMessage())
      .catch(() => openPopupForSignMessage());
  };

  if (typeof tabId === 'number' && miniGeroPorts.has(tabId)) {
    handleMiniGeroSignMessage().catch((err: unknown) => {
      signMessageReply({ error: errorMessage(err) || APIError.InternalError });
    });
  } else {
    openSidePanelForSignMessage();
  }
  return true;
});

app.add(BITCOIN_METHOD.pushTx, async (request, sendResponse) => {
  const walletBg = walletManager.getWallet();
  if (!walletBg || walletBg.chain !== Blockchain.BITCOIN) {
    return sendResponse({ id: request.id, error: APIError.AccountNotSet, target: TARGET, sender: SENDER.extension });
  }
  if (!WalletStore.isWhitelisted(request.origin)) {
    return sendResponse({ id: request.id, error: APIError.Refused, target: TARGET, sender: SENDER.extension });
  }
  try {
    const { BitcoinApi } = await import('@/api/bitcoin-api');
    const bitcoinApi = new BitcoinApi({ chain: walletBg.chain, network: walletBg.network }, walletBg.provider);
    const txid = await bitcoinApi.broadcastTransaction(request.data.rawtx);
    sendResponse({ id: request.id, data: txid, target: TARGET, sender: SENDER.extension });
  } catch (e) {
    sendResponse({ id: request.id, error: getErrorMessage(e), target: TARGET, sender: SENDER.extension });
  }
  return true;
});

app.add(BITCOIN_METHOD.pushPsbt, async (request, sendResponse) => {
  const walletBg = walletManager.getWallet();
  if (!walletBg || walletBg.chain !== Blockchain.BITCOIN) {
    return sendResponse({ id: request.id, error: APIError.AccountNotSet, target: TARGET, sender: SENDER.extension });
  }
  if (!WalletStore.isWhitelisted(request.origin)) {
    return sendResponse({ id: request.id, error: APIError.Refused, target: TARGET, sender: SENDER.extension });
  }
  try {
    const bitcoin = await import('bitcoinjs-lib');
    const { getBitcoinNetwork } = await import('@/chains/bitcoin/bitcoinPsbtBuilder');
    const network = getBitcoinNetwork(walletBg.network);
    let psbt: InstanceType<typeof bitcoin.Psbt>;
    try { psbt = bitcoin.Psbt.fromHex(request.data.psbtHex, { network }); }
    catch { psbt = bitcoin.Psbt.fromBase64(request.data.psbtHex, { network }); }
    // Only finalize if inputs are not already finalized (prevents double-finalize crash
    // when signAndSendTransaction passes an already-finalized PSBT from btcSignPsbt)
    const alreadyFinalized = psbt.data.inputs.every(
      (input) => input.finalScriptSig || input.finalScriptWitness,
    );
    if (!alreadyFinalized) {
      psbt.finalizeAllInputs();
    }
    const txHex = psbt.extractTransaction().toHex();

    const { BitcoinApi } = await import('@/api/bitcoin-api');
    const bitcoinApi = new BitcoinApi({ chain: walletBg.chain, network: walletBg.network }, walletBg.provider);
    const txid = await bitcoinApi.broadcastTransaction(txHex);
    sendResponse({ id: request.id, data: txid, target: TARGET, sender: SENDER.extension });
  } catch (e) {
    sendResponse({ id: request.id, error: getErrorMessage(e), target: TARGET, sender: SENDER.extension });
  }
  return true;
});

// Popup → background handlers for Bitcoin DApp signing (software wallets)
app.addToOptions(MessageTypes.BITCOIN_DAPP_SIGN_PSBT, async (request, sendResponse) => {
  try {
    const walletBg = walletManager.getWallet();
    if (!walletBg || walletBg.chain !== Blockchain.BITCOIN) {
      sendResponse({ id: request.id, data: { success: false, error: 'Not a Bitcoin wallet' }, target: TARGET, sender: SENDER.extension });
      return;
    }
    // Defense-in-depth: MPC wallets are Cardano-only (chain-gated out above).
    assertMpcActionSupported(WalletStore.state.loggedWallet, 'Bitcoin signing');
    const { psbtHex, options, password, privateKeyBytes } = request.data;
    const prfSecret = privateKeyBytes ? new Uint8Array(privateKeyBytes) : undefined;
    const ownUtxos = (WalletStore.state.utxos || []) as IUnifiedUtxo[];
    const signedHex = await walletBg.signBitcoinDappPsbt(psbtHex, options, password, prfSecret, ownUtxos);
    sendResponse({ id: request.id, data: { success: true, signedHex }, target: TARGET, sender: SENDER.extension });
  } catch (error) {
    sendResponse({ id: request.id, data: { success: false, error: getErrorMessage(error) }, target: TARGET, sender: SENDER.extension });
  }
});

app.addToOptions(MessageTypes.BITCOIN_DAPP_SIGN_MESSAGE, async (request, sendResponse) => {
  try {
    const walletBg = walletManager.getWallet();
    if (!walletBg || walletBg.chain !== Blockchain.BITCOIN) {
      sendResponse({ id: request.id, data: { success: false, error: 'Not a Bitcoin wallet' }, target: TARGET, sender: SENDER.extension });
      return;
    }
    // Defense-in-depth: MPC wallets are Cardano-only (chain-gated out above).
    assertMpcActionSupported(WalletStore.state.loggedWallet, 'Bitcoin signing');
    const { message, type, address, password, privateKeyBytes } = request.data;
    const prfSecret = privateKeyBytes ? new Uint8Array(privateKeyBytes) : undefined;
    const signature = await walletBg.signBitcoinDappMessage(message, type, password, prfSecret, address);
    sendResponse({ id: request.id, data: { success: true, signature }, target: TARGET, sender: SENDER.extension });
  } catch (error) {
    sendResponse({ id: request.id, data: { success: false, error: getErrorMessage(error) }, target: TARGET, sender: SENDER.extension });
  }
});

// BIP-352 silent payment receiving (Receive screen). The page gets the address and a count,
// never a key; turning it on opens the phrase with the spending password or PassKey.
app.addToOptions(MessageTypes.BITCOIN_SP_STATUS, async (request, sendResponse) => {
  try {
    const walletBg = walletManager.getWallet();
    if (!walletBg || walletBg.chain !== Blockchain.BITCOIN) {
      sendResponse({ id: request.id, data: { success: false, error: 'Not a Bitcoin wallet' }, target: TARGET, sender: SENDER.extension });
      return;
    }
    const result = await walletBg.bitcoinSilentPaymentStatus();
    sendResponse({ id: request.id, data: { success: true, result }, target: TARGET, sender: SENDER.extension });
  } catch {
    sendResponse({ id: request.id, data: { success: false, error: 'STATUS_FAILED' }, target: TARGET, sender: SENDER.extension });
  }
});

app.addToOptions(MessageTypes.BITCOIN_SP_ENABLE, async (request, sendResponse) => {
  const { password, privateKeyBytes, sinceMs } = request.data ?? {};
  const prfSecret = Array.isArray(privateKeyBytes) ? new Uint8Array(privateKeyBytes) : undefined;
  // A "received since" time in the past, or none (scan from now); the worker caps how far back
  const since = typeof sinceMs === 'number' && Number.isSafeInteger(sinceMs) && sinceMs > 0 && sinceMs <= Date.now() ? sinceMs : null;
  try {
    const walletBg = walletManager.getWallet();
    // OX Agent: [javascript-authorization-security] only the logged Bitcoin software wallet turns
    // receiving on for its own account; hardware and watch wallets hold no phrase
    if (!walletBg || walletBg.chain !== Blockchain.BITCOIN || isBitcoinHardwareType(walletBg.type)) {
      sendResponse({ id: request.id, data: { success: false, error: 'Not a Bitcoin software wallet' }, target: TARGET, sender: SENDER.extension });
      return;
    }
    assertMpcActionSupported(WalletStore.state.loggedWallet, 'Bitcoin signing');
    const result = await walletBg.enableBitcoinSilentPayments(typeof password === 'string' ? password : undefined, prfSecret, since);
    await walletManager.refreshSilentPayments(walletBg, true);
    sendResponse({ id: request.id, data: { success: true, result }, target: TARGET, sender: SENDER.extension });
  } catch (error) {
    // OX Agent: Sensitive Data Protection prevented - a fixed code, never the error's text
    const code = getErrorMessage(error) === SILENT_PAYMENTS_UNAVAILABLE ? SILENT_PAYMENTS_UNAVAILABLE : 'ENABLE_FAILED';
    sendResponse({ id: request.id, data: { success: false, error: code }, target: TARGET, sender: SENDER.extension });
  } finally {
    prfSecret?.fill(0);
  }
});

// Turning receiving off: forgets the scan key and re-subscribes without it, so gero-sync stops
// scanning. Works with the release flag off too. Coins already found stay watched and spendable.
app.addToOptions(MessageTypes.BITCOIN_SP_DISABLE, async (request, sendResponse) => {
  try {
    const walletBg = walletManager.getWallet();
    // OX Agent: [javascript-authorization-security] only the logged Bitcoin wallet's own record
    if (!walletBg || walletBg.chain !== Blockchain.BITCOIN) {
      sendResponse({ id: request.id, data: { success: false, error: 'Not a Bitcoin wallet' }, target: TARGET, sender: SENDER.extension });
      return;
    }
    await walletBg.disableBitcoinSilentPayments();
    await walletManager.refreshSilentPayments(walletBg, true);
    sendResponse({ id: request.id, data: { success: true }, target: TARGET, sender: SENDER.extension });
  } catch (error) {
    // Asking again is safe: a key already deleted stays deleted, and the re-subscribe runs again
    debugLog('Silent payments: turning off failed', getErrorMessage(error));
    sendResponse({ id: request.id, data: { success: false, error: 'DISABLE_FAILED' }, target: TARGET, sender: SENDER.extension });
  }
});

// ====== WalletConnect v2 ======

const wcPairings = new PairingProgress();

// Deep links have no open wallet dialog. Report only localized, fixed messages
// in an extension-owned notification, never SDK text or a page-supplied URI.
async function notifyWalletConnect(key: string) {
  try {
    const locale = await workerLocale();
    await chrome.notifications.create('walletconnect-pairing', {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('public/logo128.png'),
      title: 'WalletConnect',
      message: String(i18n.t(key, locale)),
    });
  } catch { /* The OS may suppress notifications. */ }
}

function pairingReporter(id: string | undefined) {
  return (stage: PairingStage) => {
    if (id) backgroundStoreMessaging.broadcastUpdate(WC_PROGRESS, { id, stage });
    else if (stage === 'failed') void notifyWalletConnect('walletConnect.pairingFailed');
    else if (stage === 'timeout') void notifyWalletConnect('walletConnect.timeout');
    else if (stage === 'connected') void notifyWalletConnect('walletConnect.connected');
  };
}

/**
 * Read isWalletConnectEnabled from the chrome.storage.local `featureFlags` mirror
 * (same path walletManager uses for isBitcoinGeroSyncEnabled). The EventSource
 * flag service can't run in an MV3 service worker, so the background relies on
 * featureFlagsStore.persistFlagsForBackground() to mirror the value here.
 * Defaults OFF: WalletConnect ships DARK until flipped ON via gero-sync.
 */
async function isWalletConnectEnabled(): Promise<boolean> {
  try {
    const flags = await readFeatureFlagMirror();
    return flags['isWalletConnectEnabled'] === true; // default OFF; only explicit true enables
  } catch {
    return false;
  }
}

// WC keepalive alarm
chrome.alarms.create('wc-keepalive', {
  delayInMinutes: 5,
  periodInMinutes: 5,
});

/** What a WalletConnect Bitcoin request may use of the logged wallet (wcBitcoin.ts). */
function wcBitcoinDeps(walletBg: WalletBg): WcBitcoinDeps {
  return {
    baseAddress: walletBg.baseAddress,
    addressType: walletBg.addressType || 'segwit',
    network: walletBg.network,
    hardware: isBitcoinHardwareType(walletBg.type),
    isOwn: (address) => walletBg.isOwnBitcoinAddress(address),
    underMaintenance: async () => (await readFeatureFlagMirror())['isBitcoinUnderMaintenance'] === true,
    addresses: () => walletBg.bitcoinAccountAddresses(),
    preparePayment: async (recipientAddress, amount) => {
      const { medium } = await getBitcoinFeeEstimatorFor(walletBg.network).getFeeTiers();
      return (await buildBitcoinSendPsbt(walletBg, { recipientAddress, amount, feeRate: medium })).raw.hex;
    },
    broadcast: async (txHex, psbtHex) => {
      const txId = await broadcastBitcoinSend(walletBg, txHex);
      if (psbtHex) await rememberBitcoinSend(walletBg, txHex, psbtHex, false);
      return txId;
    },
  };
}

const wcBitcoinAnnouncer = addressAnnouncer(async (topic, addresses) => {
  const { walletConnectService } = await import('@/services/walletConnect/walletConnect.service');
  const chainId = resolveCAIP2Chain(Blockchain.BITCOIN, String(WalletStore.state.loggedWallet?.network));
  if (chainId) await walletConnectService.emitEvent(topic, chainId, 'bip122_addressesChanged', addresses);
});

/**
 * Tells the sessions of the open, unlocked Bitcoin wallet its addresses, if its coins changed since
 * they were last told. `approved` is a session just approved: told even before the wallet synced.
 */
async function announceWcBitcoinAddresses(wcService: WalletConnectServiceInstance, approved?: string): Promise<void> {
  try {
    const walletBg = walletManager.getWallet();
    const open = () => !walletStore.isLocked && walletManager.getWallet() === walletBg && walletStore.loggedWallet?.id === walletBg?.id;
    if (!walletBg || walletBg.chain !== Blockchain.BITCOIN || !open()) return;
    const utxos = (WalletStore.state.utxos ?? []) as unknown as IUnifiedUtxo[];
    if (!approved && !utxos.length && !WalletStore.state.transactions?.length) return;
    const topics = approved ? [approved] : wcService.getActiveSessions().map(({ topic }) => topic);
    const own = topics.filter((topic) => sessionAuthorizesWallet(wcService.getSessionForTopic(topic), walletStore.loggedWallet));
    if (!own.length) return;
    const addresses = await walletBg.bitcoinAccountAddresses();
    if (!open()) return;
    await wcBitcoinAnnouncer.announce(own, addresses, utxos.map(({ txHash, index }) => `${txHash}:${index}`));
  } catch (error) {
    debugLog('WC: could not announce the Bitcoin addresses', error);
  }
}

let wcBitcoinWatch: (() => void) | undefined;

/** One watcher for the worker's life: the callbacks are set up again at every login. */
function watchWcBitcoinAddresses(wcService: WalletConnectServiceInstance): void {
  if (wcBitcoinWatch) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  wcBitcoinWatch = watch(() => [walletStore.utxos, walletStore.isLocked, walletStore.loggedWallet?.id], () => {
    clearTimeout(timer);
    // A sync sets the coins and the history one after the other
    timer = setTimeout(() => void announceWcBitcoinAddresses(wcService), 1000);
  });
}

/**
 * Wire up WalletConnect event callbacks after SDK initialization.
 * Handles session proposals, session requests (signing + read-only), and session deletions.
 */
function setupWalletConnectCallbacks(wcService: WalletConnectServiceInstance) {
  // Import store lazily (only needed in background)
  const updateStore = async () => {
    const { default: WCStore } = await import('@/stores/walletConnectStore');
    WCStore.setActiveSessions(wcService.getActiveSessions());
  };

  // Sync store on init
  updateStore().catch(() => {});
  watchWcBitcoinAddresses(wcService);

  // ---- Session Proposal → mini-gero panel (if one's open) or approval popup ----
  wcService.onSessionProposal = async (proposal) => {
    const report = wcPairings.take(proposal.params.pairingTopic);
    let result: PairingStage = 'failed';
    let answered = false;
    report?.('reviewing');
    try {
      const proposalData = proposal.params;
      const peerUrl = proposalData?.proposer?.metadata?.url || '';
      // The peer names its own URL; the Verify API says where it really is.
      const wcVerify = assessWcVerification(proposal.verifyContext);
      if (wcVerify.state === 'scam') {
        await wcService.rejectSession(proposalData.id, 'Website flagged as malicious');
        return;
      }

      // Blacklist check: WC pairing had no equivalent of the tab-navigation
      // blacklist scan (handleBlacklisted above) — a malicious dApp's WC
      // metadata was never checked, unlike a malicious website's URL. Scans the
      // attested origin too when it differs from the claimed one.
      for (const scanTarget of wcScanTargets(peerUrl, wcVerify)) {
        try {
          const websiteProtectionEnabled = walletStore.config?.websiteProtection !== undefined
            ? walletStore.config.websiteProtection : true;
          if (websiteProtectionEnabled) {
            const scanResponse = await urlScan(scanTarget);
            const verdict = await scanResponse.json();
            if (verdict === 'blacklist') {
              await wcService.rejectSession(proposalData.id, 'Website flagged as malicious');
              return;
            }
          }
        } catch {
          // Scan failure must not block legitimate pairing — fail open, same
          // as handleBlacklisted's catch-all for tab navigation.
        }
      }

      const useMiniGero = miniGeroPorts.size > 0;
      console.log(`🔗 WC proposal routing: ${useMiniGero ? 'mini-gero panel' : 'popup'} (miniGeroPorts=${miniGeroPorts.size})`);
      // PopupHeader scans the attested origin. The proposal itself travels over the popup port.
      const openProposalPopup = async (): Promise<boolean> => {
        const q = new URLSearchParams({ website: peerUrl || 'WalletConnect', ...wcVerificationQuery(wcVerify) });
        const popupURL = chrome.runtime.getURL(`index.html#/${POPUP.wcSessionProposal}?${q.toString()}`);
        const tab = await focusOrCreatePopup(popupURL, 470, 600);
        const popupResponse = await Messaging.sendToPopupInternal(tab.id, { data: { ...proposalData, wcVerify } }) as { data?: { approved?: boolean } };
        return !!popupResponse?.data?.approved;
      };
      const approved = await requestProposalDecision(
        useMiniGero ? () => sendToMiniGero('wcSessionProposal', { ...proposalData, website: peerUrl || 'WalletConnect', wcVerify }, undefined) : undefined,
        openProposalPopup,
      );

      if (approved) {
        // Build accounts from current wallet
        const loggedWallet = WalletStore.state.loggedWallet;
        if (!loggedWallet) {
          await wcService.rejectSession(proposalData.id, 'No wallet logged in');
          return;
        }
        const verdict = assessProposal(proposalData, loggedWallet);
        if (!verdict.canApprove) {
          console.log('🔗 WC proposal refused:', verdict.reason);
          await wcService.rejectSession(proposalData.id, `Unsupported chains (${verdict.reason})`);
          return;
        }

        const accounts: { cardano?: string[]; bitcoin?: string[] } = {};
        let sessionProperties: Record<string, string> | undefined;
        if (loggedWallet.chain === Blockchain.CARDANO) {
          accounts.cardano = [loggedWallet.baseAddress];
        } else if (loggedWallet.chain === Blockchain.BITCOIN) {
          const walletBg = walletManager.getWallet();
          if (!walletBg || walletBg.id !== loggedWallet.id) throw new Error('Wallet not available');
          // The first address: the session's identity, which stays while the coins move on
          accounts.bitcoin = [walletBg.baseAddress];
          sessionProperties = { bip122_getAccountAddresses: JSON.stringify(await walletBg.bitcoinAccountAddresses()) };
        }

        const session = await wcService.approveSession(proposalData.id, accounts, loggedWallet.chain, loggedWallet.network, sessionProperties);
        if (sessionProperties) void announceWcBitcoinAddresses(wcService, session.topic);
        answered = true;
        result = 'connected';
        await updateStore();
      } else {
        answered = true;
        await wcService.rejectSession(proposalData.id, 'User rejected');
        result = 'rejected';
      }
    } catch (e) {
      console.error('WC session proposal handling failed:', e instanceof Error ? e.name : typeof e);
      if (!answered) {
        try { await wcService.rejectSession(proposal.params.id, 'Internal error'); } catch { /* expired */ }
      }
    } finally {
      report?.(result);
    }
  };

  // Routes one WC session-request (signing) through the mini-gero panel if
  // one's connected, reusing the SAME port methods (signTx/signData/
  // btcSignPsbt/btcSignMessage) an injected dApp's request would use — same
  // rendering, different origin metadata — falling back to the existing
  // popup fallback (fakeRequest + focusOrCreatePopup) when no panel is open,
  // since a tabless relay event can never open one itself.
  async function routeWcSigningRequest(
    portMethod: 'signTx' | 'signData' | 'btcSignPsbt' | 'btcSignMessage',
    data: Record<string, unknown>,
    topic: string,
    id: number,
    popupRoute: string,
    popupSize: [number, number],
    /** The request's CAIP-2 chain: the release re-check requires it to stay the wallet's own. */
    chainId: string,
    /** The Verify API verdict on this request's origin, shown with the claimed domain. */
    wcVerify: WcVerification,
    /** Turns what the approval screen returned into the answer (Bitcoin: checks and may broadcast it) */
    finish: (approved: unknown) => Promise<unknown> = async (approved) => approved,
  ): Promise<void> {
    const session = wcService.getSessionForTopic(topic) as { peer?: { metadata?: { url?: string; icons?: string[] } } } | null;
    const peerMeta = session?.peer?.metadata;
    // Both approval screens stop offering to sign once the dApp stopped waiting
    const wcExpiresAt = wcService.requestExpiresAt(topic, id);
    const payload = { ...data, website: peerMeta?.url || 'WalletConnect', favIconUrl: peerMeta?.icons?.[0], wcVerify, wcExpiresAt };
    // The wallet this request was authorized for (onSessionRequest checked it).
    const walletAtRequest = WalletStore.state.loggedWallet ? { ...WalletStore.state.loggedWallet } : null;
    // Release a signature only if that authorization still holds now: the
    // session is live and approves the same, unlocked wallet. Otherwise the
    // peer gets an error and never sees the signature.
    const release = async (result: unknown) => releaseApproved(result, {
      authorized: () => authorizationStillHolds(wcService.getSessionForTopic(topic), walletAtRequest, WalletStore.state.loggedWallet, walletStore.isLocked, chainId),
      pending: () => wcService.isRequestPending(topic, id),
      finish,
      succeed: (answer) => wcService.respondSuccess(topic, id, answer),
      fail: (message) => wcService.respondError(topic, id, 4100, message),
      tellUser: (key) => void notifyWalletConnect(key),
    });

    // The side panel cannot reach a hardware wallet for a Bitcoin transaction; the popup can
    const needsPopup = portMethod === 'btcSignPsbt' && isBitcoinHardwareType(walletAtRequest?.type);
    if (miniGeroPorts.size > 0 && !needsPopup) {
      let response: BackgroundResponse;
      try {
        response = await sendToMiniGero(portMethod, payload, undefined);
      } catch (err) {
        await wcService.respondError(topic, id, 4001, errorMessage(err) || 'User rejected');
        return;
      }
      // Outside the catch above: an approved request is never answered as rejected
      await release(response.data);
      return;
    }

    const fakeRequest = { id: `wc-${id}`, data: payload, origin: 'WalletConnect', send: { tab: { id: -1 } } };
    // The peer's claimed site, labelled as a WalletConnect claim with its verdict.
    const popupQuery = new URLSearchParams({
      website: peerMeta?.url || 'WalletConnect',
      ...wcVerificationQuery(wcVerify),
      ...(wcExpiresAt !== undefined && { wcExpires: String(wcExpiresAt) }),
    });
    const popupURL = chrome.runtime.getURL(`index.html#/${popupRoute}?${popupQuery.toString()}`);
    const tab = await focusOrCreatePopup(popupURL, popupSize[0], popupSize[1]);
    const response = await Messaging.sendToPopupInternal(tab.id, fakeRequest) as BackgroundResponse;
    if (response.data !== undefined) {
      await release(response.data);
    } else {
      const errInfo = (response.error as { info?: string } | undefined)?.info;
      await wcService.respondError(topic, id, 4001, errInfo || 'User rejected');
    }
  }

  // ---- Session Request → route to appropriate handler ----
  wcService.onSessionRequest = async (event) => {
    const { topic, params, id } = event;
    const { request: wcRequest, chainId } = params;
    const method = wcRequest.method;
    const wcVerify = assessWcVerification(event.verifyContext);

    try {
      if (wcVerify.state === 'scam') {
        await wcService.respondError(topic, id, 4100, 'Request flagged as malicious');
        return;
      }

      const loggedWallet = WalletStore.state.loggedWallet;
      if (!loggedWallet) {
        await wcService.respondError(topic, id, 4100, 'No wallet logged in');
        return;
      }

      // The session was approved for one wallet's accounts. After a wallet
      // switch, refuse rather than answer with a wallet the peer never got.
      // Full CAIP-10 identity (chain + network + address) and the request's chainId:
      // the same address on another network is not the account the peer approved.
      if (!sessionAuthorizesWallet(wcService.getSessionForTopic(topic), loggedWallet, chainId)) {
        await wcService.respondError(topic, id, 4100, 'Unauthorized: the active wallet is not the one connected to this session');
        return;
      }

      // Wallet reads stay closed behind the lock screen, as on the injected connector (refuseWhileLocked).
      if (walletStore.isLocked && refusedWhileLocked(method)) {
        await wcService.respondError(topic, id, 4100, 'Wallet is locked');
        return;
      }

      const { isCardanoChain, isBitcoinChain } = await import('@/services/walletConnect/chainUtils');

      // ---- Cardano read-only methods ----
      if (isCardanoChain(chainId)) {
        switch (method) {
          case 'cardano_getBalance': {
            const collateral = WalletStore.state.collateral;
            const utxos = WalletStore.state.utxos;
            const balance = getBalance(utxos as Cardano.Utxo[], collateral);
            await wcService.respondSuccess(topic, id, balance.toCbor());
            return;
          }
          case 'cardano_getNetworkId': {
            const netId = networks.resolveNetworkId(loggedWallet.chain, loggedWallet.network);
            await wcService.respondSuccess(topic, id, netId);
            return;
          }
          case 'cardano_getUtxos': {
            const answer = cardanoUtxosAnswer(wcRequest.params, WalletStore.state.utxos as Cardano.Utxo[], WalletStore.state.collateral);
            if ('error' in answer) await wcService.respondError(topic, id, ANSWER_FAILED_CODE, answer.error);
            else await wcService.respondSuccess(topic, id, answer.result);
            return;
          }
          case 'cardano_getCollateral': {
            const storedUtxos = WalletStore.state.utxos as Cardano.Utxo[];
            const wcParams = wcRequest.params || {};
            // getCollateral is async (Pass-2 lends from the Nexus pool); it must
            // be awaited or the dApp receives a serialized pending Promise ({}).
            // WalletConnect dApp origins aren't resolved here, so the shared-pool
            // fallback is disabled for WC in v1 (trusted-dApp gate can't be
            // evaluated) — WC dApps still get the user's own collateral.
            const result = await getCollateral(wcParams, storedUtxos, { allowNexusFallback: false });
            await wcService.respondSuccess(topic, id, result);
            return;
          }
          case 'cardano_getUsedAddresses': {
            const keys = WalletStore.state.keys;
            const wcParams = wcRequest.params || {};
            const result = getUsedAddresses(keys, wcParams.paginate);
            await wcService.respondSuccess(topic, id, result);
            return;
          }
          case 'cardano_getUnusedAddresses': {
            const keys = WalletStore.state.keys;
            const result = getUnusedAddresses(loggedWallet.publicKey, loggedWallet.chain, loggedWallet.network, keys);
            await wcService.respondSuccess(topic, id, result);
            return;
          }
          case 'cardano_getChangeAddress': {
            const addr = Cardano.Address.fromBech32(loggedWallet.baseAddress).toBytes();
            await wcService.respondSuccess(topic, id, addr);
            return;
          }
          case 'cardano_getRewardAddresses': {
            const address = getRewardAddress(loggedWallet.publicKey, loggedWallet.chain, loggedWallet.network);
            await wcService.respondSuccess(topic, id, [address.toBytes()]);
            return;
          }
          case 'cardano_getRewardAddress': {
            const address = getRewardAddress(loggedWallet.publicKey, loggedWallet.chain, loggedWallet.network);
            await wcService.respondSuccess(topic, id, address.toBytes());
            return;
          }
          case 'cardano_submitTx': {
            const txCbor = wcRequest.params?.tx || wcRequest.params;
            const outcome = await submitCardanoTx({
              cbor: txCbor,
              walletId: loggedWallet.id,
              network: loggedWallet.network,
              defaultSubmit: fromFetchSubmit(() => submitTx(txCbor, loggedWallet.chain, loggedWallet.network)),
            });
            if (outcome.ok === true) {
              await wcService.respondSuccess(topic, id, outcome.body);
            } else {
              // statusText is "Bad Gateway" at best -- the node's reason is in the body.
              await wcService.respondError(topic, id, 4100, describeRoutedFailure(outcome));
            }
            return;
          }
          case 'cardano_signTx': {
            const wcParams = wcRequest.params || {};
            const wcTx = wcParams.tx || wcParams;
            const wcSignRefusal = dappSignRefusal(wcTx);
            if (wcSignRefusal) {
              void usageWorker.error('dapp_sign_refused');
              await wcService.respondError(topic, id, 4100, wcSignRefusal);
              return;
            }
            // Not refused for a market touch: the approval screen previews it, and the worker
            // holds a pass for exactly this CBOR until the request is answered (CIP-30 signTx).
            const dropMarketPass = openDappMarketPass(walletManager.getWallet(), wcTx);
            try {
              await routeWcSigningRequest(
                'signTx',
                { tx: wcTx, partialSign: wcParams.partialSign, origin: 'WalletConnect' },
                topic, id, POPUP.signTx, [470, 852], chainId, wcVerify,
              );
            } finally {
              dropMarketPass();
            }
            return;
          }
          case 'cardano_signData': {
            const wcParams = wcRequest.params || {};
            const wcRefused = signDataRefusal(wcParams.payload);
            if (wcRefused) {
              await wcService.respondError(topic, id, 4100,
                wcRefused === 'invalid' ? INVALID_SIGN_DATA_PAYLOAD_MESSAGE : RESERVED_SIGN_DATA_MESSAGE);
              return;
            }
            await routeWcSigningRequest(
              'signData',
              { address: wcParams.addr || wcParams.address, payload: wcParams.payload, origin: 'WalletConnect' },
              topic, id, POPUP.dappSignData, [470, 600], chainId, wcVerify,
            );
            return;
          }
        }
      }

      // ---- Bitcoin methods ----
      if (isBitcoinChain(chainId)) {
        const walletBg = walletManager.getWallet();
        if (!walletBg || walletBg.id !== loggedWallet.id) {
          await wcService.respondError(topic, id, 4100, 'Wallet not available');
          return;
        }
        const plan = await planWcBitcoinRequest(method, wcRequest.params, wcBitcoinDeps(walletBg));
        // Planning asks the network for fees: the wallet may have been switched meanwhile
        if (walletManager.getWallet() !== walletBg || !sessionAuthorizesWallet(wcService.getSessionForTopic(topic), walletStore.loggedWallet, chainId)) {
          await wcService.respondError(topic, id, 4100, 'Unauthorized: the active wallet changed');
          return;
        }
        // ... or locked
        if (walletStore.isLocked && refusedWhileLocked(method)) {
          await wcService.respondError(topic, id, 4100, 'Wallet is locked');
          return;
        }
        if (plan.kind === 'answer') {
          await wcService.respondSuccess(topic, id, plan.result);
        } else if (plan.kind === 'error') {
          await wcService.respondError(topic, id, plan.code, plan.message);
        } else {
          const popupRoute = plan.portMethod === 'btcSignPsbt' ? POPUP.bitcoinSignPsbt : POPUP.bitcoinSignMessage;
          await routeWcSigningRequest(
            plan.portMethod, plan.payload,
            topic, id, popupRoute, [470, 600], chainId, wcVerify, plan.finish,
          );
        }
        return;
      }

      // Unknown method
      await wcService.respondError(topic, id, 4200, `Method not supported: ${method}`);
    } catch (e) {
      console.error('❌ WC session request handling failed:', e);
      // OX Agent: [javascript-sensitive-data-protection] the dApp gets a fixed text, never the wallet's own error
      try { await wcService.respondError(topic, id, 4100, 'The request could not be completed'); } catch {}
    }
  };

  // ---- Session Delete → update store ----
  wcService.onSessionDelete = async () => {
    await updateStore();
  };
}

app.addToOptions(MessageTypes.WC_PAIR, async (request, sendResponse) => {
  const deepLink = !isOwnExtensionPageSender(request.send, ownExtension());
  const fail = (error: string) => {
    if (deepLink) void notifyWalletConnect(pairErrorKey(error));
    sendResponse({ id: request.id, data: { success: false, error }, target: TARGET, sender: SENDER.extension });
  };
  let cancel: (() => void) | undefined;
  try {
    if (refuseSettingsWhileLocked(request, sendResponse)) {
      if (deepLink) void notifyWalletConnect(pairErrorKey('locked'));
      return;
    }
    if (!(await isWalletConnectEnabled())) return fail(WC_ERROR.DISABLED);
    const { walletConnectService } = await import('@/services/walletConnect/walletConnect.service');
    if (!walletConnectService.initialized) {
      await walletConnectService.initialize();
      setupWalletConnectCallbacks(walletConnectService);
    }
    const uri = request.data.uri;
    cancel = wcPairings.start(uri, pairingReporter(deepLink ? undefined : request.id));
    await walletConnectService.pair(uri);
    sendResponse({ id: request.id, data: { success: true }, target: TARGET, sender: SENDER.extension });
  } catch (error) {
    cancel?.();
    fail(wcErrorCode(error));
  }
});

app.addToOptions(MessageTypes.WC_APPROVE_SESSION, async (request, sendResponse) => {
  try {
    if (refuseSettingsWhileLocked(request, sendResponse)) return;
    const { walletConnectService } = await import('@/services/walletConnect/walletConnect.service');
    const { default: WCStore } = await import('@/stores/walletConnectStore');
    const { id, accounts, chain, network } = request.data;
    const session = await walletConnectService.approveSession(id, accounts, chain, network);
    WCStore.setActiveSessions(walletConnectService.getActiveSessions());
    sendResponse({ id: request.id, data: { success: true, session }, target: TARGET, sender: SENDER.extension });
  } catch (error) {
    sendResponse({ id: request.id, data: { success: false, error: getErrorMessage(error) }, target: TARGET, sender: SENDER.extension });
  }
});

app.addToOptions(MessageTypes.WC_REJECT_SESSION, async (request, sendResponse) => {
  try {
    const { walletConnectService } = await import('@/services/walletConnect/walletConnect.service');
    await walletConnectService.rejectSession(request.data.id, request.data.reason);
    sendResponse({ id: request.id, data: { success: true }, target: TARGET, sender: SENDER.extension });
  } catch (error) {
    sendResponse({ id: request.id, data: { success: false, error: getErrorMessage(error) }, target: TARGET, sender: SENDER.extension });
  }
});

app.addToOptions(MessageTypes.WC_DISCONNECT_SESSION, async (request, sendResponse) => {
  try {
    const { walletConnectService } = await import('@/services/walletConnect/walletConnect.service');
    const { default: WCStore } = await import('@/stores/walletConnectStore');
    await walletConnectService.disconnectSession(request.data.topic);
    WCStore.setActiveSessions(walletConnectService.getActiveSessions());
    sendResponse({ id: request.id, data: { success: true }, target: TARGET, sender: SENDER.extension });
  } catch (error) {
    sendResponse({ id: request.id, data: { success: false, error: getErrorMessage(error) }, target: TARGET, sender: SENDER.extension });
  }
});

app.addToOptions(MessageTypes.WC_GET_SESSIONS, async (request, sendResponse) => {
  try {
    const { walletConnectService } = await import('@/services/walletConnect/walletConnect.service');
    const sessions = walletConnectService.getActiveSessions();
    sendResponse({ id: request.id, data: { success: true, sessions }, target: TARGET, sender: SENDER.extension });
  } catch (error) {
    sendResponse({ id: request.id, data: { success: false, error: getErrorMessage(error) }, target: TARGET, sender: SENDER.extension });
  }
});

// ====== CIP-45 (peer-to-peer dApp bridge) ======

async function isCip45Enabled(): Promise<boolean> {
  // Build-time default; an explicit value in the mirror still wins.
  const buildDefault = import.meta.env['VITE_CIP45_DEFAULT_ENABLED'] === 'true';
  try {
    const flags = await readFeatureFlagMirror();
    if (typeof flags['isCip45Enabled'] === 'boolean') {
      return flags['isCip45Enabled'];
    }
    return buildDefault;
  } catch {
    return buildDefault;
  }
}

app.addToOptions(MessageTypes.CIP45_UPDATE_SESSION, async (request, sendResponse) => {
  try {
    const { status, session } = request.data as { status: 'idle' | 'connecting' | 'connected' | 'disconnected'; session?: Cip45Session };
    if (status !== 'connected' || !session) throw new Error('Missing CIP-45 session');
    cip45Authorization.activate(cip45Owner(request.send), session.authorization);
    Cip45Store.setSession(status, session ?? null);
    sendResponse({ id: request.id, data: { success: true }, target: TARGET, sender: SENDER.extension });
  } catch (error) {
    sendResponse({ id: request.id, data: { success: false, error: getErrorMessage(error) }, target: TARGET, sender: SENDER.extension });
  }
  return true;
});

app.addToOptions(MessageTypes.CIP45_BEGIN_SESSION, async (request, sendResponse) => {
  let authorization: Cip45Authorization | undefined;
  if (refuseSettingsWhileLocked(request, sendResponse)) return true;
  try {
    const { context, dappPeerId } = request.data as { context: Cip45WalletContext; dappPeerId: string };
    authorization = cip45Authorization.begin(cip45Owner(request.send), context, dappPeerId);
    if (!(await isCip45Enabled())) throw new Error('CIP-45 is disabled');
    cip45Authorization.assert(authorization, cip45Owner(request.send), false);
    sendResponse({ data: { success: true, authorization } });
  } catch (error) {
    if (authorization) cip45Authorization.revoke(cip45Owner(request.send), authorization);
    sendResponse({ data: { success: false, error: getErrorMessage(error) } });
  }
  return true;
});

app.addToOptions(MessageTypes.CIP45_END_SESSION, (request, sendResponse) => {
  cip45Authorization.revoke(cip45Owner(request.send), request.data.authorization);
  Cip45Store.clearSession(request.data.authorization?.sessionId);
  sendResponse({ data: { success: true } });
});

app.addToOptions(MessageTypes.CIP45_VALIDATE_SESSION, async (request, sendResponse) => {
  try {
    if (!(await isCip45Enabled())) throw new Error('CIP-45 is disabled');
    cip45Authorization.assert(request.data.authorization);
    sendResponse({ data: { success: true } });
  } catch (error) {
    sendResponse({ data: { success: false, error: getErrorMessage(error) } });
  }
  return true;
});

/**
 * Route one CIP-45 signing request through the mini-gero panel if connected
 * (tabless, exactly like WalletConnect's routeWcSigningRequest), else the
 * standalone approval popup. Returns the approval result; throws on rejection.
 */
async function routeCip45SigningRequest(
  portMethod: 'signTx' | 'signData',
  request: Record<string, unknown>,
  popupRoute: string,
  popupSize: [number, number],
): Promise<unknown> {
  assertCip45SigningRequest(request);
  // `website` is what the peer says about itself; both approval surfaces must say so.
  const data: Record<string, unknown> = { ...request, peerNamedSite: true };
  if (miniGeroPorts.size > 0) {
    const response = await sendToMiniGero(portMethod, data, undefined);
    return response.data;
  }

  const fakeRequest = { id: `cip45-${crypto.randomUUID()}`, data, origin: 'CIP-45', send: { tab: { id: -1 } } };
  const query = new URLSearchParams({ website: String(data['website'] ?? 'CIP-45'), peerNamed: '1' });
  const popupURL = chrome.runtime.getURL(`index.html#/${popupRoute}?${query}`);
  const tab = await focusOrCreatePopup(popupURL, popupSize[0], popupSize[1]);
  const response = await Messaging.sendToPopupInternal(tab.id, fakeRequest) as BackgroundResponse;
  if (response.data !== undefined) return response.data;
  const errInfo = (response.error as { info?: string } | undefined)?.info;
  throw new Error(errInfo || 'User rejected');
}

app.addToOptions(MessageTypes.CIP45_INVOKE, async (request, sendResponse) => {
  const reply = (data: { success: boolean; result?: unknown; error?: unknown }) => {
    if (data.success) cip45Authorization.assert(request.data.authorization, cip45Owner(request.send));
    sendResponse({ id: request.id, data, target: TARGET, sender: SENDER.extension });
  };
  const fail = (code: number, info: string) => reply({ success: false, error: { code, info } });

  try {
    if (!(await isCip45Enabled())) {
      fail(APIError.Refused.code, 'CIP-45 is disabled');
      return true;
    }

    const { method, params = {}, dapp, authorization } = request.data as {
      authorization: Cip45Authorization;
      method: string;
      params?: {
        amount?: string;
        paginate?: Paginate;
        tx?: string;
        partialSign?: boolean;
        addr?: string;
        payload?: string;
      };
      dapp?: { name?: string; url?: string };
    };

    cip45Authorization.assert(authorization, cip45Owner(request.send));

    const loggedWallet = WalletStore.state.loggedWallet;
    if (!loggedWallet) {
      fail(APIError.Refused.code, 'No wallet logged in');
      return true;
    }
    // CIP-45 is a Cardano dApp bridge — Cardano wallets only.
    if (loggedWallet.chain !== Blockchain.CARDANO) {
      fail(APIError.Refused.code, 'CIP-45 supports Cardano wallets only');
      return true;
    }

    switch (method) {
      case 'getNetworkId': {
        reply({ success: true, result: networks.resolveNetworkId(loggedWallet.chain, loggedWallet.network) });
        break;
      }
      case 'getBalance': {
        const balance = getBalance(WalletStore.state.utxos as Cardano.Utxo[], WalletStore.state.collateral);
        reply({ success: true, result: balance.toCbor() });
        break;
      }
      case 'getUtxos': {
        const converted = getUtxos(params.amount, params.paginate, WalletStore.state.utxos as Cardano.Utxo[], WalletStore.state.collateral);
        reply({ success: true, result: converted ? converted.map(u => u.toCbor()) : null });
        break;
      }
      case 'getCollateral': {
        const result = await getCollateral(params, WalletStore.state.utxos as Cardano.Utxo[], { allowNexusFallback: false });
        reply({ success: true, result });
        break;
      }
      case 'getUsedAddresses': {
        reply({ success: true, result: getUsedAddresses(WalletStore.state.keys, params.paginate) });
        break;
      }
      case 'getUnusedAddresses': {
        reply({ success: true, result: getUnusedAddresses(loggedWallet.publicKey, loggedWallet.chain, loggedWallet.network, WalletStore.state.keys) });
        break;
      }
      case 'getChangeAddress': {
        reply({ success: true, result: Cardano.Address.fromBech32(loggedWallet.baseAddress).toBytes() });
        break;
      }
      case 'getRewardAddresses': {
        const address = getRewardAddress(loggedWallet.publicKey, loggedWallet.chain, loggedWallet.network);
        reply({ success: true, result: [address.toBytes()] });
        break;
      }
      case 'submitTx': {
        const outcome = await submitCardanoTx({
          cbor: params.tx,
          walletId: loggedWallet.id,
          network: loggedWallet.network,
          defaultSubmit: fromFetchSubmit(() => submitTx(params.tx, loggedWallet.chain, loggedWallet.network)),
        });
        if (outcome.ok === true) {
          reply({ success: true, result: outcome.body });
        } else {
          // Same as the WalletConnect and CIP-30 paths: report the node's own reason
          // or explain that the outcome is unknown, instead of a bare status phrase.
          fail(TxSendError.Failure.code, describeRoutedFailure(outcome));
        }
        break;
      }
      case 'signTx': {
        // The same entry refusal as CIP-30 signTx, before the approval UI opens.
        const signRefusal = dappSignRefusal(params.tx);
        if (signRefusal) {
          void usageWorker.error('dapp_sign_refused');
          fail(APIError.Refused.code, signRefusal);
          break;
        }
        // Not refused for a market touch: the approval screen previews it, and the worker holds
        // a pass for exactly this CBOR until the request is answered (CIP-30 signTx).
        const dropMarketPass = openDappMarketPass(walletManager.getWallet(), params.tx);
        try {
          const result = await routeCip45SigningRequest(
            'signTx',
            { tx: params.tx, partialSign: params.partialSign, cip45Authorization: authorization, origin: 'CIP-45', website: dapp?.url || 'CIP-45' },
            POPUP.signTx, [470, 852],
          );
          cip45Authorization.assert(authorization, cip45Owner(request.send));
          reply({ success: true, result });
        } catch (err) {
          fail(TxSignError.UserDeclined.code, getErrorMessage(err) || TxSignError.UserDeclined.info);
        } finally {
          dropMarketPass();
        }
        break;
      }
      case 'signData': {
        const cip45Refused = signDataRefusal(params.payload);
        if (cip45Refused === 'invalid') {
          fail(APIError.InvalidRequest.code, INVALID_SIGN_DATA_PAYLOAD_MESSAGE);
          break;
        }
        if (cip45Refused === 'reserved') {
          fail(APIError.Refused.code, RESERVED_SIGN_DATA_MESSAGE);
          break;
        }
        try {
          const result = await routeCip45SigningRequest(
            'signData',
            { address: params.addr, payload: params.payload, cip45Authorization: authorization, origin: 'CIP-45', website: dapp?.url || 'CIP-45' },
            POPUP.dappSignData, [470, 600],
          );
          cip45Authorization.assert(authorization, cip45Owner(request.send));
          reply({ success: true, result });
        } catch (err) {
          fail(DataSignError.UserDeclined.code, getErrorMessage(err) || DataSignError.UserDeclined.info);
        }
        break;
      }
      default:
        fail(APIError.InternalError.code, `Method not supported: ${method}`);
    }
  } catch (e) {
    console.error('❌ CIP-45 invoke failed:', e);
    fail(APIError.InternalError.code, getErrorMessage(e));
  }
  return true;
});

/**
 * Persist a re-derived Midnight publicKey JSON for an existing Midnight wallet.
 * The browser context runs the SDK derivation (ledger-v8 WASM doesn't run in
 * service workers), then ships the resulting `{ unshielded, shielded, dust }`
 * JSON here so the BG can update the wallet record + propagate to walletStore.
 *
 * The expected request shape: `{ walletId: number; publicKey: string }`.
 * Caller is responsible for having already verified the user's password (the
 * derivation requires decrypting the mnemonic — if that succeeds the password
 * was valid, no separate VERIFY_SPENDING_PASSWORD call is needed).
 */
app.addToOptions(MessageTypes.UPDATE_MIDNIGHT_PUBLIC_KEY, async (request, sendResponse) => {
  try {
    const { walletId, publicKey: suppliedPublicKey } = request.data || {};
    if (typeof walletId !== 'number' || typeof suppliedPublicKey !== 'string' || !suppliedPublicKey) {
      throw new Error('walletId and publicKey are required');
    }
    // Whatever the page sends, the zswap viewing key is never stored (PRIV-01).
    const { stripViewingKeyFromPublicKey } = await import('@/chains/midnight/midnightRecordScrub');
    const publicKey = stripViewingKeyFromPublicKey(suppliedPublicKey);
    const { getDb } = await import('@/db/gero-db');
    const db = await getDb();
    // Refreshed addresses stay the record's own account: an added account's must
    // not become another account's, which would then be signed for in its name.
    const stored = await db['wallets'].get(walletId) as { chain?: string; publicKey?: string } | undefined;
    if (stored?.chain !== Blockchain.MIDNIGHT) throw new Error('Not a Midnight wallet');
    if (!canReplaceWalletKey(Blockchain.MIDNIGHT, stored.publicKey, publicKey)) {
      throw new Error('These addresses belong to another account');
    }
    await db['wallets'].update(walletId, { publicKey });

    // Refresh the live walletBg if this is the currently logged-in wallet so
    // subsequent code paths (sync, signing) see the new addresses without
    // requiring a re-login.
    const walletBg = walletManager.getWallet();
    if (walletBg && walletBg.id === walletId) {
      walletBg.publicKey = publicKey;
      try {
        const parsed = JSON.parse(publicKey);
        if (parsed && typeof parsed === 'object' && parsed.unshielded) {
          walletBg.baseAddress = parsed.unshielded;
        }
      } catch { /* publicKey shape mismatch — DB still updated; next login will pick up. */ }
      WalletStore.setLoggedWallet({ ...walletBg });
    }

    sendResponse({
      id: request.id,
      data: { success: true },
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (error) {
    sendResponse({
      id: request.id,
      data: { success: false, error: getErrorMessage(error) },
      target: TARGET,
      sender: SENDER.extension,
    });
  }
});

/**
 * Midnight: sign a list of intent-hash segments with the user's role-derived
 * key. Used by the Midnight send pipeline (see `services/midnight-tx.service`).
 * Mnemonic decryption + signing happen entirely inside `walletBg.signMidnightSegments`;
 * this handler is a thin transport.
 *
 * Request shape: `{ segments: MidnightSegmentToSign[]; password?: string;
 *                   prfSecret?: number[] /* serialized Uint8Array * / }`.
 */
app.addToOptions(MessageTypes.SIGN_MIDNIGHT_SEGMENTS, async (request, sendResponse) => {
  try {
    const walletBg = walletManager.getWallet();
    if (!walletBg) throw new Error('No wallet logged in');
    const { segments, password, prfSecret, unprovenTxHex, dustReceiverAddressBech32 } = request.data || {};
    if (!Array.isArray(segments)) throw new Error('segments[] is required');
    if (dustReceiverAddressBech32 !== undefined && typeof dustReceiverAddressBech32 !== 'string') {
      throw new Error('dustReceiverAddressBech32 must be a string');
    }
    const prfBytes = prfSecret ? new Uint8Array(prfSecret) : undefined;
    const signatures = await walletBg.signMidnightSegments(segments, password, prfBytes, unprovenTxHex, dustReceiverAddressBech32);
    sendResponse({
      id: request.id,
      data: { success: true, signatures },
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (error) {
    sendResponse({
      id: request.id,
      data: { success: false, error: getErrorMessage(error) },
      target: TARGET,
      sender: SENDER.extension,
    });
  }
});

/**
 * Midnight: DUST-balance + sign the unproven unshielded NIGHT-transfer tx
 * Nexus built. With `proving` (`{ device: true }` in Gero Cloud mode, or the
 * user's proof server) it also proves + binds here, and the page submits the
 * finished tx to /tx/submit-proven. Without it the tx is returned
 * signed-but-unproven for Gero Cloud's /tx/finalize (the one-off fallback).
 *
 * Request shape: `{ unprovenTxHex: string, ttlMs: number, intendedOutputs,
 *                   proving?, sponsor?, password?: string, prfSecret?: number[] }`.
 * Response: `{ success: true, signedTxHex, proven, ledgerTxHash?, txIdentifiers? }` —
 * `ledgerTxHash` only when `proving` made this handler prove + bind locally,
 * since only then is the finalized object in hand (see midnightTxHash.ts);
 * `txIdentifiers` lets the page find the tx on chain if the submit reply is lost.
 */
app.addToOptions(
  MessageTypes.BALANCE_AND_SIGN_MIDNIGHT_UNSHIELDED_TX,
  async (request, sendResponse) => {
    const secretBuffers: Uint8Array[] = [];
    const timer = midnightTimer('worker balance+sign unshielded transfer');
    let outcome: 'ok' | 'failed' = 'failed';
    try {
      const walletBg = walletManager.getWallet();
      if (!walletBg) throw new Error('No wallet logged in');
      if (walletBg.chain !== Blockchain.MIDNIGHT) {
        throw new Error('BALANCE_AND_SIGN_MIDNIGHT_UNSHIELDED_TX called on non-Midnight wallet');
      }
      const network = walletBg.network;
      const { midnightPrivateSessionEpoch } = await import('@/chains/midnight/midnightPrivateSyncSession');
      const assertSession = captureMidnightSigningSession(walletBg.id, network, () => ({
        walletId: walletManager.getWallet()?.id, network: walletManager.getWallet()?.network,
        locked: walletStore.isLocked, epoch: midnightPrivateSessionEpoch(),
      }));
      const { unprovenTxHex, ttlMs, password, prfSecret, sponsor, proving, intendedOutputs } = request.data || {};
      const provingArg = parseProvingRequest(proving);
      if (typeof unprovenTxHex !== 'string' || unprovenTxHex.length === 0) {
        throw new Error('unprovenTxHex is required');
      }
      // What the user asked Nexus to build; walletBg checks Nexus's transaction against it.
      if (!Array.isArray(intendedOutputs) || intendedOutputs.length === 0 || !intendedOutputs.every((o: unknown) =>
        !!o && typeof o === 'object'
        && typeof (o as { address?: unknown }).address === 'string'
        && typeof (o as { amount?: unknown }).amount === 'string'
        && typeof (o as { token?: unknown }).token === 'string')) {
        throw new Error('intendedOutputs[] ({ address, amount, token }) is required');
      }
      if (typeof ttlMs !== 'number' || !Number.isFinite(ttlMs)) {
        throw new Error('ttlMs is required (epoch millis)');
      }
      const prfBytes = prfSecret ? new Uint8Array(prfSecret) : undefined;
      if (prfBytes) secretBuffers.push(prfBytes);
      // Optional DUST sponsor: another wallet the user owns pays the fee.
      // Crossing the message boundary, so shape-check it here rather than
      // trusting the sender — walletBg re-checks eligibility (chain, network,
      // not-self) before any decryption happens.
      let sponsorArg: { walletId: number; password?: string; prfSecret?: Uint8Array } | undefined;
      if (sponsor !== undefined && sponsor !== null) {
        if (typeof sponsor !== 'object') throw new Error('sponsor must be an object');
        const walletId = (sponsor as { walletId?: unknown }).walletId;
        if (typeof walletId !== 'number' || !Number.isInteger(walletId)) {
          throw new Error('sponsor.walletId is required (integer wallet id)');
        }
        const sPassword = (sponsor as { password?: unknown }).password;
        const sPrf = (sponsor as { prfSecret?: unknown }).prfSecret;
        if (sPassword !== undefined && typeof sPassword !== 'string') {
          throw new Error('sponsor.password must be a string');
        }
        if (sPrf !== undefined && !Array.isArray(sPrf)) {
          throw new Error('sponsor.prfSecret must be a byte array');
        }
        sponsorArg = {
          walletId,
          password: sPassword as string | undefined,
          prfSecret: sPrf ? new Uint8Array(sPrf as number[]) : undefined,
        };
      }
      if (sponsorArg?.prfSecret) secretBuffers.push(sponsorArg.prfSecret);
      const { getMidnightEndpoints } = await import('@/chains/midnight/midnightConfig');
      const { readVerifiedMidnightChainIdentity, assertMidnightChainIdentityUnchanged } = await import('@/chains/midnight/midnightChainIdentity');
      // Ledger 9 sends are checked against the chain identity across signing and proving.
      const endpoints = await resolveMidnightLedger(network) === 9 ? getMidnightEndpoints(network) : undefined;
      const identity = endpoints ? await readVerifiedMidnightChainIdentity(endpoints) : undefined;
      timer.lap('ledgerAndIdentity');
      assertSession();
      let signedTxHex = await timer.time('balanceAndSign', () => walletBg.balanceAndSignMidnightUnshieldedTransfer(
        unprovenTxHex,
        ttlMs,
        password,
        prfBytes,
        sponsorArg,
        intendedOutputs,
      ));
      assertSession();
      // Only the wallet-proved path can name the ledger hash here: the proven
      // object is in hand. On the remote path the sidecar reports it instead.
      let ledgerTxHash: string | undefined;
      if (provingArg) {
        const { proveUnshieldedTransfer } = await import('@/chains/midnight/midnightUnshieldedProver');
        const { midnightActions } = await import('@/stores/midnightStore');
        // The send timeline shows the fee proof as its own step (no percentage).
        midnightActions.setSendProgress({ phase: 'proving', percent: -1 });
        try {
          const result = await timer.time('prove', () => proveUnshieldedTransfer({
            sdkNetworkId: network.toLowerCase(), signedTxHex, proving: provingArg,
          }));
          signedTxHex = result.provenTxHex;
          ledgerTxHash = result.ledgerTxHash;
          // The helper says which processor made the proof; the Proof server page shows it.
          if ('helper' in provingArg) {
            midnightActions.recordLocalProvingAttempt({ durationMs: result.proveDurationMs, success: true, ...helperProofProcessor() });
          }
        } catch (error) {
          if ('helper' in provingArg) {
            // Read (and so cleared) even for a failure: the next transaction's row is its own.
            helperProofProcessor();
            midnightActions.recordLocalProvingAttempt({
              durationMs: (error as { durationMs?: number })?.durationMs ?? 0, success: false, error: getErrorMessage(error),
            });
          }
          throw error;
        } finally {
          midnightActions.setSendProgress(null);
        }
      }
      if (identity && endpoints) await assertMidnightChainIdentityUnchanged(endpoints, identity);
      assertSession();
      const txIdentifiers = await midnightTxIdentifiers(signedTxHex, network, !!provingArg);
      timer.lap('identityRecheckAndIds');
      outcome = 'ok';
      sendResponse({
        id: request.id,
        data: { success: true, signedTxHex, proven: !!provingArg, ledgerTxHash, txIdentifiers },
        target: TARGET,
        sender: SENDER.extension,
      });
    } catch (error) {
      sendResponse({
        id: request.id,
        // `buildFailure` marks a failed build (midnightBuildFailure.ts), never a credential error.
        data: { success: false, error: getErrorMessage(error), ...buildFailureReply(error) },
        target: TARGET,
        sender: SENDER.extension,
      });
    } finally { timer.done(outcome); secretBuffers.forEach(bytes => bytes.fill(0)); }
  },
);

/**
 * Gero's fee station: whether a station-paid send can be offered to the logged
 * Midnight wallet. No credential; answers counts and a reason code only.
 */
app.addToOptions(MessageTypes.MIDNIGHT_STATION_STATUS, async (request, sendResponse) => {
  try {
    const walletBg = walletManager.getWallet();
    if (!walletBg || walletBg.chain !== Blockchain.MIDNIGHT) throw new Error('No Midnight wallet logged in');
    // Software wallets only: a watch wallet cannot sign, and Midnight has no hardware wallets.
    const stakeAddress = walletBg.encryptedMnemonic || walletBg.prfEncryptedMnemonic
      ? (await walletBg.getMidnightWalletKeys()).cardanoStakeAddress
      : undefined;
    // Ledger 8 chains have no sealed-merge path.
    const status = await resolveMidnightLedger(walletBg.network) === 9
      ? await midnightStationStatus(walletBg.network, stakeAddress)
      : { available: false, remaining: 0, reason: 'STATION_OFF' as const };
    sendResponse({ id: request.id, data: { success: true, ...status }, target: TARGET, sender: SENDER.extension });
  } catch (error) {
    sendResponse({ id: request.id, data: { success: false, error: getErrorMessage(error) }, target: TARGET, sender: SENDER.extension });
  }
});

/**
 * Gero's fee station, step 1: make sure a voucher is held (issuing the day's
 * batch with the twin stake key when none is), then check, sign and seal the
 * send Nexus built with NO fee.
 *
 * Request: `{ unprovenTxHex, intendedOutputs, password?, prfSecret? }`.
 * Response: `{ success: true, sealedTxHex, txIdentifiers }`. A station refusal
 * answers its code as `error` (midnightStationConfig.ts).
 */
app.addToOptions(MessageTypes.MIDNIGHT_STATION_SEAL, async (request, sendResponse) => {
  const secretBuffers: Uint8Array[] = [];
  const timer = midnightTimer('worker station seal');
  let outcome: 'ok' | 'failed' = 'failed';
  try {
    const walletBg = walletManager.getWallet();
    if (!walletBg || walletBg.chain !== Blockchain.MIDNIGHT) throw new Error('No Midnight wallet logged in');
    const network = walletBg.network;
    const { midnightPrivateSessionEpoch } = await import('@/chains/midnight/midnightPrivateSyncSession');
    const assertSession = captureMidnightSigningSession(walletBg.id, network, () => ({
      walletId: walletManager.getWallet()?.id, network: walletManager.getWallet()?.network,
      locked: walletStore.isLocked, epoch: midnightPrivateSessionEpoch(),
    }));
    const { unprovenTxHex, password, prfSecret, intendedOutputs } = request.data || {};
    if (typeof unprovenTxHex !== 'string' || unprovenTxHex.length === 0) throw new Error('unprovenTxHex is required');
    if (!Array.isArray(intendedOutputs) || intendedOutputs.length === 0 || !intendedOutputs.every((o: unknown) =>
      !!o && typeof o === 'object'
      && typeof (o as { address?: unknown }).address === 'string'
      && typeof (o as { amount?: unknown }).amount === 'string'
      && typeof (o as { token?: unknown }).token === 'string')) {
      throw new Error('intendedOutputs[] ({ address, amount, token }) is required');
    }
    if (password !== undefined && typeof password !== 'string') throw new Error('Invalid spending password');
    if (prfSecret !== undefined && (!Array.isArray(prfSecret) || prfSecret.length !== 32
      || !prfSecret.every((byte: unknown) => typeof byte === 'number' && Number.isInteger(byte) && byte >= 0 && byte <= 255))) {
      throw new Error('Invalid PassKey authorization');
    }
    const prfBytes = prfSecret ? new Uint8Array(prfSecret) : undefined;
    if (prfBytes) secretBuffers.push(prfBytes);

    const { getMidnightEndpoints } = await import('@/chains/midnight/midnightConfig');
    const { readVerifiedMidnightChainIdentity, assertMidnightChainIdentityUnchanged } = await import('@/chains/midnight/midnightChainIdentity');
    const { midnightActions } = await import('@/stores/midnightStore');
    if (await resolveMidnightLedger(network) !== 9) throw new MidnightStationError('STATION_OFF');
    const endpoints = getMidnightEndpoints(network);
    if (!endpoints) throw new MidnightStationError('STATION_OFF');
    // As a normal ledger 9 send: the chain must be the same one across signing.
    const identity = await readVerifiedMidnightChainIdentity(endpoints);
    const stakeAddress = (await walletBg.getMidnightWalletKeys(password, prfBytes)).cardanoStakeAddress;
    if (!stakeAddress) throw new MidnightStationError('NO_TWIN');
    timer.lap('ledgerIdentityKeys');
    assertSession();
    try {
      // Vouchers first: a wallet that is not eligible signs nothing.
      await timer.time('vouchers', () => ensureStationVouchers(network, stakeAddress,
        subject => walletBg.signMidnightStationChallenge(subject, password, prfBytes)));
      assertSession();
      // The timeline's fee step is done; signing follows (useMidnightSendTimeline.ts).
      midnightActions.setSendProgress({ phase: 'syncingDust', percent: 100, detail: '' });
      const sealed = await timer.time('seal', () => walletBg.sealMidnightTransferForStation(unprovenTxHex, password, prfBytes, intendedOutputs));
      await assertMidnightChainIdentityUnchanged(endpoints, identity);
      assertSession();
      // Only what was sealed here, for this wallet, is redeemed (MIDNIGHT_STATION_REDEEM).
      rememberSealedForStation(network, stakeAddress, sealed.identifiers);
      outcome = 'ok';
      sendResponse({
        id: request.id,
        data: { success: true, sealedTxHex: sealed.sealedTxHex, txIdentifiers: sealed.identifiers },
        target: TARGET,
        sender: SENDER.extension,
      });
    } finally {
      midnightActions.setSendProgress(null);
    }
  } catch (error) {
    // No build-failure mark: that tells a dApp approval a decline was the wallet's (midnightBuildFailure.ts),
    // and a station send only ever starts from the wallet's own send screens.
    sendResponse({ id: request.id, data: { success: false, error: getErrorMessage(error) }, target: TARGET, sender: SENDER.extension });
  } finally { timer.done(outcome); secretBuffers.forEach(bytes => bytes.fill(0)); }
});

/**
 * Gero's fee station, step 2: spend one voucher on the sealed bytes. No
 * credential. The request to the station carries no device token. Only a
 * transaction step 1 sealed for this wallet a moment ago is redeemed.
 *
 * Request: `{ sealedTxHex, ttlMs }`.
 * Response: `{ success: true, txHash, ledgerTxHash, status, blockHeight?, remaining }`.
 */
app.addToOptions(MessageTypes.MIDNIGHT_STATION_REDEEM, async (request, sendResponse) => {
  const timer = midnightTimer('worker station redeem');
  let outcome: 'ok' | 'failed' = 'failed';
  try {
    const walletBg = walletManager.getWallet();
    if (!walletBg || walletBg.chain !== Blockchain.MIDNIGHT) throw new Error('No Midnight wallet logged in');
    const { sealedTxHex, ttlMs } = request.data || {};
    if (typeof sealedTxHex !== 'string' || !/^(?:[0-9a-f]{2})+$/i.test(sealedTxHex)) throw new Error('sealedTxHex is required');
    if (typeof ttlMs !== 'number' || !Number.isFinite(ttlMs)) throw new Error('ttlMs is required (epoch millis)');
    const stakeAddress = (await walletBg.getMidnightWalletKeys()).cardanoStakeAddress;
    if (!stakeAddress) throw new MidnightStationError('NO_TWIN');
    // Read from the bytes themselves: the voucher is held for exactly this transaction.
    const identifiers = await midnightTxIdentifiers(sealedTxHex, walletBg.network, true);
    if (!identifiers?.length) throw new MidnightStationError('TX_NOT_ELIGIBLE');
    const result = await timer.time('redeem', () => redeemSealedWithStation(walletBg.network, stakeAddress, sealedTxHex, identifiers, ttlMs));
    outcome = 'ok';
    sendResponse({ id: request.id, data: { success: true, ...result }, target: TARGET, sender: SENDER.extension });
  } catch (error) {
    sendResponse({ id: request.id, data: { success: false, error: getErrorMessage(error) }, target: TARGET, sender: SENDER.extension });
  } finally { timer.done(outcome); }
});

/**
 * Header names a `proving.headers` request may carry — exactly the Arkhia
 * zkPaaS auth pair. An allowlist (rather than pass-through) so a crafted
 * message can't smuggle arbitrary headers (Authorization, Cookie, Host
 * overrides, ...) into the BG's fetch to the proof server.
 */
const PROVING_HEADER_ALLOWLIST = new Set(['x-api-key', 'x-api-secret']);

/**
 * Side panel → background for the DApp Connector's balanceUnsealedTransaction
 * and, with `sealed`, balanceSealedTransaction (the panel has already shown
 * the user what the wallet will add and taken the credential). Returns the
 * sealed tx hex.
 */
app.addToOptions(MessageTypes.BALANCE_MIDNIGHT_CONNECTOR_TX, async (request, sendResponse) => {
  let prfBytes: Uint8Array | undefined;
  try {
    const walletBg = walletManager.getWallet();
    if (!walletBg) throw new Error('No wallet logged in');
    if (walletBg.chain !== Blockchain.MIDNIGHT) throw new Error('BALANCE_MIDNIGHT_CONNECTOR_TX called on non-Midnight wallet');
    const { tx, password, prfSecret, sealed } = request.data || {};
    if (typeof tx !== 'string' || tx.length === 0) throw new Error('tx is required');
    if (sealed !== undefined && typeof sealed !== 'boolean') throw new Error('Invalid sealed flag');
    if (password !== undefined && typeof password !== 'string') throw new Error('Invalid spending password');
    if (prfSecret !== undefined && (!Array.isArray(prfSecret) || prfSecret.length !== 32
      || !prfSecret.every((byte: unknown) => typeof byte === 'number' && Number.isInteger(byte) && byte >= 0 && byte <= 255))) {
      throw new Error('Invalid PassKey authorization');
    }
    prfBytes = prfSecret ? new Uint8Array(prfSecret) : undefined;
    const result = await walletBg.balanceMidnightConnectorTransaction(tx, password, prfBytes, sealed === true);
    sendResponse({ id: request.id, data: { success: true, tx: result.tx }, target: TARGET, sender: SENDER.extension });
  } catch (error) {
    sendResponse({
      id: request.id,
      data: { success: false, error: getErrorMessage(error), ...buildFailureReply(error) },
      target: TARGET,
      sender: SENDER.extension,
    });
  } finally {
    prfBytes?.fill(0);
  }
  return true;
});

/**
 * Side panel → background for the DApp Connector's makeIntent (the panel has
 * shown what the wallet gives and wants and taken the credential). The
 * request is validated again here: the worker builds only what passes the
 * same checks the approval was gated on. Returns the sealed tx hex.
 */
app.addToOptions(MessageTypes.BUILD_MIDNIGHT_CONNECTOR_INTENT, async (request, sendResponse) => {
  let prfBytes: Uint8Array | undefined;
  try {
    const walletBg = walletManager.getWallet();
    if (!walletBg) throw new Error('No wallet logged in');
    if (walletBg.chain !== Blockchain.MIDNIGHT) throw new Error('BUILD_MIDNIGHT_CONNECTOR_INTENT called on non-Midnight wallet');
    const { desiredInputs, desiredOutputs, options, password, prfSecret } = request.data || {};
    await resolveMidnightLedger(walletBg.network);
    const validation = validateConnectorIntentRequest({ desiredInputs, desiredOutputs, options }, walletBg.network);
    if (validation.ok === false) throw new Error(validation.reason);
    if (password !== undefined && typeof password !== 'string') throw new Error('Invalid spending password');
    if (prfSecret !== undefined && (!Array.isArray(prfSecret) || prfSecret.length !== 32
      || !prfSecret.every((byte: unknown) => typeof byte === 'number' && Number.isInteger(byte) && byte >= 0 && byte <= 255))) {
      throw new Error('Invalid PassKey authorization');
    }
    prfBytes = prfSecret ? new Uint8Array(prfSecret) : undefined;
    const { ok: _ok, ...intentRequest } = validation;
    const result = await walletBg.buildMidnightConnectorIntent(intentRequest, password, prfBytes);
    sendResponse({ id: request.id, data: { success: true, tx: result.tx }, target: TARGET, sender: SENDER.extension });
  } catch (error) {
    sendResponse({
      id: request.id,
      data: {
        success: false,
        error: getErrorMessage(error),
        // InsufficientFunds when the wallet cannot give what the intent offers (midnightBuildFailure.ts).
        ...buildFailureReply(error),
      },
      target: TARGET,
      sender: SENDER.extension,
    });
  } finally {
    prfBytes?.fill(0);
  }
  return true;
});

app.addToOptions(MessageTypes.START_MIDNIGHT_PRIVATE_SYNC, async (request, sendResponse) => {
  let prfBytes: Uint8Array | undefined;
  try {
    const wallet = walletManager.getWallet();
    if (!wallet) throw new Error('No wallet logged in');
    const { password, prfSecret } = request.data || {};
    if (password !== undefined && typeof password !== 'string') throw new Error('Invalid spending password');
    if (prfSecret !== undefined && (!Array.isArray(prfSecret) || prfSecret.length !== 32
      || !prfSecret.every((byte: unknown) => typeof byte === 'number' && Number.isInteger(byte) && byte >= 0 && byte <= 255))) {
      throw new Error('Invalid PassKey authorization');
    }
    prfBytes = prfSecret ? new Uint8Array(prfSecret) : undefined;
    await wallet.startMidnightPrivateSync(password, prfBytes);
    // Parked connector balance reads follow the scan from here, whichever
    // surface started it — the prompt may stay open to show progress, or be
    // closed; either way the dApp is answered when the store reports synced.
    privateBalanceGate?.awaitSyncedAll();
    sendResponse({ id: request.id, data: { success: true }, target: TARGET, sender: SENDER.extension });
  } catch {
    sendResponse({ id: request.id, data: { success: false, error: 'Unable to unlock private token synchronization' }, target: TARGET, sender: SENDER.extension });
  } finally { prfBytes?.fill(0); }
});

function parseMidnightSponsor(value: unknown): { walletId: number; password?: string; prfSecret?: Uint8Array } | undefined {
  if (value == null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('sponsor must be an object');
  const sponsor = value as { walletId?: unknown; password?: unknown; prfSecret?: unknown };
  if (!Number.isSafeInteger(sponsor.walletId) || (sponsor.walletId as number) < 0) throw new Error('Invalid sponsor wallet id');
  if (sponsor.password !== undefined && typeof sponsor.password !== 'string') throw new Error('Invalid sponsor password');
  if (sponsor.prfSecret !== undefined && (!Array.isArray(sponsor.prfSecret)
    || sponsor.prfSecret.length !== 32 || !sponsor.prfSecret.every(byte => Number.isInteger(byte) && byte >= 0 && byte <= 255))) {
    throw new Error('Invalid sponsor PRF bytes');
  }
  return {
    walletId: sponsor.walletId as number, password: sponsor.password as string | undefined,
    prfSecret: sponsor.prfSecret ? new Uint8Array(sponsor.prfSecret as number[]) : undefined,
  };
}

/**
 * Validate the optional `proving` field on BUILD_AND_SIGN_MIDNIGHT_SHIELDED_TX
 * requests (WP-P2 local mode; zkPaaS adds `headers`; `{ device: true }` proves
 * on this device, which sends nothing anywhere). This crosses the BG
 * message boundary from browser/options/popup context, so it's checked here
 * even though it originates from our own UI: http(s) scheme only, no
 * embedded credentials (a crafted `http://user:pass@host` URL would
 * otherwise smuggle Basic-Auth into the BG's fetch to the "proof server"),
 * and only allowlisted auth headers with sane, injection-free values.
 */
function parseProvingRequest(value: unknown): WalletProvingRequest | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object') throw new Error('proving must be an object');
  // On-device proving (midnightDeviceProver.ts): exactly `{ device: true }`.
  if ('device' in value) {
    if ((value as { device?: unknown }).device !== true || Object.keys(value).length !== 1) {
      throw new Error('proving.device must be exactly { device: true }');
    }
    return { device: true };
  }
  // Gero Prover, the desktop helper on this computer (midnightHelperProver.ts): exactly `{ helper: true }`.
  if ('helper' in value) {
    if ((value as { helper?: unknown }).helper !== true || Object.keys(value).length !== 1) {
      throw new Error('proving.helper must be exactly { helper: true }');
    }
    return { helper: true };
  }
  const url = (value as { url?: unknown }).url;
  if (typeof url !== 'string' || url.length === 0) {
    throw new Error('proving.url is required and must be a non-empty string');
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('proving.url is not a valid URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('proving.url must use http or https');
  }
  if (parsed.username || parsed.password) {
    throw new Error('proving.url must not contain credentials');
  }
  const rawHeaders = (value as { headers?: unknown }).headers;
  if (rawHeaders === undefined || rawHeaders === null) return { url };
  if (typeof rawHeaders !== 'object' || Array.isArray(rawHeaders)) {
    throw new Error('proving.headers must be an object');
  }
  const headers: Record<string, string> = {};
  for (const [name, headerValue] of Object.entries(rawHeaders as Record<string, unknown>)) {
    if (!PROVING_HEADER_ALLOWLIST.has(name.toLowerCase())) {
      throw new Error(`proving.headers: "${name}" is not an allowed header`);
    }
    // Value stays out of the error text — it's an API credential.
    if (typeof headerValue !== 'string' || headerValue.length === 0 || headerValue.length > 512
      || /[\r\n\0]/.test(headerValue)) {
      throw new Error(`proving.headers: invalid value for "${name}"`);
    }
    headers[name.toLowerCase()] = headerValue;
  }
  return Object.keys(headers).length > 0 ? { url, headers } : { url };
}

/**
 * Midnight: build + sign a shielded NIGHT transfer entirely in BG.
 *
 * Request shape: `{ outputs: [{receiverAddress, amount, tokenType?}], password?,
 * prfSecret?, proving?: { url, headers? } }`. Amounts are passed as decimal strings to
 * survive Chrome messaging's BigInt-unfriendly serialization; BG parses back
 * to bigint. `proving` is optional (WP-P2, local proof-server mode) — when
 * present, BG proves the tx itself before returning.
 *
 * Response: `{ success: true, signedTxHex, proven }`. When `proven` is
 * false (default, no `proving` in the request), `signedTxHex` is SIGNED but
 * UNPROVEN — UI must hand it to Nexus's /tx/prove-and-submit, NOT
 * /tx/submit(-proven). When `proven` is true, `signedTxHex` is a finalized
 * tx for /tx/submit-proven instead.
 */
app.addToOptions(
  MessageTypes.BUILD_AND_SIGN_MIDNIGHT_SHIELDED_TX,
  async (request, sendResponse) => {
    const secretBuffers: Uint8Array[] = [];
    try {
      const walletBg = walletManager.getWallet();
      if (!walletBg) throw new Error('No wallet logged in');
      if (walletBg.chain !== Blockchain.MIDNIGHT) {
        throw new Error('BUILD_AND_SIGN_MIDNIGHT_SHIELDED_TX called on non-Midnight wallet');
      }
      const { outputs, password, prfSecret, proving, sponsor } = request.data || {};
      if (!Array.isArray(outputs) || outputs.length === 0) {
        throw new Error('outputs is required (non-empty array)');
      }
      // Outputs come over the wire with amount as a string (BigInt isn't JSON-
      // serializable). Parse back to bigint here before handing off to the BG
      // builder. Fail loudly on a bad amount rather than passing 0 onward.
      const parsedOutputs = outputs.map((o: unknown, idx: number) => {
        if (!o || typeof o !== 'object') {
          throw new Error(`outputs[${idx}] is not an object`);
        }
        const obj = o as { receiverAddress?: string; amount?: string | number; tokenType?: string };
        if (typeof obj.receiverAddress !== 'string' || obj.receiverAddress.length === 0) {
          throw new Error(`outputs[${idx}].receiverAddress is required`);
        }
        const amount = typeof obj.amount === 'bigint'
          ? obj.amount
          : BigInt(String(obj.amount ?? '0'));
        if (amount <= 0n) {
          throw new Error(`outputs[${idx}].amount must be > 0`);
        }
        return {
          receiverAddress: obj.receiverAddress,
          amount,
          tokenType: obj.tokenType,
        };
      });
      const prfBytes = prfSecret ? new Uint8Array(prfSecret) : undefined;
      if (prfBytes) secretBuffers.push(prfBytes);
      const provingArg = parseProvingRequest(proving);
      const sponsorArg = parseMidnightSponsor(sponsor);
      if (sponsorArg?.prfSecret) secretBuffers.push(sponsorArg.prfSecret);
      const { signedTxHex, proven, ledgerTxHash } = await walletBg.buildAndSignMidnightShieldedTransfer(
        parsedOutputs,
        password,
        prfBytes,
        provingArg,
        sponsorArg,
      );
      const txIdentifiers = await midnightTxIdentifiers(signedTxHex, walletBg.network, proven);
      sendResponse({
        id: request.id,
        data: { success: true, signedTxHex, proven, ledgerTxHash, txIdentifiers },
        target: TARGET,
        sender: SENDER.extension,
      });
    } catch (error) {
      // SDK failures may contain private transaction inputs; never log their payloads.
      sendResponse({
        id: request.id,
        data: { success: false, error: getErrorMessage(error) },
        target: TARGET,
        sender: SENDER.extension,
      });
    } finally { secretBuffers.forEach(bytes => bytes.fill(0)); }
  },
);

/**
 * Midnight: build + sign the SHIELD direction of a shield/unshield
 * conversion (public NIGHT -> private/shielded NIGHT). No recipient — shield
 * always moves value between the wallet's own two addresses.
 *
 * Request shape: `{ amount, password?, prfSecret?, proving?: { url, headers? } }`.
 * `amount` is a decimal string (Chrome messaging can't carry BigInt); BG
 * parses back to bigint. `proving` is optional (WP-P2 local mode; zkPaaS
 * adds auth headers), same as BUILD_AND_SIGN_MIDNIGHT_SHIELDED_TX above.
 *
 * Response: `{ success: true, signedTxHex, proven }`. Same proven/unproven
 * routing rule as the shielded-transfer handler above (proven=false ->
 * /tx/prove-and-submit, proven=true -> /tx/submit-proven).
 */
app.addToOptions(
  MessageTypes.BUILD_AND_SIGN_MIDNIGHT_SHIELD_TX,
  async (request, sendResponse) => {
    try {
      const walletBg = walletManager.getWallet();
      if (!walletBg) throw new Error('No wallet logged in');
      if (walletBg.chain !== Blockchain.MIDNIGHT) {
        throw new Error('BUILD_AND_SIGN_MIDNIGHT_SHIELD_TX called on non-Midnight wallet');
      }
      const { amount, password, prfSecret, proving } = request.data || {};
      const parsedAmount = typeof amount === 'bigint' ? amount : BigInt(String(amount ?? '0'));
      if (parsedAmount <= 0n) {
        throw new Error('amount must be > 0');
      }
      const prfBytes = prfSecret ? new Uint8Array(prfSecret) : undefined;
      const provingArg = parseProvingRequest(proving);
      const { signedTxHex, proven } = await walletBg.buildAndSignMidnightShield(
        parsedAmount,
        password,
        prfBytes,
        provingArg,
      );
      sendResponse({
        id: request.id,
        data: { success: true, signedTxHex, proven },
        target: TARGET,
        sender: SENDER.extension,
      });
    } catch (error) {
      console.error('Error building/signing Midnight shield conversion:', error);
      sendResponse({
        id: request.id,
        data: { success: false, error: getErrorMessage(error) },
        target: TARGET,
        sender: SENDER.extension,
      });
    }
  },
);

/**
 * Midnight: persist the user's consent to ship shielded-tx witness data
 * through Gero Cloud's proving service. BG-side action so the value
 * propagates to every browser context (popup, options, sidepanel) via the
 * standard midnightStore broadcast — the user shouldn't need to re-consent
 * just because they accepted in options and then opened the popup.
 *
 * Body shape: `{}` (no params — current SHIELDED_PROVING_CONSENT_VERSION
 * is fixed in code; future bumps invalidate the recorded acceptance).
 */
app.addToOptions(
  MessageTypes.ACCEPT_MIDNIGHT_SHIELDED_PROVING_CONSENT,
  async (request, sendResponse) => {
    try {
      const { midnightActions } = await import('@/stores/midnightStore');
      const provider = request.data?.provider;
      if (provider !== 'cloud' && provider !== 'zkpaas') throw new Error('A proving provider is required');
      midnightActions.acceptShieldedProvingConsent(provider);
      sendResponse({
        id: request.id,
        data: { success: true },
        target: TARGET,
        sender: SENDER.extension,
      });
    } catch (error) {
      sendResponse({
        id: request.id,
        data: { success: false, error: getErrorMessage(error) },
        target: TARGET,
        sender: SENDER.extension,
      });
    }
  },
);

/**
 * Shared URL-shape check for proof-server preference fields: http(s) only,
 * no embedded credentials. Field name (never the value's credentials) goes
 * into the error text.
 */
function validateProofServerUrlField(field: string, value: string): void {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(value);
  } catch {
    throw new Error(`${field} is not a valid URL`);
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new Error(`${field} must use http or https`);
  }
  if (parsedUrl.username || parsedUrl.password) {
    throw new Error(`${field} must not contain credentials`);
  }
}

/**
 * Arkhia credential fields: optional strings, bounded, header-injection
 * free (they end up as header VALUES in the BG's proof-server fetches).
 * Returns the normalized value ('' when absent). The credential itself is
 * never echoed into error messages.
 */
function validateZkpaasCredential(field: string, value: unknown): string {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string') throw new Error(`${field} must be a string`);
  if (value.length > 512 || /[\r\n\0]/.test(value)) {
    throw new Error(`${field} is not a valid credential`);
  }
  return value;
}

/**
 * Midnight: persist the user's proof-server preference (WP-P4 Settings UI).
 * Browser-side only sets `midnightStore.proofServer` in its own tab's memory
 * (see the store's `broadcastFromBackground` guard) so, like
 * ACCEPT_MIDNIGHT_SHIELDED_PROVING_CONSENT above, the Settings radio group
 * routes the change here to persist + broadcast to every connected browser
 * context.
 *
 * Request shape: `{ mode: 'remote' | 'local' | 'zkpaas', localUrl: string,
 * zkpaasUrl?: string, zkpaasApiKey?: string, zkpaasApiSecret?: string }`.
 * Validated at the message boundary (same posture as `parseProvingRequest`
 * above) even though it currently only originates from our own UI: http(s)
 * scheme only, no embedded credentials, bounded credential strings (never
 * echoed into error text or logs).
 */
app.addToOptions(
  MessageTypes.SET_MIDNIGHT_PROOF_SERVER,
  async (request, sendResponse) => {
    try {
      const {
        mode, localUrl, localUrlLedger9, zkpaasUrl, zkpaasApiKey, zkpaasApiSecret, localEngine,
      } = request.data || {};
      if (mode !== 'remote' && mode !== 'local' && mode !== 'zkpaas') {
        throw new Error('mode must be "remote", "local" or "zkpaas"');
      }
      if (typeof localUrl !== 'string' || localUrl.length === 0) {
        throw new Error('localUrl is required and must be a non-empty string');
      }
      validateProofServerUrlField('localUrl', localUrl);
      // "Local" means on this machine: proof inputs sent anywhere else would
      // skip the remote-prover consent (PRIV-01).
      const { isLoopbackProverUrl } = await import('@/chains/midnight/midnightProvingTarget');
      if (!isLoopbackProverUrl(localUrl)) throw new Error('localUrl must point at this computer (localhost)');
      const { midnightStore, midnightActions } = await import('@/stores/midnightStore');
      // The zkPaaS fields are OPTIONAL per request: absent means "keep the
      // stored value" (older call sites like the consent dialog's
      // use-local-instead only send mode+localUrl and must not wipe saved
      // Arkhia credentials), while an explicit '' means "clear it" ('' is
      // also the valid "derive the endpoint per network" state for the URL).
      const current = midnightStore.proofServer;
      // Optional like the zkPaaS fields: absent keeps the stored ledger-9 URL
      // so older call sites that only send mode+localUrl cannot wipe it.
      const localUrlLedger9Value = localUrlLedger9 === undefined || localUrlLedger9 === null
        ? current.localUrlLedger9 : localUrlLedger9;
      if (typeof localUrlLedger9Value !== 'string' || localUrlLedger9Value.length === 0) {
        throw new Error('localUrlLedger9 must be a non-empty string');
      }
      validateProofServerUrlField('localUrlLedger9', localUrlLedger9Value);
      if (!isLoopbackProverUrl(localUrlLedger9Value)) throw new Error('localUrlLedger9 must point at this computer (localhost)');
      const zkpaasUrlValue = zkpaasUrl === undefined || zkpaasUrl === null
        ? current.zkpaasUrl : zkpaasUrl;
      if (typeof zkpaasUrlValue !== 'string') throw new Error('zkpaasUrl must be a string');
      if (zkpaasUrlValue.length > 0) validateProofServerUrlField('zkpaasUrl', zkpaasUrlValue);
      const zkpaasApiKeyValue = zkpaasApiKey === undefined || zkpaasApiKey === null
        ? current.zkpaasApiKey : validateZkpaasCredential('zkpaasApiKey', zkpaasApiKey);
      const zkpaasApiSecretValue = zkpaasApiSecret === undefined || zkpaasApiSecret === null
        ? current.zkpaasApiSecret : validateZkpaasCredential('zkpaasApiSecret', zkpaasApiSecret);
      // Optional like the fields above: absent keeps what "local" proves with
      // (a Docker proof server unless the user chose Gero Prover).
      const localEngineValue = localEngine === undefined || localEngine === null ? current.localEngine : localEngine;
      if (localEngineValue !== undefined && localEngineValue !== 'docker' && localEngineValue !== 'helper' && localEngineValue !== 'browser') {
        throw new Error('localEngine must be "docker", "helper" or "browser"');
      }
      midnightActions.setProofServer({
        mode,
        localUrl,
        localUrlLedger9: localUrlLedger9Value,
        zkpaasUrl: zkpaasUrlValue,
        zkpaasApiKey: zkpaasApiKeyValue,
        zkpaasApiSecret: zkpaasApiSecretValue,
        ...(localEngineValue ? { localEngine: localEngineValue } : {}),
      });
      await walletManager.refreshCrossDeviceProver();
      sendResponse({
        id: request.id,
        data: { success: true },
        target: TARGET,
        sender: SENDER.extension,
      });
    } catch (error) {
      sendResponse({
        id: request.id,
        data: { success: false, error: getErrorMessage(error) },
        target: TARGET,
        sender: SENDER.extension,
      });
    }
  },
);

/**
 * Gero Prover (the desktop helper that makes Midnight proofs on this computer):
 * its status and its controls, for the Proof server page and the send dialogs.
 * Extension pages only. The background owns the one connection to the helper,
 * so a status read and a proof never start two copies of it.
 *
 * Request: `{ action: 'status' | 'setAccelerator' | 'selfTest' | 'removeKeys', enabled?: boolean }`.
 * Response: `{ success: true, result: { snapshot, selfTest? } }`. A helper that is
 * missing or cannot be used is a successful answer (its `connection` says why);
 * only a failed test proof or a malformed request is an error.
 *
 * `{ action: 'browserSelfTest', threaded: boolean }` proves the same bundled test
 * preimage (a throwaway key, no wallet data) with the prover inside the browser,
 * standard or multi-threaded, for the speed comparison on that page. Response:
 * `{ success: true, result: { browserSelfTest: { proveMs, threads, threadsUnavailable? } } }`.
 */
app.addToOptions(
  MessageTypes.GERO_PROVER,
  async (request, sendResponse) => {
    try {
      const { action, enabled, threaded } = request.data || {};
      let result: { snapshot?: unknown; selfTest?: unknown; browserSelfTest?: unknown };
      if (action === 'browserSelfTest') {
        if (typeof threaded !== 'boolean') throw new Error('threaded must be a boolean');
        result = { browserSelfTest: await runDeviceSelfTest(threaded) };
      } else if (action === 'status') {
        result = { snapshot: await helperStatus() };
      } else if (action === 'setAccelerator') {
        if (typeof enabled !== 'boolean') throw new Error('enabled must be a boolean');
        result = { snapshot: await setHelperAccelerator(enabled) };
      } else if (action === 'removeKeys') {
        result = { snapshot: await removeHelperKeys() };
      } else if (action === 'selfTest') {
        const selfTest = await runHelperSelfTest();
        result = { snapshot: await helperStatus(), selfTest };
      } else {
        throw new Error('action must be "status", "setAccelerator", "selfTest", "removeKeys" or "browserSelfTest"');
      }
      sendResponse({
        id: request.id,
        data: { success: true, result },
        target: TARGET,
        sender: SENDER.extension,
      });
    } catch (error) {
      sendResponse({
        id: request.id,
        data: { success: false, error: getErrorMessage(error) },
        target: TARGET,
        sender: SENDER.extension,
      });
    }
  },
);

/**
 * Midnight: submit a fully-signed (and proven, for shielded) transaction via
 * Nexus's relay endpoint. Nexus calls `PolkadotNodeClient.sendMidnightTransaction`
 * against the Midnight RPC node and bubbles the submission event back here.
 *
 * Request shape: `{ signedTxHex: string; waitFor?: 'Submitted'|'InBlock'|'Finalized' }`.
 */
app.addToOptions(MessageTypes.SUBMIT_MIDNIGHT_TX, async (request, sendResponse) => {
  try {
    const walletBg = walletManager.getWallet();
    if (!walletBg) throw new Error('No wallet logged in');
    if (walletBg.chain !== Blockchain.MIDNIGHT) {
      throw new Error('SUBMIT_MIDNIGHT_TX called on non-Midnight wallet');
    }
    const { signedTxHex, waitFor } = request.data || {};
    if (typeof signedTxHex !== 'string' || !signedTxHex) {
      throw new Error('signedTxHex is required');
    }
    const { getMidnightApi } = await import('@/api/midnight-api');
    const api = getMidnightApi(walletBg.network);
    const result = await api.submitMidnightTx({ signedTxHex, waitFor });
    sendResponse({
      id: request.id,
      data: { success: true, result },
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (error) {
    sendResponse({
      id: request.id,
      data: { success: false, error: getErrorMessage(error) },
      target: TARGET,
      sender: SENDER.extension,
    });
  }
});

/**
 * Midnight: get the publicKeyHex + addressHex the Nexus sidecar needs for
 * seedless wallet construction. Fast path if already persisted; slow path
 * decrypts the mnemonic once and persists for next time.
 *
 * Request shape: `{ password?: string; prfSecret?: number[] }`.
 */
app.addToOptions(MessageTypes.GET_MIDNIGHT_WALLET_KEYS, async (request, sendResponse) => {
  try {
    const walletBg = walletManager.getWallet();
    if (!walletBg) throw new Error('No wallet logged in');
    const { password, prfSecret } = request.data || {};
    const prfBytes = prfSecret ? new Uint8Array(prfSecret) : undefined;
    const keys = await walletBg.getMidnightWalletKeys(password, prfBytes);
    sendResponse({
      id: request.id,
      data: { success: true, ...keys },
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (error) {
    sendResponse({
      id: request.id,
      data: { success: false, error: getErrorMessage(error) },
      target: TARGET,
      sender: SENDER.extension,
    });
  }
});

/**
 * Midnight: sign + submit the Cardano-side DUST registration tx. Same wallet
 * mnemonic that derives Midnight HD keys also derives the CIP-1852 Cardano
 * payment key. Request shape: `{ txCborHex: string; password?: string;
 * prfSecret?: number[] }`. Returns `{ txHash }` on success.
 */
app.addToOptions(MessageTypes.SIGN_AND_SUBMIT_DUST_REGISTRATION_TX, async (request, sendResponse) => {
  try {
    const walletBg = walletManager.getWallet();
    if (!walletBg) throw new Error('No wallet logged in');
    const { txCborHex, password, prfSecret } = request.data || {};
    if (!txCborHex) throw new Error('txCborHex is required');
    const prfBytes = prfSecret ? new Uint8Array(prfSecret) : undefined;
    const { txHash } = await walletBg.signAndSubmitDustRegistrationTx(txCborHex, password, prfBytes);
    sendResponse({
      id: request.id,
      data: { success: true, txHash },
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (error) {
    sendResponse({
      id: request.id,
      data: { success: false, error: getErrorMessage(error) },
      target: TARGET,
      sender: SENDER.extension,
    });
  }
});

/**
 * Midnight: force a full re-sync from block 0. Clears the gero-sync WS cursor +
 * store snapshot and the persisted SDK wallet-state blobs, then resubscribes
 * from genesis. User-triggered recovery for a stuck/stale local view. The WS
 * and the sync service live in BG, so this must run here. No params.
 */
app.addToOptions(MessageTypes.RESYNC_MIDNIGHT, async (request, sendResponse) => {
  try {
    const walletBg = walletManager.getWallet();
    if (!walletBg) throw new Error('No wallet logged in');
    if (walletBg.chain !== Blockchain.MIDNIGHT) {
      throw new Error('RESYNC_MIDNIGHT called on non-Midnight wallet');
    }
    if (!midnightSyncService.isActive()) {
      throw new Error('Midnight sync service is not active');
    }
    midnightSyncService.forceResync();
    // The private balance sync keeps its own checkpoint and running wallet: replay it from the first block too.
    void import('@/chains/midnight/midnightPrivateSync')
      .then(({ replayMidnightPrivateSyncCold }) => replayMidnightPrivateSyncCold())
      .catch(() => { /* non-fatal: the next start can still resume */ });
    sendResponse({
      id: request.id,
      data: { success: true },
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (error) {
    sendResponse({
      id: request.id,
      data: { success: false, error: getErrorMessage(error) },
      target: TARGET,
      sender: SENDER.extension,
    });
  }
});

/**
 * Midnight: optimistically insert a just-submitted tx as `pending` so the send
 * appears in history immediately. gero-sync's confirmed entry (same hash)
 * replaces it via `applyTransaction`'s hash dedup once indexed.
 *
 * Request shape: `{ hash, amount (decimal string), counterparty?, isShielded? }`.
 * Amount is a string because Chrome messaging can't carry BigInt.
 */
app.addToOptions(MessageTypes.ADD_MIDNIGHT_PENDING_TX, async (request, sendResponse) => {
  try {
    const walletBg = walletManager.getWallet();
    if (!walletBg) throw new Error('No wallet logged in');
    if (walletBg.chain !== Blockchain.MIDNIGHT) {
      throw new Error('ADD_MIDNIGHT_PENDING_TX called on non-Midnight wallet');
    }
    const { hash, amount, counterparty, isShielded, token, fromAddress, ledgerHash } = request.data || {};
    if (typeof hash !== 'string' || !hash) throw new Error('hash is required');
    const { midnightActions, midnightStore } = await import('@/stores/midnightStore');
    // A send recorded after its page closed: only into the history of the wallet that sent it.
    if (typeof fromAddress === 'string' && fromAddress && midnightStore.activeWalletKey !== fromAddress) {
      sendResponse({ id: request.id, data: { success: true, skipped: true }, target: TARGET, sender: SENDER.extension });
      return;
    }
    const rowToken = typeof token === 'string' && token ? token : 'NIGHT';
    // The history feed can deliver the confirmed row before this message lands
    // (the page records it after the submit): never turn it back into pending.
    const { midnightTxRowKey } = await import('@/chains/midnight/midnightTxHash');
    const rowKey = midnightTxRowKey({ hash, token: rowToken });
    if (midnightStore.transactions.some((t) => t.status !== 'pending' && midnightTxRowKey(t) === rowKey)) {
      sendResponse({ id: request.id, data: { success: true, skipped: true }, target: TARGET, sender: SENDER.extension });
      return;
    }
    let amountBig = 0n;
    try { amountBig = BigInt(amount ?? '0'); } catch { amountBig = 0n; }
    // A public send to our own unshielded address is a self-transfer from the
    // start: nothing leaves the wallet, and the amount typed here is the only
    // record of it — the confirmed row cannot tell payment from change and
    // keeps this one (see midnightStore.withPendingAmount).
    const own = midnightStore.addresses?.unshielded;
    const toSelf = !isShielded && typeof counterparty === 'string' && !!own
      && counterparty.trim().toLowerCase() === own.toLowerCase();
    midnightActions.applyTransaction({
      hash,
      type: toSelf ? 'self' : 'send',
      // Colour of what was actually sent. Defaulted rather than required so
      // older callers (and the shielded path) keep their NIGHT behaviour; a
      // hardcoded 'NIGHT' here would label a USDM send as NIGHT in history.
      token: rowToken,
      amount: amountBig,
      // A self-transfer names no counterparty, matching the confirmed row
      // gero-sync will deliver — otherwise our own address would show for a
      // moment and then vanish on confirmation.
      counterparty: !toSelf && typeof counterparty === 'string' ? counterparty : '',
      timestamp: Date.now(),
      status: 'pending',
      fee: 0n,
      isShielded: !!isShielded,
      // Only a ledger hash can be looked up (Check again) or matched by the history feed.
      ...(ledgerHash === true ? { ledgerHash: true } : {}),
    });
    sendResponse({
      id: request.id,
      data: { success: true },
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (error) {
    sendResponse({
      id: request.id,
      data: { success: false, error: getErrorMessage(error) },
      target: TARGET,
      sender: SENDER.extension,
    });
  }
});

/**
 * Midnight: the user is done with a pending row that never confirmed
 * (midnightPendingSends.ts). Only a non-confirmed row is removed.
 * Request shape: `{ hash, token }`.
 */
app.addToOptions(MessageTypes.DISMISS_MIDNIGHT_PENDING_TX, async (request, sendResponse) => {
  try {
    const walletBg = walletManager.getWallet();
    if (!walletBg || walletBg.chain !== Blockchain.MIDNIGHT) throw new Error('DISMISS_MIDNIGHT_PENDING_TX called on non-Midnight wallet');
    const { hash, token } = request.data || {};
    if (typeof hash !== 'string' || !hash) throw new Error('hash is required');
    const { midnightActions } = await import('@/stores/midnightStore');
    midnightActions.dismissPendingTx(hash, typeof token === 'string' && token ? token : 'NIGHT');
    sendResponse({ id: request.id, data: { success: true }, target: TARGET, sender: SENDER.extension });
  } catch (error) {
    sendResponse({ id: request.id, data: { success: false, error: getErrorMessage(error) }, target: TARGET, sender: SENDER.extension });
  }
});

/**
 * Midnight: "Check again" for a pending row past its time limit. Asks the
 * indexer for the transaction by its ledger hash and settles the row when it
 * is found with its result. Request shape: `{ hash, token }`; result
 * `{ outcome }` (midnightPendingSends.ts PendingTxCheck): `confirmed` |
 * `failed` | `notFound` | `waiting` | `unknown` (the lookup failed).
 */
app.addToOptions(MessageTypes.CHECK_MIDNIGHT_PENDING_TX, async (request, sendResponse) => {
  try {
    const walletBg = walletManager.getWallet();
    if (!walletBg || walletBg.chain !== Blockchain.MIDNIGHT) throw new Error('CHECK_MIDNIGHT_PENDING_TX called on non-Midnight wallet');
    const { hash, token } = request.data || {};
    if (typeof hash !== 'string' || !hash) throw new Error('hash is required');
    const [{ getMidnightApi }, { checkPendingTx }, { midnightActions, midnightStore }, { midnightTxRowKey }] = await Promise.all([
      import('@/api/midnight-api'), import('@/chains/midnight/midnightPendingSends'), import('@/stores/midnightStore'),
      import('@/chains/midnight/midnightTxHash'),
    ]);
    const rowToken = typeof token === 'string' && token ? token : 'NIGHT';
    const rowKey = midnightTxRowKey({ hash, token: rowToken });
    // The row's time and kind set how long the network could still include it.
    const row = midnightStore.transactions.find((t) => midnightTxRowKey(t) === rowKey);
    const api = getMidnightApi(walletBg.network);
    const outcome = await checkPendingTx((query, variables) => api.graphql(query, variables), {
      hash, timestamp: row?.timestamp ?? 0, isShielded: row?.isShielded ?? false,
    });
    if (outcome === 'confirmed' || outcome === 'failed') midnightActions.settlePendingTx(hash, rowToken, outcome);
    // The same verdict as the lookup after a rebuild: a send kept through a reset
    // that the indexer doesn't have didn't go through, and joins the card.
    else if (outcome === 'notFound' && row?.beforeReset && !midnightStore.refreshing) midnightActions.markPendingNotIncluded(hash, rowToken);
    sendResponse({ id: request.id, data: { success: true, result: { outcome } }, target: TARGET, sender: SENDER.extension });
  } catch (error) {
    sendResponse({ id: request.id, data: { success: false, error: getErrorMessage(error) }, target: TARGET, sender: SENDER.extension });
  }
});

// ═════════════════════════════════════════════════════════════════════════
// Midnight DApp Connector (@midnightntwrk/dapp-connector-api v4.1.0)
//
// Phase 1: discovery + connect + all read getters + signData +
// submitTransaction. Grounded in an internal spec-vs-shipped-package
// verification of the shipped connector package, which this is based on
// (several details here diverge from the SPECIFICATION.md prose because the
// prose is measurably stale against the actual published 4.0.1 types).
//
// Registered via `app.add` (webpage-facing, sender:'webpage') — mirrors the
// CIP-30 METHOD.* handlers above, NOT the internal MessageTypes handlers.
// Every method except `connect` reaches here only after content.ts's relay
// (messaging.ts createProxyController) has already confirmed the origin is
// whitelisted. `WalletStore.connectedDapps` is loaded from the ACTIVE
// wallet's own per-wallet IndexedDB (`wallet-{id}`), so a Midnight wallet's
// whitelist is naturally disjoint from any Cardano wallet's approvals for
// the same origin — no extra chain-scoping code needed.
// ═════════════════════════════════════════════════════════════════════════

function midnightApiError(code: string, reason: string) {
  return { type: 'DAppConnectorAPIError', code, reason, message: reason };
}

/**
 * `sendToMiniGero`'s resolver rejects with `new Error(String(response.error))`
 * — the mini-gero port protocol only carries a plain string, not a structured
 * object. The side panel's Midnight branches (DAppOverlay.vue) JSON-encode a
 * DAppConnectorAPIError into that string so the rich {code, reason} shape
 * survives the round trip; decode it back here, with a safe fallback for any
 * other rejection shape (timeouts, non-Midnight panel-closed strings, etc).
 */
function parseMidnightMiniGeroError(
  err: unknown,
  fallbackCode: string,
  fallbackReason: string,
): { type: string; code: string; reason: string; message: string } {
  const message = err instanceof Error ? err.message : String(err);
  try {
    const parsed = JSON.parse(message);
    if (parsed && typeof parsed === 'object' && parsed.type === 'DAppConnectorAPIError') {
      return parsed;
    }
  } catch { /* not a JSON-encoded Midnight error — synthesize below */ }
  return midnightApiError(fallbackCode, message || fallbackReason);
}

/**
 * Per-tab record of Midnight connector methods the user has explicitly
 * declined THIS session — implements the spec's Rejected-vs-PermissionRejected
 * distinction (SPECIFICATION.md §Permissions / §Errors): `Rejected` is
 * one-time, `PermissionRejected` "persists for the session (until the
 * browser window/tab with the DApp page is closed)". Without this, a dapp
 * could re-prompt the user for the same approval indefinitely after an
 * explicit decline (a "prompt bombing" consent-fatigue pattern).
 *
 * Scoped per-tab (not per-origin) so it naturally bounds itself: the user's
 * escape hatch is reloading the dapp's page, which gets a fresh tab-relative
 * state. Cleared via chrome.tabs.onRemoved — a single module-level listener,
 * not one per request, to avoid a listener leak across many declines.
 */
const midnightDeclinedMethodsByTab = new Map<number, Set<string>>();

// Parked-prompt state for the two gesture-less connector paths (created lazily
// by loadPrivateBalanceGate / loadMidnightProvingPark below). The modules are
// static imports (see the note on the import block); the instances stay lazy.
type PrivateBalanceGateModule = typeof privateBalanceGateModule;
let privateBalanceGate: InstanceType<PrivateBalanceGateModule['PrivateBalanceGate']> | undefined;
type ProvingParkModule = typeof provingParkModule;
let midnightProvingPark: InstanceType<ProvingParkModule['ProvingPark']> | undefined;

chrome.tabs?.onRemoved?.addListener((tabId) => {
  midnightDeclinedMethodsByTab.delete(tabId);
  cardanoEnableGate.forgetTab(tabId);
  privateBalanceGate?.clearTab(tabId);
  privateBalanceGate?.dropTab(tabId);
  midnightProvingPark?.cancelTab(tabId);
  parkedMidnightConnects.forgetTab(tabId);
  // A parked prompt for a closed tab can never be answered to anyone.
  let removed = false;
  for (const [requestId, entry] of pendingDAppRequests) {
    if (entry.tabId !== tabId) continue;
    pendingDAppRequests.delete(requestId);
    removed = true;
  }
  if (removed) syncDappRequestBadge();
});

/** The connector methods whose prompts park until the tab's panel connects (parkMidnightRequest). */
const PARKED_MIDNIGHT_METHODS: ReadonlySet<string> = new Set([
  MIDNIGHT_METHOD.connect,
  MIDNIGHT_METHOD.signData,
  MIDNIGHT_METHOD.makeTransfer,
  MIDNIGHT_METHOD.makeIntent,
  MIDNIGHT_METHOD.balanceUnsealedTransaction,
]);

/** One parked connect prompt per tab and requesting site (midnightParkedPrompts.ts). */
const parkedMidnightConnects = new ParkedConnects<ReplyOpts>();

/**
 * Settles a tab's parked Midnight prompts that can no longer be answered: the
 * entry leaves the queue (an answer the panel sends later is ignored) and the
 * dApp's call returns `error`, a JSON-encoded connector error.
 */
function settleParkedMidnightRequests(tabId: number, methods: ReadonlySet<string>, error: { code: string; reason: string }): void {
  const taken = takeParkedRequests(pendingDAppRequests, tabId, methods);
  if (!taken.length) return;
  const encoded = JSON.stringify(midnightApiError(error.code, error.reason));
  taken.forEach((entry) => entry.resolve({ error: encoded }));
  syncDappRequestBadge();
}

// A new document in the tab's top frame (a navigation or a reload) is not the
// page that asked: its parked Midnight prompts would otherwise survive and be
// shown, and a connect approved there would whitelist a site no longer on
// screen. Same-document changes keep their prompts (isNewTopDocument).
chrome.webNavigation?.onCommitted?.addListener((details) => {
  if (!isNewTopDocument(details as { frameId: number; documentLifecycle?: string })) return;
  parkedMidnightConnects.forgetTab(details.tabId);
  // A reload or a new page may ask the CIP-30 connect prompt again.
  cardanoEnableGate.forgetTab(details.tabId);
  settleParkedMidnightRequests(details.tabId, PARKED_MIDNIGHT_METHODS, {
    code: MidnightErrorCode.Disconnected,
    reason: 'The page left before the request was answered',
  });
});

function hasMidnightPermissionDenial(tabId: number | undefined, method: string): boolean {
  return typeof tabId === 'number' && !!midnightDeclinedMethodsByTab.get(tabId)?.has(method);
}

function recordMidnightPermissionDenial(tabId: number | undefined, method: string): void {
  if (typeof tabId !== 'number') return;
  const existing = midnightDeclinedMethodsByTab.get(tabId);
  if (existing) existing.add(method);
  else midnightDeclinedMethodsByTab.set(tabId, new Set([method]));
}

/**
 * A network read-only in GeroWallet (`writesSupported: false`, midnightConfig.ts):
 * a dapp's transaction request (build, balance, intent) is answered before any
 * prompt, as while sends are paused: InternalError with the sentence the wallet
 * shows, since it is the wallet's state, not a request the dapp got wrong.
 * submitTransaction gets the same answer through the write gate.
 */
function refuseMidnightReadOnly(network: string, reply: (opts: ReplyOpts) => void): boolean {
  if (!isMidnightReadOnlyNetwork(network)) return false;
  reply({ error: midnightApiError(MidnightErrorCode.InternalError, readableMidnightError('readOnly', {}, network)) });
  return true;
}

/**
 * Chain + wallet-presence + unlocked guard shared by every MIDNIGHT_METHOD.*
 * read/submit handler. `connect` and `signData` don't use this — they need to
 * report WHY there's no connectable wallet via a popup/reply rather than a
 * bare null.
 *
 * The lock check matters even for an already-whitelisted origin: locking the
 * wallet (walletManager.lock()) only flips walletStore.isLocked — it does NOT
 * clear the in-memory walletBg instance or midnightStore, so without this
 * check a previously-approved dapp could keep reading real addresses,
 * balances, and tx history from a wallet the USER believes is locked. Matches
 * the plan doc's explicit "no capability leakage when locked" requirement.
 */
function requireMidnightWallet(): ReturnType<typeof walletManager.getWallet> | null {
  if (walletStore.isLocked) return null;
  const wallet = walletManager.getWallet();
  if (!wallet || wallet.chain !== Blockchain.MIDNIGHT) return null;
  return wallet;
}

/** Whether the wallet, its network, the lock state and the site's permission are still those the request was admitted with. */
function pinMidnightConsent(origin: string): () => boolean {
  return pinRequestConsent(() => {
    const wallet = walletManager.getWallet();
    return {
      walletId: wallet?.id,
      network: wallet?.network,
      locked: walletStore.isLocked,
      connected: WalletStore.isWhitelisted(origin),
    };
  });
}

/** The answer when that no longer holds: the result is not handed to the site. */
function midnightConsentLost() {
  return { error: midnightApiError(MidnightErrorCode.Disconnected, 'The site was disconnected, or the wallet changed or locked, before the request was answered') };
}

/**
 * Approve/open a Midnight dapp connection. Routes EXCLUSIVELY through the
 * mini-gero side panel (`parkMidnightRequest`), deliberately with NO popup
 * fallback: the prompt waits, parked, until the user opens the panel rather
 * than degrading to a standalone popup window. One extra guard `enable`
 * doesn't need: verifying the ACTIVE wallet is actually a Midnight wallet,
 * since `window.midnight` is installed regardless of which chain is logged in.
 */
app.add(MIDNIGHT_METHOD.connect, (request, sendResponse) => {
  const { id, origin, send, data } = request;
  const networkId = (data as { networkId?: string } | undefined)?.networkId;
  const reply = (opts: ReplyOpts) => {
    sendResponse({ id, ...opts, target: TARGET, sender: SENDER.extension });
  };

  const route = () => {
    const currentWallet = walletManager.getWallet();
    if (!currentWallet || currentWallet.chain !== Blockchain.MIDNIGHT) {
      reply({ error: midnightApiError(MidnightErrorCode.InternalError, 'No Midnight wallet is currently active') });
      return;
    }
    // A locked wallet must not connect (or silently stay connected — see
    // requireMidnightWallet's doc comment for why an already-whitelisted origin
    // is still a risk here): report Disconnected rather than proceeding.
    if (walletStore.isLocked) {
      reply({ error: midnightApiError(MidnightErrorCode.Disconnected, 'Wallet is locked') });
      return;
    }
    // The connector spec only formally standardizes 'mainnet' as a well-known
    // network id (SPECIFICATION.md §Initial API point 13) — non-mainnet ids
    // aren't governed by a canonical registry across dapps/wallets. But our
    // own SDK networkId vocabulary ('mainnet'/'preview'/'preprod'/'testnet',
    // via midnightSdkNetworkId) is exactly what a Gero-aware dapp — or any
    // dapp using the same SDK convention — would send. Reject on ANY mismatch
    // against the active wallet's actual network, not just a mainnet-specific
    // special case: silently accepting e.g. a 'preprod' request while the
    // wallet is on 'preview' would connect the dapp to the wrong chain without
    // it ever knowing. The retired 'stagenet' is no network of ours: a dapp still
    // asking for it is refused like any other mismatch. Better to over-reject an
    // unusual-but-valid networkId string than to silently cross-connect networks.
    if (isMidnightNetworkMismatch(networkId, currentWallet.network)) {
      reply({ error: midnightApiError(MidnightErrorCode.InvalidRequest, `Wallet is on ${currentWallet.network}, not ${networkId}`) });
      return;
    }

    if (WalletStore.isWhitelisted(origin)) {
      reply({ data: true });
      return;
    }

    const tabId = send.tab?.id;
    if (hasMidnightPermissionDenial(tabId, MIDNIGHT_METHOD.connect)) {
      reply({ error: midnightApiError(MidnightErrorCode.PermissionRejected, 'User already declined this connection request this session') });
      return;
    }
    if (typeof tabId !== 'number') {
      reply({ error: midnightApiError(MidnightErrorCode.InternalError, 'No tab context for this request') });
      return;
    }

    // Names the embedding site for a cross-origin frame, as the Cardano and Bitcoin prompts do.
    const connectPayload = promptSite(origin, send);

    // Parked until this tab's panel connects (parkMidnightRequest): opened now
    // when the dapp's gesture allows it, otherwise the badge and a notification
    // ask the user to open it. No timeout: the panel may sit on the lock screen.
    // A second connect() from the same tab and site joins the parked prompt.
    void parkedMidnightConnects.join(tabId, origin, () => parkMidnightRequest(MIDNIGHT_METHOD.connect, connectPayload, tabId)
        .then(async (response: BackgroundResponse): Promise<ReplyOpts> => {
          const approval = readConnectApproval(response);
          // Anything but an approval connects nothing (connect() reads a falsy answer as declined).
          if (!approval) return { data: false };
          // The account the user picked, switched to first when it isn't the logged one.
          if (await connectApproved(approval, currentWallet.id, origin)) return { data: true };
          return { error: midnightApiError(MidnightErrorCode.InternalError, 'Could not switch to the chosen account') };
        })
        .catch((err): ReplyOpts => {
          // Fallback code is deliberately NOT Rejected: Rejected must only ever
          // come from a genuinely-parsed JSON round-trip of the panel's own
          // explicit rejectMidnightConnect() (see midnightError() in
          // DAppOverlay.vue) — sticky-denial below keys off exactly that. An
          // unparseable/unexpected rejection (a bug, a future refactor that
          // makes sendToMiniGero reject with a plain Error) must NOT be able
          // to masquerade as a user decision just because Rejected happened to
          // be convenient as a fallback value.
          const midnightErr = parseMidnightMiniGeroError(err, MidnightErrorCode.InternalError, 'Failed to complete the connection request');
          if (midnightErr.code === MidnightErrorCode.Rejected) {
            recordMidnightPermissionDenial(tabId, MIDNIGHT_METHOD.connect);
            // The denial holds for the tab (hasMidnightPermissionDenial): another
            // site's connect already parked in it gets the same answer now
            // instead of a second prompt later.
            settleParkedMidnightRequests(tabId, new Set([MIDNIGHT_METHOD.connect]), {
              code: MidnightErrorCode.PermissionRejected,
              reason: 'User already declined this connection request this session',
            });
          }
          return { error: midnightErr };
        }))
      .then(reply);
  };

  // A worker that just started has not logged its wallet back in: that is not "no Midnight wallet",
  // and its lock and connected sites are not known yet either, so every check runs after the login.
  const starting = workerStart.pending(() => !!walletManager.getWallet());
  if (starting) {
    starting.then(route).catch(() => reply({
      error: midnightApiError(MidnightErrorCode.InternalError, 'Failed to complete the connection request'),
    }));
  } else route();

  return true; // async
});

app.add(MIDNIGHT_METHOD.getUnshieldedAddress, async (request, sendResponse) => {
  // Server-side whitelist gate (defense-in-depth): only a connected origin may
  // read wallet data. Mirrors the Cardano reads; a non-connected origin gets
  // Disconnected instead of silently leaking addresses/balances/history.
  if (!WalletStore.isWhitelisted(request.origin)) {
    sendResponse({ id: request.id, error: midnightApiError(MidnightErrorCode.Disconnected, 'Not connected'), target: TARGET, sender: SENDER.extension });
    return;
  }
  const { midnightStore } = await import('@/stores/midnightStore');
  const wallet = requireMidnightWallet();
  if (!wallet || !midnightStore.addresses.unshielded) {
    sendResponse({ id: request.id, error: midnightApiError(MidnightErrorCode.Disconnected, 'No Midnight wallet connected'), target: TARGET, sender: SENDER.extension });
    return;
  }
  sendResponse({
    id: request.id,
    data: { unshieldedAddress: midnightStore.addresses.unshielded },
    target: TARGET,
    sender: SENDER.extension,
  });
});

app.add(MIDNIGHT_METHOD.getDustAddress, async (request, sendResponse) => {
  // Server-side whitelist gate (defense-in-depth): only a connected origin may
  // read wallet data. Mirrors the Cardano reads; a non-connected origin gets
  // Disconnected instead of silently leaking addresses/balances/history.
  if (!WalletStore.isWhitelisted(request.origin)) {
    sendResponse({ id: request.id, error: midnightApiError(MidnightErrorCode.Disconnected, 'Not connected'), target: TARGET, sender: SENDER.extension });
    return;
  }
  const { midnightStore } = await import('@/stores/midnightStore');
  const wallet = requireMidnightWallet();
  if (!wallet || !midnightStore.addresses.dust) {
    sendResponse({ id: request.id, error: midnightApiError(MidnightErrorCode.Disconnected, 'No Midnight wallet connected'), target: TARGET, sender: SENDER.extension });
    return;
  }
  sendResponse({
    id: request.id,
    data: { dustAddress: midnightStore.addresses.dust },
    target: TARGET,
    sender: SENDER.extension,
  });
});

/**
 * The shielded address bech32m string is a PUBLIC, reversible encoding of the
 * coin + encryption public keys (wallet-sdk-address-format's ShieldedAddress
 * class). Decoding it back needs no mnemonic decrypt / no auth prompt — see
 * build plan doc §3 for the verification.
 */
app.add(MIDNIGHT_METHOD.getShieldedAddresses, async (request, sendResponse) => {
  // Server-side whitelist gate (defense-in-depth): only a connected origin may
  // read wallet data. Mirrors the Cardano reads; a non-connected origin gets
  // Disconnected instead of silently leaking addresses/balances/history.
  if (!WalletStore.isWhitelisted(request.origin)) {
    sendResponse({ id: request.id, error: midnightApiError(MidnightErrorCode.Disconnected, 'Not connected'), target: TARGET, sender: SENDER.extension });
    return;
  }
  const { midnightStore } = await import('@/stores/midnightStore');
  const wallet = requireMidnightWallet();
  const shieldedAddress = midnightStore.addresses.shielded;
  if (!wallet || !shieldedAddress) {
    sendResponse({ id: request.id, error: midnightApiError(MidnightErrorCode.Disconnected, 'No Midnight wallet connected'), target: TARGET, sender: SENDER.extension });
    return;
  }
  try {
    // Spec: the address AND both public keys are bech32m. The hex
    // `coinPublicKeyString()` form broke dapps that decode the keys
    // (midnight-js decodeShieldedCoinPublicKey: "Invalid checksum in <hex>").
    sendResponse({
      id: request.id,
      data: connectorShieldedAddresses(shieldedAddressCodecs, midnightSdkNetworkId(wallet.network), shieldedAddress),
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (error) {
    sendResponse({ id: request.id, error: midnightApiError(MidnightErrorCode.InternalError, getErrorMessage(error)), target: TARGET, sender: SENDER.extension });
  }
});

app.add(MIDNIGHT_METHOD.getUnshieldedBalances, async (request, sendResponse) => {
  // Server-side whitelist gate (defense-in-depth): only a connected origin may
  // read wallet data. Mirrors the Cardano reads; a non-connected origin gets
  // Disconnected instead of silently leaking addresses/balances/history.
  if (!WalletStore.isWhitelisted(request.origin)) {
    sendResponse({ id: request.id, error: midnightApiError(MidnightErrorCode.Disconnected, 'Not connected'), target: TARGET, sender: SENDER.extension });
    return;
  }
  const { midnightStore } = await import('@/stores/midnightStore');
  const wallet = requireMidnightWallet();
  if (!wallet) {
    sendResponse({ id: request.id, error: midnightApiError(MidnightErrorCode.Disconnected, 'No Midnight wallet connected'), target: TARGET, sender: SENDER.extension });
    return;
  }
  // midnightStore.utxos now carries every token color the wallet holds — the
  // sync layer (midnight-sync.service.ts's CATCH_UP snapshot and per-tx delta
  // paths) no longer filters non-native tokenTypes out. The check below is
  // deliberately the LOOSE native-NIGHT predicate (any all-zero tokenType,
  // not just the canonical 64-hex-zero string) — the same one
  // `midnightTokenBalances()` uses below to decide what counts as a token —
  // so NIGHT and the token map partition the UTxO set with no gap: an
  // all-zero color of non-canonical length (e.g. 63 zeros, or `'0'`) would
  // otherwise satisfy neither predicate and vanish from a dapp's view
  // entirely. It still normalizes to the canonical 32-byte-zero hex a dapp
  // checking nativeToken().raw would expect.
  const { midnightTokenBalances, isNativeNight } = await import('@/chains/midnight/midnightTokenBalances');
  let night = 0n;
  for (const u of midnightStore.utxos) {
    const tt = u.tokenType ?? '';
    if (isNativeNight(tt)) night += u.value;
  }
  // Every non-native color the wallet holds, alongside NIGHT. Keys are the raw
  // 32-byte token colors; NIGHT is reported under the canonical zero key above.
  // Null-prototype (not `{}`): mirrors the map `midnightTokenBalances()`
  // returns, so a token color equal to `'__proto__'` can't hit
  // Object.prototype's setter and get silently dropped from the response.
  const data: Record<string, string> = Object.create(null);
  if (night > 0n) data[NIGHT_TOKEN_TYPE_NULL] = night.toString();
  for (const [color, amount] of Object.entries(midnightTokenBalances(midnightStore.utxos))) {
    data[color] = amount.toString();
  }
  sendResponse({ id: request.id, data, target: TARGET, sender: SENDER.extension });
});

async function loadPrivateBalanceGate() {
  const mod = privateBalanceGateModule;
  const { midnightStore } = await import('@/stores/midnightStore');
  if (!privateBalanceGate) {
    privateBalanceGate = new mod.PrivateBalanceGate({
      status: () => midnightStore.privateSyncStatus,
      balances: () => midnightStore.balances.shieldedTokens ?? {},
      identity: () => {
        const wallet = WalletStore.state.loggedWallet as { id?: string; network?: string } | null;
        return wallet?.id && wallet.network && !walletStore.isLocked ? `${wallet.id}:${wallet.network}` : undefined;
      },
      setInterval: (fn, ms) => setInterval(fn, ms),
      clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
    });
  }
  return { mod, gate: privateBalanceGate, midnightStore };
}

app.add(MIDNIGHT_METHOD.getShieldedBalances, async (request, sendResponse) => {
  // Server-side whitelist gate (defense-in-depth): only a connected origin may
  // read wallet data. Mirrors the Cardano reads; a non-connected origin gets
  // Disconnected instead of silently leaking addresses/balances/history.
  if (!WalletStore.isWhitelisted(request.origin)) {
    sendResponse({ id: request.id, error: midnightApiError(MidnightErrorCode.Disconnected, 'Not connected'), target: TARGET, sender: SENDER.extension });
    return;
  }
  const wallet = requireMidnightWallet();
  if (!wallet) {
    sendResponse({ id: request.id, error: midnightApiError(MidnightErrorCode.Disconnected, 'No Midnight wallet connected'), target: TARGET, sender: SENDER.extension });
    return;
  }
  const consentHolds = pinMidnightConsent(request.origin);
  const reply = (data?: unknown, error?: ReturnType<typeof midnightApiError>) =>
    sendResponse({ id: request.id, data, error, target: TARGET, sender: SENDER.extension });
  try {
    const { mod, gate, midnightStore } = await loadPrivateBalanceGate();
    if (midnightStore.privateSyncStatus === 'synced') {
      reply(syncedMidnightShieldedBalances(midnightStore.privateSyncStatus, midnightStore.balances.shieldedTokens));
      return;
    }
    // Not synced yet: park the read and prompt the user in the side panel; the
    // gate answers every call from this site once the scan completes
    // (midnightPrivateBalanceGate.ts). A declined tab fails fast until closed.
    const tabId = request.send?.tab?.id;
    const origin = request.origin as string;
    if (typeof tabId !== 'number') {
      reply(undefined, midnightApiError(MidnightErrorCode.InternalError, 'No tab context for this request'));
      return;
    }
    if (gate.isDeclined(tabId)) {
      reply(undefined, midnightApiError(MidnightErrorCode.Rejected, mod.GATE_REASON_DECLINED));
      return;
    }
    const key = `${wallet.id}:${origin}`;
    const { first } = gate.join(key, tabId, (outcome) => {
      // `=== false`: this tsconfig does not narrow a boolean discriminant in an else branch.
      if (outcome.ok === false) {
        reply(undefined, midnightApiError(outcome.code, outcome.reason));
        return;
      }
      if (!consentHolds()) {
        reply(undefined, midnightConsentLost().error);
        return;
      }
      reply(outcome.balances);
    });
    if (!first) return;
    const payload = {
      website: origin,
      status: midnightStore.privateSyncStatus,
      progress: midnightStore.privateSyncProgress,
    };
    debugLog('🌙 connector getShieldedBalances: parked until the private sync completes', { origin, status: payload.status });
    parkMidnightRequest('midnight_privateBalanceAccess', payload, tabId)
      .then(() => gate.awaitSynced(key))
      .catch((error: unknown) => {
        const { code, reason } = parseMidnightMiniGeroError(error, MidnightErrorCode.Disconnected, mod.GATE_REASON_WALLET_CHANGED);
        const declined = code === MidnightErrorCode.Rejected;
        if (declined) gate.declineTab(tabId);
        gate.settle(key, { ok: false, code: declined ? code : MidnightErrorCode.Disconnected, reason });
      });
  } catch (error) {
    reply(undefined, midnightApiError(MidnightErrorCode.InternalError, getErrorMessage(error)));
  }
});

app.add(MIDNIGHT_METHOD.getDustBalance, async (request, sendResponse) => {
  // Server-side whitelist gate (defense-in-depth): only a connected origin may
  // read wallet data. Mirrors the Cardano reads; a non-connected origin gets
  // Disconnected instead of silently leaking addresses/balances/history.
  if (!WalletStore.isWhitelisted(request.origin)) {
    sendResponse({ id: request.id, error: midnightApiError(MidnightErrorCode.Disconnected, 'Not connected'), target: TARGET, sender: SENDER.extension });
    return;
  }
  const { midnightStore } = await import('@/stores/midnightStore');
  const wallet = requireMidnightWallet();
  if (!wallet) {
    sendResponse({ id: request.id, error: midnightApiError(MidnightErrorCode.Disconnected, 'No Midnight wallet connected'), target: TARGET, sender: SENDER.extension });
    return;
  }
  // The merged Path A + Path B balance the battery shows (issue 1118), not the
  // store's Path-A `dustState`: a wallet whose DUST comes from a Cardano cNIGHT
  // registration reads {cap:0,balance:0} there, and a dapp would conclude it
  // cannot pay fees.
  const figures = await connectorDustBalance(wallet.network, midnightStore.addresses?.unshielded, midnightStore.addresses?.dust);
  if (!figures) {
    // Don't guess: reporting {cap:0,balance:0} would read as "you have zero
    // DUST" when the truth is "not loaded yet" — force the dapp to retry.
    sendResponse({ id: request.id, error: midnightApiError(MidnightErrorCode.InternalError, 'DUST state not yet loaded'), target: TARGET, sender: SENDER.extension });
    return;
  }
  sendResponse({
    id: request.id,
    data: { cap: figures.cap.toString(), balance: figures.balance.toString() },
    target: TARGET,
    sender: SENDER.extension,
  });
});

app.add(MIDNIGHT_METHOD.getTxHistory, async (request, sendResponse) => {
  // Server-side whitelist gate (defense-in-depth): only a connected origin may
  // read wallet data. Mirrors the Cardano reads; a non-connected origin gets
  // Disconnected instead of silently leaking addresses/balances/history.
  if (!WalletStore.isWhitelisted(request.origin)) {
    sendResponse({ id: request.id, error: midnightApiError(MidnightErrorCode.Disconnected, 'Not connected'), target: TARGET, sender: SENDER.extension });
    return;
  }
  const { midnightStore } = await import('@/stores/midnightStore');
  const wallet = requireMidnightWallet();
  if (!wallet) {
    sendResponse({ id: request.id, error: midnightApiError(MidnightErrorCode.Disconnected, 'No Midnight wallet connected'), target: TARGET, sender: SENDER.extension });
    return;
  }
  const { pageNumber, pageSize } = (request.data as { pageNumber?: number; pageSize?: number } | undefined) ?? {};
  const size = typeof pageSize === 'number' && pageSize > 0 ? pageSize : 20;
  const page = typeof pageNumber === 'number' && pageNumber >= 0 ? pageNumber : 0;
  const slice = midnightStore.transactions.slice(page * size, page * size + size);
  // Gero tracks confirmed/pending/failed; the connector's TxStatus distinguishes
  // finalized/confirmed/pending/discarded with per-segment executionStatus we
  // don't track yet (D8 in the July 2026 audit) — map to the closest fit with
  // an empty executionStatus placeholder rather than inventing data.
  const entries = slice.map(tx => ({
    txHash: tx.hash,
    txStatus: tx.status === 'pending'
      ? { status: 'pending' as const }
      : tx.status === 'failed'
        ? { status: 'discarded' as const }
        : { status: 'confirmed' as const, executionStatus: {} },
  }));
  sendResponse({ id: request.id, data: entries, target: TARGET, sender: SENDER.extension });
});

app.add(MIDNIGHT_METHOD.getConfiguration, async (request, sendResponse) => {
  // Server-side whitelist gate (defense-in-depth): only a connected origin may
  // read wallet data. Mirrors the Cardano reads; a non-connected origin gets
  // Disconnected instead of silently leaking addresses/balances/history.
  if (!WalletStore.isWhitelisted(request.origin)) {
    sendResponse({ id: request.id, error: midnightApiError(MidnightErrorCode.Disconnected, 'Not connected'), target: TARGET, sender: SENDER.extension });
    return;
  }
  const wallet = requireMidnightWallet();
  if (!wallet) {
    sendResponse({ id: request.id, error: midnightApiError(MidnightErrorCode.Disconnected, 'No Midnight wallet connected'), target: TARGET, sender: SENDER.extension });
    return;
  }
  try {
    const { getMidnightEndpoints } = await import('@/chains/midnight/midnightConfig');
    const { midnightStore } = await import('@/stores/midnightStore');
    const endpoints = getMidnightEndpoints(wallet.network);
    if (!endpoints) throw new Error(`No Midnight endpoints configured for network ${wallet.network}`);
    sendResponse({
      id: request.id,
      data: connectorConfiguration(endpoints, midnightStore.proofServer, midnightSdkNetworkId(wallet.network)),
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (error) {
    sendResponse({ id: request.id, error: midnightApiError(MidnightErrorCode.InternalError, getErrorMessage(error)), target: TARGET, sender: SENDER.extension });
  }
});

app.add(MIDNIGHT_METHOD.getConnectionStatus, async (request, sendResponse) => {
  const wallet = requireMidnightWallet();
  if (!wallet) {
    sendResponse({ id: request.id, data: { status: 'disconnected' }, target: TARGET, sender: SENDER.extension });
    return;
  }
  sendResponse({
    id: request.id,
    data: { status: 'connected', networkId: midnightSdkNetworkId(wallet.network) },
    target: TARGET,
    sender: SENDER.extension,
  });
});

/**
 * Relay a balanced + sealed (proofs, signatures, cryptographically bound) tx
 * to the network. The connector is a submit-only relayer here, mirroring
 * midnight-tx.service's submitSignedTx — no build/balance/sign happens.
 */
app.add(MIDNIGHT_METHOD.submitTransaction, async (request, sendResponse) => {
  // Server-side whitelist gate (defense-in-depth), like the other Midnight handlers.
  if (!WalletStore.isWhitelisted(request.origin)) {
    sendResponse({ id: request.id, error: midnightApiError(MidnightErrorCode.Disconnected, 'Not connected'), target: TARGET, sender: SENDER.extension });
    return;
  }
  const wallet = requireMidnightWallet();
  if (!wallet) {
    sendResponse({ id: request.id, error: midnightApiError(MidnightErrorCode.Disconnected, 'No Midnight wallet connected'), target: TARGET, sender: SENDER.extension });
    return;
  }
  const tx = (request.data as { tx?: string } | undefined)?.tx;
  if (typeof tx !== 'string' || !tx) {
    sendResponse({ id: request.id, error: midnightApiError(MidnightErrorCode.InvalidRequest, 'tx is required'), target: TARGET, sender: SENDER.extension });
    return;
  }
  // Sends on this network are paused for a network upgrade, or closed to this
  // build until it updates (midnightWriteGate.ts): answer at once, with the same
  // sentence the wallet shows, before any request. The side panel's site
  // tracker shows the refusal too.
  const writeBlock = await midnightWriteBlock(wallet.network);
  if (writeBlock) {
    const { midnightActions } = await import('@/stores/midnightStore');
    midnightActions.recordSiteActivity(request.origin as string, { type: 'submit-failed', reason: 'paused' });
    sendResponse({
      id: request.id,
      error: midnightApiError(MidnightErrorCode.InternalError, readableMidnightError(writeBlock, {}, wallet.network)),
      target: TARGET,
      sender: SENDER.extension,
    });
    return;
  }
  const origin = request.origin as string;
  const { midnightActions } = await import('@/stores/midnightStore');
  midnightActions.recordSiteActivity(origin, { type: 'submit-start' });
  try {
    const { getMidnightApi } = await import('@/api/midnight-api');
    const api = getMidnightApi(wallet.network);
    // A sealed tx (balanceUnsealedTransaction's output, or anything the dapp
    // proved and bound itself) is already final: the sidecar's finalize relay
    // would try to prove it again and throw. Route it to submit-proven.
    // Judged by the ledger the chain runs; a transaction of the other ledger can't be submitted at all.
    const submission = await classifyConnectorSubmission(tx, midnightSdkNetworkId(wallet.network));
    if (submission.kind === 'otherLedger') throw new Error(otherLedgerSubmissionReason(wallet.network, submission));
    const sealed = submission.kind === 'sealed';
    // An unsealed tx is proved by Gero Cloud on the way through (`/tx/submit`
    // → sidecar finalize), which hands Gero its proof inputs. Allowed only when
    // the user chose Gero Cloud and accepted its notice (PRIV-01); in local or
    // zkPaaS mode the wallet seals its own transfers, so this never applies.
    if (!sealed) {
      const { midnightStore } = await import('@/stores/midnightStore');
      const { hasMidnightProvingConsent } = await import('@/chains/midnight/midnightProvingConsent');
      if (midnightStore.proofServer.mode !== 'remote' || !hasMidnightProvingConsent(midnightStore.shieldedProvingConsent, 'cloud')) {
        throw new Error('This transaction is not proven, and GeroWallet is not set to prove it with Gero Cloud. Prove and seal it before submitting.');
      }
    }
    // Lets a lost submit reply be settled by finding the tx on chain.
    const watch = { identifiers: await midnightTxIdentifiers(tx, wallet.network, sealed) };
    const submitted = sealed
      ? await api.submitProvenMidnightTx({ signedTxHex: tx, waitFor: 'Submitted' }, watch)
      : await api.submitMidnightTx({ signedTxHex: tx, waitFor: 'Submitted' }, watch);
    // Shown to the user as the tx id. The ledger hash when the relay reports
    // one (the finalize path), so it matches what history will show; a sealed
    // tx goes through submit-proven, which never reports one, and falls back
    // to the extrinsic hash (see midnightTxHash.ts).
    const { historyHashForSubmittedTx } = await import('@/chains/midnight/midnightTxHash');
    midnightActions.recordSiteActivity(origin, { type: 'submitted', txId: submitted ? historyHashForSubmittedTx(submitted) : undefined });
    sendResponse({ id: request.id, data: undefined, target: TARGET, sender: SENDER.extension });
  } catch (error) {
    midnightActions.recordSiteActivity(origin, { type: 'submit-failed', reason: 'other' });
    // A paused network, a changed ledger, a busy prover or no answer is not the
    // dapp's mistake: InternalError with the readable reason (midnightApiError.ts).
    // InvalidRequest stays for a request the dapp got wrong.
    const code = isMidnightServerSideFailure(error) ? MidnightErrorCode.InternalError : MidnightErrorCode.InvalidRequest;
    sendResponse({ id: request.id, error: midnightApiError(code, getErrorMessage(error)), target: TARGET, sender: SENDER.extension });
  }
});

/**
 * Opens the sign-data approval view in the mini-gero side panel (password/PRF
 * wallets only — Midnight has no hardware-wallet support, see the July 2026
 * gap analysis). Same side-panel-only routing as `connect` above — no popup
 * fallback. The panel itself calls MessageTypes.SIGN_MIDNIGHT_CONNECTOR_DATA
 * once the user authenticates; see walletBg.signMidnightConnectorData for the
 * actual signing + mandatory prefix logic.
 */
app.add(MIDNIGHT_METHOD.signData, (request, sendResponse) => {
  const { id, origin, send, data } = request;
  const reply = (opts: ReplyOpts) => {
    sendResponse({ id, ...opts, target: TARGET, sender: SENDER.extension });
  };
  const currentWallet = walletManager.getWallet();
  if (!currentWallet || currentWallet.chain !== Blockchain.MIDNIGHT) {
    reply({ error: midnightApiError(MidnightErrorCode.Disconnected, 'No Midnight wallet connected') });
    return true;
  }
  if (walletStore.isLocked) {
    reply({ error: midnightApiError(MidnightErrorCode.Disconnected, 'Wallet is locked') });
    return true;
  }
  // Same fast-path/whitelist split as Cardano's signTx/signData: the content
  // relay now sends this straight through (see messaging.ts) so the user
  // gesture survives to sidePanel.open(); enforce the connect-first
  // requirement here instead of in that pre-check round-trip.
  if (!WalletStore.isWhitelisted(origin)) {
    reply({ error: midnightApiError(MidnightErrorCode.Disconnected, 'Not connected. Call connect() first') });
    return true;
  }
  const tabId = send.tab?.id;
  if (typeof tabId !== 'number') {
    reply({ error: midnightApiError(MidnightErrorCode.InternalError, 'No tab context for this request') });
    return true;
  }
  // Unlike `connect` (above), signData does NOT use the sticky-denial
  // tracker: each call carries materially different data (a login challenge,
  // an attestation, ...), so blocking every FUTURE signData request because
  // the user declined one unrelated one would be a functionality regression,
  // not a security improvement. `connect` is coherent to sticky-deny because
  // it's always the same idempotent action; signData isn't.
  const signDataPayload = { data, ...promptSite(origin, send) };

  // Parked until this tab's panel connects, as connect above.
  const consentHolds = pinMidnightConsent(origin);
  parkMidnightRequest(MIDNIGHT_METHOD.signData, signDataPayload, tabId)
    .then((response: BackgroundResponse) => reply(consentHolds() ? { data: response.data } : midnightConsentLost()))
    .catch(err => reply({
      // Same reasoning as connect's catch above: the fallback must not be
      // Rejected, or a dapp branching on error.code === 'Rejected' would
      // be told "the user declined" for e.g. a panel-closed/internal
      // failure that was never an actual decision.
      error: parseMidnightMiniGeroError(err, MidnightErrorCode.InternalError, 'Failed to complete the signing request'),
    }));
  return true;
});

app.add(MIDNIGHT_METHOD.hintUsage, (request, sendResponse) => {
  // No usage-hinted permission pre-prompting implemented yet (Phase 1 scope,
  // separate from the sticky-denial tracking on `connect` above) — resolve
  // immediately with void per the spec's required return type.
  sendResponse({ id: request.id, data: undefined, target: TARGET, sender: SENDER.extension });
});

/**
 * DApp Connector balanceUnsealedTransaction: the dapp hands over a proven,
 * unbound tx; the wallet funds it, pays the DUST fee, signs and seals it.
 * Validation and the contribution summary happen BEFORE the user is prompted
 * (a malformed or unsupported request never opens the panel); the approval
 * view lists exactly what the wallet will add. Same side-panel-only routing
 * and fast-path/whitelist split as makeTransfer.
 */
app.add(MIDNIGHT_METHOD.balanceUnsealedTransaction, (request, sendResponse) => {
  const { id, origin, send, data } = request;
  // Once only: the catch-all in answerBalanceUnsealedTransaction must never answer twice.
  const reply = replyOnce((opts: ReplyOpts) => {
    sendResponse({ id, ...opts, target: TARGET, sender: SENDER.extension });
  });
  const currentWallet = walletManager.getWallet();
  if (!currentWallet || currentWallet.chain !== Blockchain.MIDNIGHT) {
    reply({ error: midnightApiError(MidnightErrorCode.Disconnected, 'No Midnight wallet connected') });
    return true;
  }
  if (walletStore.isLocked) {
    reply({ error: midnightApiError(MidnightErrorCode.Disconnected, 'Wallet is locked') });
    return true;
  }
  if (!WalletStore.isWhitelisted(origin)) {
    reply({ error: midnightApiError(MidnightErrorCode.Disconnected, 'Not connected. Call connect() first') });
    return true;
  }
  const tabId = send.tab?.id;
  if (typeof tabId !== 'number') {
    reply({ error: midnightApiError(MidnightErrorCode.InternalError, 'No tab context for this request') });
    return true;
  }
  if (refuseMidnightReadOnly(currentWallet.network, reply)) return true;
  // The wallet the site's permission was checked against, as in balanceSealedTransaction below:
  // the checks await, and the prompt is stamped with whichever wallet is active when it is parked.
  const { id: walletId, network: walletNetwork } = currentWallet;
  // Answers on every path, a throw included (issue 1619).
  void answerBalanceUnsealedTransaction(data, reply, {
    resolveLedger: () => resolveMidnightLedger(currentWallet.network),
    validate: (d) => validateConnectorBalanceRequest(d, currentWallet.network),
    loadWallet: async () => {
      const { midnightActions, midnightStore } = await import('@/stores/midnightStore');
      return {
        ownUnshieldedAddress: midnightStore.addresses.unshielded,
        recordActivity: (event) => midnightActions.recordSiteActivity(origin, event),
      };
    },
    prompt: (tx, ownAddress) => connectorBalancePrompt(tx, midnightSdkNetworkId(currentWallet.network), ownAddress),
    sameWalletStill: () => {
      const now = walletManager.getWallet();
      return now?.id === walletId && now.network === walletNetwork && !walletStore.isLocked && WalletStore.isWhitelisted(origin);
    },
    park: (payloadData): Promise<BackgroundResponse> =>
      parkMidnightRequest(MIDNIGHT_METHOD.balanceUnsealedTransaction, { data: payloadData, ...promptSite(origin, send) }, tabId),
    apiError: midnightApiError,
    parseParkError: parseMidnightMiniGeroError,
  });
  return true;
});

/**
 * DApp Connector balanceSealedTransaction: the dapp hands over another
 * party's SEALED transaction (a swap offer made with makeIntent); the wallet
 * adds its own signed intent (what the offer asks for in, what it gives out),
 * pays the DUST fee and returns the sealed result. Ledger 9 only. Validation,
 * the give/receive summary and the funds check happen BEFORE the user is
 * prompted. It is shown in the balance approval (`sealed: true`), so it is
 * parked under that method; same side-panel-only routing as
 * balanceUnsealedTransaction.
 */
app.add(MIDNIGHT_METHOD.balanceSealedTransaction, (request, sendResponse) => {
  const { id, origin, send, data } = request;
  // Once only: the catch-all below must never answer a request already answered.
  const reply = replyOnce((opts: ReplyOpts) => {
    sendResponse({ id, ...opts, target: TARGET, sender: SENDER.extension });
  });
  const currentWallet = walletManager.getWallet();
  if (!currentWallet || currentWallet.chain !== Blockchain.MIDNIGHT) {
    reply({ error: midnightApiError(MidnightErrorCode.Disconnected, 'No Midnight wallet connected') });
    return true;
  }
  if (walletStore.isLocked) {
    reply({ error: midnightApiError(MidnightErrorCode.Disconnected, 'Wallet is locked') });
    return true;
  }
  if (!WalletStore.isWhitelisted(origin)) {
    reply({ error: midnightApiError(MidnightErrorCode.Disconnected, 'Not connected. Call connect() first') });
    return true;
  }
  const tabId = send.tab?.id;
  if (typeof tabId !== 'number') {
    reply({ error: midnightApiError(MidnightErrorCode.InternalError, 'No tab context for this request') });
    return true;
  }
  if (refuseMidnightReadOnly(currentWallet.network, reply)) return true;
  // The wallet the site's permission was checked against. The checks below
  // await, and the prompt is stamped with whichever wallet is active when it
  // is parked (sendToMiniGero), so a switch in between would show another
  // wallet a prompt this site was never allowed to send it.
  const { id: walletId, network: walletNetwork } = currentWallet;
  const sameWalletStill = () => {
    const now = walletManager.getWallet();
    return now?.id === walletId && now.network === walletNetwork && !walletStore.isLocked && WalletStore.isWhitelisted(origin);
  };
  void (async () => {
    try {
      await resolveMidnightLedger(currentWallet.network).catch(() => { /* the check below names it */ });
      const validation = validateConnectorBalanceRequest(data, currentWallet.network);
      if (validation.ok === false) {
        // A ledger the wallet could not read is its own failure, not a bad request.
        const code = validation.internal ? MidnightErrorCode.InternalError : MidnightErrorCode.InvalidRequest;
        reply({ error: midnightApiError(code, validation.reason) });
        return;
      }
      const { midnightActions, midnightStore } = await import('@/stores/midnightStore');
      // Completed from the wallet's synced coins: no prompt before that sync (as makeIntent, review S1).
      if (!connectorIntentSyncReady(midnightStore)) {
        reply({ error: midnightApiError(MidnightErrorCode.InternalError, CONNECTOR_NOT_SYNCED_REASON) });
        return;
      }
      const prompt = await sealedBalancePrompt(
        validation.tx, midnightSdkNetworkId(currentWallet.network), midnightStore.addresses.unshielded,
      );
      if (prompt.ok === false) {
        // A ledger the wallet could not read is its own failure, not a bad request.
        const code = prompt.internal ? MidnightErrorCode.InternalError : MidnightErrorCode.InvalidRequest;
        reply({ error: midnightApiError(code, prompt.reason) });
        return;
      }
      // Against the coins the builder may select: never those the sealed part already spends.
      const fundable = {
        lastSync: midnightStore.lastSync,
        utxos: sealedSelectableUtxos(validation.tx, midnightSdkNetworkId(currentWallet.network), midnightStore.utxos),
      };
      if (uncoveredIntentInput(prompt.gives.map((give) => ({ type: give.token.toLowerCase(), value: give.amount })), fundable)) {
        reply({ error: midnightApiError(MidnightErrorCode.InsufficientFunds, 'The wallet does not hold enough of a token this transaction asks for') });
        return;
      }
      if (!sameWalletStill()) {
        reply({ error: midnightApiError(MidnightErrorCode.Disconnected, 'The active wallet changed or locked while the request was checked') });
        return;
      }
      const payload = {
        data: { tx: validation.tx, sealed: true, contributions: prompt.gives, receives: prompt.receives, payments: prompt.payments },
        ...promptSite(origin, send),
      };
      // Usually called without a user gesture left (the dapp fetched the offer first): park it, as balanceUnsealedTransaction.
      midnightActions.recordSiteActivity(origin, { type: 'funding' });
      await parkMidnightRequest(MIDNIGHT_METHOD.balanceUnsealedTransaction, payload, tabId)
        .then((response: BackgroundResponse) => {
          if (!sameWalletStill()) {
            reply(midnightConsentLost());
            return;
          }
          // Answer first: a failure to record the activity must not turn a built transaction into an error.
          reply({ data: response.data }); // response.data === { tx }
          midnightActions.recordSiteActivity(origin, { type: 'funding-done' });
        })
        .catch(err => {
          const error = parseMidnightMiniGeroError(err, MidnightErrorCode.InternalError, 'Failed to complete the sealed transaction');
          midnightActions.recordSiteActivity(origin, {
            type: 'funding-failed',
            reason: error.code === MidnightErrorCode.Rejected ? 'declined' : 'other',
          });
          reply({ error });
        });
    } catch {
      // A failed import, prompt read or funds check still answers the dapp, which would otherwise wait forever.
      reply({ error: midnightApiError(MidnightErrorCode.InternalError, 'Failed to complete the sealed transaction') });
    }
  })();
  return true;
});

const validateMakeTransferInputs = validateMidnightConnectorTransfer;

// ─── Proving delegation (`getProvingProvider`) ───────────────────────────
//
// The page builds the ProvingProvider object itself (midnightProvingBridge.ts)
// and streams each proof's preimage + the dapp's circuit key material here
// in chunks; these handlers store the chunks, then prove against the user's
// configured proof server (local docker / Arkhia zkPaaS / the network
// default when on Gero Cloud) via midnightDappProving.ts. The dapp never
// sees the server URL or credentials. All four re-check the origin's
// whitelist server-side (requireMidnightProvingOrigin) like every other
// post-connect handler — the content relay's pre-check alone would leave a
// window across a multi-chunk upload if the user disconnects the dapp.

type MidnightDappProvingModule = typeof midnightDappProving;
let midnightProvingUploads: InstanceType<MidnightDappProvingModule['ProvingUploadStore']> | undefined;

// The module is a static import now (see the note on the import block); what
// stays lazy is the upload store, created on first use rather than at load.
function loadMidnightDappProving(): {
  mod: MidnightDappProvingModule;
  store: NonNullable<typeof midnightProvingUploads>;
} {
  if (!midnightProvingUploads) midnightProvingUploads = new midnightDappProving.ProvingUploadStore();
  return { mod: midnightDappProving, store: midnightProvingUploads };
}

/**
 * Everything `origin` has in flight for DApp proving: uploads, browser jobs
 * queued in worker memory, rows staged for the browser prover, and a parked
 * "proof server needed" prompt (answered as cancel). A running job is left to
 * finish or time out (midnightDeviceProver.ts).
 */
function releaseMidnightProvingOrigin(origin: string): void {
  midnightProvingUploads?.dropOrigin(origin);
  // Rejected as 'disconnected': no Retry prompt, and the request's runner wipes its upload.
  dropDappJobsForOrigin(origin);
  void deleteDappJobsForOrigin(origin).catch(() => undefined);
  midnightProvingPark?.cancelOrigin(origin);
  // The side panel's "proof server needed" prompt and its badge count go too.
  const withdrawn = takeParkedSiteRequests(pendingDAppRequests, 'midnight_provingServer', origin);
  if (withdrawn.length === 0) return;
  const answer = JSON.stringify(midnightApiError(MidnightErrorCode.Disconnected, midnightDappProving.DAPP_PROVING_NOT_CONNECTED));
  withdrawn.forEach(({ entry }) => entry.resolve({ error: answer }));
  syncDappRequestBadge();
  for (const tabId of new Set(withdrawn.map(({ entry }) => entry.tabId))) {
    try {
      // The panel drops any prompt the worker no longer holds.
      miniGeroPorts.get(tabId)?.postMessage({ type: 'dapp-live', requestIds: panelLiveRequestIds(pendingDAppRequests, tabId) });
    } catch {
      // Port gone: a reconnecting panel gets the live list then.
    }
  }
}

/** The proving gate's question, asked again whenever access may have changed: a connected site of an unlocked wallet. */
function midnightProvingAllowed(origin: string): boolean {
  return !walletStore.isLocked && WalletStore.isWhitelisted(origin);
}

// Every way a site loses access passes through the background's walletStore:
// a disconnect from the connected-sites list, a logout and a wallet switch
// replace or edit `connectedDapps`, and a lock sets `isLocked` (the gate's
// requireMidnightWallet then refuses every site). After each change, every
// origin with proving work in flight that the gate would now refuse loses it
// (midnightProvingAccess.ts), instead of keeping it until it sends again.
watchMidnightProvingAccess(walletStore, {
  origins: () => [
    ...dappJobOrigins(),
    ...(midnightProvingUploads?.origins() ?? []),
    ...(midnightProvingPark?.origins() ?? []),
  ],
  allowed: midnightProvingAllowed,
  release: releaseMidnightProvingOrigin,
});

type MidnightProvingRequest = Parameters<Parameters<typeof app.add>[1]>[0];
type MidnightProvingReply = Parameters<Parameters<typeof app.add>[1]>[1];

/**
 * Common gate for the proving handlers: the origin must still be connected
 * (server-side whitelist re-check, defense-in-depth like the other
 * post-connect handlers) AND the active wallet must be an unlocked Midnight
 * wallet. Sends the Disconnected reply itself and returns null when either
 * fails. A refused origin also loses any uploads it had in flight, so a
 * disconnect mid-upload stops the buffering immediately rather than at the
 * TTL sweep.
 */
function requireMidnightProvingOrigin(
  request: MidnightProvingRequest,
  sendResponse: MidnightProvingReply,
): { wallet: NonNullable<ReturnType<typeof requireMidnightWallet>>; origin: string } | null {
  const refuse = (reason: string): null => {
    sendResponse({ id: request.id, error: midnightApiError(MidnightErrorCode.Disconnected, reason), target: TARGET, sender: SENDER.extension });
    return null;
  };
  const origin = request.origin;
  if (!origin || !WalletStore.isWhitelisted(origin)) {
    if (origin) releaseMidnightProvingOrigin(origin);
    return refuse(midnightDappProving.DAPP_PROVING_NOT_CONNECTED);
  }
  const wallet = requireMidnightWallet();
  if (!wallet) return refuse('No Midnight wallet connected');
  return { wallet, origin };
}

/**
 * What the browser prover offers a DApp's proofs: the flags from the private
 * store's mirror and whether this build hosts the shielded key set. Every
 * flag only narrows; off, DApp proofs route exactly as before.
 */
async function dappBrowserProvingAvailability(): Promise<midnightDappProving.DappBrowserProvingAvailability> {
  const [offered, threadedOffered] = await Promise.all([dappBrowserProvingOffered(), threadedProvingOffered()]);
  return { offered, threadedOffered, shieldedHosted: midnightShieldedKeysHosted() };
}

/** A new browser provider for one DApp request (midnightDappProving.ts never keeps one). */
function makeDappBrowserProvider(origin: string, threaded: boolean) {
  return makeDappBrowserProvingProvider({ origin, threaded, timeoutMs: midnightDappProving.DAPP_PROVING_TIMEOUT_MS });
}

/** Health of a server target, as the park's preflight asks it. */
async function checkDappProvingHealth(target: { url: string; headers?: Record<string, string>; source: string }): Promise<boolean> {
  // midnightLocalProver stays dynamic, see loadMidnightProvingPark.
  const { checkProofServerHealth } = await import('@/chains/midnight/midnightLocalProver');
  return checkProofServerHealth(target.url, { headers: target.headers, acceptNotFound: target.source === 'zkpaas' });
}

app.add(MIDNIGHT_METHOD.getProvingProvider, async (request, sendResponse) => {
  const gate = requireMidnightProvingOrigin(request, sendResponse);
  if (!gate) return;
  const { wallet, origin } = gate;
  try {
    const [{ mod }, { midnightStore }] = await Promise.all([
      loadMidnightDappProving(),
      import('@/stores/midnightStore'),
    ]);
    const source = await mod.preflightDappProving({
      origin,
      network: wallet.network,
      sdkNetworkId: midnightSdkNetworkId(wallet.network),
      proofServer: midnightStore.proofServer,
      provingConsent: midnightStore.shieldedProvingConsent,
    }, {
      checkHealth: checkDappProvingHealth,
      browser: { offered: dappBrowserProvingAvailability },
    });
    debugLog('🌙 connector getProvingProvider', { origin, source });
    sendResponse({ id: request.id, data: undefined, target: TARGET, sender: SENDER.extension });
  } catch (error) {
    sendResponse({ id: request.id, error: midnightApiError(MidnightErrorCode.InternalError, getErrorMessage(error)), target: TARGET, sender: SENDER.extension });
  }
});

app.add(MIDNIGHT_METHOD.provingUpload, async (request, sendResponse) => {
  const gate = requireMidnightProvingOrigin(request, sendResponse);
  if (!gate) return;
  try {
    const { store } = await loadMidnightDappProving();
    store.addChunk(gate.origin, request.data);
    sendResponse({ id: request.id, data: undefined, target: TARGET, sender: SENDER.extension });
  } catch (error) {
    sendResponse({ id: request.id, error: midnightApiError(MidnightErrorCode.InvalidRequest, getErrorMessage(error)), target: TARGET, sender: SENDER.extension });
  }
});

/**
 * "Proof server needed" prompt for dApp proofs whose server does not answer
 * (midnightProvingPark.ts): health preflight, then a parked side-panel
 * request whose approve means retry and whose reject means cancel.
 */
async function loadMidnightProvingPark() {
  const mod = provingParkModule;
  // midnightLocalProver stays dynamic: it is shared with the options bundle
  // (useProofServerSettings), where that import splits the ledger chunk.
  const { checkProofServerHealth, isProverNetworkError } = await import('@/chains/midnight/midnightLocalProver');
  if (!midnightProvingPark) {
    midnightProvingPark = new mod.ProvingPark({
      preflight: (target) => checkProofServerHealth(target.url, { headers: target.headers, acceptNotFound: target.source === 'zkpaas' }),
      prompt: (ctx, payload) => parkMidnightRequest('midnight_provingServer', payload, ctx.tabId)
        .then((): 'retry' => 'retry', (): 'cancel' => 'cancel'),
      // A browser prover that timed out or stopped parks like a server that did not answer.
      isUnreachable: (error) => midnightDappProving.isParkableDappProvingError(error, isProverNetworkError),
      // A site that lost access is never prompted again, whatever fails after the release.
      allowed: midnightProvingAllowed,
      now: Date.now,
    });
  }
  return midnightProvingPark;
}

/** Shared body of the `/check` and `/prove` handlers — they differ only in which runner they call. */
async function handleMidnightDappProving(
  op: 'runDappProvingCheck' | 'runDappProvingProve',
  request: MidnightProvingRequest,
  sendResponse: MidnightProvingReply,
): Promise<void> {
  const gate = requireMidnightProvingOrigin(request, sendResponse);
  if (!gate) return;
  const { wallet, origin } = gate;
  try {
    const [{ mod, store }, { makeLocalProvingProvider }, { midnightStore, midnightActions }, park] = await Promise.all([
      loadMidnightDappProving(),
      import('@/chains/midnight/midnightLocalProver'),
      import('@/stores/midnightStore'),
      loadMidnightProvingPark(),
    ]);
    // The site-activity card (mini-Gero) follows each /prove; /check is fast
    // and not worth a step of its own.
    const proving = op === 'runDappProvingProve';
    if (proving) midnightActions.recordSiteActivity(origin, { type: 'prove-start' });
    try {
      const reply = await mod[op](
        store,
        {
          makeProvider: makeLocalProvingProvider,
          park,
          canPrompt: (tabId) => miniGeroPorts.has(tabId),
          browser: { offered: dappBrowserProvingAvailability, makeProvider: makeDappBrowserProvider },
          checkHealth: checkDappProvingHealth,
        },
        {
          origin,
          network: wallet.network,
          sdkNetworkId: midnightSdkNetworkId(wallet.network),
          // The payload codec follows the chain's ledger.
          ledger: await resolveMidnightLedger(wallet.network),
          // Both read when each attempt resolves its target, so a parked retry follows a changed
          // choice and never uses a remote-prover grant the user has since revoked.
          get proofServer() { return midnightStore.proofServer; },
          get provingConsent() { return midnightStore.shieldedProvingConsent; },
          tabId: request.send?.tab?.id,
        },
        request.data,
      );
      if (proving) midnightActions.recordSiteActivity(origin, { type: 'prove-done' });
      sendResponse({ id: request.id, data: reply, target: TARGET, sender: SENDER.extension });
    } catch (error) {
      if (proving) {
        // A site that lost access meanwhile is no proof-server failure.
        const failure = midnightDappProving.dappProvingFailure(error, midnightProvingAllowed(origin));
        midnightActions.recordSiteActivity(origin, {
          type: 'prove-failed',
          reason: failure.activity,
        });
      }
      throw error;
    }
  } catch (error) {
    // The gate's question again: a site that lost access while its proof was queued, parked or
    // running gets the gate's own Disconnected answer, not a proof-server hint.
    const failure = midnightDappProving.dappProvingFailure(error, midnightProvingAllowed(origin));
    sendResponse({ id: request.id, error: midnightApiError(failure.code, failure.message ?? getErrorMessage(error)), target: TARGET, sender: SENDER.extension });
  }
}

app.add(MIDNIGHT_METHOD.provingCheck, (request, sendResponse) => handleMidnightDappProving('runDappProvingCheck', request, sendResponse));
app.add(MIDNIGHT_METHOD.provingProve, (request, sendResponse) => handleMidnightDappProving('runDappProvingProve', request, sendResponse));

/**
 * Opens the makeTransfer approval view in the mini-gero side panel (password/
 * PRF wallets only — Midnight has no hardware-wallet support). Same
 * side-panel-only routing as signData — no popup fallback.
 *
 * Public NIGHT and custom-token transfers. The panel builds +
 * DUST-balances + signs (but does NOT submit) via buildAndSignUnshieldedTransfer
 * and returns `{ tx }`; the dapp submits it via submitTransaction, which
 * proves + binds server-side. Shielded/mixed outputs and payFees:false reject
 * with InvalidRequest BEFORE the user is prompted (validateMakeTransferInputs).
 */
/**
 * DApp Connector `makeIntent` (dapp-connector-api 4.1.0): a purposefully
 * imbalanced, SEALED swap intent — what the wallet gives (`desiredInputs`)
 * against what it wants (`desiredOutputs`), for a counterparty to fill.
 *
 * Public (unshielded) legs, on a chain running ledger 8 or 9. Shielded legs,
 * an unread chain, give-only intents and malformed options reject with
 * InvalidRequest, a give the synced UTxOs cannot cover with InsufficientFunds,
 * and on ledger 9 a wallet not yet synced with InternalError, all BEFORE the
 * user is prompted. Validation is synchronous so the request is handed to the
 * panel while the dapp's click still counts as a gesture; without one it is
 * parked like balanceUnsealedTransaction.
 */
app.add(MIDNIGHT_METHOD.makeIntent, (request, sendResponse) => {
  const { id, origin, send, data } = request;
  const reply = (opts: ReplyOpts) => {
    sendResponse({ id, ...opts, target: TARGET, sender: SENDER.extension });
  };
  const currentWallet = walletManager.getWallet();
  if (!currentWallet || currentWallet.chain !== Blockchain.MIDNIGHT) {
    reply({ error: midnightApiError(MidnightErrorCode.Disconnected, 'No Midnight wallet connected') });
    return true;
  }
  if (walletStore.isLocked) {
    reply({ error: midnightApiError(MidnightErrorCode.Disconnected, 'Wallet is locked') });
    return true;
  }
  // Fast-pathed past the content whitelist pre-check, so enforce connect-first here.
  if (!WalletStore.isWhitelisted(origin)) {
    reply({ error: midnightApiError(MidnightErrorCode.Disconnected, 'Not connected. Call connect() first') });
    return true;
  }
  const tabId = send.tab?.id;
  if (typeof tabId !== 'number') {
    reply({ error: midnightApiError(MidnightErrorCode.InternalError, 'No tab context for this request') });
    return true;
  }
  if (refuseMidnightReadOnly(currentWallet.network, reply)) return true;
  // Synchronous (the dapp's gesture): the chain's ledger as last read. A
  // session reads it when it starts and every few minutes; read it now too,
  // so a retry after "could not read" works.
  void resolveMidnightLedger(currentWallet.network).catch(() => { /* named by the check */ });
  const validation = validateConnectorIntentRequest(data, currentWallet.network);
  if (validation.ok === false) {
    reply({ error: midnightApiError(MidnightErrorCode.InvalidRequest, validation.reason) });
    return true;
  }
  // Ledger 9 builds from the wallet's synced UTxOs (review S1): no prompt before that sync.
  if (knownMidnightLedger(currentWallet.network) === 9 && !connectorIntentSyncReady(midnightStoreSync)) {
    reply({ error: midnightApiError(MidnightErrorCode.InternalError, CONNECTOR_NOT_SYNCED_REASON) });
    return true;
  }
  if (uncoveredIntentInput(validation.inputs, midnightStoreSync)) {
    reply({ error: midnightApiError(MidnightErrorCode.InsufficientFunds, 'The wallet does not hold enough of a token this intent gives') });
    return true;
  }
  // Unknown right after a worker restart: `toSelf` is then left for the
  // panel to decide from its own store.
  const ownAddress = (midnightStoreSync.addresses.unshielded ?? '').toLowerCase();
  const payload = {
    data: {
      desiredInputs: validation.inputs.map((input) => ({ kind: 'unshielded', ...input })),
      // `toSelf` drives the approval's warning for a want paid to someone else.
      desiredOutputs: validation.outputs.map((output) => ({
        ...output, toSelf: ownAddress ? output.recipient.toLowerCase() === ownAddress : undefined,
      })),
      options: { intentId: validation.intentId, payFees: validation.payFees },
      ttlMinutes: Math.round(CONNECTOR_INTENT_TTL_MS / 60_000),
    },
    ...promptSite(origin, send),
  };
  const consentHolds = pinMidnightConsent(origin);
  parkMidnightRequest(MIDNIGHT_METHOD.makeIntent, payload, tabId)
    .then((response: BackgroundResponse) => reply(consentHolds() ? { data: response.data } : midnightConsentLost())) // response.data === { tx }
    .catch(err => reply({
      // Never Rejected on internal/panel failure (only a real user decline,
      // or the panel's InsufficientFunds after a failed build, arrives coded).
      error: parseMidnightMiniGeroError(err, MidnightErrorCode.InternalError, 'Failed to build the intent'),
    }));
  return true;
});

app.add(MIDNIGHT_METHOD.makeTransfer, (request, sendResponse) => {
  const { id, origin, send, data } = request;
  const reply = (opts: ReplyOpts) => {
    sendResponse({ id, ...opts, target: TARGET, sender: SENDER.extension });
  };
  const currentWallet = walletManager.getWallet();
  if (!currentWallet || currentWallet.chain !== Blockchain.MIDNIGHT) {
    reply({ error: midnightApiError(MidnightErrorCode.Disconnected, 'No Midnight wallet connected') });
    return true;
  }
  if (walletStore.isLocked) {
    reply({ error: midnightApiError(MidnightErrorCode.Disconnected, 'Wallet is locked') });
    return true;
  }
  // Fast-pathed past the content whitelist pre-check (to keep the user gesture
  // alive for sidePanel.open()), so enforce connect-first here — same as signData.
  if (!WalletStore.isWhitelisted(origin)) {
    reply({ error: midnightApiError(MidnightErrorCode.Disconnected, 'Not connected. Call connect() first') });
    return true;
  }
  const tabId = send.tab?.id;
  if (typeof tabId !== 'number') {
    reply({ error: midnightApiError(MidnightErrorCode.InternalError, 'No tab context for this request') });
    return true;
  }
  if (refuseMidnightReadOnly(currentWallet.network, reply)) return true;
  const validation = validateMakeTransferInputs(data, currentWallet.network);
  if (validation.ok === false) {
    reply({ error: midnightApiError(MidnightErrorCode.InvalidRequest, validation.reason) });
    return true;
  }
  // Answered before the prompt, as makeIntent does: the build's coin selection
  // is the authoritative check, but a wallet that plainly cannot pay should not
  // be asked to approve, and the dapp gets InsufficientFunds, not a server error.
  if (uncoveredIntentInput(transferOutputTotals(validation.outputs), midnightStoreSync)) {
    reply({ error: midnightApiError(MidnightErrorCode.InsufficientFunds, 'The wallet does not hold enough of a token this transfer pays') });
    return true;
  }
  const makeTransferPayload = { data: { ...(data as object), desiredOutputs: validation.outputs }, ...promptSite(origin, send) };

  // Parked until this tab's panel connects, as connect and makeIntent.
  const consentHolds = pinMidnightConsent(origin);
  parkMidnightRequest(MIDNIGHT_METHOD.makeTransfer, makeTransferPayload, tabId)
    .then((response: BackgroundResponse) => reply(consentHolds() ? { data: response.data } : midnightConsentLost())) // response.data === { tx }
    .catch(err => reply({
      // Never Rejected on internal/panel failure (only a real user decline
      // arrives as the panel's own Rejected) — same reasoning as signData.
      error: parseMidnightMiniGeroError(err, MidnightErrorCode.InternalError, 'Failed to build the transfer'),
    }));
  return true;
});

/**
 * Options-context (side-panel bundle): called by DAppOverlay.vue's Midnight
 * signData branch once the user has approved + authenticated. See
 * walletBg.signMidnightConnectorData for the midnight_signed_message: prefix
 * + BIP-340 signing logic.
 *
 * Request shape: `{ data: string, options: SignDataOptions, password?, prfSecret? }`.
 */
app.addToOptions(MessageTypes.SIGN_MIDNIGHT_CONNECTOR_DATA, async (request, sendResponse) => {
  try {
    const walletBg = walletManager.getWallet();
    if (!walletBg) throw new Error('No wallet logged in');
    if (walletBg.chain !== Blockchain.MIDNIGHT) {
      throw new Error('SIGN_MIDNIGHT_CONNECTOR_DATA called on non-Midnight wallet');
    }
    const { data, options, password, prfSecret } = request.data || {};
    if (typeof data !== 'string' || !data) throw new Error('data is required');
    const encoding = options?.encoding;
    if (encoding !== 'hex' && encoding !== 'base64' && encoding !== 'text') {
      throw new Error(`Unsupported encoding: ${encoding}`);
    }
    if (options?.keyType !== 'unshielded') {
      throw new Error(`Unsupported keyType: ${options?.keyType}. Only 'unshielded' is implemented`);
    }
    // Strict decode — shared with the approval popup's preview (see
    // midnightSignDataCodec.ts) so what the user is shown can never diverge
    // from what actually gets signed. Buffer.from(str,'hex'|'base64') is
    // LENIENT (silently truncates/skips invalid characters instead of
    // throwing), which would let a malicious dapp show a long deceptive
    // string while only a short, attacker-chosen prefix is actually signed.
    const { decodeSignDataPayload } = await import('@/chrome/midnightSignDataCodec');
    const dataBytes = decodeSignDataPayload(data, encoding);

    const prfBytes = prfSecret ? new Uint8Array(prfSecret) : undefined;
    const result = await walletBg.signMidnightConnectorData(new Uint8Array(dataBytes), password, prfBytes);
    sendResponse({
      id: request.id,
      // 4.1.0 `Signature.scheme`: optional, but naming it lets a dapp skip the
      // default-scheme fallback. The key is BIP-340 x-only (32 bytes).
      data: {
        success: true,
        signature: {
          data: result.dataHex, signature: result.signatureHex, verifyingKey: result.verifyingKeyHex, scheme: 'schnorr_bip340',
        },
      },
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (error) {
    sendResponse({
      id: request.id,
      data: { success: false, error: getErrorMessage(error) },
      target: TARGET,
      sender: SENDER.extension,
    });
  }
});

app.addToOptions(MessageTypes.SET_OPEN_MINI_GERO_ON_CLICK, async (request, sendResponse) => {
  try {
    // No Side Panel API (Opera) — the icon-click behavior toggle cannot apply;
    // fail with a clear reason instead of a generic thrown TypeError.
    if (!sidePanelSupported) {
      sendResponse({
        id: request.id,
        data: { success: false, error: 'Side Panel API is not available in this browser' },
        target: TARGET,
        sender: SENDER.extension,
      });
      return true;
    }
    // Only update panel behavior — storage is written directly by the component
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: !!request.data.value });
    sendResponse({
      id: request.id,
      data: { success: true },
      target: TARGET,
      sender: SENDER.extension,
    });
  } catch (error) {
    sendResponse({
      id: request.id,
      data: { success: false, error: getErrorMessage(error) },
      target: TARGET,
      sender: SENDER.extension,
    });
  }
  return true;
});

const openUI = async () => {
  // When openPanelOnActionClick is true, Chrome opens the side panel automatically
  // and onClicked does NOT fire. So if we're here, we always open the dashboard.
  await openDashboard();
};

chrome.action.onClicked.addListener(openUI);

app.listen();
// A badge left over from a previous service-worker life would point at nothing.
syncDappRequestBadge();

// Keep last. workerEventGate.ts holds what woke the worker until here:
// - push events, until the notify handlers are installed. They reach the vault and
//   announcement hooks bound above (vaultInviteHooks, vaultProposalHooks), so a push
//   released earlier would get the default hooks and show only the generic line;
// - ports, until every connect handler above (and storeMessagingBg's) is registered;
// - requests (sendMessage), until app.listen() above and every handler it dispatches to.
// All are released in this turn's last statements, so nothing above may await first.
installNotifyListeners();
openWorkerGates();
