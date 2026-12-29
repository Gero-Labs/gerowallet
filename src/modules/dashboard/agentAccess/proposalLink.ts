// A link to a payment request, `#/agentic-wallet?proposal=<id>`: the bell's row and a click on the
// request's notification lead to it (`ContentLayout.vue`, `proposalAlert.ts` `openPaymentsTab`).
import { type Ref, watch } from 'vue';

type Query = Record<string, unknown>;
/** The page's router, as a component's instance has it. Absent where the page is mounted without one. */
export interface LinkedPage {
  $route?: { path?: string; query?: Query };
  $router?: { replace: (to: { path?: string; query: Query }) => unknown };
}

/**
 * Follows such a link whenever one reaches the page while payment requests are offered: `open`
 * shows the Payments tab. The request is then taken out of the address. Left there, the same link
 * followed again (the owner looked at another tab of the page meanwhile, then clicked the bell's
 * row for the same request) would change nothing, and so open nothing.
 */
export function followProposalLinks(page: LinkedPage | null | undefined, offered: Ref<boolean>, open: () => void): void {
  watch([() => page?.$route?.query?.['proposal'], offered], ([proposal, can]) => {
    if (!proposal || !can) return;
    open();
    const { proposal: _followed, ...rest } = page?.$route?.query ?? {};
    try {
      void Promise.resolve(page?.$router?.replace({ path: page.$route?.path, query: rest })).catch(() => undefined);
    } catch {
      // The address stays as it is: the tab is open all the same.
    }
  }, { immediate: true });
}
