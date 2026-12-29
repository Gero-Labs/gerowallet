<template>
  <v-window-item>
    <!-- Sites connected through the wallet's dApp connector -->
    <v-card v-if="dappsShown" flat class="transparent">
      <v-card-title class="px-0 py-2 d-flex align-center">
        <v-icon size="18" class="mr-2">mdi-application-brackets</v-icon>
        <h3 class="t-body-lg">{{ $t('settings.connectedDApps') }}</h3>
      </v-card-title>
      <v-card-text class="px-0 pt-0">
        <v-data-table
          class="transparent"
          :items="connectedDapps"
          :headers="headers"
          hide-default-footer
          :items-per-page="-1"
          :header-props="{ 'sort-icon': 'mdi-menu-up' }"
        >
          <template v-slot:[`item.domain`]="{ item }">
            <v-avatar size="16">
              <v-img :src="faviconFor(item.domain)" ></v-img>
            </v-avatar>&nbsp;
            {{item.domain}}
          </template>
          <template v-slot:[`item.actions`]="{ item }">
            <v-btn size="small" icon variant="text" @click="confirmRemove(item)">
              <v-icon size="small" color="red">
                mdi-trash-can
              </v-icon>
            </v-btn>
          </template>
        </v-data-table>
      </v-card-text>
    </v-card>

    <!-- WalletConnect Sessions -->
    <v-card v-if="wcEnabled" flat class="transparent mt-4">
      <v-card-title class="px-0 py-2 d-flex align-center">
        <span class="wc-logo mr-2" :style="{ '--wc-img': cssUrl(walletConnectLogo) }"></span>
        <h3 class="t-body-lg">{{ $t('walletConnect.sessions') }}</h3>
        <v-spacer />
        <v-btn size="small" variant="text" color="primary" @click="showPairDialog = true">
          <v-icon size="small" start>mdi-plus</v-icon>
          {{ $t('walletConnect.connectViaWalletConnect') }}
        </v-btn>
      </v-card-title>
      <v-card-text class="px-0">
        <div v-if="wcSessions.length === 0" class="text-center grey--text py-4">
          {{ $t('walletConnect.noActiveSessions') }}
        </div>
        <v-list v-else density="compact" class="transparent">
          <v-list-item v-for="session in wcSessions" :key="session.topic" class="px-0">
            <v-avatar size="24">
              <v-img v-if="session.peerMeta.icons[0]" :src="session.peerMeta.icons[0]"  />
              <v-icon v-else size="24">mdi-link-variant</v-icon>
            </v-avatar>
            <div class="g-list-content">
              <v-list-item-title>{{ session.peerMeta.name }}</v-list-item-title>
              <v-list-item-subtitle>{{ session.peerMeta.url }}</v-list-item-subtitle>
            </div>
            <div class="g-list-action">
              <v-btn size="small" icon variant="text" @click="confirmWcDisconnect(session)">
                <v-icon size="small" color="red">mdi-link-variant-off</v-icon>
              </v-btn>
            </div>
          </v-list-item>
        </v-list>
      </v-card-text>
    </v-card>

    <!-- CIP-45 Sessions -->
    <v-card v-if="cip45Shown" flat class="transparent mt-4">
      <v-card-title class="px-0 py-2 d-flex align-center">
        <v-icon size="18" class="mr-2">mdi-access-point</v-icon>
        <h3 class="t-body-lg">{{ $t('cip45.sessions') }}</h3>
        <v-spacer />
        <v-btn size="small" variant="text" color="primary" @click="showCip45Dialog = true">
          <v-icon size="small" start>mdi-plus</v-icon>
          {{ $t('cip45.connectViaCip45') }}
        </v-btn>
      </v-card-title>
      <v-card-text class="px-0">
        <div v-if="!cip45Session" class="text-center grey--text py-4">
          {{ $t('cip45.noActiveSessions') }}
        </div>
        <v-list v-else density="compact" class="transparent">
          <v-list-item class="px-0">
            <v-avatar size="24">
              <v-img v-if="cip45Session.identicon" :src="cip45Session.identicon"  />
              <v-icon v-else size="24">mdi-access-point</v-icon>
            </v-avatar>
            <div class="g-list-content">
              <v-list-item-title>{{ cip45Session.dappName }}</v-list-item-title>
              <v-list-item-subtitle>{{ cip45Session.dappUrl }}</v-list-item-subtitle>
            </div>
            <div class="g-list-action">
              <v-btn size="small" icon variant="text" @click="confirmCip45Disconnect(cip45Session)">
                <v-icon size="small" color="red">mdi-link-variant-off</v-icon>
              </v-btn>
            </div>
          </v-list-item>
        </v-list>
      </v-card-text>
    </v-card>

    <!-- AI assistant connector (src/chrome/agentBridge/): offered to wallets of a chain the
         network registry says it serves, never to a chain named here. With another chain's wallet
         open the row still shows the pairings that exist, so they can be removed from here too. -->
    <AgentAccessSettingsRow class="mt-4" :offer="agentOffered" @manage="manageAgent()" />

    <!-- Asks before a dApp's access is removed (confirmRemove). -->
    <ConfirmDialog :confirmer="confirmer" />

    <!-- WC Disconnect dialog -->
    <v-dialog
      v-model="confirmWcDialog"
      persistent
      max-width="400"
    >
      <v-card>
        <v-card-title>{{ $t('walletConnect.disconnect') }}</v-card-title>
        <v-card-text v-if="wcSessionToDisconnect">
          {{ $t('walletConnect.disconnectConfirm', { name: wcSessionToDisconnect.peerMeta.name }) }}
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="confirmWcDialog = false">{{ $t('common.no') }}</v-btn>
          <v-btn color="primary" variant="text" @click="wcDisconnect">{{ $t('common.yes') }}</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <!-- CIP-45 Disconnect dialog -->
    <v-dialog
      v-model="confirmCip45Dialog"
      persistent
      max-width="400"
    >
      <v-card>
        <v-card-title>{{ $t('walletConnect.disconnect') }}</v-card-title>
        <v-card-text v-if="cip45SessionToDisconnect">
          {{ $t('walletConnect.disconnectConfirm', { name: cip45SessionToDisconnect.dappName }) }}
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="confirmCip45Dialog = false">{{ $t('common.no') }}</v-btn>
          <v-btn color="primary" variant="text" @click="cip45Disconnect">{{ $t('common.yes') }}</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <!-- WalletConnect Pair Dialog -->
    <WalletConnectPairDialog v-if="wcEnabled" v-model="showPairDialog" />

    <!-- CIP-45 Pair Dialog -->
    <Cip45PairDialog v-if="cip45Shown" v-model="showCip45Dialog" />
  </v-window-item>
</template>
<script setup lang="ts">
import type { DataTableHeader } from 'vuetify';
import { cssUrl } from '@/shared/utils/cssUrl';
import { useTranslation } from '@/shared/composables/useTranslation';
import { computed, ref, toRefs } from 'vue';
import { useRouter } from 'vue-router';
import networks from '@/utils/networks';
import { Blockchain } from '@/models/types';
import AgentAccessSettingsRow from '@/modules/dashboard/agentAccess/AgentAccessSettingsRow.vue';
import WalletStore, { walletStore } from '@/stores/walletStore';
import { walletConnectState } from '@/stores/walletConnectStore';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { Messaging } from '@/chrome/messaging';
import { MessageTypes } from '@/models/MessageTypes';
import WalletConnectPairDialog from '@/modules/walletconnect/dialogs/WalletConnectPairDialog.vue';
import Cip45PairDialog from '@/modules/cip45/dialogs/Cip45PairDialog.vue';
import ConfirmDialog from '@/shared/dialogs/ConfirmDialog.vue';
import { useConfirm } from '@/shared/dialogs/useConfirm';
import { cip45State } from '@/stores/cip45Store';
import { cip45Service } from '@/services/cip45/cip45.service';
import type { WCSession } from '@/services/walletConnect/types';
import type { Cip45Session } from '@/services/cip45/types';
import assets from '@/utils/assets';

const emit = defineEmits<{ close: [] }>();
const { t } = useTranslation();
const router = useRouter();

const walletConnectLogo = assets.walletConnectLogo;

// Favicons come from the browser's own cache (manifest `favicon` permission),
// so the list of connected dApps is never sent to a third-party favicon service.
// Entries are full origins; legacy bare-hostname entries are read as https.
function faviconFor(domain: string): string {
  const pageUrl = domain.includes('://') ? domain : `https://${domain}`;
  if (typeof chrome === 'undefined' || !chrome.runtime?.id) return '';
  return chrome.runtime.getURL(`/_favicon/?pageUrl=${encodeURIComponent(pageUrl)}&size=16`);
}

interface ConnectedDapp {
  id: string;
  domain: string;
}

const { loggedWallet, connectedDapps } = toRefs(walletStore);
const wcSessions = toRefs(walletConnectState).activeSessions;
const wcEnabled = computed(() => featureFlagsStore.isWalletConnectEnabled());
const cip45Session = computed(() => cip45State.session);
// CIP-45 is a Cardano standard. On another chain only an open session shows, so it can be removed.
const cip45Shown = computed(() => featureFlagsStore.isCip45Enabled()
  && (loggedWallet.value?.chain === Blockchain.CARDANO || !!cip45Session.value));
// No site connects to a Bitcoin wallet through the page connector: dApps reach it over
// WalletConnect. The list shows there only for an entry to remove, or when WalletConnect is
// off, so the tab is never blank.
const dappsShown = computed(() => loggedWallet.value?.chain !== Blockchain.BITCOIN
  || !!connectedDapps.value?.length || !wcEnabled.value);

// One answer for the row and for its Manage shortcut: the registry's, for the open wallet's chain.
const agentOffered = computed(() => networks.resolveAgentAccessChain(loggedWallet.value?.chain ?? ''));
function manageAgent() {
  if (!agentOffered.value || walletStore.isLocked || featureFlagsStore.isAgentAccessEnabled() !== true) return;
  emit('close');
  router.push('/agentic-wallet');
}

// Reactive data
const confirmer = useConfirm();
const showPairDialog = ref(false);
const confirmWcDialog = ref(false);
const wcSessionToDisconnect = ref<WCSession | null>(null);
const showCip45Dialog = ref(false);
const confirmCip45Dialog = ref(false);
const cip45SessionToDisconnect = ref<Cip45Session | null>(null);

const headers = ref<DataTableHeader[]>([
  { title: t('settings.domain'), align: 'start' as const, sortable: true, key: "domain", width: '99%'},
  { title: "", align: 'start' as const, sortable: false, key: "actions" },
]);

// DApp methods
const confirmRemove = async (item: ConnectedDapp) => {
  const confirmed = await confirmer.confirm({
    title: t('settings.removeDappAccess'),
    message: t('settings.removeDappConfirm', { domain: item.domain }),
    confirmLabel: t('common.remove'),
    tone: 'destructive',
  });
  if (!confirmed) return;
  WalletStore.disconnectDapp(loggedWallet.value.id, item.id);
};

// WC methods
const confirmWcDisconnect = (session: WCSession) => {
  wcSessionToDisconnect.value = session;
  confirmWcDialog.value = true;
};

const wcDisconnect = async () => {
  if (!wcSessionToDisconnect.value) return;
  try {
    await Messaging.sendToBackgroundFromOptions({
      method: MessageTypes.WC_DISCONNECT_SESSION,
      data: { topic: wcSessionToDisconnect.value.topic },
    });
  } catch (e) {
    console.warn('Failed to disconnect WC session:', e);
  }
  wcSessionToDisconnect.value = null;
  confirmWcDialog.value = false;
};

// CIP-45 methods
const confirmCip45Disconnect = (session: Cip45Session) => {
  cip45SessionToDisconnect.value = session;
  confirmCip45Dialog.value = true;
};

const cip45Disconnect = async () => {
  const peerId = cip45SessionToDisconnect.value?.dappPeerId;
  try {
    await cip45Service.disconnect();
    if (peerId) await cip45Service.removePairing(peerId);
  } catch (e) {
    console.warn('Failed to disconnect CIP-45 session:', e);
  }
  cip45SessionToDisconnect.value = null;
  confirmCip45Dialog.value = false;
};
</script>

<style scoped>

.title {
  font-size: 18px;
  font-weight: 600;
  line-height: 28px;
  text-align: left;
}

.subtitle {
  font-size: 14px;
  font-weight: 400;
  line-height: 20px;
  text-align: left;
  color: var(--g-text-muted);
}

.wc-logo {
  display: inline-block;
  width: 18px;
  height: 18px;
  vertical-align: middle;
  background-color: var(--g-accent);
  -webkit-mask: var(--wc-img) no-repeat center / contain;
  mask: var(--wc-img) no-repeat center / contain;
}

</style>
