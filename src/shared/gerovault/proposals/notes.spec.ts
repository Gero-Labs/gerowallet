// References in a request's head and notes on vault transactions (GV-114, PROTOCOL 4.2 and 4.9):
// what a head and a note may carry, refused as BAD_FRAME otherwise; a note opens only on an owner's
// device; a head without a reference keeps its bytes. Test keys only.
import { beforeAll, describe, expect, it } from 'vitest';
import { bytesToHex, hexToBytes } from '../cbor';
import { encodeCanonicalCbor } from '../canonicalCbor';
import {
  checkSender,
  decodeHead,
  decodeNote,
  encodeHead,
  encodeNote,
  isReference,
  noteFrameOf,
  openNote,
  signFrame,
  wrapRecipientsOf,
  type ProposalHead,
} from './index';
import { fixedBytes, fixedRandom, testRoom, type TestRoom } from './__fixtures__/room';

const head: ProposalHead = { txId: '11'.repeat(32), bundleHash: '22'.repeat(32), expiresAt: 1_800_000_000, memo: 'Rent' };
const refusal = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    const c = e as { code?: string; detail?: string };
    return `${String(c.code)}:${String(c.detail)}`;
  }
  return 'accepted';
};

let room: TestRoom;
let withProposer: TestRoom;
beforeAll(async () => {
  room = await testRoom(2, 2);
  withProposer = await testRoom(2, 2, [], [{ n: 9 }]);
}, 60_000);

describe('a reference', () => {
  it('is 1 to 64 characters of text, with no control or bidi character and no space at either end', () => {
    for (const ok of ['INV-2026-042', 'PO 77/3', 'x'.repeat(64), 'Rechnung ü']) expect(isReference(ok), ok).toBe(true);
    for (const bad of ['', ' lead', 'trail ', 'x'.repeat(65), 'a\nb', 'a\tb', 'rtl‮o', 'iso⁦x', 7, null]) expect(isReference(bad), String(bad)).toBe(false);
  });

  it('rides in the head only when present: a head without one keeps its bytes', () => {
    const plain = encodeHead(head);
    expect(bytesToHex(plain)).not.toContain(bytesToHex(new TextEncoder().encode('ref')));
    const withRef = encodeHead({ ...head, ref: 'INV-1' });
    expect(decodeHead(withRef)).toEqual({ ...head, ref: 'INV-1' });
    expect(() => encodeHead({ ...head, ref: ' bad' })).toThrow(TypeError);
    // A head another client wrote with a malformed reference is refused.
    const forged = encodeCanonicalCbor({ txId: hexToBytes(head.txId) as Uint8Array, bundleHash: hexToBytes(head.bundleHash) as Uint8Array, expiresAt: head.expiresAt, memo: head.memo, ref: 'x'.repeat(65) });
    expect(refusal(() => decodeHead(forged))).toBe('BAD_FRAME:head.ref');
  });
});

describe('a note', () => {
  it('reads back exactly, and is refused when empty, oversize or not canonical', () => {
    const note = { txId: 'ab'.repeat(32), text: 'Client refund', ref: 'RMA-7' };
    expect(decodeNote(encodeNote(note))).toEqual(note);
    expect(() => encodeNote({ ...note, text: '  ' })).toThrow(TypeError);
    expect(() => encodeNote({ ...note, text: 'x'.repeat(281) })).toThrow(TypeError);
    const empty = encodeCanonicalCbor({ txId: hexToBytes(note.txId) as Uint8Array, text: ' ' });
    expect(refusal(() => decodeNote(empty))).toBe('BAD_FRAME:note.text');
    const badRef = encodeCanonicalCbor({ txId: hexToBytes(note.txId) as Uint8Array, text: 'ok', ref: '' });
    expect(refusal(() => decodeNote(badRef))).toBe('BAD_FRAME:note.ref');
  });

  it('opens on every owner device, wrapped to exactly the owners’ devices', async () => {
    const [adam, dana] = room.devices;
    const origin = room.origin(adam, fixedBytes('note id', 16));
    const frame = signFrame(noteFrameOf(origin, wrapRecipientsOf(room.manifest), { txId: 'cd'.repeat(32), text: 'Paid late' }, fixedBytes('note key'), fixedRandom('note')), adam.sign);
    await expect(checkSender(frame, room.ctx)).resolves.toMatchObject({ role: 'owner' });
    expect(openNote(frame as never, room.ctx, dana.own)).toEqual({ txId: 'cd'.repeat(32), text: 'Paid late' });
    // Wrapped to one owner device only: refused.
    const short = signFrame(noteFrameOf(origin, wrapRecipientsOf(room.manifest).slice(0, 1), { txId: 'cd'.repeat(32), text: 'x' }, fixedBytes('k2'), fixedRandom('n2')), adam.sign);
    expect(refusal(() => openNote(short as never, room.ctx, adam.own))).toBe('SUBSET_MISMATCH:wraps');
  });

  it('is never taken from a proposer device, and never wrapped to one', async () => {
    const proposer = withProposer.proposers[0];
    expect(wrapRecipientsOf(withProposer.manifest).map(r => bytesToHex(r.deviceId))).not.toContain(proposer.binding.deviceId);
    const frame = signFrame(noteFrameOf(withProposer.origin(proposer, fixedBytes('p note', 16)), wrapRecipientsOf(withProposer.manifest), { txId: 'cd'.repeat(32), text: 'x' }, fixedBytes('k3'), fixedRandom('n3')), proposer.sign);
    await expect(checkSender(frame, withProposer.ctx)).rejects.toMatchObject({ code: 'NOT_BOUND', detail: 'proposer' });
  });
});
