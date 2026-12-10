import { describe, it, expect } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { Hash28ByteBase16 } from '@cardano-sdk/crypto';
import { sha256 } from '@noble/hashes/sha2.js';
import { checkPoolPosition, proofNameOf, MAX_HOPS, MAX_TX_READS, type PoolCheck } from './dappStakedPool';
import type { DappStakingPools } from '@/utils/dappStakingDeployments';
import {
  FLUID_CONFIG_TX,
  FLUID_CONFIG_TX_CBOR,
  FLUID_STAKE_TX,
  FLUID_STAKE_TX_CBOR,
} from './__fixtures__/fluidtokensMainnet';
import * as MOVE from './__fixtures__/fluidtokensMainnetMove';

const CONFIG_SCRIPT = '66994f43c47764fc3fdedec722c9b00b6fad18c6ebe7d6829d8a53bb';
const POOL_POLICY = 'bdda596c88f334673c6da8804b133d447f4218a7a8d4dfa372e8a187';
const POOL_NAME = '7b9fcb72be695c9c2627d3b5c523ea217ec10e59e553669ae1f499f963433b01';
const PROOF_POLICY = '6cbe83f55737c61f654d5e8f7a0c04fb6e208e76aaa0a7dc4519d36e';
const PROOF_NAME = 'f86c92e6da16b0ee1ec5c3b552b379a6fd8c6f6bc050b1e4cf8ed1db6e0e8e1d';
const RECEIPT_POLICY = 'e1cc6498cdaa972c3dc7b374b6b7cc5e05fb0fe4955a4dd380e4ff0d';
const STAKING_SCRIPT = 'feaa5db64fbf8e2ec9d9913af3ceac45139ae0ca608966412eadb4f1';
const MINTED = { proofPolicy: PROOF_POLICY, receiptPolicy: RECEIPT_POLICY, scriptHash: STAKING_SCRIPT };

const POOLS: DappStakingPools = { configScriptHash: CONFIG_SCRIPT, poolNftPolicy: POOL_POLICY, poolNftNames: [POOL_NAME] };

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');

/** The verdict without the verified chain, for the cases that only care about the verdict. */
function short(result: PoolCheck): PoolCheck {
  return result.verdict === 'verified' ? ({ verdict: 'verified' } as PoolCheck) : result;
}

function checkPool(args: Parameters<typeof checkPoolPosition>[0]): PoolCheck {
  return short(checkPoolPosition(args));
}

function outputOf(cbor: string, index: number): Cardano.TxOut {
  return Serialization.Transaction.fromCbor(cbor as never).body().outputs()[index].toCore();
}

function lookup(map: Record<string, string>) {
  return (txId: string) => map[txId];
}

const realPosition = (): Cardano.Utxo => {
  const txOut = outputOf(FLUID_STAKE_TX_CBOR, 1);
  return [{ txId: FLUID_STAKE_TX as Cardano.TransactionId, index: 1, address: txOut.address }, txOut];
};

const bothTxs = { [FLUID_STAKE_TX]: FLUID_STAKE_TX_CBOR, [FLUID_CONFIG_TX]: FLUID_CONFIG_TX_CBOR };

describe('the mainnet fixtures', () => {
  it('are the transactions they claim to be, with the facts the specs rely on', () => {
    expect(String(Serialization.Transaction.fromCbor(FLUID_STAKE_TX_CBOR as never).getId())).toBe(FLUID_STAKE_TX);
    expect(String(Serialization.Transaction.fromCbor(FLUID_CONFIG_TX_CBOR as never).getId())).toBe(FLUID_CONFIG_TX);
    const config = outputOf(FLUID_CONFIG_TX_CBOR, 0);
    const payment = Cardano.Address.fromString(config.address)!.getProps().paymentPart!;
    expect(payment).toEqual({ type: Cardano.CredentialType.ScriptHash, hash: CONFIG_SCRIPT });
    expect(config.value.assets?.get(`${POOL_POLICY}${POOL_NAME}` as Cardano.AssetId)).toBe(1n);
    expect(realPosition()[1].value.assets?.get(`${PROOF_POLICY}${PROOF_NAME}` as Cardano.AssetId)).toBe(1n);
  });

  it('name the proof token sha256(byte(idx) ‖ txid) of the config input', () => {
    expect(proofNameOf({ txId: FLUID_CONFIG_TX, index: 0 })).toBe(PROOF_NAME);
  });
});

describe('checkPoolPosition on mainnet bytes', () => {
  it('verifies the real FluidTokens stake', () => {
    expect(checkPool({ position: realPosition(), proofName: PROOF_NAME, pools: POOLS, cbor: lookup(bothTxs), ...MINTED }))
      .toEqual({ verdict: 'verified' });
  });

  it('asks for the staking transaction first, then for the config input\'s creating transaction', () => {
    expect(checkPool({ position: realPosition(), proofName: PROOF_NAME, pools: POOLS, cbor: lookup({}), ...MINTED }))
      .toEqual({ verdict: 'need', txId: FLUID_STAKE_TX });
    expect(checkPool({
      position: realPosition(), proofName: PROOF_NAME, pools: POOLS, cbor: lookup({ [FLUID_STAKE_TX]: FLUID_STAKE_TX_CBOR }), ...MINTED,
    })).toEqual({ verdict: 'need', txId: FLUID_CONFIG_TX });
  });

  it('treats tampered bytes as missing, never as proof (and never as a final rejection)', () => {
    const tampered = FLUID_STAKE_TX_CBOR.replace(PROOF_NAME, PROOF_NAME.replace(/^f8/, 'f9'));
    expect(tampered).not.toBe(FLUID_STAKE_TX_CBOR);
    expect(checkPool({
      position: realPosition(), proofName: PROOF_NAME, pools: POOLS, cbor: lookup({ ...bothTxs, [FLUID_STAKE_TX]: tampered }), ...MINTED,
    })).toEqual({ verdict: 'need', txId: FLUID_STAKE_TX });
    expect(checkPool({
      position: realPosition(), proofName: PROOF_NAME, pools: POOLS,
      cbor: lookup({ ...bothTxs, [FLUID_CONFIG_TX]: FLUID_STAKE_TX_CBOR }), ...MINTED,
    })).toEqual({ verdict: 'need', txId: FLUID_CONFIG_TX });
    expect(checkPool({
      position: realPosition(), proofName: PROOF_NAME, pools: POOLS, cbor: lookup({ ...bothTxs, [FLUID_STAKE_TX]: 'zz' }), ...MINTED,
    })).toEqual({ verdict: 'need', txId: FLUID_STAKE_TX });
  });

  it('rejects a position whose reported output differs from the transaction\'s', () => {
    const [txIn, txOut] = realPosition();
    const inflated: Cardano.Utxo = [txIn, { ...txOut, value: { ...txOut.value, coins: txOut.value.coins + 1n } }];
    expect(checkPool({ position: inflated, proofName: PROOF_NAME, pools: POOLS, cbor: lookup(bothTxs), ...MINTED }))
      .toEqual({ verdict: 'rejected', reason: 'output-mismatch' });
  });

  it('rejects a position at an index the transaction did not create', () => {
    const [txIn, txOut] = realPosition();
    expect(checkPool({ position: [{ ...txIn, index: 7 }, txOut], proofName: PROOF_NAME, pools: POOLS, cbor: lookup(bothTxs), ...MINTED }))
      .toEqual({ verdict: 'rejected', reason: 'no-such-output' });
  });

  it('follows a proof name the stake did not mint back through its inputs, and rejects one that is not a name', () => {
    // No mint of that name: the token must have come from an input, so the first input's creating
    // transaction is asked for (the fixtures do not hold it).
    expect(checkPool({ position: realPosition(), proofName: 'ab'.repeat(32), pools: POOLS, cbor: lookup(bothTxs), ...MINTED }))
      .toEqual({ verdict: 'need', txId: '5c69a0745c2bc0e4d164f65667d106fe838bd87b86849df8060e7023d210e7d5' });
    expect(checkPool({ position: realPosition(), proofName: 'not hex', pools: POOLS, cbor: lookup(bothTxs), ...MINTED }))
      .toEqual({ verdict: 'rejected', reason: 'no-config-input' });
  });

  it('rejects a pool whose NFT name is not listed', () => {
    const pools = { ...POOLS, poolNftNames: ['00'.repeat(32)] };
    expect(checkPool({ position: realPosition(), proofName: PROOF_NAME, pools, cbor: lookup(bothTxs), ...MINTED }))
      .toEqual({ verdict: 'rejected', reason: 'not-a-pool' });
  });

  it('rejects a config input at another script', () => {
    const pools = { ...POOLS, configScriptHash: 'ee'.repeat(28) };
    expect(checkPool({ position: realPosition(), proofName: PROOF_NAME, pools, cbor: lookup(bothTxs), ...MINTED }))
      .toEqual({ verdict: 'rejected', reason: 'not-config-script' });
  });
});

// Synthetic transactions for the shapes no mainnet transaction has. Their ids are computed from
// their own bodies, so they pass the hash check exactly as a real one does.

const KEY_HASH = '11'.repeat(28);

function scriptAddress(scriptHash: string, stakeKeyHash?: string): Cardano.PaymentAddress {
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

function makeTx(
  inputs: { txId: string; index: number }[],
  outputs: Cardano.TxOut[],
  mint?: [string, bigint][],
): { id: string; cbor: string } {
  const tx = Serialization.Transaction.fromCore({
    id: '00'.repeat(32) as Cardano.TransactionId,
    body: {
      inputs: inputs.map((i) => ({ txId: i.txId as Cardano.TransactionId, index: i.index })),
      outputs,
      fee: 200_000n,
      ...(mint ? { mint: assets(mint) } : {}),
    },
    witness: { signatures: new Map() },
  });
  return { id: String(tx.getId()), cbor: String(tx.toCbor()) };
}

function assets(entries: [string, bigint][]): Cardano.TokenMap {
  return new Map(entries.map(([unit, qty]) => [unit as Cardano.AssetId, qty]));
}

/** A config tx paying `configAssets` to `configAt` as output 0, then a stake spending it at `index`. */
function scenario(opts: {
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

function check(s: ReturnType<typeof scenario>, pools: DappStakingPools = POOLS): PoolCheck {
  return short(checkPoolPosition({
    position: s.utxo, proofName: s.proofName, pools, cbor: s.cbor, proofPolicy: PROOF_POLICY, scriptHash: STAKING_SCRIPT,
  }));
}

describe('checkPoolPosition on synthetic transactions', () => {
  it('verifies the same shape as the mainnet stake', () => {
    expect(check(scenario())).toEqual({ verdict: 'verified' });
  });

  it('verifies a config input at index 255', () => {
    expect(check(scenario({ stakeInputIndex: 255 }))).toEqual({ verdict: 'verified' });
  });

  it('rejects a config input at an index above 255 (consByteString would wrap it)', () => {
    const s = scenario({ stakeInputIndex: 256 });
    // What the contract would have named it: idx mod 256 = 0.
    expect(s.proofName).toBe(hex(sha256(Uint8Array.from([0, ...Buffer.from(s.configRef.txId, 'hex')]))));
    expect(check(s)).toEqual({ verdict: 'rejected', reason: 'index-too-large' });
  });

  it('rejects a config output without the pool NFT', () => {
    expect(check(scenario({ configAssets: [] }))).toEqual({ verdict: 'rejected', reason: 'not-a-pool' });
  });

  it('rejects a config output with two pool NFTs, another unit of the policy, or more than one of the NFT', () => {
    expect(check(scenario({ configAssets: [[`${POOL_POLICY}${POOL_NAME}`, 1n], [`${POOL_POLICY}ab`, 1n]] })))
      .toEqual({ verdict: 'rejected', reason: 'not-a-pool' });
    expect(check(scenario({ configAssets: [[`${POOL_POLICY}${POOL_NAME}`, 2n]] })))
      .toEqual({ verdict: 'rejected', reason: 'not-a-pool' });
  });

  it('accepts other tokens beside the pool NFT', () => {
    expect(check(scenario({ configAssets: [[`${POOL_POLICY}${POOL_NAME}`, 1n], [`${'cd'.repeat(28)}01`, 5n]] })))
      .toEqual({ verdict: 'verified' });
  });

  it('rejects a config output at another script', () => {
    expect(check(scenario({ configAt: 'ee'.repeat(28) }))).toEqual({ verdict: 'rejected', reason: 'not-config-script' });
  });

  it('rejects a config output at a key address', () => {
    // A key hash in the payment slot of an enterprise address: scriptAddress() builds a script one,
    // so build the key one by hand.
    const keyAddress = Cardano.EnterpriseAddress.fromCredentials(
      Cardano.NetworkId.Mainnet,
      { hash: Hash28ByteBase16(CONFIG_SCRIPT), type: Cardano.CredentialType.KeyHash },
    ).toAddress().toBech32() as Cardano.PaymentAddress;
    const config = makeTx([{ txId: '22'.repeat(32), index: 0 }], [{
      address: keyAddress, value: { coins: 3_000_000n, assets: assets([[`${POOL_POLICY}${POOL_NAME}`, 1n]]) },
    }]);
    const proofName = proofNameOf({ txId: config.id, index: 0 });
    const position: Cardano.TxOut = {
      address: scriptAddress(STAKING_SCRIPT, KEY_HASH),
      value: { coins: 2_000_000n, assets: assets([[`${PROOF_POLICY}${proofName}`, 1n]]) },
    };
    const stake = makeTx([{ txId: config.id, index: 0 }], [position], [[`${PROOF_POLICY}${proofName}`, 1n]]);
    expect(checkPool({
      position: [{ txId: stake.id as Cardano.TransactionId, index: 0, address: position.address }, position],
      proofName,
      pools: POOLS,
      cbor: lookup({ [stake.id]: stake.cbor, [config.id]: config.cbor }),
      proofPolicy: PROOF_POLICY,
      scriptHash: STAKING_SCRIPT,
    })).toEqual({ verdict: 'rejected', reason: 'not-config-script' });
  });

  it('rejects a position whose transaction neither minted its proof token nor spent an input holding it', () => {
    expect(check(scenario({ mint: [] }))).toEqual({ verdict: 'rejected', reason: 'no-proof-input' });
    expect(check(scenario({ mint: [[`${PROOF_POLICY}${'ab'.repeat(32)}`, 1n]] })))
      .toEqual({ verdict: 'rejected', reason: 'no-proof-input' });
    // Two of the name, or a burn of it, is not the stake that made this position.
    const s = scenario();
    expect(check(scenario({ mint: [[`${PROOF_POLICY}${s.proofName}`, 2n]] })))
      .toEqual({ verdict: 'rejected', reason: 'proof-not-minted' });
    expect(check(scenario({ mint: [[`${PROOF_POLICY}${s.proofName}`, -1n]] })))
      .toEqual({ verdict: 'rejected', reason: 'proof-not-minted' });
  });

  it('requires the receipt to be minted under the same name when the deployment has a receipt policy', () => {
    const s = scenario();
    const withReceipt = (mint: [string, bigint][]) => {
      const t = scenario({ mint });
      return checkPool({
        position: t.utxo, proofName: t.proofName, pools: POOLS, cbor: t.cbor, ...MINTED,
      });
    };
    expect(withReceipt([[`${PROOF_POLICY}${s.proofName}`, 1n]])).toEqual({ verdict: 'rejected', reason: 'proof-not-minted' });
    expect(withReceipt([[`${PROOF_POLICY}${s.proofName}`, 1n], [`${RECEIPT_POLICY}${s.proofName}`, 1n]]))
      .toEqual({ verdict: 'verified' });
  });

  it('asks again for a transaction marked invalid, never rejecting the position for good', () => {
    const s = scenario();
    const [txIn] = s.utxo;
    const stakeCbor = s.cbor(String(txIn.txId))!;
    // [body, witnesses, is_valid, auxiliary data]: no auxiliary data here, so it ends f5 f6.
    expect(stakeCbor.endsWith('f5f6')).toBe(true);
    const flipped = `${stakeCbor.slice(0, -4)}f4f6`;
    expect(Serialization.Transaction.fromCbor(flipped as never).isValid()).toBe(false);
    expect(checkPool({
      position: s.utxo, proofName: s.proofName, pools: POOLS, proofPolicy: PROOF_POLICY, scriptHash: STAKING_SCRIPT,
      cbor: (id) => (id === String(txIn.txId) ? flipped : s.cbor(id)),
    })).toEqual({ verdict: 'need', txId: String(txIn.txId) });
  });

  it('rejects a config input the config tx did not create', () => {
    const config = makeTx([{ txId: '22'.repeat(32), index: 0 }], [{ address: scriptAddress(KEY_HASH), value: { coins: 1n } }]);
    const ref = { txId: config.id, index: 3 };
    const proofName = proofNameOf(ref);
    const position: Cardano.TxOut = {
      address: scriptAddress(STAKING_SCRIPT, KEY_HASH),
      value: { coins: 2_000_000n, assets: assets([[`${PROOF_POLICY}${proofName}`, 1n]]) },
    };
    const stake = makeTx([ref], [position], [[`${PROOF_POLICY}${proofName}`, 1n]]);
    expect(checkPool({
      position: [{ txId: stake.id as Cardano.TransactionId, index: 0, address: position.address }, position],
      proofName,
      pools: POOLS,
      cbor: lookup({ [stake.id]: stake.cbor, [config.id]: config.cbor }),
      proofPolicy: PROOF_POLICY,
      scriptHash: STAKING_SCRIPT,
    })).toEqual({ verdict: 'rejected', reason: 'config-no-such-output' });
  });
});

// A position FluidTokens re-created after the stake (rewards added): the move spends the position
// and the config UTxO and pays the same proof token back to the staking script, minting nothing.

const MOVE_NAME = '2ed43175b17eb0878b7373d20fa4481d7b59abf9b37b5749d5567772a5ecdd82';
const MOVE_POOLS: DappStakingPools = { ...POOLS, poolNftNames: ['45fc40447868f92279f7be6105e3a7999cb1afa74cd72181f9ca461bee4ca102'] };
const moveTxs: Record<string, string> = {
  [MOVE.FLUID_MOVE_TX]: MOVE.FLUID_MOVE_TX_CBOR,
  [MOVE.FLUID_MOVE_MINT_TX]: MOVE.FLUID_MOVE_MINT_TX_CBOR,
  [MOVE.FLUID_MOVE_CONFIG_IN_TX]: MOVE.FLUID_MOVE_CONFIG_IN_TX_CBOR,
  [MOVE.FLUID_MOVE_WALLET_IN_A_TX]: MOVE.FLUID_MOVE_WALLET_IN_A_TX_CBOR,
  [MOVE.FLUID_MOVE_WALLET_IN_B_TX]: MOVE.FLUID_MOVE_WALLET_IN_B_TX_CBOR,
  [MOVE.FLUID_MOVE_CONFIG_TX]: MOVE.FLUID_MOVE_CONFIG_TX_CBOR,
};

const movedPosition = (): Cardano.Utxo => {
  const txOut = outputOf(MOVE.FLUID_MOVE_TX_CBOR, 1);
  return [{ txId: MOVE.FLUID_MOVE_TX as Cardano.TransactionId, index: 1, address: txOut.address }, txOut];
};

describe('checkPoolPosition on a mainnet position re-created after its stake', () => {
  it('are the transactions they claim to be', () => {
    for (const [id, cbor] of Object.entries(moveTxs)) {
      expect(String(Serialization.Transaction.fromCbor(cbor as never).getId())).toBe(id);
    }
    const mint = Serialization.Transaction.fromCbor(MOVE.FLUID_MOVE_TX_CBOR as never).body().toCore().mint;
    expect(mint).toBeUndefined();
    expect(proofNameOf({ txId: MOVE.FLUID_MOVE_CONFIG_TX, index: 0 })).toBe(MOVE_NAME);
  });

  it('follows the proof token back to its mint and names every out-ref on the way', () => {
    const result = checkPoolPosition({
      position: movedPosition(), proofName: MOVE_NAME, pools: MOVE_POOLS, cbor: lookup(moveTxs), ...MINTED,
    });
    expect(result.verdict).toBe('verified');
    expect(result.verdict === 'verified' && result.chain.map((link) => link.ref)).toEqual([
      `${MOVE.FLUID_MOVE_TX}#1`,
      `${MOVE.FLUID_MOVE_MINT_TX}#1`,
    ]);
  });

  it('asks for the move, then for the creating transaction of each of its inputs, one at a time', () => {
    const asked: string[] = [];
    const have: Record<string, string> = {};
    for (let i = 0; i < 10; i++) {
      const result = checkPool({ position: movedPosition(), proofName: MOVE_NAME, pools: MOVE_POOLS, cbor: lookup(have), ...MINTED });
      if (result.verdict !== 'need') {
        expect(result).toEqual({ verdict: 'verified' });
        break;
      }
      asked.push(result.txId);
      have[result.txId] = moveTxs[result.txId];
    }
    expect(asked[0]).toBe(MOVE.FLUID_MOVE_TX);
    expect(new Set(asked)).toEqual(new Set(Object.keys(moveTxs)));
    expect(asked).toHaveLength(Object.keys(moveTxs).length);
  });

  it('rejects the move under a pools list without the pool it was minted through', () => {
    expect(checkPool({ position: movedPosition(), proofName: MOVE_NAME, pools: POOLS, cbor: lookup(moveTxs), ...MINTED }))
      .toEqual({ verdict: 'rejected', reason: 'not-a-pool' });
  });

  it('treats tampered bytes of an input transaction as missing', () => {
    const tampered = MOVE.FLUID_MOVE_WALLET_IN_B_TX_CBOR.replace(/1a([0-9a-f]{8})/, (m, n) => `1a${n === 'ffffffff' ? '00000000' : 'ffffffff'}`);
    expect(tampered).not.toBe(MOVE.FLUID_MOVE_WALLET_IN_B_TX_CBOR);
    expect(checkPool({
      position: movedPosition(), proofName: MOVE_NAME, pools: MOVE_POOLS,
      cbor: lookup({ ...moveTxs, [MOVE.FLUID_MOVE_WALLET_IN_B_TX]: tampered }), ...MINTED,
    })).toEqual({ verdict: 'need', txId: MOVE.FLUID_MOVE_WALLET_IN_B_TX });
  });
});

// Synthetic moves: each spends the previous position (plus `extraInputs`) and pays the proof token
// again to the staking script, as FluidTokens' reward moves do.

function positionOut(proofName: string, coins: bigint, at = STAKING_SCRIPT): Cardano.TxOut {
  return { address: scriptAddress(at, KEY_HASH), value: { coins, assets: assets([[`${PROOF_POLICY}${proofName}`, 1n]]) } };
}

interface Hop {
  extraInputs?: { txId: string; index: number }[];
  mint?: [string, bigint][];
}

function moved(base: ReturnType<typeof scenario>, hops: number, hop: (k: number) => Hop = () => ({})) {
  const txs: Record<string, string> = { ...base.txs };
  const refs = [`${base.utxo[0].txId}#0`];
  let prev = { txId: String(base.utxo[0].txId), index: 0 };
  let utxo = base.utxo;
  for (let k = 1; k <= hops; k++) {
    const out = positionOut(base.proofName, 2_000_000n + BigInt(k));
    const { extraInputs = [], mint } = hop(k);
    const tx = makeTx([prev, ...extraInputs], [out], mint);
    txs[tx.id] = tx.cbor;
    prev = { txId: tx.id, index: 0 };
    refs.unshift(`${tx.id}#0`);
    utxo = [{ txId: tx.id as Cardano.TransactionId, index: 0, address: out.address }, out];
  }
  return { utxo, proofName: base.proofName, txs, refs, configRef: base.configRef };
}

/** An output somewhere, made by its own transaction: returns the out-ref and the bytes. */
function madeOutput(out: Cardano.TxOut, seed: string) {
  const tx = makeTx([{ txId: seed.repeat(32), index: 0 }], [out]);
  return { ref: { txId: tx.id, index: 0 }, txs: { [tx.id]: tx.cbor } };
}

function checkMoved(
  m: { utxo: Cardano.Utxo; proofName: string; txs: Record<string, string> },
  extra: Partial<Parameters<typeof checkPoolPosition>[0]> = {},
): PoolCheck {
  return checkPoolPosition({
    position: m.utxo, proofName: m.proofName, pools: POOLS, cbor: lookup(m.txs), proofPolicy: PROOF_POLICY, scriptHash: STAKING_SCRIPT, ...extra,
  });
}

describe('checkPoolPosition through re-created positions', () => {
  it('verifies one and three moves, naming the chain from the position down to the minted output', () => {
    const one = moved(scenario(), 1);
    const r1 = checkMoved(one);
    expect(r1.verdict === 'verified' && r1.chain.map((l) => l.ref)).toEqual(one.refs);
    const three = moved(scenario(), 3);
    const r3 = checkMoved(three);
    expect(r3.verdict === 'verified' && r3.chain.map((l) => l.ref)).toEqual(three.refs);
    expect(r3.verdict === 'verified' && r3.chain).toHaveLength(4);
  });

  it(`verifies ${MAX_HOPS} moves and stops at ${MAX_HOPS + 1} (final: the history of an out-ref never changes)`, () => {
    expect(short(checkMoved(moved(scenario(), MAX_HOPS)))).toEqual({ verdict: 'verified' });
    expect(checkMoved(moved(scenario(), MAX_HOPS + 1))).toEqual({ verdict: 'rejected', reason: 'too-deep' });
  });

  it(`stops after ${MAX_TX_READS} transactions read, however few the moves`, () => {
    const s = scenario();
    const fillers = Array.from({ length: MAX_TX_READS }, (_, i) => madeOutput(
      { address: scriptAddress(KEY_HASH), value: { coins: 1_000_000n } }, (i + 0x30).toString(16).padStart(2, '0'),
    ));
    const m = moved(s, 1, () => ({ extraInputs: fillers.map((f) => f.ref) }));
    for (const f of fillers) Object.assign(m.txs, f.txs);
    expect(checkMoved(m)).toEqual({ verdict: 'rejected', reason: 'too-deep' });
  });

  it('rejects a move that spends two inputs holding the proof token', () => {
    const s = scenario();
    const twin = madeOutput(positionOut(s.proofName, 5_000_000n), '33');
    const m = moved(s, 1, () => ({ extraInputs: [twin.ref] }));
    Object.assign(m.txs, twin.txs);
    expect(checkMoved(m)).toEqual({ verdict: 'rejected', reason: 'many-proof-inputs' });
  });

  it('rejects a move whose inputs hold no proof token (it cannot have come from anywhere)', () => {
    const s = scenario();
    const other = madeOutput({ address: scriptAddress(KEY_HASH), value: { coins: 9_000_000n } }, '44');
    const out = positionOut(s.proofName, 2_000_001n);
    const tx = makeTx([other.ref], [out]);
    const m = { utxo: [{ txId: tx.id as Cardano.TransactionId, index: 0, address: out.address }, out] as Cardano.Utxo, proofName: s.proofName,
      txs: { ...s.txs, ...other.txs, [tx.id]: tx.cbor } };
    expect(checkMoved(m)).toEqual({ verdict: 'rejected', reason: 'no-proof-input' });
  });

  it('rejects a move that burns the proof token, or mints its receipt', () => {
    const s = scenario();
    expect(checkMoved(moved(s, 1, () => ({ mint: [[`${PROOF_POLICY}${s.proofName}`, -1n]] }))))
      .toEqual({ verdict: 'rejected', reason: 'proof-not-minted' });
    const receipt = moved(s, 1, () => ({ mint: [[`${RECEIPT_POLICY}${s.proofName}`, 1n]] }));
    expect(checkMoved(receipt, { receiptPolicy: RECEIPT_POLICY })).toEqual({ verdict: 'rejected', reason: 'proof-not-minted' });
  });

  it('rejects a move whose input held the proof token at another script, or held two of it', () => {
    const s = scenario();
    const elsewhere = madeOutput(positionOut(s.proofName, 5_000_000n, 'ee'.repeat(28)), '55');
    const out = positionOut(s.proofName, 2_000_001n);
    const tx = makeTx([elsewhere.ref], [out]);
    const m = { utxo: [{ txId: tx.id as Cardano.TransactionId, index: 0, address: out.address }, out] as Cardano.Utxo, proofName: s.proofName,
      txs: { ...s.txs, ...elsewhere.txs, [tx.id]: tx.cbor } };
    expect(checkMoved(m)).toEqual({ verdict: 'rejected', reason: 'proof-input-not-staked' });

    const double = madeOutput({
      address: scriptAddress(STAKING_SCRIPT, KEY_HASH), value: { coins: 5_000_000n, assets: assets([[`${PROOF_POLICY}${s.proofName}`, 2n]]) },
    }, '66');
    const tx2 = makeTx([double.ref], [out]);
    const m2 = { utxo: [{ txId: tx2.id as Cardano.TransactionId, index: 0, address: out.address }, out] as Cardano.Utxo, proofName: s.proofName,
      txs: { ...s.txs, ...double.txs, [tx2.id]: tx2.cbor } };
    expect(checkMoved(m2)).toEqual({ verdict: 'rejected', reason: 'proof-input-not-staked' });
  });

  it('treats tampered bytes anywhere in the chain as missing, never as a final answer', () => {
    const m = moved(scenario(), 3);
    for (const ref of [...m.refs.slice(1), `${m.configRef.txId}#0`]) {
      const txId = ref.slice(0, 64);
      // The fee (200000) inside the body: the bytes no longer hash to the id.
      const tampered = m.txs[txId].replace('021a00030d40', '021a00030d41');
      expect(tampered).not.toBe(m.txs[txId]);
      expect(checkMoved({ ...m, txs: { ...m.txs, [txId]: tampered } })).toEqual({ verdict: 'need', txId });
    }
  });

  it('asks again for a move marked invalid', () => {
    const m = moved(scenario(), 2);
    const middle = m.refs[1].slice(0, 64);
    const flipped = `${m.txs[middle].slice(0, -4)}f4f6`;
    expect(checkMoved({ ...m, txs: { ...m.txs, [middle]: flipped } })).toEqual({ verdict: 'need', txId: middle });
  });

  it('rejects moves whose bottom mint went through a fake pool', () => {
    expect(checkMoved(moved(scenario({ configAssets: [] }), 2))).toEqual({ verdict: 'rejected', reason: 'not-a-pool' });
  });

  it('rejects moves whose bottom mint named a config input above index 255 (the name collides with idx mod 256)', () => {
    const m = moved(scenario({ stakeInputIndex: 256 }), 2);
    // The same name as the out-ref at index 0 of the config tx.
    expect(m.proofName).toBe(proofNameOf({ txId: m.configRef.txId, index: 0 }));
    expect(checkMoved(m)).toEqual({ verdict: 'rejected', reason: 'index-too-large' });
  });

  it('stops at a remembered ancestor holding the same proof token, reading only the new move', () => {
    const m = moved(scenario(), 3);
    const ancestorRef = m.refs[1];
    const read: string[] = [];
    const result = checkMoved(m, {
      cbor: (txId) => { read.push(txId); return m.txs[txId]; },
      ancestor: (ref) => (ref === ancestorRef ? m.proofName : undefined),
    });
    expect(result.verdict === 'verified' && result.chain.map((l) => l.ref)).toEqual([m.refs[0]]);
    expect(new Set(read)).toEqual(new Set([m.refs[0].slice(0, 64)]));
  });

  it('does not stop at a remembered out-ref of another proof token', () => {
    const m = moved(scenario(), 3);
    const result = checkMoved(m, {
      cbor: lookup({ [m.refs[0].slice(0, 64)]: m.txs[m.refs[0].slice(0, 64)] }),
      ancestor: (ref) => (ref === m.refs[1] ? 'ab'.repeat(32) : undefined),
    });
    expect(result).toEqual({ verdict: 'need', txId: m.refs[1].slice(0, 64) });
  });

  it('still counts the other inputs when one is a remembered ancestor', () => {
    const s = scenario();
    const twin = madeOutput(positionOut(s.proofName, 5_000_000n), '77');
    const m = moved(s, 2, (k) => (k === 2 ? { extraInputs: [twin.ref] } : {}));
    Object.assign(m.txs, twin.txs);
    expect(checkMoved(m, { ancestor: (ref) => (ref === m.refs[1] ? m.proofName : undefined) }))
      .toEqual({ verdict: 'rejected', reason: 'many-proof-inputs' });
  });
});
