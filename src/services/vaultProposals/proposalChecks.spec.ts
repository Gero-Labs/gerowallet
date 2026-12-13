// What a proposal's plaintext must be before it counts: a bundle of this vault whose transaction
// is the head's, with a validity upper bound that this device reads itself.
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { signingBundleHash, type UnsignedTxBundle } from '@/modules/gerovault/contracts';
import { bodyTxId, signingFileText } from '@/modules/gerovault/spend/bundle';
import { ProposalRefusal } from '@/shared/gerovault/proposals';
import { testRoom, type TestRoom } from '@/shared/gerovault/proposals/__fixtures__/room';
import { TIP_MS, testSpend, type TestSpend } from './__fixtures__/proposalHarness';
import { bundleExpiresAt, bundleExpirySlot, readProposalBundle } from './proposalChecks';

let room: TestRoom;
let spend: TestSpend;
beforeAll(async () => {
  room = await testRoom(2, 2);
  spend = await testSpend(room);
}, 60_000);

const utf8 = (text: string) => new TextEncoder().encode(text);
const headOf = (bundle: UnsignedTxBundle, expiresAt = 1) => ({ txId: bundle.txId, bundleHash: signingBundleHash(bundle.vaultId, bundle.bodyCbor), expiresAt, memo: '' });

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof ProposalRefusal) return error.detail ? `${error.code}:${error.detail}` : error.code;
    throw error;
  }
  return 'ok';
}

describe('reading a proposal\'s bundle', () => {
  it('takes this device\'s own reading of the expiry, whatever the head says', () => {
    const read = readProposalBundle(utf8(spend.text), { vaultId: room.id, network: 'preprod', head: headOf(spend.bundle, 4_000_000_000) });
    expect(read.expiresAt).toBe(bundleExpiresAt(spend.bundle));
    // 48 hours after the tip the spend was built at.
    expect(read.expiresAt).toBe(TIP_MS / 1000 + 48 * 3600);
    expect(read.text).toBe(spend.text);
  });

  it('refuses a body that never expires', () => {
    const core = Serialization.TransactionBody.fromCbor(HexBlob(spend.bundle.bodyCbor)).toCore();
    const bodyCbor = Serialization.TransactionBody.fromCore({ ...core, validityInterval: undefined }).toCbor();
    const forever: UnsignedTxBundle = { ...spend.bundle, bodyCbor, txId: bodyTxId(bodyCbor) };
    expect(bundleExpirySlot(forever)).toBeUndefined();
    expect(refusal(() => readProposalBundle(utf8(signingFileText(forever)), { vaultId: room.id, network: 'preprod', head: headOf(forever, 1_800_000_000) }))).toBe('BAD_FRAME:bundle:no_expiry');
  });

  it('refuses another vault, another transaction and bytes that are no bundle', () => {
    const expect_ = { vaultId: room.id, network: 'preprod' as const, head: headOf(spend.bundle) };
    expect(refusal(() => readProposalBundle(utf8(spend.text), { ...expect_, vaultId: 'ab'.repeat(32) }))).toBe('WRONG_VAULT:bundle');
    expect(refusal(() => readProposalBundle(utf8(spend.text), { ...expect_, network: 'mainnet' }))).toBe('WRONG_NETWORK:bundle');
    expect(refusal(() => readProposalBundle(utf8(spend.text), { ...expect_, head: { ...expect_.head, txId: 'ab'.repeat(32) } }))).toBe('DIGEST_MISMATCH:txId');
    expect(refusal(() => readProposalBundle(utf8(spend.text), { ...expect_, head: { ...expect_.head, bundleHash: 'ab'.repeat(32) } }))).toBe('DIGEST_MISMATCH:bundleHash');
    expect(refusal(() => readProposalBundle(utf8('{"type":"something else"}'), expect_))).toMatch(/^BAD_FRAME:bundle:/);
    expect(refusal(() => readProposalBundle(Uint8Array.of(0xff, 0xfe), expect_))).toBe('BAD_FRAME:bundle:utf8');
  });
});

describe('where a vault write joins its room', () => {
  it('wraps the invitation service\'s vault store', () => {
    const source = readFileSync('src/services/vaultInvites/vaultInviteBackground.ts', 'utf8');
    expect(source).toContain('vaults: joiningRooms(vaultStore),');
  });
});
