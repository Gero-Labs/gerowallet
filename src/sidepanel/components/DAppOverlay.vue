<template>
  <BottomSheet
    :model-value="isVisible"
    variant="trust"
    :height="(currentRequest?.method === 'enable' || currentRequest?.method === 'midnight_connect' || currentRequest?.method === 'solana_connect' || currentRequest?.method === 'wcSessionProposal') ? '70%' : '85%'"
    @escape="onEscapeReject"
  >
    <div v-if="currentRequest" class="dapp-overlay">
      <!-- Queue indicator -->
      <div v-if="requestQueue.length > 0" class="queue-strip mb-2">
        <div class="queue-strip-header">
          <span class="grey--text text-caption">
            {{ $t('miniGero.requestQueueIndicator', { current: 1, total: requestQueue.length + 1 }) }}
          </span>
          <v-btn variant="text" size="x-small" color="error" @click="rejectAll()">{{ $t('miniGero.rejectAll') }}</v-btn>
        </div>
        <div
          v-for="item in requestQueue"
          :key="item.requestId"
          class="queue-strip-row"
        >
          <span class="grey--text text-caption queue-strip-label">
            <span class="queue-strip-method">{{ queuedItemMethod(item) }}</span>
            <span class="queue-strip-domain">· {{ queuedItemDomain(item) }}</span>
          </span>
          <v-btn icon variant="text" size="x-small" :aria-label="$t('miniGero.reject')" @click="rejectQueued(item.requestId)">
            <v-icon size="14" color="var(--g-text-3)">mdi-close</v-icon>
          </v-btn>
        </div>
      </div>

      <!-- Wallet identity: which wallet/network this request acts on. Shown
           once for every method (not duplicated per-branch below). Network
           badge only appears off mainnet, so the common case stays quiet. -->
      <div v-if="loggedWallet" class="wallet-identity-strip mb-2">
        <v-icon size="13" color="rgba(255,255,255,0.45)" class="mr-1">mdi-wallet-outline</v-icon>
        <span class="grey--text text-caption">{{ walletDisplayName(loggedWallet, geroStore.wallets) }}</span>
        <span v-if="loggedWallet.network !== Network.MAINNET" class="network-badge ml-2">{{ loggedWallet.network }}</span>
      </div>

      <!-- The request came from a frame embedded in a different top-level
           site. The domain shown below is the embedded frame's; say which site
           it sits inside so a trusted dApp framed by a hostile page stands out. -->
      <div v-if="embeddedInSite" class="embedded-site-strip mb-2">
        <v-icon size="13" color="warning" class="mr-1">mdi-picture-in-picture-top-right-outline</v-icon>
        <span class="warning--text text-caption">{{ $t('miniGero.embeddedIn', { site: embeddedInSite }) }}</span>
      </div>

      <!-- WalletConnect requests: the domain below is the peer's own claim. -->
      <WcVerifyNotice :verification="currentRequest.payload?.wcVerify" class="mb-2" />

      <!-- DApp Connect -->
      <div v-if="currentRequest.method === 'enable'" class="dapp-connect">
        <!-- Favicon + domain -->
        <div class="dapp-identity mb-4">
          <div class="favicon-wrapper">
            <img
              :src="faviconUrl"
              class="favicon-img"
              @error="onFaviconError"
              v-if="!faviconFailed"
            />
            <v-icon v-else size="32" :color="primaryColor">mdi-web</v-icon>
          </div>
          <div class="dapp-domain-info">
            <h3 class="white--text text-subtitle-1 font-weight-bold mb-0">{{ $t('miniGero.connectRequest') }}</h3>
            <span class="dapp-url"><span class="dapp-sub">{{ splitHost(enableDomain).sub }}</span><b class="dapp-root">{{ splitHost(enableDomain).root }}</b></span>
          </div>
        </div>

        <!-- Homograph / punycode warning: only when the hostname actually warrants it -->
        <div v-if="splitHost(enableDomain).suspicious" class="suspicious-host mb-3">
          <v-icon size="14" color="warning" class="mr-1">mdi-alert-outline</v-icon>
          <span class="t-caption">{{ $t('dapp.suspiciousHostname') }}</span>
        </div>

        <!-- Permissions. A checkbox here was fake agency: it gated a button the
             user had already decided to press, and taught them to click past
             consent UI. The grants are stated, not negotiated. -->
        <div class="permissions-section mb-4">
          <p class="t-label mb-2">{{ $t('navigation.allowTheSiteTo') }}</p>
          <div class="permission-row">
            <v-icon size="14" class="permission-check">mdi-check</v-icon>
            <span class="t-body-sm">{{ $t('navigation.viewAddressAndBalance') }}</span>
          </div>
          <div class="permission-row">
            <v-icon size="14" class="permission-check">mdi-check</v-icon>
            <span class="t-body-sm">{{ $t('miniGero.futureTransactionsNote') }}</span>
          </div>
        </div>

        <ConnectAccountPicker v-model="connectAccountId" :accounts="connectAccounts" :logged-id="connectLoggedId" class="mb-4" />

        <div class="action-buttons">
          <v-btn variant="outlined" rounded theme="dark" @click="reject()">{{ $t('miniGero.reject') }}</v-btn>
          <v-btn class="geroButton" rounded variant="flat" @click="approve(connectApproval())">
            {{ $t('miniGero.approve') }}
          </v-btn>
        </div>
      </div>

      <!-- Sign Transaction -->
      <div v-else-if="currentRequest.method === 'signTx'" class="dapp-sign-tx">
        <!-- Favicon + domain (same style as signData / connect) -->
        <div class="dapp-identity mb-4">
          <div class="favicon-wrapper">
            <img
              :src="faviconUrl"
              class="favicon-img"
              @error="onFaviconError"
              v-if="!faviconFailed"
            />
            <v-icon v-else size="32" color="warning">mdi-file-document-edit-outline</v-icon>
          </div>
          <div class="dapp-domain-info">
            <h3 class="white--text text-subtitle-1 font-weight-bold mb-0">{{ $t('miniGero.signTxRequest') }}</h3>
            <span class="dapp-url"><span class="dapp-sub">{{ splitHost(signDataDomain).sub }}</span><b class="dapp-root">{{ splitHost(signDataDomain).root }}</b></span>
          </div>
        </div>

        <!-- Decoded transaction summary -->
<TransactionDetailsCard
          v-if="signTxSummary"
          :outputs="signTxSummary.outputs"
          :withdrawal="signTxSummary.withdrawal"
          :totals="signTxSummary.totals"
          :risk-badge="txRiskBadge"
          :risk-loading="txRiskLoading"
          :cbor-hex="txCborForSummary"
          class="mb-3"
        />
        <div v-if="signTxSummary && formatFiatFromAda(signTxSummary.totals.youPayAda)" class="tx-fiat-approx mb-3">
          {{ formatFiatFromAda(signTxSummary.totals.youPayAda) }}
        </div>

        <!-- Every non-output effect (certificates, withdrawals, votes,
             proposals, mint/burn, collateral, reference inputs, required
             signers, validity) plus the blocking network banner. Shared with
             the popup fallback so both approval surfaces show the same thing. -->
        <TxApprovalIntents
          v-if="approvalSummary"
          :summary="approvalSummary"
          v-model:network-ack="networkMismatchAck"
          v-model:foreign-value-ack="foreignValueAck"
          v-model:market-ack="marketAck"
          v-model:inputs-misreported-ack="inputsMisreportedAck"
          :inputs-misreported="inputsMisreported"
          :primary-color="primaryColor"
        />

        <!-- Decode-failure guard: CBOR parse failed (signTxSummary is null while
             the payload itself decoded to a tx). Blocking — the user must
             explicitly acknowledge before the Sign button below unlocks. -->
        <div v-if="signTxDecodeFailed" class="tx-decode-failed-banner mb-3">
          <v-icon color="error" size="20" class="mr-2">mdi-alert-octagon-outline</v-icon>
          <div class="tx-expired-text">
            <div class="tx-expired-title">{{ $t('signTx.decodeFailedTitle') }}</div>
            <div class="tx-expired-body">{{ $t('signTx.decodeFailedBody') }}</div>
            <v-checkbox
              v-model="decodeFailedAck"
              color="error"
              hide-details
              theme="dark"
              density="compact"
              class="mt-2"
              :label="$t('signTx.decodeFailedAck')"
            />
          </div>
        </div>

        <!-- Proportional risk friction: quiet when Shield says low/medium/
             unverified (the badge above is enough); blocking only on "high". -->
        <div v-if="txRiskBadge && txRiskBadge.label === 'high'" class="tx-decode-failed-banner mb-3">
          <v-icon color="error" size="20" class="mr-2">mdi-shield-alert-outline</v-icon>
          <div class="tx-expired-text">
            <div class="tx-expired-title">{{ $t('signTx.highRiskTitle') }}</div>
            <div class="tx-expired-body">{{ $t('signTx.risk.highTooltip') }}</div>
            <v-checkbox
              v-model="highRiskAck"
              color="error"
              hide-details
              theme="dark"
              density="compact"
              class="mt-2"
              :label="$t('signTx.highRiskAck')"
            />
          </div>
        </div>

        <!-- Expired banner — shown once the live TTL countdown reaches 0. Sign buttons
             below all gate on `ttlDisplay.expired`, so the user is forced to reject. -->
        <div v-if="ttlDisplay.expired" class="tx-expired-banner">
          <v-icon color="error" size="20" class="mr-2">mdi-clock-alert-outline</v-icon>
          <div class="tx-expired-text">
            <div class="tx-expired-title">{{ $t('signTx.expiredTitle') }}</div>
            <div class="tx-expired-body">{{ $t('signTx.expiredBody') }}</div>
          </div>
        </div>

        <!-- Display only, after every warning above: inputs to outputs, an input the wallet can't
             resolve shown as unknown. Drawn only beside a summary: when the summary could not be built,
             the decode-failed warning stands alone rather than next to a simpler, confident picture. -->
        <TxApprovalFlow
          class="mb-3"
          :tx="approvalSummary ? approvalTx : null"
          :own-addresses="flowOwnAddresses"
          :own-utxos="provenOwnUtxos"
          :deposits="approvalDeposits"
          :token-info="resolveAssetInfo"
          :currency-symbol="networks.resolveCurrencySymbol(loggedWallet?.chain, loggedWallet?.network)"
        />

        <!-- Normal wallet: password input -->
        <template v-if="walletType === WalletType.Normal || walletType === WalletType.Google">
          <v-text-field
            v-if="!isPrfWallet && !isMpcWallet"
            v-model="spendingPassword"
            :type="showPassword ? 'text' : 'password'"
            :label="$t('miniGero.spendingPassword')"
            :append-inner-icon="showPassword ? 'mdi-eye' : 'mdi-eye-off'"
            :error-messages="signError"
            variant="outlined" density="compact" theme="dark"
            class="password-input"
            @click:append-inner="showPassword = !showPassword"
            @keyup.enter="signNormal"
          />
          <!-- MPC (Google) wallet: nothing to enter — signs with the session-cached
               key, so no password field and no instruction (just the Sign button). -->
          <template v-else-if="isMpcWallet">
            <p v-if="signError" class="error--text text-caption text-center mb-2">{{ signError }}</p>
          </template>
          <!-- PRF wallet: PassKey authentication -->
          <template v-else>
            <p class="grey--text text-body-2 text-center mb-2">{{ $t('miniGero.passKeyRequired') }}</p>
            <p v-if="signError" class="error--text text-caption text-center mb-2">{{ signError }}</p>
          </template>
        </template>

        <!-- Ledger wallet -->
        <template v-else-if="walletType === WalletType.Ledger">
          <div class="hw-notice pa-3 mb-3">
            <v-icon :color="primaryColor" class="mb-2">{{ isBT ? 'mdi-bluetooth' : 'mdi-usb' }}</v-icon>
            <p class="white--text text-body-2 text-center">{{ $t('miniGero.connectLedger') }}</p>
            <!-- Transport picker. Nano X over BLE never shows up in the WebUSB
                 chooser, so without this the user is stuck on "No device selected". -->
            <div v-if="loggedWallet?.btSupported" class="hw-transport-toggle">
              <ToggleSwitch
                :text-left="$t('wallet.usb')"
                icon-left="mdi-usb"
                :text-right="$t('wallet.bluetooth')"
                icon-right="mdi-bluetooth"
                :model-value="isBT"
                :disabled="signing"
                @update:model-value="isBT = $event"
              />
            </div>
          </div>
          <p v-if="signError" class="error--text text-caption text-center mb-2">{{ signError }}</p>
        </template>

        <!-- Trezor wallet -->
        <template v-else-if="walletType === WalletType.Trezor">
          <div class="hw-notice pa-3 mb-3">
            <v-icon :color="primaryColor" class="mb-2">mdi-usb</v-icon>
            <p class="white--text text-body-2 text-center">{{ $t('miniGero.connectTrezor') }}</p>
          </div>
          <p v-if="signError" class="error--text text-caption text-center mb-2">{{ signError }}</p>
        </template>

        <!-- Keystone wallet -->
        <template v-else-if="walletType === WalletType.Keystone">
          <div class="hw-notice pa-3 mb-3">
            <v-icon :color="primaryColor" class="mb-2">mdi-qrcode-scan</v-icon>
            <p class="white--text text-body-2 text-center">{{ $t('miniGero.keystoneSign') }}</p>
          </div>
          <p v-if="signError" class="error--text text-caption text-center mb-2">{{ signError }}</p>
        </template>
      </div>

      <!-- CIP-103 batch (issue 1108): every transaction reviewed in order, one approval for all.
           Software wallets only: the worker refuses a batch for a hardware wallet before the prompt. -->
      <div v-else-if="currentRequest.method === 'signTxs'" class="dapp-sign-tx" data-test="dapp-sign-txs">
        <div class="dapp-identity mb-4">
          <div class="favicon-wrapper">
            <img
              :src="faviconUrl"
              class="favicon-img"
              @error="onFaviconError"
              v-if="!faviconFailed"
            />
            <v-icon v-else size="32" color="warning">mdi-file-document-edit-outline</v-icon>
          </div>
          <div class="dapp-domain-info">
            <h3 class="white--text text-subtitle-1 font-weight-bold mb-0">{{ $t('signTxs.title') }}</h3>
            <span class="dapp-url"><span class="dapp-sub">{{ splitHost(signDataDomain).sub }}</span><b class="dapp-root">{{ splitHost(signDataDomain).root }}</b></span>
          </div>
        </div>

        <BatchTxReview
          :tx-cbors="signTxsCbors"
          :website="String(currentRequest.payload?.website ?? '')"
          :token-info="resolveAssetInfo"
          :primary-color="primaryColor"
          @update:blocked="(value: boolean) => { signTxsBlocked = value; }"
        />

        <template v-if="walletType === WalletType.Normal || walletType === WalletType.Google">
          <v-text-field
            v-if="!isPrfWallet && !isMpcWallet"
            v-model="spendingPassword"
            :type="showPassword ? 'text' : 'password'"
            :label="$t('miniGero.spendingPassword')"
            :append-inner-icon="showPassword ? 'mdi-eye' : 'mdi-eye-off'"
            :error-messages="signError"
            variant="outlined" density="compact" theme="dark"
            class="password-input"
            @click:append-inner="showPassword = !showPassword"
            @keyup.enter="signNormal"
          />
          <p v-else-if="isMpcWallet && signError" class="error--text text-caption text-center mb-2">{{ signError }}</p>
          <template v-else-if="isPrfWallet">
            <p class="grey--text text-body-2 text-center mb-2">{{ $t('miniGero.passKeyRequired') }}</p>
            <p v-if="signError" class="error--text text-caption text-center mb-2">{{ signError }}</p>
          </template>
        </template>
        <p v-else class="error--text text-caption text-center mb-2" data-test="sign-txs-hardware">{{ $t('signTxs.hardwareUnsupported') }}</p>
      </div>

      <!-- Sign Data -->
      <div v-else-if="currentRequest.method === 'signData'" class="dapp-sign-data">
        <!-- Favicon + domain (same style as connect) -->
        <div class="dapp-identity mb-4">
          <div class="favicon-wrapper">
            <img
              :src="faviconUrl"
              class="favicon-img"
              @error="onFaviconError"
              v-if="!faviconFailed"
            />
            <v-icon v-else size="32" color="error">mdi-file-sign</v-icon>
          </div>
          <div class="dapp-domain-info">
            <h3 class="white--text text-subtitle-1 font-weight-bold mb-0">{{ $t('miniGero.signDataRequest') }}</h3>
            <span class="dapp-url"><span class="dapp-sub">{{ splitHost(signDataDomain).sub }}</span><b class="dapp-root">{{ splitHost(signDataDomain).root }}</b></span>
          </div>
        </div>

        <!-- Signing address — payload.address is signed against but was
             previously never shown, so the user couldn't see which key attests. -->
        <div v-if="signDataAddress" class="signing-address-row mb-2">
          <span class="grey--text text-caption">{{ $t('signTx.signingAddress') }}</span>
          <span class="white--text text-caption signing-address-value">{{ filters.truncate(signDataAddress) }}</span>
        </div>

        <!-- Message content -->
        <p class="white--text text-body-2 font-weight-medium mb-2">{{ $t('navigation.signData') }}</p>
        <div class="sign-data-message">
          <p v-if="signDataDecodeError" class="decode-error text-caption">
            {{ $t('signTx.malformedSignData') }}
          </p>
          <p v-else class="white--text text-caption" style="word-break: break-all;">
            {{ signDataMessage }}
          </p>
        </div>

        <!-- Normal wallet: password input -->
        <template v-if="(walletType === WalletType.Normal || walletType === WalletType.Google) && !isPrfWallet && !isMpcWallet">
          <v-text-field
            v-model="spendingPassword"
            :type="showPassword ? 'text' : 'password'"
            :label="$t('miniGero.spendingPassword')"
            :append-inner-icon="showPassword ? 'mdi-eye' : 'mdi-eye-off'"
            :error-messages="signError"
            variant="outlined" density="compact" theme="dark"
            class="password-input"
            @click:append-inner="showPassword = !showPassword"
            @keyup.enter="signDataNormal"
          />
          <div class="action-buttons">
            <v-btn variant="outlined" rounded theme="dark" @click="rejectSign">{{ $t('miniGero.reject') }}</v-btn>
            <v-btn class="geroButton" rounded variant="flat" :loading="signing" :disabled="!spendingPassword || signDataDecodeError" @click="signDataNormal">
              {{ $t('miniGero.sign') }}
            </v-btn>
          </div>
        </template>

        <!-- MPC (Google) wallet: nothing to enter — signs with the session-cached key. -->
        <template v-else-if="isMpcWallet">
          <p v-if="signError" class="error--text text-caption text-center mb-2 mt-3">{{ signError }}</p>
          <div class="action-buttons">
            <v-btn variant="outlined" rounded theme="dark" @click="rejectSign">{{ $t('miniGero.reject') }}</v-btn>
            <v-btn class="geroButton" rounded variant="flat" :loading="signing" :disabled="!!signDataDecodeError" @click="signDataNormal">
              {{ $t('miniGero.sign') }}
            </v-btn>
          </div>
        </template>

        <!-- PRF wallet: PassKey authentication -->
        <template v-else-if="isPrfWallet">
          <p class="grey--text text-body-2 text-center mb-2 mt-3">{{ $t('miniGero.passKeyRequired') }}</p>
          <p v-if="signError" class="error--text text-caption text-center mb-2">{{ signError }}</p>
          <div class="action-buttons">
            <v-btn variant="outlined" rounded theme="dark" @click="rejectSign">{{ $t('miniGero.reject') }}</v-btn>
            <v-btn class="geroButton" rounded variant="flat" :loading="signing" :disabled="signDataDecodeError" @click="signDataPrf">
              {{ $t('miniGero.sign') }}
            </v-btn>
          </div>
        </template>

        <!-- Ledger wallet -->
        <template v-else-if="walletType === WalletType.Ledger">
          <div class="hw-notice pa-3 mb-3 mt-3">
            <v-icon :color="primaryColor" class="mb-2">mdi-usb</v-icon>
            <p class="white--text text-body-2 text-center">{{ $t('miniGero.connectLedger') }}</p>
          </div>
          <p v-if="signError" class="error--text text-caption text-center mb-2">{{ signError }}</p>
          <div class="action-buttons">
            <v-btn variant="outlined" rounded theme="dark" @click="rejectSign">{{ $t('miniGero.reject') }}</v-btn>
            <v-btn class="geroButton" rounded variant="flat" :loading="signing" :disabled="signDataDecodeError" @click="signDataHw">
              {{ $t('miniGero.sign') }}
            </v-btn>
          </div>
        </template>

        <!-- Trezor wallet -->
        <template v-else-if="walletType === WalletType.Trezor">
          <div class="hw-notice pa-3 mb-3 mt-3">
            <v-icon :color="primaryColor" class="mb-2">mdi-usb</v-icon>
            <p class="white--text text-body-2 text-center">{{ $t('miniGero.connectTrezor') }}</p>
          </div>
          <p v-if="signError" class="error--text text-caption text-center mb-2">{{ signError }}</p>
          <div class="action-buttons">
            <v-btn variant="outlined" rounded theme="dark" @click="rejectSign">{{ $t('miniGero.reject') }}</v-btn>
            <v-btn class="geroButton" rounded variant="flat" :loading="signing" :disabled="signDataDecodeError" @click="signDataHw">
              {{ $t('miniGero.sign') }}
            </v-btn>
          </div>
        </template>

        <!-- Keystone wallet: CIP-8 data signing over the QR channel -->
        <template v-else-if="walletType === WalletType.Keystone">
          <div class="hw-notice pa-3 mb-3 mt-3">
            <v-icon :color="primaryColor" class="mb-2">mdi-qrcode-scan</v-icon>
            <p class="white--text text-body-2 text-center">{{ $t('miniGero.keystoneSign') }}</p>
          </div>
          <p v-if="signError" class="error--text text-caption text-center mb-2">{{ signError }}</p>
          <div class="action-buttons">
            <v-btn variant="outlined" rounded theme="dark" @click="rejectSign">{{ $t('miniGero.reject') }}</v-btn>
            <v-btn class="geroButton" rounded variant="flat" :loading="signing" :disabled="signDataDecodeError" @click="signDataKeystone">
              {{ $t('miniGero.sign') }}
            </v-btn>
          </div>
        </template>

        <!-- Fallback -->
        <template v-else>
          <p v-if="signError" class="error--text text-caption text-center mb-2">{{ signError }}</p>
          <div class="action-buttons">
            <v-btn variant="outlined" rounded theme="dark" @click="rejectSign">{{ $t('miniGero.reject') }}</v-btn>
            <v-btn class="geroButton" rounded variant="flat" :loading="signing" :disabled="signDataDecodeError" @click="signDataNormal">
              {{ $t('miniGero.sign') }}
            </v-btn>
          </div>
        </template>
      </div>

      <!-- Bitcoin: Sign PSBT -->
      <div v-else-if="currentRequest.method === 'btcSignPsbt'" class="dapp-sign-tx">
        <div class="dapp-identity mb-4">
          <div class="favicon-wrapper">
            <img :src="faviconUrl" class="favicon-img" @error="onFaviconError" v-if="!faviconFailed" />
            <v-icon v-else size="32" color="warning">mdi-file-document-edit-outline</v-icon>
          </div>
          <div class="dapp-domain-info">
            <h3 class="white--text text-subtitle-1 font-weight-bold mb-0">{{ $t('bitcoin.signPsbtRequest') }}</h3>
            <span class="dapp-url"><span class="dapp-sub">{{ splitHost(signDataDomain).sub }}</span><b class="dapp-root">{{ splitHost(signDataDomain).root }}</b></span>
          </div>
        </div>

        <!-- Every output, the fee, the total and the inputs this wallet signs (same card as the popup) -->
        <BitcoinPsbtReview :review="btcPsbtReview" class="mb-3" />

        <template v-if="(walletType === WalletType.Normal || walletType === WalletType.Google) && !isPrfWallet">
          <v-text-field
            v-model="spendingPassword"
            :type="showPassword ? 'text' : 'password'"
            :label="$t('miniGero.spendingPassword')"
            :append-inner-icon="showPassword ? 'mdi-eye' : 'mdi-eye-off'"
            :error-messages="signError"
            variant="outlined" density="compact" theme="dark"
            class="password-input"
            @click:append-inner="showPassword = !showPassword"
            @keyup.enter="signBtcPsbtNormal"
          />
        </template>
        <template v-else-if="(walletType === WalletType.Normal || walletType === WalletType.Google) && isPrfWallet">
          <p class="grey--text text-body-2 text-center mb-2">{{ $t('miniGero.passKeyRequired') }}</p>
          <p v-if="signError" class="error--text text-caption text-center mb-2">{{ signError }}</p>
        </template>
        <!-- Hardware wallets: not yet supported for Bitcoin dApp signing in the
             panel — see the script-section comment above for why this is an
             honest deferral rather than a port of already-broken popup code. -->
        <template v-else>
          <p class="grey--text text-body-2 text-center mb-2 mt-3">{{ $t('bitcoin.walletTypeUnsupportedInPanel') }}</p>
        </template>
      </div>

      <!-- Bitcoin: Sign Message -->
      <div v-else-if="currentRequest.method === 'btcSignMessage'" class="dapp-sign-data">
        <div class="dapp-identity mb-4">
          <div class="favicon-wrapper">
            <img :src="faviconUrl" class="favicon-img" @error="onFaviconError" v-if="!faviconFailed" />
            <v-icon v-else size="32" color="error">mdi-file-sign</v-icon>
          </div>
          <div class="dapp-domain-info">
            <h3 class="white--text text-subtitle-1 font-weight-bold mb-0">{{ $t('bitcoin.signMessageRequest') }}</h3>
            <span class="dapp-url"><span class="dapp-sub">{{ splitHost(signDataDomain).sub }}</span><b class="dapp-root">{{ splitHost(signDataDomain).root }}</b></span>
          </div>
        </div>

        <!-- The signature scheme, named like a transaction tag (neutral, not painted) -->
        <span class="btc-scheme-tag mb-2">
          {{ btcMessageSigningType === 'bip322-simple' ? 'BIP-322' : 'ECDSA' }}
        </span>
        <div class="sign-data-message">
          <p class="white--text text-caption" style="word-break: break-all;">{{ btcMessageText }}</p>
        </div>

        <template v-if="(walletType === WalletType.Normal || walletType === WalletType.Google) && !isPrfWallet">
          <v-text-field
            v-model="spendingPassword"
            :type="showPassword ? 'text' : 'password'"
            :label="$t('miniGero.spendingPassword')"
            :append-inner-icon="showPassword ? 'mdi-eye' : 'mdi-eye-off'"
            :error-messages="signError"
            variant="outlined" density="compact" theme="dark"
            class="password-input"
            @click:append-inner="showPassword = !showPassword"
            @keyup.enter="signBtcMessageNormal"
          />
          <div class="action-buttons">
            <v-btn variant="outlined" rounded theme="dark" @click="rejectSign">{{ $t('miniGero.reject') }}</v-btn>
            <v-btn class="geroButton" rounded variant="flat" :loading="signing" :disabled="!spendingPassword" @click="signBtcMessageNormal">
              {{ $t('miniGero.sign') }}
            </v-btn>
          </div>
        </template>
        <template v-else-if="(walletType === WalletType.Normal || walletType === WalletType.Google) && isPrfWallet">
          <p class="grey--text text-body-2 text-center mb-2">{{ $t('miniGero.passKeyRequired') }}</p>
          <p v-if="signError" class="error--text text-caption text-center mb-2">{{ signError }}</p>
          <div class="action-buttons">
            <v-btn variant="outlined" rounded theme="dark" @click="rejectSign">{{ $t('miniGero.reject') }}</v-btn>
            <v-btn class="geroButton" rounded variant="flat" :loading="signing" @click="runBtcPrf(signBtcMessagePrf)">
              {{ $t('miniGero.sign') }}
            </v-btn>
          </div>
        </template>
        <!-- Hardware wallets: never supported for Bitcoin message signing —
             matches the popup's own BitcoinSignMessage.vue, which never
             offered this either. Not a scope reduction on my part. -->
        <template v-else>
          <p class="grey--text text-body-2 text-center mb-2 mt-3">{{ $t('bitcoin.hardwareMessageSigningNotSupported') }}</p>
          <div class="action-buttons">
            <v-btn variant="outlined" rounded theme="dark" block @click="rejectSign">{{ $t('miniGero.reject') }}</v-btn>
          </div>
        </template>
      </div>

      <!-- Midnight: Connect (DApp Connector connect()) -->
      <div v-else-if="currentRequest.method === 'midnight_connect'" class="dapp-connect">
        <div class="dapp-identity mb-4">
          <div class="favicon-wrapper">
            <img :src="faviconUrl" class="favicon-img" @error="onFaviconError" v-if="!faviconFailed" />
            <v-icon v-else size="32" :color="primaryColor">mdi-web</v-icon>
          </div>
          <div class="dapp-domain-info">
            <h3 class="white--text text-subtitle-1 font-weight-bold mb-0">{{ $t('miniGero.connectRequest') }}</h3>
            <span class="dapp-url"><span class="dapp-sub">{{ splitHost(enableDomain).sub }}</span><b class="dapp-root">{{ splitHost(enableDomain).root }}</b></span>
          </div>
        </div>

        <div v-if="splitHost(enableDomain).suspicious" class="suspicious-host mb-3">
          <v-icon size="14" color="warning" class="mr-1">mdi-alert-outline</v-icon>
          <span class="t-caption">{{ $t('dapp.suspiciousHostname') }}</span>
        </div>

        <div class="permissions-section mb-4">
          <p class="t-label mb-2">{{ $t('navigation.allowTheSiteTo') }}</p>
          <div class="permission-row">
            <v-icon size="14" class="permission-check">mdi-check</v-icon>
            <span class="t-body-sm">{{ $t('midnight.connector.viewAddressAndBalance') }}</span>
          </div>
          <div class="permission-row">
            <v-icon size="14" class="permission-check">mdi-check</v-icon>
            <span class="t-body-sm">{{ $t('midnight.connector.futureRequestsNote') }}</span>
          </div>
        </div>

        <ConnectAccountPicker v-model="connectAccountId" :accounts="connectAccounts" :logged-id="connectLoggedId" class="mb-4" />

        <div class="action-buttons">
          <v-btn variant="outlined" rounded theme="dark" @click="rejectMidnightConnect">{{ $t('miniGero.reject') }}</v-btn>
          <v-btn class="geroButton" rounded variant="flat" @click="approveMidnightConnect">
            {{ $t('miniGero.approve') }}
          </v-btn>
        </div>
      </div>

      <!-- Solana: Connect (Wallet Standard standard:connect) -->
      <div v-else-if="currentRequest.method === 'solana_connect'" class="dapp-connect">
        <div class="dapp-identity mb-4">
          <div class="favicon-wrapper">
            <img :src="faviconUrl" class="favicon-img" @error="onFaviconError" v-if="!faviconFailed" />
            <v-icon v-else size="32" :color="primaryColor">mdi-web</v-icon>
          </div>
          <div class="dapp-domain-info">
            <h3 class="white--text text-subtitle-1 font-weight-bold mb-0">{{ $t('miniGero.connectRequest') }}</h3>
            <span class="dapp-url"><span class="dapp-sub">{{ splitHost(enableDomain).sub }}</span><b class="dapp-root">{{ splitHost(enableDomain).root }}</b></span>
          </div>
        </div>

        <div v-if="splitHost(enableDomain).suspicious" class="suspicious-host mb-3">
          <v-icon size="14" color="warning" class="mr-1">mdi-alert-outline</v-icon>
          <span class="t-caption">{{ $t('dapp.suspiciousHostname') }}</span>
        </div>

        <div class="permissions-section mb-4">
          <p class="t-label mb-2">{{ $t('navigation.allowTheSiteTo') }}</p>
          <div class="permission-row">
            <v-icon size="14" class="permission-check">mdi-check</v-icon>
            <span class="t-body-sm">{{ $t('solana.dapp.seeAddress') }}</span>
          </div>
          <div class="permission-row">
            <v-icon size="14" class="permission-check">mdi-check</v-icon>
            <span class="t-body-sm">{{ $t('solana.dapp.askToSign') }}</span>
          </div>
        </div>

        <ConnectAccountPicker v-model="connectAccountId" :accounts="connectAccounts" :logged-id="connectLoggedId" class="mb-4" />

        <div class="action-buttons">
          <v-btn variant="outlined" rounded theme="dark" @click="rejectSolanaConnect">{{ $t('miniGero.reject') }}</v-btn>
          <v-btn class="geroButton" rounded variant="flat" @click="approveSolanaConnect">
            {{ $t('miniGero.approve') }}
          </v-btn>
        </div>
      </div>

      <!-- Solana: Sign Message (solana:signMessage) and Sign in with Solana (solana:signIn). Both sign
           the exact text the worker checked (solanaSignMessage.ts refuses anything that is a
           transaction; a sign-in's text is the worker's own SIWS message, solanaSignIn.ts). Signing
           in also connects a site that was not connected. -->
      <div v-else-if="currentRequest.method === 'solana_signMessage' || currentRequest.method === 'solana_signIn'" class="dapp-sign-data">
        <div class="dapp-identity mb-4">
          <div class="favicon-wrapper">
            <img :src="faviconUrl" class="favicon-img" @error="onFaviconError" v-if="!faviconFailed" />
            <v-icon v-else size="32" :color="primaryColor">{{ isSolanaSignIn ? 'mdi-login' : 'mdi-file-sign' }}</v-icon>
          </div>
          <div class="dapp-domain-info">
            <h3 class="white--text text-subtitle-1 font-weight-bold mb-0">{{ $t(isSolanaSignIn ? 'solana.dapp.signInTitle' : 'solana.dapp.signMessageTitle') }}</h3>
            <span class="dapp-url"><span class="dapp-sub">{{ splitHost(signDataDomain).sub }}</span><b class="dapp-root">{{ splitHost(signDataDomain).root }}</b></span>
          </div>
        </div>

        <div v-if="isSolanaSignIn && splitHost(signDataDomain).suspicious" class="suspicious-host mb-3">
          <v-icon size="14" color="warning" class="mr-1">mdi-alert-outline</v-icon>
          <span class="t-caption">{{ $t('dapp.suspiciousHostname') }}</span>
        </div>

        <div class="sign-data-message">
          <p v-if="!solanaMessage || (isSolanaSignIn && solanaMessage.kind !== 'text')" class="decode-error text-caption">{{ $t('solana.dapp.messageUnreadable') }}</p>
          <p v-else-if="solanaMessage.kind === 'text'" class="white--text text-caption" style="word-break: break-word;">{{ solanaMessage.text }}</p>
          <template v-else>
            <p class="warning--text text-caption mb-1">{{ $t('solana.dapp.messageNotText') }}</p>
            <p class="white--text text-caption g-mono" style="word-break: break-all;">{{ solanaMessage.hex }}</p>
          </template>
        </div>
        <p v-if="isSolanaSignIn && currentRequest.payload?.connects === true" class="grey--text text-caption mb-1">{{ $t('solana.dapp.signInConnects') }}</p>
        <p class="grey--text text-caption mb-3">{{ $t('solana.dapp.messageSendsNothing') }}</p>

        <SolanaSignControls
          v-model:password="spendingPassword"
          :wallet-type="walletType"
          :is-prf-wallet="isPrfWallet"
          :signing="signing"
          :sign-error="signError"
          :can-sign="!!solanaMessage && (!isSolanaSignIn || solanaMessage.kind === 'text')"
          :sign-label="$t(isSolanaSignIn ? 'solana.dapp.signInTitle' : 'miniGero.sign')"
          :unsupported-text="$t(solanaIsHardware ? 'solana.hardware.cannotSignMessage' : 'solana.dapp.walletTypeUnsupported')"
          :hardware="solanaHw.canSign('message')"
          @sign-password="signSolanaMessageNormal"
          @sign-prf="signSolanaMessagePrf"
          @sign-hardware="signSolanaMessageHardware"
          @reject="rejectSolanaSignMessage"
        />
      </div>

      <!-- Solana: Sign (and send) Transaction (Wallet Standard solana:signTransaction / signAndSendTransaction).
           Everything here is the worker's own decoding and simulation of the dApp's bytes (solanaDappTx.ts). -->
      <div v-else-if="currentRequest.method === 'solana_signTransaction'" class="dapp-sign-data">
        <div class="dapp-identity mb-4">
          <div class="favicon-wrapper">
            <img :src="faviconUrl" class="favicon-img" @error="onFaviconError" v-if="!faviconFailed" />
            <v-icon v-else size="32" :color="primaryColor">mdi-file-sign</v-icon>
          </div>
          <div class="dapp-domain-info">
            <h3 class="white--text text-subtitle-1 font-weight-bold mb-0">{{ $t('solana.dapp.signTxTitle') }}</h3>
            <span class="dapp-url"><span class="dapp-sub">{{ splitHost(signDataDomain).sub }}</span><b class="dapp-root">{{ splitHost(signDataDomain).root }}</b></span>
          </div>
        </div>

        <template v-if="solanaTxPreview">
          <div v-for="row in solanaTxWarnings" :key="row.key" :class="['solana-tx-warning', 'mb-2', row.critical ? 'solana-tx-warning--critical' : '']">
            <v-icon size="16" :color="row.critical ? 'error' : 'warning'" class="mr-2">{{ row.critical ? 'mdi-alert-octagon-outline' : 'mdi-alert-outline' }}</v-icon>
            <span class="t-body-sm">{{ $t(row.key) }}</span>
          </div>

          <p class="t-label mb-1 mt-3">{{ $t('solana.dapp.balanceChanges') }}</p>
          <div class="sign-data-message mb-3">
            <p v-if="!solanaTxPreview.simulated" class="grey--text text-caption mb-0">{{ $t('solana.dapp.changesUnknown') }}</p>
            <p v-else-if="!solanaTxChanges.length" class="grey--text text-caption mb-0">{{ $t('solana.dapp.noBalanceChange') }}</p>
            <div v-for="row in solanaTxChanges" :key="row.asset" class="solana-tx-row">
              <a v-if="!row.isSol" :href="solanaMintUrl(row.asset) || undefined" target="_blank" rel="noopener noreferrer" class="g-mono text-caption" :title="row.asset">{{ shortSolanaId(row.asset) }}</a>
              <span v-else class="text-caption">SOL</span>
              <span :class="['g-num', 'text-caption', row.direction === 'in' ? 'delta-up' : 'delta-down']">{{ row.amount }}</span>
            </div>
          </div>

          <div class="solana-tx-row mb-1">
            <span class="grey--text text-caption">{{ $t('signTx.networkFee') }}</span>
            <span class="g-num text-caption">{{ solanaTxPreview.feePayerIsWallet ? solanaTxFee : $t('solana.dapp.feePaidBySite') }}</span>
          </div>
          <div class="solana-tx-row mb-3">
            <span class="grey--text text-caption">{{ $t('solana.dapp.programs') }}</span>
            <span class="text-caption text-right">{{ solanaTxPrograms }}</span>
          </div>
          <p v-if="solanaTxMode === 'signAndSend'" class="grey--text text-caption mb-3">{{ $t('solana.dapp.sendNote') }}</p>

          <v-checkbox
            v-if="solanaTxPreview.requiresAcknowledgement"
            v-model="solanaTxAcknowledged"
            :label="$t('solana.dapp.acknowledge')"
            density="compact" hide-details color="error" class="mb-3"
          />
        </template>
        <p v-else class="decode-error text-caption">{{ $t('solana.dapp.txUnreadable') }}</p>

        <SolanaSignControls
          v-model:password="spendingPassword"
          :wallet-type="walletType"
          :is-prf-wallet="isPrfWallet"
          :signing="signing"
          :sign-error="signError"
          :can-sign="solanaTxCanSign"
          :sign-label="$t('miniGero.sign')"
          :unsupported-text="$t('solana.dapp.walletTypeUnsupportedTx')"
          :hardware="solanaHw.canSign('transaction')"
          @sign-password="signSolanaTransactionNormal"
          @sign-prf="signSolanaTransactionPrf"
          @sign-hardware="signSolanaTransactionHardware"
          @reject="rejectSolanaTransaction"
        />
      </div>

      <!-- Midnight: Sign Data (DApp Connector signData()) -->
      <div v-else-if="currentRequest.method === 'midnight_signData'" class="dapp-sign-data">
        <div class="dapp-identity mb-4">
          <div class="favicon-wrapper">
            <img :src="faviconUrl" class="favicon-img" @error="onFaviconError" v-if="!faviconFailed" />
            <v-icon v-else size="32" color="error">mdi-file-sign</v-icon>
          </div>
          <div class="dapp-domain-info">
            <h3 class="white--text text-subtitle-1 font-weight-bold mb-0">{{ $t('miniGero.signDataRequest') }}</h3>
            <span class="dapp-url"><span class="dapp-sub">{{ splitHost(signDataDomain).sub }}</span><b class="dapp-root">{{ splitHost(signDataDomain).root }}</b></span>
          </div>
        </div>

        <p class="white--text text-body-2 font-weight-medium mb-2">{{ $t('navigation.signData') }}</p>
        <div class="sign-data-message">
          <!-- Shows the ACTUAL decoded bytes that will be signed (hex), never
               the raw un-decoded wire string — see midnightSignDataCodec.ts
               for why: a lenient decode could let a dapp show a long
               deceptive string while only a short prefix is really signed. -->
          <p v-if="midnightSignDataDecodeError" class="decode-error text-caption">
            {{ $t('midnight.connector.malformedSignData') }}
          </p>
          <p v-else class="white--text text-caption" style="word-break: break-all;">
            {{ midnightSignDataMessage }}
          </p>
        </div>

        <template v-if="(walletType === WalletType.Normal || walletType === WalletType.Google) && !isPrfWallet">
          <v-text-field
            v-model="spendingPassword"
            :type="showPassword ? 'text' : 'password'"
            :label="$t('miniGero.spendingPassword')"
            :append-inner-icon="showPassword ? 'mdi-eye' : 'mdi-eye-off'"
            :error-messages="signError"
            variant="outlined" density="compact" theme="dark"
            class="password-input"
            @click:append-inner="showPassword = !showPassword"
            @keyup.enter="signMidnightDataNormal"
          />
          <div class="action-buttons">
            <v-btn variant="outlined" rounded theme="dark" @click="rejectMidnightSignData">{{ $t('miniGero.reject') }}</v-btn>
            <v-btn
              class="geroButton"
              rounded
              variant="flat"
              :loading="signing"
              :disabled="!spendingPassword || !!midnightSignDataDecodeError"
              @click="signMidnightDataNormal"
            >
              {{ $t('miniGero.sign') }}
            </v-btn>
          </div>
        </template>

        <template v-else-if="isPrfWallet">
          <p class="grey--text text-body-2 text-center mb-2 mt-3">{{ $t('miniGero.passKeyRequired') }}</p>
          <p v-if="signError" class="error--text text-caption text-center mb-2">{{ signError }}</p>
          <div class="action-buttons">
            <v-btn variant="outlined" rounded theme="dark" @click="rejectMidnightSignData">{{ $t('miniGero.reject') }}</v-btn>
            <v-btn
              class="geroButton"
              rounded
              variant="flat"
              :loading="signing"
              :disabled="!!midnightSignDataDecodeError"
              @click="signMidnightDataPrf"
            >
              {{ $t('miniGero.sign') }}
            </v-btn>
          </div>
        </template>

        <!-- Midnight has no hardware-wallet signing support (see the July 2026
             gap analysis) — Ledger/Trezor/Keystone can only decline. -->
        <template v-else>
          <p class="grey--text text-body-2 text-center mb-2 mt-3">{{ $t('midnight.connector.walletTypeUnsupported') }}</p>
          <div class="action-buttons">
            <v-btn variant="outlined" rounded theme="dark" block @click="rejectMidnightSignData">{{ $t('miniGero.reject') }}</v-btn>
          </div>
        </template>
      </div>

      <!-- Midnight: Make Transfer (DApp Connector makeTransfer()) -->
      <div v-else-if="currentRequest.method === 'midnight_makeTransfer'" class="dapp-sign-data">
        <div class="dapp-identity mb-4">
          <div class="favicon-wrapper">
            <img :src="faviconUrl" class="favicon-img" @error="onFaviconError" v-if="!faviconFailed" />
            <v-icon v-else size="32" :color="primaryColor">mdi-bank-transfer</v-icon>
          </div>
          <div class="dapp-domain-info">
            <h3 class="white--text text-subtitle-1 font-weight-bold mb-0">{{ $t('midnight.connector.transferTitle') }}</h3>
            <span class="dapp-url"><span class="dapp-sub">{{ splitHost(makeTransferDomain).sub }}</span><b class="dapp-root">{{ splitHost(makeTransferDomain).root }}</b></span>
          </div>
        </div>

        <div class="sign-data-message">
          <div v-for="(o, i) in makeTransferOutputs" :key="i" class="mb-3">
            <div class="d-flex justify-space-between">
              <span class="grey--text text-caption mr-2">{{ $t('common.recipientAddress') }}</span>
              <span class="white--text text-caption" style="word-break: break-all; text-align: right;">{{ o.recipient }}</span>
            </div>
            <div class="d-flex justify-space-between mt-1">
              <span class="grey--text text-caption">{{ $t('common.amount') }}</span>
              <span class="white--text text-caption font-weight-bold">{{ outputAmountDisplay(o) }} {{ outputTicker(o) }}</span>
            </div>
          </div>
          <div
            v-if="makeTransferOutputs.length > 1 && makeTransferSingleToken"
            class="d-flex justify-space-between pt-2"
            style="border-top: 1px solid var(--g-hairline-1);"
          >
            <span class="white--text text-body-2 font-weight-bold">{{ $t('common.total') }}</span>
            <span class="white--text text-body-2 font-weight-bold">{{ makeTransferTotalDisplay }} {{ makeTransferTotalTicker }}</span>
          </div>
          <div class="d-flex align-start mt-2">
            <v-icon size="14" color="var(--g-text-3)" class="mr-1">mdi-eye-outline</v-icon>
            <span class="grey--text text-caption">{{ $t('midnight.send.publicTxNote') }}</span>
          </div>
          <div class="d-flex align-start mt-1">
            <v-icon size="14" color="warning" class="mr-1">mdi-alert-outline</v-icon>
            <span class="warning--text text-caption">{{ $t('midnight.send.dustResetWarning') }}</span>
          </div>
          <!-- No DUST fee while sends are paused: nothing is sent. -->
          <p v-if="!midnightWritesPaused" class="grey--text text-caption mt-2 mb-0">{{ $t('midnight.connector.transferFeesNote') }}</p>
          <!-- Who proves this transfer: the user's own setting, never silently Gero Cloud. -->
          <div class="d-flex align-start mt-2" data-testid="midnight-transfer-prover">
            <v-icon size="14" color="var(--g-text-3)" class="mr-1">mdi-shield-key-outline</v-icon>
            <span class="grey--text text-caption">{{ $t('midnight.connector.transferProvedBy', { prover: transferProverLabel }) }}</span>
          </div>
        </div>

        <!-- Sends on this network are paused (midnightWriteGate.ts): the reason in place
             of Approve, no password or PassKey. Closing tells the dapp why. -->
        <template v-if="midnightWritesPaused">
          <GNote icon="mdi-pause-circle-outline" role="status" class="mb-2 mt-3" data-testid="midnight-writes-paused">
            {{ midnightWritesPausedReason }}
          </GNote>
          <div class="action-buttons">
            <GButton tier="secondary" block @click="declineMidnightWhilePaused()">{{ $t('common.close') }}</GButton>
          </div>
        </template>

        <template v-else-if="(walletType === WalletType.Normal || walletType === WalletType.Google) && !isPrfWallet">
          <v-text-field
            v-model="spendingPassword"
            :type="showPassword ? 'text' : 'password'"
            :label="$t('miniGero.spendingPassword')"
            :append-inner-icon="showPassword ? 'mdi-eye' : 'mdi-eye-off'"
            :error-messages="signError"
            variant="outlined" density="compact" theme="dark"
            class="password-input"
            @click:append-inner="showPassword = !showPassword"
            @keyup.enter="signMidnightTransferNormal"
          />
          <div class="action-buttons">
            <v-btn variant="outlined" rounded theme="dark" @click="rejectMidnightMakeTransfer">{{ $t('miniGero.reject') }}</v-btn>
            <v-btn
              class="geroButton"
              rounded
              variant="flat"
              :loading="signing"
              :disabled="!spendingPassword"
              @click="signMidnightTransferNormal"
            >
              {{ $t('miniGero.approve') }}
            </v-btn>
          </div>
        </template>

        <template v-else-if="isPrfWallet">
          <p class="grey--text text-body-2 text-center mb-2 mt-3">{{ $t('miniGero.passKeyRequired') }}</p>
          <p v-if="signError" class="error--text text-caption text-center mb-2">{{ signError }}</p>
          <div class="action-buttons">
            <v-btn variant="outlined" rounded theme="dark" @click="rejectMidnightMakeTransfer">{{ $t('miniGero.reject') }}</v-btn>
            <v-btn
              class="geroButton"
              rounded
              variant="flat"
              :loading="signing"
              @click="signMidnightTransferPrf"
            >
              {{ $t('miniGero.approve') }}
            </v-btn>
          </div>
        </template>

        <!-- Midnight has no hardware-wallet signing support — decline only. -->
        <template v-else>
          <p class="grey--text text-body-2 text-center mb-2 mt-3">{{ $t('midnight.connector.walletTypeUnsupported') }}</p>
          <div class="action-buttons">
            <v-btn variant="outlined" rounded theme="dark" block @click="rejectMidnightMakeTransfer">{{ $t('miniGero.reject') }}</v-btn>
          </div>
        </template>
      </div>

      <!-- Midnight DApp Connector: balanceUnsealedTransaction — fund + fee-pay a dapp-built tx -->
      <div v-else-if="currentRequest.method === 'midnight_balanceUnsealedTransaction'" class="dapp-sign-data">
        <div class="dapp-identity mb-4">
          <div class="favicon-wrapper">
            <img :src="faviconUrl" class="favicon-img" @error="onFaviconError" v-if="!faviconFailed" />
            <v-icon v-else size="32" :color="primaryColor">mdi-scale-balance</v-icon>
          </div>
          <div class="dapp-domain-info">
            <h3 class="white--text text-subtitle-1 font-weight-bold mb-0">{{ $t(balanceIsSealed ? 'midnight.connector.sealedTitle' : 'midnight.connector.balanceTitle') }}</h3>
            <span class="dapp-url"><span class="dapp-sub">{{ splitHost(makeTransferDomain).sub }}</span><b class="dapp-root">{{ splitHost(makeTransferDomain).root }}</b></span>
          </div>
        </div>

        <div class="sign-data-message">
          <p class="grey--text text-caption mb-3">{{ $t(balanceIsSealed ? 'midnight.connector.sealedBody' : 'midnight.connector.balanceBody') }}</p>
          <div v-for="(c, i) in balanceContributions" :key="i" class="d-flex justify-space-between mb-2">
            <span class="grey--text text-caption">{{ $t(balanceIsSealed ? 'midnight.connector.intentGive' : 'common.amount') }}</span>
            <span class="white--text text-caption font-weight-bold">{{ contributionDisplay(c) }} {{ contributionTicker(c) }}</span>
          </div>
          <div v-for="(r, i) in balanceReceives" :key="'recv' + i" class="d-flex justify-space-between mb-2" data-testid="midnight-balance-receive">
            <span class="grey--text text-caption">{{ $t('copilot.swap.youReceive') }}</span>
            <span class="white--text text-caption font-weight-bold">{{ contributionDisplay(r) }} {{ contributionTicker(r) }}</span>
          </div>
          <p v-if="balanceContributions.length === 0" class="grey--text text-caption mb-2">{{ $t('midnight.connector.balanceNothing') }}</p>
          <template v-if="balancePayments.length">
            <p class="grey--text text-caption mt-3 mb-1">{{ $t('midnight.balanceReview.paymentsHeading') }}</p>
            <div v-for="(p, i) in balancePayments" :key="'pay' + i" class="mb-2" data-testid="midnight-balance-payment">
              <div class="d-flex justify-space-between">
                <span class="grey--text text-caption">{{ $t('common.amount') }}</span>
                <span class="white--text text-caption font-weight-bold">{{ contributionDisplay(p) }} {{ contributionTicker(p) }}</span>
              </div>
              <span class="grey--text text-caption g-mono" style="word-break: break-all;">{{ p.recipient }}</span>
            </div>
          </template>
          <div class="d-flex align-start mt-2">
            <v-icon size="14" color="var(--g-text-3)" class="mr-1">mdi-eye-outline</v-icon>
            <span class="grey--text text-caption">{{ $t('midnight.send.publicTxNote') }}</span>
          </div>
          <p v-if="!midnightWritesPaused" class="grey--text text-caption mt-2 mb-0">{{ $t('midnight.connector.transferFeesNote') }}</p>
        </div>

        <!-- Same pause as makeTransfer above. -->
        <template v-if="midnightWritesPaused">
          <GNote icon="mdi-pause-circle-outline" role="status" class="mb-2 mt-3" data-testid="midnight-writes-paused">
            {{ midnightWritesPausedReason }}
          </GNote>
          <div class="action-buttons">
            <GButton tier="secondary" block @click="declineMidnightWhilePaused()">{{ $t('common.close') }}</GButton>
          </div>
        </template>

        <template v-else-if="(walletType === WalletType.Normal || walletType === WalletType.Google) && !isPrfWallet">
          <v-text-field
            v-model="spendingPassword"
            :type="showPassword ? 'text' : 'password'"
            :label="$t('miniGero.spendingPassword')"
            :append-inner-icon="showPassword ? 'mdi-eye' : 'mdi-eye-off'"
            :error-messages="signError"
            variant="outlined" density="compact" theme="dark"
            class="password-input"
            @click:append-inner="showPassword = !showPassword"
            @keyup.enter="signMidnightBalanceNormal"
          />
          <div class="action-buttons">
            <v-btn variant="outlined" rounded theme="dark" @click="rejectMidnightBalance">{{ $t('miniGero.reject') }}</v-btn>
            <v-btn
              class="geroButton"
              rounded
              variant="flat"
              :loading="signing"
              :disabled="!spendingPassword"
              @click="signMidnightBalanceNormal"
            >
              {{ $t('miniGero.approve') }}
            </v-btn>
          </div>
        </template>

        <template v-else-if="isPrfWallet">
          <p class="grey--text text-body-2 text-center mb-2 mt-3">{{ $t('miniGero.passKeyRequired') }}</p>
          <p v-if="signError" class="error--text text-caption text-center mb-2">{{ signError }}</p>
          <div class="action-buttons">
            <v-btn variant="outlined" rounded theme="dark" @click="rejectMidnightBalance">{{ $t('miniGero.reject') }}</v-btn>
            <v-btn
              class="geroButton"
              rounded
              variant="flat"
              :loading="signing"
              @click="signMidnightBalancePrf"
            >
              {{ $t('miniGero.approve') }}
            </v-btn>
          </div>
        </template>

        <!-- Midnight has no hardware-wallet signing support — decline only. -->
        <template v-else>
          <p class="grey--text text-body-2 text-center mb-2 mt-3">{{ $t('midnight.connector.walletTypeUnsupported') }}</p>
          <div class="action-buttons">
            <v-btn variant="outlined" rounded theme="dark" block @click="rejectMidnightBalance">{{ $t('miniGero.reject') }}</v-btn>
          </div>
        </template>
      </div>

      <!-- Midnight: makeIntent — a swap offer the wallet seals, left incomplete for a counterparty -->
      <div v-else-if="currentRequest.method === 'midnight_makeIntent'" class="dapp-sign-data">
        <div class="dapp-identity mb-4">
          <div class="favicon-wrapper">
            <img :src="faviconUrl" class="favicon-img" @error="onFaviconError" v-if="!faviconFailed" />
            <v-icon v-else size="32" :color="primaryColor">mdi-swap-horizontal</v-icon>
          </div>
          <div class="dapp-domain-info">
            <h3 class="white--text text-subtitle-1 font-weight-bold mb-0">{{ $t('midnight.connector.intentTitle') }}</h3>
            <span class="dapp-url"><span class="dapp-sub">{{ splitHost(makeTransferDomain).sub }}</span><b class="dapp-root">{{ splitHost(makeTransferDomain).root }}</b></span>
          </div>
        </div>

        <div class="sign-data-message">
          <p class="grey--text text-caption mb-3">{{ $t('midnight.connector.intentBody') }}</p>

          <p class="white--text text-caption font-weight-bold mb-1">{{ $t('midnight.connector.intentGive') }}</p>
          <div v-for="(o, i) in intentGives" :key="'give' + i" class="d-flex justify-end mb-2" data-testid="midnight-intent-give">
            <span class="white--text text-caption font-weight-bold">{{ outputAmountDisplay(o) }} {{ outputTicker(o) }}</span>
          </div>
          <p v-if="intentGives.length === 0" class="grey--text text-caption mb-2">{{ $t('midnight.connector.intentGiveNothing') }}</p>

          <p class="white--text text-caption font-weight-bold mt-3 mb-1">{{ $t('midnight.connector.intentWant') }}</p>
          <div v-for="(o, i) in intentWants" :key="'want' + i" class="mb-2" data-testid="midnight-intent-want">
            <div class="d-flex justify-end">
              <span class="white--text text-caption font-weight-bold">{{ outputAmountDisplay(o) }} {{ outputTicker(o) }}</span>
            </div>
            <template v-if="!o.toSelf">
              <div class="d-flex align-start" data-testid="midnight-intent-want-other">
                <v-icon size="14" color="warning" class="mr-1">mdi-alert-outline</v-icon>
                <span class="warning--text text-caption">{{ $t('midnight.connector.intentWantToOther') }}</span>
              </div>
              <span class="grey--text text-caption g-mono" style="word-break: break-all;">{{ o.recipient }}</span>
            </template>
          </div>

          <div class="d-flex align-start mt-2">
            <v-icon size="14" color="var(--g-text-3)" class="mr-1">mdi-eye-outline</v-icon>
            <span class="grey--text text-caption">{{ $t('midnight.send.publicTxNote') }}</span>
          </div>
          <div v-if="intentGivesNight" class="d-flex align-start mt-1">
            <v-icon size="14" color="warning" class="mr-1">mdi-alert-outline</v-icon>
            <span class="warning--text text-caption">{{ $t('midnight.send.dustResetWarning') }}</span>
          </div>
          <p v-if="!(midnightWritesPaused && intentPaysFees)" class="grey--text text-caption mt-2 mb-0" data-testid="midnight-intent-fees">
            {{ intentPaysFees ? $t('midnight.connector.transferFeesNote') : $t('midnight.connector.intentFeesNotPaid') }}
          </p>
          <div v-if="intentPaysFees" class="d-flex align-start mt-2">
            <v-icon size="14" color="var(--g-text-3)" class="mr-1">mdi-shield-key-outline</v-icon>
            <span class="grey--text text-caption">{{ $t('midnight.connector.transferProvedBy', { prover: transferProverLabel }) }}</span>
          </div>
          <p class="grey--text text-caption mt-2 mb-0" data-testid="midnight-intent-expiry">{{ $t('midnight.connector.intentExpiry', { minutes: intentTtlMinutes }) }}</p>
        </div>

        <!-- Same pause as makeTransfer above. -->
        <template v-if="midnightWritesPaused">
          <GNote icon="mdi-pause-circle-outline" role="status" class="mb-2 mt-3" data-testid="midnight-writes-paused">
            {{ midnightWritesPausedReason }}
          </GNote>
          <div class="action-buttons">
            <GButton tier="secondary" block @click="declineMidnightWhilePaused()">{{ $t('common.close') }}</GButton>
          </div>
        </template>

        <template v-else-if="(walletType === WalletType.Normal || walletType === WalletType.Google) && !isPrfWallet">
          <v-text-field
            v-model="spendingPassword"
            :type="showPassword ? 'text' : 'password'"
            :label="$t('miniGero.spendingPassword')"
            :append-inner-icon="showPassword ? 'mdi-eye' : 'mdi-eye-off'"
            :error-messages="signError"
            variant="outlined" density="compact" theme="dark"
            class="password-input"
            @click:append-inner="showPassword = !showPassword"
            @keyup.enter="signMidnightIntentNormal"
          />
          <div class="action-buttons">
            <v-btn variant="outlined" rounded theme="dark" @click="rejectMidnightIntent">{{ $t('miniGero.reject') }}</v-btn>
            <v-btn
              class="geroButton"
              rounded
              variant="flat"
              :loading="signing"
              :disabled="!spendingPassword"
              @click="signMidnightIntentNormal"
            >
              {{ $t('miniGero.approve') }}
            </v-btn>
          </div>
        </template>

        <template v-else-if="isPrfWallet">
          <p class="grey--text text-body-2 text-center mb-2 mt-3">{{ $t('miniGero.passKeyRequired') }}</p>
          <p v-if="signError" class="error--text text-caption text-center mb-2">{{ signError }}</p>
          <div class="action-buttons">
            <v-btn variant="outlined" rounded theme="dark" @click="rejectMidnightIntent">{{ $t('miniGero.reject') }}</v-btn>
            <v-btn
              class="geroButton"
              rounded
              variant="flat"
              :loading="signing"
              @click="signMidnightIntentPrf"
            >
              {{ $t('miniGero.approve') }}
            </v-btn>
          </div>
        </template>

        <!-- Midnight has no hardware-wallet signing support — decline only. -->
        <template v-else>
          <p class="grey--text text-body-2 text-center mb-2 mt-3">{{ $t('midnight.connector.walletTypeUnsupported') }}</p>
          <div class="action-buttons">
            <v-btn variant="outlined" rounded theme="dark" block @click="rejectMidnightIntent">{{ $t('miniGero.reject') }}</v-btn>
          </div>
        </template>
      </div>

      <!-- Midnight: the dapp needs shielded balances; the private-note scan must run first -->
      <div v-else-if="currentRequest.method === 'midnight_privateBalanceAccess'" class="dapp-sign-data">
        <div class="dapp-identity mb-4">
          <div class="favicon-wrapper">
            <img :src="faviconUrl" class="favicon-img" @error="onFaviconError" v-if="!faviconFailed" />
            <v-icon v-else size="32" :color="primaryColor">mdi-eye-off-outline</v-icon>
          </div>
          <div class="dapp-domain-info">
            <h3 class="white--text text-subtitle-1 font-weight-bold mb-0">{{ $t('miniGero.privateBalanceRequest') }}</h3>
            <span class="dapp-url"><span class="dapp-sub">{{ splitHost(makeTransferDomain).sub }}</span><b class="dapp-root">{{ splitHost(makeTransferDomain).root }}</b></span>
          </div>
        </div>

        <div class="sign-data-message">
          <p class="t-body mb-1">{{ $t('midnight.connector.privateBalanceLead', { domain: makeTransferDomain }) }}</p>
          <p class="grey--text text-caption mb-0">{{ $t('midnight.connector.privateBalanceWhy') }}</p>
          <template v-if="privateBalanceMode === 'syncing'">
            <v-progress-linear :model-value="privateSyncPercentValue" height="6" rounded class="mt-3 mb-2" />
            <p class="grey--text text-caption mb-0 g-num">{{ $t('midnight.connector.privateBalanceSyncing', { percent: privateSyncPercentValue }) }}</p>
          </template>
          <p v-else-if="privateSyncStatus === 'error'" class="error--text text-caption mt-3 mb-0">{{ $t('midnight.connector.privateBalanceFailed') }}</p>
        </div>

        <template v-if="privateBalanceMode === 'syncing'">
          <div class="action-buttons">
            <v-btn variant="outlined" rounded theme="dark" @click="rejectMidnightPrivateBalance">{{ $t('midnight.connector.privateBalanceDecline') }}</v-btn>
            <v-btn class="geroButton" rounded variant="flat" @click="continueMidnightPrivateBalance">{{ $t('midnight.connector.privateBalanceContinue') }}</v-btn>
          </div>
        </template>

        <template v-else-if="(walletType === WalletType.Normal || walletType === WalletType.Google) && !isPrfWallet">
          <v-text-field
            v-model="spendingPassword"
            :type="showPassword ? 'text' : 'password'"
            :label="$t('miniGero.spendingPassword')"
            :append-inner-icon="showPassword ? 'mdi-eye' : 'mdi-eye-off'"
            :error-messages="signError"
            variant="outlined" density="compact" theme="dark"
            class="password-input"
            @click:append-inner="showPassword = !showPassword"
            @keyup.enter="unlockMidnightPrivateBalanceNormal"
          />
          <div class="action-buttons">
            <v-btn variant="outlined" rounded theme="dark" @click="rejectMidnightPrivateBalance">{{ $t('midnight.connector.privateBalanceDecline') }}</v-btn>
            <v-btn class="geroButton" rounded variant="flat" :loading="signing" :disabled="!spendingPassword" @click="unlockMidnightPrivateBalanceNormal">
              {{ $t('midnight.connector.privateBalanceUnlock') }}
            </v-btn>
          </div>
        </template>

        <template v-else-if="isPrfWallet">
          <p class="grey--text text-body-2 text-center mb-2 mt-3">{{ $t('midnight.connector.privateBalancePassKey') }}</p>
          <p v-if="signError" class="error--text text-caption text-center mb-2">{{ signError }}</p>
          <div class="action-buttons">
            <v-btn variant="outlined" rounded theme="dark" @click="rejectMidnightPrivateBalance">{{ $t('midnight.connector.privateBalanceDecline') }}</v-btn>
            <v-btn class="geroButton" rounded variant="flat" :loading="signing" @click="unlockMidnightPrivateBalancePrf">
              {{ $t('midnight.connector.privateBalanceUnlock') }}
            </v-btn>
          </div>
        </template>

        <template v-else>
          <p class="grey--text text-body-2 text-center mb-2 mt-3">{{ $t('midnight.connector.walletTypeUnsupported') }}</p>
          <div class="action-buttons">
            <v-btn variant="outlined" rounded theme="dark" block @click="rejectMidnightPrivateBalance">{{ $t('miniGero.reject') }}</v-btn>
          </div>
        </template>
      </div>

      <!-- Midnight: a dapp proof found no proof server -->
      <div v-else-if="currentRequest.method === 'midnight_provingServer'" class="dapp-sign-data">
        <div class="dapp-identity mb-4">
          <div class="favicon-wrapper">
            <img :src="faviconUrl" class="favicon-img" @error="onFaviconError" v-if="!faviconFailed" />
            <v-icon v-else size="32" :color="primaryColor">mdi-server-off</v-icon>
          </div>
          <div class="dapp-domain-info">
            <h3 class="white--text text-subtitle-1 font-weight-bold mb-0">{{ $t('miniGero.provingServerRequest') }}</h3>
            <span class="dapp-url"><span class="dapp-sub">{{ splitHost(makeTransferDomain).sub }}</span><b class="dapp-root">{{ splitHost(makeTransferDomain).root }}</b></span>
          </div>
        </div>

        <div class="sign-data-message">
          <p class="grey--text text-caption mb-2">{{ $t(provingServerBodyKey, { domain: makeTransferDomain, url: provingServerPayload.url, detail: provingServerPayload.detail }) }}</p>
          <p v-if="(provingServerPayload.attempt || 1) > 1 && provingServerPayload.source !== 'browser'" class="grey--text text-caption mb-2">{{ $t('midnight.connector.provingServerStillDown', { url: provingServerPayload.url }) }}</p>
          <p class="grey--text text-caption mb-2">{{ $t('midnight.connector.provingServerHint') }}</p>
          <v-btn variant="text" size="small" class="px-0" :color="primaryColor" @click="openProofServerSettings">
            {{ $t('midnight.proofServer.openSettings') }}
            <v-icon size="14" class="ml-1">mdi-open-in-new</v-icon>
          </v-btn>
        </div>

        <div class="action-buttons">
          <v-btn variant="outlined" rounded theme="dark" @click="cancelMidnightProving">{{ $t('common.cancel') }}</v-btn>
          <v-btn class="geroButton" rounded variant="flat" @click="retryMidnightProving">{{ $t('midnight.connector.provingServerRetry') }}</v-btn>
        </div>
      </div>

      <!-- WalletConnect: session proposal (pairing) -->
      <div v-else-if="currentRequest.method === 'wcSessionProposal'" class="dapp-connect">
        <div class="dapp-identity mb-4">
          <div class="favicon-wrapper">
            <img :src="faviconUrl" class="favicon-img" @error="onFaviconError" v-if="!faviconFailed" />
            <v-icon v-else size="32" :color="primaryColor">mdi-link-variant</v-icon>
          </div>
          <div class="dapp-domain-info">
            <h3 class="white--text text-subtitle-1 font-weight-bold mb-0">{{ wcPeerName }}</h3>
            <span class="dapp-url"><span class="dapp-sub">{{ splitHost(wcPeerUrl).sub }}</span><b class="dapp-root">{{ splitHost(wcPeerUrl).root }}</b></span>
          </div>
        </div>

        <div v-if="splitHost(wcPeerUrl).suspicious" class="suspicious-host mb-3">
          <v-icon size="14" color="warning" class="mr-1">mdi-alert-outline</v-icon>
          <span class="t-caption">{{ $t('dapp.suspiciousHostname') }}</span>
        </div>

        <div class="permissions-section mb-3">
          <p class="white--text text-body-2 font-weight-medium mb-2">{{ $t('walletConnect.requestedChains') }}</p>
          <v-chip
            v-for="chain in wcRequestedChainNames"
            :key="chain"
            size="small" variant="outlined" :color="primaryColor"
            class="mr-1 mb-1"
          >{{ chain }}</v-chip>
          <div v-if="wcHasUnsupportedChains" class="decode-error text-caption mt-1">
            {{ $t('walletConnect.unsupportedChain') }}
          </div>
          <div class="permission-row mt-2">
            <v-icon size="14" class="permission-check">mdi-check</v-icon>
            <span class="t-body-sm">{{ $t('navigation.viewAddressAndBalance') }}</span>
          </div>
        </div>

        <div class="action-buttons">
          <v-btn variant="outlined" rounded theme="dark" @click="reject()">{{ $t('walletConnect.reject') }}</v-btn>
          <!-- The consent gate is gone, the CAPABILITY gate stays: an unsupported
               chain means we genuinely cannot honour the session. -->
          <v-btn
            class="geroButton" rounded variant="flat"
            :disabled="wcHasUnsupportedChains"
            @click="approveWcSession"
          >{{ $t('walletConnect.approve') }}</v-btn>
        </div>
      </div>
    </div>

    <!-- Keystone QR for a Solana prompt (useSolanaHardwareSigner) -->
    <KeystoneSignSheet
      v-if="solanaHw.keystone.keystoneShow.value"
      :isOpen="solanaHw.keystone.keystoneShow.value"
      :keystoneType="solanaHw.keystone.keystoneType.value"
      :keystoneCbor="solanaHw.keystone.keystoneCbor.value"
      :urTypes="['sol-signature']"
      @scan="solanaHw.keystone.onKeystoneScan"
      @error="solanaHw.keystone.failKeystone"
      @close="solanaHw.keystone.cancelKeystone()"
    />

    <!-- Keystone QR dialog -->
    <KeystoneSignSheet
      v-if="showKeystoneDialog"
      :isOpen="showKeystoneDialog"
      :keystoneType="keystoneType"
      :keystoneCbor="keystoneCbor"
      :urTypes="keystoneUrTypes"
      @scan="onKeystoneScan"
      @error="onKeystoneError"
      @close="onKeystoneClose"
    />

    <!-- Sticky footer: signTx's action buttons + TTL countdown pinned below
         the scrollable review content, so the primary action and the one
         time-critical value are never scrolled out of view on a long
         decoded transaction. Other methods (enable/signData/midnight_*) have
         short enough content that this wasn't the ergonomics problem. -->
    <template v-if="currentRequest && (currentRequest.method === 'signTx' || currentRequest.method === 'signTxs' || currentRequest.method === 'btcSignPsbt')" #footer>
      <template v-if="currentRequest.method === 'signTx'">
        <template v-if="walletType === WalletType.Normal || walletType === WalletType.Google">
          <div class="action-buttons">
            <v-btn variant="outlined" rounded theme="dark" @click="rejectSign">{{ $t('miniGero.reject') }}</v-btn>
            <v-btn
              v-if="!isPrfWallet"
              class="geroButton" rounded variant="flat" :loading="signing"
              :disabled="(!spendingPassword && !isMpcWallet) || signTxBlocked" @click="signNormal"
            >{{ $t('miniGero.sign') }}</v-btn>
            <v-btn
              v-else
              class="geroButton" rounded variant="flat" :loading="signing"
              :disabled="signTxBlocked" @click="signPrf"
            >{{ $t('miniGero.sign') }}</v-btn>
          </div>
        </template>
        <div v-else-if="walletType === WalletType.Ledger" class="action-buttons">
          <v-btn variant="outlined" rounded theme="dark" @click="rejectSign">{{ $t('miniGero.reject') }}</v-btn>
          <v-btn class="geroButton" rounded variant="flat" :loading="signing" :disabled="signTxBlocked" @click="signLedger">
            {{ $t('miniGero.sign') }}
          </v-btn>
        </div>
        <div v-else-if="walletType === WalletType.Trezor" class="action-buttons">
          <v-btn variant="outlined" rounded theme="dark" @click="rejectSign">{{ $t('miniGero.reject') }}</v-btn>
          <v-btn class="geroButton" rounded variant="flat" :loading="signing" :disabled="signTxBlocked" @click="signTrezor">
            {{ $t('miniGero.sign') }}
          </v-btn>
        </div>
        <div v-else-if="walletType === WalletType.Keystone" class="action-buttons">
          <v-btn variant="outlined" rounded theme="dark" @click="rejectSign">{{ $t('miniGero.reject') }}</v-btn>
          <v-btn class="geroButton" rounded variant="flat" :loading="signing" :disabled="signTxBlocked" @click="signKeystone">
            {{ $t('miniGero.sign') }}
          </v-btn>
        </div>

        <!-- Live TTL countdown — centered, monospaced so digits don't shift
             width as it ticks. Hidden once expired (the red banner replaces it). -->
        <v-tooltip location="top"
          v-if="ttlDisplay.relative && !ttlDisplay.expired"

          content-class="custom-tooltip"
          max-width="260"
        >
          <template v-slot:activator="{ props: activatorProps }">
            <div class="tx-ttl-footer" v-bind="activatorProps" >
              <span>{{ $t('signTx.expiresIn') }}</span>
              <span class="tx-ttl-footer-value">{{ ttlDisplay.relative }}</span>
            </div>
          </template>
          <span>{{ $t('signTx.expiresTooltip', { slot: signTxSummary?.ttlSlot }) }}</span>
        </v-tooltip>
      </template>

      <!-- CIP-103 batch: software wallets only (see the pane above) -->
      <template v-else-if="currentRequest.method === 'signTxs'">
        <div class="action-buttons">
          <v-btn variant="outlined" rounded theme="dark" @click="rejectSign">{{ $t('miniGero.reject') }}</v-btn>
          <template v-if="walletType === WalletType.Normal || walletType === WalletType.Google">
            <v-btn
              v-if="!isPrfWallet"
              class="geroButton" rounded variant="flat" :loading="signing"
              :disabled="(!spendingPassword && !isMpcWallet) || signTxsBlocked" data-test="sign-txs-sign" @click="signNormal"
            >{{ $t('miniGero.sign') }}</v-btn>
            <v-btn
              v-else
              class="geroButton" rounded variant="flat" :loading="signing"
              :disabled="signTxsBlocked" data-test="sign-txs-sign" @click="signPrf"
            >{{ $t('miniGero.sign') }}</v-btn>
          </template>
        </div>
      </template>

      <!-- Bitcoin PSBT: Normal/PRF only, matching the pane above -->
      <template v-else-if="(walletType === WalletType.Normal || walletType === WalletType.Google) && !isPrfWallet">
        <div class="action-buttons">
          <v-btn variant="outlined" rounded theme="dark" @click="rejectSign">{{ $t('miniGero.reject') }}</v-btn>
          <v-btn class="geroButton" rounded variant="flat" :loading="signing" :disabled="!spendingPassword || btcPsbtBlocked" @click="signBtcPsbtNormal">
            {{ $t('miniGero.sign') }}
          </v-btn>
        </div>
      </template>
      <template v-else-if="(walletType === WalletType.Normal || walletType === WalletType.Google) && isPrfWallet">
        <div class="action-buttons">
          <v-btn variant="outlined" rounded theme="dark" @click="rejectSign">{{ $t('miniGero.reject') }}</v-btn>
          <v-btn class="geroButton" rounded variant="flat" :loading="signing" :disabled="btcPsbtBlocked" @click="runBtcPrf(signBtcPsbtPrf)">
            {{ $t('miniGero.sign') }}
          </v-btn>
        </div>
      </template>
      <div v-else class="action-buttons">
        <v-btn variant="outlined" rounded theme="dark" block @click="rejectSign">{{ $t('miniGero.reject') }}</v-btn>
      </div>
    </template>
    <ShieldedProvingConsentDialog
      :is-open="transferConsentOpen"
      :provider="transferProver === 'zkpaas' ? 'zkpaas' : 'cloud'"
      @close="transferConsentOpen = false"
      @accepted="transferConsentOpen = false"
    />
  </BottomSheet>
</template>

<script setup lang="ts">
import { useApprovalFreshness, awaitFreshApproval, StaleApprovalError } from "@/shared/composables/useApprovalFreshness";
import { useConnectorBuildFailure } from "@/sidepanel/composables/useConnectorBuildFailure";
import type { Cip45Authorization } from '@/services/cip45/types';
import { validateCip45Signing } from '@/services/cip45/signingAuthorization';
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue';
import { getDomain } from 'tldts';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { useDAppOverlay, type DAppRequest } from '../composables/useDAppOverlay';
import { useChainContext } from '../composables/useChainContext';
import BottomSheet from './BottomSheet.vue';
import TransactionDetailsCard, {
  type TxDetailsOutput,
  type TxDetailsWithdrawal,
  type TxDetailsTotals,
} from '@/shared/components/TransactionDetailsCard.vue';
import TxApprovalIntents from '@/shared/components/TxApprovalIntents.vue';
import TxApprovalFlow from '@/shared/components/TxApprovalFlow.vue';
import BatchTxReview from '@/shared/components/BatchTxReview.vue';
import BitcoinPsbtReview from '@/shared/components/BitcoinPsbtReview.vue';
import { useBitcoinPsbtReview } from '@/shared/composables/useBitcoinPsbtReview';
import { approvalContextFromKeys, approvalDepositsFrom, approvalMarketContext, buildTxApprovalSummary, toTransactionDetailsCardProps, type TxApprovalSummary } from '@/shared/utils/txApprovalSummary';
import { useProvenApprovalUtxos } from '@/shared/composables/useProvenApprovalUtxos';
import { Messaging } from '@/chrome/messaging';
import { SolanaDappErrorCode, bytesFromWire, encodeSolanaPanelError } from '@/chains/solana/solanaDappProtocol';
import { SOLANA_SIGN_MESSAGE_MAX_BYTES, describeSolanaMessage, solanaSignMessageRefusal } from '@/chains/solana/solanaSignMessage';
import { SOLANA_MAX_TRANSACTION_BYTES, decodeSolanaTransaction, withSolanaSignature } from '@/chains/solana/solanaTxWire';
import { isSolanaHardware } from '@/chains/solana/solanaHardwarePolicy';
import { debugLog } from '@/utils/debug';
import { SolanaHardwareSignError, useSolanaHardwareSigner } from '@/shared/composables/useSolanaHardwareSigner';
import type { SolanaTxPreview } from '@/chains/solana/solanaTxPreview';
import { solanaChangeRows, solanaWarningRows } from '@/chains/solana/solanaTxPreviewView';
import { formatSol } from '@/chains/solana/solanaAmount';
import { solscanUrl } from '@/chains/solana/solanaExplorer';
import { MessageTypes } from '@/models/MessageTypes';
import WalletStore from '@/stores/walletStore';
import { networkStore, isBitcoinTip } from '@/stores/networkStore';
import { priceStore } from '@/stores/priceStore';
import { useCurrencyConverter } from '@/shared/composables/useCurrencyConverter';
import { useTranslation } from '@/shared/composables/useTranslation';
import { WalletType, Network, Blockchain } from '@/models/types';
import { deserializeCardanoJsSdkTx } from '@/chrome/cardanoJsSdkCbor';
import filters from '@/shared/utils/filters';
import { friendlyDappTxError } from '@/shared/utils/txErrors';
import cardanoShieldApi from '@/api/cardano-shield-api';
import { DappScore, type TxScanResponse } from '@/models/cardano-shield-types';
import ledgerUtils from '@/shared/utils/ledger';
import { accountIndexFromKeys, deriveSigningAccountKey, resolveAccountIndex, walletDisplayName } from '@/shared/utils/walletAccount';
import { geroStore } from '@/stores/geroStore';
import ConnectAccountPicker from '@/shared/components/ConnectAccountPicker.vue';
import WcVerifyNotice from '@/shared/components/WcVerifyNotice.vue';
import { readWcVerification, wcRiskUrl } from '@/services/walletConnect/verifyContext';
import { useConnectAccount } from '@/shared/composables/useConnectAccount';
import SolanaSignControls from './SolanaSignControls.vue';
import { dispatchTrezor } from '@/shared/utils/trezorDispatch';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { localProvingOffersHere } from '@/chains/midnight/geroProverFlag';
import { createKeystoneDataSignRequest, createKeystoneSignRequest, KeystoneSignRequestResponse, keystoneTxWitnessSet, parseDataSignature } from '@/shared/utils/keystone';
import { UR } from '@keystonehq/keystone-sdk';
import networks from '@/utils/networks';
import hardwareLoading from '@/plugins/hardwareLoading';
import KeystoneSignSheet from './KeystoneSignSheet.vue';
import ToggleSwitch from '@/shared/components/ToggleSwitch.vue';
import { decodedPayloadHexPreview, decodeSignDataPayload, type MidnightSignDataEncoding } from '@/chrome/midnightSignDataCodec';
import { MidnightErrorCode } from '@/chrome/config';
import { useMidnightWriteBlock } from '@/chains/midnight/midnightWriteGate';
import { midnightNetworkDisplayName } from '@/api/midnightApiError';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import { midnightTokenMeta } from '@/chains/midnight/midnightTokenRegistry';
import { toAmountInput } from '@/chains/midnight/midnightAmount';
import { MIDNIGHT_DECIMALS } from '@/chains/midnight/midnightTypes';
import { privateSyncPercent } from '@/chains/midnight/midnightPrivateSyncProgress';
import { midnightStore } from '@/stores/midnightStore';
import { hasMidnightProvingConsent } from '@/chains/midnight/midnightProvingConsent';
import { walletProverFor, type WalletProver } from '@/chains/midnight/midnightProvingTarget';
import ShieldedProvingConsentDialog from '@/modules/dashboard/dialogs/ShieldedProvingConsentDialog.vue';
import { resolveGeroChain } from '@/services/walletConnect/chainUtils';

interface BackgroundResponse<T> { data: T }
interface SignTxResponse { success: boolean; error?: string; signatures?: Array<[string, string]> }

// The hub keeps opaque payloads; this view renders the established background
// approval protocol. Individual signing branches still validate their payload.
interface ApprovalPayload {
  website?: string;
  /** Solana signMessage: the bytes to sign, as a plain array. */
  solanaMessage?: unknown;
  /** Solana signIn: the checked SIWS fields, and whether approving also connects the site. */
  signIn?: unknown;
  connects?: unknown;
  /** Solana signTransaction: 'sign' or 'signAndSend', the dApp's transaction bytes, and the worker's preview. */
  mode?: unknown;
  transaction?: unknown;
  preview?: unknown;
  favIconUrl?: string;
  tx?: string;
  partialSign?: boolean;
  mergeWitnesses?: boolean;
  address?: string;
  payload?: string;
  cip45Authorization?: Cip45Authorization;
  /** WalletConnect requests: the Verify API verdict on the claimed `website`. */
  wcVerify?: unknown;
  data?: {
    data?: string;
    options?: { encoding?: MidnightSignDataEncoding };
    tx?: string;
    desiredOutputs?: ConnectorDesiredOutput[];
  };
}
type RenderedRequest = Omit<DAppRequest, 'payload'> & { payload: ApprovalPayload };
const { isVisible, currentRequest: opaqueRequest, requestQueue, approve, reject, rejectQueued, rejectAll, setOverlayReady } = useDAppOverlay();
const currentRequest = computed(() => opaqueRequest.value as RenderedRequest | null);

// This overlay renders only when the wallet is unlocked + active (v-if in
// App.vue). Tell the hub when we're actually able to show a request, so a
// request delivered while locked stays queued instead of occupying the (then
// invisible) currentRequest and blocking everything behind it. Re-promotes the
// parked request on remount (unlock).
onMounted(() => setOverlayReady(true));
onBeforeUnmount(() => setOverlayReady(false));
const { t } = useTranslation();

// Connect prompts offer every account of the logged wallet (#1331); each new
// request starts on the logged one.
const {
  accounts: connectAccounts,
  loggedId: connectLoggedId,
  selectedId: connectAccountId,
  reset: resetConnectAccount,
  approval: connectApproval,
} = useConnectAccount();
watch(() => currentRequest.value?.requestId, resetConnectAccount);

// Domain + method label for a queued (not-yet-shown) request, for the queue
// strip below. Reuses the same URL-hostname extraction as enableDomain/
// signDataDomain (identical parsing, different source object).
// Method first, domain second: Spanish method labels all open with "Solicitud
// de …", so with the domain first the ellipsis cut exactly the word that says
// what the request is. Only the domain shrinks now.
function queuedItemDomain(item: DAppRequest): string {
  const payload = item.payload as { website?: string } | undefined;
  const website = payload?.website || '';
  try { return new URL(website).hostname; } catch { return website; }
}
function queuedItemMethod(item: DAppRequest): string {
  const methodKeys: Record<string, string> = {
    enable: 'miniGero.connectRequest',
    signTx: 'miniGero.signTxRequest',
    signData: 'miniGero.signDataRequest',
    midnight_connect: 'miniGero.connectRequest',
    midnight_signData: 'miniGero.signDataRequest',
    midnight_makeTransfer: 'miniGero.transferRequest',
    midnight_balanceUnsealedTransaction: 'miniGero.balanceRequest',
    midnight_makeIntent: 'miniGero.intentRequest',
    wcSessionProposal: 'miniGero.connectRequest',
    solana_connect: 'miniGero.connectRequest',
    solana_signMessage: 'solana.dapp.signMessageTitle',
    solana_signTransaction: 'solana.dapp.signTxTitle',
    solana_signIn: 'solana.dapp.signInTitle',
  };
  return methodKeys[item.method] ? t(methodKeys[item.method]) : item.method;
}
const { themeColors } = useChainContext();
const primaryColor = computed(() => themeColors.value.primary);

// Fiat approximation for the tx total — "≈ $5,620" when you meant $56 is
// instantly visible where "12482.1 ADA" is not. Reads the already-cached
// price straight off the live Kraken ticker in priceStore, plus the existing
// display-currency conversion, so this is pure presentation over data the app
// already has.
const { convertFiat, getCurrencySymbol } = useCurrencyConverter();
function formatFiatFromAda(adaAmountStr: string): string | null {
  const adaPrice = priceStore.adaUsd?.lastPrice || 0;
  if (!adaPrice) return null; // no price data yet — omit rather than show a stale/zero amount
  const ada = parseFloat(adaAmountStr);
  if (!Number.isFinite(ada)) return null;
  const converted = convertFiat(ada * adaPrice);
  return `≈ ${getCurrencySymbol()}${converted.toFixed(2)}`;
}

const spendingPassword = ref('');
const showPassword = ref(false);
const signing = ref(false);
const signError = ref('');
const faviconFailed = ref(false);

const enableDomain = computed(() => {
  const website = currentRequest.value?.payload?.website || '';
  try {
    return new URL(website).hostname;
  } catch {
    return website;
  }
});

/**
 * Split a hostname into its de-emphasized subdomain and its registrable root,
 * so the part that actually identifies the site is the part that reads loudest.
 * `suspicious` flags punycode or non-ASCII labels, the classic homograph
 * spoof (аpple.com with a Cyrillic а renders identically to apple.com).
 */
function splitHost(input: string): { sub: string; root: string; suspicious: boolean } {
  if (!input) return { sub: '', root: '', suspicious: false };
  // wcPeerUrl is a full URL; enableDomain/signDataDomain are already hostnames.
  let host = input;
  try {
    if (/^[a-z]+:\/\//i.test(input)) host = new URL(input).hostname;
  } catch { /* fall through with the raw string */ }
  const root = getDomain(host) || host;
  const sub = host.endsWith(root) ? host.slice(0, host.length - root.length) : '';
  const suspicious = host.split('.').some((l) => l.startsWith('xn--')) || /[^\x00-\x7F]/.test(host);
  return { sub, root, suspicious };
}

// Index of the favicon source currently being tried (advanced via @error).
const faviconAttempt = ref(0);

// Ordered favicon sources, best first.
const faviconSources = computed(() => {
  const domain = enableDomain.value;
  if (!domain) return [];
  // The tab's favicon is the top-level site's: an embedded frame's request
  // must not borrow it, so it gets only the icon of its own domain.
  const tabFavicon = embeddedInSite.value ? undefined : currentRequest.value?.payload?.favIconUrl;
  return [
    // Source 1: the real favicon Chrome already loaded for the dApp tab.
    ...(tabFavicon ? [tabFavicon] : []),
    // Source 2: Google favicon service by domain.
    `https://www.google.com/s2/favicons?domain=${domain}&sz=64`,
  ];
});

const faviconUrl = computed(() => faviconSources.value[faviconAttempt.value] || '');

function onFaviconError() {
  if (faviconAttempt.value < faviconSources.value.length - 1) {
    faviconAttempt.value += 1; // try next source
  } else {
    faviconFailed.value = true; // exhausted → globe fallback
  }
}

// Sign Data — domain + decoded message
const signDataDomain = computed(() => {
  const website = currentRequest.value?.payload?.website || '';
  try {
    return new URL(website).hostname;
  } catch {
    return website;
  }
});

// Active-wallet computeds (WalletStore-backed). Declared HERE (early) rather
// than lower down because a `watch(loggedWallet)` and several computeds below
// reference `loggedWallet` — a late declaration is a temporal-dead-zone crash
// in setup(). (They only read WalletStore.state, so an early position is safe.)
const walletType = computed(() => WalletStore.state.loggedWallet?.type);
const isPrfWallet = computed(() => WalletStore.state.loggedWallet?.encryptionMethod === 'prf');
// MPC (Sign-in-with-Google) wallets are WalletType.Google but sign with a root key
// login already reconstructed (Shamir 2-of-3) and cached for the session — no spending
// password at sign time (the background resolves it from the MPC session cache via
// resolveSignPrivateKeyBytes). Mirrors useTransactionSigning's send-flow handling; the
// dApp-sign panes must NOT show the password field for these (see PR 829).
const isMpcWallet = computed(() => WalletStore.state.loggedWallet?.encryptionMethod === 'mpc');
const loggedWallet = computed(() => WalletStore.state.loggedWallet);
const keys = computed(() => WalletStore.state.keys);
const utxos = computed(() => loggedWallet.value?.chain === Blockchain.CARDANO ? WalletStore.state.utxos as Cardano.Utxo[] : []);
// Ledger transport picker (false = WebUSB, true = WebBLE). User-selected, not
// derived: `connectionType` was never persisted on the wallet record, so the old
// computed was always false and every side-panel Ledger sign forced WebUSB —
// a Bluetooth-paired Nano X is absent from the USB chooser, so signing died on
// "requestDevice ... No device selected". Only offered when `btSupported`.
const isBT = ref(false);

// ── Midnight makeTransfer (DApp Connector) — approval preview ────────────────
// Phase 2: native-NIGHT unshielded transfers. The desiredOutputs `value`s
// arrive as base-unit decimal STRINGS (the page bridge stringifies the bigint);
// display them in NIGHT for the user.
type ConnectorDesiredOutput = { kind: string; type?: string; value: string; recipient: string };
/** Mirrors `ConnectorContribution` in chains/midnight/midnightConnectorBalance.ts (kept local: that module loads the ledger WASM). */
type ConnectorContribution = { token: string; amount: string };
/** Mirrors `ConnectorPayment` there; `recipient` arrives as bech32m. */
type ConnectorPayment = ConnectorContribution & { recipient: string };

const makeTransferDomain = computed(() => {
  const website = currentRequest.value?.payload?.website || '';
  try {
    return new URL(website).hostname;
  } catch {
    return website;
  }
});

const makeTransferOutputs = computed<ConnectorDesiredOutput[]>(() => {
  const data = currentRequest.value?.payload?.data as { desiredOutputs?: ConnectorDesiredOutput[] } | undefined;
  return Array.isArray(data?.desiredOutputs) ? (data!.desiredOutputs as ConnectorDesiredOutput[]) : [];
});

/**
 * The colour a connector output moves. `type` absent, or an all-zero token
 * type, means native NIGHT; anything else is a 32-byte colour as hex.
 */
function outputToken(o: ConnectorDesiredOutput): string {
  const t = o.type ?? '';
  return !t || /^0+$/.test(t) ? 'NIGHT' : t;
}

/** Decimal exponent for a connector output, or null when it isn't known. */
function outputDecimals(o: ConnectorDesiredOutput): number | null {
  const token = outputToken(o);
  if (token === 'NIGHT') return MIDNIGHT_DECIMALS.NIGHT;
  return midnightTokenMeta(token)?.decimals ?? null;
}

/** Ticker to show beside the amount. Never claims NIGHT for a token. */
function outputTicker(o: ConnectorDesiredOutput): string {
  const token = outputToken(o);
  if (token === 'NIGHT') return nightCurrency.value;
  const meta = midnightTokenMeta(token);
  return meta?.symbol ?? `${token.slice(0, 8)}\u2026${token.slice(-6)}`;
}

/**
 * Amount as the user will actually send it.
 *
 * This is a SIGNING PROMPT: it previously formatted every output with NIGHT's
 * 6 decimals and labelled it NIGHT, so a dApp requesting a token transfer
 * showed an amount scaled by the wrong exponent under the wrong ticker — the
 * user would approve something other than what they read. Unknown decimals
 * render as raw base units rather than being guessed.
 */
function outputAmountDisplay(o: ConnectorDesiredOutput): string {
  let value: bigint;
  try {
    value = BigInt(o.value);
  } catch {
    return '0';
  }
  return toAmountInput(value, outputDecimals(o));
}

/**
 * The one colour every output shares, or null when they differ. A single
 * summed total across two colours would be a fabricated number, so the total
 * row is hidden in that case rather than shown wrong.
 */
const makeTransferSingleToken = computed<ConnectorDesiredOutput | null>(() => {
  const outs = makeTransferOutputs.value;
  if (outs.length === 0) return null;
  const first = outputToken(outs[0]);
  return outs.every((o) => outputToken(o) === first) ? outs[0] : null;
});

/** Ticker for the total row. A computed, not a template call with a non-null
 * assertion: Vue 2 template expressions are parsed as plain JS, so TS syntax
 * there is a build-time SyntaxError that typecheck and lint both let through. */
const makeTransferTotalTicker = computed(() => {
  const sample = makeTransferSingleToken.value;
  return sample ? outputTicker(sample) : '';
});

const makeTransferTotalDisplay = computed(() => {
  const sample = makeTransferSingleToken.value;
  if (!sample) return '';
  let total = 0n;
  for (const o of makeTransferOutputs.value) {
    try {
      total += BigInt(o.value);
    } catch {
      /* skip unparseable — BG already validated, this is display-only */
    }
  }
  return toAmountInput(total, outputDecimals(sample));
});

// Network-aware ticker — mirror MidnightSendDialog's nightCurrency (mainnet
// 'NIGHT' vs preview/testnet 'tNIGHT') rather than hardcoding, so the connector
// approval and the dashboard show the same unit for the same asset.
const nightCurrency = computed(() =>
  loggedWallet.value?.network === Network.MAINNET ? 'NIGHT' : 'tNIGHT',
);

// ── CIP-30 signData preview: strict decode, WYSIWYS ─────────────────────────
// Mirrors the Midnight signData codec's own rationale exactly: Buffer.from(x,
// 'hex') is lenient (silently truncates at the first invalid character
// instead of throwing), and the ACTUAL signing path (createSignDataBuilder in
// converter.ts) uses that same lenient decode. Gating every Sign button below
// on !signDataDecodeError means malformed input never reaches the signer, so
// by the time signing happens the lenient decode has no invalid input left to
// diverge from this preview on.
// Preview ONLY the bytes that get signed (payload.payload). Never prefer a
// separate display field: anything else could show one text while the
// signer signs different bytes.
const signDataRawPayload = computed(() => {
  const signed = currentRequest.value?.payload?.payload;
  return typeof signed === 'string' ? signed : '';
});
// payload.address is signed against (see signDataNormal/signDataPrf/signDataHw
// below) but was never shown — the user could not see which key attests.
const signDataAddress = computed(() => currentRequest.value?.payload?.address || '');

const signDataDecodeError = computed(() => {
  if (!signDataRawPayload.value) return false;
  try {
    decodeSignDataPayload(signDataRawPayload.value, 'hex');
    return false;
  } catch (e) {
    console.error('[DApp] Malformed signData payload:', e);
    return true;
  }
});

const signDataMessage = computed(() => {
  const payload = signDataRawPayload.value;
  if (!payload || signDataDecodeError.value) return '';
  const bytes = decodeSignDataPayload(payload, 'hex');
  const asUtf8 = Buffer.from(bytes).toString('utf-8');
  // Same printable-character idiom already used by decodeAssetNameHex above —
  // show hex rather than mangled/misleading text for non-printable payloads.
  const isPrintable = /^[\x20-\x7e\r\n\t]*$/.test(asUtf8);
  return isPrintable ? asUtf8 : `0x${Buffer.from(bytes).toString('hex')}`;
});

// ── Bitcoin: PSBT + message signing ────────────────────────────────────────
// Password/PRF paths mirror the popup's BitcoinSignPsbt.vue/BitcoinSignMessage.vue
// (same MessageTypes.BITCOIN_DAPP_SIGN_PSBT/MESSAGE handler; a PassKey sends the
// raw PRF output, see runBtcPrf). Hardware wallets (Ledger/Trezor/Keystone) are NOT ported here:
// the popup's own Ledger/Trezor calls pass arguments and read a
// `signedPsbtHex` field that no longer exist on the current
// bitcoinHardwareSigner.ts API (it now returns {signedPsbt, txHex, txId} from
// a unified signPsbtWithHardwareWallet, added in the same commit as the
// popup view yet never wired to it) — that path silently always throws
// "Ledger/Trezor signing failed" today regardless of whether the device
// signed successfully. Rather than port that bug or guess at the Keystone
// QR/UR bridging without hardware to verify against, hardware wallets get an
// honest "not supported here yet" decline-only state — the same pattern
// Midnight's own signData branch already uses for its unsupported wallet
// types (see below).

// Decoded from the same payload the sign handlers below send, by the same
// review the background signer enforces.
const { review: btcPsbtReview, blocked: btcPsbtBlocked } = useBitcoinPsbtReview(() => {
  if (currentRequest.value?.method !== 'btcSignPsbt') return null;
  const { psbtHex, options } = currentRequest.value.payload as { psbtHex?: string; options?: unknown };
  return { psbtHex, options, wallet: WalletStore.state.loggedWallet, utxos: WalletStore.state.utxos };
});

const btcMessageText = computed(() => {
  if (currentRequest.value?.method !== 'btcSignMessage') return '';
  return (currentRequest.value.payload as { message?: string })?.message || '';
});
const btcMessageSigningType = computed<'ecdsa' | 'bip322-simple'>(() => {
  if (currentRequest.value?.method !== 'btcSignMessage') return 'ecdsa';
  return ((currentRequest.value.payload as { type?: string })?.type as 'ecdsa' | 'bip322-simple') || 'ecdsa';
});

async function signBtcPsbtNormal() {
  return approval.run(async () => {
  const approvalCurrent = approval.capture();
  if (!approvalCurrent()) throw new StaleApprovalError();
  if (!currentRequest.value || !spendingPassword.value || btcPsbtBlocked.value) return;
  signing.value = true;
  signError.value = '';
  try {
    const { psbtHex, options } = currentRequest.value.payload as { psbtHex: string; options?: unknown };
    const response = await awaitFreshApproval(async () => (Messaging.sendToBackgroundFromOptions({
      method: MessageTypes.BITCOIN_DAPP_SIGN_PSBT,
      data: { psbtHex, options, password: spendingPassword.value },
    })), approvalCurrent) as { data: { success: boolean; signedHex?: string; error?: string } };
    if (!response?.data?.success) throw new Error(response?.data?.error || 'Signing failed');
    approve(response.data.signedHex);
    spendingPassword.value = '';
  } catch (e) {
    if (e instanceof StaleApprovalError) return;
    console.error('[DApp] Bitcoin PSBT sign error:', e);
    signError.value = e instanceof Error ? e.message : 'Signing failed';
  } finally {
    signing.value = false;
  }

  });
}

async function signBtcPsbtPrf(prfBytes: Uint8Array) {
  const approvalCurrent = approval.capture();
  if (!approvalCurrent()) throw new StaleApprovalError();
  if (!currentRequest.value || btcPsbtBlocked.value) return;
  signing.value = true;
  signError.value = '';
  try {
    const { psbtHex, options } = currentRequest.value.payload as { psbtHex: string; options?: unknown };
    const response = await awaitFreshApproval(async () => (Messaging.sendToBackgroundFromOptions({
      method: MessageTypes.BITCOIN_DAPP_SIGN_PSBT,
      data: { psbtHex, options, privateKeyBytes: Array.from(prfBytes) },
    })), approvalCurrent) as { data: { success: boolean; signedHex?: string; error?: string } };
    if (!response?.data?.success) throw new Error(response?.data?.error || 'Signing failed');
    approve(response.data.signedHex);
  } catch (e) {
    if (e instanceof StaleApprovalError) throw e;
    console.error('[DApp] Bitcoin PSBT PRF sign error:', e);
    signError.value = e instanceof Error ? e.message : 'PassKey signing failed';
  } finally {
    signing.value = false;
  }
}

async function signBtcMessageNormal() {
  return approval.run(async () => {
  const approvalCurrent = approval.capture();
  if (!approvalCurrent()) throw new StaleApprovalError();
  if (!currentRequest.value || !spendingPassword.value) return;
  signing.value = true;
  signError.value = '';
  try {
    const response = await awaitFreshApproval(async () => (Messaging.sendToBackgroundFromOptions({
      method: MessageTypes.BITCOIN_DAPP_SIGN_MESSAGE,
      data: { message: btcMessageText.value, type: btcMessageSigningType.value, password: spendingPassword.value },
    })), approvalCurrent) as { data: { success: boolean; signature?: unknown; error?: string } };
    if (!response?.data?.success) throw new Error(response?.data?.error || 'Signing failed');
    approve(response.data.signature);
    spendingPassword.value = '';
  } catch (e) {
    if (e instanceof StaleApprovalError) return;
    console.error('[DApp] Bitcoin message sign error:', e);
    signError.value = e instanceof Error ? e.message : 'Signing failed';
  } finally {
    signing.value = false;
  }

  });
}

async function signBtcMessagePrf(prfBytes: Uint8Array) {
  const approvalCurrent = approval.capture();
  if (!approvalCurrent()) throw new StaleApprovalError();
  if (!currentRequest.value) return;
  signing.value = true;
  signError.value = '';
  try {
    const response = await awaitFreshApproval(async () => (Messaging.sendToBackgroundFromOptions({
      method: MessageTypes.BITCOIN_DAPP_SIGN_MESSAGE,
      data: { message: btcMessageText.value, type: btcMessageSigningType.value, privateKeyBytes: Array.from(prfBytes) },
    })), approvalCurrent) as { data: { success: boolean; signature?: unknown; error?: string } };
    if (!response?.data?.success) throw new Error(response?.data?.error || 'Signing failed');
    approve(response.data.signature);
  } catch (e) {
    if (e instanceof StaleApprovalError) throw e;
    console.error('[DApp] Bitcoin message PRF sign error:', e);
    signError.value = e instanceof Error ? e.message : 'PassKey signing failed';
  } finally {
    signing.value = false;
  }
}

// PRF wallets need the WebAuthn ceremony (same cross-window pattern as
// signPrf/signDataPrf above) before either Bitcoin signer can run. It asks for
// the RAW PRF output (mode=rawPrf), as the Midnight paths below do: the Bitcoin
// signer decrypts the recovery phrase with it (walletBg.signBitcoinDappPsbt /
// signBitcoinDappMessage), and mode=privateKey's PRF-decrypted key cannot open it.
// `privateKeyBytes` is only the wire name the background reads it under.
async function runBtcPrf(onSuccess: (prfBytes: Uint8Array) => Promise<void>) {
  return approval.run(async () => {
  const approvalCurrent = approval.capture();
  if (!approvalCurrent()) throw new StaleApprovalError();
  if (!currentRequest.value) return;
  signing.value = true;
  signError.value = '';
  try {
    const popupUrl = chrome.runtime.getURL('index.html?mode=rawPrf#/passkey-auth');
    window.open(popupUrl, 'PassKeyAuth', 'width=400,height=500,popup=1');
    const prfBytes = await awaitFreshApproval(async () => (new Promise<Uint8Array>((resolve, rejectPromise) => {
      const extensionOrigin = new URL(chrome.runtime.getURL('')).origin;
      const handler = (event: MessageEvent) => {
        if (event.origin !== extensionOrigin) return;
        if (event.data.type === 'PASSKEY_AUTH_RESULT') {
          window.removeEventListener('message', handler);
          const { success, prfOutput, error } = event.data.payload;
          if (success && prfOutput) resolve(new Uint8Array(prfOutput));
          else rejectPromise(new Error(error || 'PassKey authentication failed'));
        }
      };
      window.addEventListener('message', handler);
      setTimeout(() => {
        window.removeEventListener('message', handler);
        rejectPromise(new Error('PassKey authentication timed out'));
      }, 60000);
    })), approvalCurrent);
    try {
      await awaitFreshApproval(async () => (onSuccess(prfBytes)), approvalCurrent);
    } finally {
      prfBytes.fill(0);
    }
  } catch (e) {
    if (e instanceof StaleApprovalError) return;
    console.error('[DApp] Bitcoin PRF auth error:', e);
    signError.value = e instanceof Error ? e.message : 'PassKey authentication failed';
    signing.value = false;
  }

  });
}

// ── Midnight DApp Connector: signData preview ──────────────────────────────
// Shows the ACTUAL decoded bytes that will be signed (hex-encoded), matching
// exactly what walletBg.signMidnightConnectorData signs — never the raw
// un-decoded wire string. See midnightSignDataCodec.ts: Buffer.from(str,
// 'hex'|'base64') is lenient (silently truncates/skips invalid characters
// instead of throwing), so a naive raw-string preview could show the user a
// long, plausible string while a malicious dapp gets only a short,
// attacker-chosen prefix actually signed. Malformed input blocks signing
// entirely rather than rendering a partial/misleading preview.
const midnightSignDataEncoding = computed<MidnightSignDataEncoding>(() =>
  (currentRequest.value?.payload?.data?.options?.encoding ?? 'text') as MidnightSignDataEncoding
);
const midnightSignDataRaw = computed(() => currentRequest.value?.payload?.data?.data ?? '');
// Two independent, pure computeds (rather than one computed that mutates a
// ref as a side effect) — a getter mutating unrelated state is fragile here
// specifically because the template gates on `midnightSignDataDecodeError`
// via v-if/v-else: if the mutation only happened inside the OTHER branch's
// computed, the error flag would never update while that branch is hidden.
const midnightSignDataDecodeError = computed(() => {
  if (midnightSignDataEncoding.value === 'text') return false;
  try {
    decodedPayloadHexPreview(midnightSignDataRaw.value, midnightSignDataEncoding.value);
    return false;
  } catch (e) {
    console.error('[DApp] Malformed Midnight signData payload:', e);
    return true;
  }
});
const midnightSignDataMessage = computed(() => {
  const encoding = midnightSignDataEncoding.value;
  if (encoding === 'text') return midnightSignDataRaw.value;
  try {
    return `0x${decodedPayloadHexPreview(midnightSignDataRaw.value, encoding)}`;
  } catch {
    return '';
  }
});

// ── Sign Tx — decoded summary so users see what they're signing ──

// Card-shaped view of the shared approval summary (TransactionDetailsCard props).
interface SignTxSummary {
  outputs: TxDetailsOutput[];
  /** The wallet's own withdrawals; foreign ones are listed in TxApprovalIntents. */
  withdrawal: TxDetailsWithdrawal | null;
  totals: TxDetailsTotals;
  isInternal: boolean;
  // TTL — only the absolute slot is computed here. The live "in Xh Ym Zs" string
  // is derived in `ttlDisplay` so the CBOR parse doesn't re-run every tick.
  ttlSlot: number | null;
}

// ── Live 1-second clock for the TTL countdown ──────────────────────────────
// Only ticks while a signTx request is visible — no point burning CPU when the
// overlay is idle. Re-renders `ttlDisplay` every second by mutating `nowMs`.
const nowMs = ref(Date.now());
let ttlTickHandle: ReturnType<typeof setInterval> | null = null;

function startTtlTicker() {
  if (ttlTickHandle) return;
  nowMs.value = Date.now();
  ttlTickHandle = setInterval(() => { nowMs.value = Date.now(); }, 1000);
}

function stopTtlTicker() {
  if (ttlTickHandle) {
    clearInterval(ttlTickHandle);
    ttlTickHandle = null;
  }
}

watch(
  () => isVisible.value && currentRequest.value?.method === 'signTx',
  (active) => { if (active) startTtlTicker(); else stopTtlTicker(); },
  { immediate: true }
);

onBeforeUnmount(stopTtlTicker);

/**
 * Format a positive number of seconds as a compact "Xh Ym Zs" / "Xm Ys" /
 * "Xs" string. The "in" prefix lives on the row label ("Expires in") so the
 * value cell is just the duration. Always includes seconds for h/m/s buckets
 * so the user sees the countdown ticking once per second; days bucket omits
 * seconds because the UI ticks faster than the resolution it would show.
 * Cardano post-Shelley uses 1 slot = 1 second so the same helper works for
 * slot-difference math. Negative or zero returns "expired".
 */
function formatRelativeSeconds(totalSeconds: number): string {
  if (totalSeconds <= 0) return 'expired';
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

/**
 * Detect strings that look like raw hex hashes — useful for filtering out
 * "names" that are really just unresolved asset_name fields from a metadata
 * cache miss. Hex names should never reach the user.
 */
function looksLikeHex(str: string): boolean {
  if (!str || str.length < 6) return false;
  return /^[0-9a-f]+$/i.test(str);
}

/**
 * Try to decode a hex asset name into a printable UTF-8 string. Handles CIP-67
 * label prefixes (4-byte `[0x00][12-bit label][8-bit checksum][0x00]` framing
 * used by USDM and other reference-token assets) by stripping them first.
 *
 * Returns null if the result isn't a clean printable string.
 */
function decodeAssetNameHex(assetNameHex: string): string | null {
  if (!assetNameHex) return null;
  const candidates: string[] = [];

  // CIP-67 framing: first hex nibble is 0 (top nibble of byte 0) and last
  // hex nibble of the 4-byte prefix is 0 (bottom nibble of byte 3). e.g.
  // USDM ref token: `0014df10` + `5553444d`. Strip the 8-char prefix and
  // try decoding the rest.
  if (
    assetNameHex.length > 8 &&
    assetNameHex[0] === '0' &&
    assetNameHex[7] === '0'
  ) {
    candidates.push(assetNameHex.slice(8));
  }
  // Also try the raw asset name in case CIP-67 detection missed something.
  candidates.push(assetNameHex);

  for (const hex of candidates) {
    try {
      const decoded = Buffer.from(hex, 'hex').toString('utf-8');
      // Printable ASCII only — no control chars, no replacement chars
      if (decoded && /^[\x20-\x7e]+$/.test(decoded) && decoded.trim().length > 0) {
        return decoded;
      }
    } catch {
      /* try next candidate */
    }
  }
  return null;
}

interface KnownAssetInfo {
  name: string;
  decimals: number;
}

/**
 * Build a flat unit → {name, decimals} lookup that walks both fungible tokens
 * (`walletStore.tokens`) and NFT collections (`walletStore.collections`).
 * Filters out hex-shaped "names" (cache misses) so they don't leak to the UI.
 * NFTs default to 0 decimals (they're always whole units).
 */
const assetInfoLookup = computed<Map<string, KnownAssetInfo>>(() => {
  const map = new Map<string, KnownAssetInfo>();

  // Fungible tokens — keyed by unit, with metadata.ticker / metadata.name / metadata.decimals
  const tokens = WalletStore.state.tokens as Record<string, { metadata?: { ticker?: string; name?: string; decimals?: number } }> | undefined;
  if (tokens) {
    for (const [unit, info] of Object.entries(tokens)) {
      const candidates = [info?.metadata?.ticker, info?.metadata?.name].filter(
        (n): n is string => !!n && !looksLikeHex(n)
      );
      if (candidates.length > 0) {
        const decimals = typeof info?.metadata?.decimals === 'number' ? info.metadata.decimals : 0;
        map.set(unit, { name: candidates[0], decimals });
      }
    }
  }

  // CIP-113 programmable holdings live in their own store map (never in `tokens`, so
  // nothing that selects inputs can reach them), but they need the same name/decimals
  // resolution — without this a 6-decimal programmable token renders 10^6 times too large.
  const programmable = WalletStore.state.programmableTokens as Record<string, { metadata?: { ticker?: string; name?: string; decimals?: number } }> | undefined;
  if (programmable) {
    for (const [unit, info] of Object.entries(programmable)) {
      const candidates = [info?.metadata?.ticker, info?.metadata?.name].filter(
        (n): n is string => !!n && !looksLikeHex(n)
      );
      if (candidates.length > 0) {
        const decimals = typeof info?.metadata?.decimals === 'number' ? info.metadata.decimals : 0;
        map.set(unit, { name: candidates[0], decimals });
      }
    }
  }

  // NFT collections — keyed by policy_id, with items[].unit + items[].name. NFTs have 0 decimals.
  const collections = WalletStore.state.collections as Record<string, { name?: string; items?: { unit?: string; name?: string }[] }> | undefined;
  if (collections) {
    for (const collection of Object.values(collections)) {
      const items = collection?.items || [];
      for (const item of items) {
        if (item.unit && item.name && !looksLikeHex(item.name)) {
          map.set(item.unit, { name: item.name, decimals: 0 });
        }
      }
    }
  }

  return map;
});

/**
 * Resolve a Cardano asset unit (policy + assetName hex) to both a human-readable
 * label and its decimals. Resolution order:
 *   1. Wallet token/NFT lookup (with hex-name filtering)
 *   2. CIP-67-aware UTF-8 decode of the asset name (decimals default to 0)
 *   3. Generic "Unknown token" placeholder (decimals default to 0)
 *
 * NEVER returns raw hex.
 */
function resolveAssetInfo(unit: string): KnownAssetInfo {
  const known = assetInfoLookup.value.get(unit);
  if (known) return known;

  if (unit.length > 56) {
    const policyId = unit.slice(0, 56);
    const assetNameHex = unit.slice(56);
    const decoded = decodeAssetNameHex(assetNameHex);
    if (decoded) {
      // Recovery hack for backends that double-hex-encode asset names (e.g. an old
      // bloxbean Asset(...) call without the 0x prefix). Use the decoded value as
      // the real asset name, rebuild the proper unit, and try the wallet lookup.
      if (looksLikeHex(decoded)) {
        const recoveredUnit = policyId + decoded;
        const recovered = assetInfoLookup.value.get(recoveredUnit);
        if (recovered) return recovered;
        // Still missed — try to decode one more level (CIP-67 on the recovered name)
        const innerDecoded = decodeAssetNameHex(decoded);
        if (innerDecoded && !looksLikeHex(innerDecoded)) {
          return { name: innerDecoded, decimals: 0 };
        }
      }
      return { name: decoded, decimals: 0 };
    }
  }

  return { name: 'Unknown token', decimals: 0 };
}

/**
 * Human-readable certificate type label. Mirrors TransactionDetails.vue's
 * getCertificateType exactly (same Cardano.CertificateType enum, same
 * strings) — that mapping is already proven correct in the dashboard's own
 * transaction detail view; duplicated here rather than imported since it's
 * a private inline function there, not exported.
 */

// Top-level site embedding the requesting frame, when that differs from the
// requesting origin (set by the background from the real MessageSender).
const embeddedInSite = computed(() => {
  const v = (currentRequest.value?.payload as { embeddedIn?: unknown } | undefined)?.embeddedIn;
  return typeof v === 'string' && v ? v : '';
});

// Raw CBOR hex of the current sign request — used by the parser below.
const txCborForSummary = computed<string | null>(() => {
  if (currentRequest.value?.method !== 'signTx') return null;
  return (currentRequest.value.payload?.tx as string | undefined) || null;
});

// The transaction of the current sign request, decoded once from the same CBOR
// the signer hashes.
const approvalTx = computed<Cardano.Tx | null>(() => {
  const txCbor = txCborForSummary.value;
  if (!txCbor) return null;
  try {
    const tx: Cardano.Tx = deserializeCardanoJsSdkTx(txCbor);
    return tx?.body ? tx : null;
  } catch (e) {
    console.error('[DAppOverlay] Failed to decode signTx CBOR:', e);
    return null;
  }
});

// The wallet UTxOs "You pay" counts, checked against the transactions that created
// them; a misstated one is replaced and Sign waits for an acknowledgement.
const claimedOwnUtxos = computed<readonly Cardano.Utxo[]>(() => {
  const collateral = WalletStore.state.collateral;
  return [...utxos.value, ...(collateral ? [collateral] : [])];
});
const { ownUtxos: provenOwnUtxos, misreported: inputsMisreported } = useProvenApprovalUtxos(
  approvalTx,
  claimedOwnUtxos,
  computed(() => loggedWallet.value?.network),
  () => WalletStore.state.transactions as unknown[],
);

// The full approval summary. Shared builder (txApprovalSummary.ts) so the popup
// fallback shows the same effects.
// One object while the parameters stand: an inline call made a new one on every render (the
// expiry countdown ticks each second), which rebuilt the diagram and folded "+N more" again.
const approvalDeposits = computed(() => approvalDepositsFrom(networkStore.epochParams));
const approvalSummary = computed<TxApprovalSummary | null>(() => {
  const tx = approvalTx.value;
  if (!tx) return null;
  try {
    const wallet = loggedWallet.value;
    const walletNetworkId = wallet
      ? (wallet.network === Network.MAINNET ? Cardano.NetworkId.Mainnet : Cardano.NetworkId.Testnet)
      : null;
    return buildTxApprovalSummary(tx, approvalContextFromKeys(WalletStore.state.keys, walletNetworkId, resolveAssetInfo, {
      ownUtxos: provenOwnUtxos.value,
      deposits: approvalDepositsFrom(networkStore.epochParams),
      // The wallet's own Gero listings and the listing scripts, so a transaction that spends
      // one or creates one is called out (never gated on the isNftMarketEnabled flag).
      market: approvalMarketContext(
        WalletStore.state.listedListings,
        wallet ? networks.resolveNftMarketDeployments(wallet.chain, wallet.network) : [],
      ),
    }));
  } catch (e) {
    console.error('[DAppOverlay] Failed to summarize signTx:', e);
    return null;
  }
});

// The flow diagram's view of the same wallet (display only).
const flowOwnAddresses = computed(() => new Set(
  [...(WalletStore.state.keys?.payment ?? []), ...(WalletStore.state.keys?.change ?? [])]
    .map((key) => key.address)
    .filter((address): address is string => !!address),
));

const signTxSummary = computed<SignTxSummary | null>(() => {
  const s = approvalSummary.value;
  if (!s) return null;
  return { ...toTransactionDetailsCardProps(s, filters.truncate), isInternal: s.isInternal, ttlSlot: s.ttlSlot };
});

// Phase 1b: on CBOR decode failure, signTxSummary is null and the details
// card simply doesn't render (v-if="signTxSummary" below) while the
// password field and Sign button rendered normally beneath it — an
// unguarded blind-sign screen. This flag drives a blocking banner instead,
// requiring the same explicit "I understand" acknowledgment as any other
// undecodable/high-risk transaction.
const signTxDecodeFailed = computed(
  () => currentRequest.value?.method === 'signTx' && !!txCborForSummary.value && !signTxSummary.value
);
const decodeFailedAck = ref(false); // reset alongside the other per-request state, see the watcher below

// Live TTL display — re-runs every 1s tick.
//
// Projection: Cardano post-Shelley uses 1 slot = 1 second, so we extrapolate
// the chain head from the last gero-sync tip update:
//   projectedCurrentSlot = tip.slot + (now - tip.time)
// This way the countdown ticks smoothly between the ~20s block updates that
// arrive via the WebSocket.
const ttlDisplay = computed<{ relative: string | null; expired: boolean }>(() => {
  const ttlSlot = signTxSummary.value?.ttlSlot;
  if (ttlSlot == null) return { relative: null, expired: false };

  // TTL projection is Cardano-only (slot-based). A BTC tip has no slot.
  const tip = networkStore.tip;
  const tipSlot = tip && !isBitcoinTip(tip) ? tip.slot : undefined;
  const tipTimeMs = tip?.time;
  if (tipSlot == null || tipTimeMs == null) return { relative: null, expired: false };

  const elapsedSeconds = Math.max(0, Math.floor((nowMs.value - Number(tipTimeMs)) / 1000));
  const projectedSlot = Number(tipSlot) + elapsedSeconds;
  const secondsRemaining = ttlSlot - projectedSlot;
  return {
    relative: formatRelativeSeconds(secondsRemaining),
    expired: secondsRemaining <= 0,
  };
});

// Network mismatch (blocking, acknowledged in TxApprovalIntents): the body
// network id, or ANY output (own included) or the collateral return, is on a
// different network than the active wallet. Addresses only encode mainnet vs
// testnet, so a preprod-vs-preview mixup is caught only via the body id.
const signTxNetworkMismatch = computed(() => {
  const s = approvalSummary.value;
  return !!s && (s.bodyNetworkMismatch || s.outputNetworkMismatch);
});
const networkMismatchAck = ref(false);

// A deposit refunded to someone else, or the wallet's collateral returned to
// another address (blocking, acknowledged in TxApprovalIntents).
const foreignValueAck = ref(false);

// A Gero listing this transaction creates that pays someone else (or whose terms are unreadable
// or off), or a spent listing whose NFT does not come back to the wallet (blocking, acknowledged
// in TxApprovalIntents). A dApp can list the user's NFT with itself as owner and seller.
const marketAck = ref(false);

// The UTxO list misstated an input this transaction spends (blocking,
// acknowledged in TxApprovalIntents; amounts already use the proven values).
const inputsMisreportedAck = ref(false);

// Proportional risk friction: the Cardano Shield badge was purely
// decorative (rendered in TransactionDetailsCard's header, never gated
// anything). Quiet when safe — low/medium/unverified show only the existing
// badge, no extra friction — blocking only when Shield says "high".
const highRiskAck = ref(false);

// Single gate for every signTx Sign button: expired TTL, an unacknowledged
// decode failure, network mismatch, or high Cardano Shield risk. Kept as one
// computed so all five wallet-type branches (password/PRF/Ledger/Trezor/
// Keystone) can't drift out of sync.
const signTxBlocked = computed(() =>
  ttlDisplay.value.expired
  || (signTxDecodeFailed.value && !decodeFailedAck.value)
  || (signTxNetworkMismatch.value && !networkMismatchAck.value)
  || (!!approvalSummary.value?.requiresForeignValueAck && !foreignValueAck.value)
  || (!!approvalSummary.value?.requiresMarketAck && !marketAck.value)
  || (inputsMisreported.value && !inputsMisreportedAck.value)
  || (txRiskBadge.value?.label === 'high' && !highRiskAck.value)
);

// Wallet-switch mid-request: background.ts already refuses to honor a
// response from a DIFFERENT wallet than the one the request was issued
// against (see the wallet-switch guard in the port layer), so a signature
// produced here can never reach the wrong dApp — but letting the user type a
// password and sign into a response that's guaranteed to be discarded is
// still a bad, confusing experience. Auto-reject as soon as the switch
// happens instead.
watch(loggedWallet, (newWallet, oldWallet) => {
  if (!currentRequest.value || !oldWallet || !newWallet) return;
  if (newWallet.id === oldWallet.id) return;
  if (currentRequest.value.method === 'midnight_connect') rejectMidnightConnect();
  else if (currentRequest.value.method === 'midnight_signData') rejectMidnightSignData();
  else if (currentRequest.value.method === 'midnight_makeTransfer') rejectMidnightMakeTransfer();
  else if (currentRequest.value.method === 'midnight_balanceUnsealedTransaction') rejectMidnightBalance();
  else if (currentRequest.value.method === 'midnight_makeIntent') rejectMidnightIntent();
  else reject('wallet_changed');
});

// ── Cardano Shield risk scan (matches popup SignTx.vue behavior) ──

const txRisk = ref<TxScanResponse | null>(null);
const txRiskLoading = ref(false);

/**
 * Map the API score to a badge config. The score field may come back as a numeric
 * enum (0/1/2), a string ('low'/'medium'/'high'), or 'unknown' on scan failure —
 * handle all forms defensively. Always returns SOMETHING when a scan completed,
 * including a neutral "unverified" state, so the user always sees a Cardano Shield
 * indicator in the header.
 */
const txRiskBadge = computed<{ color: string; icon: string; label: string } | null>(() => {
  if (!txRisk.value) return null;
  const score = txRisk.value.score as unknown;
  const scoreStr = String(score ?? '').toLowerCase();
  const isHigh = score === DappScore.high || scoreStr === 'high' || score === 2;
  const isMedium = score === DappScore.medium || scoreStr === 'medium' || score === 1;
  const isLow = score === DappScore.low || scoreStr === 'low' || score === 0;
  // CSS var, not a Vuetify theme name: riskBadge.color feeds both a v-icon
  // :color (which accepts var(--...)) AND an inline :style color/border-color
  // on the badge, where a theme name like 'error' would be invalid CSS.
  if (isHigh) return { color: 'var(--g-error)', icon: 'mdi-shield-alert', label: 'high' };
  if (isMedium) return { color: 'var(--g-warning)', icon: 'mdi-shield-half-full', label: 'medium' };
  if (isLow) return { color: 'var(--g-success)', icon: 'mdi-shield-check', label: 'low' };
  // Scan completed but score is 'unknown' or unrecognized → show neutral state
  return { color: 'var(--g-text-3)', icon: 'mdi-shield-outline', label: 'unverified' };
});

// Watch the current request: when it becomes a signTx, kick off a Cardano Shield scan
watch(
  () => currentRequest.value,
  (req) => {
    txRisk.value = null;
    if (!req || req.method !== 'signTx') return;
    const txCbor = req.payload?.tx;
    if (!txCbor) return;

    // Cardano Shield only covers Cardano MAINNET. On preprod/testnet — or any
    // non-Cardano chain — the scan endpoint has no data and just times out, and
    // the "Unverified" badge is misleading noise. Skip the scan and leave txRisk
    // null so no badge shows (mirrors dashboard SummaryStep gate, PR 805).
    const w = WalletStore.state.loggedWallet;
    if (w?.chain !== Blockchain.CARDANO || w?.network !== Network.MAINNET) return;

    // Use the first non-own recipient if any (for external txs), otherwise own address
    // (for internal/self transfers — Cardano Shield can still scan the URL/CBOR)
    const summary = approvalSummary.value;
    const toAddress = summary?.outputs.find(o => !o.isOwn)?.address
      || WalletStore.state.loggedWallet?.baseAddress
      || '';
    const fromAddress = WalletStore.state.loggedWallet?.baseAddress || '';
    // A WalletConnect peer's attested origin, not just the domain it claims.
    const url = wcRiskUrl(req.payload?.website || '', readWcVerification(req.payload?.wcVerify));

    // Neutral fallback used when the scan times out, errors, or returns an empty body.
    // The badge maps this to the "Unverified" state instead of hiding entirely so the
    // user always sees a Cardano Shield indicator in the header.
    const unknownRisk = {
      score: 'unknown',
      addressRisk: 'unknown',
      domainRisk: 'unknown',
      receivingRisk: false,
    } as unknown as TxScanResponse;

    txRiskLoading.value = true;
    Promise.race([
      cardanoShieldApi.scanTx({ cborHex: txCbor, toAddress, fromAddress, url }),
      new Promise<TxScanResponse>((_, reject) =>
        setTimeout(() => reject(new Error('Cardano Shield scan timeout')), 8000)
      ),
    ])
      .then((res) => {
        txRisk.value = res || unknownRisk;
      })
      .catch((e) => {
        // Soft-fail: badge falls back to "unverified". Keep the warn for ops visibility.
        console.warn('[DAppOverlay] Cardano Shield scan failed:', e);
        txRisk.value = unknownRisk;
      })
      .finally(() => {
        txRiskLoading.value = false;
      });
  },
  { immediate: true }
);

// Keystone state
const showKeystoneDialog = ref(false);
let keystoneRequestId = '';
// The hash a tx-hash request asked the Keystone to sign (null for a full-transaction request).
let keystoneTxHash: string | null = null;
let keystoneApprovalCurrent: (() => boolean) | null = null;
const keystoneType = ref('');
const keystoneCbor = ref('');
const keystoneUseHash = ref(false);
let keystoneSigningRequest: RenderedRequest | null = null;
// CIP-8 data signing reuses the same dialog, but the device answers with a
// different UR type and the COSE structures have to be finished off the
// builder created when the request was generated.
const keystoneDataMode = ref(false);
let keystoneDataBuilder: unknown = null;
let keystoneDataAddressBytes: Uint8Array | null = null;
const keystoneUrTypes = computed(() => (
  keystoneDataMode.value ? ['cardano-sign-data-signature'] : ['cardano-signature']
));

// NOTE: walletType / isPrfWallet / loggedWallet / keys / utxos / isBT are
// declared EARLY (right after signDataDomain) — a `watch(loggedWallet)` and
// several computeds above reference them, so declaring them here (late) is a
// temporal-dead-zone crash in setup(). Do not move them back down.

const approval = useApprovalFreshness(
  () => [currentRequest.value, loggedWallet.value?.id, loggedWallet.value?.chain, loggedWallet.value?.network, loggedWallet.value?.webAuthnCredentialId],
  () => !!currentRequest.value && !!loggedWallet.value && !WalletStore.state.isLocked,
  () => { showKeystoneDialog.value = false; keystoneApprovalCurrent = null; keystoneSigningRequest = null; spendingPassword.value = ''; },
);

// Reset state when request changes
watch(currentRequest, () => {
  showKeystoneDialog.value = false;
  keystoneSigningRequest = null;
  keystoneDataMode.value = false;
  keystoneDataBuilder = null;
  keystoneDataAddressBytes = null;
  spendingPassword.value = '';
  showPassword.value = false;
  signing.value = false;
  signError.value = '';
  faviconFailed.value = false;
  faviconAttempt.value = 0;
  decodeFailedAck.value = false;
  networkMismatchAck.value = false;
  foreignValueAck.value = false;
  marketAck.value = false;
  inputsMisreportedAck.value = false;
  highRiskAck.value = false;
});

function rejectSign() {
  approval.invalidate();
  spendingPassword.value = '';
  signError.value = '';
  reject('user_rejected');
}

// ── Normal wallet: password signing ──
// MPC (Google) wallets reach here too — they carry no spending password (the
// background resolves the session-cached key), so only require one for non-MPC.
// ── CIP-103 batch (issue 1108) ──
// The batch's transactions as the worker will sign them, and whether any of them is blocked
// (BatchTxReview: every gate of the single-transaction screen, per transaction).
const signTxsCbors = computed<string[]>(() => {
  if (currentRequest.value?.method !== 'signTxs') return [];
  const txs = (currentRequest.value.payload as { txs?: unknown } | undefined)?.txs;
  return Array.isArray(txs) ? txs.map((t) => String((t as { tx?: unknown })?.tx ?? '')) : [];
});
const signTxsBlocked = ref(true);
// The gate of whichever sign request is up, for the entries that are not the button.
const currentSignBlocked = computed(() =>
  currentRequest.value?.method === 'signTxs' ? signTxsBlocked.value : signTxBlocked.value);

/** The SIGN_TX or SIGN_TXS message for the request on screen, and how its answer reaches the dApp. */
function signMessageFor(request: NonNullable<typeof currentRequest.value>, password: string, privateKeyBytes?: number[]) {
  const payload = request.payload as ApprovalPayload;
  if (request.method === 'signTxs') {
    return {
      method: MessageTypes.SIGN_TXS,
      data: { txCbors: signTxsCbors.value, password, ...(privateKeyBytes ? { privateKeyBytes } : {}) },
    };
  }
  return {
    method: MessageTypes.SIGN_TX,
    data: {
      cip45Authorization: payload?.cip45Authorization,
      txCbor: payload.tx,
      partialSign: payload.partialSign,
      password,
      utxos: utxos.value,
      addresses: keys.value,
      mergeWitnesses: payload.mergeWitnesses || false,
      ...(privateKeyBytes ? { privateKeyBytes } : {}),
    },
  };
}

async function signNormal() {
  // The Sign button is disabled while the gate holds, but Enter in the password field and every
  // other entry into this function are not the button: check it here, before anything is awaited.
  if (currentSignBlocked.value) return;
  return approval.run(async () => {
  const approvalCurrent = approval.capture();
  if (!approvalCurrent()) throw new StaleApprovalError();
  const signingRequest = currentRequest.value;
  if (!currentRequest.value) return;
  if (!isMpcWallet.value && !spendingPassword.value) return;
  signing.value = true;
  signError.value = '';

  try {
    await awaitFreshApproval(async () => (validateCip45Signing(signingRequest?.payload)), approvalCurrent);
    const witnessResult = await awaitFreshApproval(async () => (Messaging.sendToBackgroundFromOptions(
      signMessageFor(signingRequest, spendingPassword.value),
    )), approvalCurrent) as { data: { witnesses?: string | string[]; error?: string } };

    if (witnessResult.data.error) throw new Error(witnessResult.data.error);
    await awaitFreshApproval(async () => (validateCip45Signing(signingRequest?.payload)), approvalCurrent);
    if (currentRequest.value !== signingRequest) return;
    approve(witnessResult.data.witnesses);
    spendingPassword.value = '';
  } catch (e: unknown) {
    if (e instanceof StaleApprovalError) return;
    console.error('[DApp] Normal sign error:', e);
    signError.value = (e instanceof Error ? friendlyDappTxError(e) : '') || 'Signing failed';
  } finally {
    signing.value = false;
  }

  });
}

// ── PRF wallet: PassKey signing ──
async function signPrf() {
  // The Sign button is disabled while the gate holds, but Enter in the password field and every
  // other entry into this function are not the button: check it here, before anything is awaited.
  if (currentSignBlocked.value) return;
  return approval.run(async () => {
  const approvalCurrent = approval.capture();
  if (!approvalCurrent()) throw new StaleApprovalError();
  const signingRequest = currentRequest.value;
  if (!currentRequest.value) return;
  signing.value = true;
  signError.value = '';

  try {
    await awaitFreshApproval(async () => (validateCip45Signing(signingRequest?.payload)), approvalCurrent);
    const popupUrl = chrome.runtime.getURL('index.html?mode=privateKey#/passkey-auth');
    window.open(popupUrl, 'PassKeyAuth', 'width=400,height=500,popup=1');

    const pkBytes = await awaitFreshApproval(async () => (new Promise<Uint8Array>((resolve, rejectPromise) => {
      const extensionOrigin = new URL(chrome.runtime.getURL('')).origin;
      const handler = (event: MessageEvent) => {
        if (event.origin !== extensionOrigin) return;
        if (event.data.type === 'PASSKEY_AUTH_RESULT') {
          window.removeEventListener('message', handler);
          const { success, privateKeyBytes: bytes, error } = event.data.payload;
          if (success && bytes) resolve(new Uint8Array(bytes));
          else rejectPromise(new Error(error || 'PassKey authentication failed'));
        }
      };
      window.addEventListener('message', handler);
      setTimeout(() => {
        window.removeEventListener('message', handler);
        rejectPromise(new Error('PassKey authentication timed out'));
      }, 60000);
    })), approvalCurrent);

    const witnessResult = await awaitFreshApproval(async () => (Messaging.sendToBackgroundFromOptions(
      signMessageFor(signingRequest, '', Array.from(pkBytes)),
    )), approvalCurrent) as { data: { witnesses?: string | string[]; error?: string } };

    if (witnessResult.data.error) throw new Error(witnessResult.data.error);
    await awaitFreshApproval(async () => (validateCip45Signing(signingRequest?.payload)), approvalCurrent);
    if (currentRequest.value !== signingRequest) return;
    approve(witnessResult.data.witnesses);
  } catch (e: unknown) {
    if (e instanceof StaleApprovalError) return;
    console.error('[DApp] PRF sign error:', e);
    signError.value = (e instanceof Error ? friendlyDappTxError(e) : '') || 'PassKey signing failed';
  } finally {
    signing.value = false;
  }

  });
}

/**
 * Run the Bluetooth leg of Ledger signing in its own small browser window and
 * return the witness set it produces.
 *
 * Chromium anchors the Web Bluetooth device chooser to a browser window's
 * toolbar. Where there is no toolbar the request is reported as cancelled and
 * no dialog is ever drawn — verified by hand on macOS across three surfaces:
 *
 *   side panel               no chooser
 *   window.open(popup=1)     no chooser
 *   normal browser window    chooser renders
 *
 * So this uses `type: 'normal'` — the window type that works — merely sized
 * down to feel like a dialog rather than taking over a tab. `type: 'popup'`
 * would look tidier still and would fail exactly as `popup=1` did. WebUSB's
 * chooser is unaffected, which is why only the BLE path needs this detour.
 *
 * The window asks for the transaction with LEDGER_BLE_READY and reports back
 * with LEDGER_BLE_RESULT. Only the transaction and the finished witness set
 * cross that boundary — key material never leaves the device. Every message is
 * checked to come from an extension page (not a content script on some web
 * page) and from this exact tab.
 */
async function signLedgerViaBleWindow(txCbor: string, cip45Authorization?: Cip45Authorization): Promise<string> {
  const approvalCurrent = approval.capture();
  if (!approvalCurrent()) throw new StaleApprovalError();
  const url = chrome.runtime.getURL('index.html#/ledger-ble-sign');
  const win = await awaitFreshApproval(async () => (chrome.windows.create({
    url,
    type: 'normal', // MUST stay 'normal': 'popup' has no toolbar for the chooser to anchor to
    width: 460,
    height: 680,
    focused: true,
  })), approvalCurrent);
  const tabId = win?.tabs?.[0]?.id;
  if (tabId === undefined) throw new Error(t('wallet.ledgerBleSignFailed'));

  const extensionBase = chrome.runtime.getURL('');

  return new Promise<string>((resolve, rejectPromise) => {
    const cleanup = () => {
      chrome.runtime.onMessage.removeListener(onMessage);
      chrome.tabs.onRemoved.removeListener(onTabClosed);
      clearTimeout(timer);
    };

    const onMessage = (
      msg: { type?: string; payload?: Record<string, unknown> },
      sender: chrome.runtime.MessageSender,
      sendResponse: (response?: unknown) => void,
    ) => {
      // A content script running in any web page can also reach this listener
      // and would carry our own extension id, so identity is established by the
      // sender being an extension page AND being the tab we just opened.
      if (!sender.url?.startsWith(extensionBase) || sender.tab?.id !== tabId) return;

      if (msg?.type === 'LEDGER_BLE_READY') {
        sendResponse({ txCbor, cip45Authorization });
        return;
      }

      if (msg?.type === 'LEDGER_BLE_RESULT') {
        cleanup();
        const { success, witnessCbor, error, cancelled } = msg.payload || {};
        if (success && typeof witnessCbor === 'string') resolve(witnessCbor);
        else if (cancelled) rejectPromise(new Error(String(error || t('wallet.ledgerBleSignCancelled'))));
        else rejectPromise(new Error(String(error || t('wallet.ledgerBleSignFailed'))));
      }
    };

    // Closing the window is how the user cancels — it deliberately stays open
    // after a recoverable failure so they can fix the device state and retry
    // without a fresh round trip. tabs.onRemoved covers closing the window too,
    // since its only tab goes with it.
    const onTabClosed = (closedId: number) => {
      if (closedId !== tabId) return;
      cleanup();
      rejectPromise(new Error(t('wallet.ledgerBleSignCancelled')));
    };

    // Only a backstop against a permanently pending promise: closing the tab is
    // the real cancel signal, and the user may spend a while quitting Ledger
    // Live or re-pairing before they get a successful run.
    const timer = setTimeout(() => {
      cleanup();
      rejectPromise(new Error(t('wallet.ledgerBleSignTimeout')));
    }, 600000);

    chrome.runtime.onMessage.addListener(onMessage);
    chrome.tabs.onRemoved.addListener(onTabClosed);
  });
}

// ── Ledger wallet signing ──
async function signLedger() {
  // The Sign button is disabled while the gate holds, but Enter in the password field and every
  // other entry into this function are not the button: check it here, before anything is awaited.
  // Hardware wallets sign single transactions only: a CIP-103 batch is software-only (issue 1108).
  if (signTxBlocked.value || currentRequest.value?.method !== 'signTx') return;
  return approval.run(async () => {
  const approvalCurrent = approval.capture();
  if (!approvalCurrent()) throw new StaleApprovalError();
  const signingRequest = currentRequest.value;
  if (!currentRequest.value || !loggedWallet.value) return;
  signing.value = true;
  signError.value = '';

  try {
    await awaitFreshApproval(async () => (validateCip45Signing(signingRequest?.payload)), approvalCurrent);
    const txCbor = signingRequest.payload.tx;

    if (isBT.value) {
      const bleWitnesses = await awaitFreshApproval(async () => (signLedgerViaBleWindow(txCbor, signingRequest.payload.cip45Authorization)), approvalCurrent);
      await awaitFreshApproval(async () => (validateCip45Signing(signingRequest?.payload)), approvalCurrent);
      if (currentRequest.value !== signingRequest) return;
      approve(bleWitnesses);
      return;
    }

    const tx: Cardano.Tx = deserializeCardanoJsSdkTx(txCbor);

    // Only on the WebUSB path — the BLE branch above returned already, and its
    // separate signing window carries its own device status.
    hardwareLoading.begin('Ledger', t('wallet.ledgerPreparingTransaction') as string);
    const signatures: Cardano.Signatures = await awaitFreshApproval(async () => (ledgerUtils.txToLedger(
      tx,
      keys.value,
      utxos.value,
      true, // WebUSB — the BLE path returned above via the popup
      networks.resolveNetwork(loggedWallet.value.chain, loggedWallet.value.network),
      txCbor,
    )), approvalCurrent);

    const witnessSet = Serialization.TransactionWitnessSet.fromCore({ signatures });
    await awaitFreshApproval(async () => (validateCip45Signing(signingRequest?.payload)), approvalCurrent);
    if (currentRequest.value !== signingRequest) return;
    approve(witnessSet.toCbor());
  } catch (e: unknown) {
    if (e instanceof StaleApprovalError) return;
    ledgerUtils.ledgerErrorHandling(e);
    console.error('[DApp] Ledger sign error:', e);
    signError.value = ledgerUtils.ledgerSignErrorText(
      e, (e instanceof Error ? friendlyDappTxError(e) : '') || t('wallet.ledgerSigningFailed'),
    );
  } finally {
    signing.value = false;
    hardwareLoading.end();
  }

  });
}

// ── Trezor wallet signing ──
async function signTrezor() {
  // The Sign button is disabled while the gate holds, but Enter in the password field and every
  // other entry into this function are not the button: check it here, before anything is awaited.
  // Hardware wallets sign single transactions only: a CIP-103 batch is software-only (issue 1108).
  if (signTxBlocked.value || currentRequest.value?.method !== 'signTx') return;
  return approval.run(async () => {
  const approvalCurrent = approval.capture();
  if (!approvalCurrent()) throw new StaleApprovalError();
  const signingRequest = currentRequest.value;
  if (!currentRequest.value) return;
  signing.value = true;
  signError.value = '';

  // Trezor reports no intermediate stages, so this one label covers the whole
  // call — connecting through the confirmation the device is waiting on.
  hardwareLoading.begin('Trezor', t('wallet.confirmOnTrezor') as string);
  try {
    await awaitFreshApproval(async () => (validateCip45Signing(signingRequest?.payload)), approvalCurrent);
    const txCbor = signingRequest.payload.tx;
    const data = { method: 'signTx', txCbor, cip45Authorization: signingRequest?.payload?.cip45Authorization };
    const response = (featureFlagsStore.state.flags.isTrezorWebUsbEnabled
      ? await awaitFreshApproval(async () => (dispatchTrezor(data)), approvalCurrent)
      : await awaitFreshApproval(async () => (Messaging.sendToBackgroundFromOptions({
        method: MessageTypes.TREZOR,
        data,
      })), approvalCurrent)) as BackgroundResponse<SignTxResponse>;

    if (!response.data.success) {
      throw new Error(response.data.error || t('wallet.trezorSigningFailed'));
    }

    const signaturesArray = response.data.signatures as unknown as Array<[string, string]>;
    const signatures: Cardano.Signatures = new Map(signaturesArray);
    const witnessSet = Serialization.TransactionWitnessSet.fromCore({ signatures });
    await awaitFreshApproval(async () => (validateCip45Signing(signingRequest?.payload)), approvalCurrent);
    if (currentRequest.value !== signingRequest) return;
    approve(witnessSet.toCbor());
  } catch (e: unknown) {
    if (e instanceof StaleApprovalError) return;
    console.error('[DApp] Trezor sign error:', e);
    const message = e instanceof Error ? e.message : '';
    if (message.includes('Failure_ActionCancelled') || message.includes('cancelled')) {
      signError.value = t('wallet.trezorTransactionCancelled');
    } else {
      signError.value = (e instanceof Error ? friendlyDappTxError(e) : '') || t('wallet.trezorSigningFailed');
    }
  } finally {
    signing.value = false;
    hardwareLoading.end();
  }

  });
}

// ── Keystone wallet signing ──
async function signKeystone() {
  // The Sign button is disabled while the gate holds, but Enter in the password field and every
  // other entry into this function are not the button: check it here, before anything is awaited.
  // Hardware wallets sign single transactions only: a CIP-103 batch is software-only (issue 1108).
  if (signTxBlocked.value || currentRequest.value?.method !== 'signTx') return;
  return approval.run(async () => {
  const approvalCurrent = approval.capture();
  if (!approvalCurrent()) throw new StaleApprovalError();
  const signingRequest = currentRequest.value;
  if (!currentRequest.value || !loggedWallet.value) return;
  signError.value = '';

  try {
    await awaitFreshApproval(async () => (validateCip45Signing(signingRequest?.payload)), approvalCurrent);
    const txCbor = signingRequest.payload.tx;
    const txSerialized = Serialization.Transaction.fromCbor(HexBlob(txCbor));
    const signRequestResponse: KeystoneSignRequestResponse = await awaitFreshApproval(() => createKeystoneSignRequest(
      txSerialized, loggedWallet.value, utxos.value, keys.value
    ), approvalCurrent);
    keystoneType.value = signRequestResponse.ur.type;
    keystoneCbor.value = signRequestResponse.ur.cbor.toString('hex');
    keystoneUseHash.value = signRequestResponse.useHash;
    keystoneRequestId = signRequestResponse.requestId;
    keystoneTxHash = signRequestResponse.txHash;
    keystoneSigningRequest = signingRequest;
    keystoneApprovalCurrent = approvalCurrent;
    showKeystoneDialog.value = true;
  } catch (e: unknown) {
    if (e instanceof StaleApprovalError) return;
    console.error('[DApp] Keystone sign error:', e);
    signError.value = (e instanceof Error ? friendlyDappTxError(e) : '') || 'Failed to create Keystone sign request';
  }

  });
}

async function onKeystoneScan(ur: UR) {
  return approval.run(async () => {
  const approvalCurrent = keystoneApprovalCurrent;
  if (!approvalCurrent?.() || !showKeystoneDialog.value) return;
  keystoneApprovalCurrent = null;
  const signingRequest = keystoneSigningRequest;
  if (!signingRequest || signingRequest !== currentRequest.value) return;
  if (keystoneDataMode.value) {
    await awaitFreshApproval(async () => (onKeystoneDataScan(ur, signingRequest, approvalCurrent)), approvalCurrent);
    return;
  }
  try {
    await awaitFreshApproval(async () => (validateCip45Signing(signingRequest?.payload)), approvalCurrent);
    if (!keystoneRequestId) throw new Error('Invalid Keystone signature');
    // A hash-route answer carries no request id; its signatures must cover keystoneTxHash instead.
    const witnessSet = await keystoneTxWitnessSet(ur, { requestId: keystoneRequestId, txHash: keystoneTxHash });
    showKeystoneDialog.value = false;
    await awaitFreshApproval(async () => (validateCip45Signing(signingRequest?.payload)), approvalCurrent);
    if (currentRequest.value !== signingRequest) return;
    approve(witnessSet);
  } catch (e: unknown) {
    if (e instanceof StaleApprovalError) throw e;
    console.error('[DApp] Keystone scan error:', e);
    signError.value = (e instanceof Error ? e.message : '') || 'Keystone QR scan error';
    showKeystoneDialog.value = false;
  }
  });
}

function onKeystoneClose() {
  approval.invalidate();
  showKeystoneDialog.value = false;
  keystoneDataMode.value = false;
  keystoneDataBuilder = null;
  keystoneDataAddressBytes = null;
}

function onKeystoneError(error: string) {
  signError.value = error || 'Keystone scan error';
  onKeystoneClose();
}

// ── Sign Data: Keystone wallet (CIP-8 over QR) ──
// Mirrors the popup path (DappSignData.vue). Without this branch a Keystone
// wallet fell through to signDataNormal(), which returns immediately on an
// empty spending password — the Sign button did nothing at all.
async function signDataKeystone() {
  return approval.run(async () => {
  const approvalCurrent = approval.capture();
  if (!approvalCurrent()) throw new StaleApprovalError();
  const signingRequest = currentRequest.value;
  if (!signingRequest || !loggedWallet.value) return;
  signError.value = '';

  try {
    await awaitFreshApproval(async () => (validateCip45Signing(signingRequest?.payload)), approvalCurrent);
    const { address, payload } = signingRequest.payload as { address: string; payload: string };

    // The dApp may hand us either bech32 or a hex-encoded address; the key
    // lookup below is keyed on the bech32 form.
    const addressBech32 = (address.startsWith('addr') || address.startsWith('stake'))
      ? address
      : Cardano.Address.fromBytes(HexBlob(address)).toBech32();

    const foundKey = keys.value.payment.find((k) => k.address === addressBech32)
      || keys.value.change.find((k) => k.address === addressBech32)
      || keys.value.stake.find((k) => k.address === addressBech32);

    if (!foundKey?.path) throw new Error(t('wallet.addressNotFound'));

    const xfp = loggedWallet.value.xfp ?? '';
    const xpubBech32 = loggedWallet.value.publicKey ?? '';
    if (!xpubBech32) throw new Error(t('wallet.xpubNotFound'));

    // m/1852'/1815'/account'/role/index
    const pathParts = foundKey.path.split('/');
    const role = parseInt(pathParts[4].replace(/'/g, ''), 10);
    const keyIndex = parseInt(pathParts[5].replace(/'/g, ''), 10);

    const { getPaymentKeyExternal, getPaymentKeyInternal, getStakeKey } = await awaitFreshApproval(async () => (import('@/chrome/serialization')), approvalCurrent);
    let derivedKey;
    if (role === 0) {
      derivedKey = getPaymentKeyExternal(xpubBech32, keyIndex);
    } else if (role === 1) {
      derivedKey = getPaymentKeyInternal(xpubBech32, keyIndex);
    } else if (role === 2) {
      derivedKey = getStakeKey(xpubBech32, keyIndex);
    } else {
      throw new Error(`Unknown derivation role: ${role}`);
    }

    const { ur, builder, addressBytes, requestId } = createKeystoneDataSignRequest(
      address, payload, xfp, derivedKey.hex(), foundKey.path
    );

    keystoneRequestId = requestId;
    keystoneDataBuilder = builder;
    keystoneDataAddressBytes = addressBytes;
    keystoneDataMode.value = true;
    keystoneType.value = ur.type;
    keystoneCbor.value = ur.cbor.toString('hex');
    keystoneSigningRequest = signingRequest;
    keystoneApprovalCurrent = approvalCurrent;
    showKeystoneDialog.value = true;
  } catch (e: unknown) {
    if (e instanceof StaleApprovalError) return;
    console.error('[DApp] Keystone sign data error:', e);
    signError.value = (e instanceof Error ? friendlyDappTxError(e) : '') || t('wallet.keystoneSigningFailed');
  }

  });
}

async function onKeystoneDataScan(ur: UR, signingRequest: RenderedRequest, approvalCurrent: () => boolean) {
  if (!approvalCurrent()) throw new StaleApprovalError();
  try {
    await awaitFreshApproval(async () => (validateCip45Signing(signingRequest?.payload)), approvalCurrent);
    if (!keystoneDataBuilder || !keystoneDataAddressBytes) {
      throw new Error('Missing builder or address bytes');
    }
    const signatureData = parseDataSignature(ur, keystoneDataBuilder, keystoneDataAddressBytes, keystoneRequestId);
    // parseDataSignature frees the builder internally — never reuse it.
    keystoneDataBuilder = null;
    keystoneDataAddressBytes = null;

    showKeystoneDialog.value = false;
    keystoneDataMode.value = false;
    await awaitFreshApproval(async () => (validateCip45Signing(signingRequest?.payload)), approvalCurrent);
    if (currentRequest.value !== signingRequest) return;
    approve({ signature: signatureData.signature, key: signatureData.key });
  } catch (e: unknown) {
    if (e instanceof StaleApprovalError) throw e;
    console.error('[DApp] Keystone sign data scan error:', e);
    signError.value = (e instanceof Error ? e.message : '') || t('wallet.keystoneQRScanError');
    showKeystoneDialog.value = false;
    keystoneDataMode.value = false;
  }
}

// ── Sign Data: Normal wallet (password) ──
async function signDataNormal() {
  return approval.run(async () => {
  const approvalCurrent = approval.capture();
  if (!approvalCurrent()) throw new StaleApprovalError();
  const signingRequest = currentRequest.value;
  // MPC (Google) wallets reach here with no spending password (session-cached key).
  if (!currentRequest.value) return;
  if (!isMpcWallet.value && !spendingPassword.value) return;
  signing.value = true;
  signError.value = '';

  try {
    await awaitFreshApproval(async () => (validateCip45Signing(signingRequest?.payload)), approvalCurrent);
    const { address, payload } = signingRequest.payload;
    const res = await awaitFreshApproval(async () => (Messaging.sendToBackgroundFromOptions({
      method: MessageTypes.SIGN_DATA,
      data: {
        cip45Authorization: signingRequest?.payload?.cip45Authorization,
        address,
        payload,
        password: spendingPassword.value,
        isUsb: true,
      },
    })), approvalCurrent) as { data: { key?: string; signature?: string; error?: string } };

    // The background resolves (does not reject) on failure, returning
    // { error }. Without this guard the error object was handed to the dApp as
    // the "signature", surfacing downstream as an opaque verify 401. Mirror the
    // popup path (DappSignData.vue) which only approves a real signature.
    if (res?.data?.error) throw new Error(res.data.error);
    if (!res?.data?.signature || !res?.data?.key) {
      throw new Error('Wallet returned an empty signature payload');
    }

    await awaitFreshApproval(async () => (validateCip45Signing(signingRequest?.payload)), approvalCurrent);

    if (currentRequest.value !== signingRequest) return;

    approve(res.data);
    spendingPassword.value = '';
  } catch (e: unknown) {
    if (e instanceof StaleApprovalError) return;
    console.error('[DApp] Sign data error:', e);
    signError.value = (e instanceof Error ? friendlyDappTxError(e) : '') || 'Signing failed';
  } finally {
    signing.value = false;
  }

  });
}

// ── Sign Data: PRF wallet (PassKey) ──
async function signDataPrf() {
  return approval.run(async () => {
  const approvalCurrent = approval.capture();
  if (!approvalCurrent()) throw new StaleApprovalError();
  const signingRequest = currentRequest.value;
  if (!currentRequest.value) return;
  signing.value = true;
  signError.value = '';

  try {
    await awaitFreshApproval(async () => (validateCip45Signing(signingRequest?.payload)), approvalCurrent);
    const popupUrl = chrome.runtime.getURL('index.html?mode=privateKey#/passkey-auth');
    window.open(popupUrl, 'PassKeyAuth', 'width=400,height=500,popup=1');

    const pkBytes = await awaitFreshApproval(async () => (new Promise<Uint8Array>((resolve, rejectPromise) => {
      const extensionOrigin = new URL(chrome.runtime.getURL('')).origin;
      const handler = (event: MessageEvent) => {
        if (event.origin !== extensionOrigin) return;
        if (event.data.type === 'PASSKEY_AUTH_RESULT') {
          window.removeEventListener('message', handler);
          const { success, privateKeyBytes: bytes, error } = event.data.payload;
          if (success && bytes) resolve(new Uint8Array(bytes));
          else rejectPromise(new Error(error || 'PassKey authentication failed'));
        }
      };
      window.addEventListener('message', handler);
      setTimeout(() => {
        window.removeEventListener('message', handler);
        rejectPromise(new Error('PassKey authentication timed out'));
      }, 60000);
    })), approvalCurrent);

    const { address, payload } = signingRequest.payload;
    const { buildSignatureAndCoseKey } = await awaitFreshApproval(async () => (import('@/shared/utils/converter')), approvalCurrent);
    const { Bip32PrivateKey } = await awaitFreshApproval(async () => (import('@cardano-sdk/crypto')), approvalCurrent);

    const rootKey = Bip32PrivateKey.fromBytes(pkBytes);

    // Resolve address to bech32
    let addressBech32: string;
    if (address.startsWith('addr') || address.startsWith('stake')) {
      addressBech32 = address;
    } else {
      addressBech32 = Cardano.Address.fromBytes(Buffer.from(address, 'hex')).toBech32();
    }

    // Find signing key
    const allKeys = [...keys.value.payment, ...keys.value.change, ...keys.value.stake];
    const foundKey = allKeys.find(k => k.address === addressBech32);
    if (!foundKey?.path) throw new Error('Address not found in wallet keys');

    const pathParts = foundKey.path.split('/');
    const role = parseInt(pathParts[4].replace(/'/g, ""), 10);
    const index = parseInt(pathParts[5].replace(/'/g, ""), 10);

    const accountKey = deriveSigningAccountKey(rootKey, resolveAccountIndex(loggedWallet.value), loggedWallet.value?.publicKey);
    const signingKey = accountKey.derive([role, index]).toRawKey();

    // Get address bytes for COSE_Key. Address.toBytes() returns a HexBlob
    // (hex STRING) — decode to real bytes, else the emurgo WASM coerces the
    // string per-character and embeds a garbage address (verify 401).
    const addressBytes = address.startsWith('addr') || address.startsWith('stake')
      ? Buffer.from(Cardano.Address.fromBech32(address).toBytes(), 'hex')
      : Buffer.from(address, 'hex');

    await awaitFreshApproval(async () => (validateCip45Signing(signingRequest?.payload)), approvalCurrent);
    const signatureData = buildSignatureAndCoseKey(addressBytes, payload, signingKey);
    await awaitFreshApproval(async () => (validateCip45Signing(signingRequest?.payload)), approvalCurrent);
    if (currentRequest.value !== signingRequest) return;
    approve(signatureData);
  } catch (e: unknown) {
    if (e instanceof StaleApprovalError) return;
    console.error('[DApp] PRF sign data error:', e);
    signError.value = (e instanceof Error ? friendlyDappTxError(e) : '') || 'PassKey signing failed';
  } finally {
    signing.value = false;
  }

  });
}

// ── Sign Data: Hardware wallet (Ledger in this page, Trezor via its handler) ──
async function signDataHw() {
  return approval.run(async () => {
  const approvalCurrent = approval.capture();
  if (!approvalCurrent()) throw new StaleApprovalError();
  const signingRequest = currentRequest.value;
  if (!currentRequest.value) return;
  signing.value = true;
  signError.value = '';

  // Either way the device is what the request is waiting on.
  const isTrezor = walletType.value === WalletType.Trezor;
  hardwareLoading.begin(
    isTrezor ? 'Trezor' : 'Ledger',
    (isTrezor ? t('wallet.confirmOnTrezor') : t('wallet.ledgerPleaseConfirmDevice')) as string,
  );

  try {
    await awaitFreshApproval(async () => (validateCip45Signing(signingRequest?.payload)), approvalCurrent);
    const { address, payload } = signingRequest.payload;

    // Trezor: route through the Trezor handler (WebUSB when isTrezorWebUsbEnabled
    // is on, else the SW bridge), exactly like the popup DappSignData view. The
    // background SIGN_DATA path signs with the root key and a spending password, so a
    // hardware wallet sent there fails with "Wrong password". Maps the Trezor
    // response's signatureData -> { signature, key }.
    if (walletType.value === WalletType.Trezor) {
      const data = { method: 'signData', address, payload, cip45Authorization: signingRequest?.payload?.cip45Authorization };
      const response = (featureFlagsStore.state.flags.isTrezorWebUsbEnabled
        ? await awaitFreshApproval(async () => (dispatchTrezor(data)), approvalCurrent)
        : await awaitFreshApproval(async () => (Messaging.sendToBackgroundFromOptions({
          method: MessageTypes.TREZOR,
          data,
        })), approvalCurrent)) as BackgroundResponse<{ success: boolean; signatureData?: { signatureHex: string; signingPublicKeyHex: string }; error?: string }>;

      if (!response.data.success || !response.data.signatureData) {
        throw new Error(response.data.error || t('wallet.trezorSigningFailed'));
      }
      await awaitFreshApproval(async () => (validateCip45Signing(signingRequest?.payload)), approvalCurrent);
      if (currentRequest.value !== signingRequest) return;
      approve({
        signature: response.data.signatureData.signatureHex,
        key: response.data.signatureData.signingPublicKeyHex,
      });
      return;
    }

    // Ledger: sign on the device from this page, as the popup's DappSignData does,
    // never through the background's password path (issue 1329). The account is the
    // one the key set's paths are at. WebUSB: this sheet offers no Bluetooth for data.
    if (!loggedWallet.value) return;
    const network = networks.resolveNetwork(loggedWallet.value.chain, loggedWallet.value.network);
    const signed = await awaitFreshApproval(async () => (ledgerUtils.signData(
      address,
      payload,
      network,
      accountIndexFromKeys(keys.value),
      true,
      ledgerUtils.createKnownAddressesFromKeys(keys.value, network),
    )), approvalCurrent);

    await awaitFreshApproval(async () => (validateCip45Signing(signingRequest?.payload)), approvalCurrent);

    if (currentRequest.value !== signingRequest) return;

    approve({ signature: signed.signatureHex, key: signed.signingPublicKeyHex });
  } catch (e: unknown) {
    if (e instanceof StaleApprovalError) return;
    if (!isTrezor) ledgerUtils.ledgerErrorHandling(e);
    console.error('[DApp] HW sign data error:', e);
    const fallback = (e instanceof Error ? friendlyDappTxError(e) : '')
      || t(isTrezor ? 'wallet.trezorSigningFailed' : 'wallet.ledgerSigningFailed');
    signError.value = isTrezor ? fallback : ledgerUtils.ledgerSignErrorText(e, fallback);
  } finally {
    signing.value = false;
    hardwareLoading.end();
  }

  });
}

// ── Midnight DApp Connector ────────────────────────────────────────────────
// `useDAppOverlay`'s reject(reason) only carries a plain string across the
// mini-gero port (background's sendToMiniGero rejects with
// `new Error(String(response.error))`), but the connector spec needs a
// structured {type, code, reason, message} shape so dapps can branch on
// `code` (Rejected vs PermissionRejected etc). JSON-encode it into that
// string; background.ts's handlers JSON.parse it back out.
function midnightError(code: string, reason: string): string {
  return JSON.stringify({ type: 'DAppConnectorAPIError', code, reason, message: reason });
}

// ── Solana (Wallet Standard connect and signMessage) ──────────────────────
// The worker owns the connection write and the account switch (as for `enable`); the panel
// only answers. A decline is a JSON-encoded Solana error (the port carries a string).
const solanaDeclined = () => encodeSolanaPanelError(SolanaDappErrorCode.UserRejected, 'User rejected the request.');
const isSolanaSignIn = computed(() => currentRequest.value?.method === 'solana_signIn');

// Ledger, Trezor and Keystone sign Solana prompts in this panel (Ledger over USB: Bluetooth
// pairing needs a window of its own here). The worker checks each signature against the
// account before the dApp gets anything (isSignedByWalletOnly, verifySolanaSignature).
const solanaHw = useSolanaHardwareSigner();
const solanaIsHardware = computed(() => isSolanaHardware(walletType.value));
watch(() => currentRequest.value?.requestId, () => {
  if (solanaHw.keystone.keystoneShow.value) solanaHw.keystone.cancelKeystone();
});

/** Runs a device signature for the open Solana prompt; a cancelled Keystone scan shows nothing. */
async function signSolanaOnDevice(sign: () => Promise<number[] | null>, failedKey: string): Promise<void> {
  return approval.run(async () => {
    const approvalCurrent = approval.capture();
    signing.value = true;
    signError.value = '';
    try {
      const answer = await sign();
      if (!answer || !approvalCurrent()) return;
      approve(answer);
    } catch (e: unknown) {
      if (e instanceof SolanaHardwareSignError && e.cancelled) return;
      debugLog('Solana device signing failed', e);
      signError.value = t(failedKey);
    } finally {
      signing.value = false;
    }
  });
}

/** Keystone signs the message's raw bytes; the worker verifies the signature. */
function signSolanaMessageHardware() {
  return signSolanaOnDevice(async () => {
    const bytes = solanaMessageBytes.value;
    if (!currentRequest.value || !bytes) return null;
    if (isSolanaSignIn.value && solanaMessage.value?.kind !== 'text') return null;
    return Array.from(await solanaHw.sign(bytes, 'message'));
  }, 'solana.hardware.signFailed');
}

/** The device signs the transaction's message; the panel puts the signature in the wallet's slot. */
function signSolanaTransactionHardware() {
  return signSolanaOnDevice(async () => {
    const bytes = solanaTxBytes.value;
    const address = loggedWallet.value?.publicKey;
    if (!currentRequest.value || !bytes || !address || !solanaTxCanSign.value) return null;
    const tx = decodeSolanaTransaction(bytes);
    const signerIndex = tx.message.staticKeys.indexOf(address);
    if (signerIndex < 0 || signerIndex >= tx.message.numRequiredSignatures) throw new Error('This account does not sign this transaction');
    const signature = await solanaHw.sign(tx.messageBytes, 'transaction');
    return Array.from(withSolanaSignature(bytes, tx, signerIndex, signature));
  }, 'solana.hardware.signFailed');
}

function approveSolanaConnect() {
  approve(connectApproval());
}

function rejectSolanaConnect() {
  approval.invalidate();
  reject(solanaDeclined());
}

/** The message as the worker will sign it: its text, or hex for bytes that are not text. */
const solanaMessageBytes = computed(() => {
  const bytes = bytesFromWire(currentRequest.value?.payload?.solanaMessage, SOLANA_SIGN_MESSAGE_MAX_BYTES);
  return bytes && !solanaSignMessageRefusal(bytes) ? bytes : null;
});
const solanaMessage = computed(() => (solanaMessageBytes.value ? describeSolanaMessage(solanaMessageBytes.value) : null));

function rejectSolanaSignMessage() {
  approval.invalidate();
  spendingPassword.value = '';
  signError.value = '';
  reject(solanaDeclined());
}

async function signSolanaMessageWith(credentials: { password?: string; prfSecret?: number[] }): Promise<void> {
  const approvalCurrent = approval.capture();
  if (!approvalCurrent()) throw new StaleApprovalError();
  const bytes = solanaMessageBytes.value;
  if (!currentRequest.value || !bytes) return;
  const res = await awaitFreshApproval(async () => (Messaging.sendToBackgroundFromOptions({
    method: MessageTypes.SIGN_SOLANA_MESSAGE,
    data: { message: Array.from(bytes), ...credentials },
  })), approvalCurrent) as { data?: { success: boolean; signature?: number[]; error?: string } };
  if (!res?.data?.success || !res.data.signature) throw new Error(res?.data?.error || 'Failed to sign the message');
  approve(res.data.signature);
}

async function signSolanaMessageNormal() {
  return approval.run(async () => {
    if (!spendingPassword.value) return;
    signing.value = true;
    signError.value = '';
    try {
      await signSolanaMessageWith({ password: spendingPassword.value });
      spendingPassword.value = '';
    } catch (e: unknown) {
      if (e instanceof StaleApprovalError) return;
      signError.value = (e instanceof Error ? friendlyDappTxError(e) : '') || t('solana.dapp.signingFailed');
    } finally {
      signing.value = false;
    }
  });
}

async function signSolanaMessagePrf() {
  return approval.run(async () => {
    signing.value = true;
    signError.value = '';
    try {
      // Raw PRF output, as the Solana send decrypts its phrase with it (walletBg.withSolanaKeypair).
      window.open(chrome.runtime.getURL('index.html?mode=rawPrf#/passkey-auth'), 'PassKeyAuth', 'width=400,height=500,popup=1');
      const prfBytes = await new Promise<Uint8Array>((resolve, rejectPromise) => {
        const extensionOrigin = new URL(chrome.runtime.getURL('')).origin;
        const handler = (event: MessageEvent) => {
          if (event.origin !== extensionOrigin || event.data?.type !== 'PASSKEY_AUTH_RESULT') return;
          window.removeEventListener('message', handler);
          const { success, prfOutput, error } = event.data.payload;
          if (success && prfOutput) resolve(new Uint8Array(prfOutput));
          else rejectPromise(new Error(error || 'PassKey authentication failed'));
        };
        window.addEventListener('message', handler);
        setTimeout(() => {
          window.removeEventListener('message', handler);
          rejectPromise(new Error('PassKey authentication timed out'));
        }, 60000);
      });
      try {
        await signSolanaMessageWith({ prfSecret: Array.from(prfBytes) });
      } finally {
        prfBytes.fill(0);
      }
    } catch (e: unknown) {
      if (e instanceof StaleApprovalError) return;
      signError.value = (e instanceof Error ? friendlyDappTxError(e) : '') || t('solana.dapp.signingFailed');
    } finally {
      signing.value = false;
    }
  });
}

// ── Solana dApp transaction (signTransaction / signAndSendTransaction) ──────────
// The preview is the worker's (payload.preview); the panel only shows it, asks for the password
// or PassKey, and has the worker sign the exact bytes (SIGN_SOLANA_TRANSACTION, which needs the
// allowance the worker granted for that message). A critical warning must be acknowledged.
const solanaTxPreview = computed(() => {
  if (currentRequest.value?.method !== 'solana_signTransaction') return null;
  const preview = currentRequest.value.payload?.preview as SolanaTxPreview | undefined;
  return preview && Array.isArray(preview.warnings) && Array.isArray(preview.tokenChanges) ? preview : null;
});
const solanaTxMode = computed(() => (currentRequest.value?.payload?.mode === 'signAndSend' ? 'signAndSend' : 'sign'));
const solanaTxBytes = computed(() => bytesFromWire(currentRequest.value?.payload?.transaction, SOLANA_MAX_TRANSACTION_BYTES));
const solanaTxWarnings = computed(() => (solanaTxPreview.value ? solanaWarningRows(solanaTxPreview.value) : []));
const solanaTxChanges = computed(() => (solanaTxPreview.value ? solanaChangeRows(solanaTxPreview.value) : []));
const solanaTxFee = computed(() => {
  const fee = solanaTxPreview.value?.feeLamports;
  return fee && /^\d+$/.test(fee) ? `${formatSol(fee)} SOL` : '';
});
const solanaTxPrograms = computed(() => (solanaTxPreview.value?.programs ?? [])
  .map((p) => p.name ?? t('solana.dapp.unknownProgramId', { id: shortSolanaId(p.address) }))
  .join(', '));
const solanaTxAcknowledged = ref(false);
watch(() => currentRequest.value?.requestId, () => { solanaTxAcknowledged.value = false; });
const solanaTxCanSign = computed(() => !!solanaTxPreview.value && !!solanaTxBytes.value
  && (!solanaTxPreview.value.requiresAcknowledgement || solanaTxAcknowledged.value));

function shortSolanaId(id: string): string {
  return id.length > 12 ? `${id.slice(0, 4)}…${id.slice(-4)}` : id;
}

function solanaMintUrl(mint: string): string {
  return solscanUrl('account', mint, loggedWallet.value?.network ?? '');
}

function rejectSolanaTransaction() {
  approval.invalidate();
  spendingPassword.value = '';
  signError.value = '';
  reject(solanaDeclined());
}

async function signSolanaTransactionWith(credentials: { password?: string; prfSecret?: number[] }): Promise<void> {
  const approvalCurrent = approval.capture();
  if (!approvalCurrent()) throw new StaleApprovalError();
  const bytes = solanaTxBytes.value;
  if (!currentRequest.value || !bytes || !solanaTxCanSign.value) return;
  const res = await awaitFreshApproval(async () => (Messaging.sendToBackgroundFromOptions({
    method: MessageTypes.SIGN_SOLANA_TRANSACTION,
    data: { transaction: Array.from(bytes), ...credentials },
  })), approvalCurrent) as { data?: { success: boolean; signedTransaction?: number[]; error?: string } };
  if (res?.data?.error === 'SOLANA_TX_EXPIRED') throw new Error(t('solana.dapp.txExpired'));
  if (!res?.data?.success || !res.data.signedTransaction) throw new Error(res?.data?.error || 'Failed to sign the transaction');
  approve(res.data.signedTransaction);
}

async function signSolanaTransactionNormal() {
  return approval.run(async () => {
    if (!spendingPassword.value) return;
    signing.value = true;
    signError.value = '';
    try {
      await signSolanaTransactionWith({ password: spendingPassword.value });
      spendingPassword.value = '';
    } catch (e: unknown) {
      if (e instanceof StaleApprovalError) return;
      signError.value = (e instanceof Error ? friendlyDappTxError(e) : '') || t('solana.dapp.txSigningFailed');
    } finally {
      signing.value = false;
    }
  });
}

async function signSolanaTransactionPrf() {
  return approval.run(async () => {
    signing.value = true;
    signError.value = '';
    try {
      const prfBytes = await readRawPrf();
      try {
        await signSolanaTransactionWith({ prfSecret: Array.from(prfBytes) });
      } finally {
        prfBytes.fill(0);
      }
    } catch (e: unknown) {
      if (e instanceof StaleApprovalError) return;
      signError.value = (e instanceof Error ? friendlyDappTxError(e) : '') || t('solana.dapp.txSigningFailed');
    } finally {
      signing.value = false;
    }
  });
}

/** Raw PRF output from the PassKey popup (the side panel cannot run WebAuthn itself). */
function readRawPrf(): Promise<Uint8Array> {
  window.open(chrome.runtime.getURL('index.html?mode=rawPrf#/passkey-auth'), 'PassKeyAuth', 'width=400,height=500,popup=1');
  return new Promise<Uint8Array>((resolve, rejectPromise) => {
    const extensionOrigin = new URL(chrome.runtime.getURL('')).origin;
    const handler = (event: MessageEvent) => {
      if (event.origin !== extensionOrigin || event.data?.type !== 'PASSKEY_AUTH_RESULT') return;
      window.removeEventListener('message', handler);
      const { success, prfOutput, error } = event.data.payload;
      if (success && prfOutput) resolve(new Uint8Array(prfOutput));
      else rejectPromise(new Error(error || 'PassKey authentication failed'));
    };
    window.addEventListener('message', handler);
    setTimeout(() => {
      window.removeEventListener('message', handler);
      rejectPromise(new Error('PassKey authentication timed out'));
    }, 60000);
  });
}

function approveMidnightConnect() {
  // Whitelisting the origin (WalletStore.addConnectedDapp) happens in
  // background.ts's MIDNIGHT_METHOD.connect handler once it reads the
  // approval — mirrors exactly how the CIP-30 `enable` mini-gero path is split
  // (background owns the whitelist write and any switch to the chosen account,
  // the panel only signals approve/reject).
  approve(connectApproval());
}

function rejectMidnightConnect() {
  approval.invalidate();
  reject(midnightError(MidnightErrorCode.Rejected, 'User declined the connection request'));
}

function rejectMidnightSignData() {
  approval.invalidate();
  spendingPassword.value = '';
  signError.value = '';
  reject(midnightError(MidnightErrorCode.Rejected, 'User declined the signing request'));
}

// Escape on the trust sheet is a deliberate, recoverable reject — but
// Midnight's reject wrappers pass a JSON-shaped DAppConnectorAPIError, not
// useDAppOverlay's default plain string, so route through those instead of
// calling reject() bare for those two methods.
function onEscapeReject() {
  approval.invalidate();
  if (midnightWritesPaused.value && MIDNIGHT_PAUSABLE_METHODS.has(currentRequest.value?.method ?? '')) {
    // Same answer as Close: the dapp learns why, not that the user declined.
    declineMidnightWhilePaused();
  } else if (currentRequest.value?.method === 'solana_connect') {
    rejectSolanaConnect();
  } else if (currentRequest.value?.method === 'solana_signMessage') {
    rejectSolanaSignMessage();
  } else if (currentRequest.value?.method === 'solana_signTransaction') {
    rejectSolanaTransaction();
  } else if (currentRequest.value?.method === 'solana_signIn') {
    rejectSolanaSignMessage();
  } else if (currentRequest.value?.method === 'midnight_connect') {
    rejectMidnightConnect();
  } else if (currentRequest.value?.method === 'midnight_signData') {
    rejectMidnightSignData();
  } else if (currentRequest.value?.method === 'midnight_makeTransfer') {
    rejectMidnightMakeTransfer();
  } else if (currentRequest.value?.method === 'midnight_balanceUnsealedTransaction') {
    rejectMidnightBalance();
  } else if (currentRequest.value?.method === 'midnight_makeIntent') {
    rejectMidnightIntent();
  } else if (currentRequest.value?.method === 'midnight_privateBalanceAccess') {
    rejectMidnightPrivateBalance();
  } else if (currentRequest.value?.method === 'midnight_provingServer') {
    cancelMidnightProving();
  } else {
    reject();
  }
}

async function signMidnightDataNormal() {
  return approval.run(async () => {
  const approvalCurrent = approval.capture();
  if (!approvalCurrent()) throw new StaleApprovalError();
  if (!currentRequest.value || !spendingPassword.value) return;
  signing.value = true;
  signError.value = '';

  try {
    const { data, options } = currentRequest.value.payload.data;
    const res = await awaitFreshApproval(async () => (Messaging.sendToBackgroundFromOptions({
      method: MessageTypes.SIGN_MIDNIGHT_CONNECTOR_DATA,
      data: { data, options, password: spendingPassword.value },
    })), approvalCurrent) as { data: { success: boolean; signature?: unknown; error?: string } };

    if (!res?.data?.success) throw new Error(res?.data?.error || 'Failed to sign data');
    approve(res.data.signature);
    spendingPassword.value = '';
  } catch (e: unknown) {
    if (e instanceof StaleApprovalError) return;
    console.error('[DApp] Midnight sign data error:', e);
    signError.value = (e instanceof Error ? friendlyDappTxError(e) : '') || 'Signing failed';
  } finally {
    signing.value = false;
  }

  });
}

async function signMidnightDataPrf() {
  return approval.run(async () => {
  const approvalCurrent = approval.capture();
  if (!approvalCurrent()) throw new StaleApprovalError();
  if (!currentRequest.value) return;
  signing.value = true;
  signError.value = '';

  try {
    // WebAuthn doesn't reliably work from inside the side panel's own
    // window — same cross-window popup workaround as signDataPrf() above,
    // but requesting RAW PRF output (mode=rawPrf) rather than a Cardano-
    // decrypted private key, since Midnight decrypts its mnemonic from the
    // raw PRF output directly (see walletBg.signMidnightConnectorData).
    const popupUrl = chrome.runtime.getURL('index.html?mode=rawPrf#/passkey-auth');
    window.open(popupUrl, 'PassKeyAuth', 'width=400,height=500,popup=1');

    const prfBytes = await awaitFreshApproval(async () => (new Promise<Uint8Array>((resolve, rejectPromise) => {
      const extensionOrigin = new URL(chrome.runtime.getURL('')).origin;
      const handler = (event: MessageEvent) => {
        if (event.origin !== extensionOrigin) return;
        if (event.data.type === 'PASSKEY_AUTH_RESULT') {
          window.removeEventListener('message', handler);
          const { success, prfOutput, error } = event.data.payload;
          if (success && prfOutput) resolve(new Uint8Array(prfOutput));
          else rejectPromise(new Error(error || 'PassKey authentication failed'));
        }
      };
      window.addEventListener('message', handler);
      setTimeout(() => {
        window.removeEventListener('message', handler);
        rejectPromise(new Error('PassKey authentication timed out'));
      }, 60000);
    })), approvalCurrent);

    const { data, options } = currentRequest.value.payload.data;
    const res = await awaitFreshApproval(async () => (Messaging.sendToBackgroundFromOptions({
      method: MessageTypes.SIGN_MIDNIGHT_CONNECTOR_DATA,
      data: { data, options, prfSecret: Array.from(prfBytes) },
    })), approvalCurrent) as { data: { success: boolean; signature?: unknown; error?: string } };

    if (!res?.data?.success) throw new Error(res?.data?.error || 'Failed to sign data');
    approve(res.data.signature);
  } catch (e: unknown) {
    if (e instanceof StaleApprovalError) return;
    console.error('[DApp] Midnight PRF sign data error:', e);
    signError.value = (e instanceof Error ? friendlyDappTxError(e) : '') || 'PassKey signing failed';
  } finally {
    signing.value = false;
  }

  });
}

// ── Midnight makeTransfer (DApp Connector) ─────────────────────────────────
// Build + DUST-balance + sign (but do NOT submit) the native-NIGHT unshielded
// transfer, then hand the serialized tx back to the dapp via approve({ tx }).
// The dapp submits it with submitTransaction, which proves + binds server-side.
// Reuses the exact dashboard-send path (buildAndSignUnshieldedTransfer) so the
// tx is built identically to a normal send. The mnemonic is decrypted only in
// the background; the panel passes credentials and never sees keys.
function rejectMidnightMakeTransfer() {
  approval.invalidate();
  spendingPassword.value = '';
  signError.value = '';
  reject(midnightDecline('this transfer', 'User declined the transfer request'));
}

// Why closing a prompt after a failed build is not a plain decline: see useConnectorBuildFailure.
const buildFailure = useConnectorBuildFailure(() => currentRequest.value?.requestId);

/** The answer to a declined build request: why the build failed, or a plain Rejected. */
function midnightDecline(subject: string, declined: string): string {
  const { code, reason } = buildFailure.decline(subject, declined);
  return midnightError(code, reason);
}

async function buildMidnightTransferTx(
  credentials: { password?: string; prfSecret?: Uint8Array },
  approvedProver: WalletProver,
): Promise<{ tx: string }> {
  const approvalCurrent = approval.capture();
  if (!approvalCurrent()) throw new StaleApprovalError();
  const wallet = loggedWallet.value;
  if (!wallet) throw new Error('No wallet logged in');
  const outputs = makeTransferOutputs.value.map((o) => ({
    address: o.recipient,
    amount: o.value, // already base units (decimal string) from the connector
    // The colour the dApp asked for. Hardcoding NIGHT here silently sent the
    // native token for a request that named a different one.
    token: outputToken(o),
  }));
  const { buildAndSignUnshieldedTransfer } = await awaitFreshApproval(async () => (import('@/services/midnight-tx.service')), approvalCurrent);
  // The service re-checks that this is still the prover in use, and that it
  // has consent, after authentication: the setting can change while a
  // PassKey prompt is open (PRIV-01 review).
  return buildFailure.record(() => buildAndSignUnshieldedTransfer(
    wallet.network,
    { fromAddress: wallet.baseAddress, outputs, ttlMs: Date.now() + 5 * 60_000 },
    credentials,
    approvedProver,
    approvalCurrent,
  ));
}

// The transfer is proved by the user's chosen prover (buildAndSignUnshieldedTransfer):
// in Gero Cloud mode its DUST fee is proven on this device. A remote prover
// (zkPaaS) receives
// the DUST-fee proof inputs, so it needs the same consent the wallet's own
// sends require. The consent dialog records it asynchronously, so the user
// approves the transfer again afterwards (a PassKey popup must open inside
// that click).
const transferConsentOpen = ref(false);
const transferProver = computed<WalletProver>(() =>
  walletProverFor(loggedWallet.value?.network ?? '', midnightStore.proofServer, 'unshielded', localProvingOffersHere()));
const transferProverLabel = computed(() => t(
  transferProver.value === 'device' ? 'midnight.proofServer.deviceLabel'
    : transferProver.value === 'helper' ? 'midnight.prover.name'
    : transferProver.value === 'local' ? 'midnight.proofServer.localLabel'
      : transferProver.value === 'zkpaas' ? 'midnight.proofServer.zkpaasLabel' : 'midnight.proofServer.remoteLabel',
));
/** True (and the consent dialog opens) when the chosen remote prover has no recorded consent yet. */
function transferNeedsProvingConsent(): boolean {
  const prover = transferProver.value;
  if (prover === 'local' || prover === 'device' || prover === 'helper'
    || hasMidnightProvingConsent(midnightStore.shieldedProvingConsent, prover)) return false;
  transferConsentOpen.value = true;
  return true;
}

async function signMidnightTransferNormal() {
  return approval.run(async () => {
  const approvalCurrent = approval.capture();
  if (!approvalCurrent()) throw new StaleApprovalError();
  if (midnightWritesPaused.value) return;
  if (!currentRequest.value || !spendingPassword.value) return;
  if (transferNeedsProvingConsent()) return;
  // The prover the user is approving this transfer for, fixed at the click.
  const approvedProver = transferProver.value;
  // Capture the request identity BEFORE the multi-second build round-trip. If
  // the request is settled meanwhile (Reject clicked, wallet switched → queue
  // advances), currentRequest becomes a DIFFERENT request — never deliver this
  // transfer's signed tx to it.
  const reqId = currentRequest.value.requestId;
  signing.value = true;
  signError.value = '';

  try {
    const { tx } = await awaitFreshApproval(async () => (buildMidnightTransferTx({ password: spendingPassword.value }, approvedProver)), approvalCurrent);
    if (currentRequest.value?.requestId !== reqId) return; // request superseded — drop
    approve({ tx });
    spendingPassword.value = '';
  } catch (e) {
    if (e instanceof StaleApprovalError) return;
    console.error('[DApp] Midnight makeTransfer error:', e);
    // A remote prover without consent (setting changed during authentication): ask for it.
    if ((e as Error)?.name === 'ProvingConsentRequiredError') transferConsentOpen.value = true;
    signError.value = (e as Error)?.message || 'Transfer failed';
  } finally {
    signing.value = false;
  }

  });
}

async function signMidnightTransferPrf() {
  return approval.run(async () => {
  const approvalCurrent = approval.capture();
  if (!approvalCurrent()) throw new StaleApprovalError();
  if (midnightWritesPaused.value) return;
  if (!currentRequest.value) return;
  if (transferNeedsProvingConsent()) return;
  // The prover the user is approving this transfer for, fixed at the click.
  const approvedProver = transferProver.value;
  // Capture identity before the PRF popup wait + build (up to ~60s) — see
  // signMidnightTransferNormal; don't deliver this tx to a superseded request.
  const reqId = currentRequest.value.requestId;
  signing.value = true;
  signError.value = '';

  try {
    // WebAuthn doesn't reliably work from inside the side panel's own window —
    // same cross-window popup workaround (mode=rawPrf) as signMidnightDataPrf.
    const popupUrl = chrome.runtime.getURL('index.html?mode=rawPrf#/passkey-auth');
    window.open(popupUrl, 'PassKeyAuth', 'width=400,height=500,popup=1');

    const prfBytes = await awaitFreshApproval(async () => (new Promise<Uint8Array>((resolve, rejectPromise) => {
      const extensionOrigin = new URL(chrome.runtime.getURL('')).origin;
      const handler = (event: MessageEvent) => {
        if (event.origin !== extensionOrigin) return;
        if (event.data.type === 'PASSKEY_AUTH_RESULT') {
          window.removeEventListener('message', handler);
          const { success, prfOutput, error } = event.data.payload;
          if (success && prfOutput) resolve(new Uint8Array(prfOutput));
          else rejectPromise(new Error(error || 'PassKey authentication failed'));
        }
      };
      window.addEventListener('message', handler);
      setTimeout(() => {
        window.removeEventListener('message', handler);
        rejectPromise(new Error('PassKey authentication timed out'));
      }, 60000);
    })), approvalCurrent);

    const { tx } = await awaitFreshApproval(async () => (buildMidnightTransferTx({ prfSecret: prfBytes }, approvedProver)), approvalCurrent);
    if (currentRequest.value?.requestId !== reqId) return; // request superseded — drop
    approve({ tx });
  } catch (e) {
    if (e instanceof StaleApprovalError) return;
    console.error('[DApp] Midnight PRF makeTransfer error:', e);
    // A remote prover without consent (setting changed during authentication): ask for it.
    if ((e as Error)?.name === 'ProvingConsentRequiredError') transferConsentOpen.value = true;
    signError.value = (e as Error)?.message || 'PassKey signing failed';
  } finally {
    signing.value = false;
  }

  });
}

// ── Midnight DApp Connector: balanceUnsealedTransaction ───────────────────
// The dapp built and proved the transaction; the wallet adds the funds listed
// in `balanceContributions`, pays the DUST fee, signs and seals it. The panel
// only passes credentials; keys and the tx bytes never leave the background.
const balanceContributions = computed<ConnectorContribution[]>(() => {
  const data = currentRequest.value?.payload?.data as { contributions?: ConnectorContribution[] } | undefined;
  return Array.isArray(data?.contributions) ? (data!.contributions as ConnectorContribution[]) : [];
});
// Whom the dapp's own transaction pays (outputs not to this wallet), so the
// approval shows where value goes and not only what the wallet adds.
const balancePayments = computed<ConnectorPayment[]>(() => {
  const data = currentRequest.value?.payload?.data as { payments?: ConnectorPayment[] } | undefined;
  return Array.isArray(data?.payments) ? (data!.payments as ConnectorPayment[]) : [];
});
// `balanceSealedTransaction` arrives through the same approval: the wallet completes
// another party's sealed transaction, so it also RECEIVES what that party offers.
const balanceIsSealed = computed(() => (currentRequest.value?.payload?.data as { sealed?: unknown } | undefined)?.sealed === true);
const balanceReceives = computed<ConnectorContribution[]>(() => {
  const data = currentRequest.value?.payload?.data as { receives?: ConnectorContribution[] } | undefined;
  return Array.isArray(data?.receives) ? (data!.receives as ConnectorContribution[]) : [];
});

/** A contribution rendered through the same colour-aware helpers as transfer outputs. */
function contributionAsOutput(c: ConnectorContribution): ConnectorDesiredOutput {
  return { kind: 'unshielded', type: c.token, value: c.amount, recipient: '' };
}
function contributionDisplay(c: ConnectorContribution): string {
  return outputAmountDisplay(contributionAsOutput(c));
}
function contributionTicker(c: ConnectorContribution): string {
  return outputTicker(contributionAsOutput(c));
}

function rejectMidnightBalance() {
  approval.invalidate();
  spendingPassword.value = '';
  signError.value = '';
  reject(midnightDecline('this transaction', 'User declined the balancing request'));
}

// ── Midnight network upgrade or update required (midnightWriteGate.ts) ──────
// While sends on the wallet's network are paused, or closed to this build until
// it updates (which takes precedence), makeTransfer,
// balanceUnsealedTransaction and makeIntent show the reason instead of
// Approve, and the dapp gets InternalError with the same sentence (on Close
// and on Escape): a server-side state, not a request the dapp got wrong.
const MIDNIGHT_PAUSABLE_METHODS: ReadonlySet<string> = new Set([
  'midnight_makeTransfer', 'midnight_balanceUnsealedTransaction', 'midnight_makeIntent',
]);
const midnightWriteBlock = useMidnightWriteBlock(() => (
  loggedWallet.value?.chain === Blockchain.MIDNIGHT ? loggedWallet.value?.network : ''
));
const midnightWritesPaused = computed(() => midnightWriteBlock.value !== null);
const midnightWritesPausedReason = computed(() => {
  const network = midnightNetworkDisplayName(loggedWallet.value?.network);
  if (midnightWriteBlock.value === 'readOnly') return t('midnight.readOnly.sendHeld', { network });
  return midnightWriteBlock.value === 'updateRequired'
    ? t('midnight.errors.updateRequired')
    : t('midnight.errors.networkUpgrading', { network });
});
function declineMidnightWhilePaused() {
  approval.invalidate();
  spendingPassword.value = '';
  signError.value = '';
  reject(midnightError(MidnightErrorCode.InternalError, midnightWritesPausedReason.value));
}

async function buildMidnightBalanceTx(
  credentials: { password?: string; prfSecret?: Uint8Array },
): Promise<{ tx: string }> {
  const approvalCurrent = approval.capture();
  if (!approvalCurrent()) throw new StaleApprovalError();
  const data = currentRequest.value?.payload?.data as { tx?: string; sealed?: unknown } | undefined;
  if (typeof data?.tx !== 'string' || !data.tx) throw new Error('No transaction to balance');
  const sealed = data.sealed === true;
  const { balanceConnectorTransaction } = await awaitFreshApproval(async () => (import('@/services/midnight-tx.service')), approvalCurrent);
  return buildFailure.record(() => balanceConnectorTransaction(loggedWallet.value?.network ?? '', data.tx, credentials, approvalCurrent, sealed));
}

async function signMidnightBalanceNormal() {
  return approval.run(async () => {
  const approvalCurrent = approval.capture();
  if (!approvalCurrent()) throw new StaleApprovalError();
  if (midnightWritesPaused.value) return;
  if (!currentRequest.value || !spendingPassword.value) return;
  // Capture the request identity BEFORE the multi-second balance round-trip
  // (see signMidnightTransferNormal): never deliver this tx to a superseded request.
  const reqId = currentRequest.value.requestId;
  signing.value = true;
  signError.value = '';
  try {
    const { tx } = await awaitFreshApproval(async () => (buildMidnightBalanceTx({ password: spendingPassword.value })), approvalCurrent);
    if (currentRequest.value?.requestId !== reqId) return;
    approve({ tx });
    spendingPassword.value = '';
  } catch (e) {
    if (e instanceof StaleApprovalError) return;
    console.error('[DApp] Midnight balanceUnsealedTransaction error:', e);
    signError.value = (e as Error)?.message || 'Balancing failed';
  } finally {
    signing.value = false;
  }

  });
}

async function signMidnightBalancePrf() {
  return approval.run(async () => {
  const approvalCurrent = approval.capture();
  if (!approvalCurrent()) throw new StaleApprovalError();
  if (midnightWritesPaused.value) return;
  if (!currentRequest.value) return;
  const reqId = currentRequest.value.requestId;
  signing.value = true;
  signError.value = '';
  try {
    // Same cross-window PassKey popup as signMidnightTransferPrf: WebAuthn
    // doesn't reliably work from inside the side panel's own window.
    const popupUrl = chrome.runtime.getURL('index.html?mode=rawPrf#/passkey-auth');
    window.open(popupUrl, 'PassKeyAuth', 'width=400,height=500,popup=1');
    const prfBytes = await awaitFreshApproval(async () => (new Promise<Uint8Array>((resolve, rejectPromise) => {
      const extensionOrigin = new URL(chrome.runtime.getURL('')).origin;
      const handler = (event: MessageEvent) => {
        if (event.origin !== extensionOrigin) return;
        if (event.data.type === 'PASSKEY_AUTH_RESULT') {
          window.removeEventListener('message', handler);
          const { success, prfOutput, error } = event.data.payload;
          if (success && prfOutput) resolve(new Uint8Array(prfOutput));
          else rejectPromise(new Error(error || 'PassKey authentication failed'));
        }
      };
      window.addEventListener('message', handler);
      setTimeout(() => {
        window.removeEventListener('message', handler);
        rejectPromise(new Error('PassKey authentication timed out'));
      }, 60000);
    })), approvalCurrent);
    const { tx } = await awaitFreshApproval(async () => (buildMidnightBalanceTx({ prfSecret: prfBytes })), approvalCurrent);
    if (currentRequest.value?.requestId !== reqId) return;
    approve({ tx });
  } catch (e) {
    if (e instanceof StaleApprovalError) return;
    console.error('[DApp] Midnight PRF balanceUnsealedTransaction error:', e);
    signError.value = (e as Error)?.message || 'PassKey signing failed';
  } finally {
    signing.value = false;
  }

  });
}

// ── Midnight DApp Connector: makeIntent ───────────────────────────────────
// A swap offer: the wallet gives `desiredInputs` and asks for
// `desiredOutputs`, sealed but left imbalanced for a counterparty. The
// background validated the request before prompting and validates it again
// when it builds; the panel only passes it back with the credential.
type IntentWant = ConnectorDesiredOutput & { toSelf?: boolean };
type IntentPayload = {
  desiredInputs?: Array<{ kind: string; type: string; value: string }>;
  desiredOutputs?: IntentWant[];
  options?: { intentId?: number | 'random'; payFees?: boolean };
  ttlMinutes?: number;
};
const intentPayload = computed<IntentPayload>(() => (currentRequest.value?.payload?.data as IntentPayload | undefined) ?? {});
// Inputs render through the same colour-aware helpers as transfer outputs.
const intentGives = computed<ConnectorDesiredOutput[]>(() => (
  Array.isArray(intentPayload.value.desiredInputs)
    ? intentPayload.value.desiredInputs.map((input) => ({ kind: input.kind, type: input.type, value: input.value, recipient: '' }))
    : []
));
// `toSelf` is undefined when the worker did not know the wallet's address yet
// (just after it restarted); decide it from this page's store, and when that
// is unknown too, warn (a wrongly shown warning is the safe side).
const intentWants = computed<IntentWant[]>(() => {
  const wants = Array.isArray(intentPayload.value.desiredOutputs) ? intentPayload.value.desiredOutputs : [];
  const own = (midnightStore.addresses?.unshielded ?? '').toLowerCase();
  return wants.map((want) => (typeof want.toSelf === 'boolean'
    ? want
    : { ...want, toSelf: !!own && want.recipient.toLowerCase() === own }));
});
const intentGivesNight = computed(() => intentGives.value.some((o) => !o.type || /^0+$/.test(o.type)));
const intentPaysFees = computed(() => intentPayload.value.options?.payFees === true);
// The worker sends CONNECTOR_INTENT_TTL_MS in minutes; 55 is its value, for a payload without it.
const intentTtlMinutes = computed(() => intentPayload.value.ttlMinutes ?? 55);
function rejectMidnightIntent() {
  approval.invalidate();
  spendingPassword.value = '';
  signError.value = '';
  reject(midnightDecline('this intent', 'User declined the intent request'));
}

async function buildMidnightIntentTx(
  credentials: { password?: string; prfSecret?: Uint8Array },
): Promise<{ tx: string }> {
  const approvalCurrent = approval.capture();
  if (!approvalCurrent()) throw new StaleApprovalError();
  const { desiredInputs, desiredOutputs, options } = intentPayload.value;
  const { buildConnectorIntent } = await awaitFreshApproval(async () => (import('@/services/midnight-tx.service')), approvalCurrent);
  return buildFailure.record(() => buildConnectorIntent(loggedWallet.value?.network ?? '', { desiredInputs, desiredOutputs, options }, credentials, approvalCurrent));
}

/** Shows the failure; the decline after it is decided by useConnectorBuildFailure. */
function showIntentError(e: unknown, fallback: string) {
  signError.value = (e as { buildFailure?: unknown })?.buildFailure === MidnightErrorCode.InsufficientFunds
    ? t('errors.insufficientBalance')
    : (e as Error)?.message || fallback;
}

async function signMidnightIntentNormal() {
  return approval.run(async () => {
  const approvalCurrent = approval.capture();
  if (!approvalCurrent()) throw new StaleApprovalError();
  if (midnightWritesPaused.value) return;
  if (!currentRequest.value || !spendingPassword.value) return;
  // Never deliver this tx to a superseded request (see signMidnightTransferNormal).
  const reqId = currentRequest.value.requestId;
  signing.value = true;
  signError.value = '';
  try {
    const { tx } = await awaitFreshApproval(async () => (buildMidnightIntentTx({ password: spendingPassword.value })), approvalCurrent);
    if (currentRequest.value?.requestId !== reqId) return;
    approve({ tx });
    spendingPassword.value = '';
  } catch (e) {
    if (e instanceof StaleApprovalError) return;
    console.error('[DApp] Midnight makeIntent error:', e);
    showIntentError(e, 'Building the intent failed');
  } finally {
    signing.value = false;
  }

  });
}

async function signMidnightIntentPrf() {
  return approval.run(async () => {
  const approvalCurrent = approval.capture();
  if (!approvalCurrent()) throw new StaleApprovalError();
  if (midnightWritesPaused.value) return;
  if (!currentRequest.value) return;
  const reqId = currentRequest.value.requestId;
  signing.value = true;
  signError.value = '';
  try {
    // Same cross-window PassKey popup as signMidnightBalancePrf.
    const popupUrl = chrome.runtime.getURL('index.html?mode=rawPrf#/passkey-auth');
    window.open(popupUrl, 'PassKeyAuth', 'width=400,height=500,popup=1');
    const prfBytes = await awaitFreshApproval(async () => (new Promise<Uint8Array>((resolve, rejectPromise) => {
      const extensionOrigin = new URL(chrome.runtime.getURL('')).origin;
      const handler = (event: MessageEvent) => {
        if (event.origin !== extensionOrigin) return;
        if (event.data.type === 'PASSKEY_AUTH_RESULT') {
          window.removeEventListener('message', handler);
          const { success, prfOutput, error } = event.data.payload;
          if (success && prfOutput) resolve(new Uint8Array(prfOutput));
          else rejectPromise(new Error(error || 'PassKey authentication failed'));
        }
      };
      window.addEventListener('message', handler);
      setTimeout(() => {
        window.removeEventListener('message', handler);
        rejectPromise(new Error('PassKey authentication timed out'));
      }, 60000);
    })), approvalCurrent);
    const { tx } = await awaitFreshApproval(async () => (buildMidnightIntentTx({ prfSecret: prfBytes })), approvalCurrent);
    if (currentRequest.value?.requestId !== reqId) return;
    approve({ tx });
  } catch (e) {
    if (e instanceof StaleApprovalError) return;
    console.error('[DApp] Midnight PRF makeIntent error:', e);
    showIntentError(e, 'PassKey signing failed');
  } finally {
    signing.value = false;
  }

  });
}

// ── Midnight DApp Connector: private balance access ───────────────────────
// The dapp asked for shielded balances before the private-note scan was
// done (background: midnightPrivateBalanceGate.ts). The panel starts the scan
// with the user's credentials (password / passkey) exactly like the
// dashboard's "Unlock private balances" button, then approves; the
// background answers the dapp's call itself once the store reports synced.
const privateSyncStatus = computed(() => midnightStore.privateSyncStatus);
const privateSyncPercentValue = computed(() => privateSyncPercent(midnightStore.privateSyncProgress));
// Set once this prompt's unlock has started the scan: the view switches to
// progress right away rather than waiting for the store's first `syncing`
// broadcast, and stays there until the scan reports, completes, or fails.
const privateScanStarted = ref(false);
const privateBalanceMode = computed<'syncing' | 'auth'>(() => (
  privateSyncStatus.value === 'syncing' || (privateScanStarted.value && privateSyncStatus.value !== 'error')
    ? 'syncing'
    : 'auth'
));

watch(() => currentRequest.value?.requestId, () => { privateScanStarted.value = false; });

watch([privateSyncStatus, () => currentRequest.value?.method], ([status, method]) => {
  // The scan finished while the prompt was open: nothing left to ask.
  if (method === 'midnight_privateBalanceAccess' && status === 'synced') approve({ started: true });
});

function rejectMidnightPrivateBalance() {
  approval.invalidate();
  spendingPassword.value = '';
  signError.value = '';
  privateScanStarted.value = false;
  reject(midnightError(MidnightErrorCode.Rejected, 'User declined to share private balances'));
}

function continueMidnightPrivateBalance() {
  approve({ started: true });
}

/** Cross-window PassKey popup (WebAuthn is unreliable inside the side panel's own window). */
function awaitRawPrfFromPopup(): Promise<Uint8Array> {
  const popupUrl = chrome.runtime.getURL('index.html?mode=rawPrf#/passkey-auth');
  window.open(popupUrl, 'PassKeyAuth', 'width=400,height=500,popup=1');
  return new Promise<Uint8Array>((resolve, rejectPromise) => {
    const extensionOrigin = new URL(chrome.runtime.getURL('')).origin;
    const handler = (event: MessageEvent) => {
      if (event.origin !== extensionOrigin) return;
      if (event.data.type === 'PASSKEY_AUTH_RESULT') {
        window.removeEventListener('message', handler);
        const { success, prfOutput, error } = event.data.payload;
        if (success && prfOutput) resolve(new Uint8Array(prfOutput));
        else rejectPromise(new Error(error || 'PassKey authentication failed'));
      }
    };
    window.addEventListener('message', handler);
    setTimeout(() => {
      window.removeEventListener('message', handler);
      rejectPromise(new Error('PassKey authentication timed out'));
    }, 60000);
  });
}

async function startPrivateSyncFromPanel(credentials: { password?: string; prfSecret?: Uint8Array }): Promise<void> {
  const approvalCurrent = approval.capture();
  if (!approvalCurrent()) throw new StaleApprovalError();
  const response = await awaitFreshApproval(async () => (Messaging.sendToBackgroundFromOptions({
    method: MessageTypes.START_MIDNIGHT_PRIVATE_SYNC,
    data: {
      password: credentials.password,
      prfSecret: credentials.prfSecret ? Array.from(credentials.prfSecret) : undefined,
    },
  })), approvalCurrent) as { data?: { success?: boolean; error?: string } };
  if (!response?.data?.success) throw new Error(response?.data?.error || 'Unable to unlock private token synchronization');
}

async function unlockMidnightPrivateBalanceNormal() {
  return approval.run(async () => {
  const approvalCurrent = approval.capture();
  if (!approvalCurrent()) throw new StaleApprovalError();
  if (!currentRequest.value || !spendingPassword.value) return;
  const reqId = currentRequest.value.requestId;
  signing.value = true;
  signError.value = '';
  try {
    await awaitFreshApproval(async () => (startPrivateSyncFromPanel({ password: spendingPassword.value })), approvalCurrent);
    if (currentRequest.value?.requestId !== reqId) return;
    // Stay open in the progress view (design: "Scanning… / Share when done");
    // the background already answers the dApp when the scan completes.
    privateScanStarted.value = true;
    spendingPassword.value = '';
  } catch (e) {
    if (e instanceof StaleApprovalError) return;
    console.error('[DApp] Midnight private balance unlock error:', e);
    signError.value = (e as Error)?.message || 'Unlock failed';
  } finally {
    signing.value = false;
  }

  });
}

async function unlockMidnightPrivateBalancePrf() {
  return approval.run(async () => {
  const approvalCurrent = approval.capture();
  if (!approvalCurrent()) throw new StaleApprovalError();
  if (!currentRequest.value) return;
  const reqId = currentRequest.value.requestId;
  signing.value = true;
  signError.value = '';
  try {
    const prfBytes = await awaitFreshApproval(async () => (awaitRawPrfFromPopup()), approvalCurrent);
    await awaitFreshApproval(async () => (startPrivateSyncFromPanel({ prfSecret: prfBytes })), approvalCurrent);
    if (currentRequest.value?.requestId !== reqId) return;
    privateScanStarted.value = true;
  } catch (e) {
    if (e instanceof StaleApprovalError) return;
    console.error('[DApp] Midnight PRF private balance unlock error:', e);
    signError.value = (e as Error)?.message || 'PassKey authentication failed';
  } finally {
    signing.value = false;
  }

  });
}

// ── Midnight DApp Connector: proof server needed ──────────────────────────
// A dapp proof found no proof server (background: midnightProvingPark.ts).
// Retry re-runs the parked proof with the payload the background kept;
// Cancel fails the dapp's call with the usual "could not generate the proof".
interface ProvingServerPayload {
  website?: string;
  url?: string;
  source?: 'default' | 'local' | 'zkpaas' | 'browser';
  detail?: string;
  attempt?: number;
}
const provingServerPayload = computed<ProvingServerPayload>(() => (currentRequest.value?.payload ?? {}) as ProvingServerPayload);
const provingServerBodyKey = computed(() => ({
  default: 'midnight.connector.provingServerBodyDefault',
  local: 'midnight.connector.provingServerBodyLocal',
  zkpaas: 'midnight.connector.provingServerBodyZkpaas',
  // The browser prover timed out or stopped: no URL to name, only what failed.
  browser: 'midnight.connector.provingServerBodyBrowser',
}[provingServerPayload.value.source ?? 'default']));

function retryMidnightProving() {
  approve({ action: 'retry' });
}

function cancelMidnightProving() {
  approval.invalidate();
  reject(midnightError(MidnightErrorCode.Rejected, 'User cancelled proving because no proof server was available'));
}

function openProofServerSettings() {
  window.open(chrome.runtime.getURL('index.html#/proof-server'), '_blank');
}

// ── WalletConnect: session proposal (pairing) ──────────────────────────────
// Mirrors WCSessionProposal.vue's popup fallback exactly (same fields, same
// approve/reject payload shape) so background's onSessionProposal handler
// doesn't need to know which surface answered it. Session *requests*
// (signing) don't need their own pane — they reuse the signTx/signData/
// btcSignPsbt/btcSignMessage panes above with origin metadata swapped in.
interface WcSessionProposalPayload {
  id: number;
  proposer?: { metadata?: { name?: string; url?: string; icons?: string[] } };
  requiredNamespaces?: Record<string, { chains?: string[] }>;
  optionalNamespaces?: Record<string, { chains?: string[] }>;
}
const wcProposal = computed(() =>
  currentRequest.value?.method === 'wcSessionProposal'
    ? (currentRequest.value.payload as WcSessionProposalPayload)
    : null
);
const wcPeerName = computed(() => wcProposal.value?.proposer?.metadata?.name || 'Unknown dApp');
const wcPeerUrl = computed(() => wcProposal.value?.proposer?.metadata?.url || '');
const wcRequestedChains = computed(() => {
  if (!wcProposal.value) return [];
  const chains: string[] = [];
  const ns = { ...wcProposal.value.requiredNamespaces, ...wcProposal.value.optionalNamespaces };
  for (const namespace of Object.values(ns)) {
    if (namespace?.chains) chains.push(...namespace.chains);
  }
  return [...new Set(chains)];
});
const wcRequestedChainNames = computed(() =>
  wcRequestedChains.value.map((c) => {
    const info = resolveGeroChain(c);
    return info ? `${info.chain} ${info.network}` : c;
  })
);
const wcHasUnsupportedChains = computed(() => wcRequestedChains.value.some((c) => !resolveGeroChain(c)));

function approveWcSession() {
  if (!wcProposal.value) return;
  approve({ approved: true, proposalId: wcProposal.value.id });
}
</script>

<style scoped lang="scss">
.dapp-overlay {
  display: flex;
  flex-direction: column;
  padding: 16px;
}

.queue-strip {
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 8px;
  padding: 6px 10px;
}

.queue-strip-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.queue-strip-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 2px 0;
}

.queue-strip-label {
  display: flex;
  gap: 4px;
  min-width: 0;
  white-space: nowrap;
}

.queue-strip-method,
.queue-strip-domain {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* The domain gives way first; the method keeps its width unless the row is
   narrower than the method alone. */
.queue-strip-method {
  flex: 0 1 auto;
}

.queue-strip-domain {
  flex: 1 1 0;
}

/* ── Enable / Connect ── */

.wallet-identity-strip {
  display: flex;
  align-items: center;
}

.embedded-site-strip {
  display: flex;
  align-items: flex-start;
  overflow-wrap: anywhere;
}

.network-badge {
  font-size: 9px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 6px;
  background: rgba(255, 167, 38, 0.12);
  color: var(--g-warning);
  border: 1px solid rgba(255, 167, 38, 0.3);
  text-transform: uppercase;
  letter-spacing: 0.3px;
}

.dapp-identity {
  display: flex;
  align-items: center;
  gap: 14px;
}

.favicon-wrapper {
  width: 48px;
  height: 48px;
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.1);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  overflow: hidden;
}

.favicon-img {
  width: 32px;
  height: 32px;
  object-fit: contain;
}

.dapp-domain-info {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

/* The subdomain is chrome; the registrable root is the identity. Both are always
   rendered, so nothing about the hostname is hidden from the user. */
.dapp-url {
  word-break: break-all;
  line-height: 1.3;
  font-size: 14.5px;
}
.dapp-sub { color: var(--g-text-3); }
.dapp-root { color: var(--g-text-1); font-weight: 600; }

/* Replaces the unconditional "confirm the URL" nag: it only appears when the
   hostname actually contains punycode or non-ASCII characters. */
.suspicious-host {
  display: flex;
  align-items: center;
  padding: var(--g-s-2) 10px;
  background: var(--g-warning-fill);
  border: 1px solid var(--g-warning-line);
  border-radius: var(--g-r-control);
  color: var(--g-warning);
}

.permissions-section {
  @include g-glass-tier(false);
  padding: var(--g-s-3);
  border: 1px solid var(--g-hairline-1);
  border-radius: var(--g-r-control);
}

.permission-row {
  display: flex;
  align-items: flex-start;
  gap: var(--g-s-2);
  line-height: 1.4;
}
.permission-row + .permission-row { margin-top: var(--g-s-2); }
.permission-check {
  color: var(--g-text-3);
  margin-top: 2px;
  flex-shrink: 0;
}

/* ── Sign ── */

.dapp-sign-tx {
  display: flex;
  flex-direction: column;
}

/* Decoded tx details panel */
.tx-details {
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 8px;
  overflow: hidden;
}

.tx-details-header {
  padding: 8px 12px;
  background: rgba(255, 255, 255, 0.02);
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
  letter-spacing: 0.5px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.risk-badge {
  display: inline-flex;
  align-items: center;
  font-size: 10px;
  font-weight: 600;
  padding: 2px 6px;
  border-radius: 10px;
  border: 1px solid;
  background: rgba(255, 255, 255, 0.02);
  text-transform: uppercase;
  letter-spacing: 0.3px;
}

.tx-internal-banner {
  padding: 6px 12px;
  background: rgba(148, 207, 168, 0.06);
  border-bottom: 1px solid rgba(148, 207, 168, 0.15);
  text-align: center;
  color: var(--g-success);
}

.tx-internal-banner .text-caption {
  color: var(--g-success) !important;
  font-weight: 500;
}

.tx-details-section {
  padding: 8px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.tx-details-divider {
  border-color: rgba(255, 255, 255, 0.06) !important;
}

.tx-output-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.tx-output-left {
  display: flex;
  align-items: center;
  min-width: 0;
  flex: 1;
}

.tx-output-addr {
  font-family: 'SFMono-Regular', Menlo, Consolas, monospace;
  font-size: 10px !important;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tx-output-right {
  display: flex;
  align-items: center;
  flex-shrink: 0;
}

.tx-asset-pill {
  font-size: 9px;
  padding: 1px 6px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--chain-primary) 15%, transparent);
  color: var(--chain-primary);
  font-weight: 600;
}

.tx-asset-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 11px;
  line-height: 1.3;
}

.tx-asset-line {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 4px;
  min-width: 0;
}

.tx-asset-qty {
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
  font-weight: 500;
  color: var(--g-text-1);
}

.tx-asset-name {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tx-summary-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.tx-summary-total {
  margin-top: 2px;
}

.tx-ttl-expired {
  color: var(--g-error) !important;
}

/* Centered countdown footer beneath the financial card. Monospaced so digit
   width stays constant as the timer ticks (no horizontal jitter). */
.tx-ttl-footer {
  display: flex;
  justify-content: center;
  align-items: baseline;
  gap: 6px;
  margin-top: 10px;
  font-size: 11px;
  color: var(--g-text-3);
  cursor: help;
}

.tx-ttl-footer-value {
  color: rgba(255, 255, 255, 0.85);
  font-weight: 600;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, "Cascadia Mono", "Roboto Mono", monospace;
  font-variant-numeric: tabular-nums;
}

.tx-expired-banner {
  display: flex;
  align-items: flex-start;
  padding: 12px 14px;
  margin: 12px 0;
  border-radius: 10px;
  background: var(--g-error-fill);
  border: 1px solid var(--g-error-line);
}

.tx-fiat-approx {
  text-align: right;
  font-size: 11.5px;
  color: var(--g-text-3);
  font-variant-numeric: tabular-nums;
  margin-top: -6px;
}

.tx-intents {
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 8px;
  padding: 8px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.tx-intents-header {
  letter-spacing: 0.5px;
}

.tx-intent-row {
  display: flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
}

.tx-intent-text {
  min-width: 0;
  overflow-wrap: break-word;
}

.tx-decode-failed-banner {
  display: flex;
  align-items: flex-start;
  padding: 12px 14px;
  border-radius: 10px;
  background: var(--g-error-fill);
  border: 1px solid var(--g-error-line);
}

.tx-expired-text {
  flex: 1;
  min-width: 0;
}

.tx-expired-title {
  color: var(--g-error);
  font-size: 13px;
  font-weight: 700;
  line-height: 1.3;
}

.tx-expired-body {
  color: var(--g-text-2);
  font-size: 11px;
  line-height: 1.45;
  margin-top: 2px;
}

.dapp-sign-data {
  display: flex;
  flex-direction: column;
}

.btc-scheme-tag {
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 6px;
  border: 1px solid var(--g-hairline-3);
  border-radius: var(--g-r-chip);
  color: var(--g-text-2);
  font-size: 11px;
  font-weight: 500;
}

/* Solana transaction preview: one row per balance change / fact; warnings as callouts. */
.solana-tx-row {
  display: flex;
  justify-content: space-between;
  gap: var(--g-s-3);
}

.solana-tx-warning {
  display: flex;
  align-items: flex-start;
  padding: var(--g-s-2) var(--g-s-3);
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-control);
}

.solana-tx-warning--critical {
  border-color: var(--g-error);
  background: var(--g-error-fill);
}

.sign-data-message {
  padding: 12px;
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 8px;
  max-height: 40vh;
  overflow-y: auto;
  width: 100%;
  white-space: pre-line;
}

.signing-address-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.signing-address-value {
  font-family: 'SFMono-Regular', Menlo, Consolas, monospace;
  font-size: 11px;
}

.decode-error {
  color: var(--g-error);
  font-weight: 600;
  margin: 0;
}

.password-input {
  width: 100%;
  margin-top: 8px;
}

.hw-notice {
  display: flex;
  flex-direction: column;
  align-items: center;
  background: color-mix(in srgb, var(--chain-primary) 8%, transparent);
  border-radius: 8px;
  width: 100%;
}

/* Ledger USB/BT picker sits under the connect notice, hairline-separated so it
   reads as a control rather than part of the instruction copy. */
.hw-transport-toggle {
  margin-top: var(--g-s-2);
  padding-top: var(--g-s-2);
  border-top: 1px solid var(--g-hairline-1);
  width: 100%;
}

/* The specimen's action row: Decline is deliberately the narrower column. The
   destructive-looking choice should never be the easiest one to hit by reflex,
   but it must stay a first-class control, not a link. */
.action-buttons {
  display: grid;
  grid-template-columns: 1fr 1.4fr;
  gap: 10px;
  width: 100%;
  margin-top: var(--g-s-4);
}
/* A pane with a single action (some hardware-wallet branches) spans the row. */
.action-buttons > *:only-child {
  grid-column: 1 / -1;
}
.action-buttons .v-btn {
  width: 100%;
  min-width: 0;
}
/* Longer labels (Spanish "Desbloquear y compartir") wrap inside the button
   instead of running into the one next to it. Doubled class to beat Vuetify's
   (0,3,0) size rule; :deep() because .v-btn__content is Vuetify's own markup
   (same recipe as MyGovernance's change row). */
.action-buttons .v-btn.v-btn {
  height: auto;
  min-height: 36px;
  white-space: normal;
}
.action-buttons :deep(.v-btn__content) {
  min-width: 0;
  white-space: normal;
  line-height: 1.25;
  text-align: center;
}
</style>
