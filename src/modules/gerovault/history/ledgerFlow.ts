/**
 * A vault ledger entry as the wallet's transaction flow diagram (`TxFlowDiagram`, `txFlow.ts`),
 * with the vault as "own". Pure.
 *
 * Only what this device proved is drawn with an amount: an input counts with its address and value
 * when its creating transaction was read (`ledger.ts`). Inputs it could not prove become ONE node
 * of kind `unchecked`, with their count and no amount, and then nothing is derived from a sum that
 * is not known (no deposit, no refund).
 *
 * With every input proven the lovelace balances exactly:
 *   inputs + rewards withdrawn + deposit returned = outputs + fee + donation + deposit paid.
 */
import { groupFlowIO, type FlowNode, type TxFlowModel } from '@/shared/utils/txFlow';
import type { ValueView } from '@/shared/gerovault/decode';
import { shortAddress, type Translate } from '@/modules/gerovault/proposals/proposalDisplay';
import type { HistoryNames } from './historyDisplay';
import type { LedgerEntry, LedgerParty } from './ledger';

/** The key of the node that stands for the inputs this device could not check. */
export const FLOW_UNCHECKED_KEY = 'in:unchecked';

/** A token's unit as the diagram names it: policy id and asset name, hex. */
export const flowUnit = (token: { readonly policyId: string; readonly assetNameHex: string }): string => `${token.policyId}${token.assetNameHex}`;

const rawOf = (address: string, value: ValueView) => ({
  address,
  // Decimal strings: the diagram's model holds numbers, and a bigint must not reach its arithmetic.
  amount: [
    { unit: 'lovelace', quantity: value.lovelace.toString() },
    ...value.tokens.map(token => ({ unit: flowUnit(token), quantity: token.quantity.toString() })),
  ],
});

const extra = (kind: FlowNode['kind'], lovelace: bigint): FlowNode =>
  ({ key: `src:${kind}`, kind, address: '', lovelace: Number(lovelace), count: 1, tokens: [] });

/** The addresses of `entry` that are the vault's. */
function vaultAddresses(entry: LedgerEntry): Set<string> {
  const own = new Set<string>();
  for (const io of [...entry.inputs, ...entry.outputs]) {
    if (io.party === 'vault' && io.address !== undefined) own.add(io.address);
  }
  return own;
}

/** How many inputs of `entry` this device could not prove. */
export function uncheckedInputs(entry: LedgerEntry): number {
  return entry.inputs.filter(input => input.address === undefined || input.value === undefined).length;
}

export function ledgerFlow(entry: LedgerEntry): TxFlowModel {
  const own = vaultAddresses(entry);
  const proven = entry.inputs.filter(input => input.address !== undefined && input.value !== undefined);
  const unchecked = entry.inputs.length - proven.length;

  const inputs = groupFlowIO('in', proven.map(input => rawOf(input.address as string, input.value as ValueView)), own);
  const outputs = groupFlowIO('out', entry.outputs.map(output => rawOf(output.address, output.value)), own);

  const rewards = entry.withdrawnLovelace ?? 0n;
  const donation = entry.donationLovelace ?? 0n;
  if (unchecked > 0) {
    inputs.push({ key: FLOW_UNCHECKED_KEY, kind: 'unchecked', address: '', lovelace: 0, count: unchecked, tokens: [] });
  }
  if (rewards > 0n) inputs.push(extra('rewards', rewards));

  if (entry.fee > 0n) outputs.push(extra('fee', entry.fee));
  if (donation > 0n) outputs.push(extra('donation', donation));

  if (unchecked === 0) {
    // What the inputs and withdrawals pay that no output, fee or donation accounts for is a
    // deposit; the other way round, a deposit coming back. Exact, so no threshold.
    const paidIn = proven.reduce((sum, input) => sum + (input.value as ValueView).lovelace, 0n) + rewards;
    const paidOut = entry.outputs.reduce((sum, output) => sum + output.value.lovelace, 0n) + entry.fee + donation;
    const gap = paidIn - paidOut;
    if (gap > 0n) outputs.push(extra('deposit', gap));
    if (gap < 0n) inputs.push(extra('refund', -gap));
  }

  return { inputs, outputs, collateralCount: 0, referenceInputCount: 0 };
}

export interface LedgerFlowLabels {
  /** A display name by address. */
  readonly labels: Record<string, string>;
  /** The line under a box's name, by the model's node key. */
  readonly subLabels: Record<string, string>;
  /** Addresses of the open wallet's own account, for their own colour. */
  readonly walletAddresses: readonly string[];
}

type TranslateCount = (key: string, count: number, params?: Record<string, unknown>) => string;

/**
 * What each box of `model` is called: the vault and this wallet by what they are, a vault that
 * migrated here or the one this vault moved to by its name, and anybody else by a short address
 * with "Sender" or "Recipient" under it. A contract keeps the diagram's own name and address.
 */
export function ledgerFlowLabels(entry: LedgerEntry, model: TxFlowModel, names: HistoryNames, t: Translate, tc: TranslateCount): LedgerFlowLabels {
  const parties = new Map<string, LedgerParty>();
  for (const io of [...entry.inputs, ...entry.outputs]) {
    if (io.address !== undefined && io.party !== undefined) parties.set(io.address, io.party);
  }
  const labels: Record<string, string> = {};
  const subLabels: Record<string, string> = {};

  const describe = (node: FlowNode, side: 'in' | 'out'): void => {
    if (!node.address) return;
    const party = parties.get(node.address);
    if (party === 'vault') {
      labels[node.address] = t('gerovault.history.flow.thisVault');
      subLabels[node.key] = side === 'in'
        ? tc('gerovault.history.flow.coinsHeld', node.count, { count: node.count })
        : t(entry.kind === 'sent' ? 'gerovault.history.flow.change' : entry.kind === 'moved' ? 'gerovault.history.flow.back' : 'gerovault.history.flow.intoVault');
      return;
    }
    if (party === 'wallet') {
      labels[node.address] = names.wallet;
      subLabels[node.key] = t('gerovault.history.flow.yourWallet');
      return;
    }
    const legacy = names.migratedFrom?.get(node.address);
    const successor = names.migratedTo?.address === node.address ? names.migratedTo.name : undefined;
    if (legacy !== undefined || successor !== undefined) {
      labels[node.address] = (legacy ?? successor) as string;
      subLabels[node.key] = legacy !== undefined ? t('gerovault.history.legacyAddress') : t('common.recipient');
      return;
    }
    if (node.kind !== 'other') return;
    labels[node.address] = shortAddress(node.address);
    subLabels[node.key] = t(side === 'in' ? 'gerovault.history.flow.sender' : 'common.recipient');
  };
  for (const node of model.inputs) describe(node, 'in');
  for (const node of model.outputs) describe(node, 'out');
  if (entry.feeFromVault) subLabels['src:fee'] = t('gerovault.history.flow.feeFromVault');

  return { labels, subLabels, walletAddresses: [...parties].filter(([, party]) => party === 'wallet').map(([address]) => address) };
}
