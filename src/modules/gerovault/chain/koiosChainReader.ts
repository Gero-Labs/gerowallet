/**
 * An independent chain reader for a backup holder's claim (GV-71): the public Koios API, so that no
 * step needs gero-sync, Nexus, gero-backend or any other Gero endpoint. Koios is the provider the
 * wallet already reads directly for the pool operator dashboard (`spo-api.ts`).
 *
 * What Koios says is used as little as possible:
 * - a UTxO is only a reference from Koios: its output is decoded from its creating transaction,
 *   whose body must hash to the reference's id and whose output must be at the address asked for;
 * - creating transactions are handed on as Koios gives them, and every consumer proves them again
 *   (`createUnsignedBundle`, `decodeVaultTransaction`);
 * - the stake account and the protocol parameters are display and sizing only: the script and the
 *   ledger decide what a claim can do, and a wrong fee is refused at submission;
 * - a submitted transaction's id must be the one its body hashes to.
 *
 * Requests carry no credential, no cookie and no wallet or device id: the vault's own addresses
 * only, as any light wallet sends them to a public provider.
 */
import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import type { VaultChainReader } from '@/modules/gerovault/contracts';
import type { SpendProtocolParameters } from '@/modules/gerovault/spend/buildSpend';
import type { VaultNetwork } from '@/shared/gerovault';
import type { ClaimStake } from '@/modules/gerovault/backup/claim';

export const KOIOS_BASES: Readonly<Record<VaultNetwork, string>> = Object.freeze({
  mainnet: 'https://api.koios.rest/api/v1',
  preprod: 'https://preprod.koios.rest/api/v1',
  preview: 'https://preview.koios.rest/api/v1',
});

/** Koios's page of rows, and the most UTxO references read for one address. */
const PAGE = 1000;
export const MAX_KOIOS_UTXOS = 3000;
/** Creating transactions asked for in one request. */
const TX_BATCH = 50;
const TIMEOUT_MS = 30_000;
const HASH = /^[0-9a-f]{64}$/;

export interface IndependentChainReader extends VaultChainReader {
  /** The vault's stake account by its reward address. */
  account(rewardAddress: string): Promise<ClaimStake>;
  /** The current epoch's parameters, as fee sizing needs them. */
  protocolParameters(): Promise<SpendProtocolParameters>;
  /** Where the reads go, for the screen to name. */
  readonly provider: string;
}

export class IndependentReadError extends Error {
  constructor(readonly code: 'UNAVAILABLE' | 'MALFORMED' | 'TOO_MANY_UTXOS' | 'SUBMIT_REFUSED' | 'OTHER_TX', message: string, readonly detail?: string) {
    super(message);
    this.name = 'IndependentReadError';
  }
}

type FetchLike = (input: string, init: RequestInit) => Promise<Pick<Response, 'ok' | 'status' | 'json' | 'text'>>;

export function createKoiosChainReader(network: VaultNetwork, fetchImpl: FetchLike = (input, init) => fetch(input, init)): IndependentChainReader {
  const base = KOIOS_BASES[network];
  const request = async (path: string, init: RequestInit = {}): Promise<unknown> => {
    let response: Awaited<ReturnType<FetchLike>>;
    try {
      response = await fetchImpl(`${base}${path}`, {
        ...init,
        credentials: 'omit',
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { accept: 'application/json', ...(init.headers ?? {}) },
      });
    } catch (error) {
      throw new IndependentReadError('UNAVAILABLE', 'Koios did not answer', error instanceof Error ? error.name : undefined);
    }
    if (!response.ok) throw new IndependentReadError(path === '/submittx' ? 'SUBMIT_REFUSED' : 'UNAVAILABLE', `Koios answered ${response.status}`, (await response.text().catch(() => '')).slice(0, 300));
    return response.json().catch(() => { throw new IndependentReadError('MALFORMED', 'Koios answered no JSON'); });
  };
  const post = (path: string, body: unknown) => request(path, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
  const rows = (value: unknown): Record<string, unknown>[] => {
    if (!Array.isArray(value) || value.some(r => !r || typeof r !== 'object')) throw new IndependentReadError('MALFORMED', 'Koios answered no rows');
    return value as Record<string, unknown>[];
  };

  const txCbor = async (hashes: string[]): Promise<Map<string, string>> => {
    const wanted = [...new Set(hashes.map(h => String(h).toLowerCase()))].filter(h => HASH.test(h));
    const found = new Map<string, string>();
    for (let i = 0; i < wanted.length; i += TX_BATCH) {
      for (const row of rows(await post('/tx_cbor', { _tx_hashes: wanted.slice(i, i + TX_BATCH) }))) {
        const hash = typeof row['tx_hash'] === 'string' ? row['tx_hash'].toLowerCase() : '';
        const cbor = typeof row['cbor'] === 'string' ? row['cbor'].toLowerCase() : '';
        if (HASH.test(hash) && /^[0-9a-f]+$/.test(cbor)) found.set(hash, cbor);
      }
    }
    return found;
  };

  async function utxos(address: string): Promise<Cardano.Utxo[]> {
    const refs: { txId: string; index: number }[] = [];
    for (let offset = 0; ; offset += PAGE) {
      const page = rows(await post(`/address_utxos?offset=${offset}&limit=${PAGE}`, { _addresses: [address], _extended: false }));
      for (const row of page) {
        if (row['is_spent'] === true || row['address'] !== address) continue;
        const txId = typeof row['tx_hash'] === 'string' ? row['tx_hash'].toLowerCase() : '';
        const index = row['tx_index'];
        if (!HASH.test(txId) || typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0) throw new IndependentReadError('MALFORMED', 'A UTxO row does not read');
        refs.push({ txId, index });
      }
      if (refs.length > MAX_KOIOS_UTXOS) throw new IndependentReadError('TOO_MANY_UTXOS', 'More UTxOs than this reader pages through');
      if (page.length < PAGE) break;
    }
    // Each output from its creating transaction, proven by its hash: never from Koios's JSON.
    const sources = await txCbor(refs.map(r => r.txId));
    return refs.map(({ txId, index }) => {
      const cbor = sources.get(txId);
      if (!cbor) throw new IndependentReadError('MALFORMED', 'A creating transaction is missing');
      let tx: Serialization.Transaction;
      try {
        tx = Serialization.Transaction.fromCbor(Serialization.TxCBOR(cbor));
      } catch {
        throw new IndependentReadError('MALFORMED', 'A creating transaction does not decode');
      }
      if (tx.body().hash() !== txId) throw new IndependentReadError('OTHER_TX', 'A creating transaction is not the one named');
      const output = tx.body().toCore().outputs[index];
      if (!output || output.address !== address) throw new IndependentReadError('MALFORMED', 'An output is not at the address');
      return [{ txId: Cardano.TransactionId(txId), index, address: Cardano.PaymentAddress(address) }, output] as Cardano.Utxo;
    });
  }

  async function account(rewardAddress: string): Promise<ClaimStake> {
    const [row] = rows(await post('/account_info', { _stake_addresses: [rewardAddress] }));
    if (!row) return { registered: false, rewardsLovelace: 0n, depositLovelace: 0n };
    const lovelace = (value: unknown): bigint => {
      if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(value)) throw new IndependentReadError('MALFORMED', 'An amount does not read');
      return BigInt(value);
    };
    return { registered: row['status'] === 'registered', rewardsLovelace: lovelace(row['rewards_available']), depositLovelace: lovelace(row['deposit']) };
  }

  async function protocolParameters(): Promise<SpendProtocolParameters> {
    const [tip] = rows(await request('/tip'));
    const epoch = tip?.['epoch_no'];
    if (typeof epoch !== 'number' || !Number.isSafeInteger(epoch)) throw new IndependentReadError('MALFORMED', 'The tip does not read');
    const [p] = rows(await request(`/epoch_params?_epoch_no=${epoch}`));
    const num = (value: unknown): number => {
      const n = typeof value === 'string' ? Number(value) : value;
      if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) throw new IndependentReadError('MALFORMED', 'A parameter does not read');
      return n;
    };
    return {
      minFeeCoefficient: num(p?.['min_fee_a']),
      minFeeConstant: num(p?.['min_fee_b']),
      coinsPerUtxoByte: num(p?.['coins_per_utxo_size']),
      maxTxSize: num(p?.['max_tx_size']),
      maxValueSize: num(p?.['max_val_size']),
      prices: { memory: num(p?.['price_mem']), steps: num(p?.['price_step']) },
      minFeeRefScriptCostPerByte: String(num(p?.['min_fee_ref_script_cost_per_byte'] ?? 0)),
    };
  }

  async function submit(cbor: string): Promise<string> {
    let expected: string;
    let bytes: Uint8Array;
    try {
      const tx = Serialization.Transaction.fromCbor(Serialization.TxCBOR(cbor));
      expected = tx.body().hash();
      bytes = Uint8Array.from(Buffer.from(HexBlob(cbor), 'hex'));
    } catch {
      throw new IndependentReadError('MALFORMED', 'Not a transaction');
    }
    const answer = await request('/submittx', { method: 'POST', body: bytes as unknown as BodyInit, headers: { 'content-type': 'application/cbor' } });
    if (typeof answer !== 'string' || answer.toLowerCase() !== expected) throw new IndependentReadError('OTHER_TX', 'Koios named another transaction');
    return expected;
  }

  return {
    network,
    provider: new URL(base).host,
    utxos,
    // A claim reads no history: the screen shows the UTxOs it spends.
    history: async () => [],
    txCbor,
    submit,
    account,
    protocolParameters,
  };
}
