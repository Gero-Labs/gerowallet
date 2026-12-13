import { afterEach, describe, expect, it } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import TokenSunsetTooltip from './TokenSunsetTooltip.vue';
import type { TokenSunset } from '@/shared/utils/tokenSunset';

// Issue 1780: the swap widget says a token is being wound down in a tooltip on that token's button.
enableAutoUnmount(afterEach);
afterEach(() => { document.body.innerHTML = ''; });

const NOTICE = 'COTI is winding down DJED on Dec 31, 2026 at 23:59 UTC.';
const sunset = (woundDown: boolean): TokenSunset => ({ sunsetAt: '2099-12-31T23:59:00Z', notice: NOTICE, url: 'https://djed.xyz/', woundDown });

function render(value: TokenSunset | null, open: boolean, withAnchor = true) {
  const anchor = document.createElement('button');
  document.body.appendChild(anchor);
  return mount(TokenSunsetTooltip, {
    attachTo: document.body,
    props: { sunset: value, activator: withAnchor ? anchor : null, modelValue: open },
    slots: { default: '<button data-test="slot-action">act</button>' },
    global: { plugins: [createTestVuetify()], mocks: { $t: (key: string) => key } },
  });
}
const inBody = (selector: string) => document.body.querySelector(selector);
// Vuetify keeps a closed tooltip in the page for aria-describedby, hidden with display: none.
const shown = () => {
  const tip = inBody('[data-test="token-sunset-tooltip"]');
  return !!tip && (tip.closest('.v-overlay__content') as HTMLElement | null)?.style.display !== 'none';
};

describe('TokenSunsetTooltip', () => {
  it('shows the notice, the link and the host\'s action when open', async () => {
    render(sunset(false), true);
    await flushPromises();
    expect(shown()).toBe(true);
    expect(inBody('[data-test="token-sunset-notice"]')?.textContent).toBe(NOTICE);
    expect(inBody('[data-test="token-sunset-link"]')?.getAttribute('href')).toBe('https://djed.xyz/');
    expect(inBody('[data-test="token-sunset-wound-down"]')).toBeNull();
    expect(inBody('[data-test="slot-action"]')).not.toBeNull();
  });

  it('says buying has ended once it has', async () => {
    render(sunset(true), true);
    await flushPromises();
    expect(inBody('[data-test="token-sunset-wound-down"]')?.textContent?.trim()).toBe('tokenSunset.buyingEnded');
  });

  it.each([
    ['closed', sunset(false), false, true],
    ['without a wind-down', null, true, true],
    ['with no button to hang on', sunset(false), true, false],
  ] as const)('renders nothing %s', async (_case, value, open, withAnchor) => {
    render(value, open, withAnchor);
    await flushPromises();
    expect(shown()).toBe(false);
  });
});
