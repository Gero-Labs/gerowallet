// A link to a payment request (`#/agentic-wallet?proposal=<id>`) that reaches the Agentic Wallet page.
import { describe, expect, it, vi } from 'vitest';
import { nextTick, reactive, ref } from 'vue';
import { followProposalLinks } from './proposalLink';

function page(query: Record<string, unknown> = {}) {
  const route = reactive({ path: '/agentic-wallet', query });
  const replace = vi.fn(async (to: { path?: string; query: Record<string, unknown> }) => { route.query = to.query; });
  return { $route: route, $router: { replace }, replace, go: (next: Record<string, unknown>) => { route.query = next; } };
}

describe('a link to a payment request', () => {
  it('opens the Payments tab when it arrives while the page is open', async () => {
    const p = page();
    const open = vi.fn();
    followProposalLinks(p, ref(true), open);
    expect(open).not.toHaveBeenCalled();
    p.go({ proposal: 'p1' });
    await nextTick();
    expect(open).toHaveBeenCalledTimes(1);
  });

  // Left in the address, the same link followed again would change nothing and so open nothing.
  it('opens it again for the same request, after the owner went to another tab of the page', async () => {
    const p = page();
    const open = vi.fn();
    followProposalLinks(p, ref(true), open);
    p.go({ proposal: 'p1', from: 'bell' });
    await nextTick();
    // The request is taken out of the address, and nothing else is.
    expect(p.replace).toHaveBeenCalledWith({ path: '/agentic-wallet', query: { from: 'bell' } });
    await nextTick();
    p.go({ proposal: 'p1' });
    await nextTick();
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('is followed once payment requests are offered, when the page was opened on it before that was known', async () => {
    const p = page({ proposal: 'p1' });
    const open = vi.fn();
    const offered = ref(false);
    followProposalLinks(p, offered, open);
    await nextTick();
    expect(open).not.toHaveBeenCalled();
    expect(p.replace).not.toHaveBeenCalled();
    offered.value = true;
    await nextTick();
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('does nothing without a router, and survives an address that cannot be changed', async () => {
    const open = vi.fn();
    expect(() => followProposalLinks(null, ref(true), open)).not.toThrow();
    const p = page();
    p.replace.mockRejectedValueOnce(new Error('navigation cancelled'));
    followProposalLinks(p, ref(true), open);
    p.go({ proposal: 'p1' });
    await nextTick();
    await nextTick();
    expect(open).toHaveBeenCalledTimes(1);
  });
});
