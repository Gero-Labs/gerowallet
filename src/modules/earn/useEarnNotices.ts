import { computed } from 'vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { formatLovelaceAsAda2, formatTokenQuantity } from '@/shared/utils/format';
import { walletStore } from '@/stores/walletStore';
import networks from '@/utils/networks';
import { EARN_HOME } from './earnNav';
import { useEarnActions, type EarnClaimId } from './useEarnActions';

/** A claim as the bell shows it. */
export interface EarnNotice {
  id: EarnClaimId;
  icon: string;
  title: string;
  /** The amounts, or the product's name when its amount is not known here. */
  body: string;
  unread: boolean;
}

/** What waits to be claimed or withdrawn on Earn, as rows for the notifications bell. */
export function useEarnNotices() {
  const { t } = useTranslation();
  const { claims, unreadClaims, staking, cashback, dropsRows, markRead } = useEarnActions();

  function describe(id: EarnClaimId): Pick<EarnNotice, 'icon' | 'title' | 'body'> {
    const amounts = (rows: { amount: string; name: string }[]) => rows.map((row) => t('earn.drops.amount', row)).join(', ');
    switch (id) {
      case 'staking': {
        const action = staking.value;
        const name = networks.resolveCurrencySymbol(walletStore.loggedWallet?.chain, walletStore.loggedWallet?.network);
        return {
          icon: 'mdi-finance',
          title: t(action?.kind === 'locked' ? 'earn.hub.staking.locked' : 'earn.bell.staking'),
          body: action && action.kind !== 'start' ? amounts([{ amount: formatLovelaceAsAda2(action.lovelace), name }]) : '',
        };
      }
      case 'cashback':
        return {
          icon: 'mdi-shopping-outline',
          title: t('earn.bell.cashback'),
          body: amounts(cashback.value.map((c) => ({ amount: formatTokenQuantity(c.amount, 6), name: c.symbol }))),
        };
      case 'realfi':
        return { icon: 'mdi-sprout-outline', title: t('earn.bell.realfi'), body: 'RealFi' };
      case 'drops':
        return { icon: 'mdi-sprout-outline', title: t('earn.bell.drops'), body: amounts(dropsRows.value) };
    }
  }

  const notices = computed<EarnNotice[]>(() => claims.value.map(({ id, unread }) => ({ id, unread, ...describe(id) })));

  /** The dashboard page a claim is made on. Rewards that wait for a vote delegate go to Earn, whose card leads on. */
  function pathOf(id: EarnClaimId): string {
    if (id === 'staking') return staking.value?.kind === 'locked' ? EARN_HOME : '/staking';
    return id === 'cashback' ? '/cashback' : `${EARN_HOME}?tab=${id}`;
  }

  return { notices, unread: unreadClaims, pathOf, markRead };
}
