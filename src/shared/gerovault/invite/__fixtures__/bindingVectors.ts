/**
 * The `bindings` section of `invite-vectors.json` (`PROTOCOL.md` section 9): a two-owner ACCEPT
 * that carries its device binding, and the three-owner exchange (SETUP_STATE "bindings", a
 * BINDING, SETUP_STATE "final"). Fixed inputs only, as in `inviteVectors.ts`: nothing here is a
 * real wallet or device secret.
 */
import { ed25519 } from '@noble/curves/ed25519';
import { attestationBy, type TestParticipant } from '../../__fixtures__/manifest';
import { encodeCanonicalCbor } from '../../canonicalCbor';
import { hexToBytes } from '../../cbor';
import { OwnerDeviceBinding, bindingDeviceDigest, bindingDigest, deviceBinding, encodeManifest, encodeParticipantBinding, newManifest } from '../../manifest';
import { InviteDevice, InviteVaultKeys, inviteVault } from '../bindings';
import { MAX_INVITE_LIFETIME_S } from '../constants';
import { bytesToHex } from '../codec';
import { AcceptBody, InviteBody, acceptDigest, acceptSubject, encodeSignedAccept, encodeSignedInvite, inviteDigest, inviteSubject, revokeHashOf } from '../payloads';
import { SealRandomness, bodyAad, sealForRecipients, x25519PublicKey } from '../seal';
import { encodeBindingMessage, encodeSetupCancel, encodeSetupState } from '../setupState';

const hex = bytesToHex;
const NETWORK = 'cardano-preprod' as const;

export interface BindingVectorInputs {
  readonly now: number;
  readonly setupId: Uint8Array;
  readonly fixed: (label: string, n?: number) => Uint8Array;
  readonly sealRandomness: (prefix: string, count: number) => SealRandomness;
  /** The initiator, the cosigner and a third owner (manifest test participants 0, 1 and 2). */
  readonly people: readonly [TestParticipant, TestParticipant, TestParticipant];
  /** Their device invite secrets (the initiator's and the cosigner's are the ones of the invite vectors). */
  readonly inviteSecrets: readonly [Uint8Array, Uint8Array, Uint8Array];
  readonly inviterStakeCredential: Uint8Array;
  readonly cosignerStakeCredential: Uint8Array;
}

interface VectorDevice extends InviteDevice {
  readonly secret: Uint8Array;
}

const rawKeys = (p: TestParticipant): InviteVaultKeys => ({ payment: hexToBytes(p.vaultKeys.payment) as Uint8Array, stake: hexToBytes(p.vaultKeys.stake) as Uint8Array });

/** A binding signed by the device key and attested (CIP-8) by the owner's vault payment key. */
export function vectorBinding(owner: TestParticipant, device: VectorDevice, vaultId: string, label: string): OwnerDeviceBinding {
  const body = deviceBinding({ vaultId, role: 'owner', vaultKeys: owner.vaultKeys, ed25519Pub: hex(device.ed25519Pub), x25519Pub: hex(device.x25519Pub), label });
  const deviceSig = hex(ed25519.sign(hexToBytes(bindingDeviceDigest(body)) as Uint8Array, device.secret));
  return { ...body, deviceSig, attestation: attestationBy(owner, { kind: 'binding', digest: bindingDigest(body), network: 'preprod' }) };
}

export async function buildBindingVectors(input: BindingVectorInputs): Promise<Record<string, unknown>> {
  const { now, setupId, fixed, sealRandomness } = input;
  const [initiator, cosigner, third] = input.people;
  const device = (label: string, inviteSecret: Uint8Array): VectorDevice => {
    const secret = fixed(`${label} vault device secret`);
    return { secret, ed25519Pub: ed25519.getPublicKey(secret), x25519Pub: x25519PublicKey(inviteSecret) };
  };
  const devices = {
    initiator: device('initiator', input.inviteSecrets[0]),
    cosigner: device('cosigner', input.inviteSecrets[1]),
    third: device('third owner', input.inviteSecrets[2]),
  };
  const replyKey = devices.initiator.x25519Pub;
  const replyRecipient = [{ slot: 0, key: replyKey }];
  const deviceJson = (d: VectorDevice) => ({ secret: hex(d.secret), ed25519Pub: hex(d.ed25519Pub), x25519Pub: hex(d.x25519Pub) });

  // ---- Two owners: the cosigner knows both key sets, so its binding rides in the ACCEPT -------
  const two = await inviteVault(NETWORK, 2, [rawKeys(initiator), rawKeys(cosigner)]);
  const revokeSecret2 = fixed('two-owner invite revoke secret');
  const invite2: InviteBody = {
    network: NETWORK,
    setupId,
    vault: { name: 'Joint savings', template: 'standard', threshold: 2, owners: 2 },
    inviter: { label: 'Adam', stakeCredential: input.inviterStakeCredential },
    invitee: input.cosignerStakeCredential,
    participants: [],
    replyKey,
    vaultKeys: rawKeys(initiator),
    revokeHash: revokeHashOf(revokeSecret2),
    issuedAt: now,
    expiresAt: now + MAX_INVITE_LIFETIME_S,
  };
  const signedInvite2 = encodeSignedInvite(invite2, attestationBy(initiator, inviteSubject(invite2), 'cip8'));
  const accept2: AcceptBody = {
    network: NETWORK,
    setupId,
    invite: hexToBytes(inviteDigest(invite2)) as Uint8Array,
    label: 'Carla',
    stakeCredential: input.cosignerStakeCredential,
    vaultKeys: rawKeys(cosigner),
    device: { ed25519Pub: devices.cosigner.ed25519Pub, x25519Pub: devices.cosigner.x25519Pub },
    acceptedAt: now + 3600,
  };
  const accept2Sig = attestationBy(cosigner, acceptSubject(accept2), 'cip8');
  const cosignerBinding2 = vectorBinding(cosigner, devices.cosigner, two.vaultId, 'Carla');
  const signedAccept2 = encodeSignedAccept(accept2, accept2Sig, undefined, cosignerBinding2);
  const accept2Rnd = sealRandomness('two-owner accept', 1);
  const accept2Sealed = sealForRecipients('ACCEPT', setupId, signedAccept2, replyRecipient, accept2Rnd);
  // The final manifest of the two-owner vault, sealed for the cosigner as SETUP_STATE "final".
  const initiatorBinding2 = vectorBinding(initiator, devices.initiator, two.vaultId, 'Adam');
  const manifest2 = newManifest({
    vault: two.scripts,
    network: 'preprod',
    owners: [{ vaultKeys: initiator.vaultKeys, devices: [initiatorBinding2] }, { vaultKeys: cosigner.vaultKeys, devices: [cosignerBinding2] }],
    revisedAt: now + 3700,
  });
  const final2 = encodeSetupState({ setupId, seq: 1, status: 'final', manifest: manifest2 });
  const final2Rnd = sealRandomness('two-owner final state', 1);
  const final2Sealed = sealForRecipients('SETUP-STATE', setupId, final2, [{ slot: 0, key: devices.cosigner.x25519Pub }], final2Rnd);

  // The same setup cancelled instead: the revoke secret of the invitation the cosigner accepted, no manifest.
  const cancel2 = encodeSetupCancel({ setupId, seq: 2, secret: revokeSecret2 });
  const cancel2Rnd = sealRandomness('two-owner cancelled state', 1);
  const cancel2Sealed = sealForRecipients('SETUP-STATE', setupId, cancel2, [{ slot: 0, key: devices.cosigner.x25519Pub }], cancel2Rnd);

  // ---- Three owners: "bindings", a BINDING, "final" ------------------------------------------
  const three = await inviteVault(NETWORK, 2, [rawKeys(initiator), rawKeys(cosigner), rawKeys(third)]);
  const bindings3 = {
    initiator: vectorBinding(initiator, devices.initiator, three.vaultId, 'Adam'),
    cosigner: vectorBinding(cosigner, devices.cosigner, three.vaultId, 'Carla'),
    third: vectorBinding(third, devices.third, three.vaultId, 'Dan'),
  };
  const manifest3 = (bound: readonly ('initiator' | 'cosigner' | 'third')[]) => newManifest({
    vault: three.scripts,
    network: 'preprod',
    owners: [
      { vaultKeys: initiator.vaultKeys, devices: bound.includes('initiator') ? [bindings3.initiator] : [] },
      { vaultKeys: cosigner.vaultKeys, devices: bound.includes('cosigner') ? [bindings3.cosigner] : [] },
      { vaultKeys: third.vaultKeys, devices: bound.includes('third') ? [bindings3.third] : [] },
    ],
    revisedAt: now + 7200,
  });
  const manifestBindings = manifest3(['initiator']);
  const manifestFinal = manifest3(['initiator', 'cosigner', 'third']);
  const toCosigner = [{ slot: 0, key: devices.cosigner.x25519Pub }];
  const state1 = encodeSetupState({ setupId, seq: 1, status: 'bindings', manifest: manifestBindings });
  const state1Rnd = sealRandomness('bindings state', 1);
  const state1Sealed = sealForRecipients('SETUP-STATE', setupId, state1, toCosigner, state1Rnd);
  const bindingMessage = encodeBindingMessage({ setupId, seq: 1, binding: bindings3.cosigner });
  const bindingRnd = sealRandomness('binding answer', 1);
  const bindingSealed = sealForRecipients('BINDING', setupId, bindingMessage, replyRecipient, bindingRnd);
  const state2 = encodeSetupState({ setupId, seq: 2, status: 'final', manifest: manifestFinal });
  const state2Rnd = sealRandomness('final state', 1);
  const state2Sealed = sealForRecipients('SETUP-STATE', setupId, state2, toCosigner, state2Rnd);

  // ---- Inputs every reader must refuse -------------------------------------------------------
  const negative: unknown[] = [];
  const otherSetup = new Uint8Array(16);
  // ACCEPT (target `accept`: openSignedAccept with the two-owner invitation's context)
  negative.push({ target: 'accept', name: 'two owners, no binding', input: hex(encodeSignedAccept(accept2, accept2Sig)), code: 'BAD_BINDING' });
  negative.push({
    target: 'accept',
    name: 'binding of another device than the ACCEPT names',
    input: hex(encodeSignedAccept(accept2, accept2Sig, undefined, vectorBinding(cosigner, devices.third, two.vaultId, 'Carla'))),
    code: 'BAD_BINDING',
  });
  negative.push({
    target: 'accept',
    name: 'binding for another vault id',
    input: hex(encodeSignedAccept(accept2, accept2Sig, undefined, bindings3.cosigner)),
    code: 'BAD_BINDING',
  });
  negative.push({
    target: 'accept',
    name: 'binding attested by another owner',
    input: hex(encodeSignedAccept(accept2, accept2Sig, undefined, { ...cosignerBinding2, attestation: attestationBy(third, { kind: 'binding', digest: bindingDigest(cosignerBinding2), network: 'preprod' }) })),
    code: 'BAD_BINDING',
  });
  negative.push({
    target: 'accept',
    name: 'device signature by another device key',
    input: hex(encodeSignedAccept(accept2, accept2Sig, undefined, { ...cosignerBinding2, deviceSig: hex(ed25519.sign(hexToBytes(bindingDeviceDigest(cosignerBinding2)) as Uint8Array, devices.third.secret)) })),
    code: 'BAD_BINDING',
  });
  // A binding in an ACCEPT of a vault with three owners (target `acceptThree`: owners 3 in the context)
  negative.push({ target: 'acceptThree', name: 'three owners, a binding', input: hex(signedAccept2), code: 'BAD_BINDING' });
  // BINDING (target `binding`: openBindingMessage for the three-owner vault, sentSeq 1)
  negative.push({ target: 'binding', name: 'other setup', input: hex(encodeBindingMessage({ setupId: otherSetup, seq: 1, binding: bindings3.cosigner })), code: 'WRONG_SETUP' });
  negative.push({ target: 'binding', name: 'answers a state not sent yet', input: hex(encodeBindingMessage({ setupId, seq: 2, binding: bindings3.cosigner })), code: 'BAD_FIELD' });
  negative.push({ target: 'binding', name: 'for the two-owner vault id', input: hex(encodeBindingMessage({ setupId, seq: 1, binding: cosignerBinding2 })), code: 'BAD_BINDING' });
  negative.push({ target: 'binding', name: 'an owner who is not in the setup', input: hex(encodeBindingMessage({ setupId, seq: 1, binding: bindings3.initiator })), code: 'BAD_BINDING' });
  // SETUP_STATE (target `setupState`: openSetupState as the cosigner of the three-owner vault)
  negative.push({ target: 'setupState', name: 'other setup', input: hex(encodeSetupState({ setupId: otherSetup, seq: 1, status: 'bindings', manifest: manifestBindings })), code: 'WRONG_SETUP' });
  negative.push({ target: 'setupState', name: 'no newer than the one applied', input: hex(state1), appliedSeq: 1, code: 'STALE_SEQ' });
  negative.push({ target: 'setupState', name: 'final with an owner unbound', input: hex(encodeSetupState({ setupId, seq: 2, status: 'final', manifest: manifest3(['initiator', 'cosigner']) })), code: 'BAD_MANIFEST' });
  negative.push({ target: 'setupState', name: 'final without this device\'s binding', input: hex(encodeSetupState({ setupId, seq: 2, status: 'final', manifest: manifest3(['initiator', 'third']) })), code: 'BAD_MANIFEST' });
  negative.push({ target: 'setupState', name: 'another vault (two owners)', input: hex(final2), code: 'BAD_MANIFEST' });
  negative.push({
    target: 'setupState',
    name: 'a binding attested by another owner',
    input: hex(encodeSetupState({
      setupId,
      seq: 1,
      status: 'bindings',
      manifest: newManifest({
        vault: three.scripts,
        network: 'preprod',
        owners: [
          { vaultKeys: initiator.vaultKeys, devices: [{ ...bindings3.initiator, attestation: attestationBy(third, { kind: 'binding', digest: bindingDigest(bindings3.initiator), network: 'preprod' }) }] },
          { vaultKeys: cosigner.vaultKeys },
          { vaultKeys: third.vaultKeys },
        ],
        revisedAt: now + 7200,
      }),
    })),
    code: 'BAD_BINDING',
  });
  // `bindings` is for three or more owners (target `setupStateTwo`: the two-owner cosigner's context)
  negative.push({
    target: 'setupStateTwo',
    name: 'status bindings for two owners',
    input: hex(encodeSetupState({ setupId, seq: 1, status: 'bindings', manifest: newManifest({ vault: two.scripts, network: 'preprod', owners: [{ vaultKeys: initiator.vaultKeys, devices: [initiatorBinding2] }, { vaultKeys: cosigner.vaultKeys }], revisedAt: now + 3700 }) })),
    code: 'BAD_FIELD',
  });

  // A cancel must open the revoke hash of the invitation that was accepted, and carry nothing else
  // (target `setupStateTwo`: the two-owner cosigner's context, with that invitation's revokeHash).
  const rawState = (fields: Record<string, unknown>) => encodeCanonicalCbor({ v: 1, kind: 'setup-state', setupId, seq: 2, status: 'cancelled', ...fields } as never);
  negative.push({ target: 'setupStateTwo', name: 'cancelled with another secret', input: hex(encodeSetupCancel({ setupId, seq: 2, secret: fixed('not the revoke secret') })), code: 'BAD_REVOKE' });
  negative.push({ target: 'setupStateTwo', name: 'cancelled without a secret', input: hex(rawState({})), code: 'BAD_FIELD' });
  negative.push({ target: 'setupStateTwo', name: 'cancelled with a manifest', input: hex(rawState({ secret: revokeSecret2, manifest: hexToBytes(encodeManifest(manifest2)) as Uint8Array })), code: 'BAD_FIELD' });
  negative.push({ target: 'setupStateTwo', name: 'cancelled for another setup', input: hex(encodeSetupCancel({ setupId: otherSetup, seq: 2, secret: revokeSecret2 })), code: 'WRONG_SETUP' });
  negative.push({ target: 'setupStateTwo', name: 'cancelled, no newer than the state applied', input: hex(cancel2), appliedSeq: 2, code: 'STALE_SEQ' });
  negative.push({
    target: 'setupStateTwo',
    name: 'a final state that also carries a secret',
    input: hex(encodeCanonicalCbor({ v: 1, kind: 'setup-state', setupId, seq: 2, status: 'final', manifest: hexToBytes(encodeManifest(manifest2)) as Uint8Array, secret: revokeSecret2 } as never)),
    code: 'BAD_FIELD',
  });

  const sealOf = (kind: string, rnd: SealRandomness, sealed: unknown) => ({ kind, contentKey: hex(rnd.contentKey), nonce: hex(rnd.nonce), ephemeralSecret: hex(rnd.wraps[0].ephemeralSecret), wrapNonce: hex(rnd.wraps[0].nonce), sealed });
  const bindingJson = (b: OwnerDeviceBinding) => ({ cbor: hex(encodeParticipantBinding(b)), digest: bindingDigest(b), deviceDigest: bindingDeviceDigest(b), deviceSig: b.deviceSig, attestation: b.attestation });
  return {
    note: 'Device bindings and the setup state (PROTOCOL.md section 9). The vault device keys are Ed25519 keys from the fixed secrets below; x25519Pub is the device invite key. Bindings and manifests are byte strings of the canonical CBOR the manifest module writes.',
    devices: { initiator: deviceJson(devices.initiator), cosigner: deviceJson(devices.cosigner), third: deviceJson(devices.third) },
    owners: {
      initiator: { payment: initiator.vaultKeys.payment, stake: initiator.vaultKeys.stake },
      cosigner: { payment: cosigner.vaultKeys.payment, stake: cosigner.vaultKeys.stake },
      third: { payment: third.vaultKeys.payment, stake: third.vaultKeys.stake },
    },
    twoOwner: {
      threshold: 2,
      vaultId: two.vaultId,
      paymentScript: two.scripts.payment.cbor,
      stakeScript: two.scripts.stake.cbor,
      invite: { digest: inviteDigest(invite2), expiresAt: invite2.expiresAt, signedCbor: hex(signedInvite2) },
      binding: bindingJson(cosignerBinding2),
      accept: {
        digest: acceptDigest(accept2),
        signedCbor: hex(signedAccept2),
        plaintextBytes: signedAccept2.length,
        seal: { ...sealOf('ACCEPT', accept2Rnd, accept2Sealed), bodyAad: hex(bodyAad('ACCEPT', setupId)) },
      },
      final: {
        seq: 1,
        status: 'final',
        manifestCbor: encodeManifest(manifest2),
        cbor: hex(final2),
        seal: { ...sealOf('SETUP-STATE', final2Rnd, final2Sealed), bodyAad: hex(bodyAad('SETUP-STATE', setupId)) },
      },
      cancelled: {
        seq: 2,
        status: 'cancelled',
        secret: hex(revokeSecret2),
        revokeHash: hex(revokeHashOf(revokeSecret2)),
        cbor: hex(cancel2),
        plaintextBytes: cancel2.length,
        seal: sealOf('SETUP-STATE', cancel2Rnd, cancel2Sealed),
      },
    },
    threeOwner: {
      threshold: 2,
      vaultId: three.vaultId,
      bindings: { initiator: bindingJson(bindings3.initiator), cosigner: bindingJson(bindings3.cosigner), third: bindingJson(bindings3.third) },
      state1: { seq: 1, status: 'bindings', manifestCbor: encodeManifest(manifestBindings), cbor: hex(state1), plaintextBytes: state1.length, seal: sealOf('SETUP-STATE', state1Rnd, state1Sealed) },
      binding: { seq: 1, cbor: hex(bindingMessage), plaintextBytes: bindingMessage.length, seal: { ...sealOf('BINDING', bindingRnd, bindingSealed), bodyAad: hex(bodyAad('BINDING', setupId)) } },
      final: { seq: 2, status: 'final', manifestCbor: encodeManifest(manifestFinal), cbor: hex(state2), plaintextBytes: state2.length, seal: sealOf('SETUP-STATE', state2Rnd, state2Sealed) },
    },
    negative,
  };
}
