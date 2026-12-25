// A pool's website and social links.
import { afterEach, describe, expect, it } from 'vitest';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import PoolLinks from './PoolLinks.vue';

enableAutoUnmount(afterEach);

const mountLinks = (props: InstanceType<typeof PoolLinks>['$props']) => mount(PoolLinks, {
  props,
  global: { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) } },
});

describe('pool links', () => {
  it('links each account the pool has, with a name for screen readers', () => {
    const wrapper = mountLinks({
      homepage: 'https://pool.example',
      social: { facebook_handle: 'f', twitter_handle: 'x', youtube_handle: 'y', discord_handle: 'd', telegram_handle: 't' },
    });
    expect(wrapper.findAll('a').map(a => [a.attributes('aria-label'), a.attributes('href')])).toEqual([
      ['staking.website', 'https://pool.example/'],
      ['Facebook', 'https://www.facebook.com/f'],
      ['X', 'https://x.com/x'],
      ['YouTube', 'https://youtube.com/y'],
      ['Discord', 'https://discord.gg/d'],
      ['Telegram', 'https://t.me/t'],
    ]);
  });

  it('shows nothing for a pool without links', () => {
    expect(mountLinks({}).findAll('a')).toHaveLength(0);
  });

  it('drops a website that is not an http(s) link', () => {
    for (const homepage of ['javascript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'not a url']) {
      expect(mountLinks({ homepage }).findAll('a')).toHaveLength(0);
    }
  });

  it('does not open the pool card it sits in', async () => {
    let opened = 0;
    const wrapper = mount({
      components: { PoolLinks },
      methods: { open: () => { opened += 1; } },
      template: '<div @click="open()"><PoolLinks homepage="https://pool.example" /></div>',
    }, { global: { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) } } });
    const link = wrapper.get('[data-test="pool-link-website"]');
    // The test DOM would really open the link.
    link.element.addEventListener('click', event => event.preventDefault());
    await link.trigger('click');
    expect(opened).toBe(0);
  });
});
