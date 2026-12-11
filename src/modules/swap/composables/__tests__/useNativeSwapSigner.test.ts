import { describe, it, expect, vi, beforeEach } from 'vitest';

// vi.mock factories are hoisted above all other module code, so any outer variable a
// factory *immediately* dereferences (not just closes over) must itself be created via
// vi.hoisted() — otherwise it's still in its TDZ when the factory runs.
const { sendToBackgroundFromOptions, walletState, dispatchTrezor } = vi.hoisted(() => ({
  sendToBackgroundFromOptions: vi.fn(),
  walletState: {
    keys: { payment: [{ address: 'addr_p' }], change: [{ address: 'addr_c' }], stake: [] },
    utxos: [] as unknown[],
    loggedWallet: { type: 'Normal', baseAddress: 'addr_base' } as Record<string, unknown>,
  },
  dispatchTrezor: vi.fn(),
}));

vi.mock('@/chrome/messaging', () => ({
  Messaging: { sendToBackgroundFromOptions: (...a: unknown[]) => sendToBackgroundFromOptions(...a) },
}));
vi.mock('@/models/MessageTypes', () => ({ MessageTypes: { SIGN_TX: 'SIGN_TX', VERIFY_SPENDING_PASSWORD: 'VERIFY_SPENDING_PASSWORD', TREZOR: 'TREZOR' } }));
vi.mock('@/stores/walletStore', () => ({ walletStore: walletState }));
vi.mock('@/services/usageCounters/trackUsage', () => ({ trackUsage: vi.fn(), trackUsageOnce: vi.fn() }));
vi.mock('@/models/types', () => ({
  WalletType: { Normal: 'Normal', Ledger: 'Ledger', Trezor: 'Trezor', Keystone: 'Keystone' },
  Network: { MAINNET: 'Mainnet', PREPROD: 'Preprod', PREVIEW: 'Preview' },
}));
// Input values are proven from their creating transactions (provenInputs.spec.ts covers
// that with real CBOR). Here the proof answers what `proof.answer` says, by default that
// every input is exactly what the UTxO list claims.
const proof = vi.hoisted(() => ({ answer: null as null | ((refs: string[]) => { proven: Map<string, unknown>; unproven: string[] }) }));
vi.mock('@/shared/utils/provenInputs', async () => {
  const actual = await vi.importActual<typeof import('@/shared/utils/provenInputs')>('@/shared/utils/provenInputs');
  return {
    ...actual,
    proveOutputs: vi.fn(async (refs: Iterable<string>) => {
      const list = [...refs];
      if (proof.answer) return proof.answer(list);
      const claimed = new Map((walletState.utxos as [{ txId: string; index: number }, unknown][])
        .map(([txIn, txOut]) => [actual.outputRef(txIn), txOut]));
      const proven = new Map<string, unknown>();
      const unproven: string[] = [];
      for (const ref of list) {
        if (claimed.has(ref)) proven.set(ref, claimed.get(ref));
        else unproven.push(ref);
      }
      return { proven, unproven };
    }),
  };
});
// isTrezorWebUsbEnabled defaults OFF — the Trezor test below asserts THIS (flag-off)
// path explicitly. dispatchTrezor is mocked out too: it transitively imports
// trezor.ts, which reads `chrome.runtime.id` at module scope (no `chrome` global
// in this happy-dom test env), and the flag-off branch below never calls it anyway.
vi.mock('@/stores/featureFlagsStore', () => ({
  featureFlagsStore: { state: { flags: { isTrezorWebUsbEnabled: false } } },
}));
vi.mock('@/shared/utils/trezorDispatch', () => ({ dispatchTrezor: (...a: unknown[]) => dispatchTrezor(...a) }));

// HW-branch deps are only touched when dispatch actually reaches them (Ledger/Trezor/Keystone
// tests below just assert dispatch happens; these mocks let the module import cleanly).
vi.mock('@/shared/utils/ledger', () => ({
  default: {
    txToLedger: vi.fn().mockResolvedValue(new Map()),
    connectViaUSB: vi.fn().mockResolvedValue({}),
    connectViaBT: vi.fn().mockResolvedValue({}),
    releaseTransport: vi.fn().mockResolvedValue(undefined),
    countLedgerFailure: () => undefined,
    classifyLedgerError: vi.fn((e: { message?: string }) =>
      e?.message?.includes('No device selected')
        ? { message: 'No Ledger device found.', recognized: true }
        : { message: e?.message ?? '', recognized: false }),
  },
}));
vi.mock('@/shared/utils/keystone', () => ({
  createKeystoneSignRequest: vi.fn(() => ({ ur: { type: 'ur-type', cbor: Buffer.from('aa', 'hex') } })),
  parseSignature: vi.fn(() => ({ witnessSet: 'KEYSTONE_WIT' })),
  // The answer reader (request id or hash binding) is keystoneTxWitnessSet.spec.ts's subject.
  keystoneTxWitnessSet: vi.fn(async () => 'KEYSTONE_WIT'),
}));
vi.mock('@/utils/networks', () => ({ default: { resolveNetwork: vi.fn(() => ({})) } }));
const { lendPoolCollateral } = vi.hoisted(() => ({ lendPoolCollateral: vi.fn() }));
vi.mock('../swapCollateral', async () => ({
  ...(await vi.importActual<typeof import('../swapCollateral')>('../swapCollateral')),
  lendPoolCollateral: (...a: unknown[]) => lendPoolCollateral(...a),
}));
vi.mock('@cardano-sdk/core', async () => {
  const actual = await vi.importActual<typeof import('@cardano-sdk/core')>('@cardano-sdk/core');
  return {
    ...actual,
    Serialization: {
      ...actual.Serialization,
      // An empty transaction by default: it takes nothing, so the spend check passes and
      // the dispatch tests below exercise only dispatch. The budget tests set their own.
      Transaction: { fromCbor: vi.fn(() => ({ toCore: () => ({ body: { inputs: [], outputs: [], fee: 0n }, witness: {} }) })) },
      TransactionWitnessSet: { fromCore: vi.fn(() => ({ toCbor: () => 'LEDGER_TREZOR_WIT' })) },
    },
  };
});

import { Cardano, Serialization } from '@cardano-sdk/core';
import { useNativeSwapSigner } from '../useNativeSwapSigner';
import { swapSpendBound } from '../orderSpendBound';
import ledger from '@/shared/utils/ledger';
import i18n from '@/plugins/i18n';
import { utxoToCip30Hex } from '../utxoToCip30Hex';

// A mainnet wallet: its payment and stake keys, and the base address it derives from them.
const PAY = '5867c3b8e27840f556ac268b781578b14c5661fc63ee720dbeab663f';
const STAKE = '11223344556677889900aabbccddeeff00112233445566778899aabb';
const THIEF = 'ab'.repeat(28);
const keyCred = (hash: string) => ({ type: Cardano.CredentialType.KeyHash, hash: hash as Cardano.Credential['hash'] });
const baseAddress = (pay: string, stake: string) =>
  Cardano.BaseAddress.fromCredentials(Cardano.NetworkId.Mainnet, keyCred(pay), keyCred(stake)).toAddress().toBech32();
const OWN = baseAddress(PAY, STAKE);
// Minswap V2's order address (cardano-market-data MinswapV2TxBuilder.getOrderAddress).
const DEX = 'addr1w8p79rpkcdz8x9d6tft0x0dx5mwuzac2sa4gm8cvkw5hcnqst2ctf';
const FEE_ADDRESS = 'addr1q9cp2rvkjw0f75nsqyq5nhgp37e4w4hujqh8jmlju2zfscsem9ng9drvumcdpcrx7x9xygw68v8sxlhrftrnpqd045tqwrfqf7';
const TOKEN = `${'a'.repeat(56)}474552`;
const TX = 'f'.repeat(64);

type Data = Cardano.PlutusData;
const C = (alt: number, ...fields: Data[]): Data => ({ constructor: BigInt(alt), fields: { items: fields } });
const B = (hex: string): Data => Uint8Array.from(Buffer.from(hex, 'hex'));
const plutusAddress = (pay: string, stake: string) => C(0, C(0, B(pay)), C(0, C(0, C(0, B(stake)))));
/** The Minswap V2 order datum the aggregator writes (MinswapV2TxBuilder.assembleOrderDatum), paying `receiver`. */
const minswapV2Datum = (receiver = PAY, canceller = PAY) => C(0,
  C(0, B(canceller)), plutusAddress(receiver, STAKE), C(0), plutusAddress(receiver, STAKE), C(0),
  C(0, B('f5'.repeat(28)), B('82'.repeat(32))), C(0, C(1), C(0, 50_000_000n), 1_000n, C(1)), 2_000_000n, C(1));

interface Output {
  address: string;
  value: { coins: bigint; assets?: Map<string, bigint> };
  datum?: Data;
}

// A 100 ADA wallet UTxO, sold for TOKEN: `toDex` lovelace goes to a Minswap V2 order for the wallet, the rest returns.
function orderTx(toDex: bigint, extraAssetToDex?: [string, bigint], datum: Data = minswapV2Datum()) {
  const assets = new Map(extraAssetToDex ? [extraAssetToDex] : []);
  const outputs: Output[] = [
    { address: DEX, value: { coins: toDex, assets }, datum },
    { address: OWN, value: { coins: 100_000_000n - toDex - 200_000n } },
  ];
  return {
    body: { inputs: [{ txId: TX, index: 0 }], outputs, fee: 200_000n },
    witness: {},
  };
}

describe('useNativeSwapSigner', () => {
  beforeEach(() => {
    sendToBackgroundFromOptions.mockReset();
    dispatchTrezor.mockReset();
    walletState.loggedWallet = { type: 'Normal', baseAddress: 'addr_base' };
    walletState.utxos = [];
  });

  describe('refuses an order that takes more than the quote allows', () => {
    beforeEach(() => {
      // The wallet's own address comes from its derived keys, never from the UTxO list.
      walletState.loggedWallet = { type: 'Normal', baseAddress: OWN, network: 'Mainnet' };
      proof.answer = null;
    });
    // 50 ADA typed: the leg is 5.5 ADA of DEX overhead and the 1.2 ADA minimum service fee.
    const bound = swapSpendBound({ tokenIn: 'lovelace', amountIn: 50_000_000n });
    const signWith = async (core: unknown) => {
      vi.mocked(Serialization.Transaction.fromCbor).mockReturnValueOnce({ toCore: () => core } as never);
      walletState.utxos = [[{ txId: TX, index: 0 }, { address: OWN, value: { coins: 100_000_000n } }]];
      sendToBackgroundFromOptions
        .mockResolvedValueOnce({ data: { success: true } })
        .mockResolvedValueOnce({ data: { witnesses: 'WIT' } });
      const { signer } = useNativeSwapSigner({ orderBuilder: 'swapAggregator', getPassword: async () => 'pw', getPrfBytes: async () => new Uint8Array(), getSpendBound: () => bound });
      return signer.signTx('CBOR');
    };

    it('signs 50 ADA sold plus the order leg', async () => {
      await expect(signWith(orderTx(56_700_000n))).resolves.toBe('WIT');
    });

    it('refuses a lovelace more than the amount sold plus the leg', async () => {
      await expect(signWith(orderTx(56_700_001n))).rejects.toMatchObject({ name: 'TxIntentMismatchError', violations: ['spendExceeded'] });
    });

    it('takes a budget the host works out asynchronously', async () => {
      vi.mocked(Serialization.Transaction.fromCbor).mockReturnValueOnce({ toCore: () => orderTx(90_000_000n) } as never);
      walletState.utxos = [[{ txId: TX, index: 0 }, { address: OWN, value: { coins: 100_000_000n } }]];
      const { signer } = useNativeSwapSigner({
        orderBuilder: 'swapAggregator',
        getPassword: async () => 'pw', getPrfBytes: async () => new Uint8Array(), getSpendBound: async () => bound,
      });
      await expect(signer.signTx('CBOR')).rejects.toMatchObject({ name: 'TxIntentMismatchError', violations: ['spendExceeded'] });
      expect(sendToBackgroundFromOptions).not.toHaveBeenCalled();
    });

    it('refuses more ADA than the amount sold plus the leg, before asking for anything', async () => {
      await expect(signWith(orderTx(90_000_000n))).rejects.toMatchObject({ name: 'TxIntentMismatchError', violations: ['spendExceeded'] });
      expect(sendToBackgroundFromOptions).not.toHaveBeenCalled();
    });

    it('refuses a token the order was not selling', async () => {
      walletState.utxos = [];
      const core = orderTx(52_000_000n, [TOKEN, 5n]);
      core.body.inputs.push({ txId: TX, index: 1 });
      vi.mocked(Serialization.Transaction.fromCbor).mockReturnValueOnce({ toCore: () => core } as never);
      walletState.utxos = [
        [{ txId: TX, index: 0 }, { address: OWN, value: { coins: 100_000_000n } }],
        [{ txId: TX, index: 1 }, { address: OWN, value: { coins: 0n, assets: new Map([[TOKEN, 5n]]) } }],
      ];
      const { signer } = useNativeSwapSigner({ orderBuilder: 'swapAggregator', getPassword: async () => 'pw', getPrfBytes: async () => new Uint8Array(), getSpendBound: () => bound });
      await expect(signer.signTx('CBOR')).rejects.toMatchObject({ violations: ['spendExceeded'] });
    });

    it('without a quote, refuses an order that sends ADA away', async () => {
      vi.mocked(Serialization.Transaction.fromCbor).mockReturnValueOnce({ toCore: () => orderTx(10_000_000n) } as never);
      walletState.utxos = [[{ txId: TX, index: 0 }, { address: OWN, value: { coins: 100_000_000n } }]];
      const { signer } = useNativeSwapSigner({ orderBuilder: 'swapAggregator', getPassword: async () => 'pw', getPrfBytes: async () => new Uint8Array() });
      await expect(signer.signTx('CBOR')).rejects.toMatchObject({ name: 'TxIntentMismatchError' });
    });

    it('refuses an order whose input the UTxO list understates', async () => {
      // gero-sync claims 100 ADA; the transaction that created the input says 1,000 ADA.
      proof.answer = (refs) => ({
        proven: new Map(refs.map((ref) => [ref, { address: OWN, value: { coins: 1_000_000_000n } }])),
        unproven: [],
      });
      await expect(signWith(orderTx(56_700_000n))).rejects.toMatchObject({ name: 'TxIntentMismatchError', violations: ['misreportedInput'] });
      expect(sendToBackgroundFromOptions).not.toHaveBeenCalled();
    });

    it('refuses an order with an input it cannot prove', async () => {
      proof.answer = (refs) => ({ proven: new Map(), unproven: refs });
      await expect(signWith(orderTx(56_700_000n))).rejects.toMatchObject({ name: 'TxIntentMismatchError', violations: ['unprovenInput'] });
      expect(sendToBackgroundFromOptions).not.toHaveBeenCalled();
    });

    // 2026-11-29: in a page the UTxO list arrives through the store broadcast, which turns
    // the token Map into a plain object and bigints into strings. Comparing that with the
    // proof threw, and every swap spending a UTxO that holds a token was refused.
    it('signs an order spending a UTxO that holds a token, as a page holds it', async () => {
      const core = orderTx(56_700_000n);
      core.body.outputs[1].value.assets = new Map([[TOKEN, 7n]]); // the token comes back as change
      vi.mocked(Serialization.Transaction.fromCbor).mockReturnValueOnce({ toCore: () => core } as never);
      walletState.utxos = [[{ txId: TX, index: 0 }, { address: OWN, value: { coins: '100000000', assets: { [TOKEN]: '7' } } }]];
      proof.answer = (refs) => ({
        proven: new Map(refs.map((ref) => [ref, { address: OWN, value: { coins: 100_000_000n, assets: new Map([[TOKEN, 7n]]) } }])),
        unproven: [],
      });
      sendToBackgroundFromOptions
        .mockResolvedValueOnce({ data: { success: true } })
        .mockResolvedValueOnce({ data: { witnesses: 'WIT' } });
      const { signer } = useNativeSwapSigner({ orderBuilder: 'swapAggregator', getPassword: async () => 'pw', getPrfBytes: async () => new Uint8Array(), getSpendBound: () => bound });
      await expect(signer.signTx('CBOR')).resolves.toBe('WIT');
    });

    it('still refuses a token count the page\'s UTxO list misstates', async () => {
      vi.mocked(Serialization.Transaction.fromCbor).mockReturnValueOnce({ toCore: () => orderTx(56_700_000n) } as never);
      walletState.utxos = [[{ txId: TX, index: 0 }, { address: OWN, value: { coins: '100000000', assets: { [TOKEN]: '1' } } }]];
      proof.answer = (refs) => ({
        proven: new Map(refs.map((ref) => [ref, { address: OWN, value: { coins: 100_000_000n, assets: new Map([[TOKEN, 7n]]) } }])),
        unproven: [],
      });
      const { signer } = useNativeSwapSigner({ orderBuilder: 'swapAggregator', getPassword: async () => 'pw', getPrfBytes: async () => new Uint8Array(), getSpendBound: () => bound });
      await expect(signer.signTx('CBOR')).rejects.toMatchObject({ name: 'TxIntentMismatchError', violations: ['misreportedInput'] });
      expect(sendToBackgroundFromOptions).not.toHaveBeenCalled();
    });

    it('does not count an address the UTxO list names as the wallet\'s change', async () => {
      // A UTxO list that names the DEX address as the wallet's: the "change" back to it is still an outflow.
      const core = orderTx(62_000_000n);
      core.body.outputs[1].address = DEX;
      vi.mocked(Serialization.Transaction.fromCbor).mockReturnValueOnce({ toCore: () => core } as never);
      walletState.utxos = [
        [{ txId: TX, index: 0 }, { address: OWN, value: { coins: 100_000_000n } }],
        [{ txId: TX, index: 5 }, { address: DEX, value: { coins: 1_000_000n } }],
      ];
      const { signer } = useNativeSwapSigner({ orderBuilder: 'swapAggregator', getPassword: async () => 'pw', getPrfBytes: async () => new Uint8Array(), getSpendBound: () => bound });
      // Not change, and not an order either: an order script output with no datum.
      await expect(signer.signTx('CBOR')).rejects.toMatchObject({ violations: ['spendExceeded', 'foreignOrderRecipient'] });
    });

    it('refuses a transaction it cannot decode', async () => {
      vi.mocked(Serialization.Transaction.fromCbor).mockImplementationOnce(() => { throw new Error('bad cbor'); });
      const { signer } = useNativeSwapSigner({ orderBuilder: 'swapAggregator', getPassword: async () => 'pw', getPrfBytes: async () => new Uint8Array() });
      await expect(signer.signTx('CBOR')).rejects.toMatchObject({ name: 'TxIntentMismatchError' });
      expect(sendToBackgroundFromOptions).not.toHaveBeenCalled();
    });
  });

  describe('refuses an order that pays anyone but the wallet, within its budget', () => {
    beforeEach(() => {
      walletState.loggedWallet = { type: 'Normal', baseAddress: OWN, network: 'Mainnet' };
      walletState.utxos = [[{ txId: TX, index: 0 }, { address: OWN, value: { coins: 100_000_000n } }]];
      proof.answer = null;
    });
    // 50 ADA typed: the budget is 56.7 ADA, and the fee output may carry the 1.2 ADA minimum.
    const bound = swapSpendBound({ tokenIn: 'lovelace', amountIn: 50_000_000n });
    const signerFor = (orderBuilder: 'swapAggregator' | 'realfi' = 'swapAggregator') =>
      useNativeSwapSigner({ orderBuilder, getPassword: async () => 'pw', getPrfBytes: async () => new Uint8Array(), getSpendBound: () => bound }).signer;
    const sign = (core: unknown, orderBuilder?: 'swapAggregator' | 'realfi') => {
      vi.mocked(Serialization.Transaction.fromCbor).mockReturnValueOnce({ toCore: () => core } as never);
      sendToBackgroundFromOptions
        .mockResolvedValueOnce({ data: { success: true } })
        .mockResolvedValueOnce({ data: { witnesses: 'WIT' } });
      return signerFor(orderBuilder).signTx('CBOR');
    };
    /** `toDex` (55.5 ADA) to the order, the aggregator fee, the rest back to the wallet. */
    const withFee = (fee: bigint, datum?: Data, toDex = 55_500_000n) => {
      const core = orderTx(toDex, undefined, datum);
      core.body.outputs.splice(1, 0, { address: FEE_ADDRESS, value: { coins: fee } });
      core.body.outputs[2].value = { coins: 100_000_000n - toDex - fee - 200_000n };
      return core;
    };
    const refused = (violations: string[]) => ({
      name: 'TxIntentMismatchError',
      message: i18n.t('txGuard.orderMismatch'),
      violations,
    });

    it('signs a genuine order with the aggregator fee', async () => {
      await expect(sign(withFee(1_200_000n))).resolves.toBe('WIT');
    });

    it('refuses an order whose datum pays out to someone else, before asking for anything', async () => {
      await expect(sign(withFee(1_200_000n, minswapV2Datum(THIEF)))).rejects.toMatchObject(refused(['foreignOrderRecipient']));
      expect(sendToBackgroundFromOptions).not.toHaveBeenCalled();
    });

    it('refuses an order someone else can cancel', async () => {
      await expect(sign(withFee(1_200_000n, minswapV2Datum(PAY, THIEF)))).rejects.toMatchObject(refused(['foreignOrderRecipient']));
      expect(sendToBackgroundFromOptions).not.toHaveBeenCalled();
    });

    it('refuses part of the budget sent to a key address dressed as a fee', async () => {
      const core = withFee(1_200_000n);
      core.body.outputs[1] = { address: baseAddress(THIEF, STAKE), value: { coins: 1_200_000n } };
      await expect(sign(core)).rejects.toMatchObject(refused(['foreignOrderRecipient']));
      expect(sendToBackgroundFromOptions).not.toHaveBeenCalled();
    });

    it('refuses an aggregator fee over the cap, though the order stays within its budget', async () => {
      // 54.7 ADA to the order and 2 ADA of fee: exactly the 56.7 ADA budget, but the fee is over 1.2 ADA.
      await expect(sign(withFee(2_000_000n, undefined, 54_700_000n))).rejects.toMatchObject(refused(['foreignOrderRecipient', 'spendExceeded']));
      expect(sendToBackgroundFromOptions).not.toHaveBeenCalled();
    });

    it('as the RealFi signer, refuses a DEX order and the aggregator fee', async () => {
      await expect(sign(withFee(1_200_000n), 'realfi')).rejects.toMatchObject(refused(['foreignOrderRecipient']));
      expect(sendToBackgroundFromOptions).not.toHaveBeenCalled();
    });

    it('refuses a redirected order on a Ledger before the device sees it', async () => {
      walletState.loggedWallet = { type: 'Ledger', baseAddress: OWN, network: 'Mainnet', chain: 'Cardano' };
      vi.mocked(ledger.txToLedger).mockClear();
      await expect(sign(withFee(1_200_000n, minswapV2Datum(THIEF)))).rejects.toMatchObject(refused(['foreignOrderRecipient']));
      expect(ledger.txToLedger).not.toHaveBeenCalled();
    });

    it('reports a refused order as refused, even when the Ledger could not be reached', async () => {
      walletState.loggedWallet = { type: 'Ledger', baseAddress: OWN, network: 'Mainnet', chain: 'Cardano' };
      vi.mocked(ledger.connectViaUSB).mockRejectedValueOnce(new Error("Failed to execute 'requestDevice' on 'USB': No device selected."));
      vi.mocked(ledger.txToLedger).mockClear();
      await expect(sign(withFee(1_200_000n, minswapV2Datum(THIEF)))).rejects.toMatchObject(refused(['foreignOrderRecipient']));
      expect(ledger.txToLedger).not.toHaveBeenCalled();
    });

    it('reports a refusal only once the connect has settled, so the host frees the Ledger the user picks', async () => {
      walletState.loggedWallet = { type: 'Ledger', baseAddress: OWN, network: 'Mainnet', chain: 'Cardano' };
      let pick: (v: Error | null) => void = () => {};
      const picker = new Promise<Error | null>((r) => { pick = r; });
      vi.mocked(Serialization.Transaction.fromCbor).mockReturnValueOnce({ toCore: () => withFee(1_200_000n, minswapV2Datum(THIEF)) } as never);
      const signer = useNativeSwapSigner({
        orderBuilder: 'swapAggregator',
        getPassword: async () => 'pw',
        getPrfBytes: async () => new Uint8Array(),
        getSpendBound: () => bound,
        takeDeviceConnect: () => picker,
      }).signer;
      let settled = false;
      const signing = signer.signTx('CBOR').finally(() => { settled = true; });
      await new Promise((r) => setTimeout(r, 0));
      expect(settled).toBe(false); // the picker is still open

      pick(null);
      await expect(signing).rejects.toMatchObject(refused(['foreignOrderRecipient']));
    });

    it('reports a refusal over Bluetooth at once, and frees the Ledger once the slow connect settles', async () => {
      walletState.loggedWallet = { type: 'Ledger', baseAddress: OWN, network: 'Mainnet', chain: 'Cardano' };
      const link = { id: 'this attempt' };
      let connected: () => void = () => {};
      vi.mocked(ledger.connectViaBT).mockReturnValueOnce(new Promise((r) => { connected = () => r(link as never); }));
      vi.mocked(ledger.releaseTransport).mockClear();
      vi.mocked(Serialization.Transaction.fromCbor).mockReturnValueOnce({ toCore: () => withFee(1_200_000n, minswapV2Datum(THIEF)) } as never);
      const signer = useNativeSwapSigner({
        orderBuilder: 'swapAggregator',
        getPassword: async () => 'pw',
        getPrfBytes: async () => new Uint8Array(),
        getSpendBound: () => bound,
        getIsBT: () => true,
      }).signer;

      await expect(signer.signTx('CBOR')).rejects.toMatchObject(refused(['foreignOrderRecipient']));
      expect(ledger.releaseTransport).not.toHaveBeenCalled();

      connected();
      await new Promise((r) => setTimeout(r, 0));
      // Only this attempt's connection, so a retry's newer one is left alone.
      expect(ledger.releaseTransport).toHaveBeenCalledWith(link);
    });

    it('reports an unreachable Ledger with a message to act on, once the order passes its checks', async () => {
      walletState.loggedWallet = { type: 'Ledger', baseAddress: OWN, network: 'Mainnet', chain: 'Cardano' };
      vi.mocked(ledger.connectViaUSB).mockRejectedValueOnce(new Error("Failed to execute 'requestDevice' on 'USB': No device selected."));
      vi.mocked(ledger.txToLedger).mockClear();
      await expect(sign(withFee(1_200_000n))).rejects.toMatchObject({ name: 'DeviceConnectError', message: 'No Ledger device found.' });
      expect(ledger.txToLedger).not.toHaveBeenCalled();
    });

    it('uses the connect the host started on the click instead of asking the device again', async () => {
      walletState.loggedWallet = { type: 'Ledger', baseAddress: OWN, network: 'Mainnet', chain: 'Cardano' };
      vi.mocked(ledger.connectViaUSB).mockClear();
      vi.mocked(ledger.txToLedger).mockClear();
      const closedPicker = Object.assign(new Error('No Ledger device found.'), { name: 'DeviceConnectError' });
      vi.mocked(Serialization.Transaction.fromCbor).mockReturnValueOnce({ toCore: () => withFee(1_200_000n) } as never);
      const signer = useNativeSwapSigner({
        orderBuilder: 'swapAggregator',
        getPassword: async () => 'pw',
        getPrfBytes: async () => new Uint8Array(),
        getSpendBound: () => bound,
        takeDeviceConnect: () => Promise.resolve(closedPicker),
      }).signer;
      await expect(signer.signTx('CBOR')).rejects.toBe(closedPicker);
      expect(ledger.connectViaUSB).not.toHaveBeenCalled();
      expect(ledger.txToLedger).not.toHaveBeenCalled();
    });
  });

  // A page's UTxOs come through the store broadcast: tokens as a plain object, coins and
  // quantities as decimal strings. The worker stores an ADA-only UTxO with no `assets`
  // at all (nexusUtxo.ts), so these fixtures leave it out.
  describe('getCollateral', () => {
    const signerFor = () => useNativeSwapSigner({ orderBuilder: 'swapAggregator', getPassword: async () => 'pw', getPrfBytes: async () => new Uint8Array() }).signer;
    const utxo = (index: number, value: unknown) => [{ txId: TX, index }, { address: OWN, value }] as unknown as Cardano.Utxo;

    beforeEach(() => {
      lendPoolCollateral.mockReset();
      lendPoolCollateral.mockResolvedValue('POOL');
    });

    it('offers the smallest ADA-only UTxO of 5 ADA or more, held as a page holds it', async () => {
      const smallest = utxo(2, { coins: '6000000' });
      walletState.utxos = [
        utxo(0, { coins: '5500000', assets: { [TOKEN]: '7' } }),
        utxo(1, { coins: '9000000' }),
        smallest,
        utxo(3, { coins: '4000000' }),
      ];
      expect(await signerFor().getCollateral()).toEqual([utxoToCip30Hex(smallest)]);
      expect(lendPoolCollateral).not.toHaveBeenCalled();
    });

    it('never offers a UTxO holding a token, in either shape', async () => {
      walletState.utxos = [
        utxo(0, { coins: '50000000', assets: { [TOKEN]: '7' } }),
        utxo(1, { coins: 50_000_000n, assets: new Map([[TOKEN, 7n]]) }),
      ];
      expect(await signerFor().getCollateral()).toEqual(['POOL']);
    });

    it('still reads the worker shape', async () => {
      const own = utxo(0, { coins: 6_000_000n });
      walletState.utxos = [own];
      expect(await signerFor().getCollateral()).toEqual([utxoToCip30Hex(own)]);
    });

    it('skips a UTxO whose value cannot be read instead of failing', async () => {
      walletState.utxos = [utxo(0, { coins: 'not a number' }), utxo(1, { coins: '6000000', assets: { [TOKEN]: 'x' } })];
      expect(await signerFor().getCollateral()).toEqual(['POOL']);
    });
  });

  it('getAddresses maps walletStore.keys + baseAddress', async () => {
    const { signer } = useNativeSwapSigner({ orderBuilder: 'swapAggregator', getPassword: async () => 'pw', getPrfBytes: async () => new Uint8Array() });
    expect(await signer.getAddresses()).toEqual({ used: ['addr_p', 'addr_c'], change: 'addr_base' });
  });

  it('password path: verifies password then SIGN_TX partialSign, returns witnesses', async () => {
    sendToBackgroundFromOptions
      .mockResolvedValueOnce({ data: { success: true } })              // VERIFY_SPENDING_PASSWORD
      .mockResolvedValueOnce({ data: { witnesses: 'WIT' } });          // SIGN_TX
    const { signer } = useNativeSwapSigner({ orderBuilder: 'swapAggregator', getPassword: async () => 'pw', getPrfBytes: async () => new Uint8Array() });
    const wit = await signer.signTx('CBOR');
    expect(wit).toBe('WIT');
    const signCall = sendToBackgroundFromOptions.mock.calls.at(-1)![0];
    expect(signCall.method).toBe('SIGN_TX');
    expect(signCall.data.txCbor).toBe('CBOR');       // opaque cbor unchanged
    expect(signCall.data.partialSign).toBe(true);
    expect(signCall.data.mergeWitnesses).toBe(false);
  });

  it('PRF path: SIGN_TX with privateKeyBytes, no password', async () => {
    walletState.loggedWallet = { type: 'Normal', encryptionMethod: 'prf', baseAddress: 'addr_base' };
    sendToBackgroundFromOptions.mockResolvedValueOnce({ data: { witnesses: 'WIT2' } });
    const { signer } = useNativeSwapSigner({ orderBuilder: 'swapAggregator', getPassword: async () => '', getPrfBytes: async () => new Uint8Array([1, 2, 3]) });
    expect(await signer.signTx('CBOR')).toBe('WIT2');
    const call = sendToBackgroundFromOptions.mock.calls.at(-1)![0];
    expect(call.data.privateKeyBytes).toEqual([1, 2, 3]);
    expect(call.data.password).toBeUndefined();
  });

  it('throws when SIGN_TX returns no witnesses', async () => {
    sendToBackgroundFromOptions
      .mockResolvedValueOnce({ data: { success: true } })
      .mockResolvedValueOnce({ data: { error: 'bad password' } });
    const { signer } = useNativeSwapSigner({ orderBuilder: 'swapAggregator', getPassword: async () => 'pw', getPrfBytes: async () => new Uint8Array() });
    await expect(signer.signTx('CBOR')).rejects.toThrow(/bad password|Signing failed/);
  });

  // The aggregator selects inputs with no cap. A swap from a wallet spread over small
  // UTxOs can come back larger than any node accepts: refuse it before it is signed.
  it('refuses a transaction larger than the network accepts, before asking for a password', async () => {
    const { signer } = useNativeSwapSigner({ orderBuilder: 'swapAggregator', getPassword: async () => 'pw', getPrfBytes: async () => new Uint8Array() });
    const oversized = 'a'.repeat(2 * 16_384);
    await expect(signer.signTx(oversized)).rejects.toMatchObject({
      name: 'TxIntentMismatchError',
      message: i18n.t('swap.txTooLarge'),
      violations: ['txTooLarge'],
    });
    expect(sendToBackgroundFromOptions).not.toHaveBeenCalled();
  });

  it('throws when password verification fails', async () => {
    sendToBackgroundFromOptions.mockResolvedValueOnce({ data: { success: false } });
    const { signer } = useNativeSwapSigner({ orderBuilder: 'swapAggregator', getPassword: async () => 'wrong', getPrfBytes: async () => new Uint8Array() });
    await expect(signer.signTx('CBOR')).rejects.toThrow();
    expect(sendToBackgroundFromOptions).toHaveBeenCalledTimes(1); // never reaches SIGN_TX
  });

  it('dispatches Ledger wallets to the client-side Ledger branch (not SIGN_TX)', async () => {
    walletState.loggedWallet = { type: 'Ledger', baseAddress: 'addr_base', chain: 'Cardano', network: 'Mainnet' };
    const { signer } = useNativeSwapSigner({ orderBuilder: 'swapAggregator', getPassword: async () => '', getPrfBytes: async () => new Uint8Array() });
    const wit = await signer.signTx('CBOR');
    expect(wit).toBe('LEDGER_TREZOR_WIT');
    expect(sendToBackgroundFromOptions).not.toHaveBeenCalled();
  });

  it('opens a Ledger before checking the order, while the user\'s click is still recent', async () => {
    walletState.loggedWallet = { type: 'Ledger', baseAddress: 'addr_base', chain: 'Cardano', network: 'Mainnet' };
    vi.mocked(ledger.connectViaUSB).mockClear();
    vi.mocked(ledger.txToLedger).mockClear();
    const getSpendBound = vi.fn(async () => null);
    const { signer } = useNativeSwapSigner({ orderBuilder: 'swapAggregator', getSpendBound, getPassword: async () => '', getPrfBytes: async () => new Uint8Array() });
    await signer.signTx('CBOR');
    const connected = vi.mocked(ledger.connectViaUSB).mock.invocationCallOrder[0];
    expect(connected).toBeLessThan(getSpendBound.mock.invocationCallOrder[0]);
    expect(connected).toBeLessThan(vi.mocked(ledger.txToLedger).mock.invocationCallOrder[0]);
  });

  it('dispatches Trezor wallets to MessageTypes.TREZOR via the flag-OFF path (not SIGN_TX, not dispatchTrezor)', async () => {
    // isTrezorWebUsbEnabled defaults to false (mocked above) — this asserts the
    // flag-OFF branch specifically: Messaging.sendToBackgroundFromOptions is used,
    // and the WebUSB dispatchTrezor helper is never invoked.
    walletState.loggedWallet = { type: 'Trezor', baseAddress: 'addr_base' };
    sendToBackgroundFromOptions.mockResolvedValueOnce({ data: { success: true, signatures: [] } });
    const { signer } = useNativeSwapSigner({ orderBuilder: 'swapAggregator', getPassword: async () => '', getPrfBytes: async () => new Uint8Array() });
    const wit = await signer.signTx('CBOR');
    expect(wit).toBe('LEDGER_TREZOR_WIT');
    const call = sendToBackgroundFromOptions.mock.calls.at(-1)![0];
    expect(call.method).toBe('TREZOR');
    expect(call.data.txCbor).toBe('CBOR');
    expect(dispatchTrezor).not.toHaveBeenCalled();
  });

  it('dispatches Keystone wallets to the QR flow; onKeystoneScan resolves signTx', async () => {
    walletState.loggedWallet = { type: 'Keystone', baseAddress: 'addr_base' };
    const { signer, keystone } = useNativeSwapSigner({ orderBuilder: 'swapAggregator', getPassword: async () => '', getPrfBytes: async () => new Uint8Array() });
    const pending = signer.signTx('CBOR');
    // The order is checked (inputs proven) before the QR dialog opens.
    await vi.waitFor(() => expect(keystone.keystoneShow.value).toBe(true));
    keystone.onKeystoneScan({} as never);
    expect(await pending).toBe('KEYSTONE_WIT');
    expect(sendToBackgroundFromOptions).not.toHaveBeenCalled();
  });

  it('failKeystone rejects signTx with the provided error message (not "cancelled")', async () => {
    walletState.loggedWallet = { type: 'Keystone', baseAddress: 'addr_base' };
    const { signer, keystone } = useNativeSwapSigner({ orderBuilder: 'swapAggregator', getPassword: async () => '', getPrfBytes: async () => new Uint8Array() });
    const pending = signer.signTx('CBOR');
    await vi.waitFor(() => expect(keystone.keystoneShow.value).toBe(true));
    keystone.failKeystone('bad QR code');
    await expect(pending).rejects.toThrow('bad QR code');
    expect(keystone.keystoneShow.value).toBe(false);
  });
});
