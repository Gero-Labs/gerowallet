import { describe, expect, it } from 'vitest';
import { Cardano } from '@cardano-sdk/core';
import {
  MAX_CLAIM_PAYMENT_LOVELACE,
  adaToLovelace,
  claimRefusal,
  parseCheck,
  parseClaim,
  parseDrop,
} from './dripdropzModel';

const MAINNET = Cardano.NetworkId.Mainnet;
// Enterprise and base mainnet addresses (CIP-19 test vectors).
const PAY = 'addr1vx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzers66hrl8';
const BASE = 'addr1qx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3n0d3vllmyqwsx5wktcd8cc3sq835lu7drv2xwl2wywfgse35a3x';
const TESTNET = 'addr_test1vz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzerspjrlsz';
const STAKE = 'stake1uyehkck0lajq8gr28t9uxnuvgcqrc6070x3k9r8048z8y5gh6ffgw';
const POLICY = 'a'.repeat(56);

function token(id: string, extra: Record<string, unknown> = {}) {
  return {
    token_id: id,
    token_policy: POLICY,
    token_asset_id: '7444524950',
    token_name: 'tDRIP',
    available_quantity: 1000,
    usd_value: '12.56',
    token_is_new: true,
    token_image: 'https://cdn.dripdropz.io/x.png',
    ...extra,
  };
}

function claimBody(extra: Record<string, unknown> = {}) {
  return {
    data: {
      claim_status: 'pending',
      claim_uuid: '9a1260ec-b32b-4e60-949f-79fabe44a5bc',
      payment_address: PAY,
      ada_payment_amount: 3,
      ada_return_amount: '1.43124',
      expires_at: 2_000_000_000,
      selected_tokens: [token('P7gL8EE6')],
      transaction_details: [],
      ...extra,
    },
  };
}

describe('dripdropzModel', () => {
  it('reads ADA amounts exactly, never through floating point', () => {
    expect(adaToLovelace(3)).toBe(3_000_000n);
    expect(adaToLovelace('1.43124')).toBe(1_431_240n);
    expect(adaToLovelace(0.1)).toBe(100_000n);
    for (const bad of [-1, '1e3', '1.1234567', 'abc', null, NaN, Infinity, '']) {
      expect(adaToLovelace(bad)).toBeNull();
    }
  });

  it('keeps a drop only when every field it is claimed and shown by parses', () => {
    expect(parseDrop(token('P7gL8EE6'))).toMatchObject({
      id: 'P7gL8EE6', unit: `${POLICY}7444524950`, name: 'tDRIP', quantity: '1000', usdValue: '12.56', isNew: true,
    });
    expect(parseDrop(token('bad id'))).toBeNull();
    expect(parseDrop(token('ok', { token_policy: 'zz' }))).toBeNull();
    expect(parseDrop(token('ok', { available_quantity: -5 }))).toBeNull();
    // A display name loses control and direction characters; an http image is dropped.
    expect(parseDrop(token('ok', { token_name: 'A‮B\u0007', token_image: 'http://x.io/a.png' })))
      .toMatchObject({ name: 'AB', image: null });
  });

  it('accepts a claim that pays a mainnet payment address a bounded amount', () => {
    const claim = parseClaim(claimBody(), MAINNET);
    expect(claim).toMatchObject({
      uuid: '9a1260ec-b32b-4e60-949f-79fabe44a5bc', status: 'pending', paymentAddress: PAY,
      paymentLovelace: 3_000_000n, returnLovelace: 1_431_240n,
    });
    expect(parseClaim(claimBody({ payment_address: BASE }), MAINNET)?.paymentAddress).toBe(BASE);
  });

  it('refuses a claim the wallet could not pay safely', () => {
    const bad: Record<string, unknown>[] = [
      { payment_address: TESTNET },
      { payment_address: STAKE },
      { payment_address: 'not an address' },
      { ada_payment_amount: Number(MAX_CLAIM_PAYMENT_LOVELACE / 1_000_000n) + 1 },
      { ada_payment_amount: 0 },
      { ada_return_amount: 4 },
      { claim_status: 'paid' },
      { claim_uuid: '../x' },
      { expires_at: 'soon' },
      { selected_tokens: [] },
    ];
    for (const extra of bad) {
      expect(parseClaim(claimBody(extra), MAINNET), JSON.stringify(extra)).toBeNull();
    }
    expect(parseClaim({}, MAINNET)).toBeNull();
  });

  it('refuses to pay a claim naming tokens the user did not choose, or out of time', () => {
    const claim = parseClaim(claimBody(), MAINNET)!;
    expect(claimRefusal(claim, ['P7gL8EE6'], 1_000)).toBeNull();
    expect(claimRefusal(claim, ['other'], 1_000)).toBe('TOKENS');
    expect(claimRefusal(claim, ['P7gL8EE6'], 2_000_000_000 - 30)).toBe('EXPIRED');
    expect(claimRefusal({ ...claim, status: 'processing' }, ['P7gL8EE6'], 1_000)).toBe('STATUS');
  });

  it('reads a check, and an open claim from a 202', () => {
    const body = {
      data: {
        available_tokens: [token('a1'), token('a1'), token('bad id'), token('b2')],
        daily_usd_value_limit: 100,
        daily_usd_withdrawn: '37',
        must_register: false,
        must_kyc: true,
        legal: {
          terms_and_conditions: 'https://dripdropz.io/downloads/terms.pdf',
          privacy_policy: 'https://evil.example/privacy',
        },
      },
    };
    const checked = parseCheck(body, 200, MAINNET);
    expect(checked.drops.map((d) => d.id)).toEqual(['a1', 'b2']);
    expect(checked.dropped).toBe(2);
    expect(checked).toMatchObject({
      dailyLimitUsd: '100', dailyWithdrawnUsd: '37', needsAccount: true, openClaim: null,
      termsUrl: 'https://dripdropz.io/downloads/terms.pdf', privacyUrl: null,
    });

    for (const bad of ['javascript:alert(1)', 'http://dripdropz.io/t.pdf', 'https://dripdropz.io.evil.example/t',
      'https://user:pw@dripdropz.io/t', 'data:text/html,<script>alert(1)</script>']) {
      const legal = { data: { available_tokens: [], legal: { terms_and_conditions: bad, privacy_policy: bad } } };
      expect(parseCheck(legal, 200, MAINNET), bad).toMatchObject({ termsUrl: null, privacyUrl: null });
    }
    expect(parseCheck({ data: { legal: { privacy_policy: 'https://www.dripdropz.io/p.pdf' } } }, 200, MAINNET).privacyUrl)
      .toBe('https://www.dripdropz.io/p.pdf');

    const open = parseCheck(claimBody(), 202, MAINNET);
    expect(open.openClaim?.uuid).toBe('9a1260ec-b32b-4e60-949f-79fabe44a5bc');
    expect(open.drops).toEqual([]);
  });
});
