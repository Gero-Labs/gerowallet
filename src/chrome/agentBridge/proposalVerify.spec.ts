import { describe, expect, it } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import * as ed25519 from '@noble/ed25519';
import { blake2bHex } from 'blakejs';
import {
  assembleSigned, payableAddress, proposalAmount, requiredSignatures, verifyProposedPayment,
  type PaymentExpectation,
} from './proposalVerify';

const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
/** An enterprise address: header 6 = key, 7 = script; low nibble is the network id. */
const enterprise = (hash: string, header = '60') => Cardano.Address.fromBytes(HexBlob(header + hash)).toBech32();

const secret = (byte: number) => new Uint8Array(32).fill(byte);
const keyOf = async (byte: number) => {
  const pub = hex(await ed25519.getPublicKeyAsync(secret(byte)));
  return { secret: secret(byte), pub, hash: blake2bHex(Uint8Array.from(Buffer.from(pub, 'hex')), undefined, 28) };
};

const recipient = enterprise('01'.repeat(28));
const SLOT = 1000;
/** A network's fee rule: lovelace per byte, and the constant. */
const FEE_RULE = { perByte: 44n, constant: 155_381n };

async function fixture() {
  const first = await keyOf(1);
  const second = await keyOf(2);
  const stake = await keyOf(3);
  const own1 = enterprise(first.hash);
  const own2 = enterprise(second.hash);
  const inputs = [
    { txId: Cardano.TransactionId('ab'.repeat(32)), index: 0 },
    { txId: Cardano.TransactionId('cd'.repeat(32)), index: 1 },
  ];
  const expectation: PaymentExpectation = {
    to: recipient,
    lovelace: 2_000_000n,
    ownAddresses: new Set([own1, own2]),
    ownInputs: new Map([
      [`${'ab'.repeat(32)}#0`, { address: own1, coins: 6_000_000n }],
      [`${'cd'.repeat(32)}#1`, { address: own2, coins: 4_000_000n }],
    ]),
    validUntilSlot: SLOT,
    networkId: 0,
    minFee: FEE_RULE,
  };
  const body = (changes: Partial<Cardano.TxBody> = {}): Cardano.TxBody => ({
    inputs,
    outputs: [
      { address: Cardano.PaymentAddress(recipient), value: { coins: 2_000_000n } },
      { address: Cardano.PaymentAddress(own1), value: { coins: 7_800_000n } },
    ],
    fee: 200_000n,
    validityInterval: { invalidHereafter: Cardano.Slot(SLOT) },
    ...changes,
  });
  const cbor = (changes: Partial<Cardano.TxBody> = {}, extra: Partial<Cardano.Tx> = {}) => Serialization.Transaction.fromCore({
    id: Cardano.TransactionId('0'.repeat(64)), body: body(changes), witness: { signatures: new Map() }, ...extra,
  }).toCbor();
  return { first, second, stake, own1, own2, expectation, cbor };
}

async function witnessSet(txCbor: string, keys: Array<{ secret: Uint8Array; pub: string }>): Promise<string> {
  const id = Serialization.Transaction.fromCbor(HexBlob(txCbor)).getId();
  const signatures = new Map<string, string>();
  for (const key of keys) signatures.set(key.pub, hex(await ed25519.signAsync(Uint8Array.from(Buffer.from(id, 'hex')), key.secret)));
  return Serialization.TransactionWitnessSet.fromCore({ signatures } as unknown as Cardano.Witness).toCbor();
}

describe('what an assistant may ask for', () => {
  it('reads an amount in the smallest unit: whole, above zero, at most 17 digits', () => {
    expect(proposalAmount('2000000')).toBe(2_000_000n);
    for (const bad of ['0', '-1', '1.5', '01', '1e6', '', ' 5', '1'.repeat(18), 5, null, undefined]) expect(proposalAmount(bad)).toBeNull();
  });

  it('accepts only a key address of the wallet\'s own network, as written', () => {
    expect(payableAddress(recipient, 0)).toBe(recipient);
    // The same key on the other network id.
    expect(payableAddress(recipient, 1)).toBeNull();
    expect(payableAddress(enterprise('01'.repeat(28), '61'), 1)).toBe(enterprise('01'.repeat(28), '61'));
    // A script address: money sent there without a datum can be lost.
    expect(payableAddress(enterprise('01'.repeat(28), '70'), 0)).toBeNull();
    expect(payableAddress(recipient.toUpperCase(), 0)).toBeNull();
    for (const bad of ['', 'addr_test1nonsense', 42, null]) expect(payableAddress(bad, 0)).toBeNull();
  });
});

describe('a built payment is checked against what was asked', () => {
  it('accepts exactly the payment and names its id, fee and the keys that must sign', async () => {
    const { expectation, cbor, first, second } = await fixture();
    const verified = verifyProposedPayment(cbor(), expectation);
    expect(verified.fee).toBe(200_000n);
    expect(verified.txId).toBe(Serialization.Transaction.fromCbor(HexBlob(cbor())).getId());
    expect([...verified.signers].sort()).toEqual([first.hash, second.hash].sort());
  });

  it('refuses another recipient, another amount, or a foreign output', async () => {
    const { expectation, cbor, own1 } = await fixture();
    const other = enterprise('09'.repeat(28));
    expect(() => verifyProposedPayment(cbor(), { ...expectation, lovelace: 2_000_001n })).toThrow();
    expect(() => verifyProposedPayment(cbor(), { ...expectation, to: other })).toThrow();
    expect(() => verifyProposedPayment(cbor({ outputs: [
      { address: Cardano.PaymentAddress(recipient), value: { coins: 2_000_000n } },
      { address: Cardano.PaymentAddress(other), value: { coins: 1_000_000n } },
      { address: Cardano.PaymentAddress(own1), value: { coins: 6_800_000n } },
    ] }), expectation)).toThrow();
  });

  it('refuses an input that is not one of the wallet\'s own', async () => {
    const { expectation, cbor } = await fixture();
    expect(() => verifyProposedPayment(cbor(), { ...expectation, ownInputs: new Map([[`${'ab'.repeat(32)}#0`, { address: [...expectation.ownAddresses][0], coins: 10_000_000n }]]) })).toThrow();
  });

  it('refuses a validity end other than the one asked for, or none', async () => {
    const { expectation, cbor } = await fixture();
    expect(() => verifyProposedPayment(cbor({ validityInterval: { invalidHereafter: Cardano.Slot(SLOT + 1) } }), expectation)).toThrow();
    expect(() => verifyProposedPayment(cbor({ validityInterval: {} }), expectation)).toThrow();
    expect(() => verifyProposedPayment(cbor({ validityInterval: { invalidBefore: Cardano.Slot(1), invalidHereafter: Cardano.Slot(SLOT) } }), expectation)).toThrow();
  });

  it('refuses anything a plain payment does not have', async () => {
    const { expectation, cbor, own1 } = await fixture();
    const reward = Cardano.RewardAccount.fromCredential({ type: Cardano.CredentialType.KeyHash, hash: ('07'.repeat(28)) as never }, Cardano.NetworkId.Testnet);
    const refused: Array<[string, string]> = [
      ['a withdrawal', cbor({ withdrawals: [{ stakeAddress: reward, quantity: 5n }] })],
      ['a required signer', cbor({ requiredExtraSignatures: ['07'.repeat(28) as never] })],
      ['a reference input', cbor({ referenceInputs: [{ txId: Cardano.TransactionId('ef'.repeat(32)), index: 0 }] })],
      ['collateral', cbor({ collaterals: [{ txId: Cardano.TransactionId('ab'.repeat(32)), index: 0 }] })],
      ['a datum on the payment', cbor({ outputs: [
        { address: Cardano.PaymentAddress(recipient), value: { coins: 2_000_000n }, datumHash: 'aa'.repeat(32) as never },
        { address: Cardano.PaymentAddress(own1), value: { coins: 7_800_000n } },
      ] })],
      ['a token on the payment', cbor({ outputs: [
        { address: Cardano.PaymentAddress(recipient), value: { coins: 2_000_000n, assets: new Map([[Cardano.AssetId('bb'.repeat(28) + '01'), 1n]]) } },
        { address: Cardano.PaymentAddress(own1), value: { coins: 7_800_000n } },
      ] })],
      ['a fee above the bound', cbor({ fee: 5_000_001n })],
      ['metadata', cbor({}, { auxiliaryData: { blob: new Map([[674n, 'hello']]) } })],
      ['signatures already inside', cbor({}, { witness: { signatures: new Map([['11'.repeat(32), '22'.repeat(64)]]) } as never })],
    ];
    for (const [what, bytes] of refused) expect(() => verifyProposedPayment(bytes, expectation), what).toThrow();
    expect(() => verifyProposedPayment('zz', expectation)).toThrow();
  });

  it('refuses a transaction whose inputs do not equal its outputs and fee', async () => {
    const { expectation, cbor, own1 } = await fixture();
    // One ADA of the wallet's inputs is in no output and not in the fee.
    const short = cbor({ outputs: [
      { address: Cardano.PaymentAddress(recipient), value: { coins: 2_000_000n } },
      { address: Cardano.PaymentAddress(own1), value: { coins: 6_800_000n } },
    ] });
    expect(() => verifyProposedPayment(short, expectation)).toThrow(/balance/);
    // The same bytes balance when the wallet's inputs hold one ADA less.
    const inputs = new Map(expectation.ownInputs);
    inputs.set(`${'ab'.repeat(32)}#0`, { address: own1, coins: 5_000_000n });
    expect(verifyProposedPayment(short, { ...expectation, ownInputs: inputs }).fee).toBe(200_000n);
  });

  it('holds every token of the inputs to come back to the wallet', async () => {
    const { expectation, cbor, own1 } = await fixture();
    const token = Cardano.AssetId('bb'.repeat(28) + '01');
    const inputs = new Map(expectation.ownInputs);
    inputs.set(`${'ab'.repeat(32)}#0`, { address: own1, coins: 6_000_000n, assets: new Map([[token, 5n]]) });
    const withTokens = { ...expectation, ownInputs: inputs };
    // The plain fixture drops the five tokens.
    expect(() => verifyProposedPayment(cbor(), withTokens)).toThrow(/balance/);
    const kept = cbor({ outputs: [
      { address: Cardano.PaymentAddress(recipient), value: { coins: 2_000_000n } },
      { address: Cardano.PaymentAddress(own1), value: { coins: 7_800_000n, assets: new Map([[token, 5n]]) } },
    ] });
    expect(verifyProposedPayment(kept, withTokens).fee).toBe(200_000n);
  });

  it('refuses a body key a payment does not have, read from the bytes themselves', async () => {
    const { expectation, cbor } = await fixture();
    const tx = cbor();
    const body = Serialization.Transaction.fromCbor(HexBlob(tx)).body().toCbor();
    expect(tx.startsWith('84' + body)).toBe(true);
    expect(body.startsWith('a4')).toBe(true);
    // The same body with a fifth entry under key 25, which no era defines.
    const padded = '84' + 'a5' + body.slice(2) + '181900' + tx.slice(2 + body.length);
    expect(() => verifyProposedPayment(padded, expectation)).toThrow(/bodyKeys/);
  });

  it('refuses a transaction marked invalid, and a network id that is not the wallet\'s', async () => {
    const { expectation, cbor } = await fixture();
    expect(() => verifyProposedPayment(cbor({}, { isValid: false }), expectation)).toThrow();
    expect(() => verifyProposedPayment(cbor({ networkId: Cardano.NetworkId.Mainnet }), expectation)).toThrow(/networkId/);
    expect(verifyProposedPayment(cbor({ networkId: Cardano.NetworkId.Testnet }), expectation).fee).toBe(200_000n);
  });

  it('accepts a payment to one of the wallet\'s own addresses', async () => {
    const { expectation, cbor, own1 } = await fixture();
    const toSelf = cbor({ outputs: [
      { address: Cardano.PaymentAddress(own1), value: { coins: 2_000_000n } },
      { address: Cardano.PaymentAddress(own1), value: { coins: 7_800_000n } },
    ] });
    expect(verifyProposedPayment(toSelf, { ...expectation, to: own1 }).fee).toBe(200_000n);
  });
});

describe('signatures', () => {
  it('keeps the signatures of the inputs\' keys and leaves out any other, such as a stake key\'s', async () => {
    const { expectation, cbor, first, second, stake } = await fixture();
    const tx = cbor();
    const { signers } = verifyProposedPayment(tx, expectation);
    const kept = await requiredSignatures(tx, await witnessSet(tx, [first, second, stake]), signers);
    expect([...kept.keys()].sort()).toEqual([first.pub, second.pub].sort());
  });

  it('refuses when a needed signature is missing, or does not sign this transaction', async () => {
    const { expectation, cbor, first, second } = await fixture();
    const tx = cbor();
    const { signers } = verifyProposedPayment(tx, expectation);
    await expect(requiredSignatures(tx, await witnessSet(tx, [first]), signers)).rejects.toThrow();
    // Signed over another body (a different fee).
    await expect(requiredSignatures(tx, await witnessSet(cbor({ fee: 200_001n }), [first, second]), signers)).rejects.toThrow();
    await expect(requiredSignatures(tx, 'zz', signers)).rejects.toThrow();
  });

  it('puts the signatures on the transaction without touching its body', async () => {
    const { expectation, cbor, first, second } = await fixture();
    const tx = cbor();
    const { signers, txId } = verifyProposedPayment(tx, expectation);
    const signed = assembleSigned(tx, await requiredSignatures(tx, await witnessSet(tx, [first, second]), signers));
    const parsed = Serialization.Transaction.fromCbor(HexBlob(signed));
    expect(parsed.getId()).toBe(txId);
    expect(parsed.toCore().witness.signatures.size).toBe(2);
  });
});

/** What the network asks for a transaction of this many bytes. */
const minimum = (bytes: number) => FEE_RULE.constant + FEE_RULE.perByte * BigInt(bytes);
// Nexus 1bb15354 sizes a transfer's fee for two fixed witnesses and an 80-byte margin.
const BUILDER_WITNESS_BUDGET = 2 * (128 + 34) + 80;

/** A payment from `count` inputs, each at its own key's address, with change to the first. */
async function spread(count: number) {
  const keys = await Promise.all(Array.from({ length: count }, (_, i) => keyOf(i + 1)));
  const addresses = keys.map(k => enterprise(k.hash));
  const inputs = keys.map((_, i) => ({ txId: Cardano.TransactionId(String(i + 1).repeat(64)), index: 0 }));
  const expected: PaymentExpectation = {
    to: recipient, lovelace: 1_500_000n, networkId: 0, validUntilSlot: SLOT, minFee: FEE_RULE,
    ownAddresses: new Set(addresses),
    ownInputs: new Map(inputs.map((x, i) => [String(x.txId) + '#0', { address: addresses[i], coins: 10_000_000n }])),
  };
  const build = (fee: bigint) => Serialization.Transaction.fromCore({
    id: Cardano.TransactionId('0'.repeat(64)),
    body: {
      inputs, fee, validityInterval: { invalidHereafter: Cardano.Slot(SLOT) },
      outputs: [
        { address: Cardano.PaymentAddress(recipient), value: { coins: expected.lovelace } },
        { address: Cardano.PaymentAddress(addresses[0]), value: { coins: BigInt(count) * 10_000_000n - expected.lovelace - fee } },
      ],
    },
    witness: { signatures: new Map() },
  }).toCbor();
  /** The fee the builder would set: for the unsigned bytes and its fixed budget for signatures. */
  const sizedByBuilder = () => build(minimum(build(200_000n).length / 2 + BUILDER_WITNESS_BUDGET));
  const signedBytes = async (cbor: string) => assembleSigned(
    cbor, await requiredSignatures(cbor, await witnessSet(cbor, keys), new Set(keys.map(key => key.hash))),
  ).length / 2;
  return { keys, expected, build, sizedByBuilder, signedBytes };
}

describe('the fee covers the transaction as it will be sent', () => {
  it('refuses a fee that does not cover the signed size when a transfer needs five independent payment keys', async () => {
    const { keys, expected, build, sizedByBuilder, signedBytes } = await spread(5);
    const short = sizedByBuilder();
    expect(BigInt(Serialization.Transaction.fromCbor(HexBlob(short)).toCore().body.fee)).toBeLessThan(minimum(await signedBytes(short)));
    expect(() => verifyProposedPayment(short, expected)).toThrow(/feeTooSmall/);

    // With a fee for the size it will really have, it is accepted, and the fee covers it.
    const cbor = build(minimum(await signedBytes(short)));
    const verified = verifyProposedPayment(cbor, expected);
    const signatures = await requiredSignatures(cbor, await witnessSet(cbor, keys), verified.signers);
    expect(signatures.size).toBe(5);
    expect(verified.fee).toBeGreaterThanOrEqual(minimum(assembleSigned(cbor, signatures).length / 2));
  });

  it('accepts the fee a builder sizes for two signatures while three keys or fewer spend, and refuses it from four', async () => {
    for (const count of [1, 2, 3]) {
      const { expected, sizedByBuilder, signedBytes } = await spread(count);
      const cbor = sizedByBuilder();
      expect(verifyProposedPayment(cbor, expected).fee, String(count)).toBeGreaterThanOrEqual(minimum(await signedBytes(cbor)));
    }
    const four = await spread(4);
    expect(() => verifyProposedPayment(four.sizedByBuilder(), four.expected)).toThrow(/feeTooSmall/);
  });
});
