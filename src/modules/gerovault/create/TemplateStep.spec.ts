// Once invitations, a QR or a link went out, the template shows its terms fixed (live report, 29 Nov:
// going back and choosing fewer owners silently kept the old count). "Change terms" asks before it
// cancels the setup.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { computed, reactive, ref } from 'vue';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import TemplateStep from './TemplateStep.vue';
import type { CreateVaultFlow } from './useCreateVault';

enableAutoUnmount(afterEach);

function flowOf(locked: boolean, keysUnlocked = false) {
  const termsLocked = ref(locked);
  const backupLocked = ref(keysUnlocked);
  const restart = vi.fn(async () => true);
  const flow = {
    template: reactive({ name: 'gero', owners: 3, threshold: 2, acknowledged: true }),
    templateIssue: computed(() => undefined),
    warnings: computed(() => []),
    setOwners: vi.fn(),
    setThreshold: vi.fn(),
    termsLocked,
    restartWithNewTerms: restart,
    backup: reactive({ enabled: false, threshold: 1, date: '2028-12-01', time: '10:00' }),
    backupLocked,
    setBackupEnabled: vi.fn(),
  } as unknown as CreateVaultFlow;
  return { flow, termsLocked, restart };
}

function mountStep(flow: CreateVaultFlow) {
  return mount(TemplateStep, {
    props: { flow },
    global: { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t: (k: string) => k }) } },
  });
}

const steppers = (w: ReturnType<typeof mountStep>) => w.findAll('[data-test="count-decrease"], [data-test="count-increase"]');

describe('TemplateStep', () => {
  it('leaves the terms editable while nothing went out', () => {
    const w = mountStep(flowOf(false).flow);
    expect(w.find('[data-test="create-terms-locked"]').exists()).toBe(false);
    expect(w.find('[data-test="create-owners"] [data-test="count-decrease"]').attributes('disabled')).toBeUndefined();
    expect(w.find('[data-test="create-name"] input').attributes('readonly')).toBeUndefined();
  });

  it('shows the terms fixed once invitations went out', () => {
    const w = mountStep(flowOf(true).flow);
    expect(w.find('[data-test="create-terms-locked"]').text()).toContain('gerovault.create.template.locked');
    expect(steppers(w).length).toBe(4);
    for (const b of steppers(w)) expect(b.attributes('disabled')).toBeDefined();
    expect(w.find('[data-test="create-name"] input').attributes('readonly')).toBeDefined();
  });

  it('asks before "Change terms" cancels the setup, and "Keep these terms" changes nothing', async () => {
    const { flow, restart } = flowOf(true);
    const w = mountStep(flow);
    await w.find('[data-test="create-terms-change"]').trigger('click');
    expect(w.find('[data-test="create-terms-locked"]').text()).toContain('gerovault.create.template.changeConfirm');
    expect(restart).not.toHaveBeenCalled();
    await w.find('[data-test="create-terms-keep"]').trigger('click');
    expect(w.find('[data-test="create-terms-locked"]').text()).toContain('gerovault.create.template.locked');
    expect(restart).not.toHaveBeenCalled();
  });

  it('cancels the setup on confirmation and frees the terms', async () => {
    const { flow, termsLocked, restart } = flowOf(true);
    restart.mockImplementation(async () => {
      termsLocked.value = false;
      return true;
    });
    const w = mountStep(flow);
    await w.find('[data-test="create-terms-change"]').trigger('click');
    await w.find('[data-test="create-terms-cancel-setup"]').trigger('click');
    await flushPromises();
    expect(restart).toHaveBeenCalledTimes(1);
    expect(w.find('[data-test="create-terms-locked"]').exists()).toBe(false);
    // 3 owners sits between the bounds, so both of its buttons work again.
    const owners = w.findAll('[data-test="create-owners"] [data-test="count-decrease"], [data-test="create-owners"] [data-test="count-increase"]');
    expect(owners.length).toBe(2);
    for (const b of owners) expect(b.attributes('disabled')).toBeUndefined();
  });

  it('offers the dated backup path before the keys, says every key is pasted then, and fixes the choice once keys exist (GV-69)', async () => {
    const { flow } = flowOf(false);
    const w = mountStep(flow);
    expect(w.find('[data-test="create-backup-paste"]').exists()).toBe(false);
    await w.get('[data-test="create-backup-dated"] input').setValue(true);
    expect(flow.setBackupEnabled).toHaveBeenCalledWith(true);
    flow.backup.enabled = true;
    await flushPromises();
    expect(w.find('[data-test="create-backup-paste"]').exists()).toBe(true);

    const locked = mountStep(flowOf(false, true).flow);
    expect(locked.find('[data-test="create-backup-locked"]').exists()).toBe(true);
    expect(locked.get('[data-test="create-backup-dated"] input').attributes('disabled')).toBeDefined();
  });
});
