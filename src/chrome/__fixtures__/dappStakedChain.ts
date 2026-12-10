// Synthetic FluidTokens-shaped transactions for the pool check specs (dappStakedPool.spec.ts,
// dappStakedPoolGate.spec.ts). Their ids are computed from their own bodies, so they pass the
// hash check exactly as a real one does. Test helpers only.
import { Cardano, Serialization } from '@cardano-sdk/core';
import { Hash28ByteBase16 } from '@cardano-sdk/crypto';
import { proofNameOf } from '../dappStakedPool';

export const CONFIG_SCRIPT = '66994f43c47764fc3fdedec722c9b00b6fad18c6ebe7d6829d8a53bb';
export const POOL_POLICY = 'bdda596c88f334673c6da8804b133d447f4218a7a8d4dfa372e8a187';
export const POOL_NAME = '7b9fcb72be695c9c2627d3b5c523ea217ec10e59e553669ae1f499f963433b01';
export const PROOF_POLICY = '6cbe83f55737c61f654d5e8f7a0c04fb6e208e76aaa0a7dc4519d36e';
export const STAKING_SCRIPT = 'feaa5db64fbf8e2ec9d9913af3ceac45139ae0ca608966412eadb4f1';

export function lookup(map: Record<string, string>) {
  return (txId: string) => map[txId];
}

export const KEY_HASH = '11'.repeat(28);

export function scriptAddress(scriptHash: string, stakeKeyHash?: string): Cardano.PaymentAddress {
  const payment = { hash: Hash28ByteBase16(scriptHash), type: Cardano.CredentialType.ScriptHash };
  if (!stakeKeyHash) {
    return Cardano.EnterpriseAddress.fromCredentials(Cardano.NetworkId.Mainnet, payment).toAddress().toBech32() as Cardano.PaymentAddress;
  }
  return Cardano.BaseAddress.fromCredentials(
    Cardano.NetworkId.Mainnet,
    payment,
    { hash: Hash28ByteBase16(stakeKeyHash), type: Cardano.CredentialType.KeyHash },
  ).toAddress().toBech32() as Cardano.PaymentAddress;
}

/** Where the ledger puts `ref` among `inputs`: sorted by tx id, then index (a spend redeemer's index). */
export function sortedIndexOf(inputs: { txId: string; index: number }[], ref: { txId: string; index: number }): number {
  const sorted = [...inputs].sort((a, b) => (a.txId === b.txId ? a.index - b.index : a.txId < b.txId ? -1 : 1));
  return sorted.findIndex((i) => i.txId === ref.txId && i.index === ref.index);
}

/** A redeemer for `purpose` at `index` (of the sorted inputs, for a spend). */
export function redeemer(purpose: Cardano.RedeemerPurpose, index: number): Cardano.Redeemer {
  return { purpose, index, data: 0n, executionUnits: { memory: 1, steps: 1 } };
}

/**
 * `spends`: the inputs a spend redeemer names (as the ledger requires for a Plutus script input),
 * in that order; `raw`: more redeemers as they are.
 */
export function makeTx(
  inputs: { txId: string; index: number }[],
  outputs: Cardano.TxOut[],
  mint?: [string, bigint][],
  spends: { txId: string; index: number }[] = [],
  raw: Cardano.Redeemer[] = [],
): { id: string; cbor: string } {
  const redeemers: Cardano.Redeemer[] = [
    ...spends.map((ref) => redeemer(Cardano.RedeemerPurpose.spend, sortedIndexOf(inputs, ref))),
    ...raw,
  ];
  const tx = Serialization.Transaction.fromCore({
    id: '00'.repeat(32) as Cardano.TransactionId,
    body: {
      inputs: inputs.map((i) => ({ txId: i.txId as Cardano.TransactionId, index: i.index })),
      outputs,
      fee: 200_000n,
      ...(mint ? { mint: assets(mint) } : {}),
    },
    witness: { signatures: new Map(), ...(redeemers.length ? { redeemers } : {}) },
  });
  return { id: String(tx.getId()), cbor: String(tx.toCbor()) };
}

export function assets(entries: [string, bigint][]): Cardano.TokenMap {
  return new Map(entries.map(([unit, qty]) => [unit as Cardano.AssetId, qty]));
}

/** A config tx paying `configAssets` to `configAt` as output 0, then a stake spending it at `index`. */
export function scenario(opts: {
  configAt?: string;
  configAssets?: [string, bigint][];
  stakeInputIndex?: number;
  extraInputs?: { txId: string; index: number }[];
  mint?: [string, bigint][];
} = {}) {
  const config = makeTx(
    [{ txId: '22'.repeat(32), index: 0 }],
    [{
      address: opts.configAt ? scriptAddress(opts.configAt) : scriptAddress(CONFIG_SCRIPT),
      value: { coins: 3_000_000n, assets: assets(opts.configAssets ?? [[`${POOL_POLICY}${POOL_NAME}`, 1n]]) },
    }],
  );
  const index = opts.stakeInputIndex ?? 0;
  // The pad outputs give the config tx enough outputs for a high index, without changing output 0.
  const configWithPad = index > 0
    ? makeTx([{ txId: '22'.repeat(32), index: 0 }], [
      ...Array.from({ length: index }, () => ({ address: scriptAddress(KEY_HASH), value: { coins: 1_000_000n } })),
      {
        address: opts.configAt ? scriptAddress(opts.configAt) : scriptAddress(CONFIG_SCRIPT),
        value: { coins: 3_000_000n, assets: assets(opts.configAssets ?? [[`${POOL_POLICY}${POOL_NAME}`, 1n]]) },
      },
    ])
    : config;
  const configRef = { txId: configWithPad.id, index };
  const proofName = proofNameOf(configRef);
  const position: Cardano.TxOut = {
    address: scriptAddress(STAKING_SCRIPT, KEY_HASH),
    value: { coins: 2_000_000n, assets: assets([[`${PROOF_POLICY}${proofName}`, 1n]]) },
  };
  const stake = makeTx([configRef, ...(opts.extraInputs ?? [])], [position], opts.mint ?? [[`${PROOF_POLICY}${proofName}`, 1n]]);
  const utxo: Cardano.Utxo = [{ txId: stake.id as Cardano.TransactionId, index: 0, address: position.address }, position];
  const txs = { [stake.id]: stake.cbor, [configWithPad.id]: configWithPad.cbor };
  return { configRef, proofName, utxo, txs, cbor: lookup(txs) };
}


export function positionOut(proofName: string, coins: bigint, at = STAKING_SCRIPT): Cardano.TxOut {
  return { address: scriptAddress(at, KEY_HASH), value: { coins, assets: assets([[`${PROOF_POLICY}${proofName}`, 1n]]) } };
}

export interface Hop {
  extraInputs?: { txId: string; index: number }[];
  extraOutputs?: Cardano.TxOut[];
  mint?: [string, bigint][];
  /** Spend redeemers: for the extra inputs named here, and for the position unless `holderRedeemer` is false. */
  spends?: { txId: string; index: number }[];
  holderRedeemer?: boolean;
  /** The position spent last in body order instead of first. */
  holderLast?: boolean;
  /** Redeemers added as they are. */
  redeemers?: Cardano.Redeemer[];
}

export function moved(base: ReturnType<typeof scenario>, hops: number, hop: (k: number) => Hop = () => ({})) {
  const txs: Record<string, string> = { ...base.txs };
  const refs = [`${base.utxo[0].txId}#0`];
  let prev = { txId: String(base.utxo[0].txId), index: 0 };
  let utxo = base.utxo;
  for (let k = 1; k <= hops; k++) {
    const out = positionOut(base.proofName, 2_000_000n + BigInt(k));
    const { extraInputs = [], extraOutputs = [], mint, spends, holderRedeemer = true, holderLast = false, redeemers = [] } = hop(k);
    const inputs = holderLast ? [...extraInputs, prev] : [prev, ...extraInputs];
    const redeemed = spends ? [...(holderRedeemer ? [prev] : []), ...spends] : [];
    const tx = makeTx(inputs, [out, ...extraOutputs], mint, redeemed, redeemers);
    txs[tx.id] = tx.cbor;
    prev = { txId: tx.id, index: 0 };
    refs.unshift(`${tx.id}#0`);
    utxo = [{ txId: tx.id as Cardano.TransactionId, index: 0, address: out.address }, out];
  }
  return { utxo, proofName: base.proofName, txs, refs, configRef: base.configRef };
}

/** An output somewhere, made by its own transaction: returns the out-ref and the bytes. */
export function madeOutput(out: Cardano.TxOut, seed: string) {
  const tx = makeTx([{ txId: seed.repeat(32), index: 0 }], [out]);
  return { ref: { txId: tx.id, index: 0 }, txs: { [tx.id]: tx.cbor } };
}

