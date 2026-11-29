// @vitest-environment node
// The requests part with the ledger 9 rebuilder in place of a stub. No request file carries a
// maintenance update's bytes: every device rebuilds the update from the file with the pinned build
// and signs its `dataToSign`. Maintenance requests and owner changes are written, reviewed and
// approved here over real `MaintenanceUpdate`s.
import * as ledger from '@midnightntwrk/ledger-v9';
import { sha256 } from '@noble/hashes/sha2.js';
import { describe, expect, it } from 'vitest';
import { MIDNIGHT_VAULT_CIRCUITS } from '@/chains/midnight/vault/build';
import {
  MIDNIGHT_FILE_MAX_BYTES,
  type MidnightMaintenanceBody,
  type MidnightRefusalCode,
  type MidnightRequestFile,
  type MidnightReviewContext,
} from '@/modules/gerovault/midnight/contracts';
import { deriveOwnerKeys, signUpgrade, verifyUpgrade } from '@/shared/gerovault/midnight/keys';
import { createMidnightVaultRequests, midnightRequestMaintenanceSpec, parseRequestFile } from '@/shared/gerovault/midnight/requests';
import {
  CONTRACT, NOW, OUTSIDER, OWNERS, SEED, TEST_BUILD, committeeApproval, hex, ownerApproval, ownerSet, reviewContext,
} from '@/shared/gerovault/midnight/requests/__fixtures__/vault';
import {
  MidnightMaintenanceError,
  buildMidnightCommitteeHandover,
  buildMidnightMaintenanceUpdate,
  buildMidnightRequestMaintenance,
  decodeMidnightMaintenanceUpdate,
  midnightLedgerMaintenanceRebuilder,
  rebuildMidnightMaintenance,
  signedMidnightMaintenanceUpdate,
} from '.';

const requests = createMidnightVaultRequests({ maintenance: midnightLedgerMaintenanceRebuilder });
const NEXT = [21, 22].map(index => deriveOwnerKeys(SEED, 'preprod', index));
const EXPIRY = NOW + 3600;
const pin = (circuit: (typeof MIDNIGHT_VAULT_CIRCUITS)[number]) => TEST_BUILD.circuits[circuit].verifierKey.sha256;
const committee = { keys: OWNERS.map(o => o.upgrade.publicKey as string), threshold: 2 };
const bytesOfJson = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length;

async function refusalsOf(file: unknown, context: MidnightReviewContext = reviewContext()): Promise<readonly MidnightRefusalCode[]> {
  const result = await requests.reviewRequest(JSON.stringify(file), context);
  return result.ok === true ? [] : result.refusals;
}

/** The spec of a request, which exists for the two kinds that stand for an update. */
function specOf(file: MidnightRequestFile) {
  const spec = midnightRequestMaintenanceSpec(file);
  if (!spec) throw new Error('the request stands for no update');
  return spec;
}

describe('a maintenance request without its update bytes', () => {
  const body: MidnightMaintenanceBody = {
    inserts: [{ circuit: 'execute', verifierKeySha256: pin('execute') }],
    removals: ['execute'],
    authority: committee,
  };

  it('is written, reviewed and approved over the update each device rebuilds', async () => {
    const context = reviewContext();
    const file = await requests.createRequest('maintenance', body, { ...context, expiry: EXPIRY });
    expect(file).not.toHaveProperty('maintenance');
    expect(file.nonce).toBe('1');
    expect(file.body).toEqual(body);

    // The digest is the SHA-256 of the data of an update built here independently of the request.
    const independent = await buildMidnightMaintenanceUpdate({
      network: 'preprod', contract: CONTRACT, counter: '1', build: TEST_BUILD.buildId, removals: ['execute'], inserts: ['execute'], committee: ownerSet(OWNERS, 2),
    });
    expect(independent.body).toEqual(body);
    expect(file.digest).toBe(hex(sha256(independent.dataToSign)));
    expect((await requests.reviewRequest(JSON.stringify(file), context)).ok).toBe(true);

    const approval = await requests.checkApproval(JSON.stringify(committeeApproval(OWNERS[1], file.digest, independent.dataToSign)), file, { ...context, collected: [] });
    expect(approval.ok).toBe(true);
  });

  it('rebuilds on every device to the same decoded body and the same dataToSign, with different carrier bytes', async () => {
    const file = await requests.createRequest('maintenance', body, { ...reviewContext(), expiry: EXPIRY });
    // The file as another device reads it from disk.
    const received = parseRequestFile(JSON.stringify(file));
    if (received.ok === false) throw new Error('the file does not read back');
    const [proposer, signer, submitter] = [
      await buildMidnightRequestMaintenance(specOf(file)),
      await buildMidnightRequestMaintenance(specOf(received.file)),
      await buildMidnightRequestMaintenance(specOf(received.file)),
    ];

    // The carriers differ (fresh binding randomness in each), so bytes could never be compared.
    expect(new Set([proposer.update, signer.update, submitter.update]).size).toBe(3);
    // What they carry is one update: the same decoded body, contract and counter, the same signed data.
    for (const device of [proposer, signer, submitter]) {
      const decoded = decodeMidnightMaintenanceUpdate(device.update, 'preprod');
      expect(decoded?.body).toEqual(body);
      expect(decoded?.contract).toBe(CONTRACT);
      expect(decoded?.counter).toBe('1');
      expect(hex(decoded!.dataToSign)).toBe(hex(proposer.dataToSign));
      expect(hex(device.dataToSign)).toBe(hex(proposer.dataToSign));
    }
    expect(hex(sha256(signer.dataToSign))).toBe(file.digest);

    // The approval is unchanged: BIP-340 over SHA-256(dataToSign), which the ledger itself verifies.
    const signature = signUpgrade(OWNERS[0].upgrade.secretKey, signer.dataToSign, new Uint8Array(32).fill(9));
    expect(verifyUpgrade(OWNERS[0].upgrade.publicKey, submitter.dataToSign, signature)).toBe(true);
    expect(ledger.verifySignature({ tag: 'schnorr', value: OWNERS[0].upgrade.publicKey }, submitter.dataToSign, { tag: 'schnorr', value: signature })).toBe(true);

    // Signatures made over one device's rebuild attach to another device's rebuild.
    const approvals = [OWNERS[0], OWNERS[2]].map(owner => ({ key: owner.upgrade.publicKey as string, signature: signUpgrade(owner.upgrade.secretKey, signer.dataToSign, new Uint8Array(32).fill(9)) }));
    const signed = signedMidnightMaintenanceUpdate(submitter.update, 'preprod', { ...committee, counter: '1' }, approvals);
    expect(signed.signatures.map(([index]) => index)).toEqual([0n, 2n]);
    expect(hex(signed.dataToSign)).toBe(hex(proposer.dataToSign));
  });

  it('gives each contract, counter and body its own digest, and the network none', async () => {
    const base = { network: 'preprod' as const, contract: CONTRACT, build: TEST_BUILD.buildId, counter: '1', body };
    const data = async (spec: typeof base) => hex((await buildMidnightRequestMaintenance(spec)).dataToSign);
    const digest = await data(base);
    expect(await data(base)).toBe(digest);
    expect(await data({ ...base, contract: '33'.repeat(32) })).not.toBe(digest);
    expect(await data({ ...base, counter: '2' })).not.toBe(digest);
    expect(await data({ ...base, body: { ...body, removals: [] } })).not.toBe(digest);
    expect(await data({ ...base, body: { ...body, authority: { ...committee, threshold: 3 } } })).not.toBe(digest);
    expect(await data({ ...base, body: { ...body, authority: { keys: [...committee.keys].reverse(), threshold: 2 } } })).not.toBe(digest);
  });

  it('refuses a request at another counter, with another digest, or still carrying update bytes', async () => {
    const context = reviewContext();
    const file = await requests.createRequest('maintenance', { inserts: [], removals: ['narrowPolicy'], authority: null }, { ...context, expiry: EXPIRY });
    expect(await refusalsOf({ ...file, nonce: '0' })).toEqual(expect.arrayContaining(['NONCE_STALE', 'DIGEST_MISMATCH']));
    expect(await refusalsOf({ ...file, digest: '11'.repeat(32) })).toEqual(['DIGEST_MISMATCH']);
    expect(await refusalsOf({ ...file, body: { inserts: [], removals: ['execute'], authority: null } })).toEqual(['DIGEST_MISMATCH']);
    const carrier = (await buildMidnightRequestMaintenance(specOf(file))).update;
    expect(await refusalsOf({ ...file, maintenance: { update: carrier } })).toEqual(['FILE_MALFORMED']);
    expect(await refusalsOf({ ...file, maintenance: { counter: '1' } })).toEqual(['MAINTENANCE_UNEXPECTED']);
  });

  it('refuses a body no update is built from: nothing to do, an order that is not the update\'s, a key that is not the build\'s', async () => {
    const context = reviewContext();
    const file = await requests.createRequest('maintenance', { inserts: [], removals: ['execute', 'narrowPolicy'], authority: null }, { ...context, expiry: EXPIRY });
    expect(file.body.removals).toEqual(['execute', 'narrowPolicy']);
    // The builder sorts by the contract's circuit order: this body names another order, so it is no update.
    expect(MIDNIGHT_VAULT_CIRCUITS.indexOf('execute')).toBeLessThan(MIDNIGHT_VAULT_CIRCUITS.indexOf('narrowPolicy'));
    expect(await refusalsOf({ ...file, body: { ...file.body, removals: ['narrowPolicy', 'execute'] } })).toEqual(['MAINTENANCE_MISMATCH']);
    expect(await refusalsOf({ ...file, body: { inserts: [], removals: [], authority: null } })).toEqual(['MAINTENANCE_MALFORMED']);
    expect(await refusalsOf({ ...file, body: { inserts: [], removals: ['execute', 'execute'], authority: null } })).toEqual(['MAINTENANCE_MALFORMED']);
    expect(await refusalsOf({ ...file, body: { inserts: [{ circuit: 'execute', verifierKeySha256: pin('deposit') }], removals: [], authority: null } })).toEqual(['MAINTENANCE_KEY_MISMATCH']);
    await expect(requests.createRequest('maintenance', { inserts: [], removals: ['narrowPolicy', 'execute'], authority: null }, { ...context, expiry: EXPIRY }))
      .rejects.toMatchObject({ refusals: ['MAINTENANCE_MISMATCH'] });
  });

  it('refuses a maintenance request that installs a committee other than the current owners\'', async () => {
    const elsewhere = { inserts: [], removals: [], authority: { keys: NEXT.map(o => o.upgrade.publicKey as string), threshold: 2 } };
    await expect(requests.createRequest('maintenance', elsewhere, { ...reviewContext(), expiry: EXPIRY }))
      .rejects.toMatchObject({ refusals: expect.arrayContaining(['MAINTENANCE_COMMITTEE_MISMATCH']) });
  });

  it('fits a full rekey of all 18 verifier keys well under the 64 KiB a request file may be', async () => {
    expect(MIDNIGHT_VAULT_CIRCUITS).toHaveLength(18);
    const rekey: MidnightMaintenanceBody = {
      inserts: MIDNIGHT_VAULT_CIRCUITS.map(circuit => ({ circuit, verifierKeySha256: pin(circuit) })),
      removals: [...MIDNIGHT_VAULT_CIRCUITS],
      authority: committee,
    };
    const context = reviewContext();
    const file = await requests.createRequest('maintenance', rekey, { ...context, expiry: EXPIRY });
    const size = bytesOfJson(file);
    expect(MIDNIGHT_FILE_MAX_BYTES.request).toBe(64 * 1024);
    // About 3 KB: under a twelfth of the bound, with five owners' keys in the committee too.
    expect(size).toBeLessThan(MIDNIGHT_FILE_MAX_BYTES.request / 12);
    const five = { ...rekey, authority: { keys: [...committee.keys, ...NEXT.map(o => o.upgrade.publicKey as string)], threshold: 3 } };
    expect(bytesOfJson({ ...file, body: five })).toBeLessThan(MIDNIGHT_FILE_MAX_BYTES.request / 12);
    expect(parseRequestFile(JSON.stringify(file)).ok).toBe(true);
    expect((await requests.reviewRequest(JSON.stringify(file), context)).ok).toBe(true);

    // The update it stands for is the whole rekey. With its carrier as hex, as files used to hold
    // it, the same request took over nine tenths of the bound (about 61.5 KB of 64 KiB).
    const built = await buildMidnightRequestMaintenance(specOf(file));
    expect(built.body).toEqual(rekey);
    expect(file.digest).toBe(hex(sha256(built.dataToSign)));
    expect(size + built.update.length).toBeGreaterThan(0.9 * MIDNIGHT_FILE_MAX_BYTES.request);
    expect(size * 20).toBeLessThan(size + built.update.length);
  });
});

describe('an owner change without its handover bytes', () => {
  it('names the committee counter, and is approved with an owner\'s upgrade signature over the rebuilt handover', async () => {
    const next = ownerSet(NEXT, 2);
    const context = reviewContext();
    const file = await requests.createRequest('propose-owners', next, { ...context, expiry: EXPIRY });
    expect(file.maintenance).toEqual({ counter: '1' });
    const result = await requests.reviewRequest(JSON.stringify(file), context);
    expect(result.ok === true && result.review.content).toMatchObject({ kind: 'propose-owners', committee: { keys: NEXT.map(o => o.upgrade.publicKey), threshold: 2 } });

    // The handover every signer rebuilds is the one w9's own builder makes for the proposed owners.
    const handover = await buildMidnightCommitteeHandover({ network: 'preprod', contract: CONTRACT, counter: '1', owners: next });
    const rebuilt = await buildMidnightRequestMaintenance(specOf(file));
    expect(rebuilt.body).toEqual(handover.body);
    expect(hex(rebuilt.dataToSign)).toBe(hex(handover.dataToSign));
    expect(rebuilt.update).not.toBe(handover.update);

    const approval = await requests.checkApproval(JSON.stringify(ownerApproval(OWNERS[0], file.digest, handover.dataToSign)), file, { ...context, collected: [] });
    expect(approval.ok).toBe(true);
  });

  it('refuses an upgrade signature over a handover to other owners or at another counter, and a stale counter', async () => {
    const next = ownerSet(NEXT, 2);
    const context = reviewContext();
    const file = await requests.createRequest('propose-owners', next, { ...context, expiry: EXPIRY });
    const check = async (dataToSign: Uint8Array) => {
      const result = await requests.checkApproval(JSON.stringify(ownerApproval(OWNERS[0], file.digest, dataToSign)), file, { ...context, collected: [] });
      return result.ok === true ? [] : result.refusals;
    };
    const elsewhere = await buildMidnightCommitteeHandover({ network: 'preprod', contract: CONTRACT, counter: '1', owners: ownerSet([OUTSIDER], 1) });
    expect(await check(elsewhere.dataToSign)).toEqual(['APPROVAL_UPGRADE_INVALID']);
    const stale = await buildMidnightCommitteeHandover({ network: 'preprod', contract: CONTRACT, counter: '0', owners: next });
    expect(await check(stale.dataToSign)).toEqual(['APPROVAL_UPGRADE_INVALID']);
    expect(await refusalsOf({ ...file, maintenance: { counter: '0' } })).toEqual(['NONCE_STALE']);
    expect(await refusalsOf({ ...file, maintenance: undefined })).toEqual(['MAINTENANCE_MISSING']);
    expect(await refusalsOf({ ...file, maintenance: { update: stale.update } })).toEqual(['FILE_MALFORMED']);
  });
});

describe('rebuilding from a spec', () => {
  const spec = {
    network: 'preprod' as const, contract: CONTRACT, build: TEST_BUILD.buildId, counter: '1',
    body: { inserts: [], removals: ['execute' as const, 'narrowPolicy' as const], authority: committee },
  };

  it('installs the body\'s committee keys in the body\'s order', async () => {
    const reversed = { ...spec, body: { ...spec.body, authority: { keys: [...committee.keys].reverse(), threshold: 2 } } };
    expect((await buildMidnightRequestMaintenance(reversed)).body.authority).toEqual(reversed.body.authority);
    expect((await buildMidnightRequestMaintenance(spec)).body.authority).toEqual(committee);
  });

  it('refuses to hand a signer an update the request does not show', async () => {
    const code = async (candidate: unknown) => {
      const error = await buildMidnightRequestMaintenance(candidate as typeof spec).catch(e => e);
      expect(error).toBeInstanceOf(MidnightMaintenanceError);
      return (error as MidnightMaintenanceError).code;
    };
    expect(await code({ ...spec, body: { ...spec.body, removals: ['narrowPolicy', 'execute'] } })).toBe('BODY_MISMATCH');
    expect(await code({ ...spec, body: { ...spec.body, inserts: [{ circuit: 'execute', verifierKeySha256: pin('deposit') }] } })).toBe('BODY_MISMATCH');
    expect(await code({ ...spec, body: { ...spec.body, removals: ['transfer'] } })).toBe('UNKNOWN_CIRCUIT');
    expect(await code({ ...spec, body: { ...spec.body, authority: { keys: [committee.keys[0], committee.keys[0]], threshold: 1 } } })).toBe('INVALID_COMMITTEE');
    expect(await code({ ...spec, body: { inserts: [], removals: [], authority: null } })).toBe('EMPTY_UPDATE');
    expect(await code({ ...spec, body: undefined })).toBe('MALFORMED_UPDATE');
    expect(await code({ ...spec, body: { ...spec.body, inserts: [{ circuit: 'execute', verifierKeySha256: pin('execute') }] }, build: 'gvmn-test-0000000000000000' })).toBe('UNKNOWN_BUILD');
    expect(await code({ ...spec, network: 'mainnet' })).toBe('NETWORK_CLOSED');
  });

  it('never throws for the review: what cannot be built is undefined', async () => {
    expect(await rebuildMidnightMaintenance({ ...spec, body: { inserts: [], removals: [], authority: null } })).toBeUndefined();
    expect(await rebuildMidnightMaintenance(undefined as never)).toBeUndefined();
    expect(await rebuildMidnightMaintenance({ ...spec, counter: 'x' })).toBeUndefined();
    const rebuilt = await rebuildMidnightMaintenance(spec);
    expect(rebuilt).toMatchObject({ contract: CONTRACT, counter: '1', body: spec.body });
    expect(rebuilt).not.toHaveProperty('update');
  });

  it('takes a committee as an owner set or as a key list, never both', async () => {
    const error = await buildMidnightMaintenanceUpdate({ network: 'preprod', contract: CONTRACT, counter: '1', committee: ownerSet(OWNERS, 2), authority: committee }).catch(e => e);
    expect((error as MidnightMaintenanceError).code).toBe('INVALID_COMMITTEE');
    const byKeys = await buildMidnightMaintenanceUpdate({ network: 'preprod', contract: CONTRACT, counter: '1', authority: committee });
    const byOwners = await buildMidnightMaintenanceUpdate({ network: 'preprod', contract: CONTRACT, counter: '1', committee: ownerSet(OWNERS, 2) });
    expect(hex(byKeys.dataToSign)).toBe(hex(byOwners.dataToSign));
  });
});
