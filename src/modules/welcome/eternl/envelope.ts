import { Buffer } from 'buffer';
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';

const text = new TextEncoder();
function guard(ok: unknown): asserts ok {
  if (!ok) throw new Error('Invalid backup');
}

// Use the same authenticated envelope for the isolated software import and
// public hardware inventory. The latter never reads a wallet's root record.
export async function withinV2<T>(
  hex: string,
  input: { value: string },
  consume: (payload: Uint8Array) => T
): Promise<T> {
  guard(input.value.length > 0 && input.value.length <= 1024);
  const password = text.encode(input.value);
  input.value = '';
  let plain: Uint8Array | undefined;
  let key: Uint8Array | undefined;
  try {
    guard(typeof hex === 'string' && hex.length > 120 && hex.length % 2 === 0 && !/[^0-9a-f]/i.test(hex));
    const bytes = Buffer.from(hex, 'hex');
    const material = await crypto.subtle.importKey('raw', password, 'PBKDF2', false, ['deriveBits']);
    password.fill(0);
    key = new Uint8Array(
      await crypto.subtle.deriveBits(
        { name: 'PBKDF2', hash: 'SHA-512', salt: Uint8Array.from(bytes.subarray(0, 32)), iterations: 210012 },
        material,
        256
      )
    );
    plain = chacha20poly1305(key, bytes.subarray(32, 44)).decrypt(
      Buffer.concat([bytes.subarray(60), bytes.subarray(44, 60)])
    );
    return consume(plain);
  } finally {
    password.fill(0);
    key?.fill(0);
    plain?.fill(0);
  }
}
