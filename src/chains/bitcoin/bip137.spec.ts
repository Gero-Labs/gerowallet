import { describe, expect, it } from 'vitest';
import { bip137MessageHash } from './bip137';

describe('bip137MessageHash', () => {
  it('prefixes the magic and the message length', () => {
    expect(Buffer.from(bip137MessageHash('')).toString('hex')).toBe('80e795d4a4caadd7047af389d9f7f220562feb6196032e2131e10563352c4bcc');
  });
});
