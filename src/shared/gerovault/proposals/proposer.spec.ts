// The proposer role (GV-111, PROTOCOL 4.8): a device that prepares requests and holds no vault key.
// In the manifest it is admitted by the owner threshold and written only when there is one; a
// receiver takes its freeze, chunks and own cancel, and nothing that signs, rejects or submits; its
// freeze wraps to the owners and to itself; a lapsed or removed proposer is refused. Test keys only.
import { beforeAll, describe, expect, it } from 'vitest';
import { bytesToHex } from '../cbor';
import {
  checkManifestRevision,
  decodeManifest,
  deviceStanding,
  encodeManifest,
  keyWrapRecipients,
  lapsedAdmissions,
  newManifest,
  nextManifestRevision,
  nextRevisionRemovingDevice,
} from '../manifest';
import { VECTOR_REVISED_AT, removalBy, signedBinding } from '../__fixtures__/manifest';
import {
  announceFrameOf,
  cancelFrameOf,
  checkSender,
  newProposalFrames,
  openFreeze,
  rejectFrameOf,
  roomContext,
  signFrame,
  signFrameOf,
  submittedFrameOf,
  wrapRecipientsOf,
  type Frame,
  type ProposalHead,
} from './index';
import { fixedBytes, fixedRandom, testRoom, type RoomDevice, type TestRoom } from './__fixtures__/room';

const utf8 = (text: string) => new TextEncoder().encode(text);
const head: ProposalHead = { txId: '11'.repeat(32), bundleHash: '22'.repeat(32), expiresAt: 1_800_000_000, memo: 'Prepared by the bookkeeper' };

let plain: TestRoom;
let room: TestRoom;
let three: TestRoom;
beforeAll(async () => {
  plain = await testRoom(2, 2);
  room = await testRoom(2, 2, [], [{ n: 9 }]);
  three = await testRoom(3, 2, [], [{ n: 9, admitters: [1, 2] }]);
}, 60_000);

/** The frames of a new request by `from`, wrapped to `recipients`. */
function freezeOf(r: TestRoom, from: RoomDevice, recipients = wrapRecipientsOf(r.manifest, r.proposers.includes(from) ? bytesToHex(from.deviceId) : undefined)): Frame[] {
  const origin = r.origin(from, fixedBytes(`proposer spec ${bytesToHex(from.deviceId)}`, 16));
  return newProposalFrames({ origin, recipients, plaintext: utf8('{"vector":true}\n'), head, contentKey: fixedBytes('proposer content key'), random: fixedRandom('proposer frames') })
    .map(f => signFrame(f, from.sign));
}

async function refusal(p: Promise<unknown> | (() => unknown)): Promise<string> {
  try {
    await (typeof p === 'function' ? p() : p);
  } catch (e) {
    const c = e as { code?: string; detail?: string; message?: string };
    return c.detail ? `${String(c.code)}:${c.detail}` : String(c.code ?? c.message);
  }
  return 'accepted';
}

describe('a proposer in the manifest', () => {
  it('is written only when there is one, so a manifest without proposers keeps its bytes, hash and room', () => {
    expect(encodeManifest(plain.manifest)).not.toContain(bytesToHex(utf8('proposers')));
    const cbor = encodeManifest(room.manifest);
    expect(cbor).toContain(bytesToHex(utf8('proposers')));
    expect(cbor).toContain(bytesToHex(utf8('admissions')));
    const decoded = decodeManifest(cbor);
    expect(decoded.ok && decoded.manifest.roles.proposers?.[0].devices[0]).toMatchObject({ role: 'proposer', label: 'Proposer 9' });
    // The same vault with no proposer: the very same manifest as before the role existed.
    expect(encodeManifest(nextManifestRevision(room.manifest, { roles: { proposers: [] }, revisedAt: VECTOR_REVISED_AT + 1 }))).not.toContain(bytesToHex(utf8('proposers')));
  });

  it('holds no vault key and receives no key wrap for anyone else’s request', () => {
    const binding = room.proposers[0].binding;
    expect(binding).not.toHaveProperty('credential');
    expect(binding).not.toHaveProperty('vaultKeys');
    expect(binding).not.toHaveProperty('attestation');
    expect(keyWrapRecipients(room.manifest).map(b => b.deviceId)).not.toContain(binding.deviceId);
    expect(deviceStanding(room.manifest, binding.ed25519Pub)).toMatchObject({ status: 'bound' });
  });

  it('is admitted by the owner threshold, never by fewer owners', async () => {
    const lone = await signedBinding({ vaultId: plain.id, role: 'proposer', device: 9, admitters: [1] });
    const make = (proposers: { devices: (typeof lone)[] }[]) => () => newManifest({
      vault: plain.vault,
      network: 'preprod',
      owners: plain.people.map((p, i) => ({ vaultKeys: p.vaultKeys, devices: [plain.devices[i].binding] })),
      proposers,
      revisedAt: VECTOR_REVISED_AT,
    });
    expect(await refusal(make([{ devices: [lone] }]))).toBe('INVALID_MANIFEST');
    expect(String((() => { try { make([{ devices: [lone] }])(); } catch (e) { return (e as Error).message; } return ''; })())).toContain('owner threshold');
    // One device each: a person with two devices is two proposers.
    const a = await signedBinding({ vaultId: plain.id, role: 'proposer', device: 9 });
    const b = await signedBinding({ vaultId: plain.id, role: 'proposer', device: 10 });
    expect(await refusal(make([{ devices: [a, b] }]))).toBe('INVALID_MANIFEST');
    // An admission by a device that is not an owner's.
    const stranger = await signedBinding({ vaultId: plain.id, role: 'proposer', device: 9, admitters: [1, 7] });
    expect(await refusal(make([{ devices: [stranger] }]))).toBe('INVALID_MANIFEST');
    expect(await refusal(make([{ devices: [a] }]))).toBe('accepted');
  });

  it('is read with exact key sets, so a client that does not know a slot refuses the manifest whole', () => {
    // What a client written before the role does with `proposers` and `admissions`: an unknown key is refused.
    const cbor = encodeManifest(plain.manifest);
    const renamed = cbor.replace(bytesToHex(utf8('viewers')), bytesToHex(utf8('viewerz')));
    expect(decodeManifest(renamed)).toMatchObject({ ok: false, code: 'SCHEMA_INVALID' });
  });
});

describe('frames from a proposer device', () => {
  it('takes its freeze and chunks, and refuses a sign, reject, submitted or announce from it', async () => {
    const proposer = room.proposers[0];
    const [freeze, chunk] = freezeOf(room, proposer);
    expect(await refusal(checkSender(freeze, room.ctx))).toBe('accepted');
    expect(await refusal(checkSender(chunk, room.ctx))).toBe('accepted');
    const origin = room.origin(proposer, fixedBytes('proposer spec other', 16));
    const key = fixedBytes('k');
    expect(await refusal(checkSender(signFrame(cancelFrameOf(origin, fixedRandom('c')), proposer.sign), room.ctx))).toBe('accepted');
    for (const frame of [
      signFrameOf(origin, key, utf8('{}'), fixedRandom('s')),
      rejectFrameOf(origin, key, 'declined_by_owner', fixedRandom('r')),
      submittedFrameOf(origin, key, '11'.repeat(32), fixedRandom('u')),
      announceFrameOf(origin, utf8('x'), fixedRandom('a')),
    ]) {
      expect(await refusal(checkSender(signFrame(frame, proposer.sign), room.ctx)), frame.type).toBe('NOT_BOUND:proposer');
    }
  });

  it('wraps a proposer’s request to every owner device and to itself, and an owner’s to the owners only', () => {
    const proposer = room.proposers[0];
    const [freeze] = freezeOf(room, proposer);
    for (const owner of room.devices) expect(openFreeze(freeze as never, room.ctx, owner.own).head.memo).toBe(head.memo);
    expect(openFreeze(freeze as never, room.ctx, proposer.own).head.memo).toBe(head.memo);
    // Left out of its own wraps, or wrapping to the owners as an owner would: refused.
    const [short] = freezeOf(room, proposer, wrapRecipientsOf(room.manifest));
    expect(() => openFreeze(short as never, room.ctx, room.devices[0].own)).toThrow(/SUBSET_MISMATCH/);
    // An owner's request is not wrapped to the proposer: it cannot open it.
    const [ownerFreeze] = freezeOf(room, room.devices[0]);
    expect(() => openFreeze(ownerFreeze as never, room.ctx, proposer.own)).toThrow(/SUBSET_MISMATCH/);
    expect(() => openFreeze(ownerFreeze as never, room.ctx, room.devices[1].own)).not.toThrow();
  });

  it('refuses a proposer whose admission lapsed (an admitting owner device removed) or who was removed', async () => {
    const proposer = three.proposers[0];
    const [freeze] = freezeOf(three, proposer);
    expect(await refusal(checkSender(freeze, three.ctx))).toBe('accepted');
    // Owner 2's only admitting device goes: one owner is left of the two the vault needs.
    const revised = nextRevisionRemovingDevice(three.manifest, { deviceId: three.devices[1].binding.deviceId, removal: removalBy(three.people[1], three.id, three.devices[1].binding), revisedAt: VECTOR_REVISED_AT + 60 });
    expect(lapsedAdmissions(revised)).toEqual([proposer.binding.deviceId]);
    expect(deviceStanding(revised, proposer.binding.ed25519Pub)).toMatchObject({ status: 'lapsed' });
    const ctx = roomContext(revised);
    const [later] = freezeOf({ ...three, ctx, manifest: revised, origin: (d, id) => ({ network: ctx.network, vaultId: ctx.vaultId, manifestHash: ctx.manifestHash, proposalId: id, from: d.deviceId }) }, proposer);
    expect(await refusal(checkSender(later, ctx))).toBe('NOT_BOUND:lapsed');
    // Removed by the owners: unknown from then on.
    const removed = nextManifestRevision(three.manifest, { roles: { proposers: [] }, revisedAt: VECTOR_REVISED_AT + 60 });
    const removedCtx = roomContext(removed);
    const [after] = freezeOf({ ...three, ctx: removedCtx, manifest: removed, origin: (d, id) => ({ network: removedCtx.network, vaultId: removedCtx.vaultId, manifestHash: removedCtx.manifestHash, proposalId: id, from: d.deviceId }) }, proposer, wrapRecipientsOf(removed));
    expect(await refusal(checkSender(after, removedCtx))).toBe('NOT_BOUND:unknown');
  });
});

describe('a proposer across revisions', () => {
  it('is admitted again after a lapse by bound owner devices only, never by a removed one', async () => {
    const proposer = three.proposers[0];
    // Owner 2's admitting device goes: the proposer lapses (one owner of the two the vault needs).
    const lapsed = nextRevisionRemovingDevice(three.manifest, { deviceId: three.devices[1].binding.deviceId, removal: removalBy(three.people[1], three.id, three.devices[1].binding), revisedAt: VECTOR_REVISED_AT + 60 });
    expect(lapsedAdmissions(lapsed)).toEqual([proposer.binding.deviceId]);
    const withAdmissions = (admitters: number[]) => signedBinding({ vaultId: three.id, role: 'proposer', device: 9, label: 'Proposer 9', admitters, x25519Pub: proposer.binding.x25519Pub });
    const revise = async (admitters: number[]) => nextManifestRevision(lapsed, { roles: { proposers: [{ devices: [await withAdmissions(admitters)] }] }, revisedAt: VECTOR_REVISED_AT + 120 });
    // Admitted again by owners 1 and 3, both bound: accepted, and it stands again.
    const readmitted = await revise([1, 3]);
    expect(checkManifestRevision(lapsed, readmitted)).toEqual({ ok: true });
    expect(deviceStanding(readmitted, proposer.binding.ed25519Pub)).toMatchObject({ status: 'bound' });
    // Admitted anew with the removed device among the admitters: refused (`nextManifestRevision` checks the revision).
    await expect(revise([1, 2, 3])).rejects.toThrow('ADMITTED_BY_REMOVED_DEVICE');
    // While it still stands, its admissions are carried forward as they are: changing them is refused.
    const changed = await withAdmissions([1, 3]);
    expect(() => nextManifestRevision(three.manifest, { roles: { proposers: [{ devices: [changed] }] }, revisedAt: VECTOR_REVISED_AT + 60 })).toThrow('AUTHORISATION_CHANGED');
  });
});
