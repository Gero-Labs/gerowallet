import { describe, expect, it } from 'vitest';
import { BUILT_OPERATION_KEEP_MS, recordBuiltOperation, wasBuiltHere, type BuiltOperationStorage } from './builtOperations';

function storage(): BuiltOperationStorage & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>();
  return { data, get: async key => data.get(key), set: async (key, value) => { data.set(key, value); } };
}

const TX = 'ab'.repeat(32);
const OTHER = 'cd'.repeat(32);

describe('the operations this device built', () => {
  it('knows a transaction it recorded, for that wallet only, for a few days', async () => {
    const store = storage();
    await recordBuiltOperation(10, TX, store, 1_000);
    expect(await wasBuiltHere(10, TX, store, 2_000)).toBe(true);
    expect(await wasBuiltHere(11, TX, store, 2_000)).toBe(false);
    expect(await wasBuiltHere(10, OTHER, store, 2_000)).toBe(false);
    expect(await wasBuiltHere(10, TX, store, 1_000 + BUILT_OPERATION_KEEP_MS + 1)).toBe(false);
  });

  it('keeps at most 50 per wallet, newest last, and reads anything malformed as nothing', async () => {
    const store = storage();
    for (let i = 0; i < 55; i++) await recordBuiltOperation(10, i.toString(16).padStart(64, '0'), store, 1_000 + i);
    expect(await wasBuiltHere(10, '0'.repeat(64), store, 2_000)).toBe(false);
    expect(await wasBuiltHere(10, (54).toString(16).padStart(64, '0'), store, 2_000)).toBe(true);
    store.data.set('gerovault.builtDustOperations', { 10: [{ txId: TX }], 11: 'nonsense' });
    expect(await wasBuiltHere(10, TX, store)).toBe(false);
    const failing: BuiltOperationStorage = { get: async () => { throw new Error('no storage'); }, set: async () => undefined };
    expect(await wasBuiltHere(10, TX, failing)).toBe(false);
    await expect(recordBuiltOperation(10, 'not a tx', store)).rejects.toThrow(TypeError);
  });
});
