import { describe, it, expect } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { Hash28ByteBase16 } from '@cardano-sdk/crypto';
import { sha256 } from '@noble/hashes/sha2.js';
import { checkPoolPosition, proofNameOf, type PoolCheck } from './dappStakedPool';
import type { DappStakingPools } from '@/utils/dappStakingDeployments';
import {
  FLUID_CONFIG_TX,
  FLUID_CONFIG_TX_CBOR,
  FLUID_STAKE_TX,
  FLUID_STAKE_TX_CBOR,
} from './__fixtures__/fluidtokensMainnet';

const CONFIG_SCRIPT = '66994f43c47764fc3fdedec722c9b00b6fad18c6ebe7d6829d8a53bb';
const POOL_POLICY = 'bdda596c88f334673c6da8804b133d447f4218a7a8d4dfa372e8a187';
const POOL_NAME = '7b9fcb72be695c9c2627d3b5c523ea217ec10e59e553669ae1f499f963433b01';
const PROOF_POLICY = '6cbe83f55737c61f654d5e8f7a0c04fb6e208e76aaa0a7dc4519d36e';
const PROOF_NAME = 'f86c92e6da16b0ee1ec5c3b552b379a6fd8c6f6bc050b1e4cf8ed1db6e0e8e1d';
const RECEIPT_POLICY = 'e1cc6498cdaa972c3dc7b374b6b7cc5e05fb0fe4955a4dd380e4ff0d';
const MINTED = { proofPolicy: PROOF_POLICY, receiptPolicy: RECEIPT_POLICY };

const POOLS: DappStakingPools = { configScriptHash: CONFIG_SCRIPT, poolNftPolicy: POOL_POLICY, poolNftNames: [POOL_NAME] };

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');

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
    expect(checkPoolPosition({ position: realPosition(), proofName: PROOF_NAME, pools: POOLS, cbor: lookup(bothTxs), ...MINTED }))
      .toEqual({ verdict: 'verified' });
  });

  it('asks for the staking transaction first, then for the config input\'s creating transaction', () => {
    expect(checkPoolPosition({ position: realPosition(), proofName: PROOF_NAME, pools: POOLS, cbor: lookup({}), ...MINTED }))
      .toEqual({ verdict: 'need', txId: FLUID_STAKE_TX });
    expect(checkPoolPosition({
      position: realPosition(), proofName: PROOF_NAME, pools: POOLS, cbor: lookup({ [FLUID_STAKE_TX]: FLUID_STAKE_TX_CBOR }), ...MINTED,
    })).toEqual({ verdict: 'need', txId: FLUID_CONFIG_TX });
  });

  it('treats tampered bytes as missing, never as proof (and never as a final rejection)', () => {
    const tampered = FLUID_STAKE_TX_CBOR.replace(PROOF_NAME, PROOF_NAME.replace(/^f8/, 'f9'));
    expect(tampered).not.toBe(FLUID_STAKE_TX_CBOR);
    expect(checkPoolPosition({
      position: realPosition(), proofName: PROOF_NAME, pools: POOLS, cbor: lookup({ ...bothTxs, [FLUID_STAKE_TX]: tampered }), ...MINTED,
    })).toEqual({ verdict: 'need', txId: FLUID_STAKE_TX });
    expect(checkPoolPosition({
      position: realPosition(), proofName: PROOF_NAME, pools: POOLS,
      cbor: lookup({ ...bothTxs, [FLUID_CONFIG_TX]: FLUID_STAKE_TX_CBOR }), ...MINTED,
    })).toEqual({ verdict: 'need', txId: FLUID_CONFIG_TX });
    expect(checkPoolPosition({
      position: realPosition(), proofName: PROOF_NAME, pools: POOLS, cbor: lookup({ ...bothTxs, [FLUID_STAKE_TX]: 'zz' }), ...MINTED,
    })).toEqual({ verdict: 'need', txId: FLUID_STAKE_TX });
  });

  it('rejects a position whose reported output differs from the transaction\'s', () => {
    const [txIn, txOut] = realPosition();
    const inflated: Cardano.Utxo = [txIn, { ...txOut, value: { ...txOut.value, coins: txOut.value.coins + 1n } }];
    expect(checkPoolPosition({ position: inflated, proofName: PROOF_NAME, pools: POOLS, cbor: lookup(bothTxs), ...MINTED }))
      .toEqual({ verdict: 'rejected', reason: 'output-mismatch' });
  });

  it('rejects a position at an index the transaction did not create', () => {
    const [txIn, txOut] = realPosition();
    expect(checkPoolPosition({ position: [{ ...txIn, index: 7 }, txOut], proofName: PROOF_NAME, pools: POOLS, cbor: lookup(bothTxs), ...MINTED }))
      .toEqual({ verdict: 'rejected', reason: 'no-such-output' });
  });

  it('rejects a proof name the stake did not mint, or that is not a name at all', () => {
    expect(checkPoolPosition({ position: realPosition(), proofName: 'ab'.repeat(32), pools: POOLS, cbor: lookup(bothTxs), ...MINTED }))
      .toEqual({ verdict: 'rejected', reason: 'proof-not-minted' });
    expect(checkPoolPosition({ position: realPosition(), proofName: 'not hex', pools: POOLS, cbor: lookup(bothTxs), ...MINTED }))
      .toEqual({ verdict: 'rejected', reason: 'no-config-input' });
  });

  it('rejects a pool whose NFT name is not listed', () => {
    const pools = { ...POOLS, poolNftNames: ['00'.repeat(32)] };
    expect(checkPoolPosition({ position: realPosition(), proofName: PROOF_NAME, pools, cbor: lookup(bothTxs), ...MINTED }))
      .toEqual({ verdict: 'rejected', reason: 'not-a-pool' });
  });

  it('rejects a config input at another script', () => {
    const pools = { ...POOLS, configScriptHash: 'ee'.repeat(28) };
    expect(checkPoolPosition({ position: realPosition(), proofName: PROOF_NAME, pools, cbor: lookup(bothTxs), ...MINTED }))
      .toEqual({ verdict: 'rejected', reason: 'not-config-script' });
  });
});

// Synthetic transactions for the shapes no mainnet transaction has. Their ids are computed from
// their own bodies, so they pass the hash check exactly as a real one does.

const KEY_HASH = '11'.repeat(28);
const STAKING_SCRIPT = 'feaa5db64fbf8e2ec9d9913af3ceac45139ae0ca608966412eadb4f1';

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
  return {
    configRef,
    proofName,
    utxo,
    cbor: lookup({ [stake.id]: stake.cbor, [configWithPad.id]: configWithPad.cbor }),
  };
}

function check(s: ReturnType<typeof scenario>, pools: DappStakingPools = POOLS): PoolCheck {
  return checkPoolPosition({ position: s.utxo, proofName: s.proofName, pools, cbor: s.cbor, proofPolicy: PROOF_POLICY });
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
    expect(checkPoolPosition({
      position: [{ txId: stake.id as Cardano.TransactionId, index: 0, address: position.address }, position],
      proofName,
      pools: POOLS,
      cbor: lookup({ [stake.id]: stake.cbor, [config.id]: config.cbor }),
      proofPolicy: PROOF_POLICY,
    })).toEqual({ verdict: 'rejected', reason: 'not-config-script' });
  });

  it('rejects a position whose transaction did not mint its proof token (a token carried in from elsewhere)', () => {
    expect(check(scenario({ mint: [] }))).toEqual({ verdict: 'rejected', reason: 'proof-not-minted' });
    // A burn, two of them, or another name of the policy is not the stake that made this position.
    const s = scenario();
    expect(check(scenario({ mint: [[`${PROOF_POLICY}${s.proofName}`, 2n]] })).verdict).toBe('rejected');
    expect(check(scenario({ mint: [[`${PROOF_POLICY}${'ab'.repeat(32)}`, 1n]] })))
      .toEqual({ verdict: 'rejected', reason: 'proof-not-minted' });
  });

  it('requires the receipt to be minted under the same name when the deployment has a receipt policy', () => {
    const s = scenario();
    const withReceipt = (mint: [string, bigint][]) => {
      const t = scenario({ mint });
      return checkPoolPosition({
        position: t.utxo, proofName: t.proofName, pools: POOLS, cbor: t.cbor, proofPolicy: PROOF_POLICY, receiptPolicy: RECEIPT_POLICY,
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
    expect(checkPoolPosition({
      position: s.utxo, proofName: s.proofName, pools: POOLS, proofPolicy: PROOF_POLICY,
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
    expect(checkPoolPosition({
      position: [{ txId: stake.id as Cardano.TransactionId, index: 0, address: position.address }, position],
      proofName,
      pools: POOLS,
      cbor: lookup({ [stake.id]: stake.cbor, [config.id]: config.cbor }),
      proofPolicy: PROOF_POLICY,
    })).toEqual({ verdict: 'rejected', reason: 'config-no-such-output' });
  });
});
