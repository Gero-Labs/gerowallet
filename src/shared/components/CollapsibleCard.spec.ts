// A folding card: the title is a button that says whether the body is open, a summary stands in for
// the body while folded, and the choice is remembered on this device under its key.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import CollapsibleCard from './CollapsibleCard.vue';

enableAutoUnmount(afterEach);
beforeEach(() => localStorage.clear());

const mountCard = (props: Record<string, unknown> = {}) => mount(CollapsibleCard, {
  props: { title: 'Make the vault a DRep', summary: 'Deposit: 500 ADA', ...props },
  slots: { default: '<p data-test="inside">inside</p>' },
  global: { plugins: [createTestVuetify()] },
});

describe('CollapsibleCard', () => {
  it('starts folded with its summary, opens on its title, and remembers it', async () => {
    const w = mountCard({ storageKey: 'fold.test' });
    const toggle = w.get('[data-test="collapsible-toggle"]');
    expect(toggle.attributes('aria-expanded')).toBe('false');
    expect(w.get('[data-test="collapsible-summary"]').text()).toBe('Deposit: 500 ADA');
    expect(w.get('[data-test="collapsible-body"]').attributes('style')).toContain('display: none');
    await toggle.trigger('click');
    expect(toggle.attributes('aria-expanded')).toBe('true');
    expect(w.find('[data-test="collapsible-summary"]').exists()).toBe(false);
    expect(localStorage.getItem('fold.test')).toBe('1');
    // Mounted again: open, as left.
    expect(mountCard({ storageKey: 'fold.test' }).get('[data-test="collapsible-toggle"]').attributes('aria-expanded')).toBe('true');
  });

  it('opens by default when asked, unless the user folded it before', () => {
    expect(mountCard({ defaultOpen: true }).get('[data-test="collapsible-toggle"]').attributes('aria-expanded')).toBe('true');
    localStorage.setItem('fold.kept', '0');
    expect(mountCard({ defaultOpen: true, storageKey: 'fold.kept' }).get('[data-test="collapsible-toggle"]').attributes('aria-expanded')).toBe('false');
  });
});
