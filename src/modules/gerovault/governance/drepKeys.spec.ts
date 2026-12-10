// GV-93 slice 2: DRep key announcements, the worker flow that makes this owner's, and the store
// rules that keep them (first key per owner counts, verified against the vault). GV-109: the v 2
// form a Ledger makes (a CIP-8 possession proof) is made, verified and kept the same way, and the
// vault's DRep script from it is the one software owners compute.
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Bip32PrivateKey, type Ed25519PrivateKey } from '@cardano-sdk/crypto';
import { HexBlob } from '@cardano-sdk/util';
import {
  decodeDRepKeyAnnouncement,
  drepKeyDigest,
  drepKeyFromText,
  drepKeyText,
  encodeDRepKeyAnnouncement,
  verifyDRepKeyAnnouncement,
} from '@/shared/gerovault/drepKeys';
import type { AttestedDigest, VaultNetwork } from '@/shared/gerovault';
import { ledgerAttestationOf } from '@/modules/gerovault/ledger/ledgerVaultRules';
import { encodeCanonicalCbor, type CborWritable } from '@/shared/gerovault/canonicalCbor';
import { bytesToHex, hexToBytes } from '@/shared/gerovault/cbor';
import { cip8AttestationOf, type VaultKeyMaterial } from '@/services/vaultInvites/inviteKeys';
import { clearDbCache } from '@/db/wallet-db';
import { vaultStore } from '@/db/vaultStore';
import { spendContextOf } from '@/modules/gerovault/spend/vaultSpendContext';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import { testOwner, testVaultRecord, type TestOwner } from '@/modules/gerovault/spend/__fixtures__/testVault';
import { announceDRepKeyFlow } from './drepKeyFlow';

const HARDENED = 0x80000000;
let owners: TestOwner[];
let record: VaultRecord;

const keyOf = (owner: TestOwner, role: number, index = owner.index): Ed25519PrivateKey =>
  Bip32PrivateKey.fromBytes(owner.rootKey).derive([HARDENED + 1854, HARDENED + 1815, HARDENED + 0, role, index]).toRawKey();

/** An owner's announcement, signed as the worker signs it, or with another key where a test asks. */
function announcementOf(
  owner: TestOwner,
  options: { vaultId?: string; network?: VaultNetwork; attestBy?: Ed25519PrivateKey; possessBy?: Ed25519PrivateKey; drepIndex?: number } = {},
): string {
  const network = options.network ?? 'preprod';
  const drep = keyOf(owner, 3, options.drepIndex);
  const body = { network, vaultId: options.vaultId ?? record.vaultId, credential: owner.credential, drepKey: drep.toPublic().hex() };
  const digest = drepKeyDigest(body);
  const attestation = cip8AttestationOf(options.attestBy ?? keyOf(owner, 0), owner.credential, { kind: 'drepKey', digest, network });
  return encodeDRepKeyAnnouncement({ ...body, attestation, possession: (options.possessBy ?? drep).sign(HexBlob(digest)).hex() });
}

/** The stored CIP-8 proof a Ledger gives for `digest` signed by `key` (key hash as the address field). */
function deviceProof(key: Ed25519PrivateKey, subject: AttestedDigest, message = subject.digest): string {
  const publicKey = key.toPublic();
  const keyHash = hexToBytes(publicKey.hash().hex()) as Uint8Array;
  const protectedBytes = encodeCanonicalCbor(new Map<number | string, CborWritable>([[1, -8], ['address', keyHash]]));
  const toSign = encodeCanonicalCbor(['Signature1', protectedBytes, new Uint8Array(0), hexToBytes(message) as Uint8Array]);
  const signed = { signatureHex: key.sign(HexBlob(bytesToHex(toSign))).hex(), signingPublicKeyHex: publicKey.hex(), addressFieldHex: bytesToHex(keyHash) };
  return ledgerAttestationOf(signed, { ...subject, digest: message }).proof;
}

/** An owner's announcement as a Ledger makes it (v 2): both signatures are the device's CIP-8. */
function ledgerAnnouncementOf(owner: TestOwner, options: { possessBy?: Ed25519PrivateKey; message?: string } = {}): string {
  const drep = keyOf(owner, 3);
  const body = { network: 'preprod' as const, vaultId: record.vaultId, credential: owner.credential, drepKey: drep.toPublic().hex() };
  const subject: AttestedDigest = { kind: 'drepKey', digest: drepKeyDigest(body), network: 'preprod' };
  const attestation = { method: 0, proof: deviceProof(keyOf(owner, 0), subject) };
  return encodeDRepKeyAnnouncement({ ...body, v: 2, attestation, possession: deviceProof(options.possessBy ?? drep, subject, options.message) });
}

const vaultOf = () => ({ vaultId: record.vaultId, network: record.network, owners: owners.map(o => o.credential) });

beforeAll(async () => {
  owners = [await testOwner(1), await testOwner(2), await testOwner(4)];
  record = await testVaultRecord(owners, 2, 0);
});

describe('a DRep key announcement', () => {
  it('verifies, and reads back the owner and the key', async () => {
    const check = await verifyDRepKeyAnnouncement(announcementOf(owners[1]), vaultOf());
    expect(check.ok && check.announcement).toMatchObject({ credential: owners[1].credential, drepKey: keyOf(owners[1], 3).toPublic().hex(), network: 'preprod' });
  });

  it('travels as text and back', () => {
    const hex = announcementOf(owners[0]);
    expect(drepKeyText(hex)).toMatch(/^gerovault-drep-key:[A-Za-z0-9_-]+$/);
    expect(drepKeyFromText(`  ${drepKeyText(hex)}\n`)).toBe(hex);
    expect(drepKeyFromText('not a key')).toBeUndefined();
  });

  it.each([
    ['another vault', () => announcementOf(owners[1], { vaultId: 'ee'.repeat(32) }), 'WRONG_VAULT'],
    ['another network', () => announcementOf(owners[1], { network: 'mainnet' }), 'WRONG_NETWORK'],
    ['an attestation by another key', () => announcementOf(owners[1], { attestBy: keyOf(owners[2], 0) }), 'BAD_ATTESTATION'],
    ['a key its announcer does not hold', () => announcementOf(owners[1], { possessBy: keyOf(owners[2], 3) }), 'BAD_POSSESSION'],
    ['bytes that are not an announcement', () => 'a0', 'MALFORMED'],
  ])('refuses %s', async (_, make, code) => {
    expect(await verifyDRepKeyAnnouncement(make(), vaultOf())).toEqual({ ok: false, code });
  });

  it('refuses a credential that is not an owner of the vault', async () => {
    const outsider = await testOwner(7);
    const check = await verifyDRepKeyAnnouncement(announcementOf(outsider), vaultOf());
    expect(check).toEqual({ ok: false, code: 'NOT_AN_OWNER' });
  });

  it('verifies the v 2 form a Ledger makes, and reads it back as v 2 with the same key', async () => {
    const check = await verifyDRepKeyAnnouncement(ledgerAnnouncementOf(owners[1]), vaultOf());
    expect(check.ok && check.announcement).toMatchObject({ v: 2, credential: owners[1].credential, drepKey: keyOf(owners[1], 3).toPublic().hex() });
    const v1 = await verifyDRepKeyAnnouncement(announcementOf(owners[1]), vaultOf());
    expect(v1.ok && v1.announcement.v).toBe(1);
  });

  it.each([
    ['a CIP-8 possession by another key', () => ledgerAnnouncementOf(owners[1], { possessBy: keyOf(owners[2], 3) })],
    ['a CIP-8 possession whose payload is not the digest', () => ledgerAnnouncementOf(owners[1], { message: '99'.repeat(32) })],
  ])('refuses %s', async (_, make) => {
    expect(await verifyDRepKeyAnnouncement(make(), vaultOf())).toEqual({ ok: false, code: 'BAD_POSSESSION' });
  });

  it('writes no version it cannot read', () => {
    const v2 = decodeDRepKeyAnnouncement(ledgerAnnouncementOf(owners[0]));
    expect(() => encodeDRepKeyAnnouncement({ ...v2, v: 3 as never })).toThrow();
    // A CIP-8 proof cannot be written as v 1's 64 bytes. (Raw bytes written as v 2 are refused by
    // the reader, BAD_POSSESSION: a refused vector.)
    expect(() => encodeDRepKeyAnnouncement({ ...v2, v: 1 })).toThrow();
  });

  it('reads only canonical bytes', () => {
    const hex = announcementOf(owners[0]);
    expect(decodeDRepKeyAnnouncement(hex).credential).toBe(owners[0].credential);
    expect(() => decodeDRepKeyAnnouncement(`${hex}00`)).toThrow();
  });
});

describe('the worker making the announcement of this owner', () => {
  /** Key material as `openVaultKey` gives it, from the root key of a test owner. */
  const material = (owner: TestOwner, wipe = vi.fn()): VaultKeyMaterial => ({
    index: owner.index,
    accountKey: '',
    payment: owner.keys.payment,
    stake: owner.keys.stake,
    credential: owner.credential,
    attest: async subject => cip8AttestationOf(keyOf(owner, 0), owner.credential, subject),
    drepKey: keyOf(owner, 3).toPublic().hex(),
    proveDRepKey: async subject => ({ v: 1, possession: keyOf(owner, 3).sign(HexBlob(subject.digest)).hex() }),
    wipe,
  });

  /** Key material as a Ledger wallet's (`openLedgerVaultKey`): the device signs both, CIP-8. */
  const ledgerMaterial = (owner: TestOwner, wipe = vi.fn()): VaultKeyMaterial => ({
    ...material(owner, wipe),
    attest: async subject => ({ method: 0, proof: deviceProof(keyOf(owner, 0), subject) }),
    proveDRepKey: async subject => ({ v: 2, possession: deviceProof(keyOf(owner, 3), subject) }),
  });

  it('signs with the key at the index of the record, stores it, wipes the key, and gives the text', async () => {
    const wipe = vi.fn();
    const stored: string[] = [];
    const openKey = vi.fn(async () => material(owners[0], wipe));
    const result = await announceDRepKeyFlow({ walletId: 3, vaultId: record.vaultId, password: 'right' }, {
      getVault: async () => record,
      openKey,
      storeDRepKey: async (_w, _v, announcement) => { stored.push(announcement); },
    });
    expect(openKey).toHaveBeenCalledWith(3, { password: 'right' }, record.ownIndex);
    expect(wipe).toHaveBeenCalled();
    expect(stored).toEqual([result.announcement]);
    expect(drepKeyFromText(result.text)).toBe(result.announcement);
    expect((await verifyDRepKeyAnnouncement(result.announcement, vaultOf())).ok).toBe(true);
  });

  it('makes the v 2 form on a Ledger, with the device credential the page sent', async () => {
    const stored: string[] = [];
    const ledger = { cardanoAccountKey: 'aa'.repeat(64), multisigAccountKey: 'bb'.repeat(64), attesterId: 'cc'.repeat(16) };
    const openKey = vi.fn(async () => ledgerMaterial(owners[0]));
    const result = await announceDRepKeyFlow({ walletId: 3, vaultId: record.vaultId, ledger }, {
      getVault: async () => record,
      openKey,
      storeDRepKey: async (_w, _v, announcement) => { stored.push(announcement); },
    });
    expect(openKey).toHaveBeenCalledWith(3, { ledger }, record.ownIndex);
    expect(decodeDRepKeyAnnouncement(result.announcement).v).toBe(2);
    expect(stored).toEqual([result.announcement]);
    expect((await verifyDRepKeyAnnouncement(result.announcement, vaultOf())).ok).toBe(true);
  });

  it('refuses key material of another owner', async () => {
    await expect(announceDRepKeyFlow({ walletId: 3, vaultId: record.vaultId, password: 'right' }, {
      getVault: async () => record,
      openKey: async () => material(owners[1]),
      storeDRepKey: async () => undefined,
    })).rejects.toMatchObject({ code: 'key-mismatch' });
  });

  it('refuses a candidate vault and an unknown one', async () => {
    const deps = (r: VaultRecord | undefined) => ({ getVault: async () => r, openKey: async () => material(owners[0]), storeDRepKey: async () => undefined });
    await expect(announceDRepKeyFlow({ walletId: 3, vaultId: record.vaultId, password: 'x' }, deps({ ...record, status: 'candidate' }))).rejects.toMatchObject({ code: 'not-accepted' });
    await expect(announceDRepKeyFlow({ walletId: 3, vaultId: record.vaultId, password: 'x' }, deps(undefined))).rejects.toMatchObject({ code: 'not-found' });
  });
});

describe('the store keeping DRep keys', () => {
  let wallet = 207900;
  const used: number[] = [];
  afterEach(async () => {
    for (const w of used.splice(0)) {
      clearDbCache(w);
      await Dexie.delete(`wallet-${w}`);
    }
  });

  async function stored(): Promise<number> {
    const walletId = wallet++;
    used.push(walletId);
    await vaultStore.addCandidate(walletId, {
      vaultId: record.vaultId,
      network: 'preprod',
      origin: 'created',
      paymentScriptCbor: record.paymentScriptCbor,
      stakeScriptCbor: record.stakeScriptCbor,
      participants: owners.map((o, i) => ({ role: 'owner' as const, vaultKeys: o.keys, self: i === 0 })),
      ownIndex: owners[0].index,
    });
    return walletId;
  }

  it('keeps the first key of each owner, and gives the vault its DRep script once every key is in', async () => {
    const walletId = await stored();
    for (const owner of owners) await vaultStore.update(walletId, record.vaultId, { drepKey: announcementOf(owner) });
    const after = await vaultStore.get(walletId, record.vaultId) as VaultRecord;
    expect(Object.keys(after.drep?.keys ?? {}).sort()).toEqual(owners.map(o => o.credential).sort());
    expect(after.drep?.announcements?.[owners[1].credential]).toBe(announcementOf(owners[1]));
    const context = await spendContextOf({ ...after, status: 'accepted' });
    expect(context.drep?.drepId).toMatch(/^drep1/);
  });

  it('builds the same DRep script when one owner shares from a Ledger', async () => {
    const software = await stored();
    for (const owner of owners) await vaultStore.update(software, record.vaultId, { drepKey: announcementOf(owner) });
    const mixed = await stored();
    for (const [i, owner] of owners.entries()) await vaultStore.update(mixed, record.vaultId, { drepKey: i === 1 ? ledgerAnnouncementOf(owner) : announcementOf(owner) });
    const idOf = async (walletId: number) => (await spendContextOf({ ...(await vaultStore.get(walletId, record.vaultId) as VaultRecord), status: 'accepted' })).drep?.drepId;
    expect(await idOf(mixed)).toMatch(/^drep1/);
    expect(await idOf(mixed)).toBe(await idOf(software));
    // The same key in either form is the same owner's key: no conflict.
    await vaultStore.update(software, record.vaultId, { drepKey: ledgerAnnouncementOf(owners[1]) });
  });

  it('takes the same key twice, and refuses a different one for the same owner', async () => {
    const walletId = await stored();
    await vaultStore.update(walletId, record.vaultId, { drepKey: announcementOf(owners[1]) });
    await vaultStore.update(walletId, record.vaultId, { drepKey: announcementOf(owners[1]) });
    await expect(vaultStore.update(walletId, record.vaultId, { drepKey: announcementOf(owners[1], { drepIndex: owners[1].index + 5 }) }))
      .rejects.toMatchObject({ code: 'DREP_KEY_CONFLICT' });
  });

  it('refuses an announcement for another vault', async () => {
    const walletId = await stored();
    await expect(vaultStore.update(walletId, record.vaultId, { drepKey: announcementOf(owners[1], { vaultId: 'ee'.repeat(32) }) }))
      .rejects.toMatchObject({ code: 'DREP_KEY_INVALID' });
  });
});
