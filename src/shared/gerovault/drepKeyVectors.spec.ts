// DRep key announcement vectors (GV-109, shared with the other clients: GV-07 #1675). Every key
// comes from the published cardano-addresses account key (`__fixtures__/vectors.ts`). The file
// holds both forms an owner may send (v 1 raw, from a software wallet; v 2 CIP-8, as a Ledger signs
// it), and announcements each reader must refuse with the code named. This spec rebuilds the file
// from those keys, so it cannot drift from them, and runs every vector through the reader, and the
// v 2 ones through the reader shipped before v 2, which must refuse them as MALFORMED.
//
// After a deliberate change, the first test's "received" value is the new file.
import { describe, expect, it } from 'vitest';
import { Bip32PrivateKey, ready, type Ed25519PrivateKey } from '@cardano-sdk/crypto';
import { HexBlob } from '@cardano-sdk/util';
import { blake2b } from '@noble/hashes/blake2.js';
import { cip8AttestationOf } from '@/services/vaultInvites/inviteKeys';
import { ledgerAttestationOf } from '@/modules/gerovault/ledger/ledgerVaultRules';
import { CARDANO_ADDRESSES, bech32Bytes } from './__fixtures__/vectors';
import * as preV2 from './__fixtures__/drepKeysV1Reader';
import vectors from './__fixtures__/drep-key-vectors.json';
import { encodeCanonicalCbor, type CborWritable } from './canonicalCbor';
import { bytesToHex } from './cbor';
import { drepKeyDigest, encodeDRepKeyAnnouncement, verifyDRepKeyAnnouncement, type DRepKeyAnnouncement } from './drepKeys';
import type { AttestedDigest } from './attestation';

const NETWORK = 'preprod' as const;
const VAULT_ID = '5a'.repeat(32);

interface Vector { readonly name: string; readonly announcement: string; readonly code?: string }

/** What a Ledger answers to `signMessage` in KEY_HASH mode, signed here by a test key. */
function deviceSigned(key: Ed25519PrivateKey, messageHex: string) {
  const publicKey = key.toPublic().hex();
  const keyHash = blake2b(Buffer.from(publicKey, 'hex'), { dkLen: 28 });
  const protectedBytes = encodeCanonicalCbor(new Map<number | string, CborWritable>([[1, -8], ['address', keyHash]]));
  const toSign = encodeCanonicalCbor(['Signature1', protectedBytes, new Uint8Array(0), Buffer.from(messageHex, 'hex')]);
  return { signatureHex: key.sign(HexBlob(bytesToHex(toSign))).hex(), signingPublicKeyHex: publicKey, addressFieldHex: bytesToHex(keyHash) };
}

async function build() {
  await ready();
  const account = Bip32PrivateKey.fromBytes(bech32Bytes(CARDANO_ADDRESSES.acctXsk));
  const key = (role: number, index: number) => account.derive([role, index]).toRawKey();
  const payment = key(0, 0);
  const drep = key(3, 0);
  const credential = payment.toPublic().hash().hex();
  const body = { network: NETWORK, vaultId: VAULT_ID, credential, drepKey: drep.toPublic().hex() };
  const digest = drepKeyDigest(body);
  const subject: AttestedDigest = { kind: 'drepKey', digest, network: NETWORK };

  const software = cip8AttestationOf(payment, credential, subject);
  const ledger = ledgerAttestationOf(deviceSigned(payment, digest), subject);
  const possession = (by: Ed25519PrivateKey, message = digest) => ledgerAttestationOf(deviceSigned(by, message), { ...subject, digest: message }).proof;
  const announce = (a: Omit<DRepKeyAnnouncement, keyof typeof body>) => encodeDRepKeyAnnouncement({ ...body, ...a });
  // The same COSE_Sign1 with only its signature changed (its last byte: the signature closes it).
  const badSignature = (proof: string) => `${proof.slice(0, -2)}${(parseInt(proof.slice(-2), 16) ^ 0x01).toString(16).padStart(2, '0')}`;

  const v1 = announce({ v: 1, attestation: software, possession: drep.sign(HexBlob(digest)).hex() });
  const v2 = announce({ v: 2, attestation: ledger, possession: possession(drep) });
  // v 3 does not exist: the same bytes with its `v` changed (canonical: `v` is the first key).
  if (!v2.startsWith('a7617602')) throw new Error('unexpected layout');
  const v3 = `a7617603${v2.slice(8)}`;

  return {
    about: 'GeroVault DRep key announcements (drepKeys.ts). Keys: cardano-addresses acct_shared_xsk (docs/command-line.md), payment m/1854\'/1815\'/0\'/0/0, DRep m/1854\'/1815\'/0\'/3/0. Verify each against `vault`: accepted ones verify, refused ones give `code`. `preV2Reader` is what a reader from before v 2 must answer for the v 2 vectors.',
    vault: { vaultId: VAULT_ID, network: NETWORK, owners: [credential] },
    claim: { credential, drepKey: body.drepKey, digest },
    accepted: [
      { name: 'v1: raw Ed25519 possession, software attestation', announcement: v1 },
      { name: 'v2: CIP-8 possession by the DRep key, Ledger attestation (key hash as address)', announcement: v2 },
    ] as Vector[],
    refused: [
      { name: 'v2: possession by another key', announcement: announce({ v: 2, attestation: ledger, possession: possession(key(3, 1)) }), code: 'BAD_POSSESSION' },
      { name: 'v2: possession whose payload is not the digest', announcement: announce({ v: 2, attestation: ledger, possession: possession(drep, 'ff'.repeat(32)) }), code: 'BAD_POSSESSION' },
      {
        name: 'v2: possession whose protected header names an address, not the key hash',
        announcement: announce({ v: 2, attestation: ledger, possession: cip8AttestationOf(drep, drep.toPublic().hash().hex(), subject).proof }),
        code: 'BAD_POSSESSION',
      },
      { name: 'v2: a raw 64-byte possession', announcement: announce({ v: 2, attestation: ledger, possession: drep.sign(HexBlob(digest)).hex() }), code: 'BAD_POSSESSION' },
      { name: 'v2: possession whose signature alone is wrong', announcement: announce({ v: 2, attestation: ledger, possession: badSignature(possession(drep)) }), code: 'BAD_POSSESSION' },
      { name: 'v2: attestation whose signature alone is wrong', announcement: announce({ v: 2, attestation: { ...ledger, proof: badSignature(ledger.proof) }, possession: possession(drep) }), code: 'BAD_ATTESTATION' },
      { name: 'v2: attestation by the DRep key, not the payment key', announcement: announce({ v: 2, attestation: ledgerAttestationOf(deviceSigned(drep, digest), subject), possession: possession(drep) }), code: 'BAD_ATTESTATION' },
      { name: 'v3: a version no reader knows', announcement: v3, code: 'MALFORMED' },
    ] as Vector[],
    preV2Reader: { v2: 'MALFORMED' },
  };
}

describe('the DRep key announcement vectors', () => {
  it('are exactly what the published keys give', async () => {
    const built = await build();
    expect(built).toEqual(vectors);
  });

  it('verify as the file says', async () => {
    for (const v of vectors.accepted) {
      const check = await verifyDRepKeyAnnouncement(v.announcement, vectors.vault as never);
      expect(check.ok, v.name).toBe(true);
      expect(check.ok && check.announcement).toMatchObject({ credential: vectors.claim.credential, drepKey: vectors.claim.drepKey });
    }
    for (const v of vectors.refused) {
      expect(await verifyDRepKeyAnnouncement(v.announcement, vectors.vault as never), v.name).toEqual({ ok: false, code: v.code });
    }
  });

  it('the reader from before v 2 refuses every v 2 announcement as malformed, and still reads v 1', async () => {
    const [v1, ...rest] = vectors.accepted;
    expect((await preV2.verifyDRepKeyAnnouncement(v1.announcement, vectors.vault as never)).ok).toBe(true);
    const v2s = [...rest, ...vectors.refused].filter(v => v.name.startsWith('v2'));
    expect(v2s.length).toBeGreaterThan(1);
    for (const v of v2s) {
      expect(await preV2.verifyDRepKeyAnnouncement(v.announcement, vectors.vault as never), v.name).toEqual({ ok: false, code: vectors.preV2Reader.v2 });
    }
  });
});
