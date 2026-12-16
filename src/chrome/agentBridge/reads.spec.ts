import { describe, expect, it } from 'vitest';
import { newestFirst } from './reads';

describe('newestFirst', () => {
  it('sorts newest first without changing the input', () => {
    const history = [{ tx_timestamp: 1 }, { tx_timestamp: 3 }, { tx_timestamp: 2 }];
    expect(newestFirst(history)).toEqual([{ tx_timestamp: 3 }, { tx_timestamp: 2 }, { tx_timestamp: 1 }]);
    expect(history[0]).toEqual({ tx_timestamp: 1 });
  });

  it('sorts the same array once and a replaced array again', () => {
    const history = [{ tx_timestamp: 1 }, { tx_timestamp: 2 }];
    const first = newestFirst(history);
    expect(newestFirst(history)).toBe(first);
    const replaced = [...history, { tx_timestamp: 5 }];
    expect(newestFirst(replaced)[0]).toEqual({ tx_timestamp: 5 });
  });
});
