import type { DustPolicyEvent, PolicyEventVault } from '../dust/historyEvents';
/**
 * What one transaction did to the vault, worked out on this device from the transaction itself:
 * its outputs as its own bytes list them, and its inputs as the transactions that created them
 * say (an input counts only when its creating transaction hashes to the id it names). A chain
 * data provider says which transactions touched the vault's address, and nothing more: no amount,
 * direction or counterparty here comes from a provider's summary. Pure.
 */
import { Cardano, Serialization } from '@cardano-sdk/core';
import { blake2b } from '@cardano-sdk/crypto';
import { HexBlob } from '@cardano-sdk/util';
import { readPublicMessage } from '@/shared/utils/cip20';
import { auxiliaryHash } from '@/shared/utils/cip20Cbor';
import { ed25519 } from '@noble/curves/ed25519';
import { hexToBytes } from '@/shared/gerovault/cbor';
import type { ValueView } from '@/shared/gerovault/decode';
import { outputRef, type OutputRef } from '@/shared/utils/provenInputs';

/**
 * - `received`: the vault spent nothing and got something (a deposit);
 * - `sent`: the vault spent, and something went to an address that is not the vault's;
 * - `moved`: the vault spent and everything came back to it (a consolidation): only the fee left;
 * - `unknown`: an input could not be proven, so who paid cannot be said. Nothing is guessed.
 */
export type LedgerKind = 'received' | 'sent' | 'moved' | 'unknown';

/** Whose address it is, as far as this device can tell: the vault's, this wallet's own, or somebody else's. */
export type LedgerParty = 'vault' | 'wallet' | 'external';

export interface LedgerOutput {
  readonly index: number;
  readonly address: string;
  readonly party: LedgerParty;
  readonly value: ValueView;
}

export interface LedgerInput {
  readonly txId: string;
  readonly index: number;
  /** Absent when the creating transaction could not be read: the input is named, and nothing else is said of it. */
  readonly address?: string;
  readonly party?: LedgerParty;
  readonly value?: ValueView;
}

export interface LedgerEntry {
  readonly dustEvent?: DustPolicyEvent;
  readonly publicMessage?: readonly string[];
  readonly txHash: string;
  readonly kind: LedgerKind;
  /**
   * What the row shows, without a sign: what arrived (`received`), what went to others (`sent`),
   * nothing (`moved`). Undefined for `unknown`.
   */
  readonly amount?: ValueView;
  /** Who sent it (`received`) or the first address paid (`sent`); the vault itself for `moved`. */
  readonly counterparty?: { readonly address: string; readonly party: LedgerParty };
  /** Other addresses paid, beyond the first. */
  readonly more: number;
  readonly fee: bigint;
  /** The vault spent in this transaction, so the fee came out of it. */
  readonly feeFromVault: boolean;
  readonly inputs: readonly LedgerInput[];
  readonly outputs: readonly LedgerOutput[];
  /** What the vault's own inputs held, and what its outputs hold: its balance moved by the difference. */
  readonly left: ValueView;
  readonly arrived: ValueView;
  /** Rewards the transaction withdrew (GV-34's Rewards filter). Absent: none. */
  readonly withdrawnLovelace?: bigint;
  /** Certificates and governance votes in the transaction (GV-34's Policy filter). Absent: none. */
  readonly certificates?: number;
  readonly votes?: number;
  /** What the certificates and votes are about, for the row's chip: staking, governance, or both. Absent: neither. */
  readonly policyAreas?: readonly LedgerPolicyArea[];
  /** A donation to the treasury in the transaction's body. Absent: none. */
  readonly donationLovelace?: bigint;
  /**
   * The key hashes whose witness in the transaction verifies over its id (`verifiedSigners`): who
   * signed it, as the chain holds it. Absent: not read.
   */
  readonly signers?: readonly string[];
}

export type LedgerPolicyArea = 'staking' | 'governance';

/** A vote, a DRep or a committee certificate is governance; a stake key or a pool certificate is staking. One can be both. */
function policyAreasOf(certificateTypes: readonly string[], votes: number): LedgerPolicyArea[] {
  const governance = votes > 0 || certificateTypes.some(type => /Vote|Representative|Committee/.test(type));
  const staking = certificateTypes.some(type => /Stake|Pool|^(Un)?RegistrationCertificate$/.test(type));
  return [...(staking ? ['staking' as const] : []), ...(governance ? ['governance' as const] : [])];
}

export interface LedgerContext {
  readonly dustVault?: PolicyEventVault;
  /** The vault's base address, bech32. */
  readonly vaultAddress: string;
  /** The stake key hash of the open wallet's own account, when known: an address under it is "this wallet". */
  readonly ownStakeKeyHash?: string;
}

function valueOf(value: Cardano.Value): ValueView {
  const tokens = [...(value.assets ?? new Map<Cardano.AssetId, bigint>())]
    .filter(([, quantity]) => quantity !== 0n)
    .map(([id, quantity]) => ({ policyId: String(Cardano.AssetId.getPolicyId(id)), assetNameHex: String(Cardano.AssetId.getAssetName(id)), quantity }));
  return { lovelace: value.coins, tokens };
}

/** The sum of values, tokens merged by policy and name, in the order first seen. */
export function sumValues(values: readonly ValueView[]): ValueView {
  let lovelace = 0n;
  const tokens = new Map<string, { policyId: string; assetNameHex: string; quantity: bigint }>();
  for (const value of values) {
    lovelace += value.lovelace;
    for (const token of value.tokens) {
      const key = `${token.policyId}.${token.assetNameHex}`;
      const held = tokens.get(key);
      tokens.set(key, { policyId: token.policyId, assetNameHex: token.assetNameHex, quantity: (held?.quantity ?? 0n) + token.quantity });
    }
  }
  return { lovelace, tokens: [...tokens.values()] };
}

/** The stake key hash an address is under, for a base address with a key stake part; undefined otherwise. */
export function stakeKeyHashOf(address: string): string | undefined {
  try {
    const credential = Cardano.Address.fromString(address)?.asBase()?.getStakeCredential();
    return credential && credential.type === Cardano.CredentialType.KeyHash ? String(credential.hash) : undefined;
  } catch {
    return undefined;
  }
}

function partyOf(address: string, context: LedgerContext): LedgerParty {
  if (address === context.vaultAddress) return 'vault';
  if (context.ownStakeKeyHash !== undefined && stakeKeyHashOf(address) === context.ownStakeKeyHash) return 'wallet';
  return 'external';
}

/**
 * The key hashes (blake2b-224 of each key) whose vkey witness in `txCbor` is a valid signature over
 * the transaction id, sorted and once each. The id covers the body only, so a witness a provider
 * served is believed only once its signature checks here. Empty when the bytes are not
 * transaction `txHash`, or its scripts failed.
 */
export function verifiedSigners(txCbor: string, txHash: string): string[] {
  try {
    const tx = Serialization.Transaction.fromCbor(HexBlob(txCbor) as unknown as Serialization.TxCBOR);
    const id = String(tx.getId()).toLowerCase();
    if (id !== txHash.toLowerCase() || !tx.isValid()) return [];
    const message = hexToBytes(id) as Uint8Array;
    const signers = new Set<string>();
    for (const [vkey, signature] of tx.witnessSet().vkeys()?.toCore() ?? []) {
      try {
        if (!ed25519.verify(hexToBytes(String(signature)) as Uint8Array, message, hexToBytes(String(vkey)) as Uint8Array)) continue;
        signers.add(String(blake2b.hash(HexBlob(String(vkey)), 28)).toLowerCase());
      } catch {
        // A witness that does not read is no signer.
      }
    }
    return [...signers].sort();
  } catch {
    return [];
  }
}

/** The ids of the transactions that created `txCbor`'s inputs, or undefined when it is not transaction `txHash`. */
export function inputRefsOf(txCbor: string, txHash: string): OutputRef[] | undefined {
  const tx = readTransaction(txCbor, txHash);
  return tx?.body.inputs.map(input => outputRef(input));
}

function readTransaction(txCbor: string, txHash: string): Cardano.Tx | undefined {
  try {
    const tx = Serialization.Transaction.fromCbor(HexBlob(txCbor) as unknown as Serialization.TxCBOR);
    // Only the real transaction hashes to its id, and one whose scripts failed moved its collateral, not its outputs.
    if (String(tx.getId()).toLowerCase() !== txHash.toLowerCase() || !tx.isValid()) return undefined;
    const core = tx.toCore();
    // The id authenticates the body. Only display metadata bound to it by key 7.
    const auxiliary = tx.auxiliaryData();
    if (auxiliary && auxiliaryHash(auxiliary.toCbor()) !== core.body.auxiliaryDataHash) delete core.auxiliaryData;
    return core;
  } catch {
    return undefined;
  }
}

/**
 * The ledger entry of transaction `txHash`, read from `txCbor` and the proven outputs its inputs
 * spend (`proveOutputs`). Undefined when the bytes are not that transaction.
 */
export function ledgerEntry(txCbor: string, txHash: string, proven: ReadonlyMap<OutputRef, Cardano.TxOut>, context: LedgerContext, event?: DustPolicyEvent): LedgerEntry | undefined {
  const tx = readTransaction(txCbor, txHash);
  if (!tx) return undefined;

  const outputs: LedgerOutput[] = tx.body.outputs.map((out, index) => {
    const address = String(out.address);
    return { index, address, party: partyOf(address, context), value: valueOf(out.value) };
  });
  const inputs: LedgerInput[] = tx.body.inputs.map(input => {
    const source = proven.get(outputRef(input));
    const ref = { txId: String(input.txId).toLowerCase(), index: input.index };
    if (!source) return ref;
    const address = String(source.address);
    return { ...ref, address, party: partyOf(address, context), value: valueOf(source.value) };
  });

  const fromVault = inputs.filter(i => i.party === 'vault');
  const toVault = outputs.filter(o => o.party === 'vault');
  const left = sumValues(fromVault.map(i => i.value as ValueView));
  const arrived = sumValues(toVault.map(o => o.value));
  const withdrawnLovelace = (tx.body.withdrawals ?? []).reduce((sum, w) => sum + w.quantity, 0n);
  const certificates = tx.body.certificates?.length ?? 0;
  const votes = tx.body.votingProcedures?.length ?? 0;
  const policyAreas = policyAreasOf((tx.body.certificates ?? []).map(c => String(c.__typename)), votes);
  const donationLovelace = tx.body.donation ?? 0n;
  const publicMessage = readPublicMessage(tx.auxiliaryData?.blob);
  const dustEvent = event?.txId === txHash.toLowerCase() ? event : undefined;
  const base = {
    ...(dustEvent && { dustEvent }),
    ...(publicMessage && { publicMessage }),
    txHash: txHash.toLowerCase(), fee: tx.body.fee, feeFromVault: fromVault.length > 0, inputs, outputs, left, arrived,
    ...(withdrawnLovelace > 0n ? { withdrawnLovelace } : {}),
    ...(certificates > 0 ? { certificates } : {}),
    ...(votes > 0 ? { votes } : {}),
    ...(policyAreas.length > 0 ? { policyAreas } : {}),
    ...(donationLovelace > 0n ? { donationLovelace } : {}),
  };

  if (fromVault.length > 0) {
    // A mapping lock is neither an external payment nor a token leaving the vault.
    // Keep it in outputs and the net balance change, alongside the actual network fee.
    const paid = outputs.filter(o => o.party !== 'vault' && o.index !== dustEvent?.registrationOutput);
    if (paid.length === 0) {
      return { ...base, kind: 'moved', amount: { lovelace: 0n, tokens: [] }, counterparty: { address: context.vaultAddress, party: 'vault' }, more: 0 };
    }
    const addresses = [...new Set(paid.map(o => o.address))];
    return { ...base, kind: 'sent', amount: sumValues(paid.map(o => o.value)), counterparty: { address: paid[0].address, party: paid[0].party }, more: addresses.length - 1 };
  }
  // The vault spent nothing only if every input is known not to be its own.
  if (inputs.some(i => i.party === undefined)) return { ...base, kind: 'unknown', more: 0 };
  const sender = inputs[0];
  return {
    ...base,
    kind: 'received',
    amount: arrived,
    ...(sender?.address !== undefined && sender.party !== undefined ? { counterparty: { address: sender.address, party: sender.party } } : {}),
    more: 0,
  };
}
