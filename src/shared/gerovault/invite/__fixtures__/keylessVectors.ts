/**
 * The `keyless` section of `invite-vectors.json` (`PROTOCOL.md` section 12, GV-153): a two-owner
 * vault set up with a viewer and a proposer, both invited by link. The keyless ACCEPTs, the
 * `bindings` state with the proposer to admit, the cosigner's BINDING with its admission, the
 * keyless BINDINGs, and the final manifest; then inputs every reader must refuse. The seal layer is
 * the one of section 3 (keyless payloads use the kinds ACCEPT, BINDING and SETUP-STATE), so only
 * plaintexts are pinned here. Fixed inputs only: nothing here is a real wallet or device secret.
 */
import { ed25519 } from '@noble/curves/ed25519';
import { attestationBy, type TestParticipant } from '../../__fixtures__/manifest';
import { encodeCanonicalCbor } from '../../canonicalCbor';
import { hexToBytes } from '../../cbor';
import { OwnerDeviceBinding, bindingDeviceDigest, bindingDigest, deviceBinding, deviceIdOf, encodeManifest, newManifest, proposerAdmissionDigest, viewerAdmissionDigest } from '../../manifest';
import { InviteDevice, InviteVaultKeys, inviteVault } from '../bindings';
import { MAX_INVITE_LIFETIME_S } from '../constants';
import { bytesToHex } from '../codec';
import { KeylessAcceptBody, KeylessJoiner, encodeKeylessBindingMessage, encodeSignedKeylessAccept, keylessAcceptDigest, keylessAdmissionSubject, keylessBindingSubject, keylessBody } from '../keyless';
import { AcceptBody, InviteBody, acceptMac, acceptSubject, encodeSignedAccept, encodeSignedInvite, inviteDigest, inviteSubject, revokeHashOf } from '../payloads';
import { x25519PublicKey } from '../seal';
import { encodeBindingMessage, encodeSetupState } from '../setupState';

const hex = bytesToHex;
const NETWORK = 'cardano-preprod' as const;

export interface KeylessVectorInputs {
  readonly now: number;
  readonly setupId: Uint8Array;
  readonly fixed: (label: string, n?: number) => Uint8Array;
  /** The initiator and the cosigner (manifest test participants 0 and 1). */
  readonly people: readonly [TestParticipant, TestParticipant];
  readonly inviterStakeCredential: Uint8Array;
}

interface VectorDevice extends InviteDevice {
  readonly secret: Uint8Array;
}

const rawKeys = (p: TestParticipant): InviteVaultKeys => ({ payment: hexToBytes(p.vaultKeys.payment) as Uint8Array, stake: hexToBytes(p.vaultKeys.stake) as Uint8Array });
const sign = (digest: Uint8Array | string, secret: Uint8Array) => ed25519.sign(typeof digest === 'string' ? hexToBytes(digest) as Uint8Array : digest, secret);

function ownerBinding(owner: TestParticipant, device: VectorDevice, vaultId: string, label: string): OwnerDeviceBinding {
  const body = deviceBinding({ vaultId, role: 'owner', vaultKeys: owner.vaultKeys, ed25519Pub: hex(device.ed25519Pub), x25519Pub: hex(device.x25519Pub), label });
  return { ...body, deviceSig: hex(sign(bindingDeviceDigest(body), device.secret)), attestation: attestationBy(owner, { kind: 'binding', digest: bindingDigest(body), network: 'preprod' }) };
}

export async function buildKeylessVectors(input: KeylessVectorInputs): Promise<Record<string, unknown>> {
  const { now, setupId, fixed } = input;
  const [initiator, cosigner] = input.people;
  const device = (label: string): VectorDevice => {
    const secret = fixed(`keyless ${label} vault device secret`);
    return { secret, ed25519Pub: ed25519.getPublicKey(secret), x25519Pub: x25519PublicKey(fixed(`keyless ${label} device invite secret`)) };
  };
  const devices = { initiator: device('initiator'), cosigner: device('cosigner'), viewer: device('viewer'), proposer: device('proposer') };
  const deviceJson = (d: VectorDevice) => ({ secret: hex(d.secret), ed25519Pub: hex(d.ed25519Pub), x25519Pub: hex(d.x25519Pub) });

  const vault = await inviteVault(NETWORK, 2, [rawKeys(initiator), rawKeys(cosigner)]);
  const macKey = fixed('keyless link mac key');

  // ---- The link invitations, one per role -----------------------------------------------------
  const inviteOf = (role: 'viewer' | 'proposer'): InviteBody => ({
    network: NETWORK,
    setupId,
    vault: { name: 'Ops treasury', template: 'standard', threshold: 2, owners: 2 },
    inviter: { label: 'Adam', stakeCredential: input.inviterStakeCredential },
    participants: [{ label: 'Carla', status: 'accepted' }],
    replyKey: devices.initiator.x25519Pub,
    vaultKeys: rawKeys(initiator),
    revokeHash: revokeHashOf(fixed(`keyless ${role} revoke secret`)),
    issuedAt: now,
    expiresAt: now + MAX_INVITE_LIFETIME_S,
    role,
  });
  const invites = { viewer: inviteOf('viewer'), proposer: inviteOf('proposer') };
  const signedInvites = {
    viewer: encodeSignedInvite(invites.viewer, attestationBy(initiator, inviteSubject(invites.viewer), 'cip8')),
    proposer: encodeSignedInvite(invites.proposer, attestationBy(initiator, inviteSubject(invites.proposer), 'cip8')),
  };

  // ---- The keyless ACCEPTs --------------------------------------------------------------------
  const joiners: Record<'viewer' | 'proposer', KeylessJoiner> = {
    viewer: { role: 'viewer', label: 'Accountant', device: { ed25519Pub: devices.viewer.ed25519Pub, x25519Pub: devices.viewer.x25519Pub } },
    proposer: { role: 'proposer', label: 'Bookkeeper', device: { ed25519Pub: devices.proposer.ed25519Pub, x25519Pub: devices.proposer.x25519Pub } },
  };
  const acceptOf = (role: 'viewer' | 'proposer'): KeylessAcceptBody => ({
    network: NETWORK,
    setupId,
    invite: hexToBytes(inviteDigest(invites[role])) as Uint8Array,
    role,
    label: joiners[role].label,
    device: joiners[role].device,
    acceptedAt: now + 600,
  });
  const acceptJson = (role: 'viewer' | 'proposer') => {
    const body = acceptOf(role);
    const digest = keylessAcceptDigest(body);
    const deviceSig = sign(digest, devices[role].secret);
    const mac = acceptMac(macKey, digest);
    const signed = encodeSignedKeylessAccept(body, deviceSig, mac);
    return { digest, deviceSig: hex(deviceSig), mac: hex(mac), signedCbor: hex(signed), plaintextBytes: signed.length, body, deviceSigBytes: deviceSig, macBytes: mac };
  };
  const accepts = { viewer: acceptJson('viewer'), proposer: acceptJson('proposer') };

  // ---- The bindings round ---------------------------------------------------------------------
  const owners = { initiator: ownerBinding(initiator, devices.initiator, vault.vaultId, 'Adam'), cosigner: ownerBinding(cosigner, devices.cosigner, vault.vaultId, 'Carla') };
  const ownersManifest = (revisedAt: number, extra: Parameters<typeof newManifest>[0] extends infer I ? Partial<I> : never = {}) => newManifest({
    vault: vault.scripts,
    network: 'preprod',
    owners: [{ vaultKeys: initiator.vaultKeys, devices: [owners.initiator] }, { vaultKeys: cosigner.vaultKeys, devices: [owners.cosigner] }],
    revisedAt,
    ...extra,
  });
  const bindingsManifest = ownersManifest(now + 3600);
  const toCosigner = encodeSetupState({ setupId, seq: 1, status: 'bindings', manifest: bindingsManifest, proposers: [joiners.proposer] });
  const toKeyless = encodeSetupState({ setupId, seq: 1, status: 'bindings', manifest: bindingsManifest });

  const proposerAdmission = (by: VectorDevice) => ({ proposer: deviceIdOf(hex(devices.proposer.ed25519Pub)), signature: hex(sign(keylessAdmissionSubject(vault.vaultId, joiners.proposer), by.secret)) });
  const cosignerAnswer = encodeBindingMessage({ setupId, seq: 1, binding: owners.cosigner, admissions: [proposerAdmission(devices.cosigner)] });
  const keylessAnswer = (role: 'viewer' | 'proposer') => encodeKeylessBindingMessage({
    setupId,
    seq: 1,
    deviceId: deviceIdOf(hex(devices[role].ed25519Pub)),
    deviceSig: hex(sign(keylessBindingSubject(vault.vaultId, joiners[role]), devices[role].secret)),
  });
  const keylessAnswers = { viewer: keylessAnswer('viewer'), proposer: keylessAnswer('proposer') };

  // ---- The final manifest ---------------------------------------------------------------------
  const viewerBody = keylessBody(vault.vaultId, joiners.viewer);
  const proposerBody = keylessBody(vault.vaultId, joiners.proposer);
  const viewerBinding: OwnerDeviceBinding = {
    ...viewerBody,
    deviceSig: hex(sign(bindingDeviceDigest(viewerBody), devices.viewer.secret)),
    admittedBy: { deviceId: owners.initiator.deviceId, signature: hex(sign(viewerAdmissionDigest(viewerBody), devices.initiator.secret)) },
  };
  const admissions = [devices.initiator, devices.cosigner]
    .map(d => ({ deviceId: deviceIdOf(hex(d.ed25519Pub)), signature: hex(sign(proposerAdmissionDigest(proposerBody), d.secret)) }))
    .sort((a, b) => (a.deviceId < b.deviceId ? -1 : 1));
  const proposerBinding: OwnerDeviceBinding = { ...proposerBody, deviceSig: hex(sign(bindingDeviceDigest(proposerBody), devices.proposer.secret)), admissions };
  const finalManifest = ownersManifest(now + 7200, { viewers: [{ devices: [viewerBinding] }], proposers: [{ devices: [proposerBinding] }] });
  const final = encodeSetupState({ setupId, seq: 2, status: 'final', manifest: finalManifest });

  // ---- Inputs every reader must refuse --------------------------------------------------------
  const negative: unknown[] = [];
  const otherSetup = new Uint8Array(16);
  const signedWith = (body: KeylessAcceptBody, secret: Uint8Array, mac?: Uint8Array) => {
    const digest = keylessAcceptDigest(body);
    return hex(encodeSignedKeylessAccept(body, sign(digest, secret), mac ?? acceptMac(macKey, digest)));
  };
  // Keyless ACCEPT (target `keylessAccept`: openSignedKeylessAccept with the viewer invitation's context)
  negative.push({ target: 'keylessAccept', name: 'signed by another device key', input: signedWith(acceptOf('viewer'), devices.proposer.secret), code: 'BAD_SIGNATURE' });
  negative.push({ target: 'keylessAccept', name: 'MAC under another key', input: signedWith(acceptOf('viewer'), devices.viewer.secret, acceptMac(fixed('not the link mac key'), keylessAcceptDigest(acceptOf('viewer')))), code: 'BAD_MAC' });
  negative.push({ target: 'keylessAccept', name: 'joins in another role than the invitation named', input: signedWith({ ...acceptOf('viewer'), role: 'proposer' }, devices.viewer.secret), code: 'BAD_FIELD' });
  negative.push({ target: 'keylessAccept', name: 'answers the proposer invitation', input: hex(encodeSignedKeylessAccept(accepts.proposer.body, accepts.proposer.deviceSigBytes, accepts.proposer.macBytes)), code: 'WRONG_INVITE' });
  negative.push({ target: 'keylessAccept', name: 'other setup', input: signedWith({ ...acceptOf('viewer'), setupId: otherSetup }, devices.viewer.secret), code: 'WRONG_SETUP' });
  // Opened at the invitation's expiry (`now`), so the time is not ahead of the reader's clock.
  negative.push({ target: 'keylessAccept', name: 'accepted after the invitation expired', input: signedWith({ ...acceptOf('viewer'), acceptedAt: invites.viewer.expiresAt }, devices.viewer.secret), now: invites.viewer.expiresAt, code: 'EXPIRED' });
  negative.push({ target: 'keylessAccept', name: 'dated ahead of the reader’s clock', input: signedWith({ ...acceptOf('viewer'), acceptedAt: now + 600 + 301 }, devices.viewer.secret), code: 'NOT_YET_VALID' });
  negative.push({ target: 'keylessAccept', name: 'an owner ACCEPT is no keyless one', input: hex(encodeCanonicalCbor({ body: { v: 1, kind: 'accept' }, deviceSig: new Uint8Array(64), mac: new Uint8Array(32) } as never)), code: 'BAD_FIELD' });
  // Keyless BINDING (target `keylessBinding`: openKeylessBindingMessage, sentSeq 1, both joiners known)
  const keylessWith = (role: 'viewer' | 'proposer', overrides: { seq?: number; setupId?: Uint8Array; secret?: Uint8Array; vaultId?: string }) => hex(encodeKeylessBindingMessage({
    setupId: overrides.setupId ?? setupId,
    seq: overrides.seq ?? 1,
    deviceId: deviceIdOf(hex(devices[role].ed25519Pub)),
    deviceSig: hex(sign(keylessBindingSubject(overrides.vaultId ?? vault.vaultId, joiners[role]), overrides.secret ?? devices[role].secret)),
  }));
  negative.push({ target: 'keylessBinding', name: 'signed by another device', input: keylessWith('viewer', { secret: devices.proposer.secret }), code: 'BAD_BINDING' });
  negative.push({ target: 'keylessBinding', name: 'for another vault id', input: keylessWith('viewer', { vaultId: 'ab'.repeat(32) }), code: 'BAD_BINDING' });
  negative.push({ target: 'keylessBinding', name: 'answers a state not sent yet', input: keylessWith('viewer', { seq: 2 }), code: 'BAD_FIELD' });
  negative.push({ target: 'keylessBinding', name: 'other setup', input: keylessWith('viewer', { setupId: otherSetup }), code: 'WRONG_SETUP' });
  negative.push({
    target: 'keylessBinding',
    name: 'a device that did not join',
    input: hex(encodeKeylessBindingMessage({ setupId, seq: 1, deviceId: deviceIdOf(hex(devices.cosigner.ed25519Pub)), deviceSig: hex(sign(new Uint8Array(32), devices.cosigner.secret)) })),
    code: 'BAD_BINDING',
  });
  // BINDING with admissions (target `admissions`: openBindingMessage, the proposer named, sentSeq 1)
  negative.push({ target: 'admissions', name: 'an admission signed by another device', input: hex(encodeBindingMessage({ setupId, seq: 1, binding: owners.cosigner, admissions: [proposerAdmission(devices.initiator)] })), code: 'BAD_SIGNATURE' });
  negative.push({
    target: 'admissions',
    name: 'an admission of a proposer the setup did not name',
    input: hex(encodeBindingMessage({ setupId, seq: 1, binding: owners.cosigner, admissions: [{ proposer: deviceIdOf(hex(devices.viewer.ed25519Pub)), signature: hex(sign(keylessAdmissionSubject(vault.vaultId, joiners.viewer), devices.cosigner.secret)) }] })),
    code: 'BAD_FIELD',
  });
  // SETUP_STATE as the viewer (target `keylessState`) and as the cosigner (target `ownerState`)
  negative.push({ target: 'keylessState', name: 'final without this device (left out)', input: hex(encodeSetupState({ setupId, seq: 2, status: 'final', manifest: ownersManifest(now + 7200, { proposers: [{ devices: [proposerBinding] }] }) })), code: 'BAD_MANIFEST' });
  // A viewer admitted by a device that is no owner's: the manifest's own reader refuses it (decodeManifest).
  negative.push({
    target: 'keylessState',
    name: 'a viewer binding signed by another device',
    input: hex(encodeSetupState({ setupId, seq: 2, status: 'final', manifest: ownersManifest(now + 7200, { viewers: [{ devices: [{ ...viewerBinding, deviceSig: hex(sign(bindingDeviceDigest(viewerBody), devices.proposer.secret)) }] }] }) })),
    code: 'BAD_BINDING',
  });
  negative.push({
    target: 'ownerState',
    name: 'a proposer admission by another key',
    input: hex(encodeSetupState({ setupId, seq: 2, status: 'final', manifest: ownersManifest(now + 7200, { proposers: [{ devices: [{ ...proposerBinding, admissions: admissions.map(a => ({ ...a, signature: hex(sign(proposerAdmissionDigest(proposerBody), devices.viewer.secret)) })) }] }] }) })),
    code: 'BAD_BINDING',
  });
  negative.push({ target: 'ownerState', name: 'bindings for two owners with no proposer to admit', input: hex(toKeyless), code: 'BAD_FIELD' });
  negative.push({
    target: 'ownerState',
    name: 'proposers to admit in a final state',
    input: hex(encodeCanonicalCbor({ v: 1, kind: 'setup-state', setupId, seq: 2, status: 'final', manifest: hexToBytes(encodeManifest(finalManifest)) as Uint8Array, proposers: [{ ed25519Pub: devices.proposer.ed25519Pub, x25519Pub: devices.proposer.x25519Pub, label: 'Bookkeeper' }] } as never)),
    code: 'BAD_FIELD',
  });
  negative.push({
    target: 'ownerState',
    name: 'a viewer in the bindings manifest',
    input: hex(encodeSetupState({ setupId, seq: 1, status: 'bindings', manifest: ownersManifest(now + 3600, { viewers: [{ devices: [viewerBinding] }] }), proposers: [joiners.proposer] })),
    code: 'BAD_MANIFEST',
  });
  // An owner ACCEPT answering the viewer invitation (target `ownerAccept`: openSignedAccept with that
  // invitation's context and its role): refused before anything else, though it is well signed.
  const ownerAnswer: AcceptBody = {
    network: NETWORK, setupId, invite: hexToBytes(inviteDigest(invites.viewer)) as Uint8Array, label: 'Carla',
    stakeCredential: new Uint8Array(28).fill(7), vaultKeys: rawKeys(cosigner),
    device: { ed25519Pub: devices.cosigner.ed25519Pub, x25519Pub: devices.cosigner.x25519Pub }, acceptedAt: now + 600,
  };
  const ownerAnswerDigest = acceptSubject(ownerAnswer).digest;
  negative.push({
    target: 'ownerAccept',
    name: 'an owner ACCEPT answering a viewer invitation',
    input: hex(encodeSignedAccept(ownerAnswer, attestationBy(cosigner, acceptSubject(ownerAnswer), 'cip8'), acceptMac(macKey, ownerAnswerDigest), owners.cosigner)),
    code: 'BAD_FIELD',
    field: 'role',
  });
  // More keyless states (target `keylessState`, the viewer's context) and owner states (`ownerState`).
  negative.push({
    target: 'keylessState',
    name: 'a bindings state without the inviter\u2019s binding',
    input: hex(encodeSetupState({ setupId, seq: 1, status: 'bindings', manifest: newManifest({ vault: vault.scripts, network: 'preprod', owners: [{ vaultKeys: initiator.vaultKeys }, { vaultKeys: cosigner.vaultKeys }], revisedAt: now + 3600 }) })),
    code: 'BAD_MANIFEST',
    field: 'inviter-unbound',
  });
  negative.push({
    target: 'keylessState',
    name: 'a viewer admitted by an owner device that is not the inviter\u2019s',
    input: hex(encodeSetupState({ setupId, seq: 2, status: 'final', manifest: ownersManifest(now + 7200, { viewers: [{ devices: [{ ...viewerBinding, admittedBy: { deviceId: owners.cosigner.deviceId, signature: hex(sign(viewerAdmissionDigest(viewerBody), devices.cosigner.secret)) } }] }] }) })),
    code: 'BAD_BINDING',
    field: 'viewer.admittedBy',
  });
  negative.push({
    target: 'ownerState',
    name: 'proposer admissions that are viewer admissions (another role)',
    input: hex(encodeSetupState({ setupId, seq: 2, status: 'final', manifest: ownersManifest(now + 7200, { proposers: [{ devices: [{ ...proposerBinding, admissions: [devices.initiator, devices.cosigner].map(d => ({ deviceId: deviceIdOf(hex(d.ed25519Pub)), signature: hex(sign(viewerAdmissionDigest(proposerBody), d.secret)) })).sort((a, b) => (a.deviceId < b.deviceId ? -1 : 1)) }] }] }) })),
    code: 'BAD_BINDING',
    field: 'proposer.admissions',
  });
  // A role invitation opened by a client that answers as an owner only (target `inviteOpen`: openSignedInvite, default roles).
  negative.push({ target: 'inviteOpen', name: 'a viewer invitation, opened as an owner\u2019s', input: hex(signedInvites.viewer), code: 'BAD_FIELD', field: 'body.role' });
  negative.push({ target: 'inviteOpen', name: 'a proposer invitation, opened as an owner\u2019s', input: hex(signedInvites.proposer), code: 'BAD_FIELD', field: 'body.role' });
  // INVITE (target `invite`: decodeSignedInvite): a keyless invitation goes by QR or link only.
  const i = invites.viewer;
  const sig = attestationBy(initiator, inviteSubject(i), 'cip8');
  const rawInvite = (extra: Record<string, unknown>) => hex(encodeCanonicalCbor({
    body: {
      v: 1, kind: 'invite', network: i.network, setupId: i.setupId,
      vault: { name: i.vault.name, template: i.vault.template, threshold: i.vault.threshold, owners: i.vault.owners },
      inviter: { label: i.inviter.label, stakeCredential: i.inviter.stakeCredential },
      participants: i.participants.map(p => ({ label: p.label, status: p.status })),
      replyKey: i.replyKey, vaultKeys: { payment: i.vaultKeys.payment, stake: i.vaultKeys.stake },
      revokeHash: i.revokeHash, issuedAt: i.issuedAt, expiresAt: i.expiresAt, ...extra,
    },
    sig: { method: sig.method, proof: hexToBytes(sig.proof) as Uint8Array },
  } as never));
  negative.push({ target: 'invite', name: 'a keyless invitation addressed to a stake credential', input: rawInvite({ role: 'viewer', invitee: input.inviterStakeCredential }), code: 'BAD_FIELD' });
  negative.push({ target: 'invite', name: 'a role that is neither viewer nor proposer', input: rawInvite({ role: 'owner' }), code: 'BAD_FIELD' });

  const joinerJson = (j: KeylessJoiner) => ({ role: j.role, label: j.label, ed25519Pub: hex(j.device.ed25519Pub), x25519Pub: hex(j.device.x25519Pub) });
  const strip = ({ body: _body, deviceSigBytes: _s, macBytes: _m, ...rest }: ReturnType<typeof acceptJson>) => rest;
  return {
    note: 'Viewers and proposers at setup (PROTOCOL.md section 12, GV-153). A two-owner vault (initiator and cosigner, both bound) with a viewer and a proposer invited by link. Keyless payloads are signed by the vault device key. The MAC key stands for the link’s HKDF output (section 5). Plaintexts only: they are sealed as in section 3.',
    devices: { initiator: deviceJson(devices.initiator), cosigner: deviceJson(devices.cosigner), viewer: deviceJson(devices.viewer), proposer: deviceJson(devices.proposer) },
    owners: { initiator: { payment: initiator.vaultKeys.payment, stake: initiator.vaultKeys.stake }, cosigner: { payment: cosigner.vaultKeys.payment, stake: cosigner.vaultKeys.stake } },
    vaultId: vault.vaultId,
    macKey: hex(macKey),
    joiners: { viewer: joinerJson(joiners.viewer), proposer: joinerJson(joiners.proposer) },
    invites: {
      viewer: { digest: inviteDigest(invites.viewer), expiresAt: invites.viewer.expiresAt, signedCbor: hex(signedInvites.viewer) },
      proposer: { digest: inviteDigest(invites.proposer), expiresAt: invites.proposer.expiresAt, signedCbor: hex(signedInvites.proposer) },
    },
    accepts: { viewer: strip(accepts.viewer), proposer: strip(accepts.proposer) },
    bodies: {
      viewer: { bindingDigest: bindingDigest(viewerBody), deviceDigest: bindingDeviceDigest(viewerBody), admissionDigest: viewerAdmissionDigest(viewerBody) },
      proposer: { bindingDigest: bindingDigest(proposerBody), deviceDigest: bindingDeviceDigest(proposerBody), admissionDigest: proposerAdmissionDigest(proposerBody) },
    },
    bindingsRound: {
      toCosigner: { seq: 1, cbor: hex(toCosigner), plaintextBytes: toCosigner.length },
      toKeyless: { seq: 1, cbor: hex(toKeyless) },
      cosignerBinding: { cbor: hex(cosignerAnswer), plaintextBytes: cosignerAnswer.length },
      keylessBindings: { viewer: hex(keylessAnswers.viewer), proposer: hex(keylessAnswers.proposer) },
    },
    final: { seq: 2, manifestCbor: encodeManifest(finalManifest), cbor: hex(final), plaintextBytes: final.length },
    negative,
  };
}
