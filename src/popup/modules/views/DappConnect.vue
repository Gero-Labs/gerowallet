<template>
  <PopupHeader :title="t('navigation.connectWithGeroDashboard')" ref="popupHeader">
    <v-card-text class="d-flex flex-column align-content-space-between pa-0 fill-height">
      <v-card-title class="justify-center text-center pt-0" style="color: var(--g-text-0); font-size: 14px; word-break: break-word">
        {{ $t('navigation.confirmUrlBeforeGranting') }}
      </v-card-title>
      <EmbeddedSiteWarning class="mb-2" :embedded-in="embeddedIn" />
          <section style="font-weight: bold; color: var(--g-text-0); font-size: 16px">
            {{ $t('navigation.allowTheSiteTo') }}
          </section>
          <section style="font-size: 16px">
            <div id="dapp-consent-check">
              <v-checkbox
                class="check"
                color="var(--g-cyan-bright)"
                v-model="consent"
                hide-details
                :label="$t('navigation.viewAddressAndBalance')"
              ></v-checkbox>
            </div>
            <div style="color: var(--g-text-0)">
              <br/>
              <p class="ml-9">{{ $t('miniGero.futureTransactionsNote') }}</p>
            </div>
          </section>
          <ConnectAccountPicker v-model="connectAccountId" :accounts="connectAccounts" :logged-id="connectLoggedId" class="mt-4" />
    </v-card-text>
    <v-card-actions class="justify-center py-2 px-0">
      <div class="flex-grow-1">
        <v-row>
          <v-col cols="6">
            <v-btn block variant="outlined" color="error" style="text-transform: capitalize;" @click="decline">
              {{ $t('navigation.decline') }}
            </v-btn>
          </v-col>
          <v-col cols="6">
            <v-btn block class="geroButton" :disabled="!consent" @click="confirm">
              {{ $t('navigation.confirm') }}
            </v-btn>
          </v-col>
        </v-row>
      </div>
    </v-card-actions>
  </PopupHeader>
</template>
<script setup lang="ts">
import { useTranslation } from '@/shared/composables/useTranslation';
import { onMounted, ref, getCurrentInstance } from 'vue';
import PopupHeader from '@/popup/modules/components/PopupHeader.vue';
import EmbeddedSiteWarning from '@/shared/components/EmbeddedSiteWarning.vue';
import { Messaging } from '@/chrome/messaging';
import { APIError } from '@/chrome/config';
import filters from '@/shared/utils/filters';
import ConnectAccountPicker from '@/shared/components/ConnectAccountPicker.vue';
import { useConnectAccount } from '@/shared/composables/useConnectAccount';
import { trackUsage } from '@/services/usageCounters/trackUsage';

const { t } = useTranslation();

const vmProxy = getCurrentInstance()!.proxy as unknown as {
  $refs: { popupHeader: { domain: string } };
  $route: { query?: Record<string, string | undefined> };
};

// Every account of the logged wallet; the logged one is chosen (#1331).
const { accounts: connectAccounts, loggedId: connectLoggedId, selectedId: connectAccountId, approval: connectApproval } = useConnectAccount();

// Reactive data
const consent = ref<boolean>(false);
const controller = ref<ReturnType<typeof Messaging.createInternalController> | null>(null);
// Browser-derived embedding site, set by the background on the request.
const embeddedIn = ref<unknown>(null);

// Methods
const decline = async () => {
  try {
    // `data: false`, never a truthy placeholder: Decline must not read as consent.
    await controller.value?.returnData({ data: false, error: APIError.Refused });
  } catch (e) {
    console.warn('[DappConnect] returnData failed on decline:', e);
  }
  window.close();
};

const confirm = async () => {
  // A prompt for no real site connects nothing.
  let origin = '';
  try {
    origin = new URL(String(vmProxy.$route.query?.['website'] ?? '')).origin;
  } catch {
    origin = '';
  }
  if (!origin || origin === 'null') {
    await decline();
    return;
  }
  // The background connects the site to the chosen account (switching to it
  // first when it isn't the logged one), as for the side panel.
  try {
    await controller.value?.returnData({ data: connectApproval(), error: {} });
    trackUsage({ type: 'feature_done', subject: 'dapp_connect' });
  } catch (e) {
    console.warn('[DappConnect] returnData failed:', e);
  }
  window.close();
};

// Lifecycle
onMounted(() => {
  trackUsage({ type: 'feature_open', subject: 'dapp_connect' });
  // This view is only ever opened inside a standalone popup window (see the
  // Cardano/Bitcoin enable() popup fallbacks in background.ts, which always
  // target index.html) — never inside the side panel, which renders
  // DAppOverlay.vue instead. It must always speak the popup port protocol.
  // It used to branch on the now-retired Prompt Display Mode setting
  // instead, which connected the wrong port name and hung forever whenever
  // this fallback view was reached (same bug fixed in 371b9ce for the other
  // five popup dApp views).
  controller.value = Messaging.createInternalController();
  controller.value.requestData()
    .then((req) => { embeddedIn.value = (req as { embeddedIn?: unknown } | undefined)?.embeddedIn ?? null; })
    .catch(() => { /* no request: nothing to warn about */ });

  // Set document title with domain
  const route = vmProxy.$route;
  const website = route.query?.['website'];
  if (website) {
    const domain = filters.extractHostname(website);
    document.title = `${t('navigation.geroDashboard')} | ${t('common.connectToSite', { site: domain })}`;
  } else {
    document.title = `${t('navigation.geroDashboard')} | ${t('common.connect')}`;
  }
});
</script>
