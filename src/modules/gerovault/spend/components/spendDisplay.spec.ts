// Two things the spend sheet and the signers card show: a destination address as one string (its
// prefix and its last characters bold, never grouped, never shortened), and this wallet under the
// name it gave itself in the vault rather than "Owner 2".
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { recordFor } from '@/services/vaultProposals/__fixtures__/proposalHarness';
import { testRoom, type TestRoom } from '@/shared/gerovault/proposals/__fixtures__/room';
import { ownLabelOf } from '../display';
import { payeeAddress } from '../__fixtures__/testVault';
import { spendContextOf } from '../vaultSpendContext';
import { emptyCollection, signingProgress } from '../witnesses';
import ChunkedAddress from './ChunkedAddress.vue';
import SpendSignersCard from './SpendSignersCard.vue';

enableAutoUnmount(afterEach);

const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);
const global = { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t }) } };

describe('a destination address on the sheet', () => {
  it('reads as one string: the prefix through the 1 and the last six characters bold, nothing split', () => {
    const address = payeeAddress();
    expect(address.startsWith('addr_test1')).toBe(true);
    const wrapper = mount(ChunkedAddress, { props: { address }, global });
    const text = wrapper.get('[data-test="chunked-address"]');
    expect(text.text()).toBe(address);
    expect(text.attributes('aria-label')).toBe(address);
    expect(text.findAll('b').map(b => b.text())).toEqual(['addr_test1', address.slice(-6)]);
    expect(text.element.textContent).not.toContain(' ');
  });

  it('shows anything that is not bech32 whole and plain', () => {
    const wrapper = mount(ChunkedAddress, { props: { address: 'Ae2tdPwUPEZ' }, global });
    expect(wrapper.get('[data-test="chunked-address"]').text()).toBe('Ae2tdPwUPEZ');
    expect(wrapper.findAll('b')).toHaveLength(0);
  });
});

describe('this wallet in the signers card', () => {
  let room: TestRoom;
  beforeAll(async () => {
    room = await testRoom(2, 2);
  }, 60_000);

  it('takes its own name from its device binding in the stored manifest', async () => {
    expect(ownLabelOf(await recordFor(room, 1))).toBe('Device 2');
    expect(ownLabelOf(await recordFor(room, 1, null))).toBeUndefined();
    expect(ownLabelOf(null)).toBeUndefined();
  });

  it('shows that name with "(you)", and the numbered fallback only when there is none', async () => {
    const record = await recordFor(room, 1);
    // The record itself carries no label for this wallet, as a stored vault does.
    const bare = { ...record, participants: record.participants.map(p => (p.self ? { ...p, label: undefined } : p)) };
    const context = await spendContextOf(bare as typeof record);
    const progress = signingProgress(emptyCollection({ txId: 'ab'.repeat(32) }), context);
    const rows = (selfLabel?: string) => mount(SpendSignersCard, { props: { progress, ...(selfLabel !== undefined ? { selfLabel } : {}) }, global })
      .findAll('[data-test="signer-row"]').map(row => row.text());
    const own = context.owners.indexOf(context.self.credential);
    expect(rows('Mystic Crown')[own]).toContain('gerovault.spend.signers.you');
    expect(rows('Mystic Crown')[own]).toContain('Mystic Crown');
    expect(rows('Mystic Crown')[own]).not.toContain('Owner ');
    expect(rows()[own]).toContain('Owner ');
    // The other owner keeps the name the record holds for them.
    expect(rows('Mystic Crown')[1 - own]).toContain('Adam');
  });
});
