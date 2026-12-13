// Where the invitations stand, under the cosigner cards: a live "waiting" line with Check now, and
// once everyone has joined, the next step right there instead of only in the footer.
import { describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createVuetify } from 'vuetify';
import InviteSetupStatus from './InviteSetupStatus.vue';

const vuetify = createVuetify();

function render(props: Partial<InstanceType<typeof InviteSetupStatus>['$props']> = {}) {
  return mount(InviteSetupStatus, {
    props: { slots: [{ status: 'waiting' }], ready: false, building: false, rateLimited: false, refresh: vi.fn(async () => undefined), ...props },
    global: { plugins: [vuetify], mocks: { $t: (key: string) => key } },
  });
}

const byTest = (wrapper: ReturnType<typeof render>, id: string) => wrapper.find(`[data-test="${id}"]`);

describe('the invitation status under the cosigner cards', () => {
  it('says it is waiting while an invitation is unanswered, and checks now on request', async () => {
    const refresh = vi.fn(async () => undefined);
    const wrapper = render({ refresh });
    expect(byTest(wrapper, 'create-waiting').text()).toContain('gerovault.invite.setup.waiting');
    await byTest(wrapper, 'create-check-now').trigger('click');
    await flushPromises();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('waits for gero-sync when it asked to', () => {
    expect(byTest(render({ rateLimited: true }), 'create-check-now').attributes('disabled')).toBeDefined();
  });

  it('offers the next step once everyone has joined', async () => {
    const wrapper = render({ slots: [{ status: 'accepted' }], ready: true });
    expect(byTest(wrapper, 'create-waiting').exists()).toBe(false);
    expect(byTest(wrapper, 'create-everyone-joined').text()).toContain('gerovault.invite.setup.everyoneJoined');
    await byTest(wrapper, 'create-everyone-joined-continue').trigger('click');
    expect(wrapper.emitted('continue')).toHaveLength(1);
  });

  it('shows nothing when no invitation is out', () => {
    const wrapper = render({ slots: [{ status: 'empty' }, { status: 'revoked' }] });
    expect(wrapper.html()).not.toContain('data-test');
  });
});
