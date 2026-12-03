/**
 * Proposing a vault's governance action where it is chosen (the design canvas, "Vault governance"):
 * the vote-delegate dialog, the action's vote card and Become a DRep build the transaction, show
 * the approval sheet in place, and this owner signs there with the spending password or PassKey
 * (`VaultSignPanel`). The proposal then goes to the co-owners through the vault's room, with this
 * owner's signature, and the host shows its signers.
 *
 * The same steps as the spend page, in the same order: the bundle is reviewed on this device
 * (`reviewBundle`), the worker signs only the bundle on screen (`requestVaultWitnessFile`), the
 * witness is verified before it goes anywhere, and the proposal service seals it for the room.
 *
 * Where that cannot happen here (this wallet signs on a device, or the vault has no room), the
 * built transaction opens on the spend page instead, with this owner's signature kept if it was
 * made: nothing is lost and nothing is sent.
 *
 * Never log `password` or key bytes.
 */
import { computed, ref, shallowRef, type ComputedRef, type Ref } from 'vue';
import { useRouter } from 'vue-router';
import type { UnsignedTxBundle, VaultWitnessFile } from '@/modules/gerovault/contracts';
import { GEROVAULT_PROPOSAL_ROUTE, GEROVAULT_SPEND_ROUTE } from '@/modules/gerovault/gerovaultRoutes';
import { useProposalClient, type ProposalDetail } from '@/modules/gerovault/proposals/proposalClient';
import { proposalErrorText } from '@/modules/gerovault/proposals/proposalModel';
import { vaultUtxos } from '@/modules/gerovault/spend/buildSpend';
import { buildVaultStake, type VaultStakeAction } from '@/modules/gerovault/spend/buildStake';
import { createUnsignedBundle, signingFileText } from '@/modules/gerovault/spend/bundle';
import { errorText, needsPasswordToo } from '@/modules/gerovault/spend/display';
import { VaultSpendError } from '@/modules/gerovault/spend/errors';
import { reviewBundle, type SpendReview } from '@/modules/gerovault/spend/review';
import { signerSupport, type VaultSignerSupport } from '@/modules/gerovault/spend/signer';
import { assertOwnLedgerCanSign } from '@/modules/gerovault/ledger/proposerCheck';
import { requestVaultWitnessFile } from '@/modules/gerovault/spend/signClient';
import { spendSession, spendSessionKey, startSpendSession, updateSpendSession } from '@/modules/gerovault/spend/spendSession';
import type { VaultSpendLoad } from '@/modules/gerovault/spend/useVaultSpend';
import { addSignature, verifyWitnessFile } from '@/modules/gerovault/spend/witnesses';
import { useTranslation } from '@/shared/composables/useTranslation';

/** What the host passes from its `useVaultSpend`: one load of the vault, not a second. */
export interface GovProposalSpend {
  readonly load: Ref<VaultSpendLoad>;
  readonly wallet: ComputedRef<unknown>;
  readonly walletId: ComputedRef<number | null>;
  readonly currentSlot: ComputedRef<number | null>;
  readonly protocolParameters: ComputedRef<unknown>;
}

export type GovProposalPhase = 'idle' | 'building' | 'ready' | 'signing' | 'proposed';

export interface PreparedGovProposal {
  /** The governance action built here; absent for a bundle built elsewhere (a payout part). */
  readonly action?: VaultStakeAction;
  readonly bundle: UnsignedTxBundle;
  readonly review: SpendReview;
  /** The memo the proposal carries, and the spend page's `?pool=` name. */
  readonly memo: string;
}

export function useVaultGovProposal(spend: GovProposalSpend) {
  const router = useRouter();
  const proposals = useProposalClient();
  const { t } = useTranslation();

  const phase = ref<GovProposalPhase>('idle');
  const prepared = shallowRef<PreparedGovProposal | null>(null);
  const proposed = shallowRef<ProposalDetail | null>(null);
  const error = ref<string | null>(null);
  /** A PassKey wallet that also set a spending password: its panel then asks for both. */
  const passwordToo = ref(false);

  const ready = computed(() => (spend.load.value.status === 'ready' ? spend.load.value : null));
  const support = computed<VaultSignerSupport>(() => signerSupport(spend.wallet.value as Parameters<typeof signerSupport>[0]));
  /** This wallet signs in the page (a recovery phrase or a PassKey); a hardware wallet goes to the spend page. */
  const signsHere = computed(() => support.value === 'software' || support.value === 'passkey' || support.value === 'ledger');

  function reset(): void {
    phase.value = 'idle';
    prepared.value = null;
    proposed.value = null;
    error.value = null;
    passwordToo.value = false;
  }

  /** Builds and reviews `action`. The sheet shows `prepared.review`; nothing is signed yet. */
  async function prepare(action: VaultStakeAction, memo: string): Promise<boolean> {
    const current = ready.value;
    if (!current || phase.value === 'building' || phase.value === 'signing') return false;
    phase.value = 'building';
    prepared.value = null;
    proposed.value = null;
    error.value = null;
    try {
      const params = spend.protocolParameters.value as Parameters<typeof buildVaultStake>[0]['protocolParameters'] | null;
      const slot = spend.currentSlot.value;
      if (!params || slot === null) throw new VaultSpendError('PARAMS_UNAVAILABLE', 'Not synced');
      const utxos = vaultUtxos(await current.reader.utxos(current.context.baseAddress), current.context);
      const built = await buildVaultStake({ context: current.context, utxos, action, protocolParameters: params, currentSlot: slot });
      const bundle = await createUnsignedBundle(current.context, built, current.reader.txCbor);
      await assertOwnLedgerCanSign(spend.wallet.value as Parameters<typeof signerSupport>[0], current.context, [bundle]);
      const review = await reviewBundle(bundle, current.context, { currentSlot: slot, knownVaults: current.knownVaults });
      prepared.value = Object.freeze({ action, bundle, review, memo });
      phase.value = 'ready';
      return true;
    } catch (e) {
      error.value = errorText(e, t);
      phase.value = 'idle';
      return false;
    }
  }

  /** A bundle built elsewhere (a payout part), reviewed here as `prepare` reviews its own. */
  async function prepareBundle(bundle: UnsignedTxBundle, memo: string): Promise<boolean> {
    const current = ready.value;
    if (!current || phase.value === 'building' || phase.value === 'signing') return false;
    phase.value = 'building';
    prepared.value = null;
    proposed.value = null;
    error.value = null;
    try {
      const review = await reviewBundle(bundle, current.context, { currentSlot: spend.currentSlot.value, knownVaults: current.knownVaults });
      prepared.value = Object.freeze({ bundle, review, memo });
      phase.value = 'ready';
      return true;
    } catch (e) {
      error.value = errorText(e, t);
      phase.value = 'idle';
      return false;
    }
  }

  /** The prepared transaction on the spend page, this owner's signature kept when given. */
  async function openOnSpendPage(file?: VaultWitnessFile): Promise<void> {
    const current = ready.value;
    const id = spend.walletId.value;
    const p = prepared.value;
    if (!current || id === null || !p) return;
    const key = spendSessionKey(id, current.context.vaultId);
    startSpendSession(key, p.bundle);
    if (file) {
      const verified = await verifyWitnessFile(file, p.bundle, current.context);
      const session = spendSession(key);
      if (session) updateSpendSession(key, { collection: addSignature(session.collection, verified).collection });
    }
    await router.push({ name: GEROVAULT_SPEND_ROUTE, params: { vaultId: current.context.vaultId }, query: p.action ? { stake: p.action.kind, pool: p.memo } : {} });
  }

  /**
   * Signs the prepared transaction with this wallet's vault key and proposes it with that signature.
   * `rootKeyBytes`: a PassKey wallet's root key, opened in this page; wiped here whatever happens.
   * Without a room, the signed transaction opens on the spend page (its signing-file path).
   */
  async function signAndPropose(password: string, rootKeyBytes?: Uint8Array): Promise<ProposalDetail | null> {
    const keyBytes = rootKeyBytes ? Array.from(rootKeyBytes) : undefined;
    rootKeyBytes?.fill(0);
    const current = ready.value;
    const id = spend.walletId.value;
    const p = prepared.value;
    try {
      if (!current || id === null || !p || phase.value !== 'ready' || p.review.status !== 'ready' || p.review.txId !== p.bundle.txId) return null;
      phase.value = 'signing';
      error.value = null;
      let file: VaultWitnessFile;
      try {
        file = await requestVaultWitnessFile({
          walletId: id,
          vaultId: current.context.vaultId,
          bundle: p.bundle,
          ...(password ? { password } : {}),
          ...(keyBytes ? { privateKeyBytes: keyBytes } : {}),
        });
        // Checked here before it leaves the page, as the spend page checks it.
        await verifyWitnessFile(file, p.bundle, current.context);
      } catch (e) {
        passwordToo.value = passwordToo.value || needsPasswordToo(e);
        error.value = needsPasswordToo(e) ? t('gerovault.spend.sign.passkeyPasswordToo') : errorText(e, t);
        phase.value = 'ready';
        return null;
      }
      try {
        const detail = await proposals.propose(id, current.context.vaultId, { bundle: p.bundle, memo: p.memo, witnessFile: signingFileText(file) });
        proposed.value = detail;
        phase.value = 'proposed';
        return detail;
      } catch (e) {
        if ((e as { code?: unknown } | null)?.code === 'NO_ROOM') {
          await openOnSpendPage(file);
          return null;
        }
        error.value = proposalErrorText(e, t);
        phase.value = 'ready';
        return null;
      }
    } finally {
      keyBytes?.fill(0);
    }
  }

  /** The proposal's own page (its signers, Share, Revoke), as the spend page opens it once sent. */
  async function openProposal(): Promise<void> {
    const current = ready.value;
    const detail = proposed.value;
    if (current && detail) await router.push({ name: GEROVAULT_PROPOSAL_ROUTE, params: { vaultId: current.context.vaultId, proposalId: detail.proposalId } });
  }

  return { phase, prepared, proposed, error, passwordToo, support, signsHere, prepare, prepareBundle, signAndPropose, openOnSpendPage, openProposal, reset };
}
