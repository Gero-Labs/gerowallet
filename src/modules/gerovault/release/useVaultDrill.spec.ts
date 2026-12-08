// The vault page's recommended first test (GV-21): suggested to an owner only while the vault is
// known not to have spent, re-read when the history moves, never once it is over (also after
// deposits close and open again), and hidden on this device once the owner skips it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick, ref, shallowRef } from 'vue';
import { flushPromises } from '@vue/test-utils';
import type { VaultChainReader, VaultHistoryEntry, VaultRecord } from '@/modules/gerovault/contracts';
import type { DrillState } from './firstSpendDrill';
import { useVaultDrill } from './useVaultDrill';

const owner = { vaultId: 'ab'.repeat(32), participants: [{ self: true, role: 'owner' }] } as unknown as VaultRecord;
const backupHolder = { vaultId: 'ac'.repeat(32), participants: [{ self: true, role: 'backupHolder' }] } as unknown as VaultRecord;
const reader = {} as VaultChainReader;

afterEach(() => localStorage.clear());

function drillOn(answers: DrillState[], record: VaultRecord = owner) {
  const source = vi.fn(async () => answers.shift() ?? { kind: 'in_force' as const });
  const active = ref(true);
  const history = shallowRef<readonly VaultHistoryEntry[]>([]);
  const scope = effectScope();
  const drill = scope.run(() => useVaultDrill(ref(record), ref(reader), history, active, source))!;
  return { drill, active, history, source, scope };
}

describe('the recommended first test on the vault page', () => {
  it('stays over after deposits close and open again, without reading it again', async () => {
    const { drill, active, source, scope } = drillOn([{ kind: 'done', txId: 'cd'.repeat(32) }]);
    await flushPromises();
    expect(drill.suggestTest.value).toBe(false);
    active.value = false;
    await nextTick();
    active.value = true;
    await flushPromises();
    expect(drill.state.value).toEqual({ kind: 'done', txId: 'cd'.repeat(32) });
    expect(drill.suggestTest.value).toBe(false);
    expect(source).toHaveBeenCalledTimes(1);
    scope.stop();
  });

  it('suggests the test only once the vault is known not to have spent, and drops it when the spend confirms', async () => {
    const { drill, history, source, scope } = drillOn([{ kind: 'in_force' }, { kind: 'done', txId: 'ef'.repeat(32) }]);
    expect(drill.suggestTest.value).toBe(false);
    await flushPromises();
    expect(drill.state.value).toEqual({ kind: 'in_force' });
    expect(drill.suggestTest.value).toBe(true);
    history.value = [{ txHash: 'ef'.repeat(32), blockHeight: 1, blockTime: 1 }];
    await flushPromises();
    expect(drill.suggestTest.value).toBe(false);
    expect(source).toHaveBeenCalledTimes(2);
    scope.stop();
  });

  it('suggests nothing when the history cannot be read, or to a backup holder', async () => {
    const unknown = drillOn([{ kind: 'unknown' }]);
    await flushPromises();
    expect(unknown.drill.suggestTest.value).toBe(false);
    unknown.scope.stop();
    const backup = drillOn([{ kind: 'in_force' }], backupHolder);
    await flushPromises();
    expect(backup.drill.suggestTest.value).toBe(false);
    backup.scope.stop();
  });

  it('stays hidden on this device once the owner skips it', async () => {
    const first = drillOn([{ kind: 'in_force' }]);
    await flushPromises();
    first.drill.skipTest();
    expect(first.drill.suggestTest.value).toBe(false);
    first.scope.stop();
    const again = drillOn([{ kind: 'in_force' }]);
    await flushPromises();
    expect(again.drill.suggestTest.value).toBe(false);
    again.scope.stop();
  });
});
