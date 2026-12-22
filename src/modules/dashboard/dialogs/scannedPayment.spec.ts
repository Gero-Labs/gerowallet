import { describe, expect, it } from 'vitest';
import { Blockchain, Network } from '@/models/types';
import { readScan } from './scannedPayment';

const MAINNET = 'addr1q8l7hny7x96fadvq8cukyqkcfca5xmkrvfrrkt7hp76v3qvssm7fz9ajmtd58ksljgkyvqu6gl23hlcfgv7um5v0rn8qtnzlfk';
const valid = (address: string) => address.startsWith('addr1') || address.startsWith('bc1');

describe('readScan (#1875)', () => {
  it('keeps the amount of a scanned payment link', () => {
    const outcome = readScan(`web+cardano:${MAINNET}?amount=12.5`, Blockchain.CARDANO, Network.MAINNET, valid);
    expect(outcome).toMatchObject({ kind: 'address', address: MAINNET, payment: { lovelace: 12_500_000n, amountAda: '12.5' } });
  });

  it('says why a payment link is refused', () => {
    expect(readScan(`web+cardano:${MAINNET}?amount=12,5`, Blockchain.CARDANO, Network.MAINNET, valid)).toEqual({ kind: 'refused', messageKey: 'paymentLink.error.amountComma' });
    expect(readScan(`web+cardano:${MAINNET}`, Blockchain.CARDANO, Network.PREPROD, valid)).toEqual({ kind: 'refused', messageKey: 'paymentLink.error.wrongNetwork' });
  });

  it('reads a plain address as before, and other chains as before', () => {
    expect(readScan(` ${MAINNET} `, Blockchain.CARDANO, Network.MAINNET, valid)).toEqual({ kind: 'address', address: MAINNET });
    expect(readScan('bitcoin:bc1qexample?amount=0.1', Blockchain.BITCOIN, Network.MAINNET, valid)).toEqual({ kind: 'address', address: 'bc1qexample' });
    expect(readScan('hello', Blockchain.CARDANO, Network.MAINNET, valid)).toEqual({ kind: 'invalid' });
  });
});
