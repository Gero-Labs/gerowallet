import { getPrivate } from '@/utils/privateStore';

/** Private-store key of the one Gero Prover pairing. */
export const PAIRING_KEY = 'io.gerowallet.ownership.pairing.v1';
export type Pairing = { id: string; key: CryptoKey };

export const isPairingId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);

// Every pairing gets a fresh random id, stored with its key in one record, so
// a replaced or re-entered pairing never carries over consent given to another.
export async function readPairing(): Promise<Pairing | undefined> {
  const stored = await getPrivate<Partial<Pairing>>(PAIRING_KEY);
  if (!stored || typeof stored !== 'object' || !isPairingId(stored.id)
    || !(stored.key instanceof CryptoKey)) return undefined;
  return { id: stored.id, key: stored.key };
}

/** Refuse unless the pairing the user consented to is still the stored one.
 * Every hop that posts the sealed request awaits this last, then posts at once. */
export async function confirmPairing(id: string): Promise<CryptoKey> {
  const pairing = await readPairing();
  if (!pairing || pairing.id !== id) throw new Error('nativeChanged');
  return pairing.key;
}
