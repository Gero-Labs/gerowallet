// A "done" that a flow reports by setting a value counts once per value set from empty,
// never again when the flow writes the value over (vault Create re-sets `saved` for the
// final manifest and for each cosigner it verifies).
import { describe, expect, it, vi } from 'vitest';
import { nextTick, ref } from 'vue';
import { countWhenSet } from './countWhenSet';

describe('countWhenSet', () => {
  it('counts the empty-to-set change once, not each time the value is set again', async () => {
    const saved = ref<{ vaultId: string } | null>(null);
    const count = vi.fn();
    countWhenSet(saved, count);

    saved.value = { vaultId: 'a' };
    await nextTick();
    expect(count).toHaveBeenCalledTimes(1);

    saved.value = { vaultId: 'a' }; // final relay manifest
    await nextTick();
    saved.value = { vaultId: 'a' }; // a cosigner verified
    await nextTick();
    expect(count).toHaveBeenCalledTimes(1);
  });

  it('counts a value already set when the page mounts not at all, and a new one after a reset', async () => {
    const saved = ref<string | null>('already');
    const count = vi.fn();
    countWhenSet(saved, count);
    await nextTick();
    expect(count).not.toHaveBeenCalled();

    saved.value = null;
    await nextTick();
    saved.value = 'another';
    await nextTick();
    expect(count).toHaveBeenCalledTimes(1);
  });
});
