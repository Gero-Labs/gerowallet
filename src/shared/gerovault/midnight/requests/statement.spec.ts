// @vitest-environment node
// Statement digests come from the pinned build's own pure circuits; here they reproduce every
// owner and guardian statement vector of the contract freeze from request bodies, on both builds.
import { describe, expect, it } from 'vitest';
import { UnshieldedAddress } from '@midnightntwrk/wallet-sdk-address-format';
import vectors from '@/chains/midnight/vault/build/vectors.json';
import { MIDNIGHT_VAULT_BUILDS } from '@/chains/midnight/vault/build';
import { fieldElementToHex, jubjubMulGenerator, jubjubPointHex, type FieldElement } from '@/shared/gerovault/midnight/keys';
import type { MidnightRequestBodies, MidnightRequestKind } from '@/modules/gerovault/midnight/contracts';
import { statementDigest } from './statement';
import { userAddressBytes, userAddressFromBytes, userAddressPrefix } from './address';
import { address, hex } from './__fixtures__/vault';

type Keyed = { publicKey?: { x: string; y: string }; bip340XOnlyPublicKey?: string; guardianSalt?: string };
const keys = vectors.derivation.keys as unknown as Keyed[];
const point = (p: { x: string; y: string }) => ({ x: BigInt(p.x), y: BigInt(p.y) });
const field = (value: string): string => fieldElementToHex(BigInt(value) as FieldElement);

const approval = jubjubPointHex(point(keys[0].publicKey!));
const upgrade = keys[1].bip340XOnlyPublicKey!;
const guardianKey = jubjubPointHex(point(keys[2].publicKey!));
const delegateKey = jubjubPointHex(point(keys[3].publicKey!));

// The freeze's inputs, as request bodies.
const ownerSetBody = {
  owners: [
    { approvalKey: approval, upgradeKey: upgrade },
    { approvalKey: jubjubPointHex(jubjubMulGenerator(0xfedcba0987654321n)), upgradeKey: '12'.repeat(32) },
    null, null, null,
  ],
  threshold: 2,
};
const policyBody = {
  whitelistEnabled: true,
  whitelist: [{ recipient: address(0x33), scope: 'any' as const }, null, null, null, null, null, null, null],
  delegates: [{ key: delegateKey, cap: '100', period: 3600 }, null],
};
const settings = { threshold: 1, recoveryDelay: 604_800, cooldown: 172_800, expiryWindow: 2_592_000 };
const configBody = { ...settings, guardians: [field(vectors.commitments.guardianCommitments[0].value), null, null, null, null] };
const guardianSetBody = { ...settings, guardians: [{ key: guardianKey, salt: keys[2].guardianSalt! }, null, null, null, null] };

const BODY_OF: { readonly [K in MidnightRequestKind]?: MidnightRequestBodies[K] } = {
  'propose-owners': ownerSetBody,
  'cancel-owners': ownerSetBody,
  'cancel-recovery': ownerSetBody,
  'propose-recovery': ownerSetBody,
  'withdraw-recovery': ownerSetBody,
  'propose-policy': policyBody,
  'cancel-policy': policyBody,
  'narrow-policy': policyBody,
  'propose-guardians': guardianSetBody,
  'cancel-guardians': configBody,
};
const KIND_OF_VECTOR: Record<string, MidnightRequestKind> = {
  'payout:v4': 'payout',
  'propose-owners:v2': 'propose-owners',
  'cancel-owners:v2': 'cancel-owners',
  'propose-policy:v1': 'propose-policy',
  'cancel-policy:v1': 'cancel-policy',
  'narrow-policy:v1': 'narrow-policy',
  'propose-guard:v1': 'propose-guardians',
  'cancel-guard:v1': 'cancel-guardians',
  'cancel-recov:v2': 'cancel-recovery',
  'propose-recov:v1': 'propose-recovery',
  'withdraw-recov:v1': 'withdraw-recovery',
};

describe.each(['test', 'production'] as const)('statement digests with the %s build', profile => {
  const build = MIDNIGHT_VAULT_BUILDS[profile].buildId;

  for (const vector of vectors.statementDigests.filter(v => v.kind !== 'delegate-pay:v1')) {
    it(`reproduces ${vector.kind}`, async () => {
      const kind = KIND_OF_VECTOR[vector.kind];
      const inputs = vector.inputs as Record<string, string | number>;
      const body = kind === 'payout'
        ? { recipient: address(0x33), amount: String(inputs['amount']) }
        : BODY_OF[kind];
      const digest = await statementDigest(build, {
        network: 'preprod',
        contract: String(inputs['vault']),
        kind,
        nonce: String(inputs['nonce']),
        expiry: Number(BigInt(String(inputs['expiry']))),
        body: body as never,
      });
      expect(digest).toBe(field(vector.value));
    });
  }

  it('leaves labels out of every digest', async () => {
    const input = { network: 'preprod' as const, contract: '22'.repeat(32), kind: 'propose-owners' as const, nonce: '7', expiry: 0x6b49d200, body: ownerSetBody };
    const labelled = { ...ownerSetBody, owners: ownerSetBody.owners.map(slot => (slot ? { ...slot, label: 'Ana' } : null)) };
    expect(await statementDigest(build, { ...input, body: labelled })).toBe(await statementDigest(build, input));
  });

  it('has no statement for a maintenance update', async () => {
    await expect(statementDigest(build, {
      network: 'preprod', contract: '22'.repeat(32), kind: 'maintenance', nonce: '1', expiry: 1, body: { inserts: [], removals: [], authority: null },
    })).rejects.toThrow();
  });

  it('refuses a body it cannot encode', async () => {
    await expect(statementDigest(build, {
      network: 'preprod', contract: '22'.repeat(32), kind: 'payout', nonce: '1', expiry: 1, body: { recipient: 'mn_addr_preprod1nothing', amount: '1' },
    })).rejects.toThrow();
  });
});

describe('user addresses', () => {
  it('spell each network with its own prefix', () => {
    expect(userAddressPrefix('mainnet')).toBe('mn_addr');
    expect(userAddressPrefix('preprod')).toBe('mn_addr_preprod');
    expect(userAddressPrefix('preview')).toBe('mn_addr_preview');
  });

  it('decode to the 32 bytes the wallet SDK encodes', () => {
    const bytes = new Uint8Array(32).map((_, i) => i * 7);
    const sdk = UnshieldedAddress.codec.encode('preprod', new UnshieldedAddress(Buffer.from(bytes))).asString();
    expect(hex(userAddressBytes(sdk, 'preprod')!)).toBe(hex(bytes));
    expect(userAddressFromBytes(bytes, 'preprod')).toBe(sdk);
  });

  it('refuse another network, another length, another prefix and anything that is not text', () => {
    expect(userAddressBytes(address(1, 'mainnet'), 'preprod')).toBeUndefined();
    expect(userAddressBytes(address(1, 'preview'), 'preprod')).toBeUndefined();
    expect(userAddressBytes(address(1).toUpperCase(), 'preprod')).toBeUndefined();
    expect(userAddressBytes('mn_shield-addr_preprod1qqqq', 'preprod')).toBeUndefined();
    expect(userAddressBytes(42, 'preprod')).toBeUndefined();
  });
});
