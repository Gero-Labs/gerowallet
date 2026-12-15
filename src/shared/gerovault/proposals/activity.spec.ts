// The activity export's verifier (GV-113, PROTOCOL 7): what a frame proves for an entry, and the
// ways an export can claim more than its frames prove. Test keys only.
import { beforeAll, describe, expect, it } from 'vitest';
import { bytesToHex } from '../cbor';
import { encodeManifest } from '../manifest';
import { ACTIVITY_FORMAT, cancelFrameOf, encodeFrame, signFrame, verifyActivityExport, type ActivityExport } from './index';
import { fixedBytes, fixedRandom, testRoom, type TestRoom } from './__fixtures__/room';

let room: TestRoom;
beforeAll(async () => {
  room = await testRoom(2, 2);
}, 60_000);

const PROPOSAL = bytesToHex(fixedBytes('activity spec proposal', 16));

/** A cancel signed by owner `i`'s device, as canonical CBOR hex. */
function cancelBy(i: number, proposalId = PROPOSAL, label = 'a'): string {
  const device = room.devices[i];
  const frame = signFrame(cancelFrameOf(room.origin(device, Uint8Array.from(Buffer.from(proposalId, 'hex'))), fixedRandom(`activity ${label}`)), device.sign);
  return bytesToHex(encodeFrame(frame));
}

function exportOf(entries: ActivityExport['requests'][number]['entries'], over: Partial<ActivityExport> = {}): string {
  return JSON.stringify({
    format: ACTIVITY_FORMAT, vaultId: room.id, network: 'preprod', exportedAt: '2026-12-03T00:00:00.000Z', manifest: encodeManifest(room.manifest),
    requests: [{ proposalId: PROPOSAL, entries }], ...over,
  });
}

const adam = () => ({ deviceId: room.devices[0].binding.deviceId, credential: room.people[0].credential });

describe('verifying an activity export', () => {
  it('passes an entry its own device’s frame proves, and names that device and its owner', async () => {
    const result = await verifyActivityExport(exportOf([{ kind: 'cancelled', ...adam(), seenAt: 'x', frame: cancelBy(0) }]));
    expect(result).toMatchObject({ manifestOk: true, ok: true, unproven: 0 });
    expect(result.frames[0]).toMatchObject({ verdict: 'ok', sender: { ...adam(), role: 'owner' } });
  });

  it('never lets a frame back another owner’s act, an entry with no device, or a second entry', async () => {
    const frame = cancelBy(0);
    const dana = { deviceId: room.devices[1].binding.deviceId, credential: room.people[1].credential };
    const verdicts = async (entries: ActivityExport['requests'][number]['entries']) => (await verifyActivityExport(exportOf(entries))).frames.map(f => f.verdict);
    // Adam's frame under Dana's name, or under Adam's device but Dana's credential.
    expect(await verdicts([{ kind: 'cancelled', ...dana, seenAt: 'x', frame }])).toEqual(['mismatch']);
    expect(await verdicts([{ kind: 'cancelled', deviceId: adam().deviceId, credential: dana.credential, seenAt: 'x', frame }])).toEqual(['mismatch']);
    // An entry that names no device, or no owner for an owner's device.
    expect(await verdicts([{ kind: 'cancelled', credential: adam().credential, seenAt: 'x', frame }])).toEqual(['mismatch']);
    expect(await verdicts([{ kind: 'cancelled', deviceId: adam().deviceId, seenAt: 'x', frame }])).toEqual(['mismatch']);
    // One frame for two entries.
    expect(await verdicts([{ kind: 'cancelled', ...adam(), seenAt: 'x', frame }, { kind: 'cancelled', ...adam(), seenAt: 'y', frame }])).toEqual(['ok', 'duplicate']);
  });

  it('is not ok without a single frame, and counts what it could not prove', async () => {
    expect(await verifyActivityExport(exportOf([{ kind: 'signed', credential: adam().credential, via: 'file', seenAt: 'x' }]))).toMatchObject({ manifestOk: true, ok: false, unproven: 1, frames: [] });
  });

  it('refuses a manifest of another network, and never throws on a malformed file', async () => {
    expect(await verifyActivityExport(exportOf([], { network: 'mainnet' }))).toMatchObject({ manifestOk: false, ok: false });
    for (const text of ['', 'null', '[]', '{"format":"gero-vault-activity/v1"}', exportOf([], { requests: [{ proposalId: PROPOSAL, entries: {} }, { proposalId: PROPOSAL, entries: 'x' }, null] as never })]) {
      await expect(verifyActivityExport(text)).resolves.toMatchObject({ ok: false });
    }
    expect((await verifyActivityExport(exportOf([{ kind: 'cancelled', ...adam(), seenAt: 'x', frame: 'zz' }]))).frames[0].verdict).toBe('not_a_frame');
  });
});
