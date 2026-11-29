// @vitest-environment node
// An approval file is checked against the open request on the submitter's device: the request it
// names, a signer of that request's group as the chain lists it, a signature that verifies, and
// no second approval from the same key.
import { describe, expect, it } from 'vitest';
import type { MidnightApprovalFile, MidnightRequestFile, MidnightReviewContext } from '@/modules/gerovault/midnight/contracts';
import { createMidnightVaultRequests } from './requests';
import type { MidnightDecodedMaintenance, MidnightMaintenanceSpec } from './maintenance';
import {
  GUARDIANS, NOW, OUTSIDER, OWNERS, chainState, committeeApproval, guardianApproval, hex, ownerApproval, ownerSet, reviewContext, vaultRecord, address,
} from './__fixtures__/vault';

// A stand-in for the ledger builder: every update signs the same data, and `faulty` replaces it
// for one test. No request carries update bytes: each check rebuilds the update from the request.
const DATA = new TextEncoder().encode('the update the committee signs');
const built = (spec: MidnightMaintenanceSpec): MidnightDecodedMaintenance => ({ contract: spec.contract, counter: spec.counter, body: spec.body, dataToSign: DATA });
let faulty: ((spec: MidnightMaintenanceSpec) => MidnightDecodedMaintenance | undefined) | undefined;
const requests = createMidnightVaultRequests({ maintenance: { rebuild: async spec => (faulty ? faulty(spec) : built(spec)) } });

async function withFaulty<T>(rebuild: NonNullable<typeof faulty>, run: () => Promise<T>): Promise<T> {
  faulty = rebuild;
  try {
    return await run();
  } finally {
    faulty = undefined;
  }
}

const NEW = [OWNERS[0], OWNERS[1], OUTSIDER];

const create = (kind: 'payout' | 'propose-owners' | 'propose-recovery' | 'maintenance', context: MidnightReviewContext = reviewContext()): Promise<MidnightRequestFile> => {
  const expiry = NOW + 3600;
  if (kind === 'payout') return requests.createRequest('payout', { recipient: address(0x33), amount: '10' }, { ...context, expiry });
  if (kind === 'propose-owners') return requests.createRequest('propose-owners', ownerSet(NEW, 2), { ...context, expiry });
  if (kind === 'maintenance') return requests.createRequest('maintenance', { inserts: [], removals: ['deposit'], authority: null }, { ...context, expiry });
  return requests.createRequest('propose-recovery', ownerSet([OUTSIDER], 1), { ...context, expiry });
};

const check = (approval: unknown, request: MidnightRequestFile, collected: readonly MidnightApprovalFile[] = [], context: MidnightReviewContext = reviewContext()) =>
  requests.checkApproval(typeof approval === 'string' ? approval : JSON.stringify(approval), request, { ...context, collected });

async function refusalsOf(...args: Parameters<typeof check>) {
  const result = await check(...args);
  if (result.ok === true) throw new Error('expected refusals');
  return result.refusals;
}

describe('an owner approval', () => {
  it('is accepted from a current owner whose signature verifies', async () => {
    const request = await create('payout');
    const approval = ownerApproval(OWNERS[1], request.digest);
    expect(await check(approval, request)).toEqual({ ok: true, approval });
  });

  it('is refused for another request, another vault or another network', async () => {
    const request = await create('payout');
    const approval = ownerApproval(OWNERS[1], request.digest);
    expect(await refusalsOf(ownerApproval(OWNERS[1], '00'.repeat(32)), request)).toEqual(['APPROVAL_OTHER_REQUEST']);
    expect(await refusalsOf({ ...approval, contract: '33'.repeat(32) }, request)).toEqual(['APPROVAL_OTHER_REQUEST']);
    expect(await refusalsOf({ ...approval, network: 'preview' }, request)).toEqual(['APPROVAL_OTHER_REQUEST']);
  });

  it('is refused when its signature does not verify', async () => {
    const request = await create('payout');
    const signedElsewhere = ownerApproval(OWNERS[1], '01'.repeat(32));
    expect(await refusalsOf({ ...ownerApproval(OWNERS[1], request.digest), signature: signedElsewhere.signature }, request)).toEqual(['APPROVAL_SIGNATURE_INVALID']);
  });

  it('is refused from a key that is not a current owner, or for a group that signs no such approval', async () => {
    const request = await create('payout');
    expect(await refusalsOf(ownerApproval(OUTSIDER, request.digest), request)).toEqual(['APPROVAL_NOT_A_SIGNER']);
    expect(await refusalsOf(guardianApproval(GUARDIANS[0], request.digest), request)).toEqual(['APPROVAL_NOT_A_SIGNER']);
  });

  it('is refused twice from the same owner', async () => {
    const request = await create('payout');
    const approval = ownerApproval(OWNERS[1], request.digest);
    expect(await refusalsOf(approval, request, [approval])).toEqual(['APPROVAL_DUPLICATE']);
  });

  it('is refused malformed, and without a state read', async () => {
    const request = await create('payout');
    expect(await refusalsOf('{', request)).toEqual(['APPROVAL_MALFORMED']);
    expect(await refusalsOf(ownerApproval(OWNERS[1], request.digest), request, [], reviewContext({ state: null }))).toEqual(['STATE_UNAVAILABLE']);
  });

  it('carries the committee signature of an owner change, from that owner\'s own upgrade key', async () => {
    const request = await create('propose-owners');
    const approval = ownerApproval(OWNERS[1], request.digest, DATA);
    expect(await check(approval, request)).toEqual({ ok: true, approval });
    expect(await refusalsOf(ownerApproval(OWNERS[1], request.digest), request)).toEqual(['APPROVAL_UPGRADE_INVALID']);
    const otherKey = ownerApproval(OWNERS[2], request.digest, DATA).upgrade!;
    expect(await refusalsOf({ ...approval, upgrade: otherKey }, request)).toEqual(['APPROVAL_UPGRADE_INVALID']);
    const otherData = ownerApproval(OWNERS[1], request.digest, new TextEncoder().encode('else')).upgrade!;
    expect(await refusalsOf({ ...approval, upgrade: otherData }, request)).toEqual(['APPROVAL_UPGRADE_INVALID']);
  });

  it('needs the handover to rebuild as the request describes it before any upgrade signature counts', async () => {
    const request = await create('propose-owners');
    const approval = ownerApproval(OWNERS[1], request.digest, DATA);
    expect(await withFaulty(() => undefined, () => refusalsOf(approval, request))).toEqual(['APPROVAL_UPGRADE_INVALID']);
    expect(await withFaulty(spec => ({ ...built(spec), counter: '9' }), () => refusalsOf(approval, request))).toEqual(['APPROVAL_UPGRADE_INVALID']);
    expect(await withFaulty(spec => ({ ...built(spec), contract: '33'.repeat(32) }), () => refusalsOf(approval, request))).toEqual(['APPROVAL_UPGRADE_INVALID']);
  });

  it('carries no upgrade signature where the request is not an owner change', async () => {
    const request = await create('payout');
    expect(await refusalsOf(ownerApproval(OWNERS[1], request.digest, DATA), request)).toEqual(['APPROVAL_MALFORMED']);
  });
});

describe('a guardian approval', () => {
  const guardianContext = reviewContext({ record: vaultRecord({ self: [{ role: 'guardian', index: 4 }] }) });

  it('is accepted from a guardian whose key and salt open a commitment on chain', async () => {
    const request = await create('propose-recovery', guardianContext);
    const approval = guardianApproval(GUARDIANS[2], request.digest);
    expect(await check(approval, request)).toEqual({ ok: true, approval });
  });

  it('is refused with a salt that opens no commitment, and twice from the same guardian', async () => {
    const request = await create('propose-recovery', guardianContext);
    const approval = guardianApproval(GUARDIANS[2], request.digest);
    expect(await refusalsOf({ ...approval, salt: hex(new Uint8Array(32).fill(3)) }, request)).toEqual(['APPROVAL_NOT_A_SIGNER']);
    expect(await refusalsOf(approval, request, [approval])).toEqual(['APPROVAL_DUPLICATE']);
    const removed = chainState({ recovery: { guardians: [null, null, null, null, null], threshold: 0, recoveryDelay: 60, cooldown: 120, expiryWindow: 600 } });
    expect(await refusalsOf(approval, request, [], reviewContext({ state: removed }))).toEqual(['APPROVAL_NOT_A_SIGNER']);
  });

  it('is refused from an owner on a guardian request', async () => {
    const request = await create('propose-recovery', guardianContext);
    expect(await refusalsOf(ownerApproval(OWNERS[0], request.digest), request)).toEqual(['APPROVAL_NOT_A_SIGNER']);
  });
});

describe('a committee approval', () => {
  it('is accepted from a committee key whose ledger signature verifies over the update', async () => {
    const request = await create('maintenance');
    const approval = committeeApproval(OWNERS[2], request.digest, DATA);
    expect(await check(approval, request)).toEqual({ ok: true, approval });
    expect(await refusalsOf(approval, request, [approval])).toEqual(['APPROVAL_DUPLICATE']);
  });

  it('is refused from a key outside the committee, or with a signature over other data', async () => {
    const request = await create('maintenance');
    expect(await refusalsOf(committeeApproval(OUTSIDER, request.digest, DATA), request)).toEqual(['APPROVAL_NOT_A_SIGNER']);
    expect(await refusalsOf(committeeApproval(OWNERS[2], request.digest, new TextEncoder().encode('else')), request)).toEqual(['APPROVAL_SIGNATURE_INVALID']);
  });

  it('is refused when the update cannot be rebuilt as the request describes it', async () => {
    const request = await create('maintenance');
    const approval = committeeApproval(OWNERS[2], request.digest, DATA);
    expect(await withFaulty(() => undefined, () => refusalsOf(approval, request))).toEqual(['APPROVAL_SIGNATURE_INVALID']);
    expect(await withFaulty(spec => ({ ...built(spec), counter: '9' }), () => refusalsOf(approval, request))).toEqual(['APPROVAL_SIGNATURE_INVALID']);
  });
});
