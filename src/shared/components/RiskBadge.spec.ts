import { describe, expect, it } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import { shieldRiskBadge } from '@/shared/utils/approvalCues';
import RiskBadge from './RiskBadge.vue';

async function tooltipOf(siteUnverified?: boolean) {
  const wrapper = mount(RiskBadge, {
    props: { badge: shieldRiskBadge('low'), siteUnverified },
    global: { plugins: [createTestVuetify()] },
    attachTo: document.body,
  });
  await flushPromises();
  const badge = wrapper.get('.risk-badge');
  const tooltip = document.getElementById(badge.attributes('aria-describedby')!)!;
  const result = { label: badge.text(), note: tooltip.querySelector('[data-testid="risk-site-unverified"]') };
  wrapper.unmount(); // The next mount reuses this tooltip's id.
  return result;
}

describe('RiskBadge', () => {
  it('says in its tooltip that a CIP-45 website is unverified, without changing the verdict', async () => {
    const plain = await tooltipOf();
    const cip45 = await tooltipOf(true);
    expect(plain.note).toBeNull();
    expect(cip45.note?.textContent).toBeTruthy();
    expect(cip45.label).toBe(plain.label);
  });
});
