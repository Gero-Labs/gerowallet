// The pure core of `gero-vault/v1` proposals: rooms, frames, wraps, sealed parts, chunking, the
// receiver checks with their error codes, and the lifecycle. Test keys only.
import { beforeAll, describe, expect, it } from 'vitest';
import { bytesToHex, hexToBytes } from '../cbor';
import { encodeCanonicalCbor } from '../canonicalCbor';
import { manifestHash, newManifest, nextRevisionRemovingDevice } from '../manifest';
import { VECTOR_REVISED_AT, removalBy, signedBinding, vectorFixture } from '../__fixtures__/manifest';
import {
  CHUNK_BYTES,
  MAX_ANNOUNCE_BYTES,
  MAX_MEMO_CHARS,
  ProposalRefusal,
  assemblePlaintext,
  announceFrameOf,
  attemptProposalAsync,
  cancelFrameOf,
  checkSender,
  decodeFrame,
  decodeHead,
  decodeReject,
  decodeSubmitted,
  encodeFrame,
  encodeHead,
  encodeReject,
  encodeSubmitted,
  frameDigest,
  joinPlaintext,
  manifestHasRoom,
  newProposalFrames,
  openChunk,
  openFreeze,
  openPart,
  openReject,
  openSign,
  openSubmitted,
  openWrap,
  plaintextHash,
  SUBMITTED_GRACE_MS,
  proposalState,
  recipientSetHash,
  rejectFrameOf,
  replayKey,
  roomContext,
  roomIdOfToken,
  roomOfFirstManifest,
  roomOfManifestHash,
  sealPart,
  signFrame,
  signFrameOf,
  splitPlaintext,
  submittedFrameOf,
  wrapContentKey,
  wrapRecipientsOf,
  type Frame,
  type FrameOf,
  type LifecycleInput,
  type ProposalHead,
  type UnsignedFrame,
} from './index';
import { fixedBytes, fixedRandom, roomDevice, testRoom, type RoomDevice, type TestRoom } from './__fixtures__/room';

const utf8 = (text: string) => new TextEncoder().encode(text);
const PROPOSAL_ID = fixedBytes('proposal id', 16);
const CONTENT_KEY = fixedBytes('content key');
const HEAD: ProposalHead = { txId: 'ab'.repeat(32), bundleHash: 'cd'.repeat(32), expiresAt: 1_800_000_000, memo: 'Rent for December' };
const PLAINTEXT = utf8(`{\n  "type": "gero-vault/v1|unsigned-tx",\n  "pad": "${'x'.repeat(200)}"\n}\n`);

let room: TestRoom;
let adam: RoomDevice;
let dana: RoomDevice;

beforeAll(async () => {
  room = await testRoom(2, 2);
  [adam, dana] = room.devices;
});

const signed = (frame: UnsignedFrame, by: RoomDevice): Frame => signFrame(frame, by.sign);

function proposal(plaintext: Uint8Array = PLAINTEXT, by: RoomDevice = adam, proposalId = PROPOSAL_ID): Frame[] {
  return newProposalFrames({
    origin: room.origin(by, proposalId),
    recipients: wrapRecipientsOf(room.manifest),
    plaintext,
    head: HEAD,
    contentKey: CONTENT_KEY,
    random: fixedRandom(`proposal ${bytesToHex(proposalId)}`),
  }).map(f => signed(f, by));
}

async function codeOf(run: () => unknown): Promise<string> {
  const result = await attemptProposalAsync(async () => run());
  if (result.ok === false) return result.detail ? `${result.code}:${result.detail}` : result.code;
  return 'ok';
}

function reencoded(frame: Frame): Frame {
  const decoded = decodeFrame(encodeFrame(frame));
  if (decoded.ok === false) throw new Error(`frame did not decode: ${decoded.code}`);
  return decoded.value;
}

describe('the vault room', () => {
  it('derives the token from the first manifest and the id from the token', () => {
    const { roomToken, roomId } = roomOfFirstManifest(room.manifest);
    expect(roomToken).toMatch(/^[0-9a-f]{64}$/);
    expect(roomId).toMatch(/^[0-9a-f]{32}$/);
    expect(roomOfManifestHash(manifestHash(room.manifest))).toEqual({ roomToken, roomId });
    expect(roomIdOfToken(roomToken)).toBe(roomId);
  });

  it('gives another room for another manifest', async () => {
    const other = await testRoom(3, 2);
    expect(roomOfFirstManifest(other.manifest).roomId).not.toBe(roomOfFirstManifest(room.manifest).roomId);
  });

  it('is computed from version 1 only, and refuses malformed input', async () => {
    const { manifest, people, id } = await vectorFixture();
    const laptop = manifest.roles.owners.find(e => e.credential === people[0].credential)!.devices[0];
    const revised = nextRevisionRemovingDevice(manifest, { deviceId: laptop.deviceId, removal: removalBy(people[0], id, laptop), revisedAt: VECTOR_REVISED_AT + 60 });
    expect(() => roomOfFirstManifest(revised)).toThrow(TypeError);
    expect(() => roomIdOfToken('AB'.repeat(32))).toThrow(TypeError);
    expect(() => roomOfManifestHash('ab'.repeat(31))).toThrow(TypeError);
  });

  it('exists only when every owner has a bound device', async () => {
    expect(manifestHasRoom(room.manifest)).toBe(true);
    // The vector manifest's third owner has no device.
    expect(manifestHasRoom((await vectorFixture()).manifest)).toBe(false);
  });
});

describe('frames', () => {
  it('round-trips every type to the same bytes', () => {
    const origin = room.origin(adam, PROPOSAL_ID);
    const random = fixedRandom('frames');
    const frames: Frame[] = [
      ...proposal(),
      signed(signFrameOf(origin, CONTENT_KEY, utf8('{"witness":1}\n'), random), adam),
      signed(rejectFrameOf(origin, CONTENT_KEY, 'declined_by_owner', random), adam),
      signed(submittedFrameOf(origin, CONTENT_KEY, HEAD.txId, random), adam),
      signed(cancelFrameOf(origin, random), adam),
      signed(announceFrameOf(origin, utf8('an announcement'), random), adam),
    ];
    expect(frames.map(f => f.type)).toEqual(['freeze', 'chunk', 'sign', 'reject', 'submitted', 'cancel', 'announce']);
    for (const frame of frames) {
      const bytes = encodeFrame(frame);
      const decoded = decodeFrame(bytes);
      expect(decoded.ok).toBe(true);
      if (decoded.ok === true) expect(bytesToHex(encodeFrame(decoded.value))).toBe(bytesToHex(bytes));
    }
  });

  it('holds an announcement to 1 to MAX_ANNOUNCE_BYTES bytes', () => {
    const origin = room.origin(adam, PROPOSAL_ID);
    const random = fixedRandom('announce size');
    expect(reencoded(signed(announceFrameOf(origin, new Uint8Array(MAX_ANNOUNCE_BYTES).fill(7), random), adam)).type).toBe('announce');
    expect(() => signed(announceFrameOf(origin, new Uint8Array(0), random), adam)).toThrow(TypeError);
    expect(() => signed(announceFrameOf(origin, new Uint8Array(MAX_ANNOUNCE_BYTES + 1), random), adam)).toThrow(TypeError);
  });

  it('refuses anything that is not the one canonical encoding', () => {
    const bytes = encodeFrame(proposal()[0]);
    const bad = (b: Uint8Array) => {
      const r = decodeFrame(b);
      return r.ok === false ? r.code : 'ok';
    };
    expect(bad(Uint8Array.of(...bytes, 0))).toBe('BAD_FRAME');
    expect(bad(bytes.subarray(0, bytes.length - 1))).toBe('BAD_FRAME');
    expect(bad(new Uint8Array(0))).toBe('BAD_FRAME');
    expect(bad(new Uint8Array(65_537))).toBe('BAD_FRAME');
    // The same map with its keys in another order is another byte string, and is refused.
    const cancel = signed(cancelFrameOf(room.origin(adam, PROPOSAL_ID), fixedRandom('order')), adam);
    const canonical = encodeFrame(cancel);
    const entries: [string, unknown][] = [
      ['sig', cancel.sig], ['v', 1], ['type', 'cancel'], ['network', cancel.network], ['vaultId', cancel.vaultId],
      ['manifestHash', cancel.manifestHash], ['proposalId', cancel.proposalId], ['from', cancel.from], ['nonce', cancel.nonce], ['body', {}],
    ];
    const parts = entries.map(([k, v]) => [...encodeCanonicalCbor(k), ...encodeCanonicalCbor(v as never)]);
    const reordered = Uint8Array.from([0xa0 | entries.length, ...parts.flat()]);
    expect(reordered.length).toBe(canonical.length);
    expect(bad(reordered)).toBe('BAD_FRAME');
    expect(bad(canonical)).toBe('ok');
  });

  it('refuses another version, an unknown type, an unknown field and a wrong length', () => {
    const cancel = signed(cancelFrameOf(room.origin(adam, PROPOSAL_ID), fixedRandom('fields')), adam);
    const base = { v: 1, type: 'cancel', network: cancel.network, vaultId: cancel.vaultId, manifestHash: cancel.manifestHash, proposalId: cancel.proposalId, from: cancel.from, nonce: cancel.nonce, body: {}, sig: cancel.sig };
    const read = (value: object) => {
      const r = decodeFrame(encodeCanonicalCbor(value as never));
      return r.ok === false ? r.code : 'ok';
    };
    expect(read(base)).toBe('ok');
    expect(read({ ...base, v: 2 })).toBe('BAD_FRAME');
    expect(read({ ...base, type: 'veto' })).toBe('BAD_FRAME');
    expect(read({ ...base, network: 'cardano-sanchonet' })).toBe('BAD_FRAME');
    expect(read({ ...base, extra: 1 })).toBe('BAD_FRAME');
    expect(read({ ...base, body: { x: 1 } })).toBe('BAD_FRAME');
    expect(read({ ...base, nonce: cancel.nonce.subarray(1) })).toBe('BAD_FRAME');
    expect(read({ ...base, sig: cancel.sig.subarray(1) })).toBe('BAD_FRAME');
    const { sig: _sig, ...unsigned } = base;
    expect(read(unsigned)).toBe('BAD_FRAME');
  });

  it('refuses a freeze whose wraps are unsorted or repeated, or whose size and chunks disagree', () => {
    const [freeze] = proposal() as [FrameOf<'freeze'>];
    const withBody = (body: object) => {
      const r = decodeFrame(encodeCanonicalCbor({
        v: 1, type: 'freeze', network: freeze.network, vaultId: freeze.vaultId, manifestHash: freeze.manifestHash, proposalId: freeze.proposalId,
        from: freeze.from, nonce: freeze.nonce, sig: freeze.sig, body,
      } as never));
      return r.ok === false ? `${r.code}:${r.detail}` : 'ok';
    };
    const b = freeze.body;
    const body = { wraps: b.wraps.map(w => ({ ...w })), recipientSetHash: b.recipientSetHash, chunks: b.chunks, size: b.size, plainHash: b.plainHash, head: { ...b.head } };
    expect(withBody(body)).toBe('ok');
    expect(withBody({ ...body, wraps: [...body.wraps].reverse() })).toBe('BAD_FRAME:body.wraps.order');
    expect(withBody({ ...body, wraps: [body.wraps[0], body.wraps[0]] })).toBe('BAD_FRAME:body.wraps.order');
    expect(withBody({ ...body, wraps: [] })).toBe('BAD_FRAME:body.wraps');
    expect(withBody({ ...body, chunks: 0 })).toBe('BAD_FRAME:body.chunks');
    expect(withBody({ ...body, chunks: 97 })).toMatch(/^BAD_FRAME/);
    expect(withBody({ ...body, size: 0 })).toBe('BAD_FRAME:body.size');
    expect(withBody({ ...body, size: CHUNK_BYTES + 1 })).toBe('BAD_FRAME:body.size');
    expect(withBody({ ...body, chunks: 2, size: 1 })).toBe('BAD_FRAME:body.size');
  });

  it('signs the digest of the frame without its signature', async () => {
    const cancel = cancelFrameOf(room.origin(adam, PROPOSAL_ID), fixedRandom('digest'));
    const frame = signed(cancel, adam);
    expect(bytesToHex(frameDigest(cancel))).toBe(bytesToHex(frameDigest(frame)));
    await expect(checkSender(frame, room.ctx)).resolves.toMatchObject({ deviceId: bytesToHex(adam.deviceId) });
    expect(replayKey(frame)).toBe(`${room.id}:${bytesToHex(PROPOSAL_ID)}:${bytesToHex(frame.nonce)}`);
  });

  it('never writes a frame that would not read', () => {
    const origin = room.origin(adam, PROPOSAL_ID);
    expect(() => signed({ ...origin, nonce: new Uint8Array(23), type: 'cancel', body: {} }, adam)).toThrow(TypeError);
    expect(() => signFrame(cancelFrameOf(origin, fixedRandom('short sig')), () => new Uint8Array(63))).toThrow(TypeError);
  });
});

describe('wraps and sealed parts', () => {
  const ref = () => ({ vaultId: room.ctx.vaultId, proposalId: PROPOSAL_ID });
  const wrapFor = (to: RoomDevice, proposalId = PROPOSAL_ID) => wrapContentKey({
    ref: { vaultId: room.ctx.vaultId, proposalId },
    from: adam.deviceId,
    to: to.deviceId,
    recipientKey: to.x25519Pub,
    contentKey: CONTENT_KEY,
    ephemeralSecret: fixedBytes('ephemeral'),
    nonce: fixedBytes('wrap nonce', 24),
  });

  it('opens with the recipient key, and with nothing else', async () => {
    const wrap = wrapFor(dana);
    expect(wrap.wk).toHaveLength(48);
    expect(bytesToHex(openWrap(ref(), adam.deviceId, wrap, dana.x25519Secret))).toBe(bytesToHex(CONTENT_KEY));
    expect(await codeOf(() => openWrap(ref(), adam.deviceId, wrap, adam.x25519Secret))).toBe('DECRYPT_FAILED:wrap');
  });

  it('binds a wrap to its vault, proposal, sender and recipient', async () => {
    const wrap = wrapFor(dana);
    const other = fixedBytes('another proposal', 16);
    expect(await codeOf(() => openWrap({ vaultId: room.ctx.vaultId, proposalId: other }, adam.deviceId, wrap, dana.x25519Secret))).toBe('DECRYPT_FAILED:wrap');
    expect(await codeOf(() => openWrap({ vaultId: fixedBytes('another vault'), proposalId: PROPOSAL_ID }, adam.deviceId, wrap, dana.x25519Secret))).toBe('DECRYPT_FAILED:wrap');
    expect(await codeOf(() => openWrap(ref(), dana.deviceId, wrap, dana.x25519Secret))).toBe('DECRYPT_FAILED:wrap');
    expect(await codeOf(() => openWrap(ref(), adam.deviceId, { ...wrap, to: adam.deviceId }, dana.x25519Secret))).toBe('DECRYPT_FAILED:wrap');
  });

  it('refuses a small-order ephemeral key', async () => {
    const wrap = { ...wrapFor(dana), eph: new Uint8Array(32) };
    expect(await codeOf(() => openWrap(ref(), adam.deviceId, wrap, dana.x25519Secret))).toBe('DECRYPT_FAILED:wrap');
    expect(() => wrapContentKey({ ref: ref(), from: adam.deviceId, to: dana.deviceId, recipientKey: new Uint8Array(32), contentKey: CONTENT_KEY, ephemeralSecret: fixedBytes('e'), nonce: fixedBytes('n', 24) })).toThrow(TypeError);
  });

  it('binds a sealed part to its type, proposal and chunk index', async () => {
    const nonce = fixedBytes('part nonce', 24);
    const sealed = sealPart('chunk', ref(), CONTENT_KEY, nonce, utf8('piece'), 3);
    expect(new TextDecoder().decode(openPart('chunk', ref(), CONTENT_KEY, sealed, 3))).toBe('piece');
    expect(await codeOf(() => openPart('chunk', ref(), CONTENT_KEY, sealed, 4))).toBe('DECRYPT_FAILED:chunk');
    expect(await codeOf(() => openPart('sign', ref(), CONTENT_KEY, sealed))).toBe('DECRYPT_FAILED:sign');
    expect(await codeOf(() => openPart('chunk', { vaultId: room.ctx.vaultId, proposalId: fixedBytes('p2', 16) }, CONTENT_KEY, sealed, 3))).toBe('DECRYPT_FAILED:chunk');
    expect(await codeOf(() => openPart('chunk', ref(), fixedBytes('another key'), sealed, 3))).toBe('DECRYPT_FAILED:chunk');
    expect(() => sealPart('sign', ref(), CONTENT_KEY, nonce, utf8('x'), 1)).toThrow(TypeError);
  });
});

describe('payloads and chunking', () => {
  it('reads a head back, and refuses a long memo or a re-encoding', async () => {
    expect(decodeHead(encodeHead(HEAD))).toEqual(HEAD);
    expect(() => encodeHead({ ...HEAD, memo: 'm'.repeat(MAX_MEMO_CHARS + 1) })).toThrow(TypeError);
    expect(decodeHead(encodeHead({ ...HEAD, memo: 'm'.repeat(MAX_MEMO_CHARS) })).memo).toHaveLength(MAX_MEMO_CHARS);
    const long = encodeCanonicalCbor({ txId: hexToBytes(HEAD.txId)!, bundleHash: hexToBytes(HEAD.bundleHash)!, expiresAt: 1, memo: 'm'.repeat(MAX_MEMO_CHARS + 1) });
    expect(await codeOf(() => decodeHead(long))).toBe('BAD_FRAME:head.memo');
    expect(await codeOf(() => decodeHead(encodeCanonicalCbor({ txId: hexToBytes(HEAD.txId)!, expiresAt: 1, memo: '' })))).toMatch(/^BAD_FRAME/);
    expect(await codeOf(() => decodeHead(Uint8Array.of(...encodeHead(HEAD), 0)))).toMatch(/^BAD_FRAME/);
  });

  it('carries handle hints only when there are some, and refuses malformed ones (GV-102)', async () => {
    const hints = [{ output: 0, handle: '$carol-design' }, { output: 2, handle: '$ops@gero' }];
    expect(decodeHead(encodeHead({ ...HEAD, hints }))).toEqual({ ...HEAD, hints });
    // No hints: the very same bytes as a head written before the field existed.
    expect(encodeHead({ ...HEAD, hints: [] })).toEqual(encodeHead(HEAD));
    expect(decodeHead(encodeHead(HEAD)).hints).toBeUndefined();
    expect(() => encodeHead({ ...HEAD, hints: [{ output: 2, handle: '$a' }, { output: 1, handle: '$b' }] })).toThrow(TypeError);
    expect(() => encodeHead({ ...HEAD, hints: [{ output: 1, handle: '$a' }, { output: 1, handle: '$b' }] })).toThrow(TypeError);
    expect(() => encodeHead({ ...HEAD, hints: [{ output: 0, handle: 'carol' }] })).toThrow(TypeError);
    const base = { txId: hexToBytes(HEAD.txId)!, bundleHash: hexToBytes(HEAD.bundleHash)!, expiresAt: HEAD.expiresAt, memo: HEAD.memo };
    expect(await codeOf(() => decodeHead(encodeCanonicalCbor({ ...base, hints: [] })))).toBe('BAD_FRAME:head.hints');
    expect(await codeOf(() => decodeHead(encodeCanonicalCbor({ ...base, hints: [{ o: 0, h: '$Carol' }] })))).toBe('BAD_FRAME:head.hints');
    expect(await codeOf(() => decodeHead(encodeCanonicalCbor({ ...base, hints: [{ o: 0, h: '$carol', x: 1 }] })))).toMatch(/^BAD_FRAME/);
  });

  it('reads reject reasons and submitted ids, and nothing else', async () => {
    expect(decodeReject(encodeReject('state_stale'))).toBe('state_stale');
    expect(await codeOf(() => decodeReject(encodeCanonicalCbor({ reason: 'because' })))).toBe('BAD_FRAME:reject.reason');
    expect(decodeSubmitted(encodeSubmitted(HEAD.txId))).toBe(HEAD.txId);
    expect(await codeOf(() => decodeSubmitted(encodeCanonicalCbor({ txId: new Uint8Array(31) })))).toMatch(/^BAD_FRAME/);
  });

  it('cuts a plaintext into pieces of at most 49,152 bytes and joins them again', async () => {
    const big = new Uint8Array(CHUNK_BYTES * 2 + 5).map((_, i) => i % 251);
    const parts = splitPlaintext(big);
    expect(parts.map(p => p.length)).toEqual([CHUNK_BYTES, CHUNK_BYTES, 5]);
    const expectFreeze = { chunks: 3, size: big.length, plainHash: plaintextHash(big) };
    expect(bytesToHex(joinPlaintext(parts, expectFreeze))).toBe(bytesToHex(big));
    expect(await codeOf(() => joinPlaintext([parts[1], parts[0], parts[2]], expectFreeze))).toBe('DIGEST_MISMATCH:plainHash');
    expect(await codeOf(() => joinPlaintext(parts.slice(0, 2), expectFreeze))).toBe('DIGEST_MISMATCH:chunks');
    expect(await codeOf(() => joinPlaintext([parts[0], parts[1], parts[2].subarray(1)], expectFreeze))).toBe('DIGEST_MISMATCH:size');
    expect(() => splitPlaintext(new Uint8Array(0))).toThrow(TypeError);
    expect(() => splitPlaintext(new Uint8Array(4_194_305))).toThrow(TypeError);
  });

  it('hashes the recipient set whatever order it is given in', () => {
    const ids = room.devices.map(d => d.deviceId);
    expect(bytesToHex(recipientSetHash(ids))).toBe(bytesToHex(recipientSetHash([...ids].reverse())));
    expect(() => recipientSetHash([ids[0], ids[0]])).toThrow(TypeError);
  });
});

describe('receiving a proposal', () => {
  it('opens a freeze and its chunks into the plaintext, on every recipient device', () => {
    const big = new Uint8Array(CHUNK_BYTES + 100).map((_, i) => (i * 7) % 256);
    const [freeze, ...chunks] = proposal(big).map(reencoded) as [FrameOf<'freeze'>, ...FrameOf<'chunk'>[]];
    expect(chunks).toHaveLength(2);
    for (const device of room.devices) {
      const opened = openFreeze(freeze, room.ctx, device.own);
      expect(bytesToHex(opened.contentKey)).toBe(bytesToHex(CONTENT_KEY));
      expect(opened.head).toEqual(HEAD);
      const parts = new Map<number, Uint8Array>();
      // Out of order, and one of them twice.
      for (const chunk of [chunks[1], chunks[0], chunks[1]]) parts.set(chunk.body.seq, openChunk(chunk, opened.contentKey, opened.chunks));
      expect(bytesToHex(assemblePlaintext(opened, parts)!)).toBe(bytesToHex(big));
      expect(assemblePlaintext(opened, new Map([[1, parts.get(1)!]]))).toBeUndefined();
    }
  });

  it('refuses a frame of another network, vault or manifest', async () => {
    const [freeze] = proposal();
    const resigned = (patch: Partial<Frame>) => {
      const { sig: _sig, ...unsigned } = { ...freeze, ...patch } as Frame;
      return signed(unsigned as UnsignedFrame, adam);
    };
    expect(await codeOf(() => checkSender(freeze, room.ctx))).toBe('ok');
    expect(await codeOf(() => checkSender(resigned({ network: 'cardano-mainnet' }), room.ctx))).toBe('WRONG_NETWORK');
    expect(await codeOf(() => checkSender(resigned({ vaultId: fixedBytes('another vault') }), room.ctx))).toBe('WRONG_VAULT');
    expect(await codeOf(() => checkSender(resigned({ manifestHash: fixedBytes('another manifest') }), room.ctx))).toBe('MANIFEST_STALE');
  });

  it('refuses a sender that is not a bound owner device, and a signature that is not the sender\'s', async () => {
    const [freeze] = proposal();
    // Signed by Dana's device, named as Adam's.
    const { sig: _sig, ...unsigned } = freeze;
    expect(await codeOf(() => checkSender(signed(unsigned as UnsignedFrame, dana), room.ctx))).toBe('BAD_FRAME:sig');
    // A device the manifest never held.
    const stranger = await roomDevice(7, room.id, room.people[0]);
    const strange = signed({ ...(unsigned as UnsignedFrame), from: stranger.deviceId }, stranger);
    expect(await codeOf(() => checkSender(strange, room.ctx))).toBe('NOT_BOUND:unknown');
    // A tampered body under the real signature.
    expect(await codeOf(() => checkSender({ ...freeze, nonce: fixedBytes('other nonce', 24) }, room.ctx))).toBe('BAD_FRAME:sig');
  });

  it('refuses a viewer and a removed device', async () => {
    const viewer = await signedBinding({ vaultId: room.id, role: 'viewer', device: 9, admitter: 1 });
    const withViewer = roomContext(newManifest({
      vault: room.vault,
      network: 'preprod',
      owners: room.people.map((p, i) => ({ vaultKeys: p.vaultKeys, devices: [room.devices[i].binding] })),
      viewers: [{ devices: [viewer] }],
      revisedAt: VECTOR_REVISED_AT,
    }));
    const nine = await roomDevice(9, room.id, room.people[0]);
    const base = { network: withViewer.network, vaultId: withViewer.vaultId, manifestHash: withViewer.manifestHash, proposalId: PROPOSAL_ID };
    const fromViewer = signed(cancelFrameOf({ ...base, from: hexToBytes(viewer.deviceId)! }, fixedRandom('viewer')), nine);
    expect(await codeOf(() => checkSender(fromViewer, withViewer))).toBe('NOT_BOUND:role');

    // Dana's device is removed in the next revision; a frame that names the revision is still refused.
    const removed = roomContext(nextRevisionRemovingDevice(room.manifest, {
      deviceId: dana.binding.deviceId,
      removal: removalBy(room.people[1], room.id, dana.binding),
      revisedAt: VECTOR_REVISED_AT + 60,
    }));
    const after = signed(cancelFrameOf({ network: removed.network, vaultId: removed.vaultId, manifestHash: removed.manifestHash, proposalId: PROPOSAL_ID, from: dana.deviceId }, fixedRandom('removed')), dana);
    expect(await codeOf(() => checkSender(after, removed))).toBe('NOT_BOUND:unknown');
    // And one that names the manifest it was bound in is stale.
    const before = signed(cancelFrameOf(room.origin(dana, PROPOSAL_ID), fixedRandom('before')), dana);
    expect(await codeOf(() => checkSender(before, removed))).toBe('MANIFEST_STALE');
  });

  it('refuses a freeze that does not wrap to exactly the manifest\'s recipients', async () => {
    const build = (recipients: { deviceId: Uint8Array; x25519Pub: Uint8Array }[]) => signed(newProposalFrames({
      origin: room.origin(adam, PROPOSAL_ID), recipients, plaintext: PLAINTEXT, head: HEAD, contentKey: CONTENT_KEY, random: fixedRandom('subset'),
    })[0], adam) as FrameOf<'freeze'>;
    const all = wrapRecipientsOf(room.manifest);
    const extra = await roomDevice(7, room.id, room.people[0]);
    expect(await codeOf(() => openFreeze(build(all), room.ctx, dana.own))).toBe('ok');
    // One recipient left out (the proposer keeps the proposal from a co-owner).
    expect(await codeOf(() => openFreeze(build(all.filter(r => bytesToHex(r.deviceId) !== bytesToHex(dana.deviceId))), room.ctx, adam.own))).toBe('SUBSET_MISMATCH:wraps');
    // One device more than the manifest binds.
    expect(await codeOf(() => openFreeze(build([...all, { deviceId: extra.deviceId, x25519Pub: extra.x25519Pub }]), room.ctx, dana.own))).toBe('SUBSET_MISMATCH:wraps');
    // The right devices under a hash of another set.
    const good = build(all);
    const lied = { ...good, body: { ...good.body, recipientSetHash: fixedBytes('another set') } };
    expect(await codeOf(() => openFreeze(lied, room.ctx, dana.own))).toBe('SUBSET_MISMATCH:recipientSetHash');
  });

  it('refuses a wrap, a head or a chunk that does not open', async () => {
    const [freeze, chunk] = proposal() as [FrameOf<'freeze'>, FrameOf<'chunk'>];
    const garbled = (bytes: Uint8Array) => Uint8Array.from(bytes, (b, i) => (i === 0 ? b ^ 1 : b));
    const badWrap = { ...freeze, body: { ...freeze.body, wraps: freeze.body.wraps.map(w => ({ ...w, wk: garbled(w.wk) })) } };
    expect(await codeOf(() => openFreeze(badWrap, room.ctx, dana.own))).toBe('DECRYPT_FAILED:wrap');
    const badHead = { ...freeze, body: { ...freeze.body, head: { ...freeze.body.head, ct: garbled(freeze.body.head.ct) } } };
    expect(await codeOf(() => openFreeze(badHead, room.ctx, dana.own))).toBe('DECRYPT_FAILED:freeze');
    const badChunk = { ...chunk, body: { ...chunk.body, part: { ...chunk.body.part, ct: garbled(chunk.body.part.ct) } } };
    expect(await codeOf(() => openChunk(badChunk, CONTENT_KEY, 1))).toBe('DECRYPT_FAILED:chunk');
    expect(await codeOf(() => openChunk({ ...chunk, body: { ...chunk.body, seq: 1 } }, CONTENT_KEY, 1))).toBe('BAD_FRAME:body.seq');
  });

  it('refuses pieces that do not give the plaintext the freeze froze', async () => {
    const [freeze, chunk] = proposal() as [FrameOf<'freeze'>, FrameOf<'chunk'>];
    const opened = openFreeze(freeze, room.ctx, dana.own);
    const part = openChunk(chunk, opened.contentKey, opened.chunks);
    expect(await codeOf(() => assemblePlaintext({ ...opened, plainHash: fixedBytes('another plaintext') }, new Map([[0, part]])))).toBe('DIGEST_MISMATCH:plainHash');
    expect(await codeOf(() => assemblePlaintext({ ...opened, size: opened.size + 1 }, new Map([[0, part]])))).toBe('DIGEST_MISMATCH:size');
  });

  it('opens a sign, a reject and a submitted under the content key', async () => {
    const origin = room.origin(dana, PROPOSAL_ID);
    const random = fixedRandom('answers');
    const sign = reencoded(signed(signFrameOf(origin, CONTENT_KEY, utf8('witness file'), random), dana)) as FrameOf<'sign'>;
    const reject = reencoded(signed(rejectFrameOf(origin, CONTENT_KEY, 'policy_violation', random), dana)) as FrameOf<'reject'>;
    const submitted = reencoded(signed(submittedFrameOf(origin, CONTENT_KEY, HEAD.txId, random), dana)) as FrameOf<'submitted'>;
    expect(new TextDecoder().decode(openSign(sign, CONTENT_KEY))).toBe('witness file');
    expect(openReject(reject, CONTENT_KEY)).toBe('policy_violation');
    expect(openSubmitted(submitted, CONTENT_KEY)).toBe(HEAD.txId);
    // A part moved under another type, or to another proposal, does not open.
    expect(await codeOf(() => openReject({ ...reject, body: sign.body }, CONTENT_KEY))).toBe('DECRYPT_FAILED:reject');
    expect(await codeOf(() => openSign({ ...sign, proposalId: fixedBytes('p3', 16) }, CONTENT_KEY))).toBe('DECRYPT_FAILED:sign');
  });

  it('reports refusals as ProposalRefusal', () => {
    expect(() => openFreeze(proposal()[0] as FrameOf<'freeze'>, room.ctx, { deviceId: fixedBytes('nobody', 16), x25519Secret: dana.x25519Secret })).toThrow(ProposalRefusal);
  });
});

describe('lifecycle', () => {
  const base: LifecycleInput = { nowMs: 1_000_000, expiresAt: 2_000, threshold: 2, signatures: 0, cancelled: false, conflict: false, submitted: false };
  const state = (patch: Partial<LifecycleInput>) => proposalState({ ...base, ...patch });

  it('collects, then is ready, then submitted, then confirmed', () => {
    expect(state({})).toBe('collecting');
    expect(state({ signatures: 1 })).toBe('collecting');
    expect(state({ signatures: 2 })).toBe('ready');
    expect(state({ signatures: 2, submitted: true })).toBe('submitted');
    expect(state({ signatures: 2, submitted: true, chain: { confirmed: true } })).toBe('confirmed');
  });

  it('expires at the validity bound, on this device\'s clock', () => {
    expect(state({ nowMs: 1_999_999, signatures: 2 })).toBe('ready');
    expect(state({ nowMs: 2_000_000, signatures: 2 })).toBe('expired');
  });

  it('is stale once an input left the vault and the transaction is not on chain', () => {
    expect(state({ signatures: 1, chain: { confirmed: false, inputsUnspent: false } })).toBe('stale');
    expect(state({ signatures: 1, chain: { confirmed: true, inputsUnspent: false } })).toBe('confirmed');
    // Submitted and not seen yet: its own inputs are spent, which is not stale.
    expect(state({ signatures: 2, submitted: true, chain: { confirmed: false, inputsUnspent: false } })).toBe('submitted');
  });

  it('does not call a just-spent proposal stale while the provider has not served its transaction yet', () => {
    const spent = { confirmed: false, inputsUnspent: false };
    // Its own change is already at the vault: what spent the inputs is this transaction.
    expect(state({ signatures: 2, chain: { ...spent, outputSeen: true } })).toBe('submitted');
    // This device watched the inputs go spent a moment ago: wait for the lookup, for the grace only.
    expect(state({ signatures: 2, chain: { ...spent, spentForMs: 60_000 } })).toBe('submitted');
    expect(state({ signatures: 2, chain: { ...spent, spentForMs: SUBMITTED_GRACE_MS } })).toBe('stale');
    // Seen spent with no watched change (already spent when the page opened): stale at once.
    expect(state({ signatures: 2, chain: spent })).toBe('stale');
    // Never past the validity bound.
    expect(state({ nowMs: 2_000_000, signatures: 2, chain: { ...spent, outputSeen: true } })).toBe('stale');
  });

  it('shows a cancel, which never undoes a transaction that went through', () => {
    expect(state({ signatures: 2, cancelled: true })).toBe('cancelled');
    expect(state({ signatures: 2, cancelled: true, chain: { confirmed: true } })).toBe('confirmed');
  });

  it('keeps a submission it cannot look up, and closes one the chain does not hold after the expiry', () => {
    expect(state({ nowMs: 3_000_000, submitted: true, signatures: 2 })).toBe('submitted');
    expect(state({ nowMs: 3_000_000, submitted: true, signatures: 2, chain: { confirmed: false } })).toBe('expired');
  });

  it('shows a conflict as nothing else', () => {
    expect(state({ conflict: true, signatures: 2, submitted: true, chain: { confirmed: true } })).toBe('conflict');
  });
});
