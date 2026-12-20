import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h } from 'vue';
import { mount } from '@vue/test-utils';

const PAY = 'addr1vx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzers66hrl8';
const UUID = '9a1260ec-b32b-4e60-949f-79fabe44a5bc';
const TX = 'b'.repeat(64);

const wallet = vi.hoisted(() => ({
  baseAddress: 'addr1qx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3n0d3vllmyqwsx5wktcd8cc3sq835lu7drv2xwl2wywfgse35a3x',
  stakeAddress: 'stake1uyehkck0lajq8gr28t9uxnuvgcqrc6070x3k9r8048z8y5gh6ffgw',
}));
vi.mock('@/stores/walletStore', () => ({
  walletStore: { get loggedWallet() { return wallet; } },
}));
const api = vi.hoisted(() => ({ check: vi.fn(), claim: vi.fn(), status: vi.fn() }));
vi.mock('./dripdropzApi', () => ({ dripdropzApi: api }));

import { useDripDropz } from './useDripDropz';

const token = { token_id: 'P7gL8EE6', token_policy: 'a'.repeat(56), token_asset_id: '7444524950', token_name: 'tDRIP', available_quantity: 10 };
function claimBody(extra: Record<string, unknown> = {}) {
  return {
    data: {
      claim_status: 'pending', claim_uuid: UUID, payment_address: PAY, ada_payment_amount: 3,
      ada_return_amount: 1.5, expires_at: Math.floor(Date.now() / 1000) + 3600, selected_tokens: [token], ...extra,
    },
  };
}

function setup() {
  let flow!: ReturnType<typeof useDripDropz>;
  const host = mount(defineComponent({ setup() { flow = useDripDropz(); return () => h('div'); } }));
  return { flow, host };
}

describe('useDripDropz', () => {
  beforeEach(() => {
    localStorage.clear();
    api.check.mockReset();
    api.claim.mockReset();
    api.status.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it('lists drops, opens a claim for the chosen tokens and shows it for review', async () => {
    api.check.mockResolvedValue({ status: 200, body: { data: { available_tokens: [token] } } });
    api.claim.mockResolvedValue({ status: 200, body: claimBody() });
    const { flow } = setup();
    await flow.load();
    expect(flow.view.value).toBe('list');
    flow.toggle('P7gL8EE6');
    await flow.startClaim();
    expect(api.claim).toHaveBeenCalledWith(wallet.stakeAddress, ['P7gL8EE6']);
    expect(flow.view.value).toBe('review');
    expect(flow.claim.value?.paymentAddress).toBe(PAY);
  });

  it('never offers a claim this browser already paid for payment again', async () => {
    api.check.mockResolvedValue({ status: 202, body: claimBody() });
    api.status.mockResolvedValue({ status: 200, body: claimBody() });
    const first = setup();
    await first.flow.load();
    expect(first.flow.view.value).toBe('review');
    first.flow.paid(TX);
    expect(first.flow.view.value).toBe('paid');
    first.host.unmount();

    // Done, or leaving Earn and coming back: DripDropz still says pending.
    const again = setup();
    await again.flow.load();
    expect(again.flow.view.value).toBe('paid');
    expect(again.flow.paidTxId.value).toBe(TX);
    // And signing is refused even if the review were reached some other way.
    await expect(again.flow.confirmBeforePaying()).rejects.toThrow('STATUS');
    again.host.unmount();
  });

  it('refuses to pay when the claim changed since the review, and shows the new one', async () => {
    api.check.mockResolvedValue({ status: 202, body: claimBody() });
    api.status.mockResolvedValue({ status: 200, body: claimBody({ ada_payment_amount: 4 }) });
    const { flow } = setup();
    await flow.load();
    await expect(flow.confirmBeforePaying()).rejects.toThrow('CHANGED');
    expect(flow.claim.value?.paymentLovelace).toBe(4_000_000n);
  });

  it('refuses a claim naming tokens the user did not choose', async () => {
    api.check.mockResolvedValue({ status: 200, body: { data: { available_tokens: [token] } } });
    api.claim.mockResolvedValue({ status: 200, body: claimBody({ selected_tokens: [{ ...token, token_id: 'Other1' }] }) });
    const { flow } = setup();
    await flow.load();
    flow.toggle('P7gL8EE6');
    await flow.startClaim();
    expect(flow.problem.value).toBe('TOKENS');
    expect(flow.view.value).toBe('list');
  });

  it('drops an answer that arrives after a newer load', async () => {
    let answerFirst!: (value: unknown) => void;
    api.check
      .mockImplementationOnce(() => new Promise((resolve) => { answerFirst = resolve; }))
      .mockResolvedValueOnce({ status: 200, body: { data: { available_tokens: [] } } });
    const { flow } = setup();
    const stale = flow.load();
    await flow.load();
    answerFirst({ status: 202, body: claimBody() });
    await stale;
    expect(flow.view.value).toBe('list');
    expect(flow.claim.value).toBeNull();
  });

  it('shows the service as unavailable when the proxy has no credentials', async () => {
    api.check.mockResolvedValue({ status: 503, body: { error: 'DRIPDROPZ_UNAVAILABLE' } });
    const { flow } = setup();
    await flow.load();
    expect(flow.view.value).toBe('unavailable');
  });
});
