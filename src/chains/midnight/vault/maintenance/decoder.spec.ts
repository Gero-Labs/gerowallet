// @vitest-environment node
// The requests part with the ledger 9 decoder in place of a stub: maintenance requests and owner
// changes written, reviewed and approved over real `MaintenanceUpdate` carriers.
import { sha256 } from '@noble/hashes/sha2.js';
import { describe, expect, it } from 'vitest';
import type { MidnightRefusalCode, MidnightRequestFile, MidnightReviewContext } from '@/modules/gerovault/midnight/contracts';
import { deriveOwnerKeys } from '@/shared/gerovault/midnight/keys';
import { createMidnightVaultRequests } from '@/shared/gerovault/midnight/requests';
import {
  CONTRACT, NOW, OUTSIDER, OWNERS, SEED, TEST_BUILD, committeeApproval, hex, ownerApproval, ownerSet, reviewContext,
} from '@/shared/gerovault/midnight/requests/__fixtures__/vault';
import { buildMidnightCommitteeHandover, buildMidnightMaintenanceUpdate, midnightLedgerMaintenanceDecoder } from '.';

const requests = createMidnightVaultRequests({ maintenance: midnightLedgerMaintenanceDecoder });
const NEXT = [21, 22].map(index => deriveOwnerKeys(SEED, 'preprod', index));

async function refusalsOf(file: MidnightRequestFile, context: MidnightReviewContext): Promise<readonly MidnightRefusalCode[]> {
  const result = await requests.reviewRequest(JSON.stringify(file), context);
  return result.ok === true ? [] : result.refusals;
}

describe('the ledger 9 maintenance decoder behind the requests part', () => {
  it('is what createRequest, reviewRequest and checkApproval read a maintenance request with', async () => {
    const built = await buildMidnightMaintenanceUpdate({
      network: 'preprod', contract: CONTRACT, counter: '1', build: TEST_BUILD.buildId, removals: ['execute'], inserts: ['execute'], committee: ownerSet(OWNERS, 2),
    });
    const context = reviewContext();
    const file = await requests.createRequest('maintenance', built.body, { ...context, expiry: NOW + 3600, maintenance: built.update });
    expect(file.nonce).toBe('1');
    expect(file.digest).toBe(hex(sha256(built.dataToSign)));
    expect((await requests.reviewRequest(JSON.stringify(file), context)).ok).toBe(true);

    const approval = await requests.checkApproval(JSON.stringify(committeeApproval(OWNERS[1], file.digest, built.dataToSign)), file, { ...context, collected: [] });
    expect(approval.ok).toBe(true);
  });

  it('refuses a request whose update is at another counter, for another vault, or unreadable', async () => {
    const context = reviewContext();
    const built = await buildMidnightMaintenanceUpdate({ network: 'preprod', contract: CONTRACT, counter: '1', removals: ['narrowPolicy'] });
    const file = await requests.createRequest('maintenance', built.body, { ...context, expiry: NOW + 3600, maintenance: built.update });
    const swapped = async (spec: { counter: string; contract: string }) =>
      refusalsOf({ ...file, maintenance: { update: (await buildMidnightMaintenanceUpdate({ network: 'preprod', removals: ['narrowPolicy'], ...spec })).update } }, context);
    expect(await swapped({ counter: '0', contract: CONTRACT })).toContain('MAINTENANCE_MISMATCH');
    expect(await swapped({ counter: '1', contract: '33'.repeat(32) })).toContain('MAINTENANCE_MISMATCH');
    expect(await refusalsOf({ ...file, maintenance: { update: 'beef' } }, context)).toEqual(['MAINTENANCE_MALFORMED']);
  });

  it('refuses a maintenance request that installs a committee other than the current owners\'', async () => {
    const context = reviewContext();
    const built = await buildMidnightMaintenanceUpdate({ network: 'preprod', contract: CONTRACT, counter: '1', committee: ownerSet(NEXT, 2) });
    await expect(requests.createRequest('maintenance', built.body, { ...context, expiry: NOW + 3600, maintenance: built.update }))
      .rejects.toMatchObject({ refusals: expect.arrayContaining(['MAINTENANCE_COMMITTEE_MISMATCH']) });
  });

  it('carries the committee handover of an owner change, approved with an owner\'s upgrade signature', async () => {
    const next = ownerSet(NEXT, 2);
    const handover = await buildMidnightCommitteeHandover({ network: 'preprod', contract: CONTRACT, counter: '1', owners: next });
    const context = reviewContext();
    const file = await requests.createRequest('propose-owners', next, { ...context, expiry: NOW + 3600, maintenance: handover.update });
    const result = await requests.reviewRequest(JSON.stringify(file), context);
    expect(result.ok === true && result.review.content).toMatchObject({ kind: 'propose-owners', committee: { keys: NEXT.map(o => o.upgrade.publicKey), threshold: 2 } });

    const approval = await requests.checkApproval(JSON.stringify(ownerApproval(OWNERS[0], file.digest, handover.dataToSign)), file, { ...context, collected: [] });
    expect(approval.ok).toBe(true);

    const elsewhere = await buildMidnightCommitteeHandover({ network: 'preprod', contract: CONTRACT, counter: '1', owners: ownerSet([OUTSIDER], 1) });
    expect(await refusalsOf({ ...file, maintenance: { update: elsewhere.update } }, context)).toContain('MAINTENANCE_COMMITTEE_MISMATCH');
    const stale = await buildMidnightCommitteeHandover({ network: 'preprod', contract: CONTRACT, counter: '0', owners: next });
    expect(await refusalsOf({ ...file, maintenance: { update: stale.update } }, context)).toContain('NONCE_STALE');
  });
});
