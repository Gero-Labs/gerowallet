// Keyless devices in the vault room (GV-153 #1928): a viewer follows requests without reading
// them (decision (i): who made each request and which owners acted, and when, never what it pays,
// to whom, its memo or its reference), and a proposer whose wallet holds only a keyless record
// prepares requests. Neither signs or speaks for an owner. Test keys only.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ready } from '@cardano-sdk/crypto';
import type { Cardano } from '@cardano-sdk/core';
import { parseUnsignedBundle, signingFileText } from '@/modules/gerovault/spend/bundle';
import { reviewBundle } from '@/modules/gerovault/spend/review';
import { spendContextOf } from '@/modules/gerovault/spend/vaultSpendContext';
import { payeeAddress } from '@/modules/gerovault/spend/__fixtures__/testVault';
import { nextRevisionRemovingDevice, verificationDigest } from '@/shared/gerovault';
import { VECTOR_REVISED_AT, removalBy } from '@/shared/gerovault/__fixtures__/manifest';
import { cancelFrameOf, encodeFrame, envelopeKeyOfFirstManifest, newProposalFrames, roomOfFirstManifest, sealEnvelope, signFrame, wrapRecipientsOf, type FrameOrigin } from '@/shared/gerovault/proposals';
import { toBase64Url } from '@/shared/gerovault/invite/codec';
import { fixedBytes, fixedRandom, testRoom, type RoomDevice, type TestRoom } from '@/shared/gerovault/proposals/__fixtures__/room';
import { FakeRooms } from './__fixtures__/fakeRooms';
import { RIGHT, TIP, TIP_MS, keylessRecordFor, makeDevice, makeKeylessDevice, recordFor, testSpend, witnessBy, type HarnessDevice, type KeylessHarnessDevice, type TestSpend } from './__fixtures__/proposalHarness';
import { memoryInviteKv } from '@/services/vaultInvites/inviteRecords';
import { actsAsScriptDRep } from '@/modules/gerovault/spend/stakeWitness';
import { MAX_SEALED_PER_PROPOSER, MAX_SEALED_PER_VAULT, ROOM_PREFIX, SEALED_GONE_PREFIX, SEALED_PREFIX, createProposalRecords, type StoredSealed } from './proposalRecords';
import { PROPOSAL_RETENTION_MS, ProposalServiceError } from './proposalService';

let clock = TIP_MS + 60_000;
const now = () => clock;
let rooms: FakeRooms;
// Two owners, 2 of 2; proposer device 9 admitted by both owner devices; viewer device 8 admitted by device 1.
let room: TestRoom;
let spend: TestSpend;

beforeAll(async () => {
  await ready();
  room = await testRoom(2, 2, [], [{ n: 9 }], [{ n: 8, admitter: 1 }]);
  spend = await testSpend(room);
}, 120_000);

beforeEach(() => {
  clock = TIP_MS + 60_000;
  rooms = new FakeRooms(now);
});

const ids = (d: HarnessDevice) => ({ walletId: d.walletId, vaultId: room.id });
const roomId = () => roomOfFirstManifest(room.manifest).roomId;

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (error) {
    if (error instanceof ProposalServiceError) return error.details?.['reason'] ? `${error.code}:${String(error.details['reason'])}` : error.code;
    throw error;
  }
  return 'resolved';
}

async function setup(): Promise<{ adam: HarnessDevice; dana: HarnessDevice; viewer: KeylessHarnessDevice; bookkeeper: KeylessHarnessDevice }> {
  const [adam, dana] = await Promise.all(room.people.map((_, i) => makeDevice(rooms, now, room, i, room.devices[i])));
  const viewer = await makeKeylessDevice(rooms, now, room, 'viewer', room.viewers[0]);
  const bookkeeper = await makeKeylessDevice(rooms, now, room, 'proposer', room.proposers[0]);
  return { adam, dana, viewer, bookkeeper };
}

async function signIn(d: HarnessDevice, proposalId: string): Promise<void> {
  const shown = await d.service.get({ ...ids(d), proposalId });
  await d.service.sign({ ...ids(d), proposalId, txId: shown.txId, password: RIGHT });
}

/** A frame `device` signs and seals as another client would post it. */
function posted(device: RoomDevice, proposalId: string, make: (origin: FrameOrigin) => Parameters<typeof signFrame>[0]) {
  const ctx = room.ctx;
  const origin: FrameOrigin = { network: ctx.network, vaultId: ctx.vaultId, manifestHash: ctx.manifestHash, proposalId: Uint8Array.from(Buffer.from(proposalId, 'hex')), from: device.deviceId };
  const signed = signFrame(make(origin), device.sign);
  const sealed = sealEnvelope(encodeFrame(signed), envelopeKeyOfFirstManifest(room.manifest), roomId(), crypto.getRandomValues(new Uint8Array(24)));
  return { kind: signed.type, proposalId, frame: toBase64Url(sealed) };
}

/** A freeze by `device` under `proposalId`, wrapped to `recipients` (the manifest's own by default), sealed for the room. */
function freezeItem(device: RoomDevice, proposalId: string, label: string, recipients = wrapRecipientsOf(room.manifest, room.proposers.includes(device) ? device.binding.deviceId : undefined)) {
  const origin: FrameOrigin = { network: room.ctx.network, vaultId: room.ctx.vaultId, manifestHash: room.ctx.manifestHash, proposalId: Uint8Array.from(Buffer.from(proposalId, 'hex')), from: device.deviceId };
  const [freeze] = newProposalFrames({
    origin,
    recipients,
    plaintext: new TextEncoder().encode('{"vector":true}\n'),
    head: { txId: '11'.repeat(32), bundleHash: '22'.repeat(32), expiresAt: 1_900_000_000, memo: label },
    contentKey: fixedBytes(`freeze ${label}`),
    random: fixedRandom(`freeze ${label}`),
  });
  const sealed = sealEnvelope(encodeFrame(signFrame(freeze, device.sign)), envelopeKeyOfFirstManifest(room.manifest), roomId(), crypto.getRandomValues(new Uint8Array(24)));
  return { kind: 'freeze', proposalId, frame: toBase64Url(sealed) };
}

const pid = (n: number) => n.toString(16).padStart(32, '0');

describe('a viewer device (GV-153)', () => {
  it('joins the room and sees who made each request and which owners acted, never its contents', async () => {
    const { adam, dana, viewer } = await setup();
    const made = await adam.service.propose({ ...ids(adam), bundle: JSON.parse(spend.text) as unknown, memo: 'Supplier invoice, November', reference: 'INV-2026-042', witnessFile: signingFileText(witnessBy(room, 0, spend.bundle)) });

    const first = await viewer.service.sync(ids(viewer));
    expect(first.room).toMatchObject({ available: true, viewerDevice: true, canPost: false });
    expect(first.room).not.toHaveProperty('deviceCredential');
    expect(first.proposals).toEqual([]);
    expect(first.records).toEqual([]);
    expect(first.sealed).toHaveLength(1);
    expect(first.sealed?.[0]).toMatchObject({
      vaultId: room.id,
      proposalId: made.proposalId,
      state: 'collecting',
      proposer: room.people[0].credential,
      signed: [{ credential: room.people[0].credential }],
      rejected: [],
      threshold: 2,
    });

    await dana.service.sync(ids(dana));
    await signIn(dana, made.proposalId);
    expect((await viewer.service.sync(ids(viewer))).sealed?.[0]).toMatchObject({ state: 'ready', signed: [{ credential: room.people[0].credential }, { credential: room.people[1].credential }] });
    await adam.service.sync(ids(adam));
    await adam.service.markSubmitted({ ...ids(adam), proposalId: made.proposalId });
    const sent = (await viewer.service.sync(ids(viewer))).sealed?.[0];
    expect(sent?.state).toBe('sent');
    expect(sent?.sentAt).toBe(clock);

    // Nothing it was answered, and nothing it keeps, holds the request's contents.
    const everything = JSON.stringify([first, sent, [...viewer.kv.map.entries()]]);
    for (const secret of ['Supplier invoice', 'INV-2026-042', spend.bundle.txId, spend.bundle.bodyCbor]) expect(everything).not.toContain(secret);
    expect(viewer.signs).toBe(0);
  });

  it('names a proposer device’s request by its label, and its withdrawal', async () => {
    const { viewer, bookkeeper } = await setup();
    const made = await bookkeeper.service.propose({ ...ids(bookkeeper), bundle: JSON.parse(spend.text) as unknown, memo: 'Invoice 42' });
    const row = (await viewer.service.sync(ids(viewer))).sealed?.[0];
    expect(row).toMatchObject({ proposalId: made.proposalId, state: 'collecting', signed: [], preparedBy: { deviceId: room.proposers[0].binding.deviceId, label: 'Proposer 9', standing: 'bound' } });
    expect(row).not.toHaveProperty('proposer');
    await bookkeeper.service.cancel({ ...ids(bookkeeper), proposalId: made.proposalId });
    expect((await viewer.service.sync(ids(viewer))).sealed?.[0]).toMatchObject({ state: 'cancelled', cancelledAt: clock });
  });

  it('takes a cancel only from whoever made the request', async () => {
    const { adam, viewer } = await setup();
    const made = await adam.service.propose({ ...ids(adam), bundle: JSON.parse(spend.text) as unknown, memo: '' });
    await viewer.service.sync(ids(viewer));
    // Dana's device did not make it: its cancel changes nothing here.
    rooms.inject(roomId(), posted(room.devices[1], made.proposalId, origin => cancelFrameOf(origin, fixedRandom('dana cancels'))));
    expect((await viewer.service.sync(ids(viewer))).sealed?.[0].state).toBe('collecting');
    expect(viewer.logs.some(l => l.includes('NOT_BOUND') && l.includes('not_proposer'))).toBe(true);
  });

  it('shows no request whose wraps are not the manifest’s, and keeps no act before its freeze', async () => {
    const { viewer } = await setup();
    await viewer.service.sync(ids(viewer));
    const proposalId = 'a1'.repeat(16);
    // A freeze wrapped to one owner only: every owner's device refuses it, so the viewer shows nothing.
    const origin = (device: RoomDevice): FrameOrigin => ({ network: room.ctx.network, vaultId: room.ctx.vaultId, manifestHash: room.ctx.manifestHash, proposalId: Uint8Array.from(Buffer.from(proposalId, 'hex')), from: device.deviceId });
    const [freeze] = newProposalFrames({
      origin: origin(room.devices[0]),
      recipients: wrapRecipientsOf(room.manifest).slice(0, 1),
      plaintext: new TextEncoder().encode('{"vector":true}\n'),
      head: { txId: '11'.repeat(32), bundleHash: '22'.repeat(32), expiresAt: 1_900_000_000, memo: 'x' },
      contentKey: fixedBytes('narrow wraps'),
      random: fixedRandom('narrow wraps'),
    });
    const signed = signFrame(freeze, room.devices[0].sign);
    rooms.inject(roomId(), { kind: 'freeze', proposalId, frame: toBase64Url(sealEnvelope(encodeFrame(signed), envelopeKeyOfFirstManifest(room.manifest), roomId(), crypto.getRandomValues(new Uint8Array(24)))) });
    // A cancel for an id the viewer never saw frozen.
    rooms.inject(roomId(), posted(room.devices[1], 'b2'.repeat(16), o => cancelFrameOf(o, fixedRandom('orphan cancel'))));
    const listing = await viewer.service.sync(ids(viewer));
    expect(listing.sealed).toEqual([]);
    expect(viewer.logs.some(l => l.includes('SUBSET_MISMATCH'))).toBe(true);
  });

  it('proposes, signs, rejects, cancels, submits, notes and announces nothing', async () => {
    const { adam, viewer } = await setup();
    const made = await adam.service.propose({ ...ids(adam), bundle: JSON.parse(spend.text) as unknown, memo: '' });
    await viewer.service.sync(ids(viewer));
    const base = { ...ids(viewer), proposalId: made.proposalId };
    expect(await code(viewer.service.propose({ ...ids(viewer), bundle: JSON.parse(spend.text) as unknown, memo: '' }))).toBe('VIEWER_DEVICE');
    expect(await code(viewer.service.sign({ ...base, txId: spend.bundle.txId, password: RIGHT }))).toBe('VIEWER_DEVICE');
    expect(await code(viewer.service.reject({ ...base, reason: 'declined_by_owner' }))).toBe('VIEWER_DEVICE');
    expect(await code(viewer.service.cancel(base))).toBe('VIEWER_DEVICE');
    expect(await code(viewer.service.markSubmitted(base))).toBe('VIEWER_DEVICE');
    expect(await code(viewer.service.addWitness({ ...base, witnessFile: signingFileText(witnessBy(room, 0, spend.bundle)) }))).toBe('VIEWER_DEVICE');
    expect(await code(viewer.service.addNote({ ...ids(viewer), txId: spend.bundle.txId, text: 'hello' }))).toBe('VIEWER_DEVICE');
    expect(await code(viewer.service.announceDRepKey(ids(viewer)))).toBe('VIEWER_DEVICE');
    expect(await code(viewer.service.get(base))).toBe('NOT_FOUND');
    expect(rooms.rooms.get(roomId())?.items.map(i => i.kind)).toEqual(['freeze', 'chunk']);
  });

  it('holds none of the owners’ address book (GV-33), and neither keyless device writes to it', async () => {
    const { adam, viewer, bookkeeper } = await setup();
    await adam.service.setAddressBookEntry({ ...ids(adam), address: payeeAddress(), label: 'Acme' });
    expect(rooms.rooms.get(roomId())?.items.map(i => i.kind)).toEqual(['announce']);
    // A viewer sees who acted on a request, never an address the owners named (decision (i)).
    expect(await viewer.service.addressBook({ ...ids(viewer), sync: true })).toMatchObject({ canEdit: false, entries: [] });
    expect(await code(viewer.service.setAddressBookEntry({ ...ids(viewer), address: payeeAddress(), label: 'Mine' }))).toBe('VIEWER_DEVICE');
    expect(await code(viewer.service.removeAddressBookEntry({ ...ids(viewer), address: payeeAddress() }))).toBe('VIEWER_DEVICE');
    expect(await code(bookkeeper.service.setAddressBookEntry({ ...ids(bookkeeper), address: payeeAddress(), label: 'Mine' }))).toBe('PROPOSER_DEVICE');
    expect(rooms.rooms.get(roomId())?.items.map(i => i.kind)).toEqual(['announce']);
  });

  it('is paged quietly, with the fixed line', async () => {
    const { adam, viewer } = await setup();
    await viewer.service.sync(ids(viewer));
    await adam.service.propose({ ...ids(adam), bundle: JSON.parse(spend.text) as unknown, memo: 'Secret memo' });
    const lookup = await viewer.service.forPush(roomId(), 1);
    expect(lookup).toEqual({ muted: true, kind: 'proposed', vaultId: room.id, proposalId: '', vault: 'Ops treasury', who: '', needsMe: false });
  });

  it('drops a request 45 days after it last changed, and everything when it leaves', async () => {
    const { adam, viewer } = await setup();
    await adam.service.propose({ ...ids(adam), bundle: JSON.parse(spend.text) as unknown, memo: '' });
    await viewer.service.sync(ids(viewer));
    const keys = () => [...viewer.kv.map.keys()].filter(k => k.startsWith(SEALED_PREFIX));
    expect(keys()).toHaveLength(1);
    clock += PROPOSAL_RETENTION_MS + 1;
    await viewer.service.syncAll();
    expect(keys()).toHaveLength(0);

    clock = TIP_MS + 120_000;
    await adam.service.propose({ ...ids(adam), bundle: JSON.parse(spend.text) as unknown, memo: 'again' });
    await viewer.service.sync(ids(viewer));
    expect(keys()).toHaveLength(1);
    const left = await viewer.service.leave(ids(viewer));
    expect(left).toEqual({ cancelled: 0, left: true });
    expect(viewer.keyless.has(room.id)).toBe(false);
    expect(keys()).toHaveLength(0);
    expect((await viewer.service.list(ids(viewer))).room).toMatchObject({ available: false, reason: 'no_vault' });
  });

  it('marks two different requests under one id a conflict', async () => {
    const { adam, viewer } = await setup();
    const made = await adam.service.propose({ ...ids(adam), bundle: JSON.parse(spend.text) as unknown, memo: '' });
    await viewer.service.sync(ids(viewer));
    // Dana's device freezes another request under the same id (gero-sync takes one per id; a relay need not).
    const other = newProposalFrames({
      origin: { network: room.ctx.network, vaultId: room.ctx.vaultId, manifestHash: room.ctx.manifestHash, proposalId: Uint8Array.from(Buffer.from(made.proposalId, 'hex')), from: room.devices[1].deviceId },
      recipients: wrapRecipientsOf(room.manifest),
      plaintext: new TextEncoder().encode('{"vector":true}\n'),
      head: { txId: '33'.repeat(32), bundleHash: '44'.repeat(32), expiresAt: 1_900_000_000, memo: '' },
      contentKey: fixedBytes('second freeze'),
      random: fixedRandom('second freeze'),
    })[0];
    const sealed = sealEnvelope(encodeFrame(signFrame(other, room.devices[1].sign)), envelopeKeyOfFirstManifest(room.manifest), roomId(), crypto.getRandomValues(new Uint8Array(24)));
    rooms.inject(roomId(), { kind: 'freeze', proposalId: made.proposalId, frame: toBase64Url(sealed) });
    expect((await viewer.service.sync(ids(viewer))).sealed?.[0].state).toBe('conflict');
    const stored = viewer.kv.map.get(`${SEALED_PREFIX}${room.id}:${made.proposalId}`) as StoredSealed;
    expect(stored.conflict).toBe(true);
  });
});

describe('a viewer device, against a relay and a proposer that misbehave (GV-153 review)', () => {
  it('takes a page in room order: an act served before its request\u2019s freeze still counts', async () => {
    const { adam, dana, viewer } = await setup();
    await viewer.service.sync(ids(viewer));
    const made = await adam.service.propose({ ...ids(adam), bundle: JSON.parse(spend.text) as unknown, memo: '' });
    await dana.service.sync(ids(dana));
    await dana.service.reject({ ...ids(dana), proposalId: made.proposalId, reason: 'policy_violation' });
    rooms.serveHook = (device, items) => (device === viewer.name ? [...items].reverse() : items);
    const row = (await viewer.service.sync(ids(viewer))).sealed?.[0];
    expect(row).toMatchObject({ proposalId: made.proposalId, rejected: [{ credential: room.people[1].credential }] });
  });

  it('takes a freeze once, and lets no proposer device make someone else\u2019s request a conflict', async () => {
    const { adam, viewer } = await setup();
    await viewer.service.sync(ids(viewer));
    const made = await adam.service.propose({ ...ids(adam), bundle: JSON.parse(spend.text) as unknown, memo: '' });
    await viewer.service.sync(ids(viewer));
    const first = rooms.rooms.get(roomId())?.items.find(i => i.kind === 'freeze');
    rooms.inject(roomId(), { kind: 'freeze', proposalId: made.proposalId, frame: first?.frame as string });
    rooms.inject(roomId(), freezeItem(room.proposers[0], made.proposalId, 'hijack'));
    const row = (await viewer.service.sync(ids(viewer))).sealed?.[0];
    expect(row?.state).toBe('collecting');
    expect(viewer.logs.some(l => l.includes('proposer_conflict'))).toBe(true);
  });

  it('keeps a request whose first freeze was invalid hidden, and a second freeze under its id a conflict, as owners do', async () => {
    const { viewer } = await setup();
    await viewer.service.sync(ids(viewer));
    const id = pid(7);
    rooms.inject(roomId(), freezeItem(room.devices[0], id, 'narrow', wrapRecipientsOf(room.manifest).slice(0, 1)));
    expect((await viewer.service.sync(ids(viewer))).sealed).toEqual([]);
    rooms.inject(roomId(), freezeItem(room.devices[1], id, 'second'));
    expect((await viewer.service.sync(ids(viewer))).sealed?.map(r => r.state)).toEqual(['conflict']);
  });

  it('shows a proposer device\u2019s oldest five open requests, keeps at most fifty, and shows the next when one closes', async () => {
    const { viewer } = await setup();
    await viewer.service.sync(ids(viewer));
    for (let n = 1; n <= MAX_SEALED_PER_PROPOSER + 2; n++) rooms.inject(roomId(), freezeItem(room.proposers[0], pid(n), `flood ${n}`));
    const listing = await viewer.service.sync(ids(viewer));
    expect(listing.sealed?.map(r => r.proposalId).sort()).toEqual([1, 2, 3, 4, 5].map(pid));
    expect([...viewer.kv.map.keys()].filter(k => k.startsWith(SEALED_PREFIX))).toHaveLength(MAX_SEALED_PER_PROPOSER);
    expect(viewer.logs.some(l => l.includes('proposer_limit'))).toBe(true);
    rooms.inject(roomId(), posted(room.proposers[0], pid(1), o => cancelFrameOf(o, fixedRandom('proposer withdraws'))));
    const after = await viewer.service.sync(ids(viewer));
    expect(after.sealed?.filter(r => r.state === 'collecting').map(r => r.proposalId).sort()).toEqual([2, 3, 4, 5, 6].map(pid));
  });

  it('evicts a proposer device\u2019s rows before the owners\u2019, and never brings back a request it let go', async () => {
    const kv = memoryInviteKv();
    const records = createProposalRecords(kv);
    const row = (n: number, role: 'owner' | 'proposer', updatedAt: number): StoredSealed => ({
      vaultId: room.id, proposalId: pid(n), seq: n, from: 'aa'.repeat(16), freezeNonce: 'bb'.repeat(24), credential: role === 'owner' ? room.people[0].credential : '', role, signed: [], rejected: [], firstSeenAt: updatedAt, updatedAt,
    });
    await records.setSealed(row(1, 'proposer', 10_000));
    for (let n = 2; n <= MAX_SEALED_PER_VAULT; n++) await records.setSealed(row(n, 'owner', n));
    await records.setSealed(row(MAX_SEALED_PER_VAULT + 1, 'owner', 20_000));
    const kept = (await records.sealedAll(room.id)).map(r => r.proposalId);
    expect(kept).toHaveLength(MAX_SEALED_PER_VAULT);
    expect(kept).not.toContain(pid(1));
    expect(kept).toContain(pid(2));
    expect(await records.sealedGone(room.id)).toEqual([pid(1)]);
  });

  it('does not bring back a pruned request when the room is read again from the start', async () => {
    const { adam, viewer } = await setup();
    await viewer.service.sync(ids(viewer));
    const made = await adam.service.propose({ ...ids(adam), bundle: JSON.parse(spend.text) as unknown, memo: '' });
    await viewer.service.sync(ids(viewer));
    clock += PROPOSAL_RETENTION_MS + 1;
    await viewer.service.syncAll();
    expect((await viewer.service.list(ids(viewer))).sealed).toEqual([]);
    expect(viewer.kv.map.get(`${SEALED_GONE_PREFIX}${room.id}`)).toEqual([made.proposalId]);
    // The cursor starts again (a room made anew, a relay that forgot): the old freeze is read once more.
    const stored = viewer.kv.map.get(`${ROOM_PREFIX}${room.id}`) as { cursor: number };
    viewer.kv.map.set(`${ROOM_PREFIX}${room.id}`, { ...stored, cursor: 0 });
    expect((await viewer.service.sync(ids(viewer))).sealed).toEqual([]);
  });
});

describe('which keyless records have a room (GV-153)', () => {
  it('waits until the verification number was compared, for this very manifest', async () => {
    const unverified = await makeKeylessDevice(rooms, now, room, 'viewer', room.viewers[0], { verified: false });
    expect((await unverified.service.list(ids(unverified))).room).toEqual({ available: false, reason: 'not_verified' });
    const wrongDigest = { ...keylessRecordFor(room, 'viewer', room.viewers[0]), verified: { at: 1, digest: 'ab'.repeat(32) } };
    const other = await makeKeylessDevice(rooms, now, room, 'viewer', room.viewers[0], { record: wrongDigest });
    expect((await other.service.list(ids(other))).room).toEqual({ available: false, reason: 'not_verified' });
    expect(rooms.calls).toEqual([]);
  });

  it('needs the manifest to bind this very device in the record’s role, standing', async () => {
    // The viewer's device with a record that says proposer, and the proposer's device with a record naming the viewer's id.
    const asProposer = await makeKeylessDevice(rooms, now, room, 'viewer', room.viewers[0], { record: { ...keylessRecordFor(room, 'proposer', room.viewers[0]) } });
    expect((await asProposer.service.list(ids(asProposer))).room).toMatchObject({ available: false, reason: 'device_not_bound' });
    const otherId = await makeKeylessDevice(rooms, now, room, 'proposer', room.proposers[0], { record: { ...keylessRecordFor(room, 'proposer', room.proposers[0]), deviceId: room.viewers[0].binding.deviceId } });
    expect((await otherId.service.list(ids(otherId))).room).toMatchObject({ available: false, reason: 'device_not_bound' });

    // Owner 1's device removed: the viewer it admitted lapses, and its record finds no room.
    const removed = nextRevisionRemovingDevice(room.manifest, { deviceId: room.devices[0].binding.deviceId, removal: removalBy(room.people[0], room.id, room.devices[0].binding), revisedAt: VECTOR_REVISED_AT + 60 });
    const lapsed = await makeKeylessDevice(rooms, now, room, 'viewer', room.viewers[0], { record: keylessRecordFor(room, 'viewer', room.viewers[0], { manifest: removed }) });
    expect(verificationDigest(removed)).toBe(verificationDigest(room.manifest));
    expect((await lapsed.service.list(ids(lapsed))).room).toEqual({ available: false, reason: 'device_not_bound' });
  });
});

describe('a keyed and a keyless record of one vault (GV-153)', () => {
  it('reads the keyed record first: a viewer device under it has no room', async () => {
    const viewer = await makeKeylessDevice(rooms, now, room, 'viewer', room.viewers[0], { deps: {} });
    const keyed = await recordFor(room, 0);
    const both = await makeKeylessDevice(rooms, now, room, 'viewer', room.viewers[0], {
      deps: {
        vaults: {
          walletIds: async () => [viewer.walletId],
          list: async () => [keyed],
          get: async () => keyed,
          update: async () => undefined,
          remove: async () => undefined,
          keyless: { list: async () => [...viewer.keyless.values()], get: async (_w, id) => viewer.keyless.get(id), remove: async () => true },
        },
        manifestVerified: async () => true,
      },
    });
    expect((await both.service.list(ids(both))).room).toEqual({ available: false, reason: 'device_not_bound' });
  });
});

describe('a proposer device with a keyless record (GV-153)', () => {
  it('prepares a request the owners sign, and holds no signing path', async () => {
    const { adam, dana, bookkeeper } = await setup();
    expect((await bookkeeper.service.list(ids(bookkeeper))).room).toMatchObject({ available: true, proposerDevice: true, canPost: false });
    const made = await bookkeeper.service.propose({ ...ids(bookkeeper), bundle: JSON.parse(spend.text) as unknown, memo: 'Invoice 42' });
    expect(made).toMatchObject({ status: 'open', signed: [], preparedBy: { label: 'Proposer 9', standing: 'bound' } });
    expect(await code(bookkeeper.service.sign({ ...ids(bookkeeper), proposalId: made.proposalId, txId: made.txId, password: RIGHT }))).toBe('PROPOSER_DEVICE');
    expect(await code(bookkeeper.service.addNote({ ...ids(bookkeeper), txId: spend.bundle.txId, text: 'x' }))).toBe('PROPOSER_DEVICE');
    // A plain payment is no DRep act; a DRep act is refused before anything is sent (keyless proposers know no DRep keys).
    expect(actsAsScriptDRep(spend.bundle.bodyCbor)).toBe(false);

    await dana.service.sync(ids(dana));
    await signIn(dana, made.proposalId);
    await adam.service.sync(ids(adam));
    await signIn(adam, made.proposalId);
    // The proposer device reads the owners' witnesses of its own request against the manifest's keys.
    const followed = (await bookkeeper.service.sync(ids(bookkeeper))).proposals[0];
    expect([...followed.signed].sort()).toEqual(room.people.map(p => p.credential).sort());
    expect(bookkeeper.signs).toBe(0);
  });

  it('prepares a request that pays a token and an NFT, and each owner reviews exactly those (GV-156)', async () => {
    const TOKEN = `${'cc'.repeat(28)}534e454b` as Cardano.AssetId;
    const NFT = `${'dd'.repeat(28)}4b6579` as Cardano.AssetId;
    const tokens = await testSpend(room, { seed: 3, held: new Map([[TOKEN, 1_000n], [NFT, 1n]]), assets: new Map([[TOKEN, 250n], [NFT, 1n]]), lovelace: 0n });
    const { adam, dana, bookkeeper } = await setup();
    const made = await bookkeeper.service.propose({ ...ids(bookkeeper), bundle: JSON.parse(tokens.text) as unknown, memo: 'Tokens to the supplier' });
    expect(made).toMatchObject({ status: 'open', preparedBy: { label: 'Proposer 9' } });

    // The owners' devices read the bundle the worker accepted, and review what it pays.
    for (const owner of [adam, dana]) {
      await owner.service.sync(ids(owner));
      const shown = await owner.service.get({ ...ids(owner), proposalId: made.proposalId });
      expect(shown.txId).toBe(tokens.bundle.txId);
      const review = await reviewBundle(parseUnsignedBundle(shown.bundleText!), await spendContextOf(await recordFor(room, 0)), { currentSlot: TIP, knownVaults: [] });
      if (review.status !== 'ready') throw new Error(`review ${review.status}`);
      const paid = review.leaves.tokens.map(t => [`${t.policyId}${t.assetNameHex}`, t.quantity] as const);
      expect(new Map(paid)).toEqual(new Map([[TOKEN, 250n], [NFT, 1n]]));
    }
    await signIn(dana, made.proposalId);
    await signIn(adam, made.proposalId);
    expect((await bookkeeper.service.sync(ids(bookkeeper))).proposals[0].signed).toHaveLength(2);
  });
});
