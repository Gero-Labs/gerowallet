import { computed, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { geroStore } from '@/stores/geroStore';
import { walletDisplayName } from '@/shared/utils/walletAccount';
import i18n, { getLocaleCode } from '@/plugins/i18n';
import { AGENT_MAX_PAIRINGS, AGENT_PAIRING_NAME_MAX } from '@/chrome/agentBridge/config';
import type { LinkState } from '@/chrome/agentBridge/link';
import type { AgentScopes, PairingView } from '@/chrome/agentBridge/pairings';
import type { ActivityEntry } from '@/chrome/agentBridge/activity';
import { AgentAccessError, type AgentAccessStatus, createAgentAccessClient } from './agentAccessClient';

/**
 * Network names as one phrase a sentence can carry, in the page's language: "Mainnet and Preprod"
 * (`conjunction`) or "Mainnet or Preprod" (`disjunction`).
 */
export function networkNames(networks: readonly string[], type: 'conjunction' | 'disjunction', locale: string): string {
  return new Intl.ListFormat(locale, { style: 'long', type }).format(networks);
}

// A switch changed in the open Settings dialog must also refresh the page underneath.
const settingsChanged = ref(0);

export function useAgentAccess(dashboard = false) {
  const { t } = useTranslation();
  const client = createAgentAccessClient();
  const root = useTemplateRef<{ $el?: HTMLElement } | HTMLElement>('root');
  const flag = computed(() => featureFlagsStore.isAgentAccessEnabled() === true);
  const status = shallowRef<AgentAccessStatus | null>(null);
  const busy = ref<string | null>(null);
  const errorCode = ref<string | null>(null);
  const setup = shallowRef<{ id: string; code: string } | null>(null);
  const openActivity = ref<string | null>(null);
  const entries = shallowRef<Record<string, ActivityEntry[]>>({});
  const now = ref(Date.now());
  const unavailable = ref(false);
  const incomplete = ref(false);
  let poll: ReturnType<typeof setTimeout> | undefined;
  let revision = 0;
  let disposed = false;

  const locale = () => getLocaleCode(i18n.locale);
  /** "Mainnet and Preprod": the networks the connector serves. */
  const networkList = computed(() => networkNames(status.value?.networks ?? [], 'conjunction', locale()));
  /** "Mainnet or Preprod": the wallet to open instead. */
  const networkChoice = computed(() => networkNames(status.value?.networks ?? [], 'disjunction', locale()));

  /** The connector answers only with Gero's flag and the person's switch both on. */
  const runs = computed(() => flag.value && status.value?.flag === true && status.value.enabled === true);

  /** Why no assistant can read anything right now; empty while the connector runs. */
  const offText = computed(() => {
    if (!status.value || runs.value) return '';
    return t(flag.value && status.value.flag ? 'settings.agentAccess.switchedOff' : 'settings.agentAccess.unavailable');
  });

  const errorText = computed(() => {
    switch (errorCode.value) {
      case null:
        return '';
      case 'TOO_MANY':
        return t('settings.agentAccess.errors.tooMany', { count: AGENT_MAX_PAIRINGS });
      case 'BAD_NAME':
        return t('settings.agentAccess.errors.badName', { count: AGENT_PAIRING_NAME_MAX });
      case 'NO_WALLET':
        return t('settings.agentAccess.errors.noWallet');
      case 'WRONG_WALLET':
        return t('settings.agentAccess.errors.wrongWallet');
      // The connector went off after this row last asked (the worker refuses pairing and more access).
      case 'NOT_AVAILABLE':
        return t('settings.agentAccess.unavailable');
      case 'NOT_ENABLED':
        return t('settings.agentAccess.switchedOff');
      case 'CHAIN_NOT_SUPPORTED':
      case 'NETWORK_NOT_ALLOWED':
        return t('settings.agentAccess.cannotPairHere', { networks: networkChoice.value });
      default:
        return t('common.somethingWentWrong');
    }
  });

  /**
   * Giving a pairing more to read needs the connector running and the pairing's own wallet open and
   * unlocked (the worker refuses it otherwise): a pairing of another wallet stays listed after a switch,
   * and must not be widened from the wallet that is open now. Taking a permission away, and Remove,
   * always work.
   */
  function canGrant(pairing: PairingView): boolean {
    const open = status.value?.walletId ?? null;
    return runs.value && open !== null && pairing.walletIds.includes(open);
  }

  /**
   * What a paired app is called: the name its owner gave it, else "Assistant <id>". The worker
   * tells a name only while the approval route is on, so with it off every app reads as before.
   */
  function appLabel(pairing: { id: string; name?: string | null }): string {
    return pairing.name || t('settings.agentAccess.pairingName', { id: pairing.id });
  }

  /** Which wallet a pairing reads, by the name the wallet list shows. */
  function walletLine(pairing: PairingView): string {
    const wallets = geroStore.wallets ?? {};
    const record = pairing.walletIds.map(id => wallets[id]).find(Boolean);
    return record
      ? t('settings.agentAccess.pairingWallet', { name: walletDisplayName(record, wallets) })
      : t('settings.agentAccess.pairingWalletGone');
  }

  function linkText(link: LinkState): string {
    switch (link) {
      case 'connected':
        return t('settings.agentAccess.link.connected');
      case 'connecting':
        return t('settings.agentAccess.link.connecting');
      case 'outdated':
        return t('settings.agentAccess.link.outdated', { version: status.value?.bridge.recommended ?? '' });
      case 'refused':
        return t('settings.agentAccess.link.refused');
      default:
        return t('settings.agentAccess.link.waiting');
    }
  }

  function formatDate(at: number): string {
    return new Date(at).toLocaleString(getLocaleCode(i18n.locale), { dateStyle: 'medium', timeStyle: 'short' });
  }

  // A stale poll must never restore a removed pairing or overwrite a just-saved scope.
  // Only the dashboard needs every log. Settings reads a single log on demand.
  async function refresh() {
    if (disposed || (dashboard && !flag.value)) return;
    const request = ++revision;
    try {
      const next = await client.status();
      if (request !== revision) return;
      const ids = next.pairings.map(p => p.id);
      if (openActivity.value && !ids.includes(openActivity.value)) openActivity.value = null;
      const wanted = dashboard ? ids : ids.filter(id => id === openActivity.value);
      const logs = await Promise.all(wanted.map(async id => [id, (await client.activity(id)).entries] as const)).catch(
        () => null
      );
      if (request !== revision) return;
      status.value = next;
      unavailable.value = false;
      if (!runs.value || (setup.value && !ids.includes(setup.value.id))) setup.value = null;
      entries.value = Object.fromEntries(logs ?? []);
      incomplete.value = !logs;
      now.value = Date.now();
    } catch {
      if (request !== revision) return;
      status.value = null;
      unavailable.value = true;
      entries.value = {};
    }
  }

  async function run(label: string, work: () => Promise<void>) {
    if (busy.value || disposed) return;
    ++revision;
    busy.value = label;
    errorCode.value = null;
    try {
      await work();
      settingsChanged.value++;
    } catch (error) {
      errorCode.value = error instanceof AgentAccessError ? error.code : 'SERVER';
    } finally {
      await refresh();
      busy.value = null;
    }
  }

  /**
   * Something was saved past `run` (a settings dialog sends its own requests): no poll that
   * started before it may put the old state back, and the state is read again now.
   */
  async function changed() {
    ++revision;
    settingsChanged.value++;
    await refresh();
  }

  async function toggle(on: boolean) {
    if (on && !(flag.value && status.value?.flag)) return;
    return run('toggle', async () => {
      await client.setEnabled(on);
    });
  }

  async function pair() {
    if (!runs.value || !status.value?.canPair || setup.value) return;
    return run('pair', async () => {
      const result = await client.pair();
      // Keep the one-time code in the live page only, never in the store or log.
      if (!disposed && runs.value) setup.value = { id: result.pairing.id, code: result.code };
    });
  }

  function remove(id: string) {
    return run(`remove:${id}`, async () => {
      await client.remove(id);
    });
  }

  /** Gives a paired app the name the owner typed; an empty one takes its name away. */
  function rename(id: string, name: string) {
    return run(`rename:${id}`, async () => {
      await client.setName(id, name);
    });
  }

  async function setScope(pairing: PairingView, scope: keyof AgentScopes, on: boolean) {
    if (on && !canGrant(pairing)) return;
    return run('scope', async () => {
      await client.setScopes(pairing.id, { [scope]: on });
    });
  }

  function onScreen() {
    const el = root.value instanceof HTMLElement ? root.value : root.value?.$el;
    return document.visibilityState === 'visible' && !!el && el.offsetParent !== null;
  }

  function schedulePoll() {
    poll = setTimeout(async () => {
      // The flag mirror in the worker can trail the page. Keep checking until
      // they agree, even if the user switch is off.
      const behind = !status.value || status.value.flag !== flag.value;
      if (!busy.value && onScreen()) {
        if (status.value?.enabled || behind || incomplete.value) await refresh();
        else if (dashboard) now.value = Date.now();
      }
      if (!disposed) schedulePoll();
    }, 3000);
  }

  function resume() {
    if (!busy.value && onScreen()) void refresh();
  }

  watch(settingsChanged, () => {
    if (!busy.value) void refresh();
  });
  watch(flag, () => {
    void refresh();
  });
  onMounted(() => {
    void refresh();
    schedulePoll();
    document.addEventListener('visibilitychange', resume);
  });
  onBeforeUnmount(() => {
    ++revision;
    disposed = true;
    clearTimeout(poll);
    setup.value = null;
    document.removeEventListener('visibilitychange', resume);
  });

  return {
    flag,
    status,
    runs,
    busy,
    setup,
    errorText,
    offText,
    networkList,
    networkChoice,
    canGrant,
    appLabel,
    walletLine,
    linkText,
    formatDate,
    toggle,
    pair,
    remove,
    rename,
    setScope,
    changed,
    refresh,
    unavailable,
    incomplete,
    now,
    entries,
    openActivity,
  };
}
