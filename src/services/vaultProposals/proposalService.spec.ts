// Vault proposals in the worker against a fake gero-sync: owners on their own devices propose,
// review, sign and submit through a vault room, and everything the relay or another device could
// do wrong is refused. Test keys only (the manifest specs' participants).
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Ed25519PrivateKey, ready } from '@cardano-sdk/crypto';
import { HexBlob } from '@cardano-sdk/util';
import { signingFileText } from '@/modules/gerovault/spend/bundle';
import { signingBundleHash, type UnsignedTxBundle, type VaultRecord } from '@/modules/gerovault/contracts';
import { displayLabel, newManifest, nextManifestRevision, nextRevisionRemovingDevice } from '@/shared/gerovault';
import { proposalState } from '@/shared/gerovault/proposals';
import { bytesToHex, hexToBytes } from '@/shared/gerovault/cbor';
import { drepKeyDigest, encodeDRepKeyAnnouncement } from '@/shared/gerovault/drepKeys';
import { cip8AttestationOf } from '@/services/vaultInvites/inviteKeys';
import { toBase64Url } from '@/shared/gerovault/invite/codec';
import { VECTOR_REVISED_AT, removalBy } from '@/shared/gerovault/__fixtures__/manifest';
import {
  announceFrameOf,
  cancelFrameOf,
  encodeFrame,
  envelopeKeyOfFirstManifest,
  newProposalFrames,
  roomContext,
  roomOfFirstManifest,
  sealEnvelope,
  signFrame,
  signFrameOf,
  submittedFrameOf,
  wrapRecipientsOf,
  verifyActivityExport,
  type ActivityExport,
  type Frame,
  type FrameOrigin,
  type UnsignedFrame,
} from '@/shared/gerovault/proposals';
import { fixedBytes, fixedRandom, roomDevice, testRoom, type RoomDevice, type TestRoom } from '@/shared/gerovault/proposals/__fixtures__/room';
import { FakeRooms, FakeRoomsError } from './__fixtures__/fakeRooms';
import { NAMES, RIGHT, TIP_MS, makeDevice, recordFor, testSpend, witnessBy, type HarnessDevice, type TestSpend } from './__fixtures__/proposalHarness';
import { BUNDLE_PREFIX, CHUNK_PREFIX, EVIDENCE_PREFIX, NOTE_PREFIX, PROPOSAL_PREFIX, RECORD_PREFIX, ROOM_PREFIX, type RequestRecord } from './proposalRecords';
import type { RoomTransport } from './proposalApi';
import { ADDRESS_BOOK_RESHARE_MS, MAX_PAGES_PER_PULL, MAX_PROPOSAL_NONCES, PROPOSAL_RETENTION_MS, ProposalServiceError, type ProposalDetail } from './proposalService';
import { historyProposalsOf } from '@/modules/gerovault/history/useHistoryProposals';
import { notesByTxOf } from '@/modules/gerovault/history/useHistoryNotes';
import { historyRow } from '@/modules/gerovault/history/historyDisplay';
import { csvCell } from '@/shared/utils/csvCell';
import { exportRows, geroCsv, geroJson, koinlyCsv, GERO_CSV_HEADER } from '@/modules/gerovault/history/ledgerExport';
import { filterRows, proposalRow } from '@/modules/gerovault/proposals/proposalModel';
import { rowAction } from '@/modules/gerovault/proposals/proposalDisplay';
import type { VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import { ADDRESS_BOOK_PREFIX } from './addressBookRecords';
import { encodeAddressBookOp } from '@/shared/gerovault/addressBook';
import { Cardano } from '@cardano-sdk/core';
import { Hash28ByteBase16 } from '@cardano-sdk/crypto';

let clock = TIP_MS + 60_000;
const now = () => clock;
let rooms: FakeRooms;
let two: TestRoom;
let three: TestRoom;
let spend2: TestSpend;
let spend3: TestSpend;
let big3: TestSpend;

beforeAll(async () => {
  await ready();
  two = await testRoom(2, 2);
  three = await testRoom(3, 2);
  spend2 = await testSpend(two);
  spend3 = await testSpend(three);
  big3 = await testSpend(three, { padding: 1100, seed: 3 });
}, 120_000);

beforeEach(() => {
  clock = TIP_MS + 60_000;
  rooms = new FakeRooms(now);
});

const ids = (d: HarnessDevice, room: TestRoom) => ({ walletId: d.walletId, vaultId: room.id });

async function devices(room: TestRoom): Promise<HarnessDevice[]> {
  return Promise.all(room.people.map((_, i) => makeDevice(rooms, now, room, i, room.devices[i])));
}

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (error) {
    if (error instanceof ProposalServiceError) return error.details?.['reason'] ? `${error.code}:${String(error.details['reason'])}` : error.code;
    const c = (error as { code?: unknown } | null)?.code;
    if (typeof c === 'string') return c;
    throw error;
  }
  return 'resolved';
}

/** Owner 0 proposes `spend` with its own signature. */
async function proposeBy(d: HarnessDevice, room: TestRoom, spend: TestSpend, memo = 'December rent'): Promise<ProposalDetail> {
  return d.service.propose({ ...ids(d, room), bundle: JSON.parse(spend.text) as unknown, memo, witnessFile: signingFileText(witnessBy(room, d.owner, spend.bundle)) });
}

const roomIdOf = (room: TestRoom) => roomOfFirstManifest(room.manifest).roomId;

/** Signs as the page does: with the transaction id of the proposal as this device shows it. */
async function signIn(d: HarnessDevice, room: TestRoom, proposalId: string, password: string = RIGHT): Promise<ProposalDetail> {
  const shown = await d.service.get({ ...ids(d, room), proposalId });
  return d.service.sign({ ...ids(d, room), proposalId, txId: shown.txId, password });
}

/** A frame built with the core by `device`, as another client would post it. */
function frameBy(room: TestRoom, device: RoomDevice, proposalId: string, make: (origin: FrameOrigin) => UnsignedFrame, ctx = room.ctx): { kind: string; proposalId: string; frame: string; signed: Frame } {
  const origin: FrameOrigin = { network: ctx.network, vaultId: ctx.vaultId, manifestHash: ctx.manifestHash, proposalId: Uint8Array.from(Buffer.from(proposalId, 'hex')), from: device.deviceId };
  const signed = signFrame(make(origin), device.sign);
  // Sealed for the room as every client posts it (envelope.ts); what it carries is the test's frame.
  const sealed = sealEnvelope(encodeFrame(signed), envelopeKeyOfFirstManifest(room.manifest), roomIdOf(room), crypto.getRandomValues(new Uint8Array(24)));
  return { kind: signed.type, proposalId, frame: toBase64Url(sealed), signed };
}

function contentKeyOf(d: HarnessDevice, room: TestRoom, proposalId: string): Uint8Array {
  const stored = d.kv.map.get(`${PROPOSAL_PREFIX}${room.id}:${proposalId}`) as { freeze: { contentKey: string } };
  return Uint8Array.from(Buffer.from(stored.freeze.contentKey, 'hex'));
}

describe('two owners, 2 of 2', () => {
  it('proposes on one device, signs on the other, and either submits at threshold', async () => {
    const [adam, dana] = await devices(two);

    const proposed = await proposeBy(adam, two, spend2);
    expect(proposed).toMatchObject({ status: 'open', txId: spend2.bundle.txId, memo: 'December rent', proposedHere: true, unsent: 0, submitted: false });
    expect(proposed.signed).toEqual([two.people[0].credential]);
    expect(proposed.bundleText).toBe(spend2.text);
    // gero-sync saw a freeze, its chunk and Adam's sign, and pushed each to Dana's device only.
    expect(rooms.rooms.get(roomIdOf(two))?.items.map(i => i.kind)).toEqual(['freeze', 'chunk', 'sign']);
    expect(rooms.pushes.every(p => p.to === dana.name)).toBe(true);

    const listing = await dana.service.sync(ids(dana, two));
    expect(listing.room).toMatchObject({ available: true, canPost: true, deviceCredential: two.people[1].credential });
    expect(listing.proposals).toHaveLength(1);
    const seen = listing.proposals[0];
    expect(seen).toMatchObject({ status: 'open', txId: spend2.bundle.txId, memo: 'December rent', proposedHere: false, proposer: two.people[0].credential });
    expect(seen.signed).toEqual([two.people[0].credential]);
    expect(seen.expiresAt).toBe(proposed.expiresAt);
    expect(seen.inputs).toEqual(spend2.bundle.inputs);
    // Dana's device holds the bundle exactly as Adam's wrote it.
    const detail = await dana.service.get({ ...ids(dana, two), proposalId: seen.proposalId });
    expect(detail.bundleText).toBe(spend2.text);

    expect(await code(signIn(dana, two, seen.proposalId, 'wrong'))).toBe('wrong-password');
    const signed = await signIn(dana, two, seen.proposalId, RIGHT);
    expect([...signed.signed].sort()).toEqual(two.people.map(p => p.credential).sort());
    expect(dana.signs).toBe(1);
    // Signing again asks for nothing and posts nothing.
    await signIn(dana, two, seen.proposalId, RIGHT);
    expect(dana.signs).toBe(1);
    expect(rooms.rooms.get(roomIdOf(two))?.items.map(i => i.kind)).toEqual(['freeze', 'chunk', 'sign', 'sign']);

    const after = (await adam.service.sync(ids(adam, two))).proposals[0];
    expect([...after.signed].sort()).toEqual(two.people.map(p => p.credential).sort());
    const submitted = await adam.service.markSubmitted({ ...ids(adam, two), proposalId: after.proposalId });
    expect(submitted).toMatchObject({ submitted: true, submittedHere: true });
    expect((await dana.service.sync(ids(dana, two))).proposals[0]).toMatchObject({ submitted: true, submittedHere: false });
  });

  it('carries the handles the proposer typed to the other device, and checks what a page sends (GV-102)', async () => {
    const [adam, dana] = await devices(two);
    const hints = [{ output: 0, handle: '$carol-design' }];
    const proposed = await adam.service.propose({ ...ids(adam, two), bundle: JSON.parse(spend2.text) as unknown, memo: 'Paid by handle', hints });
    expect(proposed.hints).toEqual(hints);
    const seen = (await dana.service.sync(ids(dana, two))).proposals[0];
    expect(seen.hints).toEqual(hints);
    expect(await code(adam.service.propose({ ...ids(adam, two), bundle: JSON.parse(spend2.text) as unknown, hints: [{ output: 0, handle: 'no-dollar' }] }))).toBe('INVALID_INPUT');
    expect(await code(adam.service.propose({ ...ids(adam, two), bundle: JSON.parse(spend2.text) as unknown, hints: 'x' }))).toBe('INVALID_INPUT');
  });

  it('answers pages with no room token, content key or device key', async () => {
    const [adam, dana] = await devices(two);
    const proposed = await proposeBy(adam, two, spend2);
    const listing = await dana.service.sync(ids(dana, two));
    const detail = await dana.service.get({ ...ids(dana, two), proposalId: proposed.proposalId });
    const answered = JSON.stringify([proposed, listing, detail]);
    const room = adam.kv.map.get(`${ROOM_PREFIX}${two.id}`) as { roomToken: string };
    expect(answered).not.toContain(room.roomToken);
    expect(answered).not.toContain(bytesToHex(contentKeyOf(adam, two, proposed.proposalId)));
    expect(answered).not.toContain(bytesToHex(dana.device.x25519Secret));
  });

  it('tells gero-sync nothing about the vault', async () => {
    const [adam] = await devices(two);
    await proposeBy(adam, two, spend2);
    const sent = JSON.stringify(rooms.calls);
    expect(sent).not.toContain(two.id);
    expect(sent).not.toContain(spend2.bundle.txId);
    expect(sent).not.toContain('December rent');
    for (const person of two.people) expect(sent).not.toContain(person.credential);
  });

  it('will not submit before the threshold, and keeps a rejection apart from the signatures', async () => {
    const [adam, dana] = await devices(two);
    const { proposalId } = await proposeBy(adam, two, spend2);
    expect(await code(adam.service.markSubmitted({ ...ids(adam, two), proposalId }))).toBe('NOT_AT_THRESHOLD');
    await dana.service.sync(ids(dana, two));
    expect(await code(dana.service.reject({ ...ids(dana, two), proposalId, reason: 'because' }))).toBe('INVALID_INPUT');
    const rejected = await dana.service.reject({ ...ids(dana, two), proposalId, reason: 'policy_violation' });
    expect(rejected.rejects).toEqual([{ credential: two.people[1].credential, reason: 'policy_violation' }]);
    const seen = (await adam.service.sync(ids(adam, two))).proposals[0];
    expect(seen.rejects).toEqual([{ credential: two.people[1].credential, reason: 'policy_violation' }]);
    // A rejection does not end the proposal: Dana can still sign it.
    const signed = await signIn(dana, two, proposalId, RIGHT);
    expect(signed.signed).toHaveLength(2);
  });

  it('cancels only for the proposer\'s owner, and stops signing once the cancel is seen', async () => {
    const [adam, dana] = await devices(two);
    const { proposalId } = await proposeBy(adam, two, spend2);
    await dana.service.sync(ids(dana, two));
    expect(await code(dana.service.cancel({ ...ids(dana, two), proposalId }))).toBe('NOT_PROPOSER');
    // A cancel Dana's device posts anyway is refused on Adam's.
    rooms.inject(roomIdOf(two), frameBy(two, dana.device, proposalId, origin => cancelFrameOf(origin, fixedRandom('forged cancel'))));
    expect((await adam.service.sync(ids(adam, two))).proposals[0].cancelled).toBe(false);
    expect(adam.logs.some(l => l.includes('NOT_BOUND') && l.includes('not_proposer'))).toBe(true);

    expect(await adam.service.cancel({ ...ids(adam, two), proposalId })).toMatchObject({ cancelled: true });
    expect((await dana.service.sync(ids(dana, two))).proposals[0].cancelled).toBe(true);
    expect(await code(signIn(dana, two, proposalId, RIGHT))).toBe('CLOSED:cancelled');
    expect(dana.signs).toBe(0);
  });

  it('refuses to sign or propose past the validity bound', async () => {
    const [adam, dana] = await devices(two);
    const { proposalId, expiresAt } = await proposeBy(adam, two, spend2);
    await dana.service.sync(ids(dana, two));
    clock = (expiresAt as number) * 1000;
    expect(await code(signIn(dana, two, proposalId, RIGHT))).toBe('EXPIRED');
    expect(await code(proposeBy(adam, two, spend2))).toBe('EXPIRED');
  });

  it('counts a signature file imported for a room proposal, and does not post it again', async () => {
    const [adam] = await devices(two);
    const { proposalId } = await proposeBy(adam, two, spend2);
    const posted = rooms.rooms.get(roomIdOf(two))?.items.length;
    const file = signingFileText(witnessBy(two, 1, spend2.bundle));
    const added = await adam.service.addWitness({ ...ids(adam, two), proposalId, witnessFile: file });
    expect(added.signed).toHaveLength(2);
    expect(added.witnessFiles.find(w => w.credential === two.people[1].credential)).toMatchObject({ via: 'file', text: file });
    expect(rooms.rooms.get(roomIdOf(two))?.items.length).toBe(posted);
    // A file for another transaction is refused.
    const other = (await testSpend(two, { lovelace: 5_000_000n, seed: 9 })).bundle;
    expect(await code(adam.service.addWitness({ ...ids(adam, two), proposalId, witnessFile: signingFileText(witnessBy(two, 1, other)) }))).toBe('WITNESS_INVALID:witness:other_body');
  });

  it('posts a hardware wallet\'s own signature, made in the page, to the room as a signature (GV-106)', async () => {
    const [adam, dana] = await devices(two);
    const { proposalId } = await proposeBy(adam, two, spend2);
    await dana.service.sync(ids(dana, two));
    const own = signingFileText(witnessBy(two, 1, spend2.bundle));
    // Another owner's file, or a credential sent along, is not this owner's signature from the device.
    expect(await code(dana.service.sign({ ...ids(dana, two), proposalId, txId: spend2.bundle.txId, witnessFile: signingFileText(witnessBy(two, 0, spend2.bundle)) }))).toBe('WITNESS_INVALID:key_not_signer');
    expect(await code(dana.service.sign({ ...ids(dana, two), proposalId, txId: spend2.bundle.txId, witnessFile: own, password: RIGHT }))).toBe('INVALID_INPUT');
    expect(await code(dana.service.sign({ ...ids(dana, two), proposalId, txId: 'ab'.repeat(32), witnessFile: own }))).toBe('INVALID_INPUT');

    const signed = await dana.service.sign({ ...ids(dana, two), proposalId, txId: spend2.bundle.txId, witnessFile: own });
    expect(signed.signed).toHaveLength(2);
    expect(signed.witnessFiles.find(w => w.credential === two.people[1].credential)).toMatchObject({ via: 'own' });
    // No password, no signing flow: the device signed.
    expect(dana.signs).toBe(0);
    expect(rooms.rooms.get(roomIdOf(two))?.items.map(i => i.kind)).toEqual(['freeze', 'chunk', 'sign', 'sign']);
    // The co-owner's device sees it, and either owner can submit.
    const seen = (await adam.service.sync(ids(adam, two))).proposals[0];
    expect(seen.signed).toEqual(expect.arrayContaining([two.people[0].credential, two.people[1].credential]));
  });

  it('refuses a hardware wallet\'s signature once the proposal is cancelled or expired', async () => {
    const [adam, dana] = await devices(two);
    const own = signingFileText(witnessBy(two, 1, spend2.bundle));
    const first = await proposeBy(adam, two, spend2);
    await adam.service.cancel({ ...ids(adam, two), proposalId: first.proposalId });
    await dana.service.sync(ids(dana, two));
    expect(await code(dana.service.sign({ ...ids(dana, two), proposalId: first.proposalId, txId: spend2.bundle.txId, witnessFile: own }))).toBe('CLOSED:cancelled');
    const second = await proposeBy(adam, two, spend2);
    await dana.service.sync(ids(dana, two));
    clock = (second.expiresAt as number) * 1000;
    expect(await code(dana.service.sign({ ...ids(dana, two), proposalId: second.proposalId, txId: spend2.bundle.txId, witnessFile: own }))).toBe('EXPIRED');
  });

  it('keeps a proposal to send while gero-sync cannot take it, and sends it later', async () => {
    const [adam, dana] = await devices(two);
    rooms.enabled = false;
    const proposed = await proposeBy(adam, two, spend2);
    expect(proposed).toMatchObject({ status: 'open', unsent: 3 });
    expect((await adam.service.sync(ids(adam, two))).room.syncError).toBe('not_found');
    rooms.enabled = true;
    adam.restart();
    const listing = await adam.service.sync(ids(adam, two));
    expect(listing.room.syncError).toBeUndefined();
    expect(listing.proposals[0].unsent).toBe(0);
    expect((await dana.service.sync(ids(dana, two))).proposals[0]).toMatchObject({ status: 'open', txId: spend2.bundle.txId });
  });

  it('paces a rate-limited upload: waits what gero-sync asked and goes on where it stopped', async () => {
    const timers: { ms: number; work: () => void }[] = [];
    const adam = await makeDevice(rooms, now, three, 0, three.devices[0], { deps: { later: (ms, work) => { timers.push({ ms, work }); } } });
    const dana = await makeDevice(rooms, now, three, 1, three.devices[1]);
    // gero-sync takes the freeze and the first chunk, then answers 429 with Retry-After 90 s.
    let posts = 0;
    const transport = rooms.transport.bind(rooms);
    rooms.transport = device => {
      const inner = transport(device);
      return { send: async (method, path, body) => {
        if (method === 'POST' && ++posts === 3) throw new FakeRoomsError(429, 'rate_limited', undefined, 90_000);
        return inner.send(method, path, body);
      } };
    };
    adam.restart();
    const proposed = await proposeBy(adam, three, big3);
    const total = proposed.chunks.of + 2;
    expect(proposed).toMatchObject({ status: 'open', unsent: total - 2 });
    expect(timers.map(t => t.ms)).toEqual([90_250]);
    // Until the wait is over nothing more is sent, whatever asks.
    const during = await adam.service.sync(ids(adam, three));
    expect(during.room).toMatchObject({ syncError: 'rate_limited' });
    expect(during.proposals[0].unsent).toBe(total - 2);
    expect(posts).toBe(3);
    clock += 90_250;
    timers[0].work();
    await adam.service.list(ids(adam, three));
    expect((await adam.service.list(ids(adam, three))).proposals[0].unsent).toBe(0);
    // Every frame was taken exactly once, in order.
    const kinds = rooms.rooms.get(roomIdOf(three))!.items.map(i => i.kind);
    expect(kinds).toEqual(['freeze', ...Array.from({ length: proposed.chunks.of }, () => 'chunk'), 'sign']);
    expect((await dana.service.sync(ids(dana, three))).proposals[0]).toMatchObject({ status: 'open', txId: big3.bundle.txId });
  });

  it('sends the rest when the freeze was taken and its answer lost', async () => {
    const [adam, dana] = await devices(two);
    rooms.failNext = { path: /\/items$/, error: new FakeRoomsError(0, 'network') };
    const proposed = await proposeBy(adam, two, spend2);
    expect(proposed.unsent).toBe(3);
    // The same freeze posted by hand: gero-sync now answers 409 for Adam's own.
    const first = (adam.kv.map.get(`${PROPOSAL_PREFIX}${two.id}:${proposed.proposalId}`) as { outbox: { kind: string; frame: string }[] }).outbox[0];
    await rooms.transport(adam.name).send('POST', `/vault-rooms/${roomIdOf(two)}/items`, { proposalId: proposed.proposalId, kind: first.kind, frame: first.frame });
    expect((await adam.service.sync(ids(adam, two))).proposals[0].unsent).toBe(0);
    expect((await dana.service.sync(ids(dana, two))).proposals[0].signed).toEqual([two.people[0].credential]);
  });

  it('ignores a frame it already accepted, across a restart', async () => {
    const [adam, dana] = await devices(two);
    const { proposalId } = await proposeBy(adam, two, spend2);
    await dana.service.sync(ids(dana, two));
    await signIn(dana, two, proposalId, RIGHT);
    await adam.service.sync(ids(adam, two));
    // The relay hands every item out again, as new items.
    const room = rooms.rooms.get(roomIdOf(two))!;
    for (const item of [...room.items]) rooms.inject(roomIdOf(two), item);
    adam.restart();
    dana.restart();
    for (const d of [adam, dana]) {
      const [p] = (await d.service.sync(ids(d, two))).proposals;
      expect(p).toMatchObject({ status: 'open', cancelled: false });
      expect(p.signed).toHaveLength(2);
    }
    expect(adam.logs.filter(l => l.includes('refused'))).toEqual([]);
  });
});

describe('three owners, 2 of 3', () => {
  it('takes chunks and signatures in any order, more than once', async () => {
    const [adam, dana, yuval] = await devices(three);
    const proposed = await proposeBy(adam, three, big3);
    expect(proposed.chunks.of).toBeGreaterThan(1);
    await dana.service.sync(ids(dana, three));
    await signIn(dana, three, proposed.proposalId, RIGHT);

    // Yuval's device is served everything backwards (signs first, then chunks, the freeze last), with repeats.
    rooms.serveHook = (_device, items) => [...items].reverse().flatMap(i => [i, { ...i }]);
    const listing = await yuval.service.sync(ids(yuval, three));
    expect(listing.proposals).toHaveLength(1);
    expect(listing.proposals[0]).toMatchObject({ status: 'open', txId: big3.bundle.txId });
    expect([...listing.proposals[0].signed].sort()).toEqual([three.people[0].credential, three.people[1].credential].sort());
    expect((await yuval.service.get({ ...ids(yuval, three), proposalId: proposed.proposalId })).bundleText).toBe(big3.text);
    // Two of three have signed: Yuval's device can submit without signing.
    expect(await yuval.service.markSubmitted({ ...ids(yuval, three), proposalId: proposed.proposalId })).toMatchObject({ submittedHere: true });
  });

  it('shows a proposal as incomplete while a chunk is missing, and holds a signature until the bundle is whole', async () => {
    const [adam, dana] = await devices(three);
    const proposed = await proposeBy(adam, three, big3);
    const lastChunk = Math.max(...rooms.rooms.get(roomIdOf(three))!.items.filter(i => i.kind === 'chunk').map(i => i.seq));
    rooms.serveHook = (_device, items) => items.filter(i => i.seq !== lastChunk);
    const [partial] = (await dana.service.sync(ids(dana, three))).proposals;
    expect(partial).toMatchObject({ status: 'incomplete', memo: 'December rent', signed: [] });
    expect(partial.chunks).toEqual({ have: proposed.chunks.of - 1, of: proposed.chunks.of });
    expect(await code(signIn(dana, three, proposed.proposalId, RIGHT))).toBe('NOT_READY');
    // The missing chunk arrives later, as a new item: the bundle completes and the held signature counts.
    rooms.serveHook = undefined;
    const missing = rooms.rooms.get(roomIdOf(three))!.items.find(i => i.seq === lastChunk)!;
    rooms.inject(roomIdOf(three), missing);
    const [whole] = (await dana.service.sync(ids(dana, three))).proposals;
    expect(whole).toMatchObject({ status: 'open', signed: [three.people[0].credential] });
  });

  it('refuses a witness a device posts for another owner, forged or real', async () => {
    const [adam, dana, yuval] = await devices(three);
    const { proposalId } = await proposeBy(adam, three, spend3);
    await dana.service.sync(ids(dana, three));
    const key = contentKeyOf(dana, three, proposalId);
    const utf8 = (text: string) => new TextEncoder().encode(text);
    const post = (label: string, witnessText: string) => rooms.inject(roomIdOf(three), frameBy(three, dana.device, proposalId, origin => signFrameOf(origin, key, utf8(witnessText), fixedRandom(label))));

    // Yuval's real witness file, posted by Dana's device.
    post('real', signingFileText(witnessBy(three, 2, spend3.bundle)));
    // A file that names Yuval and carries Dana's own key and signature.
    const danas = witnessBy(three, 1, spend3.bundle);
    post('forged name', signingFileText({ ...danas, signerKeyHash: three.people[2].credential }));
    // A file that names Dana and carries Yuval's key and signature.
    const yuvals = witnessBy(three, 2, spend3.bundle);
    post('forged key', signingFileText({ ...danas, vkeyWitnesses: yuvals.vkeyWitnesses }));
    // A file of Dana's own with a signature over another transaction.
    post('bad signature', signingFileText({ ...danas, vkeyWitnesses: [{ vkey: danas.vkeyWitnesses[0].vkey, signature: 'ab'.repeat(64) }] }));

    for (const d of [adam, yuval]) {
      const [p] = (await d.service.sync(ids(d, three))).proposals;
      expect(p.signed).toEqual([three.people[0].credential]);
    }
    expect(adam.logs.filter(l => l.includes('NOT_OWN_WITNESS'))).toHaveLength(2);
    expect(adam.logs.some(l => l.includes('witness:key_not_signer'))).toBe(true);
    expect(adam.logs.some(l => l.includes('witness:bad_signature'))).toBe(true);
    expect(await code(adam.service.markSubmitted({ ...ids(adam, three), proposalId }))).toBe('NOT_AT_THRESHOLD');
  });

  it('shows two different freezes for one proposal id as a conflict, and signs neither', async () => {
    const [adam, dana, yuval] = await devices(three);
    const { proposalId } = await proposeBy(adam, three, spend3);
    // A second freeze for the same id, with another bundle, past the relay's own check.
    const other = await testSpend(three, { lovelace: 40_000_000n, seed: 5 });
    const head = { txId: other.bundle.txId, bundleHash: signingBundleHash(other.bundle.vaultId, other.bundle.bodyCbor), expiresAt: 1_800_000_000, memo: 'December rent' };
    const second = (origin: FrameOrigin) => newProposalFrames({ origin, recipients: wrapRecipientsOf(three.manifest), plaintext: new TextEncoder().encode(other.text), head, contentKey: fixedBytes('second key'), random: fixedRandom('second freeze') })[0];
    rooms.inject(roomIdOf(three), frameBy(three, adam.device, proposalId, second));

    for (const d of [dana, yuval]) {
      const [p] = (await d.service.sync(ids(d, three))).proposals;
      expect(p.status).toBe('conflict');
      expect(await code(signIn(d, three, proposalId, RIGHT))).toBe('CLOSED:conflict');
      expect(d.signs).toBe(0);
    }
    // The proposer's own device sees it too.
    expect((await adam.service.sync(ids(adam, three))).proposals[0].status).toBe('conflict');
  });

  it('refuses a freeze that leaves a co-owner\'s device out, on every device it reaches', async () => {
    const [adam, dana] = await devices(three);
    await adam.service.sync(ids(adam, three));
    const proposalId = bytesToHex(fixedBytes('subset id', 16));
    const recipients = wrapRecipientsOf(three.manifest).filter(r => bytesToHex(r.deviceId) !== bytesToHex(three.devices[2].deviceId));
    const head = { txId: spend3.bundle.txId, bundleHash: signingBundleHash(spend3.bundle.vaultId, spend3.bundle.bodyCbor), expiresAt: 1_800_000_000, memo: '' };
    rooms.inject(roomIdOf(three), frameBy(three, adam.device, proposalId, origin => newProposalFrames({ origin, recipients, plaintext: new TextEncoder().encode(spend3.text), head, contentKey: fixedBytes('subset key'), random: fixedRandom('subset') })[0]));
    const [p] = (await dana.service.sync(ids(dana, three))).proposals;
    expect(p).toMatchObject({ status: 'invalid', code: 'SUBSET_MISMATCH' });
    expect(await code(signIn(dana, three, proposalId, RIGHT))).toBe('NOT_READY');
  });

  it('refuses a bundle whose transaction is not the one its head names', async () => {
    const [adam, dana] = await devices(three);
    await adam.service.sync(ids(adam, three));
    const proposalId = bytesToHex(fixedBytes('digest id', 16));
    const other = await testSpend(three, { lovelace: 40_000_000n, seed: 5 });
    // The head shows the small payment; the chunks carry the large one.
    const head = { txId: spend3.bundle.txId, bundleHash: signingBundleHash(spend3.bundle.vaultId, spend3.bundle.bodyCbor), expiresAt: 1_800_000_000, memo: 'small' };
    const frames = (origin: FrameOrigin) => newProposalFrames({ origin, recipients: wrapRecipientsOf(three.manifest), plaintext: new TextEncoder().encode(other.text), head, contentKey: fixedBytes('digest key'), random: fixedRandom('digest') });
    const count = frames({ ...three.origin(adam.device, fixedBytes('digest id', 16)) }).length;
    for (let i = 0; i < count; i++) rooms.inject(roomIdOf(three), frameBy(three, adam.device, proposalId, origin => frames(origin)[i]));
    const [p] = (await dana.service.sync(ids(dana, three))).proposals;
    expect(p).toMatchObject({ status: 'invalid', code: 'DIGEST_MISMATCH' });
    expect((await dana.service.get({ ...ids(dana, three), proposalId })).bundleText).toBeUndefined();
  });
});

describe('who a device listens to', () => {
  it('refuses a device that was removed, whichever manifest its frames name', async () => {
    // Dana has two devices; her first is removed in the next revision.
    const room = await testRoom(2, 2, [{ owner: 1, n: 5 }]);
    const spend = await testSpend(room);
    const [adamDevice, danaOld, danaNew] = room.devices;
    const adam = await makeDevice(rooms, now, room, 0, adamDevice);
    const lost = await makeDevice(rooms, now, room, 1, danaOld);
    const { proposalId } = await proposeBy(adam, room, spend);
    await lost.service.sync(ids(lost, room));

    const revised = nextRevisionRemovingDevice(room.manifest, { deviceId: danaOld.binding.deviceId, removal: removalBy(room.people[1], room.id, danaOld.binding), revisedAt: VECTOR_REVISED_AT + 60 });
    adam.records.set(room.id, await recordFor(room, 0, revised));
    // The removed device still holds the first manifest, and signs.
    await signIn(lost, room, proposalId, RIGHT);
    let [p] = (await adam.service.sync(ids(adam, room))).proposals;
    expect(p.signed).toEqual([room.people[0].credential]);
    expect(adam.logs.some(l => l.includes('MANIFEST_STALE'))).toBe(true);

    // It names the new manifest instead: still refused, as a device the manifest does not bind.
    const key = contentKeyOf(adam, room, proposalId);
    const file = new TextEncoder().encode(signingFileText(witnessBy(room, 1, spend.bundle)));
    rooms.inject(roomOfFirstManifest(room.manifest).roomId, frameBy(room, danaOld, proposalId, origin => signFrameOf(origin, key, file, fixedRandom('removed')), roomContext(revised)));
    [p] = (await adam.service.sync(ids(adam, room))).proposals;
    expect(p.signed).toEqual([room.people[0].credential]);
    expect(adam.logs.some(l => l.includes('NOT_BOUND'))).toBe(true);

    // Dana's remaining device, on the new manifest, is heard.
    rooms.inject(roomOfFirstManifest(room.manifest).roomId, frameBy(room, danaNew, proposalId, origin => signFrameOf(origin, key, file, fixedRandom('kept')), roomContext(revised)));
    [p] = (await adam.service.sync(ids(adam, room))).proposals;
    expect([...p.signed].sort()).toEqual(room.people.map(x => x.credential).sort());
  });

  it('refuses a proposal made for another manifest of the same vault', async () => {
    const [adam, dana] = await devices(two);
    await adam.service.sync(ids(adam, two));
    // Dana's device holds a manifest that binds one more device of hers: another hash.
    const extra = await roomDevice(6, two.id, two.people[1]);
    const other = newManifest({
      vault: two.vault,
      network: 'preprod',
      owners: two.people.map((p, i) => ({ vaultKeys: p.vaultKeys, devices: [two.devices[i].binding, ...(i === 1 ? [extra.binding] : [])] })),
      revisedAt: VECTOR_REVISED_AT,
    });
    const proposalId = bytesToHex(fixedBytes('other manifest id', 16));
    const head = { txId: spend2.bundle.txId, bundleHash: signingBundleHash(spend2.bundle.vaultId, spend2.bundle.bodyCbor), expiresAt: 1_800_000_000, memo: '' };
    const build = (origin: FrameOrigin) => newProposalFrames({ origin, recipients: wrapRecipientsOf(other), plaintext: new TextEncoder().encode(spend2.text), head, contentKey: fixedBytes('other key'), random: fixedRandom('other manifest') });
    for (let i = 0; i < 2; i++) rooms.inject(roomIdOf(two), frameBy(two, dana.device, proposalId, origin => build(origin)[i], roomContext(other)));
    expect((await adam.service.sync(ids(adam, two))).proposals).toEqual([]);
    expect(adam.logs.filter(l => l.includes('MANIFEST_STALE'))).toHaveLength(2);
  });

  it('refuses what a relay made up: garbage, a hint that disagrees, a stranger', async () => {
    const [adam, dana] = await devices(two);
    const { proposalId } = await proposeBy(adam, two, spend2);
    const roomId = roomIdOf(two);
    const real = rooms.rooms.get(roomId)!.items[0];
    rooms.inject(roomId, { proposalId, kind: 'sign', frame: 'AAAA' });
    rooms.inject(roomId, { proposalId: 'ab'.repeat(16), kind: real.kind, frame: real.frame });
    rooms.inject(roomId, { proposalId, kind: 'cancel', frame: real.frame });
    const stranger = await roomDevice(8, two.id, two.people[0]);
    rooms.inject(roomId, frameBy(two, stranger, proposalId, origin => cancelFrameOf(origin, fixedRandom('stranger'))));
    const [p] = (await dana.service.sync(ids(dana, two))).proposals;
    expect(p).toMatchObject({ status: 'open', cancelled: false });
    expect((await dana.service.sync(ids(dana, two))).proposals).toHaveLength(1);
    expect(dana.logs.filter(l => l.includes('BAD_FRAME'))).toHaveLength(3);
    expect(dana.logs.some(l => l.includes('NOT_BOUND'))).toBe(true);
  });
});

describe('which vaults have a room', () => {
  it('says why a vault has none, and then answers no proposals', async () => {
    const reasonOf = async (d: HarnessDevice, room: TestRoom) => (await d.service.sync(ids(d, room))).room.reason;
    const device = two.devices[0];
    expect(await reasonOf(await makeDevice(rooms, now, two, 0, device, { manifest: null }), two)).toBe('no_manifest');
    expect(await reasonOf(await makeDevice(rooms, now, two, 0, device, { verified: false }), two)).toBe('not_verified');
    // A device the manifest does not bind.
    expect(await reasonOf(await makeDevice(rooms, now, two, 0, await roomDevice(7, two.id, two.people[0])), two)).toBe('device_not_bound');
    // An owner without a device: the vault keeps signing files.
    const partial = newManifest({ vault: two.vault, network: 'preprod', owners: [{ vaultKeys: two.people[0].vaultKeys, devices: [device.binding] }, { vaultKeys: two.people[1].vaultKeys }], revisedAt: VECTOR_REVISED_AT });
    expect(await reasonOf(await makeDevice(rooms, now, two, 0, device, { manifest: partial }), two)).toBe('owners_without_device');
    // A device that lost its invite key cannot open a wrap.
    const noKey = await makeDevice(rooms, now, two, 0, device, { deps: { device: { vaultKey: async () => null, inviteKey: async () => null, sign: () => new Uint8Array(64) } } });
    expect(await reasonOf(noKey, two)).toBe('no_device');
    const candidate = await makeDevice(rooms, now, two, 0, device);
    candidate.records.set(two.id, { ...(await recordFor(two, 0)), status: 'candidate' });
    expect(await reasonOf(candidate, two)).toBe('not_accepted');
    expect(await code(candidate.service.propose({ ...ids(candidate, two), bundle: JSON.parse(spend2.text) as unknown }))).toBe('NO_ROOM:not_accepted');
    expect(rooms.calls).toEqual([]);
  });

  it('checks every argument a page sends', async () => {
    const [adam] = await devices(two);
    const bundle = JSON.parse(spend2.text) as UnsignedTxBundle;
    expect(await code(adam.service.list({ walletId: 'x', vaultId: two.id }))).toBe('INVALID_INPUT');
    expect(await code(adam.service.list({ walletId: 1, vaultId: 'zz' }))).toBe('INVALID_INPUT');
    expect(await code(adam.service.propose({ ...ids(adam, two), bundle: { ...bundle, txId: 'ab'.repeat(32) } }))).toBe('BUNDLE_INVALID:tx_id_mismatch');
    expect(await code(adam.service.propose({ ...ids(adam, two), bundle: { ...bundle, extra: 1 } }))).toBe('BUNDLE_INVALID:bundle_fields');
    expect(await code(adam.service.propose({ ...ids(adam, two), bundle: null }))).toBe('BUNDLE_INVALID:shape');
    expect(await code(adam.service.propose({ ...ids(adam, two), bundle: (await testSpend(three)).bundle }))).toBe('BUNDLE_INVALID:other_vault');
    expect(await code(adam.service.propose({ ...ids(adam, two), bundle, memo: 'm'.repeat(281) }))).toBe('INVALID_INPUT');
    expect(await code(adam.service.propose({ ...ids(adam, two), bundle, witnessFile: signingFileText(witnessBy(three, 0, spend3.bundle)) }))).toMatch(/^WITNESS_INVALID/);
    expect(await code(adam.service.get({ ...ids(adam, two), proposalId: 'ab'.repeat(16) }))).toBe('NOT_FOUND');
    expect(await code(signIn(adam, two, '../x', RIGHT))).toBe('INVALID_INPUT');
    expect(rooms.rooms.get(roomIdOf(two))?.items ?? []).toEqual([]);
  });
});

describe('every room of the device', () => {
  it('joins and pulls on a start, says what a push pointed at, and leaves the room of a deleted vault', async () => {
    const [adam, dana] = await devices(two);
    await dana.service.syncAll();
    expect(rooms.rooms.get(roomIdOf(two))?.members.has(dana.name)).toBe(true);

    const { proposalId } = await proposeBy(adam, two, spend2);
    const push = rooms.pushes[rooms.pushes.length - 1];
    expect(push).toMatchObject({ to: dana.name, roomId: roomIdOf(two) });
    expect(await dana.service.forPush(push.roomId, push.seq)).toEqual({ kind: 'proposed', vaultId: two.id, proposalId, vault: 'Ops petty cash', who: 'Adam', needsMe: true, need: 'sign' });
    // The same push again: nothing new moved.
    expect(await dana.service.forPush(push.roomId, push.seq)).toBeNull();
    expect(await dana.service.forPush('ab'.repeat(16), 1)).toBeNull();

    await signIn(dana, two, proposalId, RIGHT);
    const signedPush = rooms.pushes[rooms.pushes.length - 1];
    expect(await adam.service.forPush(signedPush.roomId, signedPush.seq)).toMatchObject({ kind: 'ready', who: 'Dana', needsMe: true });

    // A worker start with nothing new pulls nothing.
    const before = rooms.calls.length;
    await adam.service.syncAll();
    expect(rooms.calls.slice(before).filter(c => c.path.includes('/items/after/'))).toEqual([]);

    dana.records.delete(two.id);
    await dana.service.syncAll();
    expect(rooms.rooms.get(roomIdOf(two))?.members.has(dana.name)).toBe(false);
    expect([...dana.kv.map.keys()]).toEqual([]);
  });

  it('starts its cursor again when the room was deleted and made anew', async () => {
    const [adam, dana] = await devices(two);
    const first = await proposeBy(adam, two, spend2);
    await dana.service.sync(ids(dana, two));
    await signIn(dana, two, first.proposalId, RIGHT);
    await adam.service.sync(ids(adam, two));
    const stored = () => adam.kv.map.get(`${ROOM_PREFIX}${two.id}`) as { cursor: number; createdAt: number };
    expect(stored().cursor).toBe(4);
    const created = stored().createdAt;
    // Every member leaves: gero-sync deletes the room. Dana joins again later and proposes: seq 1, 2, 3.
    for (const d of [adam, dana]) await rooms.transport(d.name).send('DELETE', `/vault-rooms/${roomIdOf(two)}/member`);
    expect(rooms.rooms.size).toBe(0);
    clock += 5000;
    dana.restart();
    const other = await testSpend(two, { lovelace: 7_000_000n, seed: 11 });
    // Dana's device still believes it is a member: its first request is refused, it joins again and goes on.
    const second = await dana.service.propose({ ...ids(dana, two), bundle: JSON.parse(other.text) as unknown, memo: 'second', witnessFile: signingFileText(witnessBy(two, 1, other.bundle)) });
    await dana.service.sync(ids(dana, two));
    expect(rooms.rooms.get(roomIdOf(two))?.lastSeq).toBe(3);
    // Adam's cursor was 4 in the old room: without the new `createdAt` he would never read seq 1 to 3.
    const listing = await adam.service.sync(ids(adam, two));
    expect(listing.proposals.map(p => p.proposalId).sort()).toEqual([first.proposalId, second.proposalId].sort());
    expect(stored().createdAt).not.toBe(created);
    expect(stored().cursor).toBe(3);
    // The first proposal is as it was: two signatures, nothing taken twice.
    expect(listing.proposals.find(p => p.proposalId === first.proposalId)?.signed).toHaveLength(2);
  });

  it('reads a room made anew even when its log is already longer than the old cursor', async () => {
    const [adam, dana] = await devices(two);
    await adam.service.sync(ids(adam, two));
    await dana.service.sync(ids(dana, two));
    for (const d of [adam, dana]) await rooms.transport(d.name).send('DELETE', `/vault-rooms/${roomIdOf(two)}/member`);
    clock += 5000;
    const proposed = await proposeBy(dana, two, spend2);
    // Adam's cursor was 0 and the new room is at 3: only `createdAt` says it is another room. Either way he reads it all.
    await adam.service.syncAll();
    expect((await adam.service.list(ids(adam, two))).proposals.map(p => p.proposalId)).toEqual([proposed.proposalId]);
  });

  it('never throws from a start or a push when gero-sync is unreachable', async () => {
    const [adam] = await devices(two);
    rooms.failNext = { path: /member$/, error: new FakeRoomsError(0, 'network') };
    await expect(adam.service.syncAll()).resolves.toBeUndefined();
    rooms.enabled = false;
    await expect(adam.service.syncAll()).resolves.toBeUndefined();
    await expect(adam.service.forPush(roomIdOf(two), 1)).resolves.toBeNull();
  });
});

describe('what a push tells, whoever pulled first', () => {
  it('names the proposal after a worker start already read the room', async () => {
    const [adam, dana] = await devices(two);
    await dana.service.syncAll();
    const { proposalId } = await proposeBy(adam, two, spend2);
    const push = rooms.pushes[rooms.pushes.length - 1];
    // The push wakes the worker: its start reads every room before the push handler asks.
    dana.restart();
    await dana.service.syncAll();
    expect(await dana.service.forPush(push.roomId, push.seq)).toMatchObject({ kind: 'proposed', proposalId, who: 'Adam', needsMe: true });
    // Told once.
    expect(await dana.service.forPush(push.roomId, push.seq)).toBeNull();
  });

  it('names it after an open tab read the room, and when the push itself cannot reach gero-sync', async () => {
    const [adam, dana] = await devices(two);
    const { proposalId } = await proposeBy(adam, two, spend2);
    await dana.service.sync(ids(dana, two));
    rooms.enabled = false;
    expect(await dana.service.forPush(roomIdOf(two), 3)).toMatchObject({ kind: 'proposed', proposalId });
  });

  it('forgets what nobody was told for half an hour', async () => {
    const [adam, dana] = await devices(two);
    await proposeBy(adam, two, spend2);
    await dana.service.sync(ids(dana, two));
    clock += 31 * 60_000;
    expect(await dana.service.forPush(roomIdOf(two), 3)).toBeNull();
  });
});

describe('a bell row of a proposal', () => {
  it('asks this owner while the proposal waits for them, and stops once it is cancelled', async () => {
    const [adam, dana] = await devices(two);
    const { proposalId } = await proposeBy(adam, two, spend2);
    await dana.service.sync(ids(dana, two));
    expect(await dana.service.inboxNeedsMe(two.id, proposalId, false)).toBe(true);
    // A proposal this device does not hold asks nothing; a vault it does not hold is unknown.
    expect(await dana.service.inboxNeedsMe(two.id, `${proposalId}x`, false)).toBe(false);
    expect(await dana.service.inboxNeedsMe('ab'.repeat(32), proposalId, false)).toBeNull();
    expect(await dana.service.inboxNeedsMe(two.id, undefined, false)).toBeNull();

    await adam.service.cancel({ ...ids(adam, two), proposalId });
    await dana.service.sync(ids(dana, two));
    expect(await dana.service.inboxNeedsMe(two.id, proposalId, false)).toBe(false);
  });
});

describe('where a push that opened nothing leads', () => {
  it('names the vault of a room this device joined, and nothing for another room', async () => {
    const [, dana] = await devices(two);
    await dana.service.syncAll();
    expect(await dana.service.vaultOfRoom(roomIdOf(two))).toBe(two.id);
    expect(await dana.service.vaultOfRoom('ab'.repeat(16))).toBeNull();
    expect(await dana.service.vaultOfRoom('not a room')).toBeNull();
  });
});

describe('a `submitted` is a hint', () => {
  it('does not stop the others from signing and sending, and a push never says it asks for this owner', async () => {
    const [adam, dana, yuval] = await devices(three);
    const { proposalId } = await proposeBy(adam, three, spend3);
    await dana.service.sync(ids(dana, three));
    await yuval.service.sync(ids(yuval, three));
    expect(await yuval.service.forPush(roomIdOf(three), 3)).toMatchObject({ kind: 'proposed' });
    // Dana's device says it was sent. Nothing was.
    const key = contentKeyOf(dana, three, proposalId);
    rooms.inject(roomIdOf(three), frameBy(three, dana.device, proposalId, origin => submittedFrameOf(origin, key, spend3.bundle.txId, fixedRandom('false submitted'))));
    expect(await yuval.service.forPush(roomIdOf(three), 4)).toMatchObject({ kind: 'submitted', who: 'Dana', needsMe: false });
    const [seen] = (await yuval.service.list(ids(yuval, three))).proposals;
    expect(seen).toMatchObject({ submitted: true, submittedHere: false, submittedAt: clock });
    // Yuval still signs, and at threshold submits.
    const signed = await signIn(yuval, three, proposalId);
    expect(signed.signed).toHaveLength(2);
    expect(await yuval.service.markSubmitted({ ...ids(yuval, three), proposalId })).toMatchObject({ submittedHere: true });
  });

  it('waits for the chain a short while, then offers the proposal again when the chain does not hold it', () => {
    const base = { nowMs: 1_000_000_000, expiresAt: 2_000_000, threshold: 2, signatures: 1, cancelled: false, conflict: false, submitted: true, submittedAtMs: 1_000_000_000 - 60_000 };
    expect(proposalState({ ...base, chain: { confirmed: false, inputsUnspent: true } })).toBe('submitted');
    expect(proposalState({ ...base, submittedAtMs: 1_000_000_000 - 6 * 60_000, chain: { confirmed: false, inputsUnspent: true } })).toBe('collecting');
    expect(proposalState({ ...base, signatures: 2, submittedAtMs: 1_000_000_000 - 6 * 60_000, chain: { confirmed: false, inputsUnspent: true } })).toBe('ready');
    // While the chain cannot be read it may be on chain: nothing is offered.
    expect(proposalState({ ...base, submittedAtMs: 1_000_000_000 - 6 * 60_000 })).toBe('submitted');
    expect(proposalState({ ...base, submittedAtMs: 1_000_000_000 - 6 * 60_000, chain: { confirmed: true } })).toBe('confirmed');
  });

  it('is stale only once the chain said the transaction is not on it', () => {
    const base = { nowMs: 1_000_000_000, expiresAt: 2_000_000, threshold: 2, signatures: 1, cancelled: false, conflict: false, submitted: false };
    expect(proposalState({ ...base, chain: { inputsUnspent: false } })).toBe('collecting');
    expect(proposalState({ ...base, chain: { inputsUnspent: false, confirmed: false } })).toBe('stale');
    expect(proposalState({ ...base, chain: { inputsUnspent: false, confirmed: true } })).toBe('confirmed');
  });
});

describe('reading does not depend on sending', () => {
  it('still reads the room while gero-sync rate-limits this device\'s posts, and says the send waits', async () => {
    const [adam, dana] = await devices(two);
    const first = await proposeBy(adam, two, spend2);
    await dana.service.sync(ids(dana, two));
    rooms.fault = (device, method) => (device === dana.name && method === 'POST' ? new FakeRoomsError(429, 'rate_limited', undefined, 120_000) : undefined);
    const rejected = await dana.service.reject({ ...ids(dana, two), proposalId: first.proposalId, reason: 'policy_violation' });
    expect(rejected.unsent).toBe(1);
    const other = await testSpend(two, { lovelace: 7_000_000n, seed: 11 });
    const second = await adam.service.propose({ ...ids(adam, two), bundle: JSON.parse(other.text) as unknown });
    const listing = await dana.service.sync(ids(dana, two));
    expect(listing.room).toMatchObject({ syncError: 'rate_limited' });
    expect(listing.room.retryAfterMs).toBeGreaterThan(0);
    expect(listing.proposals.map(p => p.proposalId).sort()).toEqual([first.proposalId, second.proposalId].sort());
    // Once gero-sync takes posts again and the wait is over, the rejection goes out.
    rooms.fault = undefined;
    clock += 121_000;
    expect((await dana.service.sync(ids(dana, two))).proposals.find(p => p.proposalId === first.proposalId)?.unsent).toBe(0);
    expect((await adam.service.sync(ids(adam, two))).proposals.find(p => p.proposalId === first.proposalId)?.rejects).toHaveLength(1);
  });

  it('drops a frame gero-sync refuses for good, keeps why, and goes on', async () => {
    const [adam, dana] = await devices(two);
    const { proposalId } = await proposeBy(adam, two, spend2);
    await dana.service.sync(ids(dana, two));
    rooms.fault = (device, method) => (device === dana.name && method === 'POST' ? new FakeRoomsError(422, 'something_new') : undefined);
    const rejected = await dana.service.reject({ ...ids(dana, two), proposalId, reason: 'policy_violation' });
    expect(rejected).toMatchObject({ unsent: 0, sendError: 'something_new', uploadFailed: false });
    rooms.fault = undefined;
    // The next frame is sent as usual.
    expect(await signIn(dana, two, proposalId)).toMatchObject({ unsent: 0 });
    expect((await adam.service.sync(ids(adam, two))).proposals[0].signed).toHaveLength(2);
  });

  it('marks a proposal as rebuilt on the device that built its successor, and sends nothing about it', async () => {
    const [adam, dana] = await devices(two);
    const old = await proposeBy(adam, two, spend2);
    await dana.service.sync(ids(dana, two));
    const frames = rooms.rooms.get(roomIdOf(two))?.items.length ?? 0;
    const bundle = JSON.parse(spend2.text) as unknown;
    expect(await code(adam.service.propose({ ...ids(adam, two), bundle, rebuiltFrom: 'not-an-id' }))).toBe('INVALID_INPUT');
    const next = await adam.service.propose({ ...ids(adam, two), bundle, rebuiltFrom: old.proposalId });
    expect(next.rebuilt).toBeUndefined();
    const mine = (await adam.service.list(ids(adam, two))).proposals;
    expect(mine.find(p => p.proposalId === old.proposalId)?.rebuilt).toBe(true);
    // Only the new proposal's own frames went out, and the other owner's device knows nothing of the link.
    expect((rooms.rooms.get(roomIdOf(two))?.items.length ?? 0) - frames).toBe(2);
    const theirs = (await dana.service.sync(ids(dana, two))).proposals;
    expect(theirs).toHaveLength(2);
    expect(theirs.some(p => p.rebuilt)).toBe(false);
    // A proposal this device does not hold is named without harm.
    await adam.service.propose({ ...ids(adam, two), bundle, rebuiltFrom: 'ab'.repeat(16) });
  });

  it('gives up a proposal whose chunk gero-sync will never take, and says it must be built again', async () => {
    const [adam, dana] = await devices(three);
    // A chunk posted again after a lost answer counted twice: the last one is over the limit.
    let posts = 0;
    rooms.fault = (device, method) => (device === adam.name && method === 'POST' && ++posts === 3 ? new FakeRoomsError(422, 'limit_exceeded', { limit: 'chunkPerProposal' }) : undefined);
    const proposed = await proposeBy(adam, three, big3);
    expect(proposed).toMatchObject({ uploadFailed: true, unsent: 0, sendError: 'limit_exceeded' });
    rooms.fault = undefined;
    const before = rooms.rooms.get(roomIdOf(three))?.items.length;
    await adam.service.sync(ids(adam, three));
    // Nothing more is sent for it, and the other owners only ever see it as incomplete.
    expect(rooms.rooms.get(roomIdOf(three))?.items.length).toBe(before);
    expect((await dana.service.sync(ids(dana, three))).proposals[0]).toMatchObject({ status: 'incomplete' });
  });
});

describe('the room is the manifest\'s', () => {
  it('leaves the old room and drops its proposals when the vault was set up again with the same owners', async () => {
    const [adam] = await devices(two);
    await proposeBy(adam, two, spend2);
    const oldRoom = roomIdOf(two);
    expect(rooms.rooms.get(oldRoom)?.members.has(adam.name)).toBe(true);
    // The same keys, so the same vault id; another first manifest, so another room.
    const again = newManifest({ vault: two.vault, network: 'preprod', owners: two.people.map((p, i) => ({ vaultKeys: p.vaultKeys, devices: [two.devices[i].binding] })), revisedAt: VECTOR_REVISED_AT + 3600 });
    const newRoom = roomOfFirstManifest(again).roomId;
    expect(newRoom).not.toBe(oldRoom);
    adam.records.set(two.id, await recordFor(two, 0, again));
    const listing = await adam.service.sync(ids(adam, two));
    expect(listing).toMatchObject({ room: { available: true }, proposals: [] });
    expect(rooms.rooms.has(oldRoom)).toBe(false);
    expect(rooms.rooms.get(newRoom)?.members.has(adam.name)).toBe(true);
    expect(adam.kv.map.get(`${ROOM_PREFIX}${two.id}`)).toMatchObject({ roomId: newRoom, cursor: 0 });
  });
});

describe('bounds', () => {
  it('signs only the transaction the page reviewed', async () => {
    const [adam, dana] = await devices(two);
    const { proposalId } = await proposeBy(adam, two, spend2);
    await dana.service.sync(ids(dana, two));
    expect(await code(dana.service.sign({ ...ids(dana, two), proposalId, txId: 'ab'.repeat(32), password: RIGHT }))).toBe('INVALID_INPUT');
    expect(await code(dana.service.sign({ ...ids(dana, two), proposalId, password: RIGHT }))).toBe('INVALID_INPUT');
    expect(dana.signs).toBe(0);
  });

  it('hands a PassKey wallet\'s root key bytes to the signing flow and wipes them, however the request ends', async () => {
    const [adam, dana] = await devices(two);
    const { proposalId } = await proposeBy(adam, two, spend2);
    await dana.service.sync(ids(dana, two));
    const bytes = Array.from({ length: 96 }, (_, i) => i + 1);
    const signed = await dana.service.sign({ ...ids(dana, two), proposalId, txId: spend2.bundle.txId, privateKeyBytes: bytes });
    expect(signed.signed).toHaveLength(2);
    expect(dana.signs).toBe(1);
    expect(bytes.every(b => b === 0)).toBe(true);
    // Refused before the flow is reached (another transaction than the one reviewed): wiped all the same.
    const refusedBytes = Array.from({ length: 96 }, () => 7);
    expect(await code(dana.service.sign({ ...ids(dana, two), proposalId, txId: 'ab'.repeat(32), privateKeyBytes: refusedBytes }))).toBe('INVALID_INPUT');
    expect(refusedBytes.every(b => b === 0)).toBe(true);
    // Nothing of the key is kept with the proposal.
    expect(JSON.stringify([...dana.kv.map.values()])).not.toContain('[1,2,3,4,5,6,7,8');
  });

  it('keeps no more nonces than a proposal can have frames, and takes nothing beyond', async () => {
    const [adam, dana] = await devices(two);
    const { proposalId } = await proposeBy(adam, two, spend2);
    // The proposer's device floods the proposal with distinct, valid frames.
    for (let i = 0; i < MAX_PROPOSAL_NONCES; i++) rooms.inject(roomIdOf(two), frameBy(two, adam.device, proposalId, origin => cancelFrameOf(origin, fixedRandom(`flood ${i}`))));
    await dana.service.sync(ids(dana, two));
    const stored = dana.kv.map.get(`${PROPOSAL_PREFIX}${two.id}:${proposalId}`) as { nonces: string[] };
    expect(stored.nonces).toHaveLength(MAX_PROPOSAL_NONCES);
    expect(dana.logs.filter(l => l.includes('nonces_full'))).toHaveLength(3);
  }, 30_000);

  it('reads a long log over several pulls', async () => {
    const [adam, dana] = await devices(two);
    await proposeBy(adam, two, spend2);
    rooms.pageSize = 1;
    for (let i = 0; i < MAX_PAGES_PER_PULL + 5; i++) rooms.inject(roomIdOf(two), { proposalId: 'ab'.repeat(16), kind: 'sign', frame: 'AAAA' });
    const cursor = () => (dana.kv.map.get(`${ROOM_PREFIX}${two.id}`) as { cursor: number; syncedAt?: number });
    await dana.service.sync(ids(dana, two));
    expect(cursor().cursor).toBe(MAX_PAGES_PER_PULL);
    expect(cursor().syncedAt).toBeUndefined();
    await dana.service.sync(ids(dana, two));
    expect(cursor().cursor).toBe(MAX_PAGES_PER_PULL + 8);
    expect(cursor().syncedAt).toBe(clock);
  });
});

describe('a worker stopped part way (review findings)', () => {
  /** A promise that never settles: the worker stopped at this await. */
  const stop = () => new Promise<never>(() => undefined);
  async function until(condition: () => boolean, what: string): Promise<void> {
    for (let i = 0; i < 5000; i++) {
      if (condition()) return;
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    throw new Error(`never: ${what}`);
  }

  it('resumes an upload from the next frame, posting none twice', async () => {
    // The worker stops while gero-sync takes the proposer's own signature, after the freeze and
    // every chunk were taken; a restart goes on from there.
    const original = rooms.transport.bind(rooms);
    let stopAtSign = true;
    let stopped = false;
    rooms.transport = device => {
      const t = original(device);
      return {
        send: (method, path, body) => {
          if (!(stopAtSign && method === 'POST' && (body as { kind?: string } | undefined)?.kind === 'sign')) return t.send(method, path, body);
          stopped = true;
          return stop();
        },
      } as RoomTransport;
    };
    const [adam] = await devices(three);
    void proposeBy(adam, three, big3);
    const items = () => rooms.rooms.get(roomIdOf(three))?.items ?? [];
    await until(() => stopped, 'the upload reached the signature');
    const chunks = items().filter(i => i.kind === 'chunk').length;
    expect(chunks).toBeGreaterThan(1);

    stopAtSign = false;
    adam.restart();
    await adam.service.sync(ids(adam, three));
    const kinds = items().map(i => i.kind);
    expect(kinds.filter(k => k === 'freeze')).toHaveLength(1);
    expect(kinds.filter(k => k === 'chunk')).toHaveLength(chunks);
    expect(kinds.filter(k => k === 'sign')).toHaveLength(1);
  });

  it('keeps a downloaded proposal readable when it stops right after its chunks were let go', async () => {
    const [adam, dana] = await devices(three);
    await proposeBy(adam, three, big3);
    // Dana's worker stops at the first proposal write that follows her device deleting the chunks.
    const kv = dana.kv;
    const { remove, set } = kv;
    let chunksGone = false;
    kv.remove = async key => {
      await remove(key);
      if (key.startsWith(CHUNK_PREFIX)) chunksGone = true;
    };
    kv.set = async (key, value) => (chunksGone && key.startsWith(PROPOSAL_PREFIX) ? stop() : set(key, value));
    void dana.service.sync(ids(dana, three));
    await until(() => chunksGone, 'the chunks were let go');
    kv.remove = remove;
    kv.set = set;

    dana.restart();
    const [p] = (await dana.service.sync(ids(dana, three))).proposals;
    expect(p).toMatchObject({ status: 'open', txId: big3.bundle.txId });
    const detail = await dana.service.get({ ...ids(dana, three), proposalId: p.proposalId });
    expect(detail.bundleText).toBe(big3.text);
  });
});

describe('DRep key announcements (GV-93)', () => {
  const drepKeyOf = (owner: number) => Ed25519PrivateKey.fromNormalBytes(fixedBytes(`drep key ${owner}`));

  /** Owner `owner`'s DRep key announcement, as the wallet's worker makes it. */
  function announcementBy(room: TestRoom, owner: number, vaultId = room.id): string {
    const p = room.people[owner];
    const drep = drepKeyOf(owner);
    const body = { network: 'preprod' as const, vaultId, credential: p.credential, drepKey: drep.toPublic().hex() };
    const digest = drepKeyDigest(body);
    const attestation = cip8AttestationOf(p.signer, p.credential, { kind: 'drepKey', digest, network: 'preprod' });
    return encodeDRepKeyAnnouncement({ ...body, attestation, possession: drep.sign(HexBlob(digest)).hex() });
  }

  /** The device's wallet shared its owner's key: the record holds it and its announcement. */
  function sharedOn(d: HarnessDevice, room: TestRoom): void {
    const credential = room.people[d.owner].credential;
    const record = d.records.get(room.id);
    if (!record) throw new Error('no record');
    d.records.set(room.id, { ...record, drep: { keys: { [credential]: drepKeyOf(d.owner).toPublic().hex() }, announcements: { [credential]: announcementBy(room, d.owner) } } });
  }

  const announceFrom = (room: TestRoom, device: RoomDevice, hex: string, label: string) =>
    frameBy(room, device, bytesToHex(fixedBytes(label, 16)), origin => announceFrameOf(origin, hexToBytes(hex) as Uint8Array, fixedRandom(label)));

  it('sends this owner\u2019s key to the room, and the co-owner\u2019s device keeps it and is told', async () => {
    const [adam, dana] = await devices(two);
    sharedOn(adam, two);
    expect(await adam.service.announceDRepKey(ids(adam, two))).toEqual({ posted: true });
    expect(rooms.rooms.get(roomIdOf(two))?.items.map(i => i.kind)).toEqual(['announce']);
    // gero-sync learns neither the owner nor the key: the frame is sealed for the room.
    const sent = JSON.stringify(rooms.calls);
    expect(sent).not.toContain(two.people[0].credential);
    expect(sent).not.toContain(drepKeyOf(0).toPublic().hex());

    const lookup = await dana.service.forPush(roomIdOf(two), 1);
    expect(lookup).toMatchObject({ kind: 'drepKey', vaultId: two.id, proposalId: '', who: 'Adam', needsMe: true });
    expect(dana.records.get(two.id)?.drep?.keys[two.people[0].credential]).toBe(drepKeyOf(0).toPublic().hex());
    // It belongs to no proposal.
    expect((await dana.service.list(ids(dana, two))).proposals).toEqual([]);

    // Adam's own device reads its frame back and tells nobody; sending again changes nothing.
    await adam.service.sync(ids(adam, two));
    expect(await adam.service.forPush(roomIdOf(two), 1)).toBeNull();
    await adam.service.announceDRepKey(ids(adam, two));
    expect(await dana.service.forPush(roomIdOf(two), 2)).toBeNull();
  });

  it('stops asking this owner once their own key is in', async () => {
    const [adam, dana] = await devices(two);
    sharedOn(adam, two);
    sharedOn(dana, two);
    await adam.service.announceDRepKey(ids(adam, two));
    expect(await dana.service.forPush(roomIdOf(two), 1)).toMatchObject({ kind: 'drepKey', needsMe: false });
  });

  it('refuses a key a device posts for another owner, and one made for another vault', async () => {
    const [adam, dana] = await devices(two);
    await adam.service.sync(ids(adam, two));
    rooms.inject(roomIdOf(two), announceFrom(two, dana.device, announcementBy(two, 0), 'relayed for adam'));
    rooms.inject(roomIdOf(two), announceFrom(two, dana.device, announcementBy(two, 1, 'ee'.repeat(32)), 'another vault'));
    await adam.service.sync(ids(adam, two));
    expect(adam.records.get(two.id)?.drep).toBeUndefined();
    expect(adam.logs.some(l => l.includes('NOT_BOUND') && l.includes('announce_other_owner'))).toBe(true);
    expect(adam.logs.some(l => l.includes('DREP_KEY_INVALID'))).toBe(true);
    expect(await adam.service.forPush(roomIdOf(two), 2)).toBeNull();
  });

  it('has nothing to send before this owner shared a key', async () => {
    const [adam] = await devices(two);
    expect(await code(adam.service.announceDRepKey(ids(adam, two)))).toBe('NOT_READY');
    expect(rooms.rooms.get(roomIdOf(two))?.items ?? []).toEqual([]);
  });
});

describe('notifications switched off for a vault (GV-35)', () => {
  it('still answers a push, quietly, for an event this owner switched off', async () => {
    const [adam, dana] = await devices(two);
    const record = dana.records.get(two.id);
    if (!record) throw new Error('no record');
    dana.records.set(two.id, { ...record, notifications: { proposed: false } });
    await proposeBy(adam, two, spend2);
    expect(await dana.service.forPush(roomIdOf(two), 1)).toMatchObject({ kind: 'proposed', muted: true });
  });

  it('keeps every other event loud', async () => {
    const [adam, dana] = await devices(two);
    const record = dana.records.get(two.id);
    if (!record) throw new Error('no record');
    dana.records.set(two.id, { ...record, notifications: { sent: false } });
    await proposeBy(adam, two, spend2);
    const lookup = await dana.service.forPush(roomIdOf(two), 1);
    expect(lookup?.kind).toBe('proposed');
    expect(lookup?.muted).toBeUndefined();
  });
});

describe('removing a vault from a wallet (GV-90)', () => {
  const memberOf = (d: HarnessDevice, room: TestRoom) => rooms.rooms.get(roomIdOf(room))?.members.has(d.name) ?? false;

  it('cancels this owner\u2019s open proposals for every owner, removes the vault, then leaves the room', async () => {
    const [adam, dana] = await devices(two);
    await proposeBy(adam, two, spend2);
    await dana.service.sync(ids(dana, two));
    expect(memberOf(adam, two)).toBe(true);

    expect(await adam.service.leave(ids(adam, two))).toEqual({ cancelled: 1, left: true });
    expect(adam.records.has(two.id)).toBe(false);
    expect(memberOf(adam, two)).toBe(false);
    expect((await dana.service.sync(ids(dana, two))).proposals[0].cancelled).toBe(true);

    // A later sync of the device never joins the room again, so no push reaches it.
    await adam.service.syncAll();
    expect(memberOf(adam, two)).toBe(false);
  });

  it('cancels nothing of a co-owner\u2019s proposal', async () => {
    const [adam, dana] = await devices(two);
    await proposeBy(dana, two, spend2);
    await adam.service.sync(ids(adam, two));
    expect(await adam.service.leave(ids(adam, two))).toEqual({ cancelled: 0, left: true });
    expect((await dana.service.sync(ids(dana, two))).proposals[0].cancelled).toBe(false);
  });

  it('removes nothing while a cancel cannot reach the room, and sends it on the next try', async () => {
    const [adam, dana] = await devices(two);
    await proposeBy(adam, two, spend2);
    await dana.service.sync(ids(dana, two));
    rooms.fault = (_device, method) => (method === 'POST' ? new FakeRoomsError(503, 'unavailable') : undefined);
    expect(await code(adam.service.leave(ids(adam, two)))).toBe('UNSENT');
    expect(adam.records.has(two.id)).toBe(true);
    expect(memberOf(adam, two)).toBe(true);

    rooms.fault = undefined;
    expect(await adam.service.leave(ids(adam, two))).toEqual({ cancelled: 1, left: true });
    expect((await dana.service.sync(ids(dana, two))).proposals[0].cancelled).toBe(true);
  });

  it('removes a vault with no room here, with nothing to cancel', async () => {
    const adam = await makeDevice(rooms, now, two, 0, two.devices[0], { manifest: null });
    expect(await adam.service.leave(ids(adam, two))).toEqual({ cancelled: 0, left: true });
    expect(adam.records.has(two.id)).toBe(false);
  });
});

describe('a closed request keeps its record (GV-112)', () => {
  const recordKeys = (d: HarnessDevice) => [...d.kv.map.keys()].filter(k => k.startsWith(RECORD_PREFIX));
  const stored = (d: HarnessDevice, proposalId: string) => d.kv.map.get(`${RECORD_PREFIX}${two.id}:${proposalId}`) as RequestRecord | undefined;
  // Only what a row reads of the spend context: the threshold, the owners and this wallet's own credential.
  const context = (owner: number) => ({ threshold: 2, owners: two.people.map(p => p.credential), self: { credential: two.people[owner].credential } }) as unknown as Pick<VaultSpendContext, 'threshold' | 'owners' | 'self'>;
  const names = (credential: string) => NAMES[two.people.findIndex(p => p.credential === credential)] ?? credential.slice(0, 8);
  const t = (key: string) => key;

  /** Adam proposes and signs, Dana signs, Adam submits: the transaction "went on chain". */
  async function confirmedRequest(): Promise<{ adam: HarnessDevice; dana: HarnessDevice; proposalId: string; expiresAt: number }> {
    const [adam, dana] = await devices(two);
    const { proposalId, expiresAt } = await proposeBy(adam, two, spend2, 'Q4 payroll');
    await dana.service.sync(ids(dana, two));
    await signIn(dana, two, proposalId, RIGHT);
    await adam.service.sync(ids(adam, two));
    await adam.service.markSubmitted({ ...ids(adam, two), proposalId });
    await dana.service.sync(ids(dana, two));
    return { adam, dana, proposalId, expiresAt: expiresAt as number };
  }

  it('prunes a confirmed request after the retention, and History and the export still name its memo, proposer and signers', async () => {
    const { adam, dana, proposalId, expiresAt } = await confirmedRequest();
    // Within the retention nothing changes: the request is still held whole.
    clock = expiresAt * 1000 + 1000;
    await dana.service.syncAll();
    expect(dana.kv.map.has(`${PROPOSAL_PREFIX}${two.id}:${proposalId}`)).toBe(true);
    expect(recordKeys(dana)).toEqual([]);

    clock = expiresAt * 1000 + PROPOSAL_RETENTION_MS + 60_000;
    await dana.service.syncAll();
    // The working data is gone: the proposal, its bundle and its chunks.
    expect([...dana.kv.map.keys()].filter(k => k.startsWith(PROPOSAL_PREFIX) || k.startsWith(BUNDLE_PREFIX) || k.startsWith(CHUNK_PREFIX))).toEqual([]);
    expect(recordKeys(dana)).toEqual([`${RECORD_PREFIX}${two.id}:${proposalId}`]);

    const listing = await dana.service.list(ids(dana, two));
    expect(listing.proposals).toEqual([]);
    expect(listing.records).toHaveLength(1);
    expect(listing.records[0]).toMatchObject({ proposalId, archived: true, status: 'open', txId: spend2.bundle.txId, memo: 'Q4 payroll', proposer: two.people[0].credential, submitted: true, submittedHere: false });
    expect([...listing.records[0].signed].sort()).toEqual(two.people.map(p => p.credential).sort());

    // History: the row of the transaction is named by the memo, and says who proposed and signed.
    const byTx = historyProposalsOf(listing);
    const proposal = byTx.get(spend2.bundle.txId);
    expect(proposal).toMatchObject({ proposalId, memo: 'Q4 payroll', proposer: two.people[0].credential });
    expect(historyRow({ txHash: spend2.bundle.txId }, undefined, false, proposal, { vault: 'Ops', wallet: 'Main' }, t).title).toBe(displayLabel('Q4 payroll'));

    // The ledger export of that row, Gero CSV and JSON, with memos and approvers asked for.
    const history = [{ txHash: spend2.bundle.txId, blockHeight: 100, blockTime: 1_700_000_000 }];
    const rows = exportRows(history, new Map(), byTx, 200, { memos: true, approvers: true }, names);
    expect(rows[0]).toMatchObject({ memo: 'Q4 payroll', proposer: 'Adam' });
    expect([...(rows[0].approvers ?? [])].sort()).toEqual(['Adam', 'Dana']);
    const csv = geroCsv(rows, two.id, { memos: true, approvers: true }).split('\r\n');
    const cells = csv[1].split(',');
    expect(cells[GERO_CSV_HEADER.indexOf('memo')]).toBe('Q4 payroll');
    expect(cells[GERO_CSV_HEADER.indexOf('proposer')]).toBe('Adam');
    expect(cells[GERO_CSV_HEADER.indexOf('approvers')].split('; ').sort()).toEqual(['Adam', 'Dana']);
    const json = JSON.parse(geroJson(rows, { vaultId: two.id, network: 'preprod', exportedAt: clock, tipHeight: 200 }, { memos: true, approvers: true })) as { rows: { memo?: string; proposer?: string; approvers?: string[] }[] };
    expect(json.rows[0]).toMatchObject({ memo: 'Q4 payroll', proposer: 'Adam' });
    expect(json.rows[0].approvers?.sort()).toEqual(['Adam', 'Dana']);
    // Not asked for: not written.
    expect(exportRows(history, new Map(), byTx, 200, { memos: false, approvers: false }, names)[0]).not.toHaveProperty('memo');

    // Its page opens from the record: who signed, nothing to sign or send.
    const detail = await dana.service.get({ ...ids(dana, two), proposalId });
    expect(detail).toMatchObject({ archived: true, memo: 'Q4 payroll', witnessFiles: [] });
    expect(detail).not.toHaveProperty('bundleText');
    expect(await code(signIn(dana, two, proposalId, RIGHT))).toBe('NOT_FOUND');
    expect(await code(dana.service.cancel({ ...ids(dana, two), proposalId }))).toBe('NOT_FOUND');

    // Adam's device keeps its own record, with its own signature marked as made here.
    clock = expiresAt * 1000 + PROPOSAL_RETENTION_MS + 60_000;
    await adam.service.syncAll();
    expect(stored(adam, proposalId)).toMatchObject({ proposedHere: true, closedAs: 'past_validity', submitted: { here: true } });
  });

  it('records who acted from which device, and when this device saw it', async () => {
    const { dana, proposalId, expiresAt } = await confirmedRequest();
    clock = expiresAt * 1000 + PROPOSAL_RETENTION_MS + 60_000;
    await dana.service.syncAll();
    const record = stored(dana, proposalId) as RequestRecord;
    const adamDevice = two.devices[0].binding.deviceId;
    const danaDevice = two.devices[1].binding.deviceId;
    expect(record.proposer).toEqual({ credential: two.people[0].credential, deviceId: adamDevice });
    expect(record.signers.map(s => ({ credential: s.credential, deviceId: s.deviceId, via: s.via }))).toEqual([
      { credential: two.people[0].credential, deviceId: adamDevice, via: 'room' },
      { credential: two.people[1].credential, deviceId: danaDevice, via: 'own' },
    ]);
    expect(record.submitted).toMatchObject({ here: false, deviceId: adamDevice });
    expect(record.signers.every(s => typeof s.at === 'number')).toBe(true);
    expect(record.recordedAt).toBe(clock);
  });

  it('keeps no content key, room token, envelope key, bundle or witness file in a record', async () => {
    const { dana, proposalId, expiresAt } = await confirmedRequest();
    const working = dana.kv.map.get(`${PROPOSAL_PREFIX}${two.id}:${proposalId}`) as { freeze: { contentKey: string }; witnesses: { file: string }[] };
    const room = dana.kv.map.get(`${ROOM_PREFIX}${two.id}`) as { roomToken: string; envelopeKey: string };
    const bundleText = dana.kv.map.get(`${BUNDLE_PREFIX}${two.id}:${proposalId}`) as string;
    clock = expiresAt * 1000 + PROPOSAL_RETENTION_MS + 60_000;
    await dana.service.syncAll();
    const record = stored(dana, proposalId) as RequestRecord;
    const text = JSON.stringify(record);
    expect(text).not.toContain(working.freeze.contentKey);
    expect(text).not.toContain(room.roomToken);
    expect(text).not.toContain(room.envelopeKey);
    expect(text).not.toContain(spend2.bundle.bodyCbor);
    expect(bundleText.length).toBeGreaterThan(0);
    for (const w of working.witnesses) expect(text).not.toContain(w.file);
    expect(Object.keys(record).sort()).toEqual(['closedAs', 'expiresAt', 'firstSeenAt', 'inputs', 'memo', 'proposalId', 'proposedHere', 'proposer', 'recordedAt', 'rejects', 'signers', 'submitted', 'txId', 'updatedAt', 'v', 'vaultId']);
  });

  it('keeps an expired request and a cancelled one that never reached the chain, and lists them under closed requests', async () => {
    const [adam, dana] = await devices(two);
    const expired = await proposeBy(adam, two, spend2, 'Never sent');
    const other = await testSpend(two, { lovelace: 4_000_000n, seed: 5 });
    const cancelled = await proposeBy(adam, two, other, 'Changed my mind');
    await dana.service.sync(ids(dana, two));
    await dana.service.reject({ ...ids(dana, two), proposalId: expired.proposalId, reason: 'declined_by_owner' });
    await adam.service.cancel({ ...ids(adam, two), proposalId: cancelled.proposalId });
    await dana.service.sync(ids(dana, two));

    clock = Math.max(expired.expiresAt as number, cancelled.expiresAt as number) * 1000 + PROPOSAL_RETENTION_MS + 60_000;
    await dana.service.syncAll();
    const listing = await dana.service.list(ids(dana, two));
    expect(listing.proposals).toEqual([]);
    expect(listing.records.map(r => r.proposalId).sort()).toEqual([expired.proposalId, cancelled.proposalId].sort());
    expect(stored(dana, expired.proposalId)).toMatchObject({ closedAs: 'past_validity', rejects: [{ credential: two.people[1].credential, reason: 'declined_by_owner', deviceId: two.devices[1].binding.deviceId }] });
    expect(stored(dana, cancelled.proposalId)).toMatchObject({ closedAs: 'cancelled', cancelled: { credential: two.people[0].credential, deviceId: two.devices[0].binding.deviceId } });

    // The inbox: the chain holds neither transaction, so one is expired and the other cancelled; both closed, with nothing to do.
    const chain = { confirmed: new Set<string>(), utxoRefs: new Set(spend2.bundle.inputs.map(i => `${i.txId}#${i.index}`)) };
    const rows = listing.records.map(view => proposalRow(view, context(1), clock, chain));
    const byId = new Map(rows.map(r => [r.view.proposalId, r]));
    expect(byId.get(expired.proposalId)?.state).toBe('expired');
    expect(byId.get(cancelled.proposalId)?.state).toBe('cancelled');
    expect(rows.every(r => r.closed && !r.canSign && !r.canSubmit && !r.needsMe && rowAction(r) === 'view')).toBe(true);
    expect(filterRows(rows, 'closed')).toHaveLength(2);
    expect(filterRows(rows, 'all')).toHaveLength(0);
    expect(filterRows(rows, 'needsMe')).toHaveLength(0);
    // Not on chain: no History row can match them, but a record of a confirmed one would.
    expect(historyProposalsOf({ proposals: [], records: listing.records }).size).toBe(2);
  });

  it('lists a proposal held and its record once, the proposal first (a worker stopped between the two writes)', async () => {
    const { dana, proposalId, expiresAt } = await confirmedRequest();
    const working = dana.kv.map.get(`${PROPOSAL_PREFIX}${two.id}:${proposalId}`);
    clock = expiresAt * 1000 + PROPOSAL_RETENTION_MS + 60_000;
    await dana.service.syncAll();
    // The record was written and the worker stopped before the working data went.
    const first = stored(dana, proposalId);
    dana.kv.map.set(`${PROPOSAL_PREFIX}${two.id}:${proposalId}`, working);
    const listing = await dana.service.list(ids(dana, two));
    expect(listing.proposals.map(p => p.proposalId)).toEqual([proposalId]);
    expect(listing.records).toEqual([]);
    clock += 60_000;
    await dana.service.syncAll();
    expect((await dana.service.list(ids(dana, two))).records.map(r => r.proposalId)).toEqual([proposalId]);
    // The record kept wins: written again, nothing of it changes.
    expect(stored(dana, proposalId)).toEqual(first);
  });

  it('removes the records with the vault, unless the owner keeps them', async () => {
    const { adam, proposalId, expiresAt } = await confirmedRequest();
    clock = expiresAt * 1000 + PROPOSAL_RETENTION_MS + 60_000;
    await adam.service.syncAll();
    expect(recordKeys(adam)).toHaveLength(1);
    const record = adam.records.get(two.id) as VaultRecord;

    expect(await code(adam.service.leave({ ...ids(adam, two), keepRecords: 'yes' }))).toBe('INVALID_INPUT');
    expect(await adam.service.leave({ ...ids(adam, two), keepRecords: true })).toEqual({ cancelled: 0, left: true });
    expect(recordKeys(adam)).toHaveLength(1);
    // A later sync of the device does not drop what the owner kept.
    await adam.service.syncAll();
    expect(recordKeys(adam)).toHaveLength(1);

    // Added back: shown again.
    adam.records.set(two.id, record);
    expect((await adam.service.list(ids(adam, two))).records.map(r => r.proposalId)).toEqual([proposalId]);

    // Removed again without keeping them: gone.
    expect(await adam.service.leave(ids(adam, two))).toEqual({ cancelled: 0, left: true });
    expect(recordKeys(adam)).toEqual([]);
  });

  it('records every request still held when the vault is removed with its records kept, through a room leave retried later', async () => {
    const { dana, proposalId } = await confirmedRequest();
    // Dana's own open request too: removing cancels it, and it is recorded as cancelled.
    const open = await proposeBy(dana, two, await testSpend(two, { lovelace: 3_000_000n, seed: 7 }), 'Still open');
    rooms.fault = (_device, method) => (method === 'DELETE' ? new FakeRoomsError(503, 'unavailable') : undefined);
    expect(await dana.service.leave({ ...ids(dana, two), keepRecords: true })).toMatchObject({ left: false });
    expect(dana.kv.map.get(`${ROOM_PREFIX}${two.id}`)).toMatchObject({ keepRecords: true });
    rooms.fault = undefined;
    await dana.service.syncAll();
    expect(dana.kv.map.has(`${ROOM_PREFIX}${two.id}`)).toBe(false);
    expect(recordKeys(dana).sort()).toEqual([`${RECORD_PREFIX}${two.id}:${proposalId}`, `${RECORD_PREFIX}${two.id}:${open.proposalId}`].sort());
    expect(stored(dana, open.proposalId)).toMatchObject({ closedAs: 'cancelled', memo: 'Still open' });
    // Sent, its validity not passed yet: how it stood when the vault was removed. The chain says the rest.
    expect(stored(dana, proposalId)).toMatchObject({ closedAs: 'vault_removed', submitted: { here: false } });
  });

  it('never lets the room\u2019s old frames open a recorded request again, or hide or overwrite its record (review finding)', async () => {
    const { adam, dana, proposalId, expiresAt } = await confirmedRequest();
    clock = expiresAt * 1000 + PROPOSAL_RETENTION_MS + 60_000;
    await dana.service.syncAll();
    const kept = stored(dana, proposalId);
    const record = dana.records.get(two.id) as VaultRecord;
    // Removed with the records kept, then added back: the room is read again from the start, and
    // gero-sync still serves the request's freeze, chunk and signatures.
    await dana.service.leave({ ...ids(dana, two), keepRecords: true });
    dana.records.set(two.id, record);
    const listing = await dana.service.sync(ids(dana, two));
    expect(rooms.rooms.get(roomIdOf(two))?.items.some(i => i.proposalId === proposalId && i.kind === 'freeze')).toBe(true);
    expect(listing.proposals).toEqual([]);
    expect(listing.records.map(r => r.proposalId)).toEqual([proposalId]);
    // A late frame alone (Adam's device signs it again) hides nothing either.
    rooms.inject(roomIdOf(two), frameBy(two, adam.device, proposalId, origin => cancelFrameOf(origin, fixedRandom('late cancel'))));
    expect((await dana.service.sync(ids(dana, two))).records.map(r => r.proposalId)).toEqual([proposalId]);
    clock += PROPOSAL_RETENTION_MS * 2;
    await dana.service.syncAll();
    expect(stored(dana, proposalId)).toEqual(kept);
  });

  it('keeps the records when the worker stops part way through a removal that kept them (review finding)', async () => {
    const { dana, expiresAt } = await confirmedRequest();
    clock = expiresAt * 1000 + PROPOSAL_RETENTION_MS + 60_000;
    await dana.service.syncAll();
    // The device's wallet list cannot be read right after the vault was removed: the leave stops there.
    let failing = false;
    const walletIds = async () => {
      if (failing) throw new Error('wallets unreadable');
      return [dana.walletId];
    };
    const again = await makeDevice(rooms, now, two, 1, two.devices[1], { deps: { vaults: { walletIds, list: async id => (id === dana.walletId ? [...dana.records.values()] : []), get: async (id, v) => (id === dana.walletId ? dana.records.get(v) : undefined), update: async () => undefined, remove: async (_id, v) => { dana.records.delete(v); failing = true; } } } });
    for (const [k, v] of dana.kv.map) again.kv.map.set(k, v);
    again.records.clear();
    await expect(again.service.leave({ ...ids(again, two), keepRecords: true })).rejects.toThrow();
    failing = false;
    await again.service.syncAll();
    expect([...again.kv.map.keys()].filter(k => k.startsWith(RECORD_PREFIX))).toHaveLength(1);
  });

  it('drops the records of a vault no wallet of the device holds any more', async () => {
    const { dana, expiresAt } = await confirmedRequest();
    clock = expiresAt * 1000 + PROPOSAL_RETENTION_MS + 60_000;
    await dana.service.syncAll();
    expect(recordKeys(dana)).toHaveLength(1);
    dana.records.delete(two.id);
    await dana.service.syncAll();
    expect([...dana.kv.map.keys()]).toEqual([]);
  });

  it('records the requests of a vault set up again with the same owners', async () => {
    const [adam] = await devices(two);
    const { proposalId } = await proposeBy(adam, two, spend2, 'Before the new manifest');
    const again = newManifest({ vault: two.vault, network: 'preprod', owners: two.people.map((p, i) => ({ vaultKeys: p.vaultKeys, devices: [two.devices[i].binding] })), revisedAt: VECTOR_REVISED_AT + 3600 });
    adam.records.set(two.id, await recordFor(two, 0, again));
    const listing = await adam.service.sync(ids(adam, two));
    expect(listing.proposals).toEqual([]);
    expect(listing.records.map(r => r.proposalId)).toEqual([proposalId]);
    expect(stored(adam, proposalId)).toMatchObject({ closedAs: 'room_replaced', memo: 'Before the new manifest' });
  });
});

describe('a proposer device (GV-111)', () => {
  let prop: TestRoom;
  let propSpend: TestSpend;
  beforeAll(async () => {
    prop = await testRoom(2, 2, [], [{ n: 9 }]);
    propSpend = await testSpend(prop);
  }, 120_000);

  /** The owners' devices, and the proposer device (its wallet holds the vault as owner 0 would; its device is bound as a proposer). */
  async function setup(): Promise<{ adam: HarnessDevice; dana: HarnessDevice; bookkeeper: HarnessDevice }> {
    const [adam, dana] = await Promise.all(prop.people.map((_, i) => makeDevice(rooms, now, prop, i, prop.devices[i])));
    const bookkeeper = await makeDevice(rooms, now, prop, 0, prop.proposers[0]);
    return { adam, dana, bookkeeper };
  }
  const pids = (d: HarnessDevice) => ({ walletId: d.walletId, vaultId: prop.id });

  it('prepares a request the owners receive at 0 signatures, named by the proposer, and the owners sign and submit it', async () => {
    const { adam, dana, bookkeeper } = await setup();
    expect((await bookkeeper.service.list(pids(bookkeeper))).room).toMatchObject({ available: true, proposerDevice: true, canPost: false });
    const made = await bookkeeper.service.propose({ ...pids(bookkeeper), bundle: JSON.parse(propSpend.text) as unknown, memo: 'Invoice 42' });
    expect(made).toMatchObject({ status: 'open', signed: [], preparedBy: { label: 'Proposer 9', standing: 'bound' } });
    expect(made).not.toHaveProperty('proposer');
    expect(rooms.rooms.get(roomIdOf(prop))?.items.map(i => i.kind)).toEqual(['freeze', 'chunk']);

    const seen = (await dana.service.sync(pids(dana))).proposals[0];
    expect(seen).toMatchObject({ proposalId: made.proposalId, status: 'open', memo: 'Invoice 42', signed: [], preparedBy: { deviceId: prop.proposers[0].binding.deviceId, label: 'Proposer 9', standing: 'bound' } });
    expect(seen).not.toHaveProperty('proposer');
    await signIn(dana, prop, made.proposalId);
    await adam.service.sync(pids(adam));
    const both = await signIn(adam, prop, made.proposalId);
    expect(both.signed).toHaveLength(2);
    expect(await adam.service.markSubmitted({ ...pids(adam), proposalId: made.proposalId })).toMatchObject({ submitted: true });
    // The proposer device follows its own request.
    expect((await bookkeeper.service.sync(pids(bookkeeper))).proposals[0]).toMatchObject({ signed: expect.arrayContaining(prop.people.map(p => p.credential)), submitted: true });
  });

  it('has no signing path: it signs, rejects, submits and imports nothing, and never asks the wallet to sign', async () => {
    const { bookkeeper } = await setup();
    const { proposalId, txId } = await bookkeeper.service.propose({ ...pids(bookkeeper), bundle: JSON.parse(propSpend.text) as unknown, memo: '' });
    const base = { ...pids(bookkeeper), proposalId };
    expect(await code(bookkeeper.service.sign({ ...base, txId, password: RIGHT }))).toBe('PROPOSER_DEVICE');
    expect(await code(bookkeeper.service.reject({ ...base, reason: 'declined_by_owner' }))).toBe('PROPOSER_DEVICE');
    expect(await code(bookkeeper.service.markSubmitted(base))).toBe('PROPOSER_DEVICE');
    expect(await code(bookkeeper.service.addWitness({ ...base, witnessFile: signingFileText(witnessBy(prop, 0, propSpend.bundle)) }))).toBe('PROPOSER_DEVICE');
    expect(await code(bookkeeper.service.announceDRepKey(pids(bookkeeper)))).toBe('PROPOSER_DEVICE');
    // The shared address book (GV-33) is the owners': a proposer device reads no edit right and writes nothing.
    const payee = Cardano.EnterpriseAddress.fromCredentials(Cardano.NetworkId.Testnet, { type: Cardano.CredentialType.KeyHash, hash: Hash28ByteBase16('a1'.repeat(28)) }).toAddress().toBech32();
    expect(await bookkeeper.service.addressBook(pids(bookkeeper))).toMatchObject({ canEdit: false });
    expect(await code(bookkeeper.service.setAddressBookEntry({ ...pids(bookkeeper), address: payee, label: 'Acme' }))).toBe('PROPOSER_DEVICE');
    expect(await code(bookkeeper.service.removeAddressBookEntry({ ...pids(bookkeeper), address: payee }))).toBe('PROPOSER_DEVICE');
    expect(await code(bookkeeper.service.propose({ ...pids(bookkeeper), bundle: JSON.parse(propSpend.text) as unknown, witnessFile: signingFileText(witnessBy(prop, 0, propSpend.bundle)) }))).toBe('PROPOSER_DEVICE');
    expect(bookkeeper.signs).toBe(0);
    expect(rooms.rooms.get(roomIdOf(prop))?.items.map(i => i.kind)).toEqual(['freeze', 'chunk']);
  });

  it('does not read the owners\u2019 requests, and withdraws only its own', async () => {
    const { adam, dana, bookkeeper } = await setup();
    const owners = await adam.service.propose({ ...pids(adam), bundle: JSON.parse(propSpend.text) as unknown, memo: 'Owners only' });
    expect((await bookkeeper.service.sync(pids(bookkeeper))).proposals).toEqual([]);
    expect(await code(bookkeeper.service.cancel({ ...pids(bookkeeper), proposalId: owners.proposalId }))).toBe('NOT_FOUND');

    const mine = await bookkeeper.service.propose({ ...pids(bookkeeper), bundle: JSON.parse(propSpend.text) as unknown, memo: 'Mine' });
    await dana.service.sync(pids(dana));
    // An owner's device cannot withdraw it, and a cancel an owner device posts anyway is refused.
    expect(await code(dana.service.cancel({ ...pids(dana), proposalId: mine.proposalId }))).toBe('NOT_PROPOSER');
    rooms.inject(roomIdOf(prop), frameBy(prop, prop.devices[1], mine.proposalId, origin => cancelFrameOf(origin, fixedRandom('owner cancels proposer'))));
    expect((await adam.service.sync(pids(adam))).proposals.find(p => p.proposalId === mine.proposalId)?.cancelled).toBe(false);
    expect(await bookkeeper.service.cancel({ ...pids(bookkeeper), proposalId: mine.proposalId })).toMatchObject({ cancelled: true });
    expect((await dana.service.sync(pids(dana))).proposals.find(p => p.proposalId === mine.proposalId)?.cancelled).toBe(true);
  });

  /** A freeze the proposer device signs for `proposalId`, posted to the room as another build would. */
  function proposerFreeze(proposalId: string, memo: string, recipients = wrapRecipientsOf(prop.manifest, prop.proposers[0].binding.deviceId)) {
    const origin = prop.origin(prop.proposers[0], hexToBytes(proposalId) as Uint8Array);
    const [freeze] = newProposalFrames({ origin, recipients, plaintext: new TextEncoder().encode(propSpend.text), head: { txId: propSpend.bundle.txId, bundleHash: signingBundleHash(propSpend.bundle.vaultId, propSpend.bundle.bodyCbor), expiresAt: Math.floor(clock / 1000) + 3600, memo }, contentKey: fixedBytes(`${memo} key`), random: fixedRandom(memo) });
    return frameBy(prop, prop.proposers[0], proposalId, () => freeze);
  }

  it('shows five of a proposer’s open requests on every owner device, the same five, and the rest as earlier ones close', async () => {
    const { adam, dana, bookkeeper } = await setup();
    const made: string[] = [];
    for (let i = 0; i < 5; i++) made.push((await bookkeeper.service.propose({ ...pids(bookkeeper), bundle: JSON.parse(propSpend.text) as unknown, memo: `Request ${i}` })).proposalId);
    // Its own device refuses a sixth.
    expect(await code(bookkeeper.service.propose({ ...pids(bookkeeper), bundle: JSON.parse(propSpend.text) as unknown, memo: 'One too many' }))).toBe('RATE_LIMITED');
    // A sixth posted anyway (another build) waits on the owners' devices: kept, not shown.
    const sixth = bytesToHex(fixedBytes('sixth proposal', 16));
    rooms.inject(roomIdOf(prop), proposerFreeze(sixth, 'Sixth'));
    const shownTo = async (d: HarnessDevice) => (await d.service.sync(pids(d))).proposals.map(p => p.proposalId).sort();
    expect(await shownTo(adam)).toEqual([...made].sort());
    // The proposer withdraws its first; Dana's device was offline all along and reads everything now.
    await bookkeeper.service.cancel({ ...pids(bookkeeper), proposalId: made[0] });
    const now5 = [...made.slice(1), sixth].sort();
    expect((await shownTo(dana)).filter(id => id !== made[0])).toEqual(now5);
    expect((await shownTo(adam)).filter(id => id !== made[0])).toEqual(now5);
  });

  it('asks the owners about a proposer’s shown requests only, names the proposer in a reminder, and asks nothing of the proposer device (GV-30)', async () => {
    const { adam, bookkeeper } = await setup();
    const made: string[] = [];
    for (let i = 0; i < 5; i++) made.push((await bookkeeper.service.propose({ ...pids(bookkeeper), bundle: JSON.parse(propSpend.text) as unknown, memo: `Request ${i}` })).proposalId);
    // A sixth posted anyway waits unseen on the owners' devices: the bell and the reminders do not ask for it either.
    const sixth = bytesToHex(fixedBytes('sixth, waiting unseen', 16));
    rooms.inject(roomIdOf(prop), proposerFreeze(sixth, 'Sixth'));
    await adam.service.sync(pids(adam));
    expect((await adam.service.waiting())?.map(w => w.proposalId).sort()).toEqual([...made].sort());
    await bookkeeper.service.sync(pids(bookkeeper));
    expect(await bookkeeper.service.waiting()).toEqual([]);

    clock += 24 * 60 * 60 * 1000 + 60_000;
    const told = await adam.service.reminders();
    expect(told.map(r => r.proposalId).sort()).toEqual([...made].sort());
    for (const r of told) expect(r).toMatchObject({ kind: 'waiting', who: 'Proposer 9', byProposer: true });
    expect(await bookkeeper.service.reminders()).toEqual([]);
  });

  it('never lets a proposer make someone else’s request a conflict, nor show a freeze that does not open (review findings)', async () => {
    const { adam, dana } = await setup();
    const owners = await adam.service.propose({ ...pids(adam), bundle: JSON.parse(propSpend.text) as unknown, memo: 'Owners only', witnessFile: signingFileText(witnessBy(prop, 0, propSpend.bundle)) });
    await dana.service.sync(pids(dana));
    // The proposer posts a freeze under the owners' request id.
    rooms.inject(roomIdOf(prop), proposerFreeze(owners.proposalId, 'Hijack'));
    const seen = (await dana.service.sync(pids(dana))).proposals.find(p => p.proposalId === owners.proposalId);
    expect(seen).toMatchObject({ status: 'open', memo: 'Owners only' });
    expect(dana.logs.some(l => l.includes('proposer_conflict'))).toBe(true);
    expect((await signIn(dana, prop, owners.proposalId)).signed).toHaveLength(2);
    // A freeze from the proposer that leaves an owner device out of its wraps does not open: nothing is listed.
    const junk = bytesToHex(fixedBytes('junk proposal', 16));
    rooms.inject(roomIdOf(prop), proposerFreeze(junk, 'Junk', wrapRecipientsOf(prop.manifest).filter(r => bytesToHex(r.deviceId) !== prop.devices[1].binding.deviceId)));
    expect((await dana.service.sync(pids(dana))).proposals.map(p => p.proposalId)).not.toContain(junk);
  });

  it('stays signable, marked, after the owners remove the proposer, and the removed device can post nothing more', async () => {
    const { adam, dana, bookkeeper } = await setup();
    const made = await bookkeeper.service.propose({ ...pids(bookkeeper), bundle: JSON.parse(propSpend.text) as unknown, memo: 'Before removal' });
    // Both owners' devices hold the room of the first manifest before the revision (PROTOCOL 3).
    await dana.service.sync(pids(dana));
    await adam.service.sync(pids(adam));
    const removed = nextManifestRevision(prop.manifest, { roles: { proposers: [] }, revisedAt: VECTOR_REVISED_AT + 60 });
    for (const d of [adam, dana]) d.records.set(prop.id, await recordFor(prop, d.owner, removed));
    const seen = (await dana.service.sync(pids(dana))).proposals[0];
    expect(seen).toMatchObject({ proposalId: made.proposalId, preparedBy: { standing: 'removed' } });
    expect((await signIn(dana, prop, made.proposalId)).signed).toEqual([prop.people[1].credential]);
    // A freeze it sends now is refused on the owners' devices.
    const later = bytesToHex(fixedBytes('after removal', 16));
    const removedCtx = roomContext(removed);
    const origin: FrameOrigin = { network: removedCtx.network, vaultId: removedCtx.vaultId, manifestHash: removedCtx.manifestHash, proposalId: hexToBytes(later) as Uint8Array, from: prop.proposers[0].deviceId };
    const [freeze] = newProposalFrames({ origin, recipients: wrapRecipientsOf(prop.manifest, prop.proposers[0].binding.deviceId), plaintext: new TextEncoder().encode(propSpend.text), head: { txId: propSpend.bundle.txId, bundleHash: signingBundleHash(propSpend.bundle.vaultId, propSpend.bundle.bodyCbor), expiresAt: Math.floor(clock / 1000) + 3600, memo: 'After' }, contentKey: fixedBytes('after key'), random: fixedRandom('after') });
    rooms.inject(roomIdOf(prop), frameBy(prop, prop.proposers[0], later, () => freeze, removedCtx));
    expect((await adam.service.sync(pids(adam))).proposals.map(p => p.proposalId)).toEqual([made.proposalId]);
    expect(adam.logs.some(l => l.includes('NOT_BOUND'))).toBe(true);
  });

  it('shows a request of a proposer the owners removed as from a device no longer in the vault, never as tampered (GV-113)', async () => {
    const { adam, dana, bookkeeper } = await setup();
    const made = await bookkeeper.service.propose({ ...pids(bookkeeper), bundle: JSON.parse(propSpend.text) as unknown, memo: 'Before removal' });
    await dana.service.sync(pids(dana));
    await adam.service.sync(pids(adam));
    const removed = nextManifestRevision(prop.manifest, { roles: { proposers: [] }, revisedAt: VECTOR_REVISED_AT + 60 });
    dana.records.set(prop.id, await recordFor(prop, dana.owner, removed));
    const proposed = (await dana.service.activity(pids(dana))).entries.find(e => e.proposalId === made.proposalId && e.kind === 'proposed');
    expect(proposed).toMatchObject({ proposerLabel: 'Proposer 9', proof: 'removed_device', device: { removed: true } });
    // The export still carries the frame; the verifier names why it does not check out against this manifest.
    const text = (await dana.service.exportActivity(pids(dana))).text;
    expect((await verifyActivityExport(text)).frames.find(f => f.proposalId === made.proposalId)?.verdict).toBe('unknown_device');
  });

  it('keeps the proposer and its role in the request\u2019s record (GV-112)', async () => {
    const { dana, bookkeeper } = await setup();
    const made = await bookkeeper.service.propose({ ...pids(bookkeeper), bundle: JSON.parse(propSpend.text) as unknown, memo: 'Recorded' });
    await dana.service.sync(pids(dana));
    clock = (made.expiresAt as number) * 1000 + PROPOSAL_RETENTION_MS + 60_000;
    await dana.service.syncAll();
    const record = dana.kv.map.get(`${RECORD_PREFIX}${prop.id}:${made.proposalId}`) as RequestRecord;
    expect(record.proposer).toEqual({ deviceId: prop.proposers[0].binding.deviceId, role: 'proposer', label: 'Proposer 9' });
    expect((await dana.service.list(pids(dana))).records[0]).toMatchObject({ preparedBy: { label: 'Proposer 9', standing: 'bound' } });
    expect(historyProposalsOf((await dana.service.list(pids(dana))))).toEqual(new Map([[made.txId, expect.objectContaining({ preparedBy: { label: 'Proposer 9', standing: 'bound' } })]]));
  });
});

describe('the activity log (GV-113)', () => {
  /** Adam proposes with his signature, Dana signs, Adam submits. */
  async function confirmed(): Promise<{ adam: HarnessDevice; dana: HarnessDevice; proposalId: string; expiresAt: number }> {
    const [adam, dana] = await devices(two);
    const { proposalId, expiresAt } = await proposeBy(adam, two, spend2, 'Q4 payroll');
    await dana.service.sync(ids(dana, two));
    await signIn(dana, two, proposalId);
    await adam.service.sync(ids(adam, two));
    await adam.service.markSubmitted({ ...ids(adam, two), proposalId });
    await dana.service.sync(ids(dana, two));
    return { adam, dana, proposalId, expiresAt: expiresAt as number };
  }
  const [adamDevice, danaDevice] = [0, 1];

  it('lists who proposed, signed and submitted, from which device, each backed by the signed frame it came in', async () => {
    const { dana, proposalId } = await confirmed();
    const { entries } = await dana.service.activity(ids(dana, two));
    expect(entries.map(e => [e.kind, e.credential ?? '', e.device?.deviceId ?? '', e.via ?? '', e.proof])).toEqual([
      ['proposed', two.people[0].credential, two.devices[adamDevice].binding.deviceId, '', 'signed'],
      ['signed', two.people[0].credential, two.devices[adamDevice].binding.deviceId, 'room', 'signed'],
      ['signed', two.people[1].credential, two.devices[danaDevice].binding.deviceId, 'own', 'signed'],
      // A `submitted` names no owner of its own: it is the owner its device belongs to.
      ['submitted', two.people[0].credential, two.devices[adamDevice].binding.deviceId, '', 'signed'],
    ]);
    expect(entries.every(e => e.proposalId === proposalId && e.memo === 'Q4 payroll' && e.txId === spend2.bundle.txId)).toBe(true);
    expect(entries[0].device).toMatchObject({ label: two.devices[adamDevice].binding.label, removed: false });
  });

  it('keeps the proof after the request\u2019s working data is gone, and drops it with the vault unless kept', async () => {
    const { dana, expiresAt } = await confirmed();
    clock = expiresAt * 1000 + PROPOSAL_RETENTION_MS + 60_000;
    await dana.service.syncAll();
    expect((await dana.service.activity(ids(dana, two))).entries.map(e => e.proof)).toEqual(['signed', 'signed', 'signed', 'signed']);
    await dana.service.leave(ids(dana, two));
    expect([...dana.kv.map.keys()].filter(k => k.startsWith(EVIDENCE_PREFIX))).toEqual([]);
  });

  it('shows a signature imported by file as by file, its device unknown, never as device-signed', async () => {
    const [adam] = await devices(two);
    const { proposalId } = await proposeBy(adam, two, spend2);
    await adam.service.addWitness({ ...ids(adam, two), proposalId, witnessFile: signingFileText(witnessBy(two, 1, spend2.bundle)) });
    const filed = (await adam.service.activity(ids(adam, two))).entries.find(e => e.kind === 'signed' && e.credential === two.people[1].credential);
    expect(filed).toMatchObject({ via: 'file', proof: 'file' });
    expect(filed).not.toHaveProperty('device');
  });

  it('exports a log that verifies offline against the manifest inside it, memos only when asked', async () => {
    const { dana } = await confirmed();
    const { text } = await dana.service.exportActivity({ ...ids(dana, two), memos: false });
    expect(text).not.toContain('Q4 payroll');
    expect(await verifyActivityExport(text)).toMatchObject({ manifestOk: true, ok: true, unproven: 0 });
    expect((await verifyActivityExport(text)).frames).toHaveLength(4);
    expect((await dana.service.exportActivity({ ...ids(dana, two), memos: true })).text).toContain('Q4 payroll');
    expect(await code(dana.service.exportActivity({ ...ids(dana, two), memos: 'yes' }))).toBe('INVALID_INPUT');
  });

  it('never lets an act without a device borrow another device\u2019s frame (review finding: records written before devices were)', async () => {
    const { dana, proposalId } = await confirmed();
    // As a record kept before this change: Adam's room signature names no device.
    const key = `${PROPOSAL_PREFIX}${two.id}:${proposalId}`;
    const stored = dana.kv.map.get(key) as { witnesses: { credential: string; deviceId?: string }[] };
    dana.kv.map.set(key, { ...stored, witnesses: stored.witnesses.map(w => (w.credential === two.people[0].credential ? { ...w, deviceId: undefined } : w)) });
    const adams = (await dana.service.activity(ids(dana, two))).entries.find(e => e.kind === 'signed' && e.credential === two.people[0].credential);
    expect(adams).toMatchObject({ proof: 'none' });
    expect(adams).not.toHaveProperty('device');
    const file = JSON.parse((await dana.service.exportActivity(ids(dana, two))).text) as ActivityExport;
    expect(file.requests[0].entries.find(e => e.kind === 'signed' && e.credential === two.people[0].credential)).not.toHaveProperty('frame');
  });

  it('keeps the evidence with the records when the owner keeps them, and reads the log without a room', async () => {
    const { dana } = await confirmed();
    const record = dana.records.get(two.id) as VaultRecord;
    await dana.service.leave({ ...ids(dana, two), keepRecords: true });
    expect([...dana.kv.map.keys()].filter(k => k.startsWith(EVIDENCE_PREFIX))).toHaveLength(1);
    // Added back, but its manifest not checked on this device yet: no room, and the log still reads.
    const unverified = await makeDevice(rooms, now, two, 1, two.devices[1], { verified: false });
    unverified.records.set(two.id, record);
    for (const [k, v] of dana.kv.map) unverified.kv.map.set(k, v);
    expect((await unverified.service.list(ids(unverified, two))).room).toMatchObject({ available: false, reason: 'not_verified' });
    expect((await unverified.service.activity(ids(unverified, two))).entries.map(e => e.proof)).toEqual(['signed', 'signed', 'signed', 'signed']);
  });

  it('refuses a proposal whose witness file is another owner\u2019s, so a signature is never recorded as made here (review finding)', async () => {
    const [adam] = await devices(two);
    expect(await code(adam.service.propose({ ...ids(adam, two), bundle: JSON.parse(spend2.text) as unknown, witnessFile: signingFileText(witnessBy(two, 1, spend2.bundle)) }))).toBe('WITNESS_INVALID:key_not_signer');
  });

  it('names what is wrong with an export: an altered frame, a frame of an unbound device, an act that is not the frame\u2019s', async () => {
    const { dana, proposalId } = await confirmed();
    const file = JSON.parse((await dana.service.exportActivity(ids(dana, two))).text) as ActivityExport;
    const verdicts = async (f: ActivityExport) => (await verifyActivityExport(JSON.stringify(f))).frames.map(x => x.verdict);
    const withEntry = (i: number, change: (e: ActivityExport['requests'][number]['entries'][number]) => object): ActivityExport =>
      ({ ...file, requests: [{ ...file.requests[0], entries: file.requests[0].entries.map((e, k) => (k === i ? { ...e, ...change(e) } : e)) }] });
    // One byte of the signature flipped.
    const flipped = (hex: string) => `${hex.slice(0, -2)}${hex.slice(-2) === '00' ? '01' : '00'}`;
    expect((await verdicts(withEntry(1, e => ({ frame: flipped(e.frame as string) }))))[1]).toBe('bad_signature');
    // A frame for this vault and proposal, signed by a device no manifest of the vault names.
    const stranger = await roomDevice(77, two.id, two.people[0]);
    const forged = frameBy(two, stranger, proposalId, origin => cancelFrameOf(origin, fixedRandom('stranger cancel')));
    expect((await verdicts(withEntry(3, () => ({ kind: 'cancelled', deviceId: bytesToHex(stranger.deviceId), frame: bytesToHex(encodeFrame(forged.signed)) }))))[3]).toBe('unknown_device');
    // The frame of a signature claimed as a rejection, and two entries' frames swapped.
    expect((await verdicts(withEntry(1, () => ({ kind: 'rejected' }))))[1]).toBe('mismatch');
    const swapped: ActivityExport = { ...file, requests: [{ ...file.requests[0], entries: [file.requests[0].entries[1], file.requests[0].entries[0], ...file.requests[0].entries.slice(2)].map((e, i) => ({ ...e, frame: file.requests[0].entries[i].frame })) }] };
    expect((await verdicts(swapped)).slice(0, 2)).toEqual(['mismatch', 'mismatch']);
    // Not an export, or a manifest of another vault: refused whole.
    expect(await verifyActivityExport('{}')).toMatchObject({ manifestOk: false, ok: false });
    expect(await verifyActivityExport(JSON.stringify({ ...file, vaultId: 'ab'.repeat(32) }))).toMatchObject({ manifestOk: false });
  });
});

describe('references and notes (GV-114)', () => {
  const DEPOSIT = 'de'.repeat(32);
  const names = (credential: string) => NAMES[two.people.findIndex(p => p.credential === credential)] ?? credential.slice(0, 8);

  it('carries a request\u2019s reference to every co-owner\u2019s device, its record, History and the export', async () => {
    const [adam, dana] = await devices(two);
    const { proposalId } = await adam.service.propose({ ...ids(adam, two), bundle: JSON.parse(spend2.text) as unknown, memo: 'Rent', reference: 'INV-2026-042' });
    const seen = (await dana.service.sync(ids(dana, two))).proposals[0];
    expect(seen).toMatchObject({ proposalId, memo: 'Rent', reference: 'INV-2026-042' });
    const byTx = historyProposalsOf(await dana.service.list(ids(dana, two)));
    expect(byTx.get(spend2.bundle.txId)).toMatchObject({ reference: 'INV-2026-042' });
    const rows = exportRows([{ txHash: spend2.bundle.txId, blockHeight: 1, blockTime: 1 }], new Map(), byTx, 2, { memos: true, approvers: false }, names);
    const cells = geroCsv(rows, two.id, { memos: true, approvers: false }).split('\r\n')[1].split(',');
    expect(cells[GERO_CSV_HEADER.indexOf('order_id')]).toBe('INV-2026-042');
    expect(cells[GERO_CSV_HEADER.indexOf('memo')]).toBe('Rent');
    expect(exportRows([{ txHash: spend2.bundle.txId, blockHeight: 1, blockTime: 1 }], new Map(), byTx, 2, { memos: false, approvers: false }, names)[0]).not.toHaveProperty('reference');
    // Malformed references are refused before anything is sent.
    for (const bad of [' padded', 'x'.repeat(65), 'line\nbreak', 'rtl\u202eoverride', 7]) {
      expect(await code(adam.service.propose({ ...ids(adam, two), bundle: JSON.parse(spend2.text) as unknown, reference: bad }))).toBe('INVALID_INPUT');
    }
  });

  it('lets an owner note a deposit; the co-owner\u2019s device shows it with its author, and the export carries it', async () => {
    const [adam, dana] = await devices(two);
    const note = await adam.service.addNote({ ...ids(adam, two), txId: DEPOSIT, text: '=Client refund', reference: 'RMA-7' });
    expect(note).toMatchObject({ txId: DEPOSIT, text: '=Client refund', reference: 'RMA-7', credential: two.people[0].credential, mine: true, proof: 'signed' });
    expect(note).not.toHaveProperty('pending');
    await dana.service.sync(ids(dana, two));
    const { notes } = await dana.service.notes(ids(dana, two));
    expect(notes).toEqual([expect.objectContaining({ txId: DEPOSIT, text: '=Client refund', reference: 'RMA-7', credential: two.people[0].credential, deviceId: two.devices[0].binding.deviceId, mine: false, proof: 'signed' })]);
    const byTx = notesByTxOf(notes);
    const rows = exportRows([{ txHash: DEPOSIT, blockHeight: 1, blockTime: 1 }], new Map(), new Map(), 2, { memos: true, approvers: false }, names, undefined, byTx);
    expect(rows[0].notes).toEqual([{ author: 'Adam', text: '=Client refund', reference: 'RMA-7' }]);
    // The notes cell is JSON: a note's text can never read as another note or author.
    const csv = geroCsv(rows, two.id, { memos: true, approvers: false });
    expect(csv).toContain(csvCell(JSON.stringify([{ author: 'Adam', text: '=Client refund', reference: 'RMA-7' }])));
    expect(exportRows([{ txHash: DEPOSIT, blockHeight: 1, blockTime: 1 }], new Map(), new Map(), 2, { memos: false, approvers: false }, names, undefined, byTx)[0]).not.toHaveProperty('notes');
    // gero-sync learns nothing of it: not the text, the reference or the transaction.
    const sent = JSON.stringify(rooms.calls);
    for (const secret of ['Client refund', 'RMA-7', DEPOSIT]) expect(sent).not.toContain(secret);
  });

  it('never changes a request\u2019s memo, and is refused from a proposer device', async () => {
    const [adam, dana] = await devices(two);
    const { proposalId } = await proposeBy(adam, two, spend2, 'Original memo');
    await dana.service.sync(ids(dana, two));
    await dana.service.addNote({ ...ids(dana, two), txId: spend2.bundle.txId, text: 'Paid late' });
    expect((await adam.service.sync(ids(adam, two))).proposals.find(p => p.proposalId === proposalId)?.memo).toBe('Original memo');
    expect((await adam.service.notes(ids(adam, two))).notes.map(n => n.text)).toEqual(['Paid late']);
    expect(await code(adam.service.addNote({ ...ids(adam, two), txId: 'zz', text: 'x' }))).toBe('INVALID_INPUT');
    expect(await code(adam.service.addNote({ ...ids(adam, two), txId: DEPOSIT, text: '   ' }))).toBe('INVALID_INPUT');
    const prop = await testRoom(2, 2, [], [{ n: 9 }]);
    const bookkeeper = await makeDevice(rooms, now, prop, 0, prop.proposers[0]);
    expect(await code(bookkeeper.service.addNote({ walletId: bookkeeper.walletId, vaultId: prop.id, txId: DEPOSIT, text: 'x' }))).toBe('PROPOSER_DEVICE');
  });

  it('says in a push that a co-owner commented, and opens the vault\u2019s History', async () => {
    const [adam, dana] = await devices(two);
    await dana.service.syncAll();
    await adam.service.addNote({ ...ids(adam, two), txId: DEPOSIT, text: 'Refund' });
    const push = rooms.pushes[rooms.pushes.length - 1];
    expect(push).toMatchObject({ to: dana.name });
    expect(await dana.service.forPush(push.roomId, push.seq)).toMatchObject({ kind: 'note', vaultId: two.id, who: 'Adam', needsMe: false });
  });

  it('refuses a note sent under another item kind, and keeps the first note under an id', async () => {
    const [adam, dana] = await devices(two);
    await adam.service.addNote({ ...ids(adam, two), txId: DEPOSIT, text: 'First' });
    const item = rooms.rooms.get(roomIdOf(two))?.items.find(i => i.kind === 'announce') as { proposalId: string; frame: string };
    // The same sealed note relabelled as a signature: the kind beside it disagrees with the frame.
    rooms.inject(roomIdOf(two), { proposalId: item.proposalId, kind: 'sign', frame: item.frame });
    // And repeated as it was: the first under the id counts once.
    rooms.inject(roomIdOf(two), { proposalId: item.proposalId, kind: 'announce', frame: item.frame });
    await dana.service.sync(ids(dana, two));
    expect((await dana.service.notes(ids(dana, two))).notes.map(n => n.text)).toEqual(['First']);
    expect(dana.logs.some(l => l.includes('BAD_FRAME') && l.includes('item'))).toBe(true);
  });

  it('escapes a reference and a memo that start like a formula, in Gero CSV and in Koinly', async () => {
    const byTx = new Map([[DEPOSIT, { proposalId: 'p', memo: '+SUM(1)', signed: [], reference: '=CMD()' }]]);
    const history = [{ txHash: DEPOSIT, blockHeight: 1, blockTime: 1 }];
    const rows = exportRows(history, new Map([[DEPOSIT, { txHash: DEPOSIT, kind: 'received' as const, amount: { lovelace: 1n, tokens: [] }, more: 0, fee: 0n, feeFromVault: false, inputs: [], outputs: [], left: { lovelace: 0n, tokens: [] }, arrived: { lovelace: 1n, tokens: [] } }]]), byTx, 2, { memos: true, approvers: false }, names);
    const cells = geroCsv(rows, two.id, { memos: true, approvers: false }).split('\r\n')[1].split(',');
    expect(cells[GERO_CSV_HEADER.indexOf('order_id')]).toBe("'=CMD()");
    expect(cells[GERO_CSV_HEADER.indexOf('memo')]).toBe("'+SUM(1)");
    expect(koinlyCsv(rows, { memos: true }, () => '').split('\r\n')[1]).toContain("'+SUM(1) · =CMD()");
  });

  it('keeps a note the room did not take as pending, sends it once with the next pull, and drops notes with the vault unless kept', async () => {
    const [adam, dana] = await devices(two);
    rooms.fault = (_device, method) => (method === 'POST' ? new FakeRoomsError(503, 'unavailable') : undefined);
    expect(await adam.service.addNote({ ...ids(adam, two), txId: DEPOSIT, text: 'Later' })).toMatchObject({ pending: true });
    rooms.fault = undefined;
    await adam.service.sync(ids(adam, two));
    expect((await adam.service.notes(ids(adam, two))).notes[0]).not.toHaveProperty('pending');
    await dana.service.sync(ids(dana, two));
    expect((await dana.service.notes(ids(dana, two))).notes.map(n => n.text)).toEqual(['Later']);
    // Its answer lost: gero-sync took it, and the next send of the same id is refused. One note, not two.
    const stored = [...adam.kv.map.entries()].find(([k]) => k.startsWith(NOTE_PREFIX)) as [string, Record<string, unknown>];
    const posted = rooms.rooms.get(roomIdOf(two))?.items.filter(i => i.kind === 'announce').length;
    adam.kv.map.set(stored[0], { ...stored[1], pending: rooms.rooms.get(roomIdOf(two))?.items.find(i => i.kind === 'announce')?.frame });
    await adam.service.sync(ids(adam, two));
    expect(rooms.rooms.get(roomIdOf(two))?.items.filter(i => i.kind === 'announce').length).toBe(posted);
    expect((await adam.service.notes(ids(adam, two))).notes[0]).not.toHaveProperty('pending');
    await adam.service.addNote({ ...ids(adam, two), txId: DEPOSIT, text: 'Kept' });
    await adam.service.leave(ids(adam, two));
    expect([...adam.kv.map.keys()].filter(k => k.startsWith(NOTE_PREFIX))).toEqual([]);
  });
});

describe('the shared address book (GV-33)', () => {
  const testnet = (byte: string) => Cardano.EnterpriseAddress.fromCredentials(Cardano.NetworkId.Testnet, { type: Cardano.CredentialType.KeyHash, hash: Hash28ByteBase16(byte.repeat(28)) }).toAddress().toBech32();
  const mainnet = (byte: string) => Cardano.EnterpriseAddress.fromCredentials(Cardano.NetworkId.Mainnet, { type: Cardano.CredentialType.KeyHash, hash: Hash28ByteBase16(byte.repeat(28)) }).toAddress().toBech32();
  const ACME = () => testnet('a1');
  const book = async (d: HarnessDevice, room: TestRoom) => (await d.service.addressBook({ ...ids(d, room), sync: true })).entries.map(e => [e.label, e.author]);
  /** An operation another client posts, signed by `device`. */
  const opBy = (room: TestRoom, device: RoomDevice, op: Parameters<typeof encodeAddressBookOp>[0]) =>
    frameBy(room, device, bytesToHex(crypto.getRandomValues(new Uint8Array(16))), origin => announceFrameOf(origin, encodeAddressBookOp(op), fixedRandom('op')));

  it('shares an entry with every owner, and a rename or a removal by another owner reaches the first', async () => {
    const [adam, dana] = await devices(two);
    const added = await adam.service.setAddressBookEntry({ ...ids(adam, two), address: ACME(), label: '  Acme Ltd ' });
    expect(added).toMatchObject({ available: true, canEdit: true });
    expect(added.entries).toMatchObject([{ address: ACME(), label: 'Acme Ltd', author: two.people[0].credential }]);
    expect(await book(dana, two)).toEqual([['Acme Ltd', two.people[0].credential]]);

    clock += 60_000;
    await dana.service.setAddressBookEntry({ ...ids(dana, two), address: ACME(), label: 'Acme (invoices)' });
    expect(await book(adam, two)).toEqual([['Acme (invoices)', two.people[1].credential]]);

    clock += 60_000;
    await adam.service.removeAddressBookEntry({ ...ids(adam, two), address: ACME() });
    expect(await book(dana, two)).toEqual([]);
    // gero-sync saw only announce items: nothing it can read.
    expect(new Set(rooms.rooms.get(roomIdOf(two))?.items.map(i => i.kind))).toEqual(new Set(['announce']));
  });

  it('keeps the latest change whatever order changes arrive in, and never takes one for another owner or from the future', async () => {
    const [adam, dana] = await devices(two);
    const base = { network: 'preprod' as const, vaultId: two.id, address: ACME() };
    const roomId = roomIdOf(two);
    await dana.service.syncAll();
    // Adam's later rename arrives first, his older entry after it.
    rooms.inject(roomId, opBy(two, two.devices[0], { ...base, author: two.people[0].credential, label: 'Newer', at: clock - 1_000 }));
    rooms.inject(roomId, opBy(two, two.devices[0], { ...base, author: two.people[0].credential, label: 'Older', at: clock - 5_000 }));
    // Dana's device speaking for Adam, a date ahead of this clock, another vault.
    rooms.inject(roomId, opBy(two, two.devices[1], { ...base, address: testnet('b2'), author: two.people[0].credential, label: 'Forged', at: clock }));
    rooms.inject(roomId, opBy(two, two.devices[0], { ...base, address: testnet('c3'), author: two.people[0].credential, label: 'Future', at: clock + 60 * 60_000 }));
    rooms.inject(roomId, opBy(two, two.devices[0], { ...base, vaultId: three.id, address: testnet('d4'), author: two.people[0].credential, label: 'Elsewhere', at: clock }));
    expect(await book(dana, two)).toEqual([['Newer', two.people[0].credential]]);
    expect(dana.logs.some(l => l.includes('NOT_BOUND (announce_other_owner)'))).toBe(true);
    // The one dated ahead is held, not lost: taken once this clock reaches it.
    clock += 60 * 60_000;
    expect((await book(dana, two)).map(([label]) => label).sort()).toEqual(['Future', 'Newer']);
    expect(dana.logs.some(l => l.includes('WRONG_VAULT'))).toBe(true);
    // The DRep keys are untouched by address book announcements.
    expect(dana.records.get(two.id)?.drep).toBeUndefined();
    expect(adam.logs).toEqual([]);
  });

  it('checks what a page sends', async () => {
    const [adam] = await devices(two);
    expect(await code(adam.service.setAddressBookEntry({ ...ids(adam, two), address: mainnet('a1'), label: 'Acme' }))).toBe('INVALID_INPUT');
    expect(await code(adam.service.setAddressBookEntry({ ...ids(adam, two), address: 'stake_test1nope', label: 'Acme' }))).toBe('INVALID_INPUT');
    expect(await code(adam.service.setAddressBookEntry({ ...ids(adam, two), address: ACME(), label: '\u0007' }))).toBe('INVALID_INPUT');
    expect(await code(adam.service.setAddressBookEntry({ ...ids(adam, two), address: ACME() }))).toBe('INVALID_INPUT');
    expect(rooms.rooms.get(roomIdOf(two))?.items ?? []).toEqual([]);
  });

  it('shares this owner\u2019s entries again every two weeks, so a device that joins later still gets them', async () => {
    const [adam] = await devices(two);
    await adam.service.setAddressBookEntry({ ...ids(adam, two), address: ACME(), label: 'Acme' });
    const announces = () => rooms.rooms.get(roomIdOf(two))?.items.filter(i => i.kind === 'announce').length ?? 0;
    expect(announces()).toBe(1);
    await adam.service.syncAll();
    expect(announces()).toBe(1);
    clock += ADDRESS_BOOK_RESHARE_MS;
    await adam.service.syncAll();
    expect(announces()).toBe(2);
    // gero-sync forgot the first item (retention): a device that reads only the re-share holds the same entry.
    const room = rooms.rooms.get(roomIdOf(two))!;
    room.items.splice(room.items.findIndex(i => i.kind === 'announce'), 1);
    const late = await makeDevice(rooms, now, two, 1, two.devices[1]);
    expect(await book(late, two)).toEqual([['Acme', two.people[0].credential]]);
  });

  it('keys an address typed in upper case as the same entry, and refuses a new one when the book is full', async () => {
    const [adam] = await devices(two);
    await adam.service.setAddressBookEntry({ ...ids(adam, two), address: ACME().toUpperCase(), label: 'Acme' });
    clock += 1_000;
    const renamed = await adam.service.setAddressBookEntry({ ...ids(adam, two), address: ACME(), label: 'Acme Ltd' });
    expect(renamed.entries.map(e => [e.address, e.label])).toEqual([[ACME(), 'Acme Ltd']]);

    const stored = adam.kv.map.get(`${ADDRESS_BOOK_PREFIX}${two.id}`) as { entries: unknown[] };
    const nth = (n: number) => Cardano.EnterpriseAddress.fromCredentials(Cardano.NetworkId.Testnet, { type: Cardano.CredentialType.KeyHash, hash: Hash28ByteBase16(n.toString(16).padStart(56, '0')) }).toAddress().toBech32();
    const filler = Array.from({ length: 256 - 1 }, (_, i) => ({ address: nth(i + 1), label: `E${i}`, author: two.people[0].credential, at: 1, digest: `${i}`.padStart(64, '0'), op: '' }));
    adam.kv.map.set(`${ADDRESS_BOOK_PREFIX}${two.id}`, { ...stored, entries: [...stored.entries, ...filler] });
    const posts = rooms.rooms.get(roomIdOf(two))?.items.length;
    expect(await code(adam.service.setAddressBookEntry({ ...ids(adam, two), address: testnet('fe'), label: 'One more' }))).toBe('INVALID_INPUT');
    expect(rooms.rooms.get(roomIdOf(two))?.items.length).toBe(posts);
  });

  it('tells a co-owner’s change by a silent push, and a mere re-share by a silent line with no row', async () => {
    const [adam, dana] = await devices(two);
    await dana.service.syncAll();
    await adam.service.setAddressBookEntry({ ...ids(adam, two), address: ACME(), label: 'Acme' });
    const push = rooms.pushes.filter(p => p.to === dana.name).pop()!;
    expect(await dana.service.forPush(push.roomId, push.seq)).toEqual({ kind: 'addressBook', vaultId: two.id, proposalId: '', vault: 'Ops petty cash', who: 'Adam', needsMe: false });
    expect(await dana.service.forPush(push.roomId, push.seq)).toBeNull();
    clock += ADDRESS_BOOK_RESHARE_MS;
    await adam.service.syncAll();
    const again = rooms.pushes.filter(p => p.to === dana.name).pop()!;
    expect(await dana.service.forPush(again.roomId, again.seq)).toMatchObject({ kind: 'addressBook', quiet: true });
  });

  it('takes an address book change and a comment (GV-114) from one pull, both under the item kind `announce`, and tells the comment', async () => {
    const [adam, dana] = await devices(two);
    await dana.service.syncAll();
    await adam.service.setAddressBookEntry({ ...ids(adam, two), address: ACME(), label: 'Acme' });
    await adam.service.addNote({ ...ids(adam, two), txId: 'de'.repeat(32), text: 'Refund to Acme' });
    const push = rooms.pushes.filter(p => p.to === dana.name).pop()!;
    expect(await dana.service.forPush(push.roomId, push.seq)).toMatchObject({ kind: 'note', vaultId: two.id, who: 'Adam', needsMe: false });
    expect((await dana.service.addressBook(ids(dana, two))).entries).toMatchObject([{ address: ACME(), label: 'Acme', author: two.people[0].credential }]);
    expect((await dana.service.notes(ids(dana, two))).notes).toMatchObject([{ txId: 'de'.repeat(32), text: 'Refund to Acme', credential: two.people[0].credential }]);
  });

  it('is unavailable for a vault without a room, and forgotten with the vault', async () => {
    const noRoom = await makeDevice(rooms, now, two, 0, two.devices[0], { manifest: null });
    expect(await noRoom.service.addressBook(ids(noRoom, two))).toEqual({ available: false, reason: 'no_manifest', canEdit: false, entries: [] });
    expect(await code(noRoom.service.setAddressBookEntry({ ...ids(noRoom, two), address: ACME(), label: 'Acme' }))).toBe('NO_ROOM:no_manifest');

    const [adam] = await devices(two);
    await adam.service.setAddressBookEntry({ ...ids(adam, two), address: ACME(), label: 'Acme' });
    // A wallet that does not hold the vault is shown no counterparties, whatever this device keeps.
    expect(await adam.service.addressBook({ walletId: 99, vaultId: two.id })).toEqual({ available: false, reason: 'no_vault', canEdit: false, entries: [] });
    await adam.service.leave(ids(adam, two));
    expect([...adam.kv.map.keys()].some(k => k.startsWith(ADDRESS_BOOK_PREFIX))).toBe(false);
  });

  it('is forgotten with the vault also when the owner keeps its request records (GV-112)', async () => {
    const [adam] = await devices(two);
    await adam.service.setAddressBookEntry({ ...ids(adam, two), address: ACME(), label: 'Acme' });
    expect([...adam.kv.map.keys()].some(k => k.startsWith(ADDRESS_BOOK_PREFIX))).toBe(true);
    // An address book operation is no act on a request: the activity log (GV-113) keeps nothing of it.
    expect([...adam.kv.map.keys()].some(k => k.startsWith(EVIDENCE_PREFIX))).toBe(false);
    expect((await adam.service.activity(ids(adam, two))).entries).toEqual([]);
    await adam.service.leave({ ...ids(adam, two), keepRecords: true });
    expect([...adam.kv.map.keys()].some(k => k.startsWith(ADDRESS_BOOK_PREFIX))).toBe(false);
  });
});

describe('what a request asks of this owner, and repeat reminders (GV-30)', () => {
  const HOUR = 60 * 60 * 1000;
  const DAY = 24 * HOUR;

  it('names the requests waiting for this owner: a signature, then a send, never a signed or rejected one', async () => {
    const [adam, dana, yuval] = await devices(three);
    const { proposalId } = await proposeBy(adam, three, spend3);
    await dana.service.sync(ids(dana, three));
    await yuval.service.sync(ids(yuval, three));
    expect(await adam.service.waiting()).toEqual([]);
    expect(await dana.service.waiting()).toEqual([{ vaultId: three.id, proposalId, need: 'sign' }]);

    await yuval.service.reject({ ...ids(yuval, three), proposalId, reason: 'declined_by_owner' });
    expect(await yuval.service.waiting()).toEqual([]);

    await signIn(dana, three, proposalId, RIGHT);
    expect(await dana.service.waiting()).toEqual([{ vaultId: three.id, proposalId, need: 'submit' }]);
    await adam.service.sync(ids(adam, three));
    expect(await adam.service.waiting()).toEqual([{ vaultId: three.id, proposalId, need: 'submit' }]);

    await adam.service.markSubmitted({ ...ids(adam, three), proposalId });
    expect(await adam.service.waiting()).toEqual([]);
  });

  it('reminds an owner who has not signed once a day and once before the expiry, each once, also after a restart', async () => {
    const [adam, dana] = await devices(two);
    const { proposalId, expiresAt } = await proposeBy(adam, two, spend2);
    await dana.service.sync(ids(dana, two));
    if (expiresAt === undefined) throw new Error('no expiry');

    // Nothing within the first day.
    clock += DAY - 60_000;
    expect(await dana.service.reminders()).toEqual([]);
    clock += 120_000;
    expect(await dana.service.reminders()).toEqual([{ kind: 'waiting', vaultId: two.id, proposalId, vault: 'Ops petty cash', who: 'Adam', expiresAt }]);
    expect(await dana.service.reminders()).toEqual([]);
    dana.restart();
    expect(await dana.service.reminders()).toEqual([]);
    // The proposer signed: never reminded.
    expect(await adam.service.reminders()).toEqual([]);

    // Inside the last two hours: one more, then nothing, also past the expiry.
    clock = expiresAt * 1000 - HOUR;
    expect((await dana.service.reminders()).map(r => r.kind)).toEqual(['expiring']);
    expect(await dana.service.reminders()).toEqual([]);
    clock = expiresAt * 1000 + 1;
    expect(await dana.service.reminders()).toEqual([]);
  });

  it('stops when the owner’s signature reached the room since the last pull, and when the request is cancelled', async () => {
    const [adam, dana] = await devices(two);
    const { proposalId } = await proposeBy(adam, two, spend2);
    await dana.service.sync(ids(dana, two));
    // Dana's signature reaches the room from elsewhere (a second install of her device): this one
    // has not pulled it yet, and the reminder reads the room first.
    const other = await makeDevice(rooms, now, two, 1, two.devices[1]);
    await other.service.sync(ids(other, two));
    await signIn(other, two, proposalId, RIGHT);
    expect(await dana.service.waiting()).toEqual([{ vaultId: two.id, proposalId, need: 'sign' }]);
    clock += DAY + 60_000;
    expect(await dana.service.reminders()).toEqual([]);

    const [adam3, dana3] = await devices(three);
    const second = await proposeBy(adam3, three, spend3);
    await dana3.service.sync(ids(dana3, three));
    await adam3.service.cancel({ ...ids(adam3, three), proposalId: second.proposalId });
    clock += DAY;
    expect(await dana3.service.reminders()).toEqual([]);
  });

  it('cannot tell what waits when a vault cannot be read, and asks nothing for a request rebuilt here', async () => {
    const [adam, dana] = await devices(two);
    const { proposalId } = await proposeBy(adam, two, spend2);
    await dana.service.sync(ids(dana, two));
    const broken = await makeDevice(rooms, now, two, 1, two.devices[1], { deps: { manifestVerified: async () => { throw new Error('db'); } } });
    expect(await broken.service.waiting()).toBeNull();

    // Dana signs (2 of 2: ready to send), then Adam rebuilds it on his device: his copy asks nothing.
    await signIn(dana, two, proposalId, RIGHT);
    await adam.service.sync(ids(adam, two));
    expect(await adam.service.waiting()).toEqual([{ vaultId: two.id, proposalId, need: 'submit' }]);
    const stored = adam.kv.map.get(`${PROPOSAL_PREFIX}${two.id}:${proposalId}`) as Record<string, unknown>;
    adam.kv.map.set(`${PROPOSAL_PREFIX}${two.id}:${proposalId}`, { ...stored, rebuiltAs: 'cd'.repeat(16) });
    expect(await adam.service.waiting()).toEqual([]);
  });

  it('marks a reminder of a vault with reminders switched off as muted, and tells it once all the same', async () => {
    const [adam, dana] = await devices(two);
    await proposeBy(adam, two, spend2);
    await dana.service.sync(ids(dana, two));
    const record = dana.records.get(two.id);
    if (!record) throw new Error('no record');
    dana.records.set(two.id, { ...record, notifications: { reminders: false } });
    clock += DAY + 60_000;
    expect(await dana.service.reminders()).toMatchObject([{ kind: 'waiting', muted: true }]);
    expect(await dana.service.reminders()).toEqual([]);
  });

  it('says when a co-owner\u2019s signature leaves this owner\u2019s as the last one needed', async () => {
    const all = await testRoom(3, 3);
    const spend = await testSpend(all);
    const [adam, dana, yuval] = await Promise.all(all.people.map((_, i) => makeDevice(rooms, now, all, i, all.devices[i])));
    const { proposalId } = await proposeBy(adam, all, spend);
    await yuval.service.sync(ids(yuval, all));
    await dana.service.syncAll();
    await dana.service.forPush(roomIdOf(all), 3);
    await signIn(yuval, all, proposalId, RIGHT);
    const push = rooms.pushes.filter(p => p.to === dana.name).pop();
    if (!push) throw new Error('no push');
    expect(await dana.service.forPush(push.roomId, push.seq)).toMatchObject({ kind: 'signed', who: 'Yuval', needsMe: true, need: 'sign', completes: true });
  }, 120_000);
});
