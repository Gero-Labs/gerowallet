<template>
  <!-- One dialog, two uses: the settings of one paired app (`app`), or the settings for all apps.
       Every app uses the ones for all apps, now and later, until it is given its own, part by
       part. Nothing changes until Save. One size whatever it holds: only the body scrolls. -->
  <BaseDialog
    :is-open="true"
    size="lg"
    :height="HEIGHT"
    :min-height="HEIGHT"
    :title="app ? app.label : t('agentWallet.settings.all')"
    :subtitle="app ? walletLine : t('agentWallet.settings.allHelp')"
    :icon="app ? 'mdi-robot-outline' : 'mdi-tune-variant'"
    :loading="busy"
    @close="$emit('close')"
  >
    <v-card-text class="agent-settings" data-test="agent-settings">
      <GNote v-if="error" tone="error" role="alert" data-test="agent-settings-error">{{ error }}</GNote>

      <section v-if="app && status.naming" class="part">
        <h3 class="t-label">{{ t('common.name') }}</h3>
        <v-text-field
          v-model="name"
          :aria-label="t('common.name')"
          :maxlength="AGENT_PAIRING_NAME_MAX"
          autocomplete="off"
          hide-details
          variant="outlined"
          density="comfortable"
          data-test="agent-settings-name"
        />
        <p class="t-caption">{{ t('agentWallet.appNameHelp') }}</p>
      </section>

      <section class="part" data-test="agent-settings-permissions">
        <div class="part-head">
          <div class="d-flex align-center ga-1">
            <h3 class="t-label">{{ t('agentWallet.permissions') }}</h3>
            <InfoTooltip :label="t('agentWallet.permissions')" :text="t('agentWallet.permissionsHelp')" open-on-tap />
          </div>
          <GSegmented
            v-if="app && mine && status.sharedScopes"
            v-model="permissions"
            size="sm"
            :options="permissionChoices"
            :ariaLabel="t('agentWallet.permissions')"
          />
        </div>
        <!-- While the app uses the permissions for all apps, they are shown here and not changed. -->
        <AgentPermissions
          :pairing="{ scopes: shownScopes }"
          :held="heldScopes"
          :locked="following"
          :busy="busy"
          :can-grant="canGrant"
          :research="status.flag"
          :payments="checkoutNetwork"
          :proposals="proposals"
          :phone="status.phoneApproval === true"
          :routed="!app || status.naming === true"
          @change="setScope"
        />
        <p v-if="app && !mine" class="t-caption">{{ t('settings.agentAccess.otherWalletHint') }}</p>
      </section>

      <v-progress-linear v-if="loading" indeterminate :aria-label="t('common.loading')" />
      <GNote v-if="loadError" tone="error" role="alert">
        {{ t('common.somethingWentWrong') }}
        <v-btn variant="text" size="small" :disabled="busy" @click="load">{{ t('common.retry') }}</v-btn>
      </GNote>

      <!-- Where a payment request asks for approval. Drawn only while the worker tells a setting
           (the approval route is on), and only for a wallet that takes requests at all. -->
      <section v-if="pay?.route && pay.supported" class="part" data-test="proposal-route">
        <h3 class="t-label">{{ t('agentWallet.route.title') }}</h3>
        <GSegmented v-model="ask" size="sm" :options="askChoices" :ariaLabel="t('agentWallet.route.title')" />
        <!-- One line for what the choice does, with room for the longest, so nothing below it moves. -->
        <p class="t-caption route-help" data-test="proposal-route-help">{{ askHelp }}</p>
        <!-- Why a mode cannot be chosen. Empty while both devices can be asked. -->
        <div class="t-caption route-reason" :role="reason ? 'status' : undefined">
          <span data-test="proposal-route-reason">{{ reason }}</span>
          <!-- Remote signing is where a phone is paired, and where a pairing that is no longer used is removed. -->
          <v-btn
            v-if="pay.route.phone !== 'ok'"
            variant="text"
            size="small"
            color="primary"
            data-test="proposal-route-pair"
            @click="openRemoteSigning"
          >{{ t('crossDevice.settings.title') }}</v-btn>
        </div>
      </section>

      <section v-if="pay" class="part" data-test="proposal-limits">
        <div class="part-head">
          <h3 class="t-label">{{ t('agentWallet.settings.limits') }}</h3>
          <GSegmented
            v-if="app"
            v-model="limitsFrom"
            size="sm"
            :options="limitChoices"
            :ariaLabel="t('agentWallet.settings.limits')"
          />
        </div>
        <p class="t-caption">{{ t('agentWallet.proposals.limitsHelp') }}</p>
        <GNote v-if="limitsUnreadable" tone="error" role="alert">{{ t('agentWallet.proposals.limitsUnreadable') }}</GNote>
        <!-- The same fields whichever limits are in use: an app on the limits for all apps sees
             those here, and cannot change them from its own settings. -->
        <div class="limit-fields">
          <v-text-field
            :model-value="shownLimits.perPayment"
            :label="t('agentWallet.proposals.perPayment')"
            :placeholder="t('agentWallet.noLimit')"
            :suffix="ticker"
            inputmode="decimal"
            maxlength="24"
            persistent-placeholder
            hide-details
            autocomplete="off"
            :disabled="limitsLocked"
            variant="outlined"
            density="comfortable"
            data-test="limit-per-payment"
            @update:model-value="editLimits('perPayment', $event)"
          />
          <v-text-field
            :model-value="shownLimits.perDay"
            :label="t('agentWallet.proposals.perDay')"
            :placeholder="t('agentWallet.noLimit')"
            :suffix="ticker"
            inputmode="decimal"
            maxlength="24"
            persistent-placeholder
            hide-details
            autocomplete="off"
            :disabled="limitsLocked"
            variant="outlined"
            density="comfortable"
            data-test="limit-per-day"
            @update:model-value="editLimits('perDay', $event)"
          />
        </div>
        <v-textarea
          :model-value="shownLimits.recipients"
          class="g-mono"
          :label="t('agentWallet.proposals.recipients')"
          rows="3"
          hide-details
          autocomplete="off"
          spellcheck="false"
          :disabled="limitsLocked"
          variant="outlined"
          density="comfortable"
          data-test="limit-recipients"
          @update:model-value="editLimits('recipients', $event)"
        />
        <!-- One line for the hint or an error, so nothing below it moves. -->
        <p class="t-caption" :class="{ 'text-error': limitsError }" :role="limitsError ? 'alert' : undefined" data-test="limit-note">
          {{ limitsError ? t(limitsError) : t('agentWallet.proposals.recipientsHint') }}
        </p>
        <p class="t-caption">{{ t(app && limitsFrom === 'own' ? 'agentWallet.settings.limitsOwn' : 'agentWallet.settings.limitsShared') }}</p>
      </section>

      <!-- The most one x402 purchase may cost. The checkout is the owner's own, so this is never
           one app's setting. -->
      <section v-if="!app && checkout" class="part" data-test="agent-limit">
        <h3 class="t-label">{{ t('agentWallet.services') }}</h3>
        <v-text-field
          v-model="purchase"
          :label="t('agentWallet.limit')"
          :placeholder="t('agentWallet.noLimit')"
          :suffix="ticker"
          inputmode="decimal"
          maxlength="24"
          persistent-placeholder
          hide-details
          :error="!!purchaseError"
          autocomplete="off"
          :disabled="!purchaseReady"
          variant="outlined"
          density="comfortable"
        />
        <p class="t-caption" :class="{ 'text-error': purchaseError }" :role="purchaseError ? 'alert' : undefined" data-test="agent-limit-note">
          {{ t(purchaseError || 'agentWallet.limitHint') }}
        </p>
      </section>
    </v-card-text>
    <v-card-actions class="agent-settings-actions">
      <GButton v-if="app" tier="destructive" :disabled="busy" data-test="agent-settings-remove" @click="$emit('remove', app.id)">
        {{ t('agentWallet.settings.removeApp') }}
      </GButton>
      <v-spacer />
      <GButton tier="tertiary" :disabled="busy" @click="$emit('close')">{{ t('common.cancel') }}</GButton>
      <GButton tier="primary" :disabled="busy || !changed" data-test="agent-settings-save" @click="save">{{ t('common.save') }}</GButton>
    </v-card-actions>
  </BaseDialog>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef } from 'vue';
import { AGENT_PAIRING_NAME_MAX, AGENT_ROUTE_AUTO_PUSH_MS } from '@/chrome/agentBridge/config';
import type { LinkState } from '@/chrome/agentBridge/link';
import { AGENT_SCOPE_KEYS, type AgentScopes, DEFAULT_SCOPES, type PairingView } from '@/chrome/agentBridge/pairings';
import { currencyTickerNow } from '@/modules/market/composables/useNativeCurrency';
import { requestSettingsTabOnLoad } from '@/services/notify/notifyStorage';
import type { Checkout } from '@/services/agent/x402';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import GSegmented, { type GSegmentedOption } from '@/shared/components/GSegmented/GSegmented.vue';
import InfoTooltip from '@/shared/components/InfoTooltip.vue';
import i18n, { getLocaleCode } from '@/plugins/i18n';
import { useTranslation } from '@/shared/composables/useTranslation';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import { stepDialogHeight } from '@/shared/dialogs/stepDialogHeight';
import { baseUnitsToDecimalString } from '@/shared/utils/amount';
import AgentPermissions from './AgentPermissions.vue';
import { AgentAccessError, type AgentAccessStatus, createAgentAccessClient, type ProposalsState } from './agentAccessClient';
import { type AskChoice, askOptions, askReason, COIN_DECIMALS, type LimitsDraft, limitsDraft, limitsOf, purchaseUnits } from './agentSettings';
import { networkNames } from './useAgentAccess';

/** One height for both uses and every wallet, so the dialog never changes size and its buttons never move. */
const HEIGHT = stepDialogHeight(760);
type From = 'same' | 'own';

const props = defineProps<{
  status: AgentAccessStatus;
  /** The paired app whose settings these are. Absent: the settings for all apps. */
  app?: PairingView & { link: LinkState; label: string };
  /** Which wallet the app reads, as the apps list says it. */
  walletLine?: string;
  /** More may be given: the connector runs and the wallet these settings are for is open and unlocked. */
  canGrant: boolean;
  /** Payment requests are offered for the open wallet: their permission, their limits, where they ask. */
  proposals: boolean;
  /** The x402 checkout is offered for the open wallet: its purchase limit is set here. */
  checkout: boolean;
  /** The open wallet is on a network the registry names an x402 network for: the permission may be offered. */
  checkoutNetwork: boolean;
}>();
const emit = defineEmits<{
  close: [];
  /** Something was saved: the page reads the connector's state again. */
  saved: [];
  remove: [id: string];
}>();

const { t } = useTranslation();
const client = createAgentAccessClient();
const walletId = computed(() => props.status.walletId);
/** The app is the open wallet's: only then can it follow that wallet's settings, or have payment settings at all. */
const mine = computed(() => !props.app || (walletId.value !== null && props.app.walletIds.includes(walletId.value)));
const ticker = computed(currencyTickerNow);

const busy = ref(false);
const error = ref('');
let disposed = false;
onBeforeUnmount(() => { disposed = true; });

// ── Name ──
const name = ref(props.app?.name ?? '');
const nameChanged = computed(() => !!props.app && props.status.naming === true && name.value.trim() !== (props.app.name ?? ''));

// ── Permissions ──
/**
 * Whether the app uses the permissions for all apps now. A pairing that says nothing has its own.
 * So does, here, an app of a wallet that is not open: its wallet's permissions for all apps are
 * not known to this page, and what it holds can still be narrowed, which makes them its own.
 */
const followed = props.app?.shared === true && mine.value && !!props.status.sharedScopes;
const permissions = ref<From>(followed ? 'same' : 'own');
// The settings for all apps are opened only for a wallet that has a set (the page sees to it).
const scopes = reactive<AgentScopes>({ ...(props.app?.scopes ?? props.status.sharedScopes ?? DEFAULT_SCOPES) });
const following = computed(() => !!props.app && permissions.value === 'same');
const shownScopes = computed<AgentScopes>(() => (following.value && props.status.sharedScopes ? props.status.sharedScopes : scopes));
// Should the wallet close under the open dialog, its set is gone a moment before the dialog is: nothing reads as changed then.
const heldScopes = computed<AgentScopes>(() => props.app?.scopes ?? props.status.sharedScopes ?? scopes);
const scopesEdited = computed(() => AGENT_SCOPE_KEYS.some(key => scopes[key] !== heldScopes.value[key]));
const scopesChanged = computed(() => (props.app
  ? following.value !== followed || (!following.value && scopesEdited.value)
  : scopesEdited.value));
function setScope(scope: keyof AgentScopes, on: boolean) {
  scopes[scope] = on;
}
const sameOrOwn = (part: string): GSegmentedOption<From>[] => [
  { value: 'same', label: t('agentWallet.settings.same'), dataTest: `${part}-same` },
  { value: 'own', label: t('agentWallet.settings.own'), dataTest: `${part}-own` },
];
const permissionChoices = computed(() => sameOrOwn('permissions'));
const limitChoices = computed(() => sameOrOwn('limits'));

// ── Payment requests: where they ask, and their limits (the worker's `AGENT_PROPOSALS`) ──
const pay = shallowRef<ProposalsState>();
const loading = ref(false);
const loadError = ref(false);
const own = computed(() => (props.app ? pay.value?.apps?.[props.app.id] : undefined));

const ask = ref<AskChoice>('same');
let askSaved: AskChoice = 'same';
const askChoices = computed(() => (pay.value?.route ? askOptions(pay.value.route, t, !!props.app) : []));
const askHelp = computed(() => {
  const mode = ask.value === 'same' ? pay.value?.route?.mode : ask.value;
  if (!mode) return '';
  return mode === 'auto' ? t('agentWallet.route.help.auto', { seconds: AGENT_ROUTE_AUTO_PUSH_MS / 1000 }) : t(`agentWallet.route.help.${mode}`);
});
const reason = computed(() => (pay.value?.route
  ? askReason(pay.value.route, t, items => networkNames(items, 'conjunction', getLocaleCode(i18n.locale)))
  : ''));
const askChanged = computed(() => !!pay.value?.route && pay.value.supported && ask.value !== askSaved);
/** Settings, on the Security tab, where Remote signing pairs a phone. */
function openRemoteSigning() {
  emit('close');
  void requestSettingsTabOnLoad({ tab: 'security' });
}

const limitsFrom = ref<From>('own');
let limitsFromSaved: From = 'own';
const limits = reactive<LimitsDraft>({ perPayment: '', perDay: '', recipients: '' });
let limitsSaved: LimitsDraft = { perPayment: '', perDay: '', recipients: '' };
const limitsError = ref('');
/** An app that uses the limits for all apps is shown those, and changes them in the settings for all apps. */
const limitsLocked = computed(() => !!props.app && limitsFrom.value === 'same');
const shownLimits = computed<LimitsDraft>(() => (limitsLocked.value ? limitsDraft(pay.value?.limits) : limits));
const limitsUnreadable = computed(() => (limitsLocked.value || !props.app ? pay.value?.limitsUnreadable === true : own.value?.limitsUnreadable === true));
function editLimits(field: keyof LimitsDraft, value: string) {
  limits[field] = value ?? '';
  limitsError.value = '';
}
const lines = (text: string): string => text.split('\n').map(line => line.trim()).filter(Boolean).join('\n');
const limitsEdited = computed(() => limits.perPayment.trim() !== limitsSaved.perPayment || limits.perDay.trim() !== limitsSaved.perDay
  || lines(limits.recipients) !== limitsSaved.recipients);
const limitsChanged = computed(() => {
  if (!pay.value) return false;
  if (limitsFrom.value !== limitsFromSaved) return true;
  // Limits that cannot be read are put right by saving them again, changed or not.
  return !limitsLocked.value && (limitsEdited.value || limitsUnreadable.value);
});

// ── The x402 purchase limit (the worker's `AGENT_RESEARCH`), in the settings for all apps only ──
const shop = shallowRef<Checkout>();
/** A stored limit that cannot be read may be set again without a loaded checkout; any other failure waits for a retry. */
const purchaseUnreadable = ref(false);
const purchase = ref('');
let purchaseSaved = '';
const purchaseError = ref('');
const purchaseReady = computed(() => !!shop.value || purchaseUnreadable.value);
const purchaseChanged = computed(() => purchaseReady.value && (purchase.value.trim() !== purchaseSaved || purchaseUnreadable.value));

const changed = computed(() => nameChanged.value || scopesChanged.value || askChanged.value || limitsChanged.value || purchaseChanged.value);

/** Reads what the worker holds and sets the fields from it. Asked once when the dialog opens, and again on Retry. */
async function load() {
  const id = walletId.value;
  if (id === null || !mine.value || loading.value) return;
  loading.value = true;
  loadError.value = false;
  try {
    if (props.proposals) {
      const next = await client.proposals(id, 'list');
      if (disposed) return;
      pay.value = next;
      const mineNow = props.app ? next.apps?.[props.app.id] : undefined;
      askSaved = props.app ? (mineNow?.askOn ?? 'same') : (next.route?.mode ?? 'same');
      ask.value = askSaved;
      limitsFromSaved = props.app && !mineNow?.limits && !mineNow?.limitsUnreadable ? 'same' : 'own';
      limitsFrom.value = limitsFromSaved;
      limitsSaved = limitsDraft(props.app ? mineNow?.limits : next.limits);
      // An app with no limits of its own (or none that can be read) starts "Its own" from the
      // limits for all apps: choosing it must never quietly mean "no limit".
      Object.assign(limits, props.app && !mineNow?.limits ? limitsDraft(next.limits) : limitsSaved);
    }
    if (!props.app && props.checkout) {
      try {
        const next = await client.checkout(id, 'checkout');
        if (disposed) return;
        shop.value = next;
        purchaseUnreadable.value = false;
        purchaseSaved = next.limit ? baseUnitsToDecimalString(next.limit, COIN_DECIMALS) : '';
        purchase.value = purchaseSaved;
      } catch (caught) {
        if (disposed) return;
        if (caught instanceof AgentAccessError && caught.code === 'LIMIT_UNREADABLE') {
          purchaseUnreadable.value = true;
          purchaseError.value = 'agentWallet.limitUnreadable';
        } else {
          throw caught;
        }
      }
    }
  } catch {
    if (!disposed) loadError.value = true;
  } finally {
    loading.value = false;
  }
}
onMounted(load);

function failure(caught: unknown): string {
  switch (caught instanceof AgentAccessError ? caught.code : '') {
    case 'NOT_AVAILABLE':
      return t('settings.agentAccess.unavailable');
    case 'NOT_ENABLED':
      return t('settings.agentAccess.switchedOff');
    case 'WRONG_WALLET':
      return t('settings.agentAccess.errors.wrongWallet');
    case 'BAD_NAME':
      return t('settings.agentAccess.errors.badName', { count: AGENT_PAIRING_NAME_MAX });
    case 'LIMIT_UNREADABLE':
      return t('agentWallet.limitUnreadable');
    default:
      return t('common.somethingWentWrong');
  }
}

/**
 * Saves what changed, and nothing else. What protects comes first: an app's limits and where it
 * asks are in place before a permission is given, so it never proposes under settings the owner
 * was about to change. Every value is checked here before anything is sent, and by the worker
 * again. On a failure the dialog stays open with what was typed, and says so.
 */
async function save() {
  if (busy.value || !changed.value) return;
  error.value = '';
  const id = walletId.value;
  const nextLimits = limitsChanged.value && !limitsLocked.value ? limitsOf(limits) : undefined;
  if (nextLimits === null) {
    limitsError.value = 'agentWallet.proposals.limitsInvalid';
    return;
  }
  const nextPurchase = purchaseChanged.value ? purchaseUnits(purchase.value) : null;
  if (nextPurchase === undefined) {
    purchaseError.value = 'agentWallet.limitInvalid';
    return;
  }
  busy.value = true;
  let sent = false;
  try {
    const app = props.app;
    if (app && nameChanged.value) {
      sent = true;
      await client.setName(app.id, name.value.trim());
    }
    if (id !== null && limitsChanged.value) {
      sent = true;
      await client.proposals(id, 'limits', app ? { pairingId: app.id, limits: limitsLocked.value ? null : nextLimits } : { limits: nextLimits });
    }
    if (id !== null && askChanged.value) {
      sent = true;
      await client.proposals(id, 'askOn', app
        ? { pairingId: app.id, mode: ask.value === 'same' ? null : ask.value }
        : { mode: ask.value === 'same' ? null : ask.value });
    }
    if (id !== null && purchaseChanged.value) {
      sent = true;
      await client.checkout(id, 'limit', { limit: nextPurchase });
    }
    if (scopesChanged.value) {
      sent = true;
      if (!app) await client.setSharedScopes({ ...scopes });
      else if (following.value) await client.followShared(app.id);
      // Leaving the permissions for all apps sends every permission, so the app's own are exactly
      // what the dialog showed; a change to an app's own sends only what changed.
      else await client.setScopes(app.id, followed ? { ...scopes } : Object.fromEntries(AGENT_SCOPE_KEYS.filter(key => scopes[key] !== app.scopes[key]).map(key => [key, scopes[key]])));
    }
    emit('saved');
    emit('close');
  } catch (caught) {
    if (disposed) return;
    error.value = failure(caught);
    // Part of it may have been saved before the failure: the page reads the state again.
    if (sent) emit('saved');
  } finally {
    busy.value = false;
  }
}
</script>

<style scoped>
.agent-settings {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-5);
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: var(--g-s-2) var(--g-s-3) var(--g-s-3);
}
.part {
  display: grid;
  gap: var(--g-s-2);
  min-width: 0;
}
.part-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--g-s-2);
}
.part h3,
.part p {
  margin: 0;
  color: var(--g-text-2);
}
.limit-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--g-s-3);
}
/* Room for two lines: the longest text (Auto) wraps, and nothing below may move when it is chosen. */
.route-help {
  min-height: 2.8em;
}
.route-reason {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--g-s-2);
  min-height: 1.4em;
  color: var(--g-text-2);
}
.agent-settings-actions {
  flex: none;
  padding: var(--g-s-3);
}
.g-mono {
  overflow-wrap: anywhere;
}
@media (max-width: 640px) {
  .limit-fields {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--g-s-2);
  }
}
</style>
