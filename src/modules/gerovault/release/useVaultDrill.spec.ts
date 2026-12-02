// The vault page's first-spend drill (GV-21): read while deposits are open, re-read when the
// history moves, and once over it stays over, also after deposits close and open again (the
// funding check runs again after every record reload).
import { describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick, ref, shallowRef } from 'vue';
import { flushPromises } from '@vue/test-utils';
import type { VaultChainReader, VaultHistoryEntry, VaultRecord } from '@/modules/gerovault/contracts';
import type { DrillState } from './firstSpendDrill';
import { useVaultDrill } from './useVaultDrill';

const record = { vaultId: 'ab'.repeat(32), participants: [{ self: true, role: 'owner' }] } as unknown as VaultRecord;
const reader = {} as VaultChainReader;

function drillOn(answers: DrillState[]) {
  const source = vi.fn(async () => answers.shift() ?? { kind: 'in_force' as const });
  const active = ref(true);
  const history = shallowRef<readonly VaultHistoryEntry[]>([]);
  const scope = effectScope();
  const drill = scope.run(() => useVaultDrill(ref(record), ref(reader), history, active, source))!;
  return { drill, active, history, source, scope };
}

describe('the drill on the vault page', () => {
  it('stays over after deposits close and open again, without reading it again', async () => {
    const { drill, active, source, scope } = drillOn([{ kind: 'done', txId: 'cd'.repeat(32) }]);
    await flushPromises();
    expect(drill.inDrill.value).toBe(false);
    active.value = false;
    await nextTick();
    active.value = true;
    await flushPromises();
    expect(drill.state.value).toEqual({ kind: 'done', txId: 'cd'.repeat(32) });
    expect(drill.inDrill.value).toBe(false);
    expect(source).toHaveBeenCalledTimes(1);
    scope.stop();
  });

  it('hides Receive while it is read and while in force, and reads it again when the history moves', async () => {
    const { drill, history, source, scope } = drillOn([{ kind: 'in_force' }, { kind: 'done', txId: 'ef'.repeat(32) }]);
    expect(drill.inDrill.value).toBe(true);
    await flushPromises();
    expect(drill.state.value).toEqual({ kind: 'in_force' });
    expect(drill.inDrill.value).toBe(true);
    history.value = [{ txHash: 'ef'.repeat(32), blockHeight: 1, blockTime: 1 }];
    await flushPromises();
    expect(drill.inDrill.value).toBe(false);
    expect(source).toHaveBeenCalledTimes(2);
    scope.stop();
  });
});
