// @vitest-environment node
import { Buffer } from 'node:buffer';
import { createHash, createHmac } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { env } from 'node:process';
import sodium from 'libsodium-wrappers-sumo';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildInviteVectors } from './__fixtures__/inviteVectors';
import { fromBase64Url, isUsableX25519Key } from './codec';
import { openAcceptResponse, openBindingResponse, openDeclineResponse, openLinkInvite, openMailboxInvite, openSetupStateDelivery } from './flows';
import { parseInviteLink } from './link';
import { InviteBody, decodeSignedInvite, openRevoke, openSignedAccept, openSignedInvite } from './payloads';
import { openBindingMessage, openSetupState } from './setupState';
import { WireDelivery, WireSealed } from './seal';
import { openKeylessBindingMessage, openSignedKeylessAccept } from './keyless';
import { deviceIdOf } from '../manifest';

/**
 * PROVISIONAL vectors of `gero-vault-invite/v1` (`PROTOCOL.md` section 11), for gero-sync, iOS and
 * Android to reproduce. The file is checked three ways: this module rebuilds it byte for byte; an
 * independent re-derivation (libsodium for X25519, XChaCha20-Poly1305 and BLAKE2b; node:crypto for
 * HKDF, HMAC and SHA-256) opens every sealed object from the file's own inputs; and every negative
 * case is refused with its code.
 */
const FILE = resolve(__dirname, '__fixtures__/invite-vectors.json');
/* eslint-disable @typescript-eslint/no-explicit-any */
const V: any = JSON.parse(readFileSync(FILE, 'utf8'));

const hex = (h: string) => Uint8Array.from(Buffer.from(h, 'hex'));
const toHex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const ascii = (s: string) => Uint8Array.from(Buffer.from(s, 'ascii'));
const cat = (...parts: Uint8Array[]) => Uint8Array.from(Buffer.concat(parts.map(p => Buffer.from(p))));
// base64url through plain base64 (the Buffer polyfill knows no 'base64url').
const b64url = (s: string) => Uint8Array.from(Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '='), 'base64'));
const toB64url = (b: Uint8Array) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
/** RFC 5869 HKDF-SHA256 for 32 bytes (one block): PRK = HMAC(salt, ikm); OKM = HMAC(PRK, info || 0x01). */
const hmac = (key: Uint8Array, msg: Uint8Array) => Uint8Array.from(createHmac('sha256', Buffer.from(key)).update(Buffer.from(msg)).digest());
const hkdf = (ikm: Uint8Array, salt: Uint8Array, info: Uint8Array) => hmac(hmac(salt, ikm), cat(info, Uint8Array.of(1)));

beforeAll(async () => {
  await sodium.ready;
});

describe('invite vectors: the file is what this module builds', () => {
  it('matches byte for byte', async () => {
    const built = JSON.parse(JSON.stringify(await buildInviteVectors()));
    if (env['WRITE_INVITE_VECTORS']) writeFileSync(FILE, `${JSON.stringify(built, null, 2)}\n`);
    expect(built).toEqual(V);
  });
});

describe('invite vectors: independent re-derivation', () => {
  const setupId = V.setupId ? hex(V.setupId) : new Uint8Array(16);

  /** Opens one wrap and the body with libsodium and node:crypto only, from the file's values. */
  function independentOpen(kind: string, sealed: WireSealed, slotIndex: number, secret: Uint8Array): Uint8Array {
    const wrap = sealed.wraps[slotIndex];
    const E = hex(wrap.ephemeralKey);
    const R = sodium.crypto_scalarmult_base(secret);
    expect(toHex(R)).toBe(wrap.recipientKey);
    const ss = sodium.crypto_scalarmult(secret, E);
    const info = cat(ascii(`gero-vault-invite/v1|WRAP|${kind}|`), Uint8Array.of(wrap.slot), E, R);
    const key = hkdf(ss, setupId, info);
    const wrapAad = cat(ascii(`gero-vault-invite/v1|WRAP|${kind}|`), setupId, Uint8Array.of(wrap.slot));
    const contentKey = sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(null, hex(wrap.wrappedKey), wrapAad, hex(wrap.nonce), key);
    const aad = cat(ascii(`gero-vault-invite/v1|${kind}|`), setupId);
    return sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(null, b64url(sealed.ciphertext), aad, hex(sealed.nonce), contentKey);
  }

  it('derives every device and decoy key', () => {
    for (const d of Object.values<any>(V.deviceKeys)) expect(toHex(sodium.crypto_scalarmult_base(hex(d.secret)))).toBe(d.inviteKey);
    for (const e of V.decoys.entries) {
      const scalar = createHmac('sha256', hex(V.decoys.serverSecret))
        .update(cat(ascii(`gero-vault-invite/v1|DECOY|${V.decoys.network}|`), hex(V.decoys.stakeCredential), Uint8Array.of(e.slot)))
        .digest();
      expect(toHex(sodium.crypto_scalarmult_base(Uint8Array.from(scalar)))).toBe(e.inviteKey);
      expect(isUsableX25519Key(hex(e.inviteKey))).toBe(true);
    }
    expect(V.directory).toHaveLength(5);
    expect(V.directory.map((d: any) => d.slot)).toEqual([0, 1, 2, 3, 4]);
  });

  it('pins the wrap intermediates', () => {
    for (const w of V.invite.seal.wraps) {
      const recipient = V.directory[w.slot].inviteKey;
      const ss = sodium.crypto_scalarmult(hex(w.ephemeralSecret), hex(recipient));
      expect(toHex(ss)).toBe(w.sharedSecret);
      const info = cat(ascii('gero-vault-invite/v1|WRAP|INVITE|'), Uint8Array.of(w.slot), hex(w.ephemeralKey), hex(recipient));
      expect(toHex(hkdf(ss, setupId, info))).toBe(w.wrapKey);
    }
  });

  it('opens the INVITE at both real slots, and the digests are tagged BLAKE2b-256', () => {
    const plain = toHex(independentOpen('INVITE', V.invite.seal.sealed, 0, hex(V.deviceKeys.cosignerA.secret)));
    expect(plain).toBe(V.invite.cip8.signedCbor);
    expect(toHex(independentOpen('INVITE', V.invite.seal.sealed, 1, hex(V.deviceKeys.cosignerB.secret)))).toBe(V.invite.cip8.signedCbor);
    const digest = sodium.crypto_generichash(32, cat(ascii('gero-vault-invite/v1|INVITE|'), hex(V.invite.bodyCbor)), null);
    expect(toHex(digest)).toBe(V.invite.digest);
    const acceptDigest = sodium.crypto_generichash(32, cat(ascii('gero-vault-invite/v1|ACCEPT|'), hex(V.accept.bodyCbor)), null);
    expect(toHex(acceptDigest)).toBe(V.accept.digest);
  });

  it('opens the ACCEPT and the DECLINE with the initiator key', () => {
    const initiator = hex(V.deviceKeys.initiator.secret);
    expect(toHex(independentOpen('ACCEPT', V.accept.seal.sealed, 0, initiator))).toBe(V.accept.cip8.signedCbor);
    expect(toHex(independentOpen('ACCEPT', V.linkAccept.seal.sealed, 0, initiator))).toBe(V.linkAccept.signedCbor);
    expect(toHex(independentOpen('DECLINE', V.decline.seal.sealed, 0, initiator))).toBe(V.decline.cbor);
  });

  it('derives the link secrets, opens the link copy and checks the MAC', () => {
    const cap = hex(V.link.fields.cap);
    const derive = (what: string) => toHex(hkdf(cap, setupId, ascii(`gero-vault-invite/v1|LINK|${what}`)));
    expect(derive('join-token')).toBe(V.link.joinToken);
    expect(derive('content-key')).toBe(V.link.contentKey);
    expect(derive('mac-key')).toBe(V.link.macKey);
    expect(createHash('sha256').update(hex(V.link.joinToken)).digest('hex')).toBe(V.link.joinTokenHash);
    expect(V.link.payload).toBe(`gvi1${toB64url(hex(V.link.cbor))}`);
    expect(V.link.url).toBe(`https://gerowallet.io/vault-invite#${V.link.payload}`);
    const aad = cat(ascii('gero-vault-invite/v1|LINK|'), setupId);
    const copy = sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(null, b64url(V.link.copy.sealed.ciphertext), aad, hex(V.link.copy.sealed.nonce), hex(V.link.contentKey));
    expect(toHex(copy)).toBe(V.link.copy.signedCbor);
    const mac = createHmac('sha256', hex(V.link.macKey)).update(cat(ascii('gero-vault-invite/v1|ACCEPT-MAC|'), hex(V.linkAccept.digest))).digest('hex');
    expect(mac).toBe(V.linkAccept.mac);
    expect(createHash('sha256').update(hex(V.invite.revokeSecret)).digest('hex')).toBe(V.revoke.revokeHash);
  });
});

describe('invite vectors: this module opens what the file holds', () => {
  const setupId = V.setupId ? hex(V.setupId) : new Uint8Array(16);
  const delivery = (sealed: WireSealed, i: number): WireDelivery => ({ wrap: sealed.wraps[i], nonce: sealed.nonce, ciphertext: sealed.ciphertext });
  const inviteContext = (overrides: Record<string, unknown> = {}) => ({
    setupId,
    network: V.network,
    inviteDigest: V.invite.digest,
    inviteExpiresAt: V.invite.body.expiresAt,
    vault: { owners: V.invite.body.vault.owners, threshold: V.invite.body.vault.threshold, inviterKeys: { payment: hex(V.invite.body.vaultKeys.payment), stake: hex(V.invite.body.vaultKeys.stake) } },
    ...overrides,
  });

  it('opens the mailbox invitation on both devices; both signature methods verify', async () => {
    for (const [i, device] of [[0, 'cosignerA'], [1, 'cosignerB']] as const) {
      const opened = await openMailboxInvite(setupId, delivery(V.invite.seal.sealed, i), hex(V.deviceKeys[device].secret), V.now);
      expect(opened.ok).toBe(true);
      if (opened.ok) expect(opened.value.digest).toBe(V.invite.digest);
    }
    expect((await openSignedInvite(hex(V.invite.expiredTx.signedCbor), V.now)).ok).toBe(true);
  });

  it('opens the link copy from the parsed link', async () => {
    const link = parseInviteLink(V.link.url, V.now);
    expect(link.ok).toBe(true);
    if (!link.ok) return;
    const opened = await openLinkInvite(link.value, V.link.copy.sealed, V.now);
    expect(opened.ok).toBe(true);
    if (opened.ok) expect(opened.value.digest).toBe(V.link.copy.digest);
  });

  it('opens both ACCEPTs, the DECLINE and the REVOKE', async () => {
    const initiator = hex(V.deviceKeys.initiator.secret);
    const accepted = await openAcceptResponse(delivery(V.accept.seal.sealed, 0), initiator, inviteContext(), V.now + 3600);
    expect(accepted.ok).toBe(true);
    expect((await openSignedAccept(hex(V.accept.expiredTx.signedCbor), V.now + 3600, inviteContext())).ok).toBe(true);
    const viaLink = await openAcceptResponse(delivery(V.linkAccept.seal.sealed, 0), initiator,
      inviteContext({ inviteDigest: V.link.copy.digest, macKey: hex(V.link.macKey) }), V.now + 60);
    expect(viaLink.ok).toBe(true);
    expect(openDeclineResponse(delivery(V.decline.seal.sealed, 0), initiator, { setupId, inviteDigest: V.invite.digest }).ok).toBe(true);
    const body = decodeSignedInvite(hex(V.invite.cip8.signedCbor));
    expect(body.ok).toBe(true);
    if (body.ok) expect(openRevoke(hex(V.revoke.cbor), body.value.body).ok).toBe(true);
    expect(toHex(fromBase64Url(V.revoke.base64url) as Uint8Array)).toBe(V.revoke.cbor);
  });

  it('a link ACCEPT without its MAC key, or a wrong one, is refused', async () => {
    const initiator = hex(V.deviceKeys.initiator.secret);
    const noKey = await openAcceptResponse(delivery(V.linkAccept.seal.sealed, 0), initiator, inviteContext({ inviteDigest: V.link.copy.digest }), V.now + 60);
    expect(noKey).toEqual({ ok: false, code: 'BAD_MAC' });
    const wrongKey = await openAcceptResponse(delivery(V.linkAccept.seal.sealed, 0), initiator,
      inviteContext({ inviteDigest: V.link.copy.digest, macKey: hex(V.link.contentKey) }), V.now + 60);
    expect(wrongKey).toEqual({ ok: false, code: 'BAD_MAC' });
  });
});

describe('invite vectors: negative cases', () => {
  const setupId = V.setupId ? hex(V.setupId) : new Uint8Array(16);
  let inviteBody: InviteBody;

  beforeAll(() => {
    const decoded = decodeSignedInvite(hex(V.invite.cip8.signedCbor));
    if (!decoded.ok) throw new Error('vector invite does not decode');
    inviteBody = decoded.value.body;
  });

  it('has a case for every target', () => {
    const targets = new Set(V.negative.map((c: any) => c.target));
    expect([...targets].sort()).toEqual(['base64url', 'delivery', 'link', 'revoke', 'signedAccept', 'signedInvite', 'x25519']);
  });

  for (const c of V.negative as any[]) {
    it(`${c.target}: ${c.name}`, async () => {
      switch (c.target) {
        case 'link': {
          const r = parseInviteLink(c.input, c.now);
          expect(r.ok === false && r.code).toBe(c.code);
          break;
        }
        case 'signedInvite': {
          const r = await openSignedInvite(hex(c.input), c.now);
          expect(r.ok === false && r.code).toBe(c.code);
          break;
        }
        case 'signedAccept': {
          const r = await openSignedAccept(hex(c.input), c.now, {
            setupId,
            network: V.network,
            inviteDigest: c.inviteDigest ?? V.invite.digest,
            inviteExpiresAt: c.inviteExpiresAt ?? V.invite.body.expiresAt,
            vault: { owners: V.invite.body.vault.owners, threshold: V.invite.body.vault.threshold, inviterKeys: { payment: hex(V.invite.body.vaultKeys.payment), stake: hex(V.invite.body.vaultKeys.stake) } },
          });
          expect(r.ok === false && r.code).toBe(c.code);
          break;
        }
        case 'delivery': {
          const r = await openMailboxInvite(setupId, c.delivery, hex(V.deviceKeys[c.device].secret), c.now);
          expect(r.ok === false && r.code).toBe(c.code);
          break;
        }
        case 'revoke': {
          const r = openRevoke(hex(c.input), inviteBody);
          expect(r.ok === false && r.code).toBe(c.code);
          break;
        }
        case 'x25519':
          expect(isUsableX25519Key(hex(c.input))).toBe(false);
          break;
        case 'base64url':
          expect(fromBase64Url(c.input)).toBeUndefined();
          break;
        default:
          throw new Error(`unknown target ${c.target}`);
      }
    });
  }
});

describe('invite vectors: device bindings and the setup state', () => {
  const setupId = V.setupId ? hex(V.setupId) : new Uint8Array(16);
  const B = V.bindings;
  const keys = (who: 'initiator' | 'cosigner' | 'third') => ({ payment: hex(B.owners[who].payment), stake: hex(B.owners[who].stake) });
  const device = (who: 'initiator' | 'cosigner' | 'third') => ({ ed25519Pub: hex(B.devices[who].ed25519Pub), x25519Pub: hex(B.devices[who].x25519Pub) });
  const deliveryOf = (sealed: WireSealed): WireDelivery => ({ wrap: sealed.wraps[0], nonce: sealed.nonce, ciphertext: sealed.ciphertext });
  const acceptContext = (owners: number) => ({
    setupId,
    network: V.network,
    inviteDigest: B.twoOwner.invite.digest,
    inviteExpiresAt: B.twoOwner.invite.expiresAt,
    vault: { owners, threshold: 2, inviterKeys: keys('initiator') },
  });
  const cosignerOf = (owners: 2 | 3, appliedSeq?: number) => ({
    setupId,
    network: V.network,
    owners,
    threshold: 2,
    ownKeys: keys('cosigner'),
    inviterKeys: keys('initiator'),
    ownDevice: device('cosigner'),
    ...(appliedSeq !== undefined ? { appliedSeq } : {}),
    // The invitation the two-owner cosigner accepted: what a `cancelled` state must open.
    ...(owners === 2 && B?.twoOwner?.cancelled ? { revokeHash: hex(B.twoOwner.cancelled.revokeHash) } : {}),
  });
  const bindingContext = {
    setupId,
    network: V.network,
    vaultId: B?.threeOwner?.vaultId,
    sentSeq: 1,
    ownerOf: (payment: string) => (['cosigner', 'third'] as const).filter(w => B.owners[w].payment === payment).map(w => ({ vaultKeys: keys(w), device: device(w) }))[0],
  };

  it('the vault device keys are Ed25519 keys of their secrets, and x25519Pub is the device invite key', () => {
    for (const d of Object.values<any>(B.devices)) expect(toHex(sodium.crypto_sign_seed_keypair(hex(d.secret)).publicKey)).toBe(d.ed25519Pub);
    expect(B.devices.initiator.x25519Pub).toBe(V.deviceKeys.initiator.inviteKey);
    expect(B.devices.cosigner.x25519Pub).toBe(V.deviceKeys.cosignerA.inviteKey);
  });

  it('a device signature is Ed25519 by the device key over the binding device digest', () => {
    for (const [who, b] of Object.entries<any>(B.threeOwner.bindings)) {
      expect(sodium.crypto_sign_verify_detached(hex(b.deviceSig), hex(b.deviceDigest), hex(B.devices[who].ed25519Pub))).toBe(true);
    }
  });

  it('opens the two-owner ACCEPT with its binding, inside the 4,096 byte cap', async () => {
    const initiator = hex(V.deviceKeys.initiator.secret);
    const opened = await openAcceptResponse(deliveryOf(B.twoOwner.accept.seal.sealed), initiator, acceptContext(2), V.now + 3600);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    expect(opened.value.binding?.vaultId).toBe(B.twoOwner.vaultId);
    expect(opened.value.digest).toBe(B.twoOwner.accept.digest);
    expect(B.twoOwner.accept.plaintextBytes).toBe(B.twoOwner.accept.signedCbor.length / 2);
    expect(B.twoOwner.accept.plaintextBytes).toBeLessThanOrEqual(4096);
    // The older cap would not have held it with room to spare for an expired-transaction attestation.
    expect(B.twoOwner.accept.plaintextBytes).toBeGreaterThan(1024);
  });

  it('the cosigner opens the final state of the two-owner vault', async () => {
    const opened = await openSetupStateDelivery(deliveryOf(B.twoOwner.final.seal.sealed), hex(V.deviceKeys.cosignerA.secret), cosignerOf(2));
    expect(opened.ok).toBe(true);
    if (opened.ok) expect(opened.value.status !== 'cancelled' && opened.value.manifestCbor).toBe(B.twoOwner.final.manifestCbor);
  });

  it('runs the three-owner exchange: bindings, a BINDING, final', async () => {
    const cosignerSecret = hex(V.deviceKeys.cosignerA.secret);
    const first = await openSetupStateDelivery(deliveryOf(B.threeOwner.state1.seal.sealed), cosignerSecret, cosignerOf(3));
    expect(first.ok && first.value.status).toBe('bindings');
    const answer = await openBindingResponse(deliveryOf(B.threeOwner.binding.seal.sealed), hex(V.deviceKeys.initiator.secret), bindingContext);
    expect(answer.ok).toBe(true);
    if (answer.ok) expect(answer.value.binding.ed25519Pub).toBe(B.devices.cosigner.ed25519Pub);
    const final = await openSetupStateDelivery(deliveryOf(B.threeOwner.final.seal.sealed), cosignerSecret, cosignerOf(3, 1));
    expect(final.ok && final.value.status).toBe('final');
    if (final.ok) expect(final.value.status !== 'cancelled' && final.value.manifest.roles.owners.every(o => o.devices.length === 1)).toBe(true);
  });

  it('the cosigner takes a cancel that opens the revoke hash of the invitation it accepted', async () => {
    const C = B.twoOwner.cancelled;
    expect(toHex(Uint8Array.from(createHash('sha256').update(Buffer.from(hex(C.secret))).digest()))).toBe(C.revokeHash);
    const opened = await openSetupStateDelivery(deliveryOf(C.seal.sealed), hex(V.deviceKeys.cosignerA.secret), cosignerOf(2, 1));
    expect(opened.ok).toBe(true);
    if (opened.ok) expect(opened.value.status === 'cancelled' && toHex(opened.value.secret)).toBe(C.secret);
    // Without the invitation's revoke hash at hand nothing is taken, and the three-owner cosigner's context has none.
    expect(await openSetupState(hex(C.cbor), cosignerOf(3, 1))).toEqual({ ok: false, code: 'BAD_REVOKE' });
  });

  it('a state sealed for the cosigner does not open on another device', async () => {
    const opened = await openSetupStateDelivery(deliveryOf(B.threeOwner.final.seal.sealed), hex(V.deviceKeys.cosignerB.secret), cosignerOf(3));
    expect(opened).toEqual({ ok: false, code: 'WRONG_RECIPIENT' });
  });

  it('has a case for every target', () => {
    expect([...new Set(B.negative.map((c: any) => c.target))].sort()).toEqual(['accept', 'acceptThree', 'binding', 'setupState', 'setupStateTwo']);
  });

  for (const c of (B?.negative ?? []) as any[]) {
    it(`${c.target}: ${c.name}`, async () => {
      let r: { ok: boolean; code?: string };
      if (c.target === 'accept' || c.target === 'acceptThree') r = await openSignedAccept(hex(c.input), V.now + 3600, acceptContext(c.target === 'accept' ? 2 : 3));
      else if (c.target === 'binding') r = await openBindingMessage(hex(c.input), bindingContext);
      else r = await openSetupState(hex(c.input), cosignerOf(c.target === 'setupState' ? 3 : 2, c.appliedSeq));
      expect(r.ok === false && r.code).toBe(c.code);
    });
  }
});

describe('invite vectors: viewers and proposers at setup (GV-153)', () => {
  const setupId = V.setupId ? hex(V.setupId) : new Uint8Array(16);
  // Read at collect time: before the file has the section (a first write), nothing is run against it.
  const K = V.keyless ?? { negative: [] };
  const device = (who: string) => ({ ed25519Pub: hex(K.devices[who].ed25519Pub), x25519Pub: hex(K.devices[who].x25519Pub) });
  const keys = (who: 'initiator' | 'cosigner') => ({ payment: hex(K.owners[who].payment), stake: hex(K.owners[who].stake) });
  const joiner = (role: 'viewer' | 'proposer') => ({ role, label: K.joiners[role].label, device: device(role) });
  const acceptContext = (role: 'viewer' | 'proposer') => ({
    setupId, network: V.network, inviteDigest: K.invites[role].digest, inviteExpiresAt: K.invites[role].expiresAt, role, macKey: hex(K.macKey),
  });
  const keylessBindingContext = {
    setupId, vaultId: K.vaultId, sentSeq: 1,
    joinerOf: (deviceId: string) => (['viewer', 'proposer'] as const).map(joiner).find(j => deviceIdOf(toHex(j.device.ed25519Pub)) === deviceId),
  };
  const admissionContext = {
    setupId, network: V.network, vaultId: K.vaultId, sentSeq: 1, get proposers() { return [joiner('proposer')]; },
    ownerOf: (payment: string) => (K.owners.cosigner.payment === payment ? { vaultKeys: keys('cosigner'), device: device('cosigner') } : undefined),
  };
  const stateContext = (role?: 'viewer') => ({
    setupId, network: V.network, owners: 2, threshold: 2, inviterKeys: keys('initiator'),
    ...(role ? { keyless: { role }, ownDevice: device(role) } : { ownKeys: keys('cosigner'), ownDevice: device('cosigner'), allowKeyless: true }),
  });

  it('a keyless ACCEPT is signed by the joining device over its tagged digest, with the link MAC', () => {
    for (const role of ['viewer', 'proposer'] as const) {
      const a = K.accepts[role];
      expect(sodium.crypto_sign_verify_detached(hex(a.deviceSig), hex(a.digest), hex(K.devices[role].ed25519Pub))).toBe(true);
      expect(toHex(hmac(hex(K.macKey), cat(ascii('gero-vault-invite/v1|ACCEPT-MAC|'), hex(a.digest))))).toBe(a.mac);
    }
  });

  it('the keyless invitations name their role and no invitee, and open', async () => {
    for (const role of ['viewer', 'proposer'] as const) {
      const opened = await openSignedInvite(hex(K.invites[role].signedCbor), V.now + 60, { setupId, roles: [role] });
      expect(opened.ok && opened.value.body.role).toBe(role);
      expect(opened.ok && opened.value.body.invitee).toBeUndefined();
      // A client that answers as an owner only never opens it.
      expect(await openSignedInvite(hex(K.invites[role].signedCbor), V.now + 60, { setupId })).toEqual({ ok: false, code: 'BAD_FIELD', field: 'body.role' });
    }
  });

  it('opens both keyless ACCEPTs, the keyless BINDINGs and the cosigner\u2019s admission', async () => {
    for (const role of ['viewer', 'proposer'] as const) {
      const opened = await openSignedKeylessAccept(hex(K.accepts[role].signedCbor), V.now + 600, acceptContext(role));
      expect(opened.ok && opened.value.digest).toBe(K.accepts[role].digest);
      const bound = await openKeylessBindingMessage(hex(K.bindingsRound.keylessBindings[role]), keylessBindingContext);
      expect(bound.ok && bound.value.joiner.role).toBe(role);
    }
    const answer = await openBindingMessage(hex(K.bindingsRound.cosignerBinding.cbor), admissionContext);
    expect(answer.ok && answer.value.admissions?.length).toBe(1);
    // The binding with its admission stays inside the BINDING cap.
    expect(K.bindingsRound.cosignerBinding.plaintextBytes).toBeLessThanOrEqual(3072);
  });

  it('the bindings state asks the cosigner to admit the proposer, and the final manifest holds both keyless entries', async () => {
    const asked = await openSetupState(hex(K.bindingsRound.toCosigner.cbor), stateContext());
    expect(asked.ok && asked.value.status !== 'cancelled' && asked.value.proposers?.map(p => p.label)).toEqual(['Bookkeeper']);
    const viewerAsked = await openSetupState(hex(K.bindingsRound.toKeyless.cbor), stateContext('viewer'));
    expect(viewerAsked.ok && viewerAsked.value.status).toBe('bindings');
    for (const context of [stateContext(), stateContext('viewer')]) {
      const final = await openSetupState(hex(K.final.cbor), context);
      expect(final.ok && final.value.status !== 'cancelled' && [final.value.manifest.roles.viewers.length, final.value.manifest.roles.proposers?.length]).toEqual([1, 1]);
    }
    // The digests a keyless binding body gives, and its admission digest by role.
    expect(K.bodies.viewer.admissionDigest).not.toBe(K.bodies.proposer.admissionDigest);
  });

  it('has a case for every target', () => {
    expect([...new Set(K.negative.map((c: any) => c.target))].sort()).toEqual(['admissions', 'invite', 'inviteOpen', 'keylessAccept', 'keylessBinding', 'keylessState', 'ownerAccept', 'ownerState']);
  });

  for (const c of (K?.negative ?? []) as any[]) {
    it(`${c.target}: ${c.name}`, async () => {
      let r: { ok: boolean; code?: string; field?: string };
      if (c.target === 'ownerAccept') {
        r = await openSignedAccept(hex(c.input), V.now + 600, {
          setupId, network: V.network, inviteDigest: K.invites.viewer.digest, inviteExpiresAt: K.invites.viewer.expiresAt, macKey: hex(K.macKey),
          vault: { owners: 2, threshold: 2, inviterKeys: keys('initiator') }, inviteRole: 'viewer',
        });
      } else if (c.target === 'inviteOpen') r = await openSignedInvite(hex(c.input), V.now + 60, { setupId });
      else if (c.target === 'keylessAccept') r = await openSignedKeylessAccept(hex(c.input), c.now ?? V.now + 600, acceptContext('viewer'));
      else if (c.target === 'keylessBinding') r = await openKeylessBindingMessage(hex(c.input), keylessBindingContext);
      else if (c.target === 'admissions') r = await openBindingMessage(hex(c.input), admissionContext);
      else if (c.target === 'invite') r = decodeSignedInvite(hex(c.input));
      else r = await openSetupState(hex(c.input), stateContext(c.target === 'keylessState' ? 'viewer' : undefined));
      expect(r.ok === false && r.code).toBe(c.code);
      // Where a case names the rule it breaks, it is refused for that rule and not another.
      if (c.field !== undefined) expect(r.field).toBe(c.field);
    });
  }
});
