import { describe, expect, it } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { minFee } from '@cardano-sdk/tx-construction';
import { TEST_PARAMS, fundingTransaction, lovelaceOutput, payeeAddress } from '@/modules/gerovault/spend/__fixtures__/testVault';
import { messageLines, messageMetadata, messageParagraphs, readPublicMessage } from './cip20';
import { auxiliaryHash, messageCbor, messageData, messageFee, verifiedVaultMessage } from './cip20Cbor';

describe('CIP-20', () => {
  it('omits blank drafts and respects UTF-8 byte limits and explicit lines', () => {
    expect(messageMetadata('  \n ')).toBeUndefined();
    const first = 'a'.repeat(61);
    const text = first + '🧾'.repeat(17) + '\r\n\nשלום עולם';
    const lines = [first, '🧾'.repeat(16), '🧾', '', 'שלום עולם'];
    expect(messageLines(text)).toEqual(lines);
    expect(readPublicMessage(messageMetadata(text))).toEqual(lines);
    expect(readPublicMessage(messageData(lines).blob)).toEqual(lines);
    const cbor = messageCbor(lines);
    expect(verifiedVaultMessage(cbor, auxiliaryHash(cbor))).toEqual(lines);
  });

  it('cuts a long line after a space, drops nothing, and cuts a word only when it is too long', () => {
    const sentence = 'Payment for the December invoice, thank you for the quick delivery of all parts';
    const lines = messageLines(sentence);
    expect(lines).toEqual(['Payment for the December invoice, thank you for the quick ', 'delivery of all parts']);
    for (const text of [sentence, `${'a'.repeat(64)} b`, `a ${'b'.repeat(62)}🧾`, 'a'.repeat(81), '  two  spaces  ']) {
      const items = messageLines(text);
      // The items end to end are the line as typed, and each fits an item.
      expect(items.join('')).toBe(text);
      for (const item of items) expect(new TextEncoder().encode(item).length).toBeLessThanOrEqual(64);
    }
    // The space that does not fit the full item starts the next one.
    expect(messageLines(`${'a'.repeat(64)} b`)).toEqual(['a'.repeat(64), ' b']);
    // Cutting after the space would leave a word that is itself too long: cut at the limit.
    expect(messageLines(`a ${'b'.repeat(62)}🧾`)).toEqual([`a ${'b'.repeat(62)}`, '🧾']);
    expect(messageLines('a'.repeat(81))).toEqual(['a'.repeat(64), 'a'.repeat(17)]);
    expect(messageLines('  two  spaces  ')).toEqual(['  two  spaces  ']);
  });

  it('reads items the limit forced apart as one paragraph, and keeps a chosen line break', () => {
    const typed = [
      'Payment for the December invoice, thank you for the quick delivery of all parts',
      '',
      'Ref 42',
      `${'a'.repeat(64)} b`,
      `see https://example.org/${'x'.repeat(70)} for details`,
    ].join('\n');
    // What this wallet writes reads back exactly as it was typed.
    expect(messageParagraphs(messageLines(typed)).join('\n')).toBe(typed);

    // A short line followed by another is a line break someone chose.
    expect(messageParagraphs(['Invoice 42', 'Thank you'])).toEqual(['Invoice 42', 'Thank you']);
    // Another wallet's cut inside a word, at the limit: joined with nothing.
    expect(messageParagraphs(['x'.repeat(64), 'yz'])).toEqual([`${'x'.repeat(64)}yz`]);
    // Another wallet's cut at a space it dropped leaves no mark: it stays two lines, as a line
    // break before a long word does ("Ref 42" above).
    const dropped = ['Payment for the December invoice, thank you for the quick', 'delivery of all parts'];
    expect(messageParagraphs(dropped)).toEqual(dropped);
  });

  it('ignores encrypted, malformed, empty and overlong messages', () => {
    for (const entry of [{ msg: ['abc'], enc: 'basic' }, { msg: [4] }, { msg: [] }, { msg: 'abc' }, { msg: ['🧾'.repeat(17)] }]) {
      expect(readPublicMessage({ 674: entry })).toBeUndefined();
    }
  });

  it('reads other labels in history but refuses them in an unsigned vault spend', () => {
    const data = messageData(['Funding']);
    data.blob!.set(1n, 'Another label');
    const cbor = Serialization.AuxiliaryData.fromCore(data).toCbor();
    expect(readPublicMessage(data.blob)).toEqual(['Funding']);
    expect(verifiedVaultMessage(cbor, auxiliaryHash(cbor))).toBeUndefined();
  });

  it('prices Max by the SDK fee difference for a multi-line UTF-8 payment', () => {
    const balance = 100_000_000n;
    const { utxos } = fundingTransaction([lovelaceOutput(payeeAddress('b2'), balance)]);
    const lines = messageLines('Funding for December '.repeat(5) + '🧾\n\n' + 'שלום עולם '.repeat(6));
    expect(lines.length).toBeGreaterThan(3);
    const feeFor = (fee: bigint, auxiliaryData?: Cardano.AuxiliaryData) => minFee({
      id: Cardano.TransactionId('1'.repeat(64)),
      body: {
        inputs: utxos.map(([input]) => input),
        outputs: [lovelaceOutput(payeeAddress(), balance - fee)],
        fee,
        auxiliaryDataHash: auxiliaryData && Cardano.computeAuxiliaryDataHash(auxiliaryData),
      },
      witness: { signatures: new Map() },
      auxiliaryData,
    }, utxos, TEST_PARAMS);
    const baseFee = feeFor(200_000n);
    const estimated = baseFee + messageFee(lines, TEST_PARAMS.minFeeCoefficient);
    expect(estimated).toBe(feeFor(estimated, messageData(lines)));
    expect(messageFee([], TEST_PARAMS.minFeeCoefficient)).toBe(0n);
  });
});
