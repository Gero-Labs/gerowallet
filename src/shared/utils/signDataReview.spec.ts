import { Buffer } from 'buffer';
import { describe, expect, it } from 'vitest';
import { Cardano } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { reviewSignDataPayload, signDataAddressLabel } from './signDataReview';

const hex = (text: string) => Buffer.from(text, 'utf8').toString('hex');

describe('reviewSignDataPayload', () => {
  it('shows printable text as text', () => {
    expect(reviewSignDataPayload(hex('Log in\nnonce 1'))).toEqual({ malformed: false, text: 'Log in\nnonce 1', isHex: false, byteLength: 14 });
  });

  it.each([
    ['binary', 'ff00fe'],
    ['a bidirectional override', hex('Visit \u202Emoc.live\u202C')],
    ['a zero-width character', hex('addr1\u200Bsafe')],
  ])('shows %s as the exact hex, with its length', (_name, payload) => {
    expect(reviewSignDataPayload(payload)).toEqual({ malformed: false, text: `0x${payload}`, isHex: true, byteLength: payload.length / 2 });
  });

  it.each([['abc'], ['0x6869'], ['zz'], [undefined], [[1, 2]]])('refuses %j', (payload) => {
    expect(reviewSignDataPayload(payload).malformed).toBe(true);
  });
});

describe('signDataAddressLabel', () => {
  it.each([['payment', '61', 'addr1'], ['stake', 'e1', 'stake1']])('shows a hex %s address as bech32', (_kind, header, prefix) => {
    const raw = header + '01'.repeat(28);
    const label = signDataAddressLabel(raw);
    expect(label.startsWith(prefix)).toBe(true);
    expect(label).toBe(Cardano.Address.fromBytes(HexBlob(raw)).toBech32());
    expect(signDataAddressLabel(label)).toBe(label);
  });

  it('leaves a DRep id alone', () => {
    expect(signDataAddressLabel('ab'.repeat(28))).toBe('ab'.repeat(28));
    expect(signDataAddressLabel(undefined)).toBe('');
  });
});
