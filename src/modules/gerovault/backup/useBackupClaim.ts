/**
 * A backup holder's claim (GV-71), as a state machine for its dialog:
 *
 *   loading → before (the date has not come: nothing to sign) | ready
 *   ready → planned (the transactions, built and reviewed) → signing → submitting → done
 *   any → error (with the reason the screen names)
 *
 * Every read goes to the independent reader (Koios), the current slot is the network's clock, this
 * wallet's signature comes from the worker (which holds the claim to the date again), other backup
 * holders' signatures come as witness files, and each transaction goes out through the same
 * reader. No step reads or writes a Gero service.
 *
 * A claim that needs several backup holders is built once, by one of them: the others open its
 * signing files here (`openBundles`), see each transaction as this device decodes it, sign, and
 * save their witness files (`exportWitness`) for whoever submits.
 */
import { computed, ref, shallowRef } from 'vue';
import { Cardano } from '@cardano-sdk/core';
import { Hash28ByteBase16 } from '@cardano-sdk/crypto';
import { backupPathSlotAt, type VaultNetwork } from '@/shared/gerovault';
import type { UnsignedTxBundle, VaultRecord, VaultWitnessFile } from '@/modules/gerovault/contracts';
import { reviewBundle, type SpendReview, type SpendReviewReady } from '@/modules/gerovault/spend/review';
import { backupSpendContextOf, type VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import { bundleFileName, checkBundleForVault, parseUnsignedBundle, signingFileText } from '@/modules/gerovault/spend/bundle';
import { needsPasswordToo } from '@/modules/gerovault/spend/display';
import { addSignature, assembleTransaction, emptyCollection, parseWitnessFile, signingProgress, verifyWitnessFile, witnessFileName, type SignatureCollection } from '@/modules/gerovault/spend/witnesses';
import { VaultSpendError } from '@/modules/gerovault/spend/errors';
import type { IndependentChainReader } from '@/modules/gerovault/chain/koiosChainReader';
import { planClaim, type ClaimRefusal, type ClaimStake } from './claim';

export type ClaimPhase = 'loading' | 'before' | 'ready' | 'planning' | 'planned' | 'signing' | 'submitting' | 'done' | 'error';

/**
 * What the screen says went wrong. `password_too`: a PassKey wallet that also set a spending
 * password types it too; `bundle`: a signing file that is not one of this vault's claims.
 */
export type ClaimError = ClaimRefusal | 'unreadable' | 'not_backup_holder' | 'refused' | 'sign_failed' | 'password_too' | 'witness' | 'bundle' | 'submit';

/** One transaction of the claim, built here or opened from another backup holder's signing file. */
export interface ClaimTx {
  readonly bundle: UnsignedTxBundle;
  /** This device's review of it, held to the date: what the sheet shows. */
  readonly review: SpendReviewReady;
  /** It ends the vault's staking: sent last. */
  readonly endsStaking: boolean;
}

export interface ClaimDeps {
  readonly record: VaultRecord;
  readonly walletId: number;
  readonly reader: IndependentChainReader;
  /** This wallet's witness file for a claim bundle (`requestVaultWitnessFile`). */
  readonly sign: (input: { walletId: number; vaultId: string; bundle: UnsignedTxBundle; password?: string; privateKeyBytes?: number[] }) => Promise<VaultWitnessFile>;
  /** The address the claim goes to unless the user types another: this wallet's own. */
  readonly ownAddress: string;
  readonly now?: () => number;
}

export interface ClaimHoldings {
  readonly lovelace: bigint;
  readonly tokens: number;
  readonly utxoCount: number;
  readonly stake: ClaimStake;
}

export function useBackupClaim(deps: ClaimDeps) {
  const now = deps.now ?? (() => Date.now());
  const network = deps.record.network as VaultNetwork;
  const clockSlot = () => backupPathSlotAt(network, now()) ?? -1;

  const phase = ref<ClaimPhase>('loading');
  const error = ref<{ code: ClaimError; detail?: string } | null>(null);
  const context = shallowRef<VaultSpendContext | null>(null);
  const holdings = shallowRef<ClaimHoldings | null>(null);
  const destination = ref(deps.ownAddress);
  const batches = shallowRef<readonly ClaimTx[]>([]);
  /** `built`: planned on this device; `opened`: another backup holder's signing files. */
  const source = ref<'built' | 'opened' | null>(null);
  const collections = shallowRef<readonly SignatureCollection[]>([]);
  /** This wallet's own witness file for each transaction, once signed: what `exportWitness` saves. */
  const ownFiles = shallowRef<readonly (VaultWitnessFile | undefined)[]>([]);
  /** The last attempt said this PassKey wallet also needs its spending password. */
  const passwordToo = ref(false);
  const submitted = shallowRef<readonly string[]>([]);
  /** The slot every claim transaction starts at: at or after the date's. */
  const validFrom = ref<number | null>(null);
  let utxos: Awaited<ReturnType<IndependentChainReader['utxos']>> = [];

  const fail = (code: ClaimError, detail?: string) => {
    error.value = { code, ...(detail ? { detail } : {}) };
    phase.value = 'error';
  };
  const detailOf = (e: unknown) => (e instanceof VaultSpendError ? e.detail ?? e.code : e instanceof Error ? e.message : undefined);

  async function load(): Promise<void> {
    phase.value = 'loading';
    error.value = null;
    let ctx: VaultSpendContext;
    try {
      ctx = await backupSpendContextOf(deps.record);
    } catch {
      return fail('not_backup_holder');
    }
    context.value = ctx;
    // Before the date nothing is read or offered: there is nothing to sign.
    if (ctx.backupAfterSlot === undefined || clockSlot() < ctx.backupAfterSlot) {
      phase.value = 'before';
      return;
    }
    try {
      const [read, stake] = await Promise.all([deps.reader.utxos(ctx.baseAddress), deps.reader.account(rewardAddressOf(ctx))]);
      utxos = read;
      let lovelace = 0n;
      const tokens = new Set<string>();
      for (const [, output] of read) {
        lovelace += BigInt(output.value.coins);
        for (const id of output.value.assets?.keys() ?? []) tokens.add(String(id));
      }
      holdings.value = { lovelace, tokens: tokens.size, utxoCount: read.length, stake };
      phase.value = 'ready';
    } catch (e) {
      fail('unreadable', detailOf(e));
    }
  }

  async function prepare(): Promise<void> {
    const ctx = context.value;
    if (!ctx || phase.value !== 'ready' || !holdings.value) return;
    phase.value = 'planning';
    try {
      const protocolParameters = await deps.reader.protocolParameters();
      const currentSlot = clockSlot();
      const plan = await planClaim({ context: ctx, utxos, destination: destination.value.trim(), protocolParameters, currentSlot, stake: holdings.value.stake, txCbor: deps.reader.txCbor });
      if (plan.ok !== true) {
        if (plan.reason === 'destination') {
          error.value = { code: 'destination' };
          phase.value = 'ready';
          return;
        }
        return fail(plan.reason, detailOf(plan.error));
      }
      // The sheet this device shows, held to the date: the same check the worker makes before it signs.
      const planned: ClaimTx[] = [];
      for (const batch of plan.batches) {
        const review = await reviewBundle(batch.bundle, ctx, { currentSlot });
        if (review.status !== 'ready') return fail('refused', refusalCodes(review));
        planned.push({ bundle: batch.bundle, review, endsStaking: batch.endsStaking });
      }
      take(planned, 'built');
      validFrom.value = plan.invalidBefore;
      error.value = null;
      phase.value = 'planned';
    } catch (e) {
      fail('unreadable', detailOf(e));
    }
  }

  function take(txs: readonly ClaimTx[], from: 'built' | 'opened'): void {
    batches.value = txs;
    source.value = from;
    collections.value = txs.map(tx => emptyCollection(tx.bundle));
    ownFiles.value = txs.map(() => undefined);
  }

  /**
   * Another backup holder's claim, opened from its signing files (one per transaction): each read as
   * a file is read, held to this vault and to the date, and reviewed on this device before anything
   * is offered to sign. The files of one claim may come in several picks; the one that ends staking
   * is kept last. Nothing is opened over a claim built here.
   */
  async function openBundles(texts: readonly string[]): Promise<boolean> {
    const ctx = context.value;
    const opening = phase.value === 'ready' || (phase.value === 'planned' && source.value === 'opened');
    if (!ctx || !opening || texts.length === 0) return false;
    const currentSlot = clockSlot();
    const next: ClaimTx[] = source.value === 'opened' ? [...batches.value] : [];
    try {
      for (const text of texts) {
        const bundle = parseUnsignedBundle(text);
        checkBundleForVault(bundle, ctx);
        if (next.some(tx => tx.bundle.txId === bundle.txId)) continue;
        const review = await reviewBundle(bundle, ctx, { currentSlot });
        if (review.status !== 'ready') {
          error.value = { code: 'refused', detail: refusalCodes(review) };
          return false;
        }
        next.push({ bundle, review, endsStaking: review.stake.certificates.some(c => c.kind === 'stake_deregistration') });
      }
    } catch (e) {
      error.value = { code: 'bundle', ...(detailOf(e) ? { detail: detailOf(e) } : {}) };
      return false;
    }
    // Staking ends last, as the claim's builder orders it; otherwise in the order the files came.
    const ordered = [...next.filter(tx => !tx.endsStaking), ...next.filter(tx => tx.endsStaking)];
    const kept = new Map(batches.value.map((tx, i) => [tx.bundle.txId, { collection: collections.value[i], file: ownFiles.value[i] }]));
    batches.value = ordered;
    source.value = 'opened';
    collections.value = ordered.map(tx => kept.get(tx.bundle.txId)?.collection ?? emptyCollection(tx.bundle));
    ownFiles.value = ordered.map(tx => kept.get(tx.bundle.txId)?.file);
    const starts = ordered.map(tx => tx.review.invalidBefore).filter((slot): slot is number => slot !== null);
    validFrom.value = starts.length > 0 ? Math.max(...starts) : null;
    // The field shows where the opened claim pays: it was chosen by the holder who built it.
    const paid = ordered.flatMap(tx => tx.review.outputs.filter(o => o.kind !== 'change').map(o => o.address));
    if (paid.length > 0) destination.value = paid[0];
    error.value = null;
    phase.value = 'planned';
    return true;
  }

  const progress = computed(() => (context.value ? collections.value.map(c => signingProgress(c, context.value as VaultSpendContext)) : []));
  const complete = computed(() => progress.value.length > 0 && progress.value.every(p => p.complete));
  const signedHere = computed(() => {
    const self = context.value?.self.credential;
    return collections.value.length > 0 && collections.value.every(c => c.signatures.some(s => s.signer.credential === self));
  });

  /** This wallet signs every transaction of the claim. */
  async function signHere(password: string, rootKeyBytes?: Uint8Array): Promise<void> {
    const ctx = context.value;
    if (!ctx || phase.value !== 'planned') return;
    phase.value = 'signing';
    try {
      const next = [...collections.value];
      const files = [...ownFiles.value];
      for (let i = 0; i < batches.value.length; i++) {
        const bundle = batches.value[i].bundle;
        if (files[i]) continue;
        const file = await deps.sign({
          walletId: deps.walletId,
          vaultId: ctx.vaultId,
          bundle,
          ...(password ? { password } : {}),
          ...(rootKeyBytes ? { privateKeyBytes: Array.from(rootKeyBytes) } : {}),
        });
        next[i] = addSignature(next[i], await verifyWitnessFile(file, bundle, ctx)).collection;
        files[i] = file;
        // Kept as each one is signed: a failure further on keeps what is already signed.
        collections.value = [...next];
        ownFiles.value = [...files];
      }
      phase.value = 'planned';
      error.value = null;
      passwordToo.value = false;
    } catch (e) {
      phase.value = 'planned';
      if (needsPasswordToo(e)) {
        passwordToo.value = true;
        error.value = { code: 'password_too' };
      } else {
        error.value = { code: 'sign_failed', ...(detailOf(e) ? { detail: detailOf(e) } : {}) };
      }
    } finally {
      rootKeyBytes?.fill(0);
    }
  }

  /** Another backup holder's witness file, for whichever transaction it signs. */
  async function importWitness(text: string): Promise<boolean> {
    const ctx = context.value;
    if (!ctx) return false;
    try {
      const file = parseWitnessFile(text);
      const i = batches.value.findIndex(b => b.bundle.txId === file.txId);
      if (i < 0) throw new Error('other transaction');
      const verified = await verifyWitnessFile(file, batches.value[i].bundle, ctx);
      const next = [...collections.value];
      next[i] = addSignature(next[i], verified).collection;
      collections.value = next;
      error.value = null;
      return true;
    } catch (e) {
      error.value = { code: 'witness', ...(detailOf(e) ? { detail: detailOf(e) } : {}) };
      return false;
    }
  }

  /** This wallet's witness file for one transaction, for the backup holder who submits. */
  function exportWitness(i: number): { name: string; text: string } | null {
    const file = ownFiles.value[i];
    return file ? { name: witnessFileName(file), text: signingFileText(file) } : null;
  }

  /** The signing bundle of one transaction, for a backup holder who signs elsewhere. */
  function exportBundle(i: number): { name: string; text: string } | null {
    const batch = batches.value[i];
    return batch ? { name: bundleFileName(batch.bundle), text: signingFileText(batch.bundle) } : null;
  }

  /** Sends every transaction in order: the one that ends staking is last. */
  async function submitAll(): Promise<void> {
    const ctx = context.value;
    if (!ctx || !complete.value || (phase.value !== 'planned' && phase.value !== 'error')) return;
    phase.value = 'submitting';
    const sent = [...submitted.value];
    try {
      for (let i = sent.length; i < batches.value.length; i++) {
        const tx = assembleTransaction(batches.value[i].bundle, ctx, collections.value[i]);
        sent.push(await deps.reader.submit(tx));
        submitted.value = [...sent];
      }
      phase.value = 'done';
    } catch (e) {
      // What went out stays out: a retry sends the rest.
      error.value = { code: 'submit', ...(detailOf(e) ? { detail: detailOf(e) } : {}) };
      phase.value = 'error';
    }
  }

  return {
    phase, error, context, holdings, destination, batches, source, validFrom, collections, progress, complete, signedHere, passwordToo, submitted,
    load, prepare, openBundles, signHere, importWitness, exportBundle, exportWitness, submitAll,
  };
}

function refusalCodes(review: SpendReview): string {
  return review.status === 'refused' ? review.refusals.map(r => r.code).join(',') : '';
}

/** The vault's reward address, bech32, from its stake script hash. */
function rewardAddressOf(context: VaultSpendContext): string {
  return rewardAddress(context.networkId, context.stakeScriptHash);
}

function rewardAddress(networkId: 0 | 1, scriptHash: string): string {
  return Cardano.RewardAddress.fromCredentials(networkId, { type: Cardano.CredentialType.ScriptHash, hash: Hash28ByteBase16(scriptHash) }).toAddress().toBech32();
}
