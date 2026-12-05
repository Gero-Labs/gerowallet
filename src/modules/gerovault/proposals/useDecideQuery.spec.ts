import { describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick, reactive, ref } from 'vue';
import type { LocationQuery } from 'vue-router';
import { useDecideQuery } from './useDecideQuery';

function harness(query: LocationQuery, can = false) {
  const route = reactive({ query });
  const replaceQuery = vi.fn((q: LocationQuery) => { route.query = q; });
  const canReject = ref(can);
  const open = vi.fn();
  const scope = effectScope();
  scope.run(() => useDecideQuery(route, replaceQuery, canReject, open));
  return { route, replaceQuery, canReject, open, scope };
}

describe('useDecideQuery', () => {
  it('opens the reasons once Reject is offered, and takes the query off the route', async () => {
    const h = harness({ decide: 'reject', other: '1' });
    expect(h.replaceQuery).toHaveBeenCalledWith({ other: '1' });
    expect(h.open).not.toHaveBeenCalled();
    h.canReject.value = true;
    await nextTick();
    expect(h.open).toHaveBeenCalledTimes(1);
    h.canReject.value = false;
    await nextTick();
    h.canReject.value = true;
    await nextTick();
    expect(h.open).toHaveBeenCalledTimes(1);
  });

  it('opens again when the bell asks again while the sheet stays open', async () => {
    const h = harness({}, true);
    expect(h.open).not.toHaveBeenCalled();
    h.route.query = { decide: 'reject' };
    await nextTick();
    await nextTick();
    expect(h.open).toHaveBeenCalledTimes(1);
    expect(h.route.query).toEqual({});
  });

  it('does nothing for another value', async () => {
    const h = harness({ decide: 'sign' }, true);
    await nextTick();
    expect(h.open).not.toHaveBeenCalled();
    expect(h.replaceQuery).not.toHaveBeenCalled();
  });
});
