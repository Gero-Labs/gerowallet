/**
 * Test rooms for the proposal specs: a standard vault whose owners each have one bound device with
 * a real X25519 key pair (the manifest fixtures' devices carry an unrelated X25519 value), from
 * fixed seeds. Test keys only.
 */
import { HexBlob } from '@cardano-sdk/util';
import { blake2b } from '@noble/hashes/blake2.js';
import { hexToBytes } from '../../cbor';
import { newManifest, type OwnerDeviceBinding, type VaultManifest } from '../../manifest';
import { buildVaultFromParticipants } from '../../scripts';
import type { VaultScripts } from '../../types';
import { vaultId } from '../../vaultId';
import { VECTOR_REVISED_AT, signedBinding, testDevice, testParticipants, type TestParticipant } from '../../__fixtures__/manifest';
import type { FrameOrigin, Random } from '../build';
import { roomContext, type OwnDevice, type RoomContext } from '../receive';
import { x25519Public } from '../seal';

const utf8 = (text: string) => new TextEncoder().encode(text);

/** Deterministic bytes for a label: the specs' randomness. */
export const fixedBytes = (label: string, n = 32): Uint8Array => blake2b(utf8(`proposal spec|${label}`), { dkLen: n });

/** A `random` that gives the same bytes on every run, different on every call. */
export function fixedRandom(label: string): Random {
  let calls = 0;
  return n => fixedBytes(`${label}|${++calls}`, n);
}

export interface RoomDevice {
  readonly n: number;
  readonly deviceId: Uint8Array;
  readonly ed25519Pub: string;
  readonly x25519Secret: Uint8Array;
  readonly x25519Pub: Uint8Array;
  readonly binding: OwnerDeviceBinding;
  readonly own: OwnDevice;
  /** Ed25519 by the device key over a digest. */
  sign(digest: Uint8Array): Uint8Array;
}

/**
 * Test device `n` with a real X25519 pair, bound as `participant`'s owner device of `id`, or (no
 * participant) as a viewer admitted by the owner device `viewerAdmitter`, or as a proposer admitted
 * by the owner devices `admitters` (GV-111).
 */
export async function roomDevice(n: number, id: string, participant: TestParticipant | undefined, admitters?: readonly number[], viewerAdmitter?: number): Promise<RoomDevice> {
  const device = await testDevice(n);
  const x25519Secret = fixedBytes(`device ${n} x25519`);
  const x25519Pub = x25519Public(x25519Secret);
  const x25519Hex = Buffer.from(x25519Pub).toString('hex');
  const binding = participant
    ? await signedBinding({ vaultId: id, role: 'owner', participant, device: n, x25519Pub: x25519Hex })
    : viewerAdmitter !== undefined
      ? await signedBinding({ vaultId: id, role: 'viewer', device: n, label: `Viewer ${n}`, admitter: viewerAdmitter, x25519Pub: x25519Hex })
      : await signedBinding({ vaultId: id, role: 'proposer', device: n, label: `Proposer ${n}`, admitters, x25519Pub: x25519Hex });
  const deviceId = hexToBytes(binding.deviceId) as Uint8Array;
  return {
    n,
    deviceId,
    ed25519Pub: device.ed25519Pub,
    x25519Secret,
    x25519Pub,
    binding,
    own: { deviceId, x25519Secret },
    sign: digest => hexToBytes(device.key.sign(HexBlob(Buffer.from(digest).toString('hex'))).hex()) as Uint8Array,
  };
}

export interface TestRoom {
  readonly people: TestParticipant[];
  readonly vault: VaultScripts;
  readonly id: string;
  readonly manifest: VaultManifest;
  readonly ctx: RoomContext;
  /** One device per owner, in owner order: device `i + 1` belongs to owner `i`. */
  readonly devices: RoomDevice[];
  /** Proposer devices (GV-111), in the order asked for. */
  readonly proposers: RoomDevice[];
  /** Viewer devices (GV-153), in the order asked for. */
  readonly viewers: RoomDevice[];
  /** The frame origin of `device` for a proposal id. */
  origin(device: RoomDevice, proposalId: Uint8Array): FrameOrigin;
}

/**
 * A standard `threshold`-of-`owners` vault on preprod, every owner with one bound device. `extra`
 * binds further devices: `{ owner, n }` is test device `n` under owner `owner`, appended to `devices`.
 */
export async function testRoom(
  owners = 2,
  threshold = 2,
  extra: readonly { readonly owner: number; readonly n: number }[] = [],
  /** Proposer devices: test device `n`, admitted by the owner devices `admitters` (every owner's first device by default). */
  proposerDevices: readonly { readonly n: number; readonly admitters?: readonly number[] }[] = [],
  /** Viewer devices: test device `n`, admitted by the owner device `admitter` (owner 1's by default). */
  viewerDevices: readonly { readonly n: number; readonly admitter?: number }[] = [],
): Promise<TestRoom> {
  const people = (await testParticipants()).slice(0, owners);
  const vault = await buildVaultFromParticipants({
    template: { kind: 'standard', threshold },
    owners: people.map(p => ({ vaultKeys: p.vaultKeys })),
    acknowledged: threshold === owners ? ['ALL_OWNERS_REQUIRED'] : [],
  });
  const id = vaultId(vault, 'preprod');
  const first = await Promise.all(people.map((p, i) => roomDevice(i + 1, id, p)));
  const more = await Promise.all(extra.map(e => roomDevice(e.n, id, people[e.owner])));
  const devices = [...first, ...more];
  const proposers = await Promise.all(proposerDevices.map(p => roomDevice(p.n, id, undefined, p.admitters ?? first.map(d => d.n))));
  const viewers = await Promise.all(viewerDevices.map(v => roomDevice(v.n, id, undefined, undefined, v.admitter ?? first[0].n)));
  const manifest = newManifest({
    vault,
    network: 'preprod',
    owners: people.map((p, i) => ({ vaultKeys: p.vaultKeys, devices: [first[i].binding, ...more.filter((_, k) => extra[k].owner === i).map(d => d.binding)] })),
    ...(proposers.length > 0 ? { proposers: proposers.map(p => ({ devices: [p.binding] })) } : {}),
    ...(viewers.length > 0 ? { viewers: viewers.map(v => ({ devices: [v.binding] })) } : {}),
    revisedAt: VECTOR_REVISED_AT,
  });
  const ctx = roomContext(manifest);
  return {
    people,
    vault,
    id,
    manifest,
    ctx,
    devices,
    proposers,
    viewers,
    origin: (device, proposalId) => ({ network: ctx.network, vaultId: ctx.vaultId, manifestHash: ctx.manifestHash, proposalId, from: device.deviceId }),
  };
}
