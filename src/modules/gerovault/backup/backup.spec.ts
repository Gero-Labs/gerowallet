// The dated backup path's countdown (GV-70): the phases and the 90/60/30/14/7-day reminders worked
// out from the vault's own script on every open, which vaults need a reminder (not a moved one), what
// a renewal copies, and the Owners and policy card in each phase.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { backupPathOpensAtMs } from '@/shared/gerovault';
import { testOwner, testVaultRecord, type TestOwner } from '@/modules/gerovault/spend/__fixtures__/testVault';
import { vaultFacts } from '@/modules/gerovault/detail/vaultFacts';
import { GEROVAULT_CREATE_ROUTE, GEROVAULT_TAB_ROUTES } from '@/modules/gerovault/gerovaultRoutes';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import { BACKUP_REMINDER_DAYS, backupCountdown, needsBackupReminder, renewalFrom, vaultBackupStatus } from './backupCountdown';
import { readBackupReminders } from './useBackupReminders';
import VaultBackupCountdown from './VaultBackupCountdown.vue';

enableAutoUnmount(afterEach);

const DAY = 86_400_000;
const SLOT = 203_594_400;
const OPENS = backupPathOpensAtMs('preprod', SLOT) as number;
let owners: TestOwner[];
let holders: TestOwner[];
let vault: VaultRecord;

beforeAll(async () => {
  owners = await Promise.all([1, 2, 3].map(testOwner));
  holders = await Promise.all([7, 8].map(testOwner));
  vault = await testVaultRecord(owners, 2, 0, { name: 'Ops treasury', backup: { holders, threshold: 1, afterSlot: SLOT }, createdAt: OPENS - 731 * DAY });
});

describe('the countdown', () => {
  it('is far until 90 days before, then reminds at 90, 60, 30, 14 and 7 days, then is open for good', () => {
    expect(BACKUP_REMINDER_DAYS).toEqual([90, 60, 30, 14, 7]);
    expect(backupCountdown(OPENS, OPENS - 91 * DAY)).toMatchObject({ phase: 'far', daysLeft: 91 });
    expect(backupCountdown(OPENS, OPENS - 91 * DAY).stage).toBeUndefined();
    expect(backupCountdown(OPENS, OPENS - 90 * DAY)).toMatchObject({ phase: 'soon', daysLeft: 90, stage: 90 });
    expect(backupCountdown(OPENS, OPENS - 12 * DAY)).toMatchObject({ phase: 'soon', daysLeft: 12, stage: 14 });
    // Part of a day still counts as a day left.
    expect(backupCountdown(OPENS, OPENS - 1)).toMatchObject({ phase: 'soon', daysLeft: 1, stage: 7 });
    expect(backupCountdown(OPENS, OPENS)).toMatchObject({ phase: 'passed', daysLeft: 0 });
    expect(backupCountdown(OPENS, OPENS - 12 * DAY).reminders.map(r => [r.days, r.atMs === OPENS - r.days * DAY, r.reached])).toEqual([
      [90, true, true], [60, true, true], [30, true, true], [14, true, true], [7, true, false],
    ]);
  });

  it('reads the date from the vault\'s script, and nothing for a vault without a backup path', async () => {
    expect(vaultBackupStatus(vault, OPENS - DAY)).toMatchObject({ vaultId: vault.vaultId, name: 'Ops treasury', afterSlot: SLOT, windingDown: false, countdown: { opensAtMs: OPENS } });
    expect(vaultBackupStatus(await testVaultRecord(owners, 2, 0), OPENS)).toBeUndefined();
  });

  it('reminds only an accepted vault near or past its date that its owners have not moved', () => {
    const at = (days: number) => vaultBackupStatus(vault, OPENS - days * DAY);
    expect(needsBackupReminder(vault, at(120))).toBe(false);
    expect(needsBackupReminder(vault, at(60))).toBe(true);
    expect(needsBackupReminder(vault, at(-3))).toBe(true);
    const moved: VaultRecord = { ...vault, closeOut: { destination: 'addr_test1x', startedAt: 1, toVaultId: 'cd'.repeat(32) } };
    expect(needsBackupReminder(moved, vaultBackupStatus(moved, OPENS - 10 * DAY))).toBe(false);
    expect(needsBackupReminder({ ...vault, status: 'candidate' }, at(10))).toBe(false);
  });

  it('lists the reminders of the wallet\'s vaults from the store alone, nearest first', async () => {
    const later = await testVaultRecord(owners, 2, 0, { name: 'Later', backup: { holders, threshold: 2, afterSlot: SLOT + 20 * 86_400 } });
    const plain = await testVaultRecord(owners, 3, 0);
    const store = { list: async () => [later, plain, vault] };
    const found = await readBackupReminders(1, { store, now: () => OPENS - 10 * DAY });
    expect(found.map(f => f.name)).toEqual(['Ops treasury', 'Later']);
  });

  it('renews with the same owners, threshold and backup holders, by name only', () => {
    // In the vault's script order: the names carry over, never the keys.
    const terms = renewalFrom(vault)!;
    expect(terms).toMatchObject({ vaultId: vault.vaultId, name: 'Ops treasury', owners: 3, threshold: 2, backupThreshold: 1 });
    expect([...terms.cosignerLabels].sort()).toEqual(['Owner 2', 'Owner 3']);
    expect([...terms.holderLabels].sort()).toEqual(['Backup 1', 'Backup 2']);
  });
});

describe('the Owners and policy card', () => {
  const $t = (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key);
  function mountCard(record: VaultRecord, nowMs: number) {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { render: () => null } },
        { path: '/vaults/create', name: GEROVAULT_CREATE_ROUTE, component: { render: () => null } },
        { path: '/vaults/:vaultId/settings', name: GEROVAULT_TAB_ROUTES.settings, component: { render: () => null } },
      ],
    });
    return mount(VaultBackupCountdown, {
      props: { record, facts: vaultFacts(record)!, status: vaultBackupStatus(record, nowMs)!, detailsVisible: true },
      global: { plugins: [createTestVuetify(), router], config: { globalProperties: mockGlobalProperties({ $t }) } },
    });
  }

  it('far: the days left with the real date, the reminders ahead, Renew, and the slot in Details', () => {
    const w = mountCard(vault, OPENS - 400 * DAY);
    expect(w.get('[data-test="vault-backup-days"]').text()).toBe('gerovault.backup.days {"n":400}');
    expect(w.get('[data-test="vault-backup-date"]').text()).not.toBe('');
    expect(w.get('[data-test="vault-backup-pill"]').text()).toBe('Closed to backup holders');
    expect(w.findAll('[data-test="vault-backup-reminders"] li')).toHaveLength(5);
    expect(w.get('[data-test="vault-backup-renew"]').attributes('href')).toBe(`/vaults/create?renew=${vault.vaultId}`);
    expect(w.get('[data-test="vault-backup-details"]').text()).toContain('203,594,400');
    expect(w.text().toLowerCase()).not.toContain('guardian');
  });

  it('soon: a warning with the days left, and Renew still', () => {
    const w = mountCard(vault, OPENS - 12 * DAY);
    expect(w.get('[data-test="vault-backup-soon"]').text()).toContain('"n":12');
    expect(w.findAll('.vault-backup__step--done')).toHaveLength(4);
    expect(w.find('[data-test="vault-backup-renew"]').exists()).toBe(true);
  });

  it('passed: the backup holders can spend alone for good, and the way out is moving to a new vault', () => {
    const w = mountCard(vault, OPENS + DAY);
    expect(w.get('[data-test="vault-backup-pill"]').text()).toBe('Backup holders can spend');
    expect(w.get('[data-test="vault-backup-passed"]').text()).toContain('"threshold":1,"holders":2');
    expect(w.get('[data-test="vault-backup-move"]').attributes('href')).toBe(`/vaults/${vault.vaultId}/settings?migrate=1`);
    expect(w.find('[data-test="vault-backup-renew"]').exists()).toBe(false);
  });

  it('renewed: do not use, with no action, and late arrivals under the backup keys once open', () => {
    const moved: VaultRecord = { ...vault, closeOut: { destination: 'addr_test1x', startedAt: 1, toVaultId: 'cd'.repeat(32) } };
    expect(mountCard(moved, OPENS - DAY).get('[data-test="vault-backup-moved"]').text()).toContain('gerovault.backup.moved ');
    const after = mountCard(moved, OPENS + DAY);
    expect(after.get('[data-test="vault-backup-moved"]').text()).toContain('gerovault.backup.movedPassed');
    expect(after.find('[data-test="vault-backup-move"]').exists()).toBe(false);
  });
});
