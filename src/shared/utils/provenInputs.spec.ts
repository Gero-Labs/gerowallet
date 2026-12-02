import { describe, expect, it, vi } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { backendSource, historySource, outputRef, proveOutputs, proveOwnInputs, provenOutput, provenTxOutput, sameOutput, tokenEntries } from './provenInputs';

const keyCred = (c: string) => ({ type: Cardano.CredentialType.KeyHash, hash: c.repeat(56) as Cardano.Credential['hash'] });
const base = (pay: string, stake: string) =>
  Cardano.BaseAddress.fromCredentials(Cardano.NetworkId.Testnet, keyCred(pay), keyCred(stake)).toAddress().toBech32();
const OWN = base('a', 'b');
const OTHER = base('c', 'd');
const TOKEN = `${'a'.repeat(56)}474552` as Cardano.AssetId;

/**
 * A value as a page's walletStore holds it: it came through the store broadcast
 * (walletStore serializeValue), where Maps become plain objects and bigints decimal
 * strings. 2026-11-29: comparing that with a proof threw, and the swap signer refused
 * every swap spending a UTxO that holds a token.
 */
const asBroadcast = <T>(value: T): T => JSON.parse(JSON.stringify(value, (_key, v: unknown) =>
  typeof v === 'bigint' ? v.toString() : v instanceof Map ? Object.fromEntries(v) : v));

/** Real transaction CBOR paying `coins` to OWN (output 0) and 2 ADA to OTHER (output 1). */
function creatingTx(coins: bigint, opts: { invalid?: boolean; seed?: string } = {}) {
  const core = {
    id: '0'.repeat(64),
    body: {
      inputs: [{ txId: (opts.seed ?? '1').repeat(64), index: 0 }],
      outputs: [
        { address: OWN, value: { coins, assets: new Map([[TOKEN, 7n]]) } },
        { address: OTHER, value: { coins: 2_000_000n } },
      ],
      fee: 200_000n,
      ...(opts.invalid ? { collateralReturn: { address: OWN, value: { coins: 4_000_000n } } } : {}),
    },
    witness: { signatures: new Map() },
    ...(opts.invalid ? { isValid: false } : {}),
  } as unknown as Cardano.Tx;
  const tx = Serialization.Transaction.fromCore(core);
  return { cbor: tx.toCbor(), hash: String(tx.getId()) };
}

describe('provenOutput', () => {
  it('reads an output from CBOR that hashes to the claimed transaction id', () => {
    const { cbor, hash } = creatingTx(100_000_000n);
    const out = provenOutput(cbor, hash, 0);
    expect(String(out?.address)).toBe(OWN);
    expect(out?.value.coins).toBe(100_000_000n);
    expect(out?.value.assets?.get(TOKEN)).toBe(7n);
  });

  it('rejects CBOR of another transaction served under the claimed id (a tampered value)', () => {
    const real = creatingTx(1_000_000_000n);
    const tampered = creatingTx(1_000_000n); // same shape, smaller value: a different body, so a different id
    expect(provenOutput(tampered.cbor, real.hash, 0)).toBeNull();
  });

  it('rejects an index the transaction did not create, and undecodable CBOR', () => {
    const { cbor, hash } = creatingTx(5_000_000n);
    expect(provenOutput(cbor, hash, 2)).toBeNull();
    expect(provenOutput('deadbeef', hash, 0)).toBeNull();
  });

  it('a transaction whose scripts failed created only its collateral return', () => {
    const { cbor, hash } = creatingTx(5_000_000n, { invalid: true });
    expect(provenOutput(cbor, hash, 0)).toBeNull();
    expect(provenOutput(cbor, hash, 2)?.value.coins).toBe(4_000_000n);
  });
});

describe('provenTxOutput', () => {
  it('serves the serialized output of CBOR that hashes to the claimed transaction id', () => {
    const { cbor, hash } = creatingTx(100_000_000n);
    const proven = provenTxOutput(cbor, hash.toUpperCase(), 0);
    expect(proven.failure).toBeUndefined();
    expect(proven.output?.address().toBech32()).toBe(OWN);
    expect(proven.output?.amount().coin()).toBe(100_000_000n);
  });

  it('says why it could not: not a transaction, another transaction, no such output', () => {
    const real = creatingTx(1_000_000_000n);
    const tampered = creatingTx(1_000_000n);
    expect(provenTxOutput('deadbeef', real.hash, 0)).toEqual({ failure: 'undecodable' });
    expect(provenTxOutput('not hex', real.hash, 0)).toEqual({ failure: 'undecodable' });
    expect(provenTxOutput(tampered.cbor, real.hash, 0)).toEqual({ failure: 'wrong-transaction' });
    expect(provenTxOutput(real.cbor, real.hash, 2)).toEqual({ failure: 'no-such-output' });
    expect(provenTxOutput(real.cbor, real.hash, -1)).toEqual({ failure: 'no-such-output' });
  });

  it('a failed-scripts transaction has only its collateral return, at index = number of outputs', () => {
    const { cbor, hash } = creatingTx(5_000_000n, { invalid: true });
    expect(provenTxOutput(cbor, hash, 0)).toEqual({ failure: 'no-such-output' });
    expect(provenTxOutput(cbor, hash, 2).output?.amount().coin()).toBe(4_000_000n);
  });
});

describe('proveOutputs', () => {
  it('proves from the wallet history first and fetches only what is missing', async () => {
    const a = creatingTx(10_000_000n, { seed: '2' });
    const b = creatingTx(20_000_000n, { seed: '3' });
    const fetchMore = vi.fn(async (hashes: string[]) => new Map(hashes.filter((h) => h === b.hash).map((h) => [h, b.cbor])));
    const { proven, unproven } = await proveOutputs(
      [`${a.hash}#0`, `${b.hash}#1`],
      [historySource([{ tx_hash: a.hash, cbor: a.cbor }]), fetchMore],
    );
    expect(unproven).toEqual([]);
    expect(proven.get(`${a.hash}#0`)?.value.coins).toBe(10_000_000n);
    expect(String(proven.get(`${b.hash}#1`)?.address)).toBe(OTHER);
    expect(fetchMore).toHaveBeenCalledWith([b.hash]);
  });

  it('ignores a source that serves the wrong CBOR and moves on to the next', async () => {
    const real = creatingTx(1_000_000_000n, { seed: '4' });
    const lie = creatingTx(1_000_000n, { seed: '4' });
    const { proven, unproven } = await proveOutputs([`${real.hash}#0`], [
      async () => new Map([[real.hash, lie.cbor]]),
      async () => { throw new Error('offline'); },
      async () => new Map([[real.hash, real.cbor]]),
    ]);
    expect(unproven).toEqual([]);
    expect(proven.get(`${real.hash}#0`)?.value.coins).toBe(1_000_000_000n);
  });

  it('reports what no source can prove', async () => {
    const a = creatingTx(1n, { seed: '5' });
    const { proven, unproven } = await proveOutputs([`${a.hash}#0`, 'not-a-ref'], [async () => new Map()]);
    expect(proven.size).toBe(0);
    expect(unproven.sort()).toEqual([`${a.hash}#0`, 'not-a-ref'].sort());
  });
});

describe('backendSource', () => {
  const BACKEND = 'https://api.gero.test';

  it('asks gero-backend transactions/cbor for the hashes, on the wallet\'s network', async () => {
    const a = creatingTx(3n, { seed: '6' });
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify([{ tx_hash: a.hash.toUpperCase(), cbor: a.cbor, block_height: '1' }]), { status: 200 }));
    const found = await backendSource('Preprod', fetchImpl as unknown as typeof fetch, BACKEND)([a.hash]);
    expect(found.get(a.hash)).toBe(a.cbor);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${BACKEND}/api/transactions/cbor?chain=CARDANO&network=PREPROD`);
    expect(JSON.parse(String(init.body))).toEqual([a.hash]);
    expect(init.credentials).toBe('omit');
  });

  it('has nothing for a network the backend does not serve, or without a backend', async () => {
    const fetchImpl = vi.fn();
    expect((await backendSource('Stagenet', fetchImpl as unknown as typeof fetch, BACKEND)(['a'.repeat(64)])).size).toBe(0);
    expect((await backendSource('Mainnet', fetchImpl as unknown as typeof fetch, '')(['a'.repeat(64)])).size).toBe(0);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('fails on an error answer, so the next source is tried', async () => {
    const fetchImpl = vi.fn(async () => new Response('busy', { status: 429 }));
    await expect(backendSource('Mainnet', fetchImpl as unknown as typeof fetch, BACKEND)(['a'.repeat(64)])).rejects.toThrow('429');
  });

  it('proves nothing with CBOR that does not hash to the id asked for, whoever serves it', async () => {
    const real = creatingTx(5_000_000n, { seed: '7' });
    const forged = creatingTx(1n, { seed: '8' });
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify([{ tx_hash: real.hash, cbor: forged.cbor }]), { status: 200 }));
    const { proven, unproven } = await proveOutputs([`${real.hash}#0`], [backendSource('Mainnet', fetchImpl as unknown as typeof fetch, BACKEND)]);
    expect(proven.size).toBe(0);
    expect(unproven).toEqual([`${real.hash}#0`]);
  });
});

describe('sameOutput / outputRef', () => {
  it('compares address and value, tokens included', () => {
    const a = { address: OWN, value: { coins: 5n, assets: new Map([[TOKEN, 1n]]) } } as unknown as Cardano.TxOut;
    expect(sameOutput(a, { ...a })).toBe(true);
    expect(sameOutput(a, { ...a, value: { coins: 5n } } as Cardano.TxOut)).toBe(false);
    expect(sameOutput(a, { ...a, address: OTHER } as Cardano.TxOut)).toBe(false);
  });

  it('compares a page\'s UTxO (tokens as a plain object) with its proof', () => {
    const proven = { address: OWN, value: { coins: 5n, assets: new Map([[TOKEN, 7n]]) } } as unknown as Cardano.TxOut;
    const claimed = asBroadcast(proven);
    expect(claimed.value.assets).not.toBeInstanceOf(Map);
    expect(sameOutput(claimed, proven)).toBe(true);
    expect(sameOutput(asBroadcast({ ...proven, value: { coins: 5n, assets: new Map([[TOKEN, 6n]]) } }), proven)).toBe(false);
    expect(sameOutput(asBroadcast({ ...proven, value: { coins: 5n } }), proven)).toBe(false);
    const extra = new Map([[TOKEN, 7n], [`${'b'.repeat(56)}01` as Cardano.AssetId, 1n]]);
    expect(sameOutput(asBroadcast({ ...proven, value: { coins: 5n, assets: extra } }), proven)).toBe(false);
  });

  it('treats an empty token object and a zero quantity as no tokens', () => {
    const adaOnly = { address: OWN, value: { coins: 5n } } as unknown as Cardano.TxOut;
    expect(sameOutput({ ...adaOnly, value: { coins: 5n, assets: {} } } as unknown as Cardano.TxOut, adaOnly)).toBe(true);
    expect(sameOutput({ ...adaOnly, value: { coins: 5n, assets: { [TOKEN]: '0' } } } as unknown as Cardano.TxOut, adaOnly)).toBe(true);
  });

  it('fails closed on a quantity it cannot read', () => {
    const proven = { address: OWN, value: { coins: 5n, assets: new Map([[TOKEN, 7n]]) } } as unknown as Cardano.TxOut;
    for (const bad of ['abc', null, { nested: 1 }, '7.5']) {
      const claimed = { address: OWN, value: { coins: '5', assets: { [TOKEN]: bad } } } as unknown as Cardano.TxOut;
      expect(() => sameOutput(claimed, proven)).toThrow();
    }
  });

  it('reads tokens in either shape', () => {
    expect(tokenEntries(new Map([[TOKEN, 7n]]))).toEqual([[TOKEN, 7n]]);
    expect(tokenEntries({ [TOKEN]: '7' })).toEqual([[TOKEN, 7n]]);
    expect(tokenEntries(undefined)).toEqual([]);
  });

  it('formats refs the way txIntentGuard does', () => {
    expect(outputRef({ txId: 'AB'.repeat(32), index: 3 })).toBe(`${'ab'.repeat(32)}#3`);
  });
});

describe('proveOwnInputs', () => {
  const spending = (inputs: { txId: string; index: number }[], extra: Partial<Cardano.TxBody> = {}): Cardano.Tx =>
    ({ id: '9'.repeat(64), body: { inputs, outputs: [], fee: 200_000n, ...extra }, witness: { signatures: new Map() } } as unknown as Cardano.Tx);

  it('values the wallet\'s inputs from their creating transaction and leaves out other addresses\' outputs', async () => {
    const { cbor, hash } = creatingTx(50_000_000n);
    const tx = spending([{ txId: hash, index: 0 }, { txId: hash, index: 1 }]);
    const claimed: Cardano.Utxo[] = [[{ txId: hash as Cardano.TransactionId, index: 0, address: OWN as Cardano.PaymentAddress },
      { address: OWN as Cardano.PaymentAddress, value: { coins: 50_000_000n, assets: new Map([[TOKEN, 7n]]) } }]];
    const result = await proveOwnInputs(tx, { ownAddresses: [OWN], claimed, sources: [historySource([{ tx_hash: hash, cbor }])] });
    expect(result.violation).toBeUndefined();
    expect(result.ownUtxos?.map(([txIn, txOut]) => [`${txIn.txId}#${txIn.index}`, txOut.value.coins])).toEqual([[`${hash}#0`, 50_000_000n]]);
  });

  it('refuses an input no source proves, and one the UTxO list misreports', async () => {
    const { cbor, hash } = creatingTx(50_000_000n);
    const tx = spending([{ txId: hash, index: 0 }]);
    expect((await proveOwnInputs(tx, { ownAddresses: [OWN], claimed: [], sources: [historySource([])] })).violation)
      .toBe('unprovenInput');
    const understated: Cardano.Utxo[] = [[{ txId: hash as Cardano.TransactionId, index: 0, address: OWN as Cardano.PaymentAddress },
      { address: OWN as Cardano.PaymentAddress, value: { coins: 1_000_000n, assets: new Map([[TOKEN, 7n]]) } }]];
    expect((await proveOwnInputs(tx, { ownAddresses: [OWN], claimed: understated, sources: [historySource([{ tx_hash: hash, cbor }])] })).violation)
      .toBe('misreportedInput');
  });

  it('proves a page\'s UTxO list (broadcast shape) and still catches a misstated token count', async () => {
    const { cbor, hash } = creatingTx(50_000_000n);
    const tx = spending([{ txId: hash, index: 0 }]);
    const utxo = (tokens: bigint): Cardano.Utxo => asBroadcast([{ txId: hash as Cardano.TransactionId, index: 0, address: OWN as Cardano.PaymentAddress },
      { address: OWN as Cardano.PaymentAddress, value: { coins: 50_000_000n, assets: new Map([[TOKEN, tokens]]) } }]);
    const sources = [historySource([{ tx_hash: hash, cbor }])];
    const ok = await proveOwnInputs(tx, { ownAddresses: [OWN], claimed: [utxo(7n)], sources });
    expect(ok.violation).toBeUndefined();
    expect(ok.ownUtxos?.length).toBe(1);
    expect((await proveOwnInputs(tx, { ownAddresses: [OWN], claimed: [utxo(6n)], sources })).violation).toBe('misreportedInput');
  });

  it('does not ask about an input a script spends', async () => {
    const tx = spending([{ txId: 'f'.repeat(64), index: 0 }]);
    (tx as { witness: Cardano.Witness }).witness = {
      signatures: new Map(),
      redeemers: [{ purpose: Cardano.RedeemerPurpose.spend, index: 0, data: 0n, executionUnits: { memory: 0, steps: 0 } }],
    } as unknown as Cardano.Witness;
    const result = await proveOwnInputs(tx, { ownAddresses: [OWN], claimed: [], sources: [historySource([])] });
    expect(result).toEqual({ ownUtxos: [] });
  });
});
