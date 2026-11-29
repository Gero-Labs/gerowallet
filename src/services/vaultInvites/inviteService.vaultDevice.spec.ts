// Vault invitations apart from alerts (PR 1778, the second preprod run): an inviter whose device
// had alerts off never published its invite key, so gero-sync refused every answer with 422
// invalid_field "wraps" and the cosigner saw "Something went wrong". The initiator now checks
// gero-sync holds its key before anything goes out, and the cosigner is told what happened.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FakeSync, FakeSyncError } from './__fixtures__/fakeSync';
import { RIGHT, codeOf, credentialOf, loadAccounts, makeDevice, type Device } from './__fixtures__/inviteHarness';

let clock = 1_790_000_000_000;
const now = () => clock;
let sync: FakeSync;

beforeAll(loadAccounts);
beforeEach(() => {
  clock = 1_790_000_000_000;
  sync = new FakeSync(now);
});

const device = (name: string, ids: number[], opts?: Parameters<typeof makeDevice>[4]) => makeDevice(sync, now, name, ids, opts);

async function startSetup(d: Device) {
  return (await d.service.startSetup({ walletId: 1, auth: RIGHT, name: 'Ops petty cash', owners: 2, threshold: 2 })).setup;
}

describe('the initiator device must be able to receive answers', () => {
  it('sends no setup and no invitation while gero-sync does not hold its key', async () => {
    const adam = device('adam', [1], { ensureDevice: async () => false });
    device('dana', [2]);
    const setup = await startSetup(adam);
    expect(await codeOf(adam.service.invite({ setupId: setup.setupId, n: 0, stakeCredential: credentialOf('Dana') }))).toBe('DEVICE_NOT_READY');
    expect(await codeOf(adam.service.link({ setupId: setup.setupId, kind: 'link' }))).toBe('DEVICE_NOT_READY');
    expect(sync.calls.filter(c => c.method !== 'GET')).toEqual([]);
  });

  it('asks once, then again only after a while', async () => {
    let asked = 0;
    const adam = device('adam', [1], { ensureDevice: async () => { asked++; return true; } });
    device('dana', [2]);
    const setup = await startSetup(adam);
    await adam.service.invite({ setupId: setup.setupId, n: 0, stakeCredential: credentialOf('Dana') });
    await adam.service.link({ setupId: setup.setupId, kind: 'link' });
    expect(asked).toBe(1);
    clock += 3 * 60_000;
    await adam.service.link({ setupId: setup.setupId, kind: 'qr' });
    expect(asked).toBe(2);
  });
});

describe('the cosigner whose answer gero-sync refuses for the inviter\'s key', () => {
  it('is told the inviter cannot receive answers yet, and can answer once they can', async () => {
    const adam = device('adam', [1]);
    const dana = device('dana', [2]);
    await dana.register();
    const setup = await startSetup(adam);
    await adam.service.invite({ setupId: setup.setupId, n: 0, stakeCredential: credentialOf('Dana') });
    const [invite] = (await dana.service.refreshInvites()).invites;

    sync.failNext = { path: /\/responses$/, error: new FakeSyncError(422, 'invalid_field', { field: 'wraps' }) as never };
    expect(await codeOf(dana.service.accept({ ref: invite.ref, walletId: 2, auth: RIGHT, label: 'Dana' }))).toBe('OWNER_UNREACHABLE');
    expect((await dana.service.refreshInvites()).invites.find(i => i.ref === invite.ref)?.state).toBe('open');

    expect((await dana.service.accept({ ref: invite.ref, walletId: 2, auth: RIGHT, label: 'Dana' })).state).toBe('accepted');
  });

  it('a decline refused the same way says the same', async () => {
    const adam = device('adam', [1]);
    const dana = device('dana', [2]);
    await dana.register();
    const setup = await startSetup(adam);
    await adam.service.invite({ setupId: setup.setupId, n: 0, stakeCredential: credentialOf('Dana') });
    const [invite] = (await dana.service.refreshInvites()).invites;
    sync.failNext = { path: /\/responses$/, error: new FakeSyncError(422, 'invalid_field', { field: 'wraps' }) as never };
    expect(await codeOf(dana.service.decline({ ref: invite.ref }))).toBe('OWNER_UNREACHABLE');
  });
});

describe('gero-sync refusing a setup from a device with no invite key (invite_key_missing)', () => {
  it('reads as DEVICE_NOT_READY, like the device check before it', async () => {
    const adam = device('adam', [1]);
    device('dana', [2]);
    const setup = await startSetup(adam);
    sync.failNext = { path: /\/vault-setups$/, error: new FakeSyncError(422, 'invite_key_missing') as never };
    expect(await codeOf(adam.service.invite({ setupId: setup.setupId, n: 0, stakeCredential: credentialOf('Dana') }))).toBe('DEVICE_NOT_READY');
  });
});
