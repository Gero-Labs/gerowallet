// Change owners (GV-110): the plan, the new vault it gives, what carries over, and where it stands.
import { beforeAll, describe, expect, it } from 'vitest';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import { testOwner, testVaultRecord, type TestOwner } from '@/modules/gerovault/spend/__fixtures__/testVault';
import {
  canAbandon,
  carryOver,
  currentOwners,
  decodeOwnerChange,
  encodeOwnerChange,
  initialPlan,
  ownerChangeStage,
  planProblem,
  successorOwnerCount,
  successorTerms,
  type OwnerChangePlan,
} from './changeOwnersModel';

let owners: TestOwner[];
/** 2 of 3, this wallet is owner 1. */
let record: VaultRecord;

beforeAll(async () => {
  owners = await Promise.all([0, 1, 2, 3].map(i => testOwner(i)));
  record = await testVaultRecord(owners.slice(0, 3), 2, 0, { name: 'Family' });
});

const plan = (actions: OwnerChangePlan['actions'], added = 0, threshold = 2): OwnerChangePlan => ({ actions, added, threshold });
type Action = OwnerChangePlan['actions'][number];
/**
 * The actions by owner label ("Owner 1" is this wallet), in the vault's script order: the script
 * sorts owners by key hash, so positions are not the order the fixture lists them in.
 */
const by = (actions: Readonly<Record<string, Action>>): Action[] => currentOwners(record)!.map(o => actions[o.label!] ?? 'keep');
const letters = (actions: Readonly<Record<string, Action>>): string => by(actions).map(a => ({ keep: 'k', replace: 'r', remove: 'x' })[a]).join('');

describe('the plan', () => {
  it('starts with everyone kept and the same threshold, which is no change', () => {
    const p = initialPlan(record);
    expect(p).toEqual({ actions: ['keep', 'keep', 'keep'], added: 0, threshold: 2 });
    expect(planProblem(p!, currentOwners(record)!, 2)).toBe('NO_CHANGE');
  });

  it('reads the owners in script order, this wallet marked', () => {
    const read = currentOwners(record)!;
    expect(read.map(o => o.label).sort()).toEqual(['Owner 1', 'Owner 2', 'Owner 3']);
    expect(read.filter(o => o.self).map(o => o.label)).toEqual(['Owner 1']);
    // Script order: what the stored change's letters refer to.
    const script = record.participants.filter(p => p.role === 'owner').map(p => p.credential).sort();
    expect(read.map(o => o.credential)).toEqual(script);
  });

  it('accepts each kind of change and refuses the rest', () => {
    const own = currentOwners(record)!;
    expect(planProblem(plan(by({ 'Owner 1': 'replace' })), own, 2)).toBeUndefined();
    expect(planProblem(plan(by({ 'Owner 2': 'remove' })), own, 2)).toBeUndefined();
    expect(planProblem(plan(['keep', 'keep', 'keep'], 1), own, 2)).toBeUndefined();
    expect(planProblem(plan(['keep', 'keep', 'keep'], 0, 3), own, 2)).toBeUndefined();
    // This wallet does not remove itself: a co-owner who stays creates that vault.
    expect(planProblem(plan(by({ 'Owner 1': 'remove' })), own, 2)).toBe('SELF_REMOVED');
    expect(planProblem(plan(by({ 'Owner 2': 'remove', 'Owner 3': 'remove' })), own, 2)).toBe('TOO_FEW_OWNERS');
    expect(planProblem(plan(by({ 'Owner 2': 'remove' }), 0, 3), own, 2)).toBe('THRESHOLD_OUT_OF_RANGE');
    expect(planProblem(plan(['keep', 'keep', 'keep'], 0, 1), own, 2)).toBe('THRESHOLD_OUT_OF_RANGE');
    expect(planProblem(plan(['keep', 'keep', 'keep'], 18), own, 2)).toBe('TOO_MANY_OWNERS');
    expect(successorOwnerCount(plan(['keep', 'remove', 'replace'], 2))).toBe(4);
  });

  it('round-trips through its stored text, and refuses a text that is not one of this vault\'s plans', () => {
    const actions = { 'Owner 2': 'replace', 'Owner 3': 'remove' } as const;
    const p = plan(by(actions), 1, 2);
    const text = `${letters(actions)}.1.2`;
    expect(encodeOwnerChange(p)).toBe(text);
    expect(decodeOwnerChange(text, record)).toEqual(p);
    expect(decodeOwnerChange('kr.1.2', record)).toBeUndefined();
    // This wallet removed: not a plan this wallet can carry out.
    expect(decodeOwnerChange(`${letters({ 'Owner 1': 'remove' })}.0.2`, record)).toBeUndefined();
    expect(decodeOwnerChange('kkk.0.2', record)).toBeUndefined();
    expect(decodeOwnerChange('kkk.0.9', record)).toBeUndefined();
    expect(decodeOwnerChange('kqk.0.2', record)).toBeUndefined();
    expect(decodeOwnerChange(42, record)).toBeUndefined();
  });
});

describe('the new vault', () => {
  it('"replace my key": the other two owners prefilled, this wallet\'s key taken by the wallet that creates it', () => {
    const terms = successorTerms(record, plan(by({ 'Owner 1': 'replace' })))!;
    expect(terms).toEqual({
      fromVaultId: record.vaultId,
      fromName: 'Family',
      owners: 3,
      threshold: 2,
      cosigners: expect.arrayContaining([{ label: 'Owner 2', from: 'kept' }, { label: 'Owner 3', from: 'kept' }]),
      replacesSelf: true,
    });
    expect(terms.cosigners).toHaveLength(2);
  });

  it('removes, replaces and adds, in that order of rows', () => {
    const terms = successorTerms(record, plan(by({ 'Owner 2': 'remove', 'Owner 3': 'replace' }), 2, 3))!;
    expect(terms.owners).toBe(4);
    expect(terms.threshold).toBe(3);
    expect(terms.replacesSelf).toBe(false);
    expect(terms.cosigners).toEqual([{ label: 'Owner 3', from: 'replaced' }, { label: '', from: 'added' }, { label: '', from: 'added' }]);
  });

  it('keeps a dated backup path\'s holders, threshold and date', async () => {
    const backed = await testVaultRecord(owners.slice(0, 2), 2, 0, { backup: { holders: [owners[3]], threshold: 1, afterSlot: 200_000_000 } });
    const terms = successorTerms(backed, plan(['keep', 'keep'], 1))!;
    expect(terms.backup).toMatchObject({ holderLabels: ['Backup 1'], threshold: 1 });
    expect(typeof terms.backup?.opensAtMs).toBe('number');
  });

  it('is nothing for a plan that breaks a rule', () => {
    expect(successorTerms(record, plan(['keep', 'keep', 'keep']))).toBeUndefined();
  });
});

describe('what carries over', () => {
  it('lists stake and vote delegation, the DRep, the recovery package and the rest, with what happens to each', () => {
    expect(carryOver(record)).toMatchInlineSnapshot(`
      [
        {
          "id": "funds",
          "key": "funds",
          "outcome": "moves",
        },
        {
          "id": "staking",
          "key": "staking",
          "outcome": "redo",
        },
        {
          "id": "vote",
          "key": "vote",
          "outcome": "redo",
        },
        {
          "id": "drep",
          "key": "drepIfAny",
          "outcome": "new",
        },
        {
          "id": "recovery",
          "key": "recovery",
          "outcome": "new",
        },
        {
          "id": "contacts",
          "key": "contacts",
          "outcome": "redo",
        },
        {
          "id": "look",
          "key": "look",
          "outcome": "copied",
        },
        {
          "id": "owners",
          "key": "owners",
          "outcome": "redo",
        },
        {
          "id": "firstSpend",
          "key": "firstSpend",
          "outcome": "redo",
        },
        {
          "id": "history",
          "key": "history",
          "outcome": "stays",
        },
      ]
    `);
  });

  it('names the vault\'s own DRep, contacts saved with its address and its look when there are some', () => {
    const withAll: VaultRecord = {
      ...record,
      drep: { keys: { [owners[0].credential]: 'ab'.repeat(32) }, announcements: {} },
      look: { preset: 'aurora' } as unknown as VaultRecord['look'],
    };
    const items = carryOver(withAll, { contactsNamingVault: 2 });
    expect(items.find(i => i.id === 'drep')?.key).toBe('drep');
    expect(items.find(i => i.id === 'contacts')).toEqual({ id: 'contacts', outcome: 'redo', key: 'contactsCount', params: { n: 2 } });
    expect(items.find(i => i.id === 'look')?.key).toBe('lookWithLook');
  });
});

describe('where it stands', () => {
  const change = { startedAt: 1, change: 'rkk.0.2', walletId: 9 };

  it('is nothing without a change, building before invitations, then k of N joined', () => {
    expect(ownerChangeStage({}, null, null)).toBeUndefined();
    expect(ownerChangeStage({ ownerChange: change }, null, null)).toEqual({ kind: 'building' });
    const withSetup = { ownerChange: { ...change, setupId: 'a'.repeat(32) } };
    expect(ownerChangeStage(withSetup, { state: 'open', accepted: 1, of: 2 }, null)).toEqual({ kind: 'waiting', accepted: 1, of: 2 });
    expect(ownerChangeStage(withSetup, { state: 'expired', accepted: 1, of: 2 }, null)).toEqual({ kind: 'ended' });
    expect(ownerChangeStage(withSetup, { state: 'cancelled', accepted: 0, of: 2 }, null)).toEqual({ kind: 'ended' });
  });

  it('is ready once the new vault is accepted here, lost when it is not held, and moving once the migration started', async () => {
    const successor = await testVaultRecord([owners[3], owners[1], owners[2]], 2, 0, { name: 'Family, new owners' });
    const saved = { ownerChange: { ...change, successorVaultId: successor.vaultId } };
    expect(ownerChangeStage(saved, null, successor)).toEqual({ kind: 'ready', successor });
    expect(ownerChangeStage(saved, null, null)).toEqual({ kind: 'lost' });
    expect(ownerChangeStage(saved, null, { ...successor, status: 'candidate' })).toEqual({ kind: 'lost' });
    const moving = { ...saved, closeOut: { destination: 'addr_test1x', startedAt: 2, toVaultId: successor.vaultId } };
    expect(ownerChangeStage(moving, null, successor)).toEqual({ kind: 'moving' });
  });

  it('can be left until the move into its new vault starts, and never touched the vault', () => {
    const moving = { ...change, successorVaultId: 'ab'.repeat(32) };
    expect(canAbandon({ ownerChange: change })).toBe(true);
    expect(canAbandon({ ownerChange: moving, closeOut: { destination: 'addr_test1x', startedAt: 2, toVaultId: 'ab'.repeat(32) } })).toBe(false);
    expect(canAbandon({})).toBe(false);
  });

  it('says a close-out to anywhere else supersedes the change, which can then be left', () => {
    const elsewhere = { ownerChange: change, closeOut: { destination: 'addr_test1x', startedAt: 2 } };
    expect(ownerChangeStage(elsewhere, null, null)).toEqual({ kind: 'superseded' });
    expect(canAbandon(elsewhere)).toBe(true);
  });
});
