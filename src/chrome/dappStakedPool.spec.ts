import { describe, it, expect } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { Hash28ByteBase16 } from '@cardano-sdk/crypto';
import { sha256 } from '@noble/hashes/sha2.js';
import {
  checkPoolPosition, proofNameOf, scanDigestOf, MAX_HOPS, MAX_TX_READS, type PoolCheck, type ResumePoint,
} from './dappStakedPool';
import type { DappStakingPools } from '@/utils/dappStakingDeployments';
import {
  FLUID_CONFIG_TX,
  FLUID_CONFIG_TX_CBOR,
  FLUID_STAKE_TX,
  FLUID_STAKE_TX_CBOR,
} from './__fixtures__/fluidtokensMainnet';
import * as MOVE from './__fixtures__/fluidtokensMainnetMove';
import {
  CONFIG_SCRIPT, KEY_HASH, POOL_NAME, POOL_POLICY, PROOF_POLICY, STAKING_SCRIPT,
  assets, lookup, madeOutput, makeTx, moved, positionOut, redeemer, scenario, scriptAddress, sortedIndexOf,
} from './__fixtures__/dappStakedChain';

const PROOF_NAME = 'f86c92e6da16b0ee1ec5c3b552b379a6fd8c6f6bc050b1e4cf8ed1db6e0e8e1d';
const RECEIPT_POLICY = 'e1cc6498cdaa972c3dc7b374b6b7cc5e05fb0fe4955a4dd380e4ff0d';
const MINTED = { proofPolicy: PROOF_POLICY, receiptPolicy: RECEIPT_POLICY, scriptHash: STAKING_SCRIPT };

const POOLS: DappStakingPools = { configScriptHash: CONFIG_SCRIPT, poolNftPolicy: POOL_POLICY, poolNftNames: [POOL_NAME] };

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');

/** The verdict without the chain or frontier, for the cases that only care about the verdict. */
function short(result: PoolCheck): PoolCheck {
  if (result.verdict === 'verified') return { verdict: 'verified' } as PoolCheck;
  if (result.verdict === 'need') return { verdict: 'need', txId: result.txId };
  if (result.verdict === 'paused') return { verdict: 'paused' } as PoolCheck;
  return result;
}

function checkPool(args: Parameters<typeof checkPoolPosition>[0]): PoolCheck {
  return short(checkPoolPosition(args));
}

function outputOf(cbor: string, index: number): Cardano.TxOut {
  return Serialization.Transaction.fromCbor(cbor as never).body().outputs()[index].toCore();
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

  it('rejects a proof name the stake\'s outputs do not hold, or that is not a name at all', () => {
    expect(checkPool({ position: realPosition(), proofName: 'ab'.repeat(32), pools: POOLS, cbor: lookup(bothTxs), ...MINTED }))
      .toEqual({ verdict: 'rejected', reason: 'proof-not-single' });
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
    // The move, its redeemed inputs (spend redeemers 1 and 3 of the sorted inputs) in body order
    // up to the holder (the config input, then the position), the stake's config input: never the
    // two wallet inputs, which no redeemer names.
    expect(asked).toEqual([MOVE.FLUID_MOVE_TX, MOVE.FLUID_MOVE_CONFIG_IN_TX, MOVE.FLUID_MOVE_MINT_TX, MOVE.FLUID_MOVE_CONFIG_TX]);
  });

  it('rejects the move under a pools list without the pool it was minted through', () => {
    expect(checkPool({ position: movedPosition(), proofName: MOVE_NAME, pools: POOLS, cbor: lookup(moveTxs), ...MINTED }))
      .toEqual({ verdict: 'rejected', reason: 'not-a-pool' });
  });

  it('treats tampered bytes of an input transaction as missing', () => {
    const tampered = MOVE.FLUID_MOVE_CONFIG_IN_TX_CBOR.replace(/1a([0-9a-f]{8})/, (m, n) => `1a${n === 'ffffffff' ? '00000000' : 'ffffffff'}`);
    expect(tampered).not.toBe(MOVE.FLUID_MOVE_CONFIG_IN_TX_CBOR);
    expect(checkPool({
      position: movedPosition(), proofName: MOVE_NAME, pools: MOVE_POOLS,
      cbor: lookup({ ...moveTxs, [MOVE.FLUID_MOVE_CONFIG_IN_TX]: tampered }), ...MINTED,
    })).toEqual({ verdict: 'need', txId: MOVE.FLUID_MOVE_CONFIG_IN_TX });
  });
});

type CheckArgs = Parameters<typeof checkPoolPosition>[0];
type Chain = { utxo: Cardano.Utxo; proofName: string; txs: Record<string, string> };

function checkFull(m: Chain, extra: Partial<CheckArgs> = {}): PoolCheck {
  return checkPoolPosition({
    position: m.utxo, proofName: m.proofName, pools: POOLS, cbor: lookup(m.txs), proofPolicy: PROOF_POLICY, scriptHash: STAKING_SCRIPT, ...extra,
  });
}

function checkMoved(m: Chain, extra: Partial<CheckArgs> = {}): PoolCheck {
  return short(checkFull(m, extra));
}

/** Runs the check again from each pause's frontier, as the gate does, until it answers. */
function runToEnd(m: Chain, extra: Partial<CheckArgs> = {}): { result: PoolCheck; runs: number } {
  let resume: ResumePoint | undefined;
  for (let runs = 1; runs <= 100; runs++) {
    const result = checkFull(m, { ...extra, resume });
    if (result.verdict !== 'paused') return { result, runs };
    const { ref, hops, scanned = 0, scanDigest } = result.frontier;
    // Every pause is progress: a deeper holder, or more of the same move's inputs read.
    const [wasHops, wasScanned] = [resume?.hops ?? 0, resume?.scanned ?? 0];
    expect(hops > wasHops || (hops === wasHops && scanned > wasScanned)).toBe(true);
    resume = { ref, hops, scanned, scanDigest, matches: () => true };
  }
  throw new Error('no answer after 100 runs');
}

const refsOf = (r: PoolCheck) => (r.verdict === 'verified' ? r.chain.map((l) => l.ref) : r);

describe('checkPoolPosition through re-created positions', () => {
  it('verifies one and three moves, naming the chain from the position down to the minted output', () => {
    const one = moved(scenario(), 1);
    expect(refsOf(checkFull(one))).toEqual(one.refs);
    const three = moved(scenario(), 3);
    expect(refsOf(checkFull(three))).toEqual(three.refs);
  });

  it(`reads at most ${MAX_TX_READS} transactions a run, then pauses at the deepest proven link`, () => {
    const m = moved(scenario(), 40);
    const first = checkFull(m);
    expect(first.verdict).toBe('paused');
    if (first.verdict !== 'paused') return;
    // One read for the position's transaction, then one per move.
    expect(first.frontier.ref).toBe(m.refs[first.frontier.hops]);
    expect(first.frontier.hops).toBe(MAX_TX_READS - 1);
    const { result, runs } = runToEnd(m);
    expect(short(result)).toEqual({ verdict: 'verified' });
    expect(runs).toBe(2);
    // A resumed run names the chain from the frontier down.
    expect(result.verdict === 'verified' && result.chain[0].ref).toBe(m.refs[first.frontier.hops]);
  });

  it('does not resume from a frontier whose output does not match, or that holds no proof token', () => {
    const m = moved(scenario(), 3);
    const reads: string[] = [];
    const cbor = (id: string) => { reads.push(id); return m.txs[id]; };
    expect(short(checkFull(m, { cbor, resume: { ref: m.refs[2], hops: 2, matches: () => false } }))).toEqual({ verdict: 'verified' });
    expect(reads[0]).toBe(m.refs[2].slice(0, 64));
    expect(reads).toContain(m.refs[0].slice(0, 64));
    const other = madeOutput({ address: scriptAddress(KEY_HASH), value: { coins: 1n } }, '88');
    expect(short(checkFull({ ...m, txs: { ...m.txs, ...other.txs } }, {
      resume: { ref: `${other.ref.txId}#0`, hops: 2, matches: () => true },
    }))).toEqual({ verdict: 'verified' });
  });

  it(`verifies ${MAX_HOPS} moves over several runs and stops for good at ${MAX_HOPS + 1}`, () => {
    const ok = runToEnd(moved(scenario(), MAX_HOPS));
    expect(short(ok.result)).toEqual({ verdict: 'verified' });
    expect(ok.runs).toBeGreaterThan(1);
    expect(runToEnd(moved(scenario(), MAX_HOPS + 1)).result).toEqual({ verdict: 'rejected', reason: 'too-deep' });
  });

  it('verifies a move funded by twenty inputs and no redeemers, reading in body order only up to the holder', () => {
    const s = scenario();
    const fillers = Array.from({ length: 20 }, (_, i) => madeOutput(
      { address: scriptAddress(KEY_HASH), value: { coins: 1_000_000n } }, (i + 0x30).toString(16).padStart(2, '0'),
    ));
    const m = moved(s, 1, () => ({ extraInputs: fillers.map((f) => f.ref) }));
    for (const f of fillers) Object.assign(m.txs, f.txs);
    const reads = new Set<string>();
    const result = checkFull(m, { cbor: (id) => { reads.add(id); return m.txs[id]; } });
    expect(refsOf(result)).toEqual(m.refs);
    // The move, the stake, the config and the fillers sorted before the stake in body order.
    const moveTx = Serialization.Transaction.fromCbor(m.txs[m.refs[0].slice(0, 64)] as never);
    const order = moveTx.body().inputs().toCore().map((i) => String(i.txId));
    const before = order.slice(0, order.indexOf(m.refs[1].slice(0, 64)));
    expect(reads.size).toBe(3 + before.length);
  });

  it('rejects a move whose outputs hold the proof token twice (two holders spent)', () => {
    const s = scenario();
    const twin = madeOutput(positionOut(s.proofName, 5_000_000n), '33');
    const m = moved(s, 1, () => ({ extraInputs: [twin.ref], extraOutputs: [positionOut(s.proofName, 5_000_000n)] }));
    Object.assign(m.txs, twin.txs);
    expect(checkMoved(m)).toEqual({ verdict: 'rejected', reason: 'proof-not-single' });
  });

  it('rejects a stake that minted the proof token while spending an input already holding it', () => {
    // A twin of the name (minted through a fake config at idx + 256 of a real config tx) spent
    // into a genuine stake: the outputs then hold two.
    const s = scenario();
    const twin = madeOutput(positionOut(s.proofName, 5_000_000n), '99');
    const out = positionOut(s.proofName, 2_000_000n);
    const stake = makeTx([s.configRef, twin.ref], [out, positionOut(s.proofName, 5_000_000n)], [[`${PROOF_POLICY}${s.proofName}`, 1n]]);
    const m = {
      utxo: [{ txId: stake.id as Cardano.TransactionId, index: 0, address: out.address }, out] as Cardano.Utxo,
      proofName: s.proofName,
      txs: { ...s.txs, ...twin.txs, [stake.id]: stake.cbor },
    };
    expect(checkMoved(m)).toEqual({ verdict: 'rejected', reason: 'proof-not-single' });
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

  it('treats tampered bytes anywhere in the chain as missing, never as a final answer, and reports the frontier', () => {
    const m = moved(scenario(), 3);
    for (const ref of [...m.refs.slice(1), `${m.configRef.txId}#0`]) {
      const txId = ref.slice(0, 64);
      // The fee (200000) inside the body: the bytes no longer hash to the id.
      const tampered = m.txs[txId].replace('021a00030d40', '021a00030d41');
      expect(tampered).not.toBe(m.txs[txId]);
      expect(checkMoved({ ...m, txs: { ...m.txs, [txId]: tampered } })).toEqual({ verdict: 'need', txId });
    }
    // The holder two moves down is proven by the transaction that created it, refs[2]'s own.
    const stuck = checkFull({ ...m, txs: { ...m.txs, [m.refs[3].slice(0, 64)]: 'zz' } });
    expect(stuck.verdict === 'need' && stuck.frontier).toMatchObject({ ref: m.refs[2], hops: 2 });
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
    expect(m.proofName).toBe(proofNameOf({ txId: m.configRef.txId, index: 0 }));
    expect(checkMoved(m)).toEqual({ verdict: 'rejected', reason: 'index-too-large' });
  });

  it('stops at a remembered ancestor, reading the new move and the ancestor\'s own transaction', () => {
    const m = moved(scenario(), 3);
    const read: string[] = [];
    const seen: string[] = [];
    const result = checkFull(m, {
      cbor: (txId) => { read.push(txId); return m.txs[txId]; },
      isAncestor: (link) => { seen.push(link.ref); return link.ref === m.refs[1]; },
    });
    expect(refsOf(result)).toEqual([m.refs[0]]);
    expect(seen).toEqual([m.refs[1]]);
    expect(new Set(read)).toEqual(new Set([m.refs[0].slice(0, 64), m.refs[1].slice(0, 64)]));
  });

  it('walks on past an out-ref that is not accepted as an ancestor', () => {
    const m = moved(scenario(), 3);
    expect(refsOf(checkFull(m, { isAncestor: () => false }))).toEqual(m.refs);
  });
});

/** `count` outputs, each made by its own transaction, at `address`: their refs and bytes. */
function fillers(count: number, address: Cardano.PaymentAddress, seed = 0x30) {
  const made = Array.from({ length: count }, (_, i) => madeOutput(
    { address, value: { coins: 1_000_000n } }, ((i + seed) % 256).toString(16).padStart(2, '0'),
  ));
  return { refs: made.map((f) => f.ref), txs: Object.assign({}, ...made.map((f) => f.txs)) as Record<string, string> };
}

/** The body order of `txId`'s inputs, as refs. */
function bodyOrder(txs: Record<string, string>, txId: string): string[] {
  return Serialization.Transaction.fromCbor(txs[txId] as never).body().inputs().toCore().map((i) => `${i.txId}#${i.index}`);
}

describe('checkPoolPosition on a move with many inputs', () => {
  const OTHER_SCRIPT = 'ab'.repeat(28);

  it('reads only the inputs a spend redeemer names: a key-address input cannot hold a position at the Plutus staking script', () => {
    const s = scenario();
    const f = fillers(40, scriptAddress(KEY_HASH));
    const m = moved(s, 1, () => ({ extraInputs: f.refs, spends: [], holderLast: true }));
    Object.assign(m.txs, f.txs);
    // The forty key inputs come before the holder in body order: the old walk paused inside the move.
    const order = bodyOrder(m.txs, m.refs[0].slice(0, 64));
    expect(order.indexOf(m.refs[1])).toBe(40);
    const reads = new Set<string>();
    const result = checkFull(m, { cbor: (id) => { reads.add(id); return m.txs[id]; } });
    expect(refsOf(result)).toEqual(m.refs);
    // The move, the holder's creating transaction (the stake) and the stake's config input.
    expect(reads).toEqual(new Set([m.refs[0].slice(0, 64), m.refs[1].slice(0, 64), s.configRef.txId]));
  });

  it('maps spend redeemers to the inputs sorted by tx id then index, not to body order', () => {
    const s = scenario();
    const f = fillers(6, scriptAddress(OTHER_SCRIPT));
    const m = moved(s, 1, () => ({ extraInputs: f.refs, spends: [f.refs[2]], holderLast: true }));
    Object.assign(m.txs, f.txs);
    const moveTx = Serialization.Transaction.fromCbor(m.txs[m.refs[0].slice(0, 64)] as never);
    const inputs = moveTx.body().inputs().toCore().map((i) => ({ txId: String(i.txId), index: i.index }));
    const indices = moveTx.witnessSet().redeemers()?.toCore().map((r) => r.index).sort();
    expect(indices).toEqual([sortedIndexOf(inputs, f.refs[2]), sortedIndexOf(inputs, { txId: s.utxo[0].txId, index: 0 })].sort());
    const reads = new Set<string>();
    expect(refsOf(checkFull(m, { cbor: (id) => { reads.add(id); return m.txs[id]; } }))).toEqual(m.refs);
    // Of the six other inputs only the redeemed one was read.
    expect(f.refs.filter((r) => reads.has(r.txId))).toEqual([f.refs[2]]);
  });

  it('still finds a holder the witness set names no redeemer for (the witnesses are outside the id), reading the rest after', () => {
    const s = scenario();
    const f = fillers(3, scriptAddress(KEY_HASH));
    const m = moved(s, 1, () => ({ extraInputs: f.refs, spends: [f.refs[0]], holderRedeemer: false, holderLast: true }));
    Object.assign(m.txs, f.txs);
    expect(refsOf(checkFull(m))).toEqual(m.refs);
  });

  it(`resumes inside a move whose script inputs before the holder outnumber ${MAX_TX_READS} reads`, () => {
    const s = scenario();
    const f = fillers(40, scriptAddress(OTHER_SCRIPT));
    const m = moved(s, 1, () => ({ extraInputs: f.refs, spends: f.refs, holderLast: true }));
    Object.assign(m.txs, f.txs);
    const first = checkFull(m);
    expect(first.verdict).toBe('paused');
    if (first.verdict !== 'paused') return;
    // Still at the position (no holder proven yet), with the inputs read so far.
    expect(first.frontier).toMatchObject({ ref: m.refs[0], hops: 0, scanned: MAX_TX_READS - 1 });
    const { result, runs } = runToEnd(m);
    expect(refsOf(result)).toEqual(m.refs);
    expect(runs).toBe(2);
  });

  it('resumes inside a move below the position too, and scans a move again whose inputs a stale frontier does not describe', () => {
    const s = scenario();
    const f = fillers(40, scriptAddress(OTHER_SCRIPT));
    const m = moved(s, 2, (k) => (k === 1 ? { extraInputs: f.refs, spends: f.refs, holderLast: true } : {}));
    Object.assign(m.txs, f.txs);
    const first = checkFull(m);
    expect(first.verdict === 'paused' && first.frontier).toMatchObject({ ref: m.refs[1], hops: 1, scanned: MAX_TX_READS - 2 });
    if (first.verdict !== 'paused') return;
    const { scanned, scanDigest } = first.frontier;
    let refused = 0;
    const resumed = checkFull(m, { resume: { ref: m.refs[1], hops: 1, scanned, scanDigest, matches: () => true, refused: () => { refused++; } } });
    expect(refsOf(resumed)).toEqual(m.refs.slice(1));
    expect(refused).toBe(0);
    // A scan count whose digest does not match this move's inputs is refused, and the move read from its first input.
    const reads: string[] = [];
    const stale = checkFull(m, {
      cbor: (id) => { reads.push(id); return m.txs[id]; },
      resume: { ref: m.refs[1], hops: 1, scanned, scanDigest: '0'.repeat(16), matches: () => true, refused: () => { refused++; } },
    });
    expect(refused).toBe(1);
    expect(stale.verdict === 'paused' && stale.frontier).toMatchObject({ ref: m.refs[1], hops: 1, scanned: MAX_TX_READS - 1 });
  });

  /** The move's inputs in scan order when every input has a spend redeemer: body order. */
  const bodyTxIns = (txs: Record<string, string>, txId: string): Cardano.TxIn[] =>
    Serialization.Transaction.fromCbor(txs[txId] as never).body().inputs().toCore();

  it('rescans a move whose witness set changed between runs (same id, other redeemers), never rejecting it', () => {
    const s = scenario();
    const f = fillers(40, scriptAddress(OTHER_SCRIPT));
    const a = moved(s, 1, () => ({ extraInputs: f.refs, spends: f.refs, holderLast: true }));
    // The same body with redeemers for the last twenty fillers only: the holder is now 21st in scan order.
    const b = moved(s, 1, () => ({ extraInputs: f.refs, spends: f.refs.slice(20), holderLast: true }));
    expect(b.refs).toEqual(a.refs);
    expect(b.txs[b.refs[0].slice(0, 64)]).not.toBe(a.txs[a.refs[0].slice(0, 64)]);
    Object.assign(a.txs, f.txs);
    Object.assign(b.txs, f.txs);
    const first = checkFull(a);
    expect(first.verdict).toBe('paused');
    if (first.verdict !== 'paused') return;
    const { ref, hops, scanned, scanDigest } = first.frontier;
    expect(scanDigest).toMatch(/^[0-9a-f]{64}$/);
    let refused = 0;
    const second = checkFull(b, { resume: { ref, hops, scanned, scanDigest, matches: () => true, refused: () => { refused++; } } });
    expect(refused).toBe(1);
    expect(refsOf(second)).toEqual(a.refs);
  });

  it('rescans when a resumed scan skipped the holder (a planted frontier with a matching digest), never rejecting', () => {
    const s = scenario();
    // Small move: the holder first, five script fillers after it. Skipping three skips the holder.
    const f = fillers(5, scriptAddress(OTHER_SCRIPT));
    const m = moved(s, 1, () => ({ extraInputs: f.refs, spends: f.refs }));
    Object.assign(m.txs, f.txs);
    const order = bodyTxIns(m.txs, m.refs[0].slice(0, 64));
    expect(`${order[0].txId}#${order[0].index}`).toBe(m.refs[1]);
    let refused = 0;
    const forged = (scanned: number): ResumePoint => ({
      ref: m.refs[0], hops: 0, scanned, scanDigest: scanDigestOf(order, scanned), matches: () => true, refused: () => { refused++; },
    });
    // Verified only by a full read of the move, through the real holder.
    expect(refsOf(checkFull(m, { resume: forged(3) }))).toEqual(m.refs);
    expect(refused).toBe(1);

    // Large move: the holder first, forty fillers after it, a planted skip of the holder. The
    // runs read on past it, pause, and once the rest is read without a holder the skip is refused
    // and the move read again from its first input: verified, never rejected on the skip's word.
    const g = fillers(40, scriptAddress(OTHER_SCRIPT), 0x80);
    const big = moved(s, 1, () => ({ extraInputs: g.refs, spends: g.refs }));
    Object.assign(big.txs, g.txs);
    const bigOrder = bodyTxIns(big.txs, big.refs[0].slice(0, 64));
    expect(`${bigOrder[0].txId}#${bigOrder[0].index}`).toBe(big.refs[1]);
    refused = 0;
    let resume: ResumePoint = {
      ref: big.refs[0], hops: 0, scanned: 1, scanDigest: scanDigestOf(bigOrder, 1), matches: () => true, refused: () => { refused++; },
    };
    const verdicts: string[] = [];
    for (let run = 0; run < 5; run++) {
      const result = checkFull(big, { resume });
      verdicts.push(result.verdict);
      if (result.verdict !== 'paused') {
        expect(refsOf(result)).toEqual(big.refs);
        break;
      }
      const { ref, hops, scanned, scanDigest } = result.frontier;
      resume = { ref, hops, scanned, scanDigest, matches: () => true, refused: () => { refused++; } };
    }
    expect(verdicts).toEqual(['paused', 'verified']);
    expect(refused).toBe(1);
  });

  it('ignores redeemers out of range or for another purpose, and reads a redeemed filler before the holder', () => {
    const s = scenario();
    const f = fillers(40, scriptAddress(KEY_HASH));
    const holderSorted = (inputs: { txId: string; index: number }[]) => sortedIndexOf(inputs, { txId: s.utxo[0].txId, index: 0 });
    const inputs = [...f.refs, { txId: String(s.utxo[0].txId), index: 0 }];
    const m = moved(s, 1, () => ({
      extraInputs: f.refs,
      spends: [f.refs[5]],
      holderRedeemer: false,
      holderLast: true,
      redeemers: [
        redeemer(Cardano.RedeemerPurpose.spend, 999),
        redeemer(Cardano.RedeemerPurpose.mint, holderSorted(inputs)),
      ],
    }));
    Object.assign(m.txs, f.txs);
    const reads: string[] = [];
    const first = checkFull(m, { cbor: (id) => { reads.push(id); return m.txs[id]; } });
    // The redeemed filler first; the mint redeemer does not move the holder up, so the reads run out.
    expect(reads[1]).toBe(f.refs[5].txId);
    expect(first.verdict === 'paused' && first.frontier).toMatchObject({ ref: m.refs[0], hops: 0, scanned: MAX_TX_READS - 1 });
    expect(refsOf(runToEnd(m).result)).toEqual(m.refs);
  });
});
