// The alert variant of BaseDialog: a question before an irreversible action. Mounted on the
// real v-dialog, because what is under test (the role on the overlay, a press on the scrim,
// Escape, the first focus) is Vuetify's overlay and what BaseDialog adds to it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { h } from 'vue';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import BaseDialog from './BaseDialog.vue';

const TITLE = 'Remove this wallet?';
const MESSAGE = 'It stays on your other devices.';

const mounted: VueWrapper[] = [];
afterEach(() => {
  mounted.splice(0).forEach(w => w.unmount());
  document.body.innerHTML = '';
});

function mountDialog(props: Record<string, unknown> = {}, { message = true }: { message?: boolean } = {}) {
  const wrapper = mount(BaseDialog, {
    attachTo: document.body,
    props: { isOpen: true, alert: true, title: TITLE, ...props },
    slots: {
      ...(message ? { default: () => h('p', { class: 'alert-message' }, MESSAGE) } : {}),
      actions: () => [
        h('button', { class: 'alert-cancel' }, 'Cancel'),
        h('button', { class: 'alert-remove' }, 'Remove'),
      ],
    },
    global: {
      plugins: [createTestVuetify()],
      config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) },
      // Real transitions: the first focus waits for the enter transition, the closed event for
      // the leave one, and the scrim is found through its transition's element.
      stubs: { transition: false },
    },
  });
  mounted.push(wrapper);
  return wrapper;
}

const overlay = () => document.querySelector<HTMLElement>('.v-dialog')!;
const byId = (id: string | null) => (id ? document.getElementById(id) : null);
const cancel = () => document.querySelector<HTMLButtonElement>('.alert-cancel')!;

/** A press on the scrim, as Vuetify's click-outside reads one (it answers on a timer). */
async function pressOutside() {
  const scrim = document.querySelector<HTMLElement>('.v-overlay__scrim')!;
  scrim.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  scrim.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await new Promise(resolve => setTimeout(resolve, 0));
  await flushPromises();
}

function pressEscape(from: HTMLElement = document.activeElement as HTMLElement ?? document.body) {
  from.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
}

describe('BaseDialog alert', () => {
  it('is an alertdialog named by its title and described by its message', async () => {
    mountDialog();
    await flushPromises();
    expect(overlay().getAttribute('role')).toBe('alertdialog');
    expect(overlay().getAttribute('aria-modal')).toBe('true');
    expect(byId(overlay().getAttribute('aria-labelledby'))?.textContent?.trim()).toBe(TITLE);
    expect(byId(overlay().getAttribute('aria-describedby'))?.textContent?.trim()).toBe(MESSAGE);
  });

  it('has no description when the title says it all', async () => {
    mountDialog({}, { message: false });
    await flushPromises();
    expect(overlay().hasAttribute('aria-describedby')).toBe(false);
    expect(document.querySelector('.base-dialog__alert-body')).toBeNull();
  });

  it('has no close button: Cancel is its way out', async () => {
    mountDialog();
    await flushPromises();
    expect(document.querySelector('.close-button')).toBeNull();
  });

  it('keeps the title and the answers out of the region that scrolls, and takes its content\'s height', async () => {
    mountDialog();
    await flushPromises();
    const body = document.querySelector('.base-dialog__alert-body')!;
    const actions = document.querySelector('.base-dialog__alert-actions')!;
    expect(body.querySelector('.alert-message')).not.toBeNull();
    expect(body.textContent).not.toContain(TITLE);
    expect(body.querySelector('button')).toBeNull();
    expect(actions.querySelectorAll('button')).toHaveLength(2);
    expect(body.contains(actions)).toBe(false);
    expect(document.querySelector<HTMLElement>('.base-dialog__card')!.style.minHeight).toBe('');
  });

  it('ignores a press outside', async () => {
    const wrapper = mountDialog();
    await flushPromises();
    await pressOutside();
    expect(wrapper.emitted('close')).toBeUndefined();
  });

  it('answers Escape as Cancel', async () => {
    const wrapper = mountDialog();
    await flushPromises();
    cancel().focus();
    pressEscape();
    expect(wrapper.emitted('close')).toHaveLength(1);
  });

  it('answers Escape as Cancel when focus is outside the dialog too', async () => {
    const wrapper = mountDialog();
    await flushPromises();
    (document.activeElement as HTMLElement | null)?.blur();
    pressEscape(document.body);
    expect(wrapper.emitted('close')).toHaveLength(1);
  });

  it.each([['persistent', { persistent: true }], ['loading', { loading: true }]])('holds Escape while %s', async (_name, props) => {
    const wrapper = mountDialog(props);
    await flushPromises();
    cancel().focus();
    pressEscape();
    expect(wrapper.emitted('close')).toBeUndefined();
  });

  it('starts focus on the first answer, Cancel', async () => {
    mountDialog();
    await vi.waitFor(() => expect(document.activeElement).toBe(cancel()));
  });

  it('returns focus to the control that opened it once it has closed', async () => {
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();
    const wrapper = mountDialog({ isOpen: false });
    await wrapper.setProps({ isOpen: true });
    await vi.waitFor(() => expect(document.activeElement).toBe(cancel()));
    await wrapper.setProps({ isOpen: false });
    await vi.waitFor(() => expect(wrapper.emitted('closed')).toHaveLength(1));
    expect(document.activeElement).toBe(opener);
  });
});

describe('BaseDialog without alert (unchanged)', () => {
  it('is a plain dialog with a close button, closed by a press outside', async () => {
    const wrapper = mountDialog({ alert: false });
    await flushPromises();
    expect(overlay().getAttribute('role')).toBe('dialog');
    expect(overlay().hasAttribute('aria-labelledby')).toBe(false);
    expect(document.querySelector('.close-button')).not.toBeNull();
    expect(document.querySelector('.base-dialog__alert-body')).toBeNull();
    expect(document.querySelector<HTMLElement>('.base-dialog__card')!.style.minHeight).toBe('800px');
    await pressOutside();
    expect(wrapper.emitted('close')).toHaveLength(1);
  });

  it('leaves Escape to Vuetify', async () => {
    const wrapper = mountDialog({ alert: false });
    await flushPromises();
    pressEscape(document.body);
    await flushPromises();
    // Vuetify closes it through v-model: one `close`, not a second one from the alert path.
    expect(wrapper.emitted('close')).toHaveLength(1);
  });
});
