/**
 * The vault screen's state, shared by its shell (`GerovaultVault.vue`) and its tabs
 * (`GerovaultTabPanel.vue`): the shell loads the record and the chain once and provides them.
 */
import { computed, inject, provide, ref, watch, type ComputedRef, type InjectionKey, type Ref, type ShallowRef } from 'vue';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import { walletStore } from '@/stores/walletStore';
import { mappingValidatorFor } from '@/modules/gerovault/dust/mappingValidator';
import type { HistoryProposal } from '@/modules/gerovault/history/historyDisplay';
import { stakeKeyHashOf, type LedgerContext } from '@/modules/gerovault/history/ledger';
import { useHistoryProposals } from '@/modules/gerovault/history/useHistoryProposals';
import { useHistoryNotes } from '@/modules/gerovault/history/useHistoryNotes';
import type { NoteView } from '@/modules/gerovault/proposals/proposalClient';
import { useVaultLedger, type VaultLedger } from '@/modules/gerovault/history/useVaultLedger';
import { useFundingVerifier, useVaultLinking } from './context';
import { useVaultChain, type VaultChainTarget } from './useVaultChain';
import { useVaultRecord, type VaultReadState } from './useVaults';
import { vaultFacts, type VaultFacts } from './vaultFacts';
import { cosignerChecks, fundingState, type CosignerCheck, type FundingState, type VaultLinking } from './verification';

export interface VaultView {
  readonly vaultId: Ref<string>;
  readonly walletId: ComputedRef<number | undefined>;
  readonly state: Ref<VaultReadState>;
  readonly record: ShallowRef<VaultRecord | undefined>;
  /** Undefined when the record is missing or its scripts do not read as a vault. */
  readonly facts: ComputedRef<VaultFacts | undefined>;
  readonly checks: ComputedRef<readonly CosignerCheck[]>;
  /** Undefined while it is being worked out. */
  readonly funding: Ref<FundingState | undefined>;
  /** Where the owners' devices stand, for the wording of a blocked deposit banner. */
  readonly linking: Ref<VaultLinking>;
  readonly chain: ReturnType<typeof useVaultChain>;
  /** What each transaction of the history did to the vault, worked out on this device. */
  readonly ledger: VaultLedger;
  /** The proposals this device holds for the vault, by the id of their transaction. */
  readonly proposalsByTx: ShallowRef<ReadonlyMap<string, HistoryProposal>>;
  /** The owners' notes on the vault's transactions (GV-114), by transaction id. */
  readonly notesByTx: ShallowRef<ReadonlyMap<string, readonly NoteView[]>>;
  readonly reloadNotes: () => Promise<void>;
  /** This device can post this wallet's note to the vault's room. */
  readonly canAddNote: Ref<boolean>;
  readonly reload: () => Promise<void>;
  /** Takes a record the store just returned (after accept or update). */
  readonly replace: (next: VaultRecord) => void;
}

export const GEROVAULT_VAULT_VIEW: InjectionKey<VaultView> = Symbol('gerovault.vaultView');

/** Loads the vault the route names and provides it to the tabs. */
export function provideVaultView(vaultId: Ref<string>): VaultView {
  const { state, record, reload, replace, walletId } = useVaultRecord(vaultId);
  const facts = computed(() => (record.value ? vaultFacts(record.value) : undefined));
  const checks = computed(() => (record.value && facts.value ? cosignerChecks(record.value, facts.value.participants) : []));
  const target = computed<VaultChainTarget | undefined>(() =>
    record.value && facts.value ? { network: record.value.network, address: facts.value.addresses.base } : undefined);
  const chain = useVaultChain(target);
  const ledgerContext = computed<LedgerContext | undefined>(() => {
    if (!facts.value) return undefined;
    const own = (walletStore.loggedWallet as { baseAddress?: unknown } | null | undefined)?.baseAddress;
    const ownStakeKeyHash = typeof own === 'string' ? stakeKeyHashOf(own) : undefined;
    const network = record.value?.network;
    return {
      vaultAddress: facts.value.addresses.base,
      ...(network && mappingValidatorFor(network) ? { dustVault: { network, stakeScriptHash: facts.value.stake.hash } } : {}),
      ...(ownStakeKeyHash ? { ownStakeKeyHash } : {}),
    };
  });
  const ledger = useVaultLedger(chain.history, chain.reader, ledgerContext);
  const acceptedVaultId = computed(() => (record.value?.status === 'accepted' ? record.value.vaultId : undefined));
  const proposalsByTx = useHistoryProposals(walletId, acceptedVaultId, chain.history);
  const { notesByTx, canAdd: canAddNote, reload: reloadNotes } = useHistoryNotes(walletId, acceptedVaultId, chain.history);
  const verifier = useFundingVerifier();
  const linkingOf = useVaultLinking();
  const funding = ref<FundingState | undefined>(undefined);
  const linking = ref<VaultLinking>('none');
  let generation = 0;
  watch(record, async row => {
    const mine = ++generation;
    funding.value = undefined;
    if (!row) return;
    const answer = await fundingState(row, verifier);
    // Only the wording of a blocked banner needs it.
    const devices = answer.verified ? 'done' : await linkingOf(row).catch(() => 'none' as const);
    if (mine !== generation) return;
    funding.value = answer;
    linking.value = devices;
  }, { immediate: true });

  const view: VaultView = { vaultId, walletId, state, record, facts, checks, funding, linking, chain, ledger, proposalsByTx, notesByTx, reloadNotes, canAddNote, reload, replace };
  provide(GEROVAULT_VAULT_VIEW, view);
  return view;
}

export function useVaultView(): VaultView | undefined {
  return inject(GEROVAULT_VAULT_VIEW, undefined);
}
