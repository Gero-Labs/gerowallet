import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { afterEach, describe, expect, it } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';

import EditableTextField from './EditableTextField.vue';

enableAutoUnmount(afterEach);
afterEach(() => { document.body.innerHTML = ''; });

function mountField(modelValue = 'Fixture wallet') {
  return mount(EditableTextField, {
    attachTo: document.body,
    props: { modelValue, rules: [(value?: string) => (value?.length ?? 0) >= 3 || 'Too short'] },
    global: { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) } },
  });
}

describe('EditableTextField native Vue 3 model', () => {
  it('displays the wallet name on mount and after parent hydration', async () => {
    const wrapper = mountField();
    expect(wrapper.get('input').element.value).toBe('Fixture wallet');
    await wrapper.setProps({ modelValue: 'Hydrated wallet' });
    expect(wrapper.get('input').element.value).toBe('Hydrated wallet');
    expect(wrapper.emitted('onSave')).toBeUndefined();
  });

  it('keeps edits local until saved and restores the name when cancelled', async () => {
    const wrapper = mountField();
    const [edit, cancel, save] = wrapper.findAll('button');
    await edit!.trigger('click');
    await wrapper.get('input').setValue('Discarded draft');
    expect(wrapper.emitted('update:modelValue')).toBeUndefined();
    await cancel!.trigger('click');
    expect(wrapper.get('input').element.value).toBe('Fixture wallet');
    await edit!.trigger('click');
    await wrapper.get('input').setValue('Renamed fixture');
    await flushPromises();
    await save!.trigger('click');
    await flushPromises();
    expect(wrapper.emitted('update:modelValue')).toEqual([['Renamed fixture']]);
    expect(wrapper.emitted('onSave')).toEqual([['Renamed fixture']]);
  });

  // Vuetify gives a disabled field `pointer-events: none`, buttons inside it included, so the
  // pencil could not be clicked. The test DOM has no stylesheet: assert the state that decides it.
  it('is read-only, never disabled, before the pencil is pressed', async () => {
    const wrapper = mountField();
    expect(wrapper.find('.v-input--disabled, .v-field--disabled').exists()).toBe(false);
    expect(wrapper.get('input').element.readOnly).toBe(true);
    await wrapper.findAll('button')[0]!.trigger('click');
    await flushPromises();
    expect(wrapper.get('input').element.readOnly).toBe(false);
    expect(document.activeElement).toBe(wrapper.get('input').element);
  });

  it('saves the trimmed name on Enter, and keeps the edit open on a refused one', async () => {
    const wrapper = mountField();
    const [edit, cancel] = wrapper.findAll('button');
    await edit!.trigger('click');
    await wrapper.get('input').setValue('ab');
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(wrapper.emitted('onSave')).toBeUndefined();
    expect(wrapper.get('input').element.readOnly).toBe(false);
    await cancel!.trigger('click');
    expect(wrapper.get('input').element.value).toBe('Fixture wallet');
    await edit!.trigger('click');
    await wrapper.get('input').setValue('  Renamed fixture ');
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(wrapper.emitted('onSave')).toEqual([['Renamed fixture']]);
  });

  it('leaves the edit on Escape without closing the dialog around it', async () => {
    const wrapper = mountField();
    let reached = 0;
    const count = () => { reached += 1; };
    document.body.addEventListener('keydown', count);
    await wrapper.findAll('button')[0]!.trigger('click');
    await wrapper.get('input').setValue('Discarded draft');
    await wrapper.get('input').trigger('keydown', { key: 'Escape' });
    document.body.removeEventListener('keydown', count);
    expect(wrapper.get('input').element.value).toBe('Fixture wallet');
    expect(reached).toBe(0);
  });
});
