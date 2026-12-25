// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { KEY_BYTES, openForRecipient, x25519PublicKey } from '@/shared/gerovault/invite';
import { sealWithFreshKeys } from './sealWithFreshKeys';

const setupId = new Uint8Array(16).fill(7);
const plaintext = new Uint8Array([1, 2, 3]);
const devices = Array.from({ length: 5 }, (_, i) => new Uint8Array(KEY_BYTES).fill(i + 1));
const directory = devices.map((secret, slot) => ({ slot, key: x25519PublicKey(secret) }));

function source() {
  const keys: Uint8Array[] = [];
  let count = 0;
  const random = (size: number) => {
    const bytes = new Uint8Array(size).fill(++count);
    if (size === KEY_BYTES) keys.push(bytes);
    return bytes;
  };
  return { keys, random };
}

describe('temporary vault invite keys', () => {
  it('clears all six generated keys while every intended recipient can still open its wrap', () => {
    const { keys, random } = source();
    const sealed = sealWithFreshKeys('INVITE', setupId, plaintext, directory, random);
    expect(keys).toHaveLength(6);
    for (const key of keys) expect(key).toEqual(new Uint8Array(KEY_BYTES));
    for (const wrap of sealed.wraps) {
      const secret = devices[wrap.slot];
      const before = secret.slice();
      const opened = openForRecipient('INVITE', setupId, { ...sealed, wrap }, secret);
      expect(opened.ok && opened.value).toEqual(new Uint8Array([1, 2, 3]));
      expect(secret).toEqual(before);
    }
  });

  it('clears keys when a later directory entry is unusable', () => {
    const { keys, random } = source();
    const recipients = directory.slice();
    recipients[4] = { slot: 4, key: new Uint8Array(KEY_BYTES) };
    expect(() => sealWithFreshKeys('INVITE', setupId, plaintext, recipients, random)).toThrow(/Recipient key/);
    expect(keys).toHaveLength(6);
    for (const key of keys) expect(key).toEqual(new Uint8Array(KEY_BYTES));
  });

  it('clears already allocated keys if the random source fails partway through', () => {
    const { keys, random } = source();
    expect(() => sealWithFreshKeys('INVITE', setupId, plaintext, directory, size => {
      if (keys.length === 2) throw new Error('random source unavailable');
      return random(size);
    })).toThrow('random source unavailable');
    expect(keys).toHaveLength(2);
    for (const key of keys) expect(key).toEqual(new Uint8Array(KEY_BYTES));
  });
});
