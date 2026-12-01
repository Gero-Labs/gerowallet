import { describe, expect, it } from 'vitest';
import { defineComponent, h, nextTick } from 'vue';
import { mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { useRouteVaultId } from './useRouteVaultId';

describe('useRouteVaultId', () => {
  it('follows the vault in the route and keeps it once the route has none', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/vaults/:vaultId', component: { render: () => null } },
        { path: '/', component: { render: () => null } },
      ],
    });
    await router.push('/vaults/aa');
    let seen = '';
    const Probe = defineComponent({
      setup() {
        const id = useRouteVaultId();
        return () => {
          seen = id.value;
          return h('span', id.value);
        };
      },
    });
    const wrapper = mount(Probe, { global: { plugins: [router] } });
    expect(seen).toBe('aa');
    await router.push('/vaults/bb');
    await nextTick();
    expect(seen).toBe('bb');
    // Leaving the vault: a kept-alive page still renders, with the last vault, never ''.
    await router.push('/');
    await nextTick();
    expect(wrapper.text()).toBe('bb');
  });
});
