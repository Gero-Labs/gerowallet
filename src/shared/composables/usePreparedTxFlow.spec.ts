// The shared page flow of a worker-prepared transaction, for its co-signed variant: after the
// wallet signs, a second party (Gero Drops' treasury, through Nexus) adds its witness, which is
// checked here before it is merged and submitted over the unchanged CBOR. Real keys, a real
// transaction and real witness sets: the checks are what is under test. Messaging is stubbed.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { ed25519 } from '@noble/curves/ed25519';

const { send, walletState, deviceSign, collateralCosign, prompt } = vi.hoisted(() => ({
  send: vi.fn(),
  walletState: {
    keys: { payment: [], change: [], stake: [] },
    utxos: [] as unknown[],
    loggedWallet: undefined as { type: string; network: string } | undefined,
  },
  deviceSign: vi.fn(),
  collateralCosign: vi.fn(),
  prompt: { begin: vi.fn(), end: vi.fn() },
}));

vi.mock('@/chrome/messaging', () => ({
  Messaging: { sendToBackgroundFromOptions: (...args: unknown[]) => send(...args) },
}));
vi.mock('@/stores/walletStore', () => ({ walletStore: walletState }));
vi.mock('@/shared/composables/useHardwareTxSigner', () => ({
  signsOnDevice: (type: string | undefined) => ['Ledger', 'Trezor', 'Keystone'].includes(type ?? ''),
  useHardwareTxSigner: () => ({ sign: (cbor: string) => deviceSign(cbor), keystone: {} }),
}));
vi.mock('@/api/nexus-collateral-api', () => ({
  nexusCollateralApi: { cosign: (...args: unknown[]) => collateralCosign(...args) },
}));
vi.mock('@/plugins/hardwareLoading', () => ({ default: prompt }));

import {
  PREPARED_TX_COSIGN_FAILED,
  PREPARED_TX_COSIGN_INVALID,
  PREPARED_TX_EXPIRED,
  usePreparedTxFlow,
  type PreparedTx,
} from './usePreparedTxFlow';
import { MessageTypes } from '@/models/MessageTypes';

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const key = (seed: number) => {
  const secret = new Uint8Array(32).fill(seed);
  return { secret, publicKey: hex(ed25519.getPublicKey(secret)) };
};
const USER = key(1);
const TREASURY = key(2);
const OTHER_TREASURY = key(3);

function transaction(seed: string) {
  const core = {
    id: '0'.repeat(64),
    body: { inputs: [{ txId: seed.repeat(64), index: 0 }], outputs: [], fee: 200_000n },
    witness: { signatures: new Map() },
  } as unknown as Cardano.Tx;
  const tx = Serialization.Transaction.fromCore(core);
  return { cbor: String(tx.toCbor()), id: String(tx.getId()) };
}
const TX = transaction('a');
const ANOTHER_TX = transaction('b');

const sign = (signer: { secret: Uint8Array }, txId: string) => hex(ed25519.sign(Buffer.from(txId, 'hex'), signer.secret));
const witnessSet = (core: Partial<Cardano.Witness>) =>
  String(Serialization.TransactionWitnessSet.fromCore({ signatures: new Map(), ...core } as Cardano.Witness).toCbor());
const vkeys = (...entries: [string, string][]) => witnessSet({ signatures: new Map(entries) as Cardano.Witness['signatures'] });
const signaturesOf = (cbor: string) =>
  Object.fromEntries(Serialization.TransactionWitnessSet.fromCbor(HexBlob(cbor)).vkeys()?.toCore() ?? []);

const USER_WITNESS = vkeys([USER.publicKey, sign(USER, TX.id)]);
const TREASURY_WITNESS = vkeys([TREASURY.publicKey, sign(TREASURY, TX.id)]);

type Summary = { txId: string; sponsoredCollateralRef?: undefined };
const SUMMARY: Summary = { txId: TX.id };

type Handler = (data: Record<string, unknown>) => unknown;
function respond(handlers: Partial<Record<string, Handler>>) {
  send.mockImplementation(async ({ method, data }: { method: string; data: Record<string, unknown> }) => {
    const handler = handlers[method];
    if (!handler) throw new Error(`unexpected ${method}`);
    return { data: handler(data) };
  });
}
const methods = () => send.mock.calls.map(([message]) => (message as { method: string }).method);
const submitted = () =>
  send.mock.calls
    .map(([message]) => message as { method: string; data: { txCbor?: string; witnessHex?: string } })
    .find((m) => m.method === MessageTypes.SUBMIT_TX)?.data;

/** A worker that prepares TX (with a claim id beside it), signs it with USER's key and accepts the submit. */
function worker(userWitness = USER_WITNESS, extra: Record<string, unknown> = { claimId: 'claim-1' }) {
  respond({
    [MessageTypes.DROPS_PREPARE_CLAIM]: () => ({ success: true, result: { txCbor: TX.cbor, txId: TX.id, summary: SUMMARY, ...extra } }),
    [MessageTypes.SIGN_TX]: () => ({ witnesses: userWitness }),
    [MessageTypes.SUBMIT_TX]: () => ({ txId: TX.id }),
  });
}

async function preparedFlow(options: Parameters<typeof usePreparedTxFlow<Summary>>[0]) {
  const flow = usePreparedTxFlow<Summary>(options);
  expect(await flow.prepare(MessageTypes.DROPS_PREPARE_CLAIM, { projectIds: [1] })).toBe(true);
  return flow;
}

describe('usePreparedTxFlow co-signing', () => {
  beforeEach(() => {
    send.mockReset();
    deviceSign.mockReset();
    collateralCosign.mockReset();
    walletState.loggedWallet = undefined;
  });

  it('calls cosign once with the prepared transaction and the user witness, then submits the merged set over the unchanged CBOR', async () => {
    worker();
    const cosign = vi.fn(async () => TREASURY_WITNESS);
    const flow = await preparedFlow({ cosign, preparedFields: ['claimId'] });

    expect(await flow.signAndSubmit()).toBe(true);

    expect(cosign).toHaveBeenCalledTimes(1);
    const [prepared, userWitness] = cosign.mock.calls[0] as unknown as [PreparedTx<Summary>, string];
    expect(prepared).toEqual({ txCbor: TX.cbor, txId: TX.id, summary: SUMMARY, fields: { claimId: 'claim-1' } });
    expect(userWitness).toBe(USER_WITNESS);
    expect(methods()).toEqual([MessageTypes.DROPS_PREPARE_CLAIM, MessageTypes.SIGN_TX, MessageTypes.SUBMIT_TX]);
    const submit = submitted()!;
    expect(submit.txCbor).toBe(TX.cbor);
    expect(signaturesOf(String(submit.witnessHex))).toEqual({
      [USER.publicKey]: sign(USER, TX.id),
      [TREASURY.publicKey]: sign(TREASURY, TX.id),
    });
    expect(flow.stage.value).toBe('done');
    expect(flow.submittedTxId.value).toBe(TX.id);
  });

  it('takes several treasury keys', async () => {
    worker();
    const both = vkeys([TREASURY.publicKey, sign(TREASURY, TX.id)], [OTHER_TREASURY.publicKey, sign(OTHER_TREASURY, TX.id)]);
    const flow = await preparedFlow({ cosign: async () => both });

    expect(await flow.signAndSubmit()).toBe(true);
    expect(Object.keys(signaturesOf(String(submitted()!.witnessHex)))).toHaveLength(3);
  });

  it('keeps the user witness set whole: its scripts stay and its signatures are unchanged', async () => {
    const script: Cardano.NativeScript = { __type: Cardano.ScriptType.Native, kind: Cardano.NativeScriptKind.RequireAnyOf, scripts: [] };
    const userWitness = witnessSet({
      signatures: new Map([[USER.publicKey, sign(USER, TX.id)]]) as Cardano.Witness['signatures'],
      scripts: [script],
    });
    worker(userWitness);
    const flow = await preparedFlow({ cosign: async () => TREASURY_WITNESS });

    expect(await flow.signAndSubmit()).toBe(true);
    const merged = Serialization.TransactionWitnessSet.fromCbor(HexBlob(String(submitted()!.witnessHex)));
    expect(merged.nativeScripts()?.toCore()).toEqual([script]);
    expect(signaturesOf(String(submitted()!.witnessHex))[USER.publicKey]).toBe(sign(USER, TX.id));
  });

  it('a cosign refusal the caller names (CLAIM_EXPIRED) is the failure: nothing is submitted and the claim is dropped', async () => {
    worker();
    class Refusal extends Error { constructor(readonly code: string) { super(code); } }
    const flow = await preparedFlow({
      cosign: async () => { throw new Refusal('CLAIM_EXPIRED'); },
      cosignFailureCode: (e) => (e instanceof Refusal ? e.code : undefined),
    });

    expect(await flow.signAndSubmit()).toBe(false);

    expect(flow.failure.value).toEqual({ code: 'CLAIM_EXPIRED', afterCosign: true });
    expect(methods()).not.toContain(MessageTypes.SUBMIT_TX);
    expect(flow.prepared.value).toBeNull();
    expect(flow.stage.value).toBe('idle');
  });

  it.each([undefined, PREPARED_TX_EXPIRED, 'SUBMIT_FAILED'])('a cosign failure named %s by nobody, or with a page code, is COSIGN_FAILED', async (named) => {
    worker();
    const flow = await preparedFlow({
      cosign: async () => { throw new Error('offline'); },
      cosignFailureCode: () => named,
    });

    expect(await flow.signAndSubmit()).toBe(false);
    expect(flow.failure.value).toEqual({ code: PREPARED_TX_COSIGN_FAILED, afterCosign: true });
    expect(methods()).not.toContain(MessageTypes.SUBMIT_TX);
  });

  const plutusData: Cardano.PlutusData = 42n;
  const invalid: [string, () => string][] = [
    ['not a witness set', () => 'deadbeef'],
    ['no signature', () => witnessSet({})],
    ['a signature over another transaction', () => vkeys([TREASURY.publicKey, sign(TREASURY, ANOTHER_TX.id)])],
    ['a signature by another key', () => vkeys([TREASURY.publicKey, sign(OTHER_TREASURY, TX.id)])],
    ['a second witness for the user key', () => vkeys([USER.publicKey, sign(USER, TX.id)])],
    ['one good and one bad signature', () => vkeys([TREASURY.publicKey, sign(TREASURY, TX.id)], [OTHER_TREASURY.publicKey, sign(TREASURY, TX.id)])],
    ['a native script', () => witnessSet({
      signatures: new Map([[TREASURY.publicKey, sign(TREASURY, TX.id)]]) as Cardano.Witness['signatures'],
      scripts: [{ __type: Cardano.ScriptType.Native, kind: Cardano.NativeScriptKind.RequireAnyOf, scripts: [] }],
    })],
    ['a datum', () => witnessSet({
      signatures: new Map([[TREASURY.publicKey, sign(TREASURY, TX.id)]]) as Cardano.Witness['signatures'],
      datums: [plutusData],
    })],
    ['a bootstrap witness', () => witnessSet({
      signatures: new Map([[TREASURY.publicKey, sign(TREASURY, TX.id)]]) as Cardano.Witness['signatures'],
      bootstrap: [{
        key: TREASURY.publicKey,
        signature: sign(TREASURY, TX.id),
        chainCode: 'cc'.repeat(32),
        addressAttributes: 'a0',
      } as unknown as Cardano.BootstrapWitness],
    })],
    ['a redeemer', () => witnessSet({
      signatures: new Map([[TREASURY.publicKey, sign(TREASURY, TX.id)]]) as Cardano.Witness['signatures'],
      redeemers: [{ index: 0, purpose: Cardano.RedeemerPurpose.spend, data: plutusData, executionUnits: { memory: 1, steps: 1 } }],
    })],
  ];
  it.each(invalid)('a co-signature with %s is refused (COSIGN_INVALID) and nothing is submitted', async (_label, answer) => {
    worker();
    const flow = await preparedFlow({ cosign: async () => answer() });

    expect(await flow.signAndSubmit()).toBe(false);

    expect(flow.failure.value).toEqual({ code: PREPARED_TX_COSIGN_INVALID, afterCosign: true });
    expect(methods()).not.toContain(MessageTypes.SUBMIT_TX);
    expect(flow.prepared.value).toBeNull();
    expect(flow.stage.value).toBe('idle');
  });

  it('refuses when the prepared id is not the id of the CBOR', async () => {
    respond({
      [MessageTypes.DROPS_PREPARE_CLAIM]: () => ({ success: true, result: { txCbor: TX.cbor, txId: ANOTHER_TX.id, summary: SUMMARY } }),
      [MessageTypes.SIGN_TX]: () => ({ witnesses: USER_WITNESS }),
      [MessageTypes.SUBMIT_TX]: () => ({ txId: TX.id }),
    });
    const flow = await preparedFlow({ cosign: async () => vkeys([TREASURY.publicKey, sign(TREASURY, ANOTHER_TX.id)]) });

    expect(await flow.signAndSubmit()).toBe(false);
    expect(flow.failure.value).toEqual({ code: PREPARED_TX_COSIGN_INVALID, afterCosign: true });
    expect(methods()).not.toContain(MessageTypes.SUBMIT_TX);
  });

  it('a refused submit after a good co-signature carries afterCosign', async () => {
    respond({
      [MessageTypes.DROPS_PREPARE_CLAIM]: () => ({ success: true, result: { txCbor: TX.cbor, txId: TX.id, summary: SUMMARY } }),
      [MessageTypes.SIGN_TX]: () => ({ witnesses: USER_WITNESS }),
      [MessageTypes.SUBMIT_TX]: () => ({ error: 'BadInputsUTxO' }),
    });
    const flow = await preparedFlow({ cosign: async () => TREASURY_WITNESS, submitRefusalCode: () => 'INPUT_SPENT' });

    expect(await flow.signAndSubmit()).toBe(false);
    expect(flow.failure.value).toEqual({ code: 'INPUT_SPENT', afterCosign: true });
  });

  it('an unconfirmed submit after a co-signature carries afterCosign', async () => {
    respond({
      [MessageTypes.DROPS_PREPARE_CLAIM]: () => ({ success: true, result: { txCbor: TX.cbor, txId: TX.id, summary: SUMMARY } }),
      [MessageTypes.SIGN_TX]: () => ({ witnesses: USER_WITNESS }),
      [MessageTypes.SUBMIT_TX]: () => ({ error: 'timeout' }),
    });
    const flow = await preparedFlow({ cosign: async () => TREASURY_WITNESS });

    expect(await flow.signAndSubmit()).toBe(false);
    expect(flow.failure.value).toEqual({ code: 'SUBMIT_FAILED', afterCosign: true });
  });

  it('a signing failure before the co-sign request carries no afterCosign', async () => {
    respond({
      [MessageTypes.DROPS_PREPARE_CLAIM]: () => ({ success: true, result: { txCbor: TX.cbor, txId: TX.id, summary: SUMMARY } }),
      [MessageTypes.SIGN_TX]: () => ({ error: 'device said no' }),
    });
    const cosign = vi.fn();
    const flow = await preparedFlow({ cosign });

    expect(await flow.signAndSubmit()).toBe(false);
    expect(flow.failure.value).toEqual({ code: 'SIGN_FAILED' });
    expect(cosign).not.toHaveBeenCalled();
  });

  it('co-signs after a device signature too', async () => {
    walletState.loggedWallet = { type: 'Ledger', network: 'Preprod' };
    worker();
    deviceSign.mockResolvedValue(USER_WITNESS);
    const cosign = vi.fn(async () => TREASURY_WITNESS);
    const flow = await preparedFlow({ cosign });

    expect(await flow.signAndSubmit()).toBe(true);
    expect(cosign).toHaveBeenCalledWith(expect.objectContaining({ txCbor: TX.cbor }), USER_WITNESS);
    expect(Object.keys(signaturesOf(String(submitted()!.witnessHex)))).toHaveLength(2);
  });

  it('any of several refusal messages reads as expiry', async () => {
    respond({
      [MessageTypes.DROPS_PREPARE_CLAIM]: () => ({ success: true, result: { txCbor: TX.cbor, txId: TX.id, summary: SUMMARY } }),
      [MessageTypes.SIGN_TX]: () => ({ error: 'second refusal' }),
    });
    const cosign = vi.fn();
    const flow = await preparedFlow({ cosign, refusalMessage: ['first refusal', 'second refusal'] });

    expect(await flow.signAndSubmit()).toBe(false);
    expect(flow.failure.value).toEqual({ code: PREPARED_TX_EXPIRED });
    expect(cosign).not.toHaveBeenCalled();
  });
});

describe('usePreparedTxFlow without cosign', () => {
  beforeEach(() => {
    send.mockReset();
    walletState.loggedWallet = undefined;
  });

  it('submits the worker witness exactly as returned, with no fields kept beside the prepared transaction', async () => {
    worker('opaque-witness');
    const flow = await preparedFlow({});

    expect(flow.prepared.value).toEqual({ txCbor: TX.cbor, txId: TX.id, summary: SUMMARY });
    expect(await flow.signAndSubmit()).toBe(true);
    expect(submitted()).toEqual({ txCbor: TX.cbor, witnessHex: 'opaque-witness' });
    expect(methods()).toEqual([MessageTypes.DROPS_PREPARE_CLAIM, MessageTypes.SIGN_TX, MessageTypes.SUBMIT_TX]);
  });

  it('a refused submit carries no afterCosign', async () => {
    respond({
      [MessageTypes.DROPS_PREPARE_CLAIM]: () => ({ success: true, result: { txCbor: TX.cbor, txId: TX.id, summary: SUMMARY } }),
      [MessageTypes.SIGN_TX]: () => ({ witnesses: USER_WITNESS }),
      [MessageTypes.SUBMIT_TX]: () => ({ error: 'BadInputsUTxO' }),
    });
    const flow = await preparedFlow({ submitRefusalCode: () => 'INPUT_SPENT' });

    expect(await flow.signAndSubmit()).toBe(false);
    expect(flow.failure.value).toEqual({ code: 'INPUT_SPENT' });
  });

  it('keeps only the named result fields that are non-empty strings', async () => {
    worker(USER_WITNESS, { claimId: 7, note: 'x', empty: '' });
    const flow = await preparedFlow({ preparedFields: ['claimId', 'note', 'empty'] });

    expect(flow.prepared.value?.fields).toEqual({ note: 'x' });
  });
});
