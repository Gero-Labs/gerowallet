<template>
  <div class="d-flex flex-column">
    <!-- Midnight: same layout grammar as Cardano's portfolio page.
         Top hero row: portfolio chart (9-col, with metrics panel + chart) +
         recent transactions (3-col). Below: filter chip bar + token table
         showing NIGHT/DUST as line items. Dust registration dialog is opened
         from a header-action button so the Register CTA stays accessible. -->
    <template v-if="loggedWallet?.chain === Blockchain.MIDNIGHT">
      <!-- The Midnight notices above the balance, at most two by precedence
           (MidnightNoticeSlot.vue); renders nothing (and takes no space) otherwise. -->
      <MidnightNoticeSlot class="portfolio-upgrade-banner" @send-again="openDialog('SEND')" />
      <!-- While Midnight data is rebuilt (midnightRefresh.ts), the value containers
           show the last values the wallet knew, greyed (.g-stale); controls aren't. -->
      <v-row no-gutters class="hero-row" :class="{ 'g-stale': midnightRefreshing }">
        <v-col cols="12" xl="9" lg="9" md="8" class="pa-2 hero-chart-col">
          <MidnightPortfolioChart />
        </v-col>
        <!-- An empty wallet gets the FundingCard in the transactions slot (the header
             hides its quick actions then), and keeps it on small screens: Receive is
             the one action it has. -->
        <v-col v-if="isMidnightEmpty" cols="12" xl="3" lg="3" md="4" class="pa-2 hero-tx-col">
          <FundingCard @buy="openBuyDialog()" @receive="openReceiveDialog()" />
        </v-col>
        <v-col v-else xl="3" lg="3" md="4" class="pa-2 hidden-sm-and-down hero-tx-col">
          <MidnightTransactionsCard />
        </v-col>
      </v-row>

      <!-- DUST battery + Proof Server: two at-a-glance status widgets,
           50/50. DUST live-ticks via useMidnightDustLive; unregistered state
           opens the same DUST registration dialog as the header button. The
           proof-server widget shares its mode/health state with the full
           /proof-server page via useMidnightProofServer (never a separate
           copy - see that composable's header comment). -->
      <v-row no-gutters>
        <v-col cols="12" sm="6" class="pa-2" :class="{ 'g-stale': midnightRefreshing }">
          <MidnightDustGauge @register="dustRegistrationOpen = true" />
        </v-col>
        <v-col cols="12" sm="6" class="pa-2">
          <MidnightProofServerWidget />
        </v-col>
      </v-row>

      <!-- Holdings table: same glass-panel shell + chip bar pattern as Cardano. -->
      <v-row no-gutters>
        <v-col cols="12" class="pa-2">
          <v-card flat class="glass-panel holdings-table-card">
            <!-- Filter chip bar mirrors Cardano. Holdings is the only meaningful
                 view for Midnight today; Collectibles/Market/Watchlist are
                 surfaced as disabled-state chips so the layout stays uniform. -->
            <div class="filter-toolbar d-flex align-center px-3 py-1" style="gap: 6px;">
              <div class="filter-chip-bar d-flex align-center" style="gap: 4px;">
                <v-chip size="small" class="geroButton flex-shrink-0">
                  <v-icon size="x-small" class="mr-1" color="var(--g-on-grad)">mdi-wallet-outline</v-icon>
                  {{ $t('portfolio.holdings') }}
                </v-chip>
                <v-chip size="small" variant="outlined" disabled class="flex-shrink-0">
                  <v-icon size="x-small" class="mr-1">mdi-image-outline</v-icon>
                  {{ $t('assets.collectibles') }}
                </v-chip>
              </div>
              <v-spacer />
              <!-- Register-for-DUST lives in the DUST battery panel; the reset
                   icon is the only toolbar action here. -->
              <v-btn
                icon variant="text"
                size="small"
                class="flex-shrink-0 mr-1"
                :loading="resettingCache"
                :disabled="resettingCache"
                :title="$t('midnight.resetSyncCache')"
                @click="resetMidnightCache()"
              >
                <v-icon size="small">mdi-cached</v-icon>
              </v-btn>
            </div>

            <MidnightHoldingsTable :class="{ 'g-stale': midnightRefreshing }" />
          </v-card>
        </v-col>
      </v-row>

      <DustRegistrationDialog
        :is-open="dustRegistrationOpen"
        @close="closeDustRegistration()"
      />
    </template>

    <!-- Solana: Cardano's layout grammar, from Gero Sync (balance, SPL tokens, activity) and
         Nexus (token info, staking, NFTs); never the Cardano holdings table or empty-state checks,
         which read Cardano's account. Hero row: portfolio metrics beside SOL's price (9 cols) and
         recent transactions (3 cols); then staking; then the holdings card with its chip bar. -->
    <template v-else-if="isSolana">
      <v-row no-gutters class="hero-row">
        <v-col cols="12" xl="9" lg="9" md="8" class="pa-2 hero-chart-col">
          <SolanaPortfolioCard />
        </v-col>
        <!-- An empty wallet gets the FundingCard in the transactions slot (the header hides
             its quick actions then), and keeps it on small screens: Receive is its one action. -->
        <v-col v-if="isSolanaEmpty" cols="12" xl="3" lg="3" md="4" class="pa-2 hero-tx-col">
          <FundingCard @buy="openBuyDialog()" @receive="openReceiveDialog()" />
        </v-col>
        <v-col v-else xl="3" lg="3" md="4" class="pa-2 hidden-sm-and-down hero-tx-col">
          <SolanaTransactionsCard />
        </v-col>
      </v-row>

      <v-row no-gutters>
        <v-col cols="12" class="pa-2">
          <SolanaStakingCard />
        </v-col>
      </v-row>

      <v-row no-gutters>
        <v-col cols="12" class="pa-2">
          <v-card flat class="glass-panel holdings-table-card">
            <!-- The chip bar of Cardano's card: Holdings and Collectibles, the two views
                 Solana has (`?view=collectibles` opens the second, as on Cardano). -->
            <div class="filter-toolbar d-flex align-center px-3 py-1" style="gap: 6px;">
              <div class="filter-chip-bar d-flex align-center" style="gap: 4px;">
                <v-chip
                  v-for="chip in solanaChips"
                  :key="chip.value"
                  size="small"
                  :variant="solanaView === chip.value ? undefined : 'outlined'"
                  :class="['flex-shrink-0', { geroButton: solanaView === chip.value }]"
                  :data-test="`sol-chip-${chip.value}`"
                  @click="setActiveView(chip.value)"
                >
                  <v-icon size="x-small" class="mr-1" :color="solanaView === chip.value ? 'var(--g-accent)' : 'var(--g-text-2)'">{{ chip.icon }}</v-icon>
                  {{ chip.label }}
                  <span v-if="chip.count" class="ml-1 sol-chip-count g-num">({{ chip.count }})</span>
                </v-chip>
              </div>
            </div>

            <SolanaHoldingsTable v-if="solanaView === 'holdings'" />
            <SolanaCollectibles v-else embedded />
          </v-card>
        </v-col>
      </v-row>
    </template>

    <!-- Bitcoin: dedicated funded dashboard (balance card + price chart + ecosystem
         widget) — BTC has its own view, not the Cardano holdings table (which would
         also mis-handle its UTxO shape). Empty BTC wallets fall through to the shared
         empty hero below via isWalletEmpty. -->
    <template v-else-if="isBitcoin && !isWalletEmpty">
      <!-- No fixed-height hero cols here (the Cardano .hero-*-col clamp to 210px and the
           taller BTC price chart would overflow into the ecosystem row). Let the cards
           size to content; .hero-row's align-items:stretch keeps the two equal height. -->
      <v-row no-gutters class="hero-row btc-hero-row">
        <v-col cols="12" md="5" class="pa-2">
          <BitcoinBalanceCard />
        </v-col>
        <v-col cols="12" md="7" class="pa-2">
          <BitcoinPriceChart />
        </v-col>
      </v-row>
      <v-row no-gutters>
        <v-col cols="12" class="pa-2">
          <BitcoinEcosystemWidget />
        </v-col>
      </v-row>
    </template>

    <!-- Empty state for wallets with no tokens. Mainnet Cardano skips this
         page: it gets the market-first empty mode inside the main view below. -->
    <template v-else-if="isWalletEmpty && !isMainnetCardano">
      <v-row no-gutters>
        <v-col cols="12" class="pa-2">
          <EmptyStateHero
            :is-new-user="isNewUser"
            :show-tutorial="isNewUser"
            :should-backup="shouldBackup"
            @buy-crypto="openBuyDialog"
            @show-receive="openReceiveDialog"
            @open-learn="handleOpenLearn"
            @start-tutorial="handleStartTutorial"
            @backup-wallet="handleBackupWallet"
          />
        </v-col>
      </v-row>
    </template>

    <!-- Main unified portfolio + market view -->
    <template v-else>
      <!-- Funds left out because their own transaction contradicts what was reported (issue 1515).
           Rare, and worth a line above the page. Funds still being confirmed are in the balance and
           the table; the network status tooltip says so (ConfirmingFundsDot), and nothing here moves. -->
      <v-row v-if="walletStore.unconfirmedFunds?.count" no-gutters>
        <v-col cols="12" class="pa-2">
          <RefusedFundsNote />
        </v-col>
      </v-row>
      <!-- Empty mainnet wallet: market-first hero. The ADA price chart takes
           the portfolio chart's slot and the funding CTAs take the
           transactions slot; the live market below is the page content. -->
      <template v-if="isEmptyMainnet">
        <!-- Backup rides in the hero row as a card (not a banner), LEFT of
             the chart: chart at half width while the reminder is pending,
             full width after. -->
        <v-row no-gutters class="hero-row">
          <v-col v-if="shouldBackup" cols="12" xl="3" lg="3" md="4" class="pa-2 hero-tx-col">
            <BackupCard @backup="handleBackupWallet()" />
          </v-col>
          <v-col cols="12" :xl="shouldBackup ? 6 : 9" :lg="shouldBackup ? 6 : 9" :md="shouldBackup ? 4 : 8" class="pa-2 hero-chart-col">
            <AdaPriceHeroCard />
          </v-col>
          <!-- Unlike RecentTransactionsCard this stays visible on small
               screens: funding is the one action an empty wallet has. -->
          <v-col cols="12" xl="3" lg="3" md="4" class="pa-2 hero-tx-col">
            <FundingCard @buy="openBuyDialog()" @receive="openReceiveDialog()" />
          </v-col>
        </v-row>
        <!-- What funding unlocks: swap / staking / cashback / card / perps -->
        <v-row no-gutters>
          <v-col cols="12" class="pa-2">
            <PerkTeasers @swap="openSwapDialog()" @perps="openDialog('PERPETUALS')" />
          </v-col>
        </v-row>
      </template>

      <!-- Portfolio Chart (funded wallets) -->
      <v-row v-else no-gutters class="hero-row">
        <v-col cols="12" xl="9" lg="9" md="8" class="pa-2 hero-chart-col">
          <PortfolioChart
            :chart-data="computeChartData.adaData"
            :chart-data-usd="computeChartData.usdData"
            :chart-data-fiat="computeChartData.fiatData"
            :fiat-symbol="secondFiat.symbol"
            :ada-only-chart-data="adaOnlyChartData.adaData"
            :ada-only-chart-data-usd="adaOnlyChartData.usdData"
            :ada-only-chart-data-fiat="adaOnlyChartData.fiatData"
            :portfolio-value-ada="currentPortfolioValues.ada"
            :portfolio-value-usd="currentPortfolioValues.usd"
            :portfolio-value-fiat="currentPortfolioValues.usd * secondFiat.rate"
            :ada-only-value-ada="adaBalance"
            :ada-only-value-usd="adaBalance * nativePriceUsd"
            :ada-only-value-fiat="adaBalance * nativePriceUsd * secondFiat.rate"
            :loading="portfolioLoading"
            :progressive-loading="true"
            :ada-only="isCardanoNonMainnet"
            :first-loaded-currency="firstLoadedCurrency"
            :total-realized-pnl="isMainnetCardano ? (pnlSummary?.totalRealizedPnlAda ?? null) : null"
            :total-unrealized-pnl="isMainnetCardano ? (pnlSummary?.totalUnrealizedPnlAda ?? null) : null"
            :pnl-incomplete="isMainnetCardano && (pnlSummary?.tokens?.some(to => to.costBasisComplete === false) ?? false)"
            :pnl-loading="pnlShimmer"
            :history-pending="historyPending"
            @refresh="refreshPortfolioChart"
            @timeframe-change="handleChartTimeframeChange"
            @mode-change="handleChartModeChange"
          />
        </v-col>
        <!-- Recent Transactions compact card (replaces the old FeatureCarousel slot) -->
        <v-col xl="3" lg="3" md="4" class="pa-2 hidden-sm-and-down hero-tx-col">
          <RecentTransactionsCard />
        </v-col>
      </v-row>

      <!-- Gero's own pool and DRep, in one closable line to a wallet that has none or delegates
           elsewhere: the combined line when both apply, otherwise the one that does. It renders
           nothing and takes no room for everyone else, and sits under the top row so the balance
           and chart never move. -->
      <template v-if="!isEmptyMainnet">
        <RecommendedBothNudge browsable class="ma-2" />
        <RecommendedPoolNudge joint browsable class="ma-2" />
        <RecommendedDRepNudge joint class="ma-2" />
      </template>


      <!-- NFTs and offers still locked at a closed marketplace: listed above the collectibles
           with a way to get them back. Only on the Collectibles view, and only when there are any. -->
      <v-row v-if="activeView === 'collectibles' && legacyListingsCount > 0" no-gutters>
        <v-col cols="12" class="pa-2">
          <LegacyListingsCard @get-back="openLegacyRescue" @move-to-gero="openMoveToGero" />
        </v-col>
      </v-row>

      <!-- Filter Chip Bar + Table -->
      <v-row no-gutters>
        <v-col cols="12" class="pa-2">
          <v-card flat class="glass-panel holdings-table-card">
            <!-- Filter chips + search + filter menu — single row -->
            <div ref="chipToolbarRef" class="filter-toolbar d-flex align-center px-3" style="gap: 6px; padding-top: 6px; padding-bottom: 6px;">
              <!-- Category chips (scrollable, collapse to icons at small widths) -->
              <div class="filter-chip-bar d-flex align-center flex-shrink-0" style="gap: 4px; overflow-x: auto; min-width: 0;">
                <v-tooltip location="bottom" v-for="chip in filterChips" :key="chip.value"  :disabled="!compactChips">
                  <template v-slot:activator="{ props: activatorProps }">
                    <v-chip
                      size="small"
                      :variant="activeView !== chip.value ? 'outlined' : 'tonal'"
                      @click="setActiveView(chip.value)"
                      :class="['flex-shrink-0', { 'geroButton': activeView === chip.value }]"
                      style="cursor: pointer"
                      v-bind="activatorProps"

                    >
                      <v-icon v-if="chip.icon" size="x-small" :class="{ 'mr-1': !compactChips }" :color="activeView === chip.value ? 'var(--g-accent)' : 'var(--g-text-2)'">{{ chip.icon }}</v-icon>
                      <template v-if="!compactChips">{{ chip.label }}</template>
                      <span v-if="chip.value === 'watchlist' && watchlistCount > 0" class="ml-1" style="font-size: 11px; opacity: 0.7;">({{ watchlistCount }})</span>
                    </v-chip>
                  </template>
                  <span>{{ chip.label }}</span>
                </v-tooltip>
              </div>

              <!-- Visible search bar (primary) — sits left, right after the chips -->
              <v-text-field
                v-model="searchQuery"
                :placeholder="searchPlaceholder"
                prepend-inner-icon="mdi-magnify"
                density="compact"  variant="solo" rounded hide-details clearable
                bg-color="var(--g-hairline-1)"
                class="header-search"
              />

              <v-spacer />

              <!-- NFT view toggle (only in collectibles mode) -->
              <div v-if="activeView === 'collectibles'" class="d-flex align-center flex-shrink-0" style="gap: 2px;">
                <v-btn icon variant="text" size="x-small" :class="{ 'mode-active': nftViewMode === 'table' }" class="mode-btn" @click="nftViewMode = 'table'">
                  <v-icon size="small">mdi-table</v-icon>
                </v-btn>
                <v-btn icon variant="text" size="x-small" :class="{ 'mode-active': nftViewMode === 'gallery' }" class="mode-btn" @click="nftViewMode = 'gallery'">
                  <v-icon size="small">mdi-view-grid</v-icon>
                </v-btn>
              </div>

              <!-- Live indicator (the price feed of the token tables; the card views poll on their own) -->
              <v-tooltip location="bottom" v-if="isMainnetCardano && !isMarketCardView(activeView)"  content-class="custom-tooltip">
                <template v-slot:activator="{ props: activatorProps }">
                  <div class="live-indicator flex-shrink-0 d-flex align-center" v-bind="activatorProps" >
                    <span class="live-dot" :class="{ 'live-dot--active': marketWsConnected }"></span>
                    <span class="live-label" :class="{ 'live-label--active': marketWsConnected }">LIVE</span>
                  </div>
                </template>
                <span>{{ marketWsConnected ? $t('market.liveUpdates') : $t('market.connecting') }}</span>
              </v-tooltip>

              <!-- Unified filter menu (filters + columns). The Liquidity, Orders, Pools and Large trades
                   views are not token tables: none of its entries applies to them. -->
              <v-menu v-if="!isMarketCardView(activeView)" location="start"
                v-model="filterMenuOpen"


                :close-on-content-click="false"
                nudge-bottom="4"
                content-class="filter-panel-menu"
                eager
                transition="none"
              >
                <template v-slot:activator="{ props: activatorProps }">
                  <v-btn icon variant="text" size="small" v-bind="activatorProps"  class="flex-shrink-0 filter-menu-btn" :aria-label="$t('common.filter')">
                    <v-badge :model-value="(isMainnetCardano && !verifiedOnly) || !showSnekfun || !showSolada || (newListingsOnly && isMarketListView) || hasCustomColumns" dot color="primary" overlap>
                      <v-icon size="small">mdi-tune</v-icon>
                    </v-badge>
                  </v-btn>
                </template>
                <v-card flat class="liquid-glass-dialog">
                  <!-- Filters -->
                  <v-list density="compact" class="transparent pa-0">
                    <v-list-item v-if="activeView !== 'collectibles' && isMainnetCardano" @click="verifiedOnly = !verifiedOnly">
                      <div class="mr-2 g-list-action">
                        <v-icon size="small" :color="verifiedOnly ? 'primary' : ''">
                          {{ verifiedOnly ? 'mdi-checkbox-marked' : 'mdi-checkbox-blank-outline' }}
                        </v-icon>
                      </div>
                      <v-list-item-title style="font-size: 13px;">{{ $t('market.verifiedOnly') }}</v-list-item-title>
                    </v-list-item>
                    <!-- Graduated snek.fun tokens: show inline in the market list (like verified-only) -->
                    <v-list-item v-if="activeView !== 'collectibles'" @click="showSnekfun = !showSnekfun">
                      <div class="mr-2 g-list-action">
                        <v-icon size="small" :color="showSnekfun ? 'primary' : ''">
                          {{ showSnekfun ? 'mdi-checkbox-marked' : 'mdi-checkbox-blank-outline' }}
                        </v-icon>
                      </div>
                      <v-list-item-title style="font-size: 13px;">
                        <v-icon size="x-small" color="var(--g-snek-lime)" class="mr-1" :icon="LAUNCHPADS.snekfun.icon" />{{ $t(LAUNCHPADS.snekfun.labelKey) }}
                      </v-list-item-title>
                    </v-list-item>
                    <!-- Solada tokens (curve-stage and graduated): same contract as snek.fun -->
                    <v-list-item v-if="activeView !== 'collectibles'" @click="showSolada = !showSolada">
                      <div class="mr-2 g-list-action">
                        <v-icon size="small" :color="showSolada ? 'primary' : ''">
                          {{ showSolada ? 'mdi-checkbox-marked' : 'mdi-checkbox-blank-outline' }}
                        </v-icon>
                      </div>
                      <v-list-item-title style="font-size: 13px;">
                        <v-icon size="x-small" color="var(--g-info)" class="mr-1" :icon="LAUNCHPADS.solada.icon" />{{ $t(LAUNCHPADS.solada.labelKey) }}
                      </v-list-item-title>
                    </v-list-item>
                    <!-- New listings only (Market and Watchlist views) -->
                    <v-list-item v-if="isMarketListView" data-testid="new-listings-filter" @click="newListingsOnly = !newListingsOnly">
                      <div class="mr-2 g-list-action">
                        <v-icon size="small" :color="newListingsOnly ? 'primary' : ''">
                          {{ newListingsOnly ? 'mdi-checkbox-marked' : 'mdi-checkbox-blank-outline' }}
                        </v-icon>
                      </div>
                      <v-list-item-title style="font-size: 13px;">{{ $t('market.newListingsOnly') }}</v-list-item-title>
                    </v-list-item>

                    <!-- Column preferences -->
                    <v-divider class="my-1 mx-3" style="opacity: 0.15;" />
                    <v-list-subheader style="height: 28px; font-size: 11px;">{{ $t('market.columns') }}</v-list-subheader>
                    <v-list-item
                      v-for="col in columnOptions"
                      :key="col.key"
                      @click="toggleColumn(col.key)"
                      density="compact"
                    >
                      <div class="mr-2 g-list-action">
                        <v-icon size="small" :color="columnPrefs[col.key] ? 'primary' : ''">
                          {{ columnPrefs[col.key] ? 'mdi-checkbox-marked' : 'mdi-checkbox-blank-outline' }}
                        </v-icon>
                      </div>
                      <v-list-item-title style="font-size: 13px;">{{ col.label }}</v-list-item-title>
                    </v-list-item>
                    <v-divider class="my-1 mx-3" style="opacity: 0.15;" />
                    <v-list-item density="compact" @click="resetToDefaults">
                      <v-list-item-title style="font-size: 12px; color: var(--g-info);">
                        {{ $t('market.resetColumns') }}
                      </v-list-item-title>
                    </v-list-item>
                  </v-list>
                </v-card>
              </v-menu>
            </div>

            <!-- Market overview stat bar (market view only) -->
            <MarketStatBar
              v-if="activeView === 'market' && isMainnetCardano && marketStatTokens.length"
              :tokens="marketStatTokens"
              @token-click="openTokenByUnit"
            />

            <!-- Token table (holdings, market, watchlist) -->
            <MarketTokenTable
              v-if="activeView !== 'collectibles' && !isMarketCardView(activeView)"
              :tokens="displayedTokens"
              :show-holdings-columns="activeView === 'holdings'"
              :show-owned-badge="activeView !== 'holdings'"
              :loading="isMainnetCardano && marketLoading"
              :pnl-loading="pnlShimmer"
              @token-click="openToken"
              @dust-setup="cnightDialogOpen = true"
            />

            <!-- Market card views (Cardano mainnet, each only once its route answered). Until the
                 availability probe answers, a thin bar; an unavailable view falls back (script). -->
            <template v-else-if="isMarketCardView(activeView)">
              <MarketLiquidityView
                v-if="activeView === 'liquidity' && marketCardViewOffered('liquidity')"
                :search-term="debouncedSearchQuery"
              />
              <MarketOrdersView
                v-else-if="activeView === 'orders' && marketCardViewOffered('orders')"
                :search-term="debouncedSearchQuery"
                @token-click="openTokenByUnit"
              />
              <MarketPoolsView
                v-else-if="activeView === 'pools' && marketCardViewOffered('pools')"
                :search-term="debouncedSearchQuery"
                @token-click="openTokenByUnit"
              />
              <MarketLargeTradesView
                v-else-if="activeView === 'largeTrades' && marketCardViewOffered('largeTrades')"
                :search-term="debouncedSearchQuery"
                @token-click="openTokenByUnit"
              />
              <v-progress-linear v-else indeterminate color="primary" height="2" />
            </template>

            <!-- Collectibles: Table view (default) -->
            <NftCollectionTable
              v-else-if="nftViewMode === 'table'"
              :hide-scam="true"
              @collection-click="openNftCollection"
            />

            <!-- Collectibles: Gallery view -->
            <CollectiblesTab
              v-else
              :hide-scam="true"
              :search-term="debouncedSearchQuery"
              sort-by="quantity_desc"
            />

            <!-- Verified filter hid some holdings — surface a way back so a real
                 balance never silently disappears (issue 1003). -->
            <div
              v-if="activeView === 'holdings' && hiddenByFilterCount > 0"
              class="d-flex align-center px-3 py-1"
            >
              <span class="t-caption" style="color: var(--g-text-3);">
                {{ $t('market.hiddenByFilters', { count: hiddenByFilterCount }) }}
              </span>
              <v-btn variant="text" size="x-small" color="primary" class="ml-2" @click="verifiedOnly = false">
                {{ $t('common.showAll') }}
              </v-btn>
            </div>

            <!-- NFT Dialog (for table view clicks) -->
            <TokensDialog @close="closeNftCollection" :modalData="nftDialogData" />
          </v-card>
        </v-col>
      </v-row>

      <!-- Token Detail Panel (overlay) -->
      <div class="market-content">
        <TokenDetailPanel
          v-if="panelOpen && selectedToken"
          :token="selectedToken"
          resizable
          @close="panelOpen = false"
          @swap="openSwap"
          @dust-setup="cnightDialogOpen = true"
        />
      </div>

      <!-- Swap Dialog -->
      <SwapDialog :isOpen="swapDialogOpen" @close="swapDialogOpen = false; swapToken = null" :buy-token-unit="swapToken?.unit" />

      <!-- cNIGHT → DUST registration -->
      <CnightDustRegistrationDialog :isOpen="cnightDialogOpen" @close="closeDustRegistration()" />

      <!-- Get stuck marketplace items back. Hosted here, not in the card: a cancel that empties
           the list removes the card, and this dialog's "done" screen must outlive it. -->
      <LegacyCancelDialog :is-open="legacyRescueOpen" :refs="legacyRescueRefs" @close="legacyRescueOpen = false" />

      <!-- Move one stuck listing straight into a Gero listing. Hosted here for the same reason. -->
      <MoveToGeroDialog :is-open="moveToGeroOpen" :legacy-ref="moveToGeroRef" @close="moveToGeroOpen = false" />
    </template>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, toRefs, onMounted, onBeforeUnmount, getCurrentInstance } from 'vue';
import { tokenRowKey } from '@/shared/utils/tokenRowKey';
// Shared by displayedTokens and hiddenByFilterCount: both must agree on which rows the verified
// filter keeps, or the hidden count drifts from the table.
import { passesVerifiedFilter } from '@/shared/utils/holdingsVerifiedFilter';
import { useTranslation } from '@/shared/composables/useTranslation';
import { useQuickActionDialogs } from '@/shared/composables/useQuickActionDialogs';
import { useNarrowerThan } from '@/shared/composables/useNarrowerThan';
import { useMarketData, type MarketToken } from '@/modules/market/composables/useMarketData';
import { LAUNCHPADS } from '@/modules/market/utils/launchpads';
import { useWatchlist } from '@/modules/market/composables/useWatchlist';
import { useWalletPnl } from '@/modules/market/composables/useWalletPnl';
import { useColumnPreferences, type ColumnKey } from '@/modules/market/composables/useColumnPreferences';
import { useMarketTableData } from '@/modules/market/composables/useMarketTableData';
import { marketColumnAvailable } from '@/modules/market/utils/marketTableColumns';
import { usePortfolioData } from '@/shared/composables/usePortfolioData';
import { useCurrencyConverter } from '@/shared/composables/useCurrencyConverter';
import { useHoldingsValuation } from '@/shared/composables/useHoldingsValuation';
import { useLegacyListings } from '@/shared/composables/useLegacyListings';
import RecommendedBothNudge from '@/modules/staking/components/RecommendedBothNudge.vue';
import RecommendedPoolNudge from '@/modules/staking/components/RecommendedPoolNudge.vue';
import RecommendedDRepNudge from '@/modules/governance/components/dreps/RecommendedDRepNudge.vue';
import { useCollectibleCollections } from '@/shared/composables/useCollectibleCollections';
import { walletStore, hasLockedLovelace } from '@/stores/walletStore';
import RefusedFundsNote from '@/shared/components/RefusedFundsNote.vue';
import { isClickInsidePanel } from '@/shared/utils/outsideClick';
import { Blockchain, Network } from '@/models/types';
import { midnightStore } from '@/stores/midnightStore';
import { isMidnightWalletEmpty } from '@/shared/utils/midnightWalletEmpty';
import { isNewUser as checkNewUser } from '@/modules/dashboard/utils/emptyStateConfigs';

// Components
import PortfolioChart from '@/modules/dashboard/components/PortfolioChart.vue';
import RecentTransactionsCard from '@/modules/dashboard/components/RecentTransactionsCard.vue';
import EmptyStateHero from '@/modules/dashboard/components/EmptyStateHero.vue';
import BackupCard from '@/modules/portfolio/components/BackupCard.vue';
import AdaPriceHeroCard from '@/modules/portfolio/components/AdaPriceHeroCard.vue';
import FundingCard from '@/modules/portfolio/components/FundingCard.vue';
import PerkTeasers from '@/modules/portfolio/components/PerkTeasers.vue';
import LegacyListingsCard from '@/modules/portfolio/components/LegacyListingsCard.vue';
import LegacyCancelDialog from '@/modules/portfolio/components/LegacyCancelDialog.vue';
import MoveToGeroDialog from '@/modules/portfolio/components/MoveToGeroDialog.vue';
import MidnightPortfolioChart from '@/modules/dashboard/components/MidnightPortfolioChart.vue';
import MidnightTransactionsCard from '@/modules/dashboard/components/MidnightTransactionsCard.vue';
import MidnightDustGauge from '@/modules/dashboard/components/MidnightDustGauge.vue';
import MidnightProofServerWidget from '@/modules/dashboard/components/MidnightProofServerWidget.vue';
import MidnightHoldingsTable from '@/modules/dashboard/components/MidnightHoldingsTable.vue';
import MidnightNoticeSlot from '@/modules/dashboard/components/MidnightNoticeSlot.vue';
import { useMidnightRefresh } from '@/shared/composables/useMidnightRefresh';
import BitcoinBalanceCard from '@/modules/dashboard/components/BitcoinBalanceCard.vue';
import SolanaPortfolioCard from '@/modules/dashboard/components/SolanaPortfolioCard.vue';
import SolanaTransactionsCard from '@/modules/dashboard/components/SolanaTransactionsCard.vue';
import SolanaStakingCard from '@/modules/dashboard/components/SolanaStakingCard.vue';
import SolanaHoldingsTable from '@/modules/dashboard/components/SolanaHoldingsTable.vue';
import SolanaCollectibles from '@/modules/dashboard/components/SolanaCollectibles.vue';
import { isSolanaWalletEmpty } from '@/shared/utils/solanaWalletEmpty';
import { useSolanaTokenInfo } from '@/shared/composables/useSolanaTokenInfo';
import { useSolanaNfts } from '@/shared/composables/useSolanaNfts';
import BitcoinPriceChart from '@/modules/dashboard/components/BitcoinPriceChart.vue';
import BitcoinEcosystemWidget from '@/modules/dashboard/components/BitcoinEcosystemWidget.vue';
import DustRegistrationDialog from '@/modules/dashboard/dialogs/DustRegistrationDialog.vue';
import MarketTokenTable from '@/modules/market/components/MarketTokenTable.vue';
import MarketStatBar from '@/modules/market/components/MarketStatBar.vue';
import MarketOrdersView from '@/modules/market/components/views/MarketOrdersView.vue';
import MarketPoolsView from '@/modules/market/components/views/MarketPoolsView.vue';
import MarketLargeTradesView from '@/modules/market/components/views/MarketLargeTradesView.vue';
import MarketLiquidityView from '@/modules/market/components/views/MarketLiquidityView.vue';
import { useMarketViewAvailability } from '@/modules/market/composables/useMarketViewAvailability';
import {
  cardChipViews, isMarketCardView, shouldLeaveMarketCardView, type CardChipView, type MarketCardView,
} from '@/modules/market/utils/marketCardViews';
import TokenDetailPanel from '@/modules/market/components/TokenDetailPanel.vue';
import CollectiblesTab from '@/modules/assets/components/CollectiblesTab.vue';
import NftCollectionTable from '@/modules/market/components/NftCollectionTable.vue';
import TokensDialog from '@/modules/assets/dialogs/TokensDialog.vue';
import { nftMarketBrowsePolicy } from '@/shared/utils/nftMarketAvailability';
import SwapDialog from '@/modules/dashboard/dialogs/SwapDialog.vue';
import CnightDustRegistrationDialog from '@/modules/dashboard/dialogs/CnightDustRegistrationDialog.vue';
import snackbar from '@/plugins/snackbar';

const { t } = useTranslation();
const instance = getCurrentInstance();

// ── Composables ───────────────────────────────────────────────────────────────

const { openBuyDialog, openReceiveDialog, openSwapDialog, openDialog } = useQuickActionDialogs();
const {
  allTokens,
  snekTokens,
  soladaTokens,
  loading: marketLoading,
  wsConnected: marketWsConnected,
} = useMarketData();
const { isWatched, watchlistCount } = useWatchlist();
const { pnlSummary, pnlLoading, pnlPending, ensurePnl, getTokenPnl } = useWalletPnl();
const { secondFiat, loadExchangeRate } = useCurrencyConverter();
const { columns: columnPrefs, hasCustomColumns, toggleColumn, resetToDefaults } = useColumnPreferences();
const { rsiReady: marketRsiReady, flowsReady: marketFlowsReady } = useMarketTableData();

const columnOptions = computed<{ key: ColumnKey; label: string }[]>(() => {
  const opts: { key: ColumnKey; label: string }[] = [
    { key: 'change1h', label: t('market.change1h') },
    { key: 'change24h', label: t('market.change24h') },
    { key: 'change7d', label: t('market.change7d') },
    { key: 'change30d', label: t('market.change30d') },
    { key: 'rsi1h', label: t('market.rsi') },
    { key: 'sparkline', label: t('market.sparkline') },
    { key: 'volume24h', label: t('market.volume24h') },
    { key: 'organicShare24h', label: t('market.organicShare') },
    { key: 'volume7d', label: t('market.volume7d') },
    { key: 'netFlowAda24h', label: t('market.netFlow24h') },
    { key: 'txnCount24h', label: t('market.txnCount') },
    { key: 'makerCount24h', label: t('market.makerCount') },
    { key: 'totalSupply', label: t('market.totalSupply') },
    { key: 'mcap', label: t('market.marketCap') },
    { key: 'tvl', label: t('market.liquidity') },
    { key: 'allocation', label: t('common.allocation') },
  ];
  // Avg cost + P&L only apply to the holdings view (per-holding metrics).
  if (activeView.value === 'holdings') {
    opts.push(
      { key: 'avgCostBasis', label: t('market.avgCost') },
      { key: 'totalPnl', label: t('market.totalPnl') },
    );
  }
  // Market-only columns stay out of the holdings view, and an API-backed one is offered only
  // once its route has answered (MarketTokenTable applies the same rule).
  const ready = { rsiReady: marketRsiReady.value, flowsReady: marketFlowsReady.value };
  return opts.filter(opt => marketColumnAvailable(opt.key, activeView.value === 'holdings', ready));
});

// ── Store refs ────────────────────────────────────────────────────────────────

const { loggedWallet, transactions, account, bitcoinBalance } = toRefs(walletStore);
// The wallet's NFT collections, with the ones it has listed on Gero's market added back where the
// market is available: a listed NFT is locked at the contract, outside the store's own.
const collections = useCollectibleCollections();

// ── Portfolio Data ────────────────────────────────────────────────────────────

const {
  adaData: adaChartData,
  usdData: usdChartData,
  eurData: eurChartData,
  isLoading: portfolioLoading,
  historyPending,
  refreshPortfolioData,
  loadForTimeframe,
  firstLoadedCurrency,
} = usePortfolioData();

// ── UI State ──────────────────────────────────────────────────────────────────

const isBitcoin = computed(() => loggedWallet.value?.chain === Blockchain.BITCOIN);
const isSolana = computed(() => loggedWallet.value?.chain === Blockchain.SOLANA);
const isMainnetCardano = computed(() =>
  loggedWallet.value?.chain === Blockchain.CARDANO && loggedWallet.value?.network === Network.MAINNET
);
// A P&L already shown (the last-known one while a fresh one loads) stays; only an empty one shimmers.
const pnlShimmer = computed(() => isMainnetCardano.value && ((pnlLoading.value && !pnlSummary.value) || pnlPending.value));

// ── cNIGHT → DUST registration (Path B) ──────────────────────────────────────
// The inline DUST line under the NIGHT holdings row (and the token drawer) is
// the entry point now; the standalone banner was removed. Opened via the
// table/drawer `dust-setup` events.
const cnightDialogOpen = ref(false);

// Non-mainnet Cardano (preprod/preview): render an ADA-only portfolio + chart.
// Testnet tokens have no market price, so fiat valuation and the token
// portfolio don't apply — the hero chart is locked to ADA.
const isCardanoNonMainnet = computed(() =>
  loggedWallet.value?.chain === Blockchain.CARDANO && loggedWallet.value?.network !== Network.MAINNET
);

// Liquidity, Orders, Pools and Large trades: the card's market views that are not token tables.
// Each is offered only on Cardano mainnet and once its route answered (useMarketViewAvailability:
// the routes may not be deployed, and then the view stays hidden). Liquidity also needs at least
// one position worth listing (LIQUIDITY_DUST_MIN_ADA); its positions are never added to the total.
type ViewMode = 'holdings' | 'collectibles' | 'market' | 'watchlist' | 'snekfun' | MarketCardView;
const activeView = ref<ViewMode>('holdings');

const marketViewAvailability = useMarketViewAvailability();

function marketCardViewOffered(view: MarketCardView): boolean {
  return isMainnetCardano.value && marketViewAvailability[view].value;
}

// Stuck items at a closed marketplace (NFT rescue): the card on the Collectibles view lists them
// and hands the picked refs here; the dialog gets them back. The lookup itself is gated on the
// isNftMarketEnabled flag and a Cardano mainnet wallet, so elsewhere the count stays 0.
const { count: legacyListingsCount } = useLegacyListings();
const legacyRescueOpen = ref(false);
const legacyRescueRefs = ref<string[]>([]);

function openLegacyRescue(refs: string[]) {
  legacyRescueRefs.value = refs;
  legacyRescueOpen.value = true;
}

// Moving one stuck listing into a Gero listing (the card offers it only where the market is live).
const moveToGeroOpen = ref(false);
const moveToGeroRef = ref('');

function openMoveToGero(ref: string) {
  moveToGeroRef.value = ref;
  moveToGeroOpen.value = true;
}

// DUST registration dialog state — only relevant when chain === Midnight.
const dustRegistrationOpen = ref(false);
// Midnight data is being rebuilt: the value containers show the last values the wallet knew, greyed.
const { refreshing: midnightRefreshing } = useMidnightRefresh();
const isMidnightEmpty = computed(() => isMidnightWalletEmpty(midnightStore.balances, midnightStore.utxos));

// Solana's card: Holdings or Collectibles, kept in the page's own view (and `?view=`); any other
// view a link names reads as Holdings, the views Cardano's market offers have no Solana data.
const isSolanaEmpty = computed(() => isSolanaWalletEmpty(walletStore.solana));
const solanaView = computed<'holdings' | 'collectibles'>(() => (activeView.value === 'collectibles' ? 'collectibles' : 'holdings'));
const { holdings: solanaHoldings } = useSolanaTokenInfo();
const { count: solanaNftCount } = useSolanaNfts();
const solanaChips = computed(() => [
  { value: 'holdings' as const, label: t('portfolio.holdings'), icon: 'mdi-wallet-outline', count: solanaHoldings.value.length + 1 },
  { value: 'collectibles' as const, label: t('assets.collectibles'), icon: 'mdi-image-outline', count: solanaNftCount.value },
]);

// Midnight "reset sync cache" recovery action state. Forces a full re-sync from
// block 0 in BG (clears WS cursor + store snapshot + persisted SDK wallet-state
// blobs), so a stuck/stale local view can be recovered without reinstalling.
const resettingCache = ref(false);

async function resetMidnightCache() {
  if (resettingCache.value) return;
  resettingCache.value = true;
  try {
    const { Messaging } = await import('@/chrome/messaging');
    const { MessageTypes } = await import('@/models/MessageTypes');
    const response = await Messaging.sendToBackgroundFromOptions({
      method: MessageTypes.RESYNC_MIDNIGHT,
      data: {},
    }) as { data?: { success?: boolean; error?: string } };
    if (response?.data?.success) {
      snackbar.fireSuccess(t('midnight.resetSyncCacheDone'));
    } else {
      snackbar.setError(response?.data?.error || t('midnight.resetSyncCacheFailed'));
    }
  } catch (error) {
    snackbar.setError(error instanceof Error ? error.message : t('midnight.resetSyncCacheFailed'));
  } finally {
    resettingCache.value = false;
  }
}

// Compact chip mode: collapse labels to icons ONLY when the toolbar is genuinely
// narrow. It measures the toolbar against a fixed threshold, never the chip bar
// itself: the chip bar shrinks when compact, so it could never re-expand.
const chipToolbarRef = ref<HTMLElement | null>(null);
const compactChips = useNarrowerThan(chipToolbarRef, 560); // px: full labels at/above this width

// Set when the user actively picks a chip; the empty-wallet Market default
// (watcher near the deep-link handlers) never overrides an explicit choice.
let viewTouched = false;

function setActiveView(view: ViewMode) {
  viewTouched = true;
  activeView.value = view;
  // Sync to URL for shareable links and back/forward navigation
  const router = instance?.proxy?.$router;
  const currentView = instance?.proxy?.$route?.query?.['view'];
  if (router && currentView !== view) {
    router.replace({ query: { view } }).catch(() => {});
  }
}

const searchQuery = ref('');
const filterMenuOpen = ref(false);
const verifiedOnly = ref(true);
// The verified filter only means anything on Cardano mainnet — off-mainnet
// chains (preprod, etc.) have no token registry to verify against, so
// gating on isMainnetCardano stops the filter from silently hiding real
// holdings there (issue 1003).
const verifiedFilterActive = computed(() => verifiedOnly.value && isMainnetCardano.value);
// Graduated snek.fun tokens shown inline in the market list (toggle, default on)
const showSnekfun = ref(true);
// Same for Solada; independent of the snek.fun toggle.
const showSolada = ref(true);
// Market and Watchlist views only: keep just the tokens the feed marks as new listings (default off).
const newListingsOnly = ref(false);
const isMarketListView = computed(() => activeView.value === 'market' || activeView.value === 'watchlist');
const nftViewMode = ref<'table' | 'gallery'>('table');
type NftCollection = NonNullable<InstanceType<typeof TokensDialog>['$props']['modalData']>;
const nftDialogData = ref<NftCollection | null>(null);
const selectedToken = ref<MarketToken | null>(null);
const panelOpen = ref(false);
const swapDialogOpen = ref(false);
const swapToken = ref<MarketToken | null>(null);
const currentTimestamp = ref(Date.now());

// ── Debounced search ──────────────────────────────────────────────────────────

let searchDebounce: ReturnType<typeof setTimeout> | null = null;
const debouncedSearchQuery = ref('');
watch(searchQuery, (val) => {
  if (searchDebounce) clearTimeout(searchDebounce);
  searchDebounce = setTimeout(() => { debouncedSearchQuery.value = val || ''; }, 300);
});

// ── Computed: Empty state & staking ───────────────────────────────────────────

const isWalletEmpty = computed(() => {
  // Bitcoin balance lives in walletStore.bitcoinBalance (derived from UTxOs), NOT in
  // account.controlled_amount — so the Cardano-shaped check always reads "empty" for a
  // funded BTC wallet. Gate BTC on its own balance instead.
  if (loggedWallet.value?.chain === Blockchain.BITCOIN) {
    return !(bitcoinBalance.value && BigInt(bitcoinBalance.value.total ?? 0) > 0n);
  }
  // controlled_amount is the SPENDABLE figure — the CIP-113 locked share and the deposits of
  // the wallet's own Gero listings are subtracted from it in the store — so a wallet holding
  // nothing but programmable UTxOs or listings reads exactly '0' here and would get the
  // "no funds" hero over a funded portfolio.
  if (hasLockedLovelace()) return false;
  return !account.value || account.value?.controlled_amount === '0';
});

// Market-first empty state (mainnet Cardano only). isEmptyMainnet drives the
// hero swap and matches isWalletEmpty's semantics (a not-yet-synced account
// also renders the empty hero, exactly like the old EmptyStateHero branch).
const isEmptyMainnet = computed(() => isWalletEmpty.value && isMainnetCardano.value);

const isNewUser = computed(() => checkNewUser(transactions.value, account.value));
const shouldBackup = computed(() => {
  const config = walletStore.config;
  return config && 'backup' in config && !config.backup;
});

// ── Computed: Portfolio values (ported from Dashboard.vue) ────────────────────

// Valuation (holdings rows, totals, native price, ADA balance) is shared with
// mini-Gero via useHoldingsValuation — the sidepanel MUST show the same
// numbers as this page, so both consume one implementation.
const {
  holdings: valuationHoldings,
  totals: currentPortfolioValues,
  nativePriceUsd,
  adaBalance,
} = useHoldingsValuation();


// Build ADA-only chart data from transaction history (works for all networks)
const adaOnlyChartData = computed(() => {
  const empty = { adaData: [] as number[][], usdData: [] as number[][], fiatData: [] as number[][] };
  if (!transactions.value || transactions.value.length === 0) {
    // No synced tx history yet (common right after funding a preprod wallet):
    // seed a flat line at the current balance so the ADA value + chart still
    // render instead of collapsing to the "no-data" empty state. Scoped to
    // non-mainnet Cardano only: elsewhere an empty tx list must stay an
    // honest "no data" state so a real sync stall isn't masked.
    const bal = adaBalance.value;
    if (isCardanoNonMainnet.value && bal > 0) {
      const now = currentTimestamp.value;
      const flat: number[][] = [[now - 30 * 24 * 60 * 60 * 1000, bal], [now, bal]];
      const usd = flat.map(([t, v]) => [t, v * nativePriceUsd.value]);
      return { adaData: flat, usdData: usd, fiatData: usd.map(([t, v]) => [t, v * secondFiat.value.rate]) };
    }
    return empty;
  }

  const graphData: number[][] = [];
  const usdData: number[][] = [];
  const fiatData: number[][] = [];
  const sortedTransactions = [...transactions.value].sort((a: { tx_timestamp: number }, b: { tx_timestamp: number }) => a.tx_timestamp - b.tx_timestamp);
  const now = currentTimestamp.value;
  const oneYearAgo = now - 365 * 24 * 60 * 60 * 1000;
  const firstTxTimestamp = sortedTransactions[0].tx_timestamp * 1000;
  graphData.push([oneYearAgo, 0]);
  usdData.push([oneYearAgo, 0]);
  fiatData.push([oneYearAgo, 0]);
  if (firstTxTimestamp > oneYearAgo) {
    const weekInMs = 7 * 24 * 60 * 60 * 1000;
    let currentTime = oneYearAgo + weekInMs;
    while (currentTime < firstTxTimestamp) {
      graphData.push([currentTime, 0]);
      usdData.push([currentTime, 0]);
      fiatData.push([currentTime, 0]);
      currentTime += weekInMs;
    }
    graphData.push([firstTxTimestamp - 1000, 0]);
    usdData.push([firstTxTimestamp - 1000, 0]);
    fiatData.push([firstTxTimestamp - 1000, 0]);
  }
  let currentBalance = 0;
  sortedTransactions.forEach((tx: { ada: number; tx_timestamp: number }) => {
    currentBalance += tx.ada;
    const balanceInAda = currentBalance / 1000000;
    const timestamp = tx.tx_timestamp * 1000;
    graphData.push([timestamp, balanceInAda]);
    const balanceInUsd = balanceInAda * nativePriceUsd.value;
    usdData.push([timestamp, balanceInUsd]);
    fiatData.push([timestamp, balanceInUsd * secondFiat.value.rate]);
  });
  const lastTxTimestamp = sortedTransactions[sortedTransactions.length - 1].tx_timestamp * 1000;
  const lastBalance = currentBalance / 1000000;
  if (now - lastTxTimestamp > 7 * 24 * 60 * 60 * 1000) {
    const weekInMs = 7 * 24 * 60 * 60 * 1000;
    let currentTime = lastTxTimestamp + weekInMs;
    while (currentTime < now) {
      graphData.push([currentTime, lastBalance]);
      const balanceUsd = lastBalance * nativePriceUsd.value;
      usdData.push([currentTime, balanceUsd]);
      fiatData.push([currentTime, balanceUsd * secondFiat.value.rate]);
      currentTime += weekInMs;
    }
  }
  graphData.push([now, lastBalance]);
  const currentBalanceUsd = lastBalance * nativePriceUsd.value;
  usdData.push([now, currentBalanceUsd]);
  fiatData.push([now, currentBalanceUsd * secondFiat.value.rate]);
  return { adaData: graphData, usdData, fiatData };
});

const computeChartData = computed(() => {
  if (loggedWallet.value?.chain === Blockchain.CARDANO && loggedWallet.value?.network === Network.MAINNET) {
    // The backend keeps a history in ADA, USD and EUR; another fiat is the USD one at today's rate.
    const { code, rate } = secondFiat.value;
    const fiatData = code === 'eur' ? eurChartData.value : usdChartData.value.map(([at, usd]) => [at, usd * rate]);
    return { adaData: adaChartData.value, usdData: usdChartData.value, fiatData };
  }
  // Non-mainnet: full portfolio IS ada-only (no token portfolio tracking)
  return adaOnlyChartData.value;
});

// currentPortfolioValues comes from useHoldingsValuation (destructured above)
// so the dashboard and mini-Gero can never disagree on the total.

// ── Computed: Holdings (wallet tokens enriched with market data + P&L) ────────

const myHoldings = computed<MarketToken[]>(() => {
  // Shared valuation rows + page-specific P&L graft (mainnet Cardano only).
  return valuationHoldings.value.map((h) => {
    const pnl = (isMainnetCardano.value && !h.isNative) ? getTokenPnl(h.unit) : null;
    if (!pnl) return h;
    return {
      ...h,
      avgCostBasis: pnl.avgCostBasisAda ?? null,
      totalPnl: pnl.realizedPnlAda + pnl.unrealizedPnlAda,
      realizedPnl: pnl.realizedPnlAda ?? null,
      unrealizedPnl: pnl.unrealizedPnlAda ?? null,
    };
  });
});

// ── Computed: Filter chips ─────────────────────────────────────────────────────

// Labels and icons of the card's chips; which chips show, and in which order, is
// cardChipViews (Liquidity right after Holdings; market views only on Cardano mainnet).
const CHIP_META: Record<CardChipView, { labelKey: string; icon: string }> = {
  holdings: { labelKey: 'portfolio.myHoldings', icon: 'mdi-wallet' },
  liquidity: { labelKey: 'marketViews.chip.liquidity', icon: 'mdi-water-percent' },
  collectibles: { labelKey: 'portfolio.collectibles', icon: 'mdi-image-multiple' },
  market: { labelKey: 'navigation.market', icon: 'mdi-chart-line' },
  watchlist: { labelKey: 'portfolio.watchlist', icon: 'mdi-star' },
  orders: { labelKey: 'tokenInsights.ordersTab', icon: 'mdi-clipboard-list-outline' },
  pools: { labelKey: 'marketViews.chip.pools', icon: 'mdi-waves' },
  largeTrades: { labelKey: 'marketViews.chip.largeTrades', icon: 'mdi-swap-horizontal' },
};

const filterChips = computed(() => cardChipViews(isMainnetCardano.value, marketCardViewOffered)
  .map(value => ({ value: value as ViewMode, label: t(CHIP_META[value].labelKey), icon: CHIP_META[value].icon })));

const searchPlaceholder = computed(() => {
  if (activeView.value === 'collectibles') return t('assets.searchCollections');
  // The Pools and Liquidity views also match the DEX name.
  if (activeView.value === 'pools' || activeView.value === 'liquidity') return t('marketViews.pools.search');
  return t('market.searchPlaceholder');
});

const watchlistedTokens = computed(() => allTokens.value.filter(tok => isWatched(tok.unit)));

// Market overview stat bar: aggregate over all listed (non-native) market tokens
const marketStatTokens = computed(() => allTokens.value.filter(t => !t.isNative));

// Holdings, already search-filtered. Shared by displayedTokens and
// hiddenByFilterCount so the search pass over myHoldings runs once per
// reactive tick (Vue caches computeds) instead of twice.
const searchedHoldings = computed<MarketToken[]>(() => applySearchFilter(myHoldings.value));

// ── Computed: Unified displayed tokens ────────────────────────────────────────

const displayedTokens = computed(() => {
  let tokens: MarketToken[];
  // Holdings already ran through applySearchFilter via searchedHoldings above;
  // every other branch still needs the generic pass below.
  let alreadySearched = false;

  switch (activeView.value) {
    case 'holdings':
      tokens = searchedHoldings.value;
      alreadySearched = true;
      break;
    case 'market':
      tokens = allTokens.value.filter(t => !t.isNative);
      // Graduated snek.fun tokens already live in the main list (rich data, flagged
      // isSnekFun); snekTokens adds the remaining bonding-curve tokens. The snek.fun
      // toggle (default on) controls visibility of ALL snek-origin tokens.
      if (showSnekfun.value) {
        tokens = [...tokens, ...snekTokens.value];
      } else {
        tokens = tokens.filter(t => !t.isSnekFun);
      }
      // Solada: same shape (graduates flagged isSolada in the main list, curve-stage
      // tokens in soladaTokens), under its own toggle.
      if (showSolada.value) {
        tokens = [...tokens, ...soladaTokens.value];
      } else {
        tokens = tokens.filter(t => !t.isSolada);
      }
      break;
    case 'watchlist':
      tokens = watchlistedTokens.value;
      break;
    case 'snekfun':
      // All snek.fun-origin tokens: graduated ones from the main list (rich data) +
      // pre-graduation bonding-curve ones from the snek feed.
      tokens = [...allTokens.value.filter(t => t.isSnekFun && !t.isNative), ...snekTokens.value];
      break;
    case 'collectibles':
    case 'liquidity':
    case 'orders':
    case 'pools':
    case 'largeTrades':
      // Collectibles use NftCollectionTable and the market card views their own tables,
      // not MarketTokenTable.
      tokens = [];
      break;
    default:
      tokens = searchedHoldings.value;
      alreadySearched = true;
  }

  // Apply search filter (holdings branch above already searched)
  if (!alreadySearched) {
    tokens = applySearchFilter(tokens);
  }

  // Apply the verified filter — mainnet Cardano only (verifiedFilterActive),
  // and NEVER strip snek.fun or Solada tokens (bonding-curve tokens are inherently
  // unverified) or apply it on the snek.fun tab itself. hideScam used to
  // duplicate this exact predicate (dead weight left over from the Xerberus
  // scam-score removal) and off-mainnet chains had no registry to verify
  // against, so both together could silently hide real holdings (issue 1003).
  if (activeView.value !== 'snekfun' && verifiedFilterActive.value) {
    tokens = tokens.filter(passesVerifiedFilter);
  }

  if (newListingsOnly.value && isMarketListView.value) {
    tokens = tokens.filter(tok => tok.isNew);
  }

  // Dedupe by unit — a token can appear in both the registered market list and the
  // snek.fun feed (and the snek feed can list the same token more than once).
  // A unit can appear twice — spendable and locked — so key the dedupe by partition
  // too, or the locked row is dropped and the balance reads short.
  const seen = new Set<string>();
  tokens = tokens.filter(t => {
    const key = tokenRowKey(t.unit, t.isProgrammable, t.isListed);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  return tokens;
});

// Shared by displayedTokens and hiddenByFilterCount — both must agree on which
// rows the search keeps, or the hidden count drifts from the table.
function applySearchFilter(tokens: MarketToken[]): MarketToken[] {
  if (!debouncedSearchQuery.value) return tokens;
  const q = debouncedSearchQuery.value.toLowerCase();
  return tokens.filter(tok =>
    tok.name?.toLowerCase().includes(q) ||
    tok.ticker?.toLowerCase().includes(q) ||
    tok.unit?.toLowerCase().includes(q)
  );
}

// Rows the verified filter removed from the holdings view — surfaced under the
// table so a real balance never silently disappears (issue 1003).
const hiddenByFilterCount = computed(() => {
  if (activeView.value !== 'holdings' || !verifiedFilterActive.value) return 0;
  return searchedHoldings.value.filter(tok => !passesVerifiedFilter(tok)).length;
});

// ── Actions ───────────────────────────────────────────────────────────────────

let skipNextOutsideClose = false;

function openToken(token: MarketToken) {
  selectedToken.value = token;
  panelOpen.value = true;
  skipNextOutsideClose = true;
}

function openTokenByUnit(unit: string) {
  // Holdings first: a held token the market feed does not list has no row in
  // allTokens, and global search links to it all the same.
  // A unit can have several holdings rows (locked CIP-113, listed ADA): open
  // the plain spendable one, the row whose key is the unit alone, before any of those.
  const holdingsOfUnit = myHoldings.value.filter(t => t.unit === unit);
  const token = holdingsOfUnit.find(t => tokenRowKey(t.unit, t.isProgrammable, t.isListed) === unit)
    ?? holdingsOfUnit[0]
    ?? allTokens.value.find(t => t.unit === unit);
  if (token) {
    selectedToken.value = token;
    panelOpen.value = true;
    skipNextOutsideClose = true;
  }
}

function openNftCollection(policyId: string) {
  const col = (collections.value || {})[policyId];
  if (col) {
    nftDialogData.value = col as NftCollection;
  } else if (nftMarketBrowsePolicy(policyId) === policyId) {
    // Not held (search or a link named it): Gero's market can still show the collection's listings.
    nftDialogData.value = { name: t('nftMarket.browse.notHeldTitle'), items: [], policyId };
  }
}

/**
 * Close the collection, and drop the `?nft=` that may have opened it: the page is kept alive, so a
 * link left in place would make the next identical search a no-op.
 */
function closeNftCollection() {
  nftDialogData.value = null;
  const query = instance?.proxy?.$route?.query;
  if (query?.['nft']) {
    const rest = { ...query };
    delete rest['nft'];
    instance?.proxy?.$router?.replace({ query: rest }).catch(() => {});
  }
}

// A link can open a collection before the wallet's NFTs have loaded: once they have and it holds
// some of it, show them (the dialog stays on the listings).
watch(
  () => {
    const open = nftDialogData.value;
    return open?.policyId && !open.items.length ? (collections.value || {})[open.policyId] : undefined;
  },
  (col) => {
    if (col) nftDialogData.value = col as NftCollection;
  },
);

function openSwap(token: MarketToken) {
  swapToken.value = token;
  swapDialogOpen.value = true;
}

// The node under the pointer at press time, captured BEFORE any click handler can
// re-render it away. isClickInsidePanel falls back to it when the click target is
// detached, so an outside click on a self-re-rendering control still closes the
// panel while the swap widget's mid-confirm re-render still counts as inside.
let lastPressedTarget: EventTarget | null = null;

function handlePointerDown(e: PointerEvent) {
  lastPressedTarget = e.composedPath?.()[0] ?? e.target;
}

function handleOutsideClick(e: MouseEvent) {
  if (!panelOpen.value) return;
  if (skipNextOutsideClose) {
    skipNextOutsideClose = false;
    return;
  }
  // Not a plain `panel.contains(e.target)`: confirming a swap detaches the clicked
  // control before the click reaches this listener, and the embed's password/PassKey
  // prompts render outside the panel's subtree. Both read as "outside" and tore the
  // panel down mid-swap — see isClickInsidePanel.
  if (isClickInsidePanel(e, '.token-detail-panel', document, lastPressedTarget)) return;
  panelOpen.value = false;
}

function handleOpenLearn() {
  window.open('https://docs.gerowallet.io', '_blank');
}

function handleStartTutorial() {
  // placeholder
}

function handleBackupWallet() {
  instance?.proxy?.$emit('open-backup-dialog');
}

async function refreshPortfolioChart() {
  const address = loggedWallet.value?.baseAddress;
  if (address) {
    await refreshPortfolioData(address);
  }
}

// Read persisted chart settings so API calls match the UI toggle state
function getPersistedChartSettings(walletId: number | undefined) {
  if (!walletId) return { adaOnly: false, timeframe: '7d' };
  const uiToApi: Record<string, string> = { DAY: '24h', WEEK: '7d', MONTH: '30d', QUARTER: '90d', YEAR: '1y' };
  const mode = localStorage.getItem(`portfolioMode_${walletId}`) || 'full';
  const uiTimeframe = localStorage.getItem(`portfolioTab_${walletId}`) || 'WEEK';
  return { adaOnly: mode === 'ada-only', timeframe: uiToApi[uiTimeframe] || '7d' };
}

// Track current chart settings for cross-handler re-fetches
let currentTimeframe = '7d';
let currentAdaOnly = false;

async function handleChartTimeframeChange(timeframe: string) {
  const address = loggedWallet.value?.baseAddress;
  if (!address) return;

  currentTimeframe = timeframe;
  await loadForTimeframe(address, timeframe, currentAdaOnly);
}

async function handleChartModeChange(adaOnly: boolean) {
  const address = loggedWallet.value?.baseAddress;
  if (!address) return;

  currentAdaOnly = adaOnly;
  await loadForTimeframe(address, currentTimeframe, adaOnly);
}

// ── Lifecycle ─────────────────────────────────────────────────────────────────

onMounted(() => {
  // Capture phase: run before any component handler can re-render the pressed node.
  document.addEventListener('pointerdown', handlePointerDown, true);
  document.addEventListener('click', handleOutsideClick);
  loadExchangeRate();
  // The wallet watcher in useWalletPnl has usually asked already: ask only if it has not.
  if (isMainnetCardano.value) {
    ensurePnl();
  }
});

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', handlePointerDown, true);
  document.removeEventListener('click', handleOutsideClick);
  if (searchDebounce) clearTimeout(searchDebounce);
  if (chartRefetchTimer) clearTimeout(chartRefetchTimer);
});

// ── Watchers ──────────────────────────────────────────────────────────────────

// Portfolio history loads once per address, as soon as BOTH the address and
// the synced account row are available. On a freshly imported wallet the
// account row lands only after the first sync delivers it, so keying this on
// the address alone evaluated the balance gate too early and never retried
// (the chart then showed its loading state forever). Watching
// controlled_amount re-runs the gate when the account arrives;
// lastChartAddress keeps subsequent balance updates from re-fetching.
let lastChartAddress: string | null = null;

watch(
  [() => loggedWallet.value?.baseAddress, () => account.value?.controlled_amount],
  ([newAddress], oldValues) => {
    if (!newAddress) return;
    if (newAddress !== oldValues?.[0]) {
      currentTimestamp.value = Date.now();
      // New wallet, new choice: an explicit view pick on the previous wallet
      // must not suppress the fresh-wallet Market default (the component
      // persists across wallet switches — same reason lastChartAddress exists).
      viewTouched = false;
    }
    if (newAddress === lastChartAddress) return;
    if (!(Number(account.value?.controlled_amount) > 0) ||
      loggedWallet.value?.chain !== Blockchain.CARDANO ||
      loggedWallet.value?.network !== Network.MAINNET) {
      return;
    }
    lastChartAddress = newAddress;
    const settings = getPersistedChartSettings(loggedWallet.value?.id);
    currentTimeframe = settings.timeframe;
    currentAdaOnly = settings.adaOnly;
    loadForTimeframe(newAddress, settings.timeframe, settings.adaOnly).catch(error => {
      console.warn('Portfolio data loading failed:', error);
    });
  },
  { immediate: true }
);

// New tx in the store: bump the timestamp (drives the tx-derived non-mainnet chart)
// and, on mainnet, refetch the backend chart history — it's otherwise a one-shot
// load per address (lastChartAddress above), so a receive would update the header
// value and holdings but leave the hero chart frozen until a manual refresh. The
// delay gives the backend indexer time to include the new tx; debounced so a burst
// of txs lands as one refetch. Skipped while lastChartAddress is null (initial
// history load hasn't run yet — it will include this tx anyway).
let chartRefetchTimer: ReturnType<typeof setTimeout> | null = null;
const CHART_REFETCH_DELAY_MS = 10_000;

watch(() => transactions.value?.length, (len, oldLen) => {
  currentTimestamp.value = Date.now();
  if (len === undefined || oldLen === undefined || len === oldLen) return;
  if (!isMainnetCardano.value || !lastChartAddress) return;
  if (chartRefetchTimer) clearTimeout(chartRefetchTimer);
  chartRefetchTimer = setTimeout(() => {
    chartRefetchTimer = null;
    const address = loggedWallet.value?.baseAddress;
    if (address && address === lastChartAddress) {
      loadForTimeframe(address, currentTimeframe, currentAdaOnly).catch(error => {
        console.warn('Portfolio chart refetch after new tx failed:', error);
      });
    }
  }, CHART_REFETCH_DELAY_MS);
});

// Handle /?view= deep-link and nav drawer clicks
const validViews: ViewMode[] = ['holdings', 'liquidity', 'collectibles', 'market', 'watchlist', 'orders', 'pools', 'largeTrades'];
watch(
  () => instance?.proxy?.$route?.query?.['view'],
  (view) => {
    if (view && validViews.includes(view as ViewMode)) {
      activeView.value = view as ViewMode;
    }
    // Legacy support: ?tab=market maps to 'all'
    const tab = instance?.proxy?.$route?.query?.['tab'];
    if (tab === 'market') {
      activeView.value = 'market';
    }
  },
  { immediate: true }
);

// Empty mainnet wallets land on Market: with nothing to hold yet, the live
// market IS the page content. Optimistic on purpose: a brand-new address has
// no account row at all, so waiting for a confirmed zero balance never fires
// (that guard shipped in #786 and left fresh wallets on Holdings). If the
// account then loads — or fills — with funds, restore the holdings-first
// default. Deep links and user chip clicks always win.
let autoDefaulted = false;
watch(isEmptyMainnet, (empty) => {
  const q = instance?.proxy?.$route?.query;
  if (empty && !viewTouched && !q?.['view'] && !q?.['tab']) {
    activeView.value = 'market';
    autoDefaulted = true;
  } else if (!empty && autoDefaulted && !viewTouched && activeView.value === 'market') {
    activeView.value = 'holdings';
    autoDefaulted = false;
  }
}, { immediate: true });

// A market card view that is not offered here (a deep link or a kept-alive page after a wallet
// switch): leave it for the page's default view once that is known. Off Cardano mainnet at once;
// on mainnet only when its probe answered "unavailable" (while it is still checking, the card
// shows a thin bar; a probe that failed counts as available, and the view shows its own error).
watch(
  () => {
    const view = activeView.value;
    return shouldLeaveMarketCardView(view, {
      walletKnown: !!loggedWallet.value,
      mainnetCardano: isMainnetCardano.value,
      state: isMarketCardView(view) ? marketViewAvailability.state(view) : null,
    });
  },
  (leave) => {
    if (!leave) return;
    const fallback: ViewMode = isEmptyMainnet.value ? 'market' : 'holdings';
    activeView.value = fallback;
    const query = instance?.proxy?.$route?.query;
    if (query?.['view'] && query['view'] !== fallback) {
      instance?.proxy?.$router?.replace({ query: { ...query, view: fallback } }).catch(() => {});
    }
  },
  { immediate: true },
);

// Cardano unit/policyId validation — only hex characters, reasonable length
const CARDANO_ID_RE = /^[0-9a-f]{1,120}$/i;

// Handle /?token=<unit> deep-link (e.g. from Global Search). The native coin's
// unit is the literal 'lovelace', which the hex check would refuse.
watch(
  () => instance?.proxy?.$route?.query?.['token'],
  (unit) => {
    if (unit && typeof unit === 'string' && (unit === 'lovelace' || CARDANO_ID_RE.test(unit))) {
      openTokenByUnit(unit);
    }
  },
  { immediate: true }
);

// Handle /?nft=<policyId> deep-link
watch(
  () => instance?.proxy?.$route?.query?.['nft'],
  (policyId) => {
    if (policyId && typeof policyId === 'string' && CARDANO_ID_RE.test(policyId)) {
      openNftCollection(policyId);
    }
  },
  { immediate: true }
);

// Handle /?dust=register (e.g. from Global Search): open this chain's DUST
// registration, the dialog its DUST battery (Midnight) or cNIGHT strip
// (Cardano) opens. closeDustRegistration drops the parameter again.
watch(
  () => instance?.proxy?.$route?.query?.['dust'],
  (dust) => {
    if (dust !== 'register') return;
    if (loggedWallet.value?.chain === Blockchain.MIDNIGHT) dustRegistrationOpen.value = true;
    else if (loggedWallet.value?.chain === Blockchain.CARDANO) cnightDialogOpen.value = true;
  },
  { immediate: true }
);

/**
 * Close whichever DUST dialog is open, and drop the `?dust=` that may have
 * opened it: the page is kept alive, so a link left in place would make the
 * next identical search a no-op.
 */
function closeDustRegistration() {
  dustRegistrationOpen.value = false;
  cnightDialogOpen.value = false;
  const query = instance?.proxy?.$route?.query;
  if (query?.['dust']) {
    const rest = { ...query };
    delete rest['dust'];
    instance?.proxy?.$router?.replace({ query: rest }).catch(() => {});
  }
}
</script>

<style scoped>
/* The Midnight notice slot: the grid's own gutter, only when a notice shows. */
.portfolio-upgrade-banner {
  margin: var(--g-s-2) var(--g-s-2) 0;
}

/* ── Filter toolbar (single row: chips + search + menu) ──────────────────────── */

.filter-toolbar {
  border-bottom: 1px solid var(--g-hairline-1);
}

.filter-chip-bar {
  flex-wrap: nowrap;
  -webkit-overflow-scrolling: touch;
}

.filter-chip-bar .v-chip {
  flex-shrink: 0;
  cursor: pointer;
  height: 28px !important;
  /* Match the table/search control radius (8px) instead of Vuetify's fully
     rounded chip pill, which clashed with the card's rounding. */
  border-radius: var(--g-r-in, var(--g-r-control)) !important;
}

/* Neutral tabs used the theme divider before Vuetify's outlined variant
   switched to the full text color. Keep the selected accent rule below. */
.filter-chip-bar .v-chip--variant-outlined {
  border-color: rgba(var(--v-border-color), var(--v-border-opacity));
}

/* Selected chip: cyan-accented (tint + hairline) so the active tab clearly
   reads as the chain accent. The geroButton gradient doesn't apply to a v-chip
   (it rendered a dull grey), so we tint it here instead. The icon stays
   var(--g-accent) via its :color prop; the label stays readable white. */
/* The Solana chips' counts, as the watchlist chip's. */
.sol-chip-count {
  font-size: 11px;
  opacity: 0.7;
}

.filter-chip-bar .v-chip.geroButton {
  background: color-mix(in srgb, var(--g-accent) 16%, transparent) !important;
  border: 1px solid color-mix(in srgb, var(--g-accent) 45%, transparent) !important;
  color: var(--g-text-1) !important;
}

/* ── Visible header search ────────────────────────────────────────────────────── */

.header-search {
  flex: 1 1 auto;
  min-width: 220px;   /* enough for the full "Search tokens by name" placeholder */
  max-width: 440px;
}

/* Match the 28px filter chips at every layer of Vuetify's field. */
.header-search :deep(.v-input__control),
.header-search :deep(.v-field),
.header-search :deep(.v-field__input) {
  min-height: 28px !important;
  height: 28px !important;
}

.header-search :deep(.v-field) {
  border-radius: var(--g-r-in, var(--g-r-control)) !important;
  padding: 0 12px !important;
}

.header-search :deep(input) {
  font-size: 12px;
  padding: 0;
}

.header-search :deep(input::placeholder) {
  font-size: 12px;
  opacity: 0.5;
}

.header-search :deep(.v-field__prepend-inner) {
  margin-top: 0 !important;
  align-self: center;
}

.header-search :deep(.v-field__prepend-inner .v-icon) {
  font-size: 18px;
  opacity: 0.55;
}

.header-search :deep(.v-field__clearable .v-icon) {
  font-size: 16px;
}

/* On narrow widths let the search shrink rather than force a fixed tiny width */
@media (max-width: 600px) {
  .header-search {
    min-width: 130px;
  }
}

/* ── Holdings mode toggle ─────────────────────────────────────────────────── */

.mode-btn {
  opacity: 0.4;
  transition: color var(--g-dur-base) ease, opacity var(--g-dur-base) ease;
}

.mode-btn.mode-active {
  opacity: 1;
  color: var(--g-accent) !important;
}

.mode-btn:hover:not(.v-btn--disabled) {
  opacity: 0.8;
}

/* ── Hero Row: Portfolio + Transactions same height ──────────────────────────── */

.hero-row {
  align-items: stretch;
}

.hero-chart-col {
  height: 210px;
}

.hero-tx-col {
  height: 210px;
  overflow: hidden;
}

/* ── Holdings table card ──────────────────────────────────────────────────────── */

.holdings-table-card :deep(.v-data-table) {
  background: transparent;
}

.holdings-table-card :deep(.v-data-table__th) {
  /* Transparent over the glass-panel material: a solid fill here reads as an
     opaque slab once the card is see-through. Header tier is carried by the
     tracked-caps text-3 type + hairline divider (headers are not sticky). */
  background: transparent;
  color: var(--g-text-3) !important;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  font-size: 11px;
  font-weight: 600;
  border-bottom: 1px solid var(--g-hairline-1) !important;
}

.holdings-table-card :deep(tbody tr) {
  transition: background var(--g-dur-fast) ease;
}

.holdings-table-card :deep(tbody tr:hover) {
  background: var(--g-hairline-1) !important;
}

.holdings-table-card :deep(tbody tr td) {
  border-bottom: 1px solid var(--g-hairline-1) !important;
}

/* Monospace numbers in holdings */
.holdings-table-card :deep(td.text-right) {
  font-family: var(--g-font-mono);
  font-variant-numeric: tabular-nums;
  font-feature-settings: 'tnum' 1;
}

/* ── Search popover ─────────────────────────────────────────────────────────── */

/* ── Filter menu button ──────────────────────────────────────────────────────── */

.filter-menu-btn {
  transition: background var(--g-dur-base) ease;
}

.filter-menu-btn:hover {
  background: var(--g-hairline-1) !important;
}

/* ── Live indicator ──────────────────────────────────────────────────────────── */

.live-indicator {
  gap: 4px;
  cursor: default;
  user-select: none;
}

.live-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--g-hairline-3);
  transition: background var(--g-dur-slow) ease;
}

.live-dot--active {
  background: var(--g-success);
  box-shadow: 0 0 6px rgba(71, 205, 137, 0.6);
  animation: livePulse 2s ease-in-out infinite;
}

.live-label {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 1px;
  color: var(--g-text-3);
  transition: color var(--g-dur-slow) ease;
}

.live-label--active {
  color: var(--g-success);
}

@keyframes livePulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.4; }
}

/* ── Token detail panel positioning ──────────────────────────────────────────── */

.market-content {
  position: relative;
}

/* ── Skeleton shimmer ────────────────────────────────────────────────────────── */

.skeleton-line {
  background: linear-gradient(90deg,
    var(--g-tint-04) 25%,
    var(--g-tint-08) 50%,
    var(--g-tint-04) 75%
  );
  background-size: 200% 100%;
  animation: shimmer 1.2s ease infinite;
  border-radius: 4px;
}

@keyframes shimmer {
  0% { background-position: 200% 0; }
  100% { background-position: -200% 0; }
}

/* ── Responsive ──────────────────────────────────────────────────────────────── */

@media (max-width: 960px) {
  .hero-chart-col {
    height: auto;
  }
}

@media (max-width: 600px) {
  .filter-chip-bar .v-chip {
    font-size: 12px;
  }
}
</style>

<style>
/* Filter panel — rendered outside scoped component by v-menu */
.filter-panel-menu {
  border-radius: var(--g-r-card) !important;
}

.filter-panel {
  min-width: 220px;
  padding-bottom: 4px !important;
  background:
    linear-gradient(135deg, var(--g-panel-fill-75) 0%, var(--g-panel-fill-65) 100%),
    radial-gradient(circle at 20% 50%, rgba(45, 240, 247, 0.04) 0%, transparent 50%),
    radial-gradient(circle at 80% 20%, var(--g-tint-03) 0%, transparent 50%) !important;
  background-color: transparent !important;
  backdrop-filter: blur(24px) saturate(1.8) !important;
  -webkit-backdrop-filter: blur(24px) saturate(1.8) !important;
  border: 1px solid var(--g-hairline-3) !important;
  border-radius: var(--g-r-card) !important;
  box-shadow:
    var(--g-shadow-glass),
    inset -1px 0 0 rgba(45, 240, 247, 0.08) !important;
  isolation: isolate !important;
}

.filter-panel-search .v-field {
  min-height: 34px !important;
  font-size: 13px;
  background: var(--g-hairline-1) !important;
  border-radius: var(--g-r-in, var(--g-r-control)) !important;
  color: var(--g-text-1) !important;
}

.filter-panel-search .v-field__input {
  min-height: 34px;
  padding-block: 0;
}

.filter-panel-search .v-field input {
  color: var(--g-text-1) !important;
  caret-color: var(--g-text-1) !important;
}

.filter-panel-search .v-field input::placeholder {
  color: var(--g-text-3) !important;
}

.filter-panel .v-list-item {
  min-height: 36px !important;
}

.filter-panel .v-list-subheader {
  color: var(--g-text-3) !important;
}
</style>
