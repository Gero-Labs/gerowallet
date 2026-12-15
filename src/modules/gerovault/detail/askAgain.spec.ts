// A request the background did not answer is asked once more (the vault screen's funding gate and
// its "owners' devices" line), so a worker that was just starting does not leave the wrong banner up.
import { describe, expect, it, vi } from 'vitest';
import { askAgain } from './verification';

describe('askAgain', () => {
  it('returns the first answer without asking twice', async () => {
    const ask = vi.fn(async () => 'locked');
    expect(await askAgain(ask, 0)).toBe('locked');
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('asks once more when the first request goes unanswered, and takes that answer', async () => {
    const ask = vi.fn().mockRejectedValueOnce(new Error('UNAVAILABLE')).mockResolvedValueOnce('locked');
    expect(await askAgain(ask, 0)).toBe('locked');
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('gives up after the second try: the caller then answers as for any doubt', async () => {
    const ask = vi.fn(async () => { throw new Error('UNAVAILABLE'); });
    await expect(askAgain(ask, 0)).rejects.toThrow('UNAVAILABLE');
    expect(ask).toHaveBeenCalledTimes(2);
  });
});
