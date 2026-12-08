// A drawer that opens beside a dialog's right edge when the window has room for both, and
// in place otherwise, so the dialog itself never has to scroll for what the drawer holds.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, ref } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import BaseDialog from './BaseDialog.vue';
import DialogDrawer from './DialogDrawer.vue';
import { DIALOG_DRAWER_GAP, DIALOG_DRAWER_WIDTHS } from './dialogDrawer';

/** BaseDialog names its close button with $t, so the dialog mounts need one. */
const withDialog = { plugins: [createTestVuetify()], config: { globalProperties: { $t: (key: string) => key } as never } };

/** Every media query answers `wide`: whether the window has room beside the dialog. */
function windowWide(wide: boolean) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: wide, media: query, onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
  }));
}

/** A window `width` pixels wide: a `min-width` query matches when the window reaches it. */
function windowWidth(width: number) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: width >= Number(/min-width: (\d+)px/.exec(query)?.[1]), media: query, onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
  }));
}

const drawerOpen = ref(true);
const dialogWith = (props: Record<string, unknown> = {}) => defineComponent({
  setup: () => () => h(BaseDialog, { isOpen: true, title: 'Dialog', width: 428, ...props }, {
    default: () => [
      h('p', { class: 'dialog-body' }, 'Body'),
      h(DialogDrawer, { open: drawerOpen.value, label: 'Details' }, { default: () => h('p', { class: 'drawer-body' }, 'Drawer') }),
    ],
  }),
});
const InDialog = dialogWith();
const InDialogWithLargeDrawer = dialogWith({ drawerSize: 'lg' });

const body = () => document.body;
const overlayContent = () => body().querySelector('.v-overlay__content');

beforeEach(() => { drawerOpen.value = true; });
afterEach(() => { document.body.innerHTML = ''; });

describe('DialogDrawer', () => {
  it('opens beside the dialog when the window has room, and moves the dialog aside for it', async () => {
    windowWide(true);
    mount(InDialog, { attachTo: body(), global: withDialog });
    await flushPromises();
    const drawer = body().querySelector('.base-dialog__drawer-host .dialog-drawer');
    expect(drawer?.textContent).toBe('Drawer');
    expect(drawer?.getAttribute('aria-label')).toBe('Details');
    expect(drawer?.classList.contains('dialog-drawer--side')).toBe(true);
    expect(overlayContent()?.classList.contains('base-dialog--with-drawer')).toBe(true);
  });

  it('lets the dialog back to the centre once it closes', async () => {
    windowWide(true);
    mount(InDialog, { attachTo: body(), global: withDialog });
    await flushPromises();
    drawerOpen.value = false;
    await flushPromises();
    expect(overlayContent()?.classList.contains('base-dialog--with-drawer')).toBe(false);
  });

  it('opens in place when the window is too narrow to hold it beside the dialog', async () => {
    windowWide(false);
    mount(InDialog, { attachTo: body(), global: withDialog });
    await flushPromises();
    expect(body().querySelector('.base-dialog__drawer-host .dialog-drawer')).toBeNull();
    const drawer = body().querySelector('.dialog-drawer');
    expect(drawer?.classList.contains('dialog-drawer--side')).toBe(false);
    expect(overlayContent()?.classList.contains('base-dialog--with-drawer')).toBe(false);
  });

  it('opens in place outside a dialog', async () => {
    windowWide(true);
    const wrapper = mount(DialogDrawer, { props: { open: true }, slots: { default: 'Inline' }, attachTo: body() });
    await flushPromises();
    expect(wrapper.get('.dialog-drawer').text()).toBe('Inline');
    expect(wrapper.get('.dialog-drawer').classes()).not.toContain('dialog-drawer--side');
  });

  it('renders nothing while closed', async () => {
    windowWide(true);
    const wrapper = mount(DialogDrawer, { props: { open: false }, slots: { default: 'Inline' }, attachTo: body() });
    await flushPromises();
    expect(wrapper.find('.dialog-drawer').exists()).toBe(false);
  });

  it('is marked to fill the height of the dialog only when it is beside it', async () => {
    const Filling = defineComponent({
      setup: () => () => h(BaseDialog, { isOpen: true, title: 'Dialog', width: 428 }, {
        default: () => h(DialogDrawer, { open: true, fill: true }, { default: () => 'Drawer' }),
      }),
    });
    windowWide(true);
    mount(Filling, { attachTo: body(), global: withDialog });
    await flushPromises();
    expect(body().querySelector('.dialog-drawer')?.classList.contains('dialog-drawer--fill')).toBe(true);
    expect(body().querySelector('.dialog-drawer--fill')?.closest('.base-dialog__drawer-host')).not.toBeNull();

    document.body.innerHTML = '';
    windowWide(false);
    mount(Filling, { attachTo: body(), global: withDialog });
    await flushPromises();
    expect(body().querySelector('.dialog-drawer')?.classList.contains('dialog-drawer--fill')).toBe(false);
  });

  it('is not marked to fill unless asked', async () => {
    windowWide(true);
    mount(InDialog, { attachTo: body(), global: withDialog });
    await flushPromises();
    expect(body().querySelector('.dialog-drawer')?.classList.contains('dialog-drawer--fill')).toBe(false);
  });

  // BaseDialog's styles cannot read the constants, so they repeat them. The styles place the
  // pair and the constants decide whether the window has room for it: if they drift apart, a
  // drawer is put beside a dialog in a window it does not fit, or kept in place in one it does.
  it('has the same widths and gap in the styles of BaseDialog as in the constants', () => {
    const styles = readFileSync(join(__dirname, 'BaseDialog.vue'), 'utf8');
    const tokens = readFileSync(join(__dirname, '../styles/tokens.css'), 'utf8');
    const width = (selector: string) =>
      Number(new RegExp(`\\.${selector}\\s*\\{[^}]*--dialog-drawer-width:\\s*(\\d+)px`).exec(styles)?.[1]);
    expect(width('base-dialog')).toBe(DIALOG_DRAWER_WIDTHS.md);
    expect(width('base-dialog--drawer-lg')).toBe(DIALOG_DRAWER_WIDTHS.lg);

    const gapToken = /--dialog-drawer-gap:\s*var\((--[\w-]+)\)/.exec(styles)?.[1];
    expect(gapToken).toBeDefined();
    expect(Number(new RegExp(`${gapToken}:\\s*(\\d+)px`).exec(tokens)?.[1])).toBe(DIALOG_DRAWER_GAP);
  });

  // The dialog is 428 wide: with the gap and the window margins the usual drawer (320)
  // fits from 808 pixels and the large one (440) from 928.
  describe('the large drawer', () => {
    const large = () => overlayContent()?.classList.contains('base-dialog--drawer-lg');
    const beside = () => !!body().querySelector('.base-dialog__drawer-host .dialog-drawer');

    it('is used where the window has room for it', async () => {
      windowWidth(928);
      mount(InDialogWithLargeDrawer, { attachTo: body(), global: withDialog });
      await flushPromises();
      expect(beside()).toBe(true);
      expect(large()).toBe(true);
    });

    it('gives way to the usual drawer in a window that only has room for that', async () => {
      windowWidth(927);
      mount(InDialogWithLargeDrawer, { attachTo: body(), global: withDialog });
      await flushPromises();
      expect(beside()).toBe(true);
      expect(large()).toBe(false);
    });

    it('opens in place when the window has room for neither', async () => {
      windowWidth(807);
      mount(InDialogWithLargeDrawer, { attachTo: body(), global: withDialog });
      await flushPromises();
      expect(beside()).toBe(false);
      expect(large()).toBe(false);
    });

    it('is not used by a dialog that did not ask for it', async () => {
      windowWidth(2000);
      mount(InDialog, { attachTo: body(), global: withDialog });
      await flushPromises();
      expect(beside()).toBe(true);
      expect(large()).toBe(false);
    });
  });
});
