// @vitest-environment node
// Request and approval files are read strictly: one exact shape per kind and role, no extra field,
// lowercase hex, decimal counters and amounts. What is refused here is never reviewed.
import { describe, expect, it } from 'vitest';
import { MIDNIGHT_FILE_MAX_BYTES, type MidnightRequestFile } from '@/modules/gerovault/midnight/contracts';
import { parseApprovalFile, parseRequestFile } from './parse';
import { CONTRACT, GUARDIANS, NOW, OWNERS, TEST_BUILD, address, committeeApproval, guardianApproval, ownerApproval, ownerSet } from './__fixtures__/vault';

const DIGEST = '11'.repeat(32);

function payoutFile(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: 'gero-vault/v1|midnight-request',
    version: 1,
    network: 'preprod',
    contract: CONTRACT,
    build: TEST_BUILD.buildId,
    kind: 'payout',
    signers: 'owners',
    nonce: '7',
    expiry: NOW + 3600,
    body: { recipient: address(0x33), amount: '1000' },
    digest: DIGEST,
    createdAt: NOW * 1000,
    ...overrides,
  };
}

const parse = (value: unknown) => parseRequestFile(JSON.stringify(value));

describe('parseRequestFile', () => {
  it('reads a request file into a fresh copy', () => {
    const file = payoutFile({ proposer: 'Ana', retry: { of: '33'.repeat(32), reason: 'expired' } });
    const result = parse(file);
    expect(result).toEqual({ ok: true, file });
    if (result.ok) expect(result.file).not.toBe(file);
  });

  it('reads every body shape', () => {
    const owners = ownerSet(OWNERS, 2);
    const policy = {
      whitelistEnabled: true,
      whitelist: [{ recipient: address(1), scope: 'quorumOnly', label: 'Payroll' }, null, null, null, null, null, null, null],
      delegates: [{ key: owners.owners[0]!.approvalKey, cap: '5', period: 600 }, null],
    };
    const settings = { threshold: 2, recoveryDelay: 60, cooldown: 120, expiryWindow: 600 };
    const bodies: Record<string, unknown> = {
      'propose-owners': owners,
      'cancel-recovery': owners,
      'propose-policy': policy,
      'propose-guardians': { ...settings, guardians: [{ key: owners.owners[0]!.approvalKey, salt: '05'.repeat(32) }, null, null, null, null] },
      'cancel-guardians': { ...settings, guardians: ['06'.repeat(32), null, null, null, null] },
      maintenance: { inserts: [{ circuit: 'execute', verifierKeySha256: '07'.repeat(32) }], removals: ['deposit'], authority: { keys: [OWNERS[0].upgrade.publicKey], threshold: 1 } },
    };
    const signers: Record<string, string> = { 'propose-owners': 'owners', 'cancel-recovery': 'owners', 'propose-policy': 'owners', 'propose-guardians': 'owners', 'cancel-guardians': 'owners', maintenance: 'committee' };
    for (const [kind, body] of Object.entries(bodies)) {
      const result = parse(payoutFile({ kind, signers: signers[kind], body, ...(kind === 'propose-owners' ? { maintenance: { counter: '4' } } : {}) }));
      expect(result.ok, kind).toBe(true);
    }
  });

  it('reads the committee counter of an owner change, and nothing else in that part', () => {
    const file = payoutFile({ kind: 'propose-owners', body: ownerSet(OWNERS, 2), maintenance: { counter: '4294967295' } });
    const result = parse(file);
    expect(result.ok === true && result.file.maintenance).toEqual({ counter: '4294967295' });
  });

  it('refuses a file above the size bound before parsing it', () => {
    const text = JSON.stringify(payoutFile({ proposer: 'x'.repeat(MIDNIGHT_FILE_MAX_BYTES.request) }));
    expect(parseRequestFile(text)).toEqual({ ok: false, refusals: ['FILE_TOO_LARGE'] });
  });

  it('counts the bound in UTF-8 bytes', () => {
    const text = JSON.stringify(payoutFile({ proposer: 'é'.repeat(MIDNIGHT_FILE_MAX_BYTES.request / 2) }));
    expect(text.length).toBeLessThan(MIDNIGHT_FILE_MAX_BYTES.request + 400);
    expect(parseRequestFile(text)).toEqual({ ok: false, refusals: ['FILE_TOO_LARGE'] });
  });

  it.each([
    ['not JSON', '{'],
    ['an array', '[]'],
    ['null', 'null'],
    ['not text', 42],
  ])('refuses %s', (_name, text) => {
    expect(parseRequestFile(text)).toEqual({ ok: false, refusals: ['FILE_MALFORMED'] });
  });

  it('refuses another file type and another version', () => {
    expect(parse(payoutFile({ type: 'gero-vault/v1|midnight-approval' }))).toEqual({ ok: false, refusals: ['WRONG_TYPE'] });
    expect(parse(payoutFile({ version: 2 }))).toEqual({ ok: false, refusals: ['UNSUPPORTED_VERSION'] });
  });

  it.each<[string, Record<string, unknown>]>([
    ['an extra field', { extra: true }],
    ['an unknown network', { network: 'devnet' }],
    ['an upper-case contract', { contract: 'AB'.repeat(32) }],
    ['an empty build', { build: '' }],
    ['an unknown kind', { kind: 'delegate-payout' }],
    ['signers of another kind', { signers: 'guardians' }],
    ['a nonce that is not decimal', { nonce: '0x07' }],
    ['a nonce with a leading zero', { nonce: '07' }],
    ['a fractional expiry', { expiry: 1.5 }],
    ['a negative expiry', { expiry: -1 }],
    ['a short digest', { digest: 'ab' }],
    ['a body with an extra field', { body: { recipient: address(1), amount: '1', memo: 'x' } }],
    ['an amount that is a number', { body: { recipient: address(1), amount: 1000 } }],
    ['a maintenance part without its counter', { maintenance: {} }],
    ['a maintenance part with update bytes', { maintenance: { update: 'abcd' } }],
    ['update bytes beside the committee counter', { maintenance: { counter: '1', update: 'abcd' } }],
    ['a committee counter with a leading zero', { maintenance: { counter: '01' } }],
    ['a committee counter that is a number', { maintenance: { counter: 1 } }],
    ['an unknown retry reason', { retry: { of: '33'.repeat(32), reason: 'bored' } }],
    ['a proposer label with a control character', { proposer: 'A\u0007' }],
    ['a createdAt that is text', { createdAt: 'now' }],
  ])('refuses %s', (_name, overrides) => {
    expect(parse(payoutFile(overrides))).toEqual({ ok: false, refusals: ['FILE_MALFORMED'] });
  });

  it.each<[string, unknown]>([
    ['owners that are not a list', { owners: {}, threshold: 1 }],
    ['an owner slot without its upgrade key', { owners: [{ approvalKey: '00'.repeat(64) }, null, null, null, null], threshold: 1 }],
    ['an approval key outside the field', { owners: [{ approvalKey: 'ff'.repeat(64), upgradeKey: '01'.repeat(32) }, null, null, null, null], threshold: 1 }],
    ['a threshold that is text', { owners: [null, null, null, null, null], threshold: '1' }],
    ['a thousand slots', { owners: Array.from({ length: 1000 }, () => null), threshold: 1 }],
  ])('refuses an owner set with %s', (_name, body) => {
    expect(parse(payoutFile({ kind: 'propose-owners', body }))).toEqual({ ok: false, refusals: ['FILE_MALFORMED'] });
  });

  it('refuses a whitelist scope it does not know', () => {
    const body = { whitelistEnabled: true, whitelist: [{ recipient: address(1), scope: 'everyone' }, null, null, null, null, null, null, null], delegates: [null, null] };
    expect(parse(payoutFile({ kind: 'propose-policy', body }))).toEqual({ ok: false, refusals: ['FILE_MALFORMED'] });
  });

  it('keeps the request typed by its kind', () => {
    const result = parse(payoutFile());
    if (!result.ok) throw new Error('expected a file');
    const file: MidnightRequestFile = result.file;
    expect(file.kind === 'payout' && file.body.amount).toBe('1000');
  });
});

describe('parseApprovalFile', () => {
  it('reads each role', () => {
    for (const approval of [ownerApproval(OWNERS[0], DIGEST), ownerApproval(OWNERS[0], DIGEST, new Uint8Array([1])), guardianApproval(GUARDIANS[0], DIGEST), committeeApproval(OWNERS[1], DIGEST, new Uint8Array([1]))]) {
      expect(parseApprovalFile(JSON.stringify(approval))).toEqual({ ok: true, approval });
    }
  });

  it('refuses a file above its bound, another type, another version', () => {
    const approval = ownerApproval(OWNERS[0], DIGEST);
    expect(parseApprovalFile(JSON.stringify({ ...approval, pad: 'x'.repeat(MIDNIGHT_FILE_MAX_BYTES.approval) }))).toEqual({ ok: false, refusals: ['FILE_TOO_LARGE'] });
    expect(parseApprovalFile(JSON.stringify({ ...approval, type: 'gero-vault/v1|midnight-request' }))).toEqual({ ok: false, refusals: ['WRONG_TYPE'] });
    expect(parseApprovalFile(JSON.stringify({ ...approval, version: 9 }))).toEqual({ ok: false, refusals: ['UNSUPPORTED_VERSION'] });
  });

  it.each<[string, (a: Record<string, unknown>) => unknown]>([
    ['not JSON', () => 'nope'],
    ['an unknown role', a => ({ ...a, role: 'delegate' })],
    ['a guardian approval without its salt', () => { const { salt: _salt, ...rest } = guardianApproval(GUARDIANS[0], DIGEST) as unknown as Record<string, unknown>; return rest; }],
    ['an owner approval carrying a salt', a => ({ ...a, salt: '01'.repeat(32) })],
    ['a committee approval without its upgrade signature', a => ({ ...a, role: 'committee', approvalKey: undefined, signature: undefined })],
    ['a short announcement', a => ({ ...a, signature: { announcement: 'ab', response: '00'.repeat(32) } })],
    ['an upgrade signature of the wrong length', a => ({ ...a, upgrade: { key: OWNERS[0].upgrade.publicKey, signature: 'ab' } })],
  ])('refuses %s as malformed', (_name, change) => {
    const changed = change(ownerApproval(OWNERS[0], DIGEST) as unknown as Record<string, unknown>);
    const text = typeof changed === 'string' ? changed : JSON.stringify(changed);
    expect(parseApprovalFile(text)).toEqual({ ok: false, refusals: ['APPROVAL_MALFORMED'] });
  });
});
