import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { effectScope, nextTick, type EffectScope } from 'vue';
import { walletStore } from '@/stores/walletStore';
import { CONFIRMING_OVERDUE_MS, isConfirmingOverdue } from '@/shared/utils/confirmingFunds';
import { CONFIRMING_TICK_MS, useConfirmingFunds } from './useConfirmingFunds';

vi.mock('@/shared/composables/useTranslation', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => `${key}|${params?.['amount'] ?? ''}`,
  }),
}));

const NOW = 1_800_000_000_000;
// Every use follows the store, so each test stops its own again.
const scopes: EffectScope[] = [];
function use() {
  const scope = effectScope();
  scopes.push(scope);
  return { scope, state: scope.run(() => useConfirmingFunds())! };
}
const confirming = (over: Partial<{ lovelace: string; units: string[]; since: number }> = {}) => ({
  count: 0,
  lovelace: '0',
  units: [],
  confirming: { count: 1, lovelace: '2500000', units: [] as string[], since: NOW, ...over },
});

describe('useConfirmingFunds', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    for (const scope of scopes.splice(0)) scope.stop();
    vi.useRealTimers();
    walletStore.unconfirmedFunds = { count: 0, lovelace: '0', units: [] };
    walletStore.config = { ...(walletStore.config ?? {}), hideBalances: false };
  });

  it('is inactive when every output is proven', () => {
    expect(use().state.active.value).toBe(false);
  });

  it('is inactive for funds that were left out: those have their own note', () => {
    walletStore.unconfirmedFunds = { count: 1, lovelace: '900000000', units: [] };
    expect(use().state.active.value).toBe(false);
  });

  it('names the ADA being confirmed, and says it is in the balance and usable', () => {
    walletStore.unconfirmedFunds = confirming();
    const { state } = use();
    expect(state.active.value).toBe(true);
    expect(state.overdue.value).toBe(false);
    expect(state.label.value).toMatch(/^wallet\.unconfirmedFunds\.confirming\|\S*2\.5/);
    expect(state.hint.value).toMatch(/^wallet\.unconfirmedFunds\.confirmingHint\|\S*2\.5/);
  });

  it('says tokens are being confirmed too', () => {
    walletStore.unconfirmedFunds = confirming({ lovelace: '1500000', units: ['ab'] });
    expect(use().state.hint.value).toContain('wallet.unconfirmedFunds.confirmingHintTokens|');
  });

  it('never names the figure while balances are hidden', () => {
    walletStore.config = { ...(walletStore.config ?? {}), hideBalances: true };
    walletStore.unconfirmedFunds = confirming();
    const { state } = use();
    expect(state.label.value).toBe('wallet.unconfirmedFunds.confirmingShort|');
    expect(state.hint.value).not.toContain('2.5');
  });

  it('changes its words once the check has stayed unanswered for long, and not before', async () => {
    walletStore.unconfirmedFunds = confirming({ units: ['ab'] });
    const { state } = use();
    await vi.advanceTimersByTimeAsync(CONFIRMING_OVERDUE_MS - 20_000);
    expect(state.overdue.value).toBe(false);

    await vi.advanceTimersByTimeAsync(40_000);
    expect(state.overdue.value).toBe(true);
    expect(state.label.value).toMatch(/^wallet\.unconfirmedFunds\.overdue\|\S*2\.5/);
    expect(state.hint.value).toContain('wallet.unconfirmedFunds.overdueHintTokens|');
  });

  it('is overdue at once for funds first reported long ago (a reopened page)', () => {
    walletStore.config = { ...(walletStore.config ?? {}), hideBalances: true };
    walletStore.unconfirmedFunds = confirming({ since: NOW - CONFIRMING_OVERDUE_MS });
    const { state } = use();
    expect(state.overdue.value).toBe(true);
    expect(state.label.value).toBe('wallet.unconfirmedFunds.overdueShort|');
  });

  it('stops its clock when nothing is confirming and when its scope ends', async () => {
    // Follow this use's own interval by its id.
    const set = vi.spyOn(globalThis, 'setInterval');
    const clear = vi.spyOn(globalThis, 'clearInterval');
    const started = () => set.mock.results.filter((_, i) => set.mock.calls[i]?.[1] === CONFIRMING_TICK_MS).map((r) => r.value);
    const stopped = (id: unknown) => clear.mock.calls.some(([arg]) => arg === id);

    walletStore.unconfirmedFunds = confirming();
    const { scope } = use();
    expect(started()).toHaveLength(1);
    walletStore.unconfirmedFunds = { count: 0, lovelace: '0', units: [] };
    await nextTick();
    expect(stopped(started()[0])).toBe(true);

    walletStore.unconfirmedFunds = confirming();
    await nextTick();
    expect(started()).toHaveLength(2);
    expect(stopped(started()[1])).toBe(false);
    scope.stop();
    expect(stopped(started()[1])).toBe(true);
    set.mockRestore();
    clear.mockRestore();
  });
});

describe('isConfirmingOverdue', () => {
  it('is false for no funds and before the limit, true from it', () => {
    expect(isConfirmingOverdue(0, NOW)).toBe(false);
    expect(isConfirmingOverdue(NOW, NOW + CONFIRMING_OVERDUE_MS - 1)).toBe(false);
    expect(isConfirmingOverdue(NOW, NOW + CONFIRMING_OVERDUE_MS)).toBe(true);
  });
});
