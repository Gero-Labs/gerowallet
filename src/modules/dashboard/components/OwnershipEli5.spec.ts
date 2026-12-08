// The ownership check as eight pictures. The reader steps through it; nothing advances on a timer.
import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestVuetify } from '@test/helpers/vuetify';
import us from '@/plugins/i18n/us';
import OwnershipEli5 from './OwnershipEli5.vue';

vi.mock('@/shared/composables/useTranslation', () => ({
  useTranslation: () => ({
    t: (key: string, params?: { n?: number; of?: number }) => params ? `${key} ${params.n}/${params.of}` : key,
  }),
}));

const STEPS = 8;
const render = () => mount(OwnershipEli5, { attachTo: document.body, global: { plugins: [createTestVuetify()] } });
type View = ReturnType<typeof render>;
let view: View;

const shown = (v: View) => v.findAll('.eli5__current');
const shownTitle = (v: View) => shown(v).map(item => item.get('.eli5__title').text());
const shownText = (v: View) => shown(v).map(item => item.get('.eli5__text').text());
const shownFrame = (v: View) => v.findAll('.eli5__frame').map((frame, index) => frame.classes('eli5__frame--on') ? index + 1 : 0).filter(Boolean);
const next = (v: View) => v.get('.eli5__next').trigger('click');

afterEach(() => {
  if (view?.exists()) view.unmount();
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('ownership check, explained simply', () => {
  it('opens on the first step with every picture in place and only one shown', () => {
    view = render();
    expect(view.findAll('.eli5__frame')).toHaveLength(STEPS);
    expect(shownFrame(view)).toEqual([1]);
    expect(shownTitle(view)).toEqual(['settings.ownership.eli5.s1.title']);
    expect(shownText(view)).toEqual(['settings.ownership.eli5.s1.text']);
    expect(view.get('.eli5__head').text()).toContain('gerovault.changeOwners.stepOf 1/8');
    expect(view.get('.eli5__back').attributes('disabled')).toBeDefined();
    expect(view.get('.eli5__next').text()).toBe('common.next');
  });

  it('never advances on its own', async () => {
    vi.useFakeTimers();
    view = render();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(shownFrame(view)).toEqual([1]);
    expect(shownTitle(view)).toEqual(['settings.ownership.eli5.s1.title']);
  });

  it('steps forward and back, one picture and one text at a time', async () => {
    view = render();
    await next(view);
    await next(view);
    expect(shownFrame(view)).toEqual([3]);
    expect(shownTitle(view)).toEqual(['settings.ownership.eli5.s3.title']);
    expect(shownText(view)).toEqual(['settings.ownership.eli5.s3.text']);
    expect(view.get('.eli5__head').text()).toContain('gerovault.changeOwners.stepOf 3/8');
    await view.get('.eli5__back').trigger('click');
    expect(shownFrame(view)).toEqual([2]);
  });

  it('announces a step as a text change in one live element, with every other copy out of the reading order', async () => {
    view = render();
    // An invisible copy of every step keeps the panel one height. None of them is ever read.
    const sizers = view.findAll('.eli5__sizer');
    expect(sizers).toHaveLength(STEPS);
    expect(sizers.every(item => item.attributes('aria-hidden') === 'true')).toBe(true);
    expect(sizers.map(item => item.get('.eli5__title').text()))
      .toEqual(Array.from({ length: STEPS }, (_, index) => 'settings.ownership.eli5.s' + (index + 1) + '.title'));
    // The step being read is the same element from first to last: only its text changes.
    const current = view.get('.eli5__current');
    expect(current.attributes('aria-live')).toBe('polite');
    expect(current.attributes('aria-atomic')).toBe('true');
    expect(current.attributes('aria-hidden')).toBeUndefined();
    await next(view);
    expect(view.get('.eli5__current').element).toBe(current.element);
    expect(current.text()).toContain('settings.ownership.eli5.s2.title');
    expect(current.text()).toContain('settings.ownership.eli5.s2.text');
    expect(view.findAll('[aria-live]')).toHaveLength(1);
  });

  it('ends on Done, which closes it, and the close button closes it at any step', async () => {
    view = render();
    for (let step = 1; step < STEPS; step++) await next(view);
    expect(shownFrame(view)).toEqual([STEPS]);
    expect(view.get('.eli5__next').text()).toBe('common.done');
    expect(view.emitted('close')).toBeUndefined();
    await next(view);
    expect(view.emitted('close')).toHaveLength(1);
    expect(shownFrame(view)).toEqual([STEPS]);
    await view.get('.eli5__close').trigger('click');
    expect(view.emitted('close')).toHaveLength(2);
  });

  it('takes the short in-place layout when it is not beside a dialog', () => {
    view = render();
    expect(view.get('.eli5').classes()).toContain('eli5--inline');
  });

  it('has a title and a text for every step in the catalog', () => {
    const catalog = us as Record<string, string>;
    for (let step = 1; step <= STEPS; step++) {
      expect(catalog['settings.ownership.eli5.s' + step + '.title']).toBeTruthy();
      expect(catalog['settings.ownership.eli5.s' + step + '.text']).toBeTruthy();
    }
    expect(catalog['settings.ownership.eli5.s' + (STEPS + 1) + '.title']).toBeUndefined();
  });
});
