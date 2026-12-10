// @vitest-environment node
// Viewers and proposers at setup (GV-153, PROTOCOL section 12): what the vectors do not pin. One
// encoding per payload, the owner and keyless ACCEPTs kept apart, and the bounds and order rules of
// the proposers a state names and the admissions a BINDING carries. Test keys only.
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { encodeCanonicalCbor } from '../canonicalCbor';
import { decodeManifest, deviceIdOf, encodeParticipantBinding } from '../manifest';
import { decodeKeylessBindingMessage, decodeSignedKeylessAccept, keylessBody } from './keyless';
import { decodeSignedAccept } from './payloads';
import { decodeBindingMessage, decodeSetupState, encodeSetupState, fitsSetupState, openSetupState } from './setupState';

/* eslint-disable @typescript-eslint/no-explicit-any */
const V: any = JSON.parse(readFileSync(resolve(__dirname, '__fixtures__/invite-vectors.json'), 'utf8'));
const K = V.keyless;
const hex = (h: string) => Uint8Array.from(Buffer.from(h, 'hex'));
const toHex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const device = (who: string) => ({ ed25519Pub: hex(K.devices[who].ed25519Pub), x25519Pub: hex(K.devices[who].x25519Pub) });
const proposer = () => ({ role: 'proposer' as const, label: 'Bookkeeper', device: device('proposer') });
const setupId = hex(V.setupId);

describe('keyless payloads (GV-153)', () => {
  it('keeps an owner ACCEPT and a keyless ACCEPT apart: neither reader takes the other', () => {
    expect(decodeSignedAccept(hex(K.accepts.viewer.signedCbor)).ok).toBe(false);
    expect(decodeSignedKeylessAccept(hex(V.accept.cip8.signedCbor)).ok).toBe(false);
    expect(decodeKeylessBindingMessage(hex(K.bindingsRound.cosignerBinding.cbor)).ok).toBe(false);
    expect(decodeBindingMessage(hex(K.bindingsRound.keylessBindings.viewer)).ok).toBe(false);
  });

  it('takes a joiner’s label only in the form its binding is written in, so its body can always be built', () => {
    const decoded = decodeSignedKeylessAccept(hex(K.accepts.viewer.signedCbor));
    if (!decoded.ok) throw new Error('vector');
    const b = decoded.value.body;
    const raw = (label: string) => encodeCanonicalCbor({
      body: { v: 1, kind: 'accept-keyless', network: b.network, setupId: b.setupId, invite: b.invite, role: b.role, label, device: { ed25519Pub: b.device.ed25519Pub, x25519Pub: b.device.x25519Pub }, acceptedAt: b.acceptedAt },
      deviceSig: decoded.value.deviceSig,
      mac: decoded.value.mac,
    } as never);
    // A zero-width space passes the read rule and fails the write rule: refused, not stored to stall the setup.
    expect(decodeSignedKeylessAccept(raw('Acc​ountant'))).toMatchObject({ ok: false, code: 'BAD_FIELD', field: 'body.label' });
    // Not trimmed as a writer trims it.
    expect(decodeSignedKeylessAccept(raw(' Accountant'))).toMatchObject({ ok: false, code: 'BAD_FIELD', field: 'body.label' });
    expect(decodeSignedKeylessAccept(raw('Accountant')).ok).toBe(true);
  });

  it('computes one binding body for a joiner, whoever computes it', () => {
    const a = keylessBody(K.vaultId, proposer());
    const b = keylessBody(K.vaultId, { ...proposer(), device: { ...device('proposer') } });
    expect(a).toEqual(b);
    expect(a).toMatchObject({ role: 'proposer', deviceId: deviceIdOf(K.devices.proposer.ed25519Pub), bindingVersion: 1 });
    expect(a).not.toHaveProperty('credential');
  });

  it('names proposers in one order and within the bound, in a bindings state only', () => {
    const state = decodeSetupState(hex(K.bindingsRound.toCosigner.cbor));
    expect(state.ok).toBe(true);
    if (!state.ok || state.value.status === 'cancelled') return;
    const manifest = state.value.manifest;
    // The same proposers in another order encode the same.
    const twice = [proposer(), { role: 'proposer' as const, label: 'Second', device: device('viewer') }];
    const a = encodeSetupState({ setupId, seq: 1, status: 'bindings', manifest, proposers: twice });
    const b = encodeSetupState({ setupId, seq: 1, status: 'bindings', manifest, proposers: [...twice].reverse() });
    expect(toHex(a)).toBe(toHex(b));
    // Eleven proposers: more than a setup admits.
    const raw = (proposers: unknown) => encodeCanonicalCbor({ v: 1, kind: 'setup-state', setupId, seq: 1, status: 'bindings', manifest: manifestBytes(), proposers } as never);
    const one = { ed25519Pub: device('proposer').ed25519Pub, x25519Pub: device('proposer').x25519Pub, label: 'Bookkeeper' };
    expect(decodeSetupState(raw(Array.from({ length: 11 }, () => one)))).toMatchObject({ ok: false });
    expect(decodeSetupState(raw([]))).toMatchObject({ ok: false, code: 'BAD_FIELD', field: 'proposers' });
    expect(decodeSetupState(raw([one, one]))).toMatchObject({ ok: false, code: 'BAD_FIELD', field: 'proposers.order' });
  });

  it('says whether a state fits the cap before the initiator sends it', () => {
    const state = decodeSetupState(hex(K.final.cbor));
    if (!state.ok || state.value.status === 'cancelled') throw new Error('vector');
    expect(fitsSetupState({ setupId, seq: 2, status: 'final', manifest: state.value.manifest })).toBe(true);
    // A state its own reader would refuse (proposers in a final state) does not fit either.
    expect(fitsSetupState({ setupId, seq: 2, status: 'final', manifest: state.value.manifest, proposers: [proposer()] })).toBe(false);
  });

  it('takes admissions in one order, one per proposer', () => {
    const decoded = decodeBindingMessage(hex(K.bindingsRound.cosignerBinding.cbor));
    expect(decoded.ok && decoded.value.admissions).toHaveLength(1);
    if (!decoded.ok) return;
    const item = { proposer: hex(decoded.value.admissions?.[0].proposer as string), signature: hex(decoded.value.admissions?.[0].signature as string) };
    const raw = (admissions: unknown) => encodeCanonicalCbor({ v: 1, kind: 'binding', setupId, seq: 1, binding: encodeParticipantBinding(decoded.value.binding), admissions } as never);
    expect(decodeBindingMessage(raw([item, item]))).toMatchObject({ ok: false, code: 'BAD_FIELD', field: 'admissions.order' });
    expect(decodeBindingMessage(raw([]))).toMatchObject({ ok: false, code: 'BAD_FIELD', field: 'admissions' });
  });

  it('lets a two-owner cosigner take a bindings state only when it names a proposer to admit', async () => {
    const owner = { setupId, network: V.network, owners: 2, threshold: 2, ownKeys: keys('cosigner'), inviterKeys: keys('initiator'), ownDevice: device('cosigner'), allowKeyless: true };
    expect((await openSetupState(hex(K.bindingsRound.toCosigner.cbor), owner)).ok).toBe(true);
    expect(await openSetupState(hex(K.bindingsRound.toKeyless.cbor), owner)).toEqual({ ok: false, code: 'BAD_FIELD', field: 'status' });
    // A client that does not show keyless joiners takes neither the proposers to admit nor a final manifest with them.
    const { allowKeyless: _a, ...plain } = owner;
    expect(await openSetupState(hex(K.bindingsRound.toCosigner.cbor), plain)).toEqual({ ok: false, code: 'BAD_FIELD', field: 'proposers' });
    expect(await openSetupState(hex(K.final.cbor), { ...plain, appliedSeq: 1 })).toEqual({ ok: false, code: 'BAD_MANIFEST', field: 'roles' });
    // A keyless device takes it to sign its binding, and needs no vault keys of its own.
    const viewer = { setupId, network: V.network, owners: 2, threshold: 2, keyless: { role: 'viewer' as const }, inviterKeys: keys('initiator'), ownDevice: device('viewer') };
    expect((await openSetupState(hex(K.bindingsRound.toKeyless.cbor), viewer)).ok).toBe(true);
    // In the final manifest a keyless device looks for itself in its own role: the viewer is no proposer.
    expect(await openSetupState(hex(K.final.cbor), { ...viewer, keyless: { role: 'proposer' } })).toEqual({ ok: false, code: 'BAD_MANIFEST', field: 'own-device' });
    // Neither own keys nor a keyless role: the reader has nothing to check this device against.
    const { keyless: _k, ...none } = viewer;
    expect(await openSetupState(hex(K.final.cbor), none)).toEqual({ ok: false, code: 'BAD_FIELD', field: 'expectation' });
    // Both: the reader would not know which to check.
    expect(await openSetupState(hex(K.final.cbor), { ...viewer, ownKeys: keys('cosigner') })).toEqual({ ok: false, code: 'BAD_FIELD', field: 'expectation' });
  });
});

function keys(who: 'initiator' | 'cosigner') {
  return { payment: hex(K.owners[who].payment), stake: hex(K.owners[who].stake) };
}

/** The `bindings` manifest of the vectors, as the bytes a state carries. */
function manifestBytes(): Uint8Array {
  const decoded = decodeSetupState(hex(K.bindingsRound.toKeyless.cbor));
  if (!decoded.ok || decoded.value.status === 'cancelled') throw new Error('vector');
  const read = decodeManifest(decoded.value.manifestCbor);
  if (!read.ok) throw new Error('vector');
  return hex(read.cbor);
}
