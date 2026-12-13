// @vitest-environment node
// Addresses a person types, pastes or scans: an all-upper-case bech32m address is lowercased, a
// mixed-case one is refused (BIP-350). Files keep the strict reader, which takes lower case only.
import { describe, expect, it } from 'vitest';
import { normalizeUserAddressInput, userAddressBytes } from './address';
import { parseRequestFile } from './parse';
import { address } from './__fixtures__/vault';

const LOWER = address(0x33);
const UPPER = LOWER.toUpperCase();
/** The first letter of the data part in upper case, the rest as it was. */
const MIXED = LOWER.replace(/1([a-z])/, (_, c: string) => `1${c.toUpperCase()}`);

describe('normalizeUserAddressInput', () => {
  it('keeps a lower-case address as it is', () => {
    expect(normalizeUserAddressInput(LOWER, 'preprod')).toEqual({ ok: true, address: LOWER });
  });

  it('lowercases an address written all in upper case, as a QR code carries it', () => {
    expect(UPPER).not.toBe(LOWER);
    expect(normalizeUserAddressInput(UPPER, 'preprod')).toEqual({ ok: true, address: LOWER });
  });

  it('drops white space around a pasted address', () => {
    expect(normalizeUserAddressInput(`  ${LOWER}\n`, 'preprod')).toEqual({ ok: true, address: LOWER });
    expect(normalizeUserAddressInput(`\t${UPPER} `, 'preprod')).toEqual({ ok: true, address: LOWER });
  });

  it('refuses mixed case, whichever part is mixed', () => {
    expect(MIXED).not.toBe(LOWER);
    expect(MIXED.toLowerCase()).toBe(LOWER);
    expect(normalizeUserAddressInput(MIXED, 'preprod')).toEqual({ ok: false, reason: 'MIXED_CASE' });
    expect(normalizeUserAddressInput(`MN_ADDR_PREPROD${LOWER.slice('mn_addr_preprod'.length)}`, 'preprod')).toEqual({ ok: false, reason: 'MIXED_CASE' });
    expect(normalizeUserAddressInput(`${UPPER.slice(0, -1)}${LOWER.slice(-1)}`, 'preprod')).toEqual({ ok: false, reason: 'MIXED_CASE' });
  });

  it('refuses what is no user address of the network, in either case', () => {
    expect(normalizeUserAddressInput(address(0x33, 'mainnet'), 'preprod')).toEqual({ ok: false, reason: 'INVALID' });
    expect(normalizeUserAddressInput(address(0x33, 'mainnet').toUpperCase(), 'preprod')).toEqual({ ok: false, reason: 'INVALID' });
    expect(normalizeUserAddressInput(`${LOWER.slice(0, -1)}${LOWER.endsWith('q') ? 'p' : 'q'}`, 'preprod')).toEqual({ ok: false, reason: 'INVALID' });
    expect(normalizeUserAddressInput('mn_shield-addr_preprod1qqqq', 'preprod')).toEqual({ ok: false, reason: 'INVALID' });
    expect(normalizeUserAddressInput('x'.repeat(200), 'preprod')).toEqual({ ok: false, reason: 'INVALID' });
    expect(normalizeUserAddressInput(42, 'preprod')).toEqual({ ok: false, reason: 'INVALID' });
    expect(normalizeUserAddressInput(undefined, 'preprod')).toEqual({ ok: false, reason: 'INVALID' });
  });

  it('refuses nothing typed', () => {
    expect(normalizeUserAddressInput('', 'preprod')).toEqual({ ok: false, reason: 'EMPTY' });
    expect(normalizeUserAddressInput(' \n ', 'preprod')).toEqual({ ok: false, reason: 'EMPTY' });
  });

  it('gives an address the strict reader takes', () => {
    const result = normalizeUserAddressInput(UPPER, 'preprod');
    expect(result.ok === true && userAddressBytes(result.address, 'preprod')).toEqual(new Uint8Array(32).fill(0x33));
  });
});

describe('files stay strict', () => {
  it('the strict reader refuses upper and mixed case', () => {
    expect(userAddressBytes(LOWER, 'preprod')).toEqual(new Uint8Array(32).fill(0x33));
    expect(userAddressBytes(UPPER, 'preprod')).toBeUndefined();
    expect(userAddressBytes(MIXED, 'preprod')).toBeUndefined();
    expect(userAddressBytes(` ${LOWER}`, 'preprod')).toBeUndefined();
  });

  it('a request file is read as written: nothing lowercases its recipient', () => {
    const file = {
      type: 'gero-vault/v1|midnight-request', version: 1, network: 'preprod', contract: '22'.repeat(32), build: 'gvmn-test-0000000000000000',
      kind: 'payout', signers: 'owners', nonce: '7', expiry: 1, body: { recipient: UPPER, amount: '1' }, digest: '00'.repeat(32), createdAt: 1,
    };
    const parsed = parseRequestFile(JSON.stringify(file));
    expect(parsed.ok === true && parsed.file.kind === 'payout' && parsed.file.body.recipient).toBe(UPPER);
  });
});
