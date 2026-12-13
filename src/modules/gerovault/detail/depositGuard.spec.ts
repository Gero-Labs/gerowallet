// The deposit guard of the wallet's own Send: a destination is refused only when it is one of the
// logged wallet's stored vaults, on the wallet's network, while that vault's funding gate is closed.
import { beforeAll, describe, expect, it } from 'vitest';
import { Cardano } from '@cardano-sdk/core';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import { anyScriptAddress, depositGuard, firstBlockedDeposit, paymentScriptHashOf } from './depositGuard';
import { vaultFixture, withManifest, type VaultFixture } from './__fixtures__/vaultFixtures';

let f: VaultFixture;
/** The vault's payment script with no stake part, and with someone else's stake key. */
let enterprise: string;
let foreignStake: string;
/** A key address on preprod: never a vault's. */
let keyAddress: string;
/** Another script, on the same network: not this wallet's vault. */
let otherScript: string;

const hash28 = (byte: string) => byte.repeat(28) as unknown as Cardano.Credential['hash'];

beforeAll(async () => {
  f = await vaultFixture();
  const payment = { type: Cardano.CredentialType.ScriptHash, hash: f.vault.payment.hash as unknown as Cardano.Credential['hash'] };
  enterprise = Cardano.EnterpriseAddress.fromCredentials(Cardano.NetworkId.Testnet, payment).toAddress().toBech32();
  foreignStake = Cardano.BaseAddress.fromCredentials(Cardano.NetworkId.Testnet, payment, {
    type: Cardano.CredentialType.KeyHash, hash: hash28('ab'),
  }).toAddress().toBech32();
  keyAddress = Cardano.EnterpriseAddress.fromCredentials(Cardano.NetworkId.Testnet, {
    type: Cardano.CredentialType.KeyHash, hash: hash28('cd'),
  }).toAddress().toBech32();
  otherScript = Cardano.EnterpriseAddress.fromCredentials(Cardano.NetworkId.Testnet, {
    type: Cardano.CredentialType.ScriptHash, hash: hash28('ef'),
  }).toAddress().toBech32();
});

const accepted = (): VaultRecord => withManifest(f.record, f.manifest);

describe('paymentScriptHashOf', () => {
  it('reads the payment script hash of a vault address, whatever its stake part', () => {
    expect(paymentScriptHashOf(f.address)).toBe(f.vault.payment.hash);
    expect(paymentScriptHashOf(enterprise)).toBe(f.vault.payment.hash);
    expect(paymentScriptHashOf(foreignStake)).toBe(f.vault.payment.hash);
    expect(paymentScriptHashOf(`  ${f.address}\n`)).toBe(f.vault.payment.hash);
  });

  it('answers nothing for a key address, an empty or an unreadable one', () => {
    expect(paymentScriptHashOf(keyAddress)).toBeUndefined();
    expect(paymentScriptHashOf('')).toBeUndefined();
    expect(paymentScriptHashOf(undefined)).toBeUndefined();
    expect(paymentScriptHashOf('$handle')).toBeUndefined();
    expect(anyScriptAddress([keyAddress, '', null])).toBe(false);
    expect(anyScriptAddress([keyAddress, otherScript])).toBe(true);
  });
});

describe('depositGuard', () => {
  it('blocks the vault address with its own stake part while unverified, and its script with none or another always', async () => {
    expect(await depositGuard(f.address, [accepted()], 'preprod')).toEqual({
      blocked: true, vaultId: f.id, vaultName: 'Treasury', reason: 'NOT_VERIFIED',
    });
    for (const address of [enterprise, foreignStake]) {
      expect(await depositGuard(address, [accepted()], 'preprod')).toEqual({
        blocked: true, vaultId: f.id, vaultName: 'Treasury', reason: 'OTHER_ADDRESS',
      });
    }
  });

  it('never sends to the vault’s script under another stake part, verified or not: no vault screen reads it there', async () => {
    for (const address of [enterprise, foreignStake]) {
      expect(await depositGuard(address, [accepted()], 'preprod', async () => true)).toMatchObject({ blocked: true, reason: 'OTHER_ADDRESS' });
    }
    expect(await depositGuard(f.address, [accepted()], 'preprod', async () => true)).toEqual({ blocked: false });
  });

  it('names each reason the funding gate gives', async () => {
    expect(await depositGuard(f.address, [{ ...f.record, status: 'candidate' }], 'preprod')).toMatchObject({ blocked: true, reason: 'CANDIDATE' });
    expect(await depositGuard(f.address, [f.record], 'preprod')).toMatchObject({ blocked: true, reason: 'NO_MANIFEST' });
    expect(await depositGuard(f.address, [accepted()], 'preprod')).toMatchObject({ blocked: true, reason: 'NOT_VERIFIED' });
    // A verifier that fails counts as not verified.
    expect(await depositGuard(f.address, [accepted()], 'preprod', async () => { throw new Error('boom'); }))
      .toMatchObject({ blocked: true, reason: 'NOT_VERIFIED' });
  });

  it('lets the deposit through once the funding gate opens', async () => {
    expect(await depositGuard(f.address, [accepted()], 'preprod', async () => true)).toEqual({ blocked: false });
  });

  it('gives no name for an unnamed vault', async () => {
    const { name: _name, ...unnamed } = accepted();
    expect(await depositGuard(f.address, [unnamed as VaultRecord], 'preprod')).toMatchObject({ blocked: true, vaultName: undefined });
  });

  it('never blocks an address that is not one of the stored vaults', async () => {
    expect(await depositGuard(keyAddress, [accepted()], 'preprod')).toEqual({ blocked: false });
    expect(await depositGuard(otherScript, [accepted()], 'preprod')).toEqual({ blocked: false });
    expect(await depositGuard(f.address, [], 'preprod')).toEqual({ blocked: false });
    expect(await depositGuard('not an address', [accepted()], 'preprod')).toEqual({ blocked: false });
  });

  it('never matches a vault on another network than the wallet\'s', async () => {
    expect(await depositGuard(f.address, [accepted()], 'preview')).toEqual({ blocked: false });
    expect(await depositGuard(f.address, [accepted()], 'mainnet')).toEqual({ blocked: false });
    expect(await depositGuard(f.address, [accepted()], undefined)).toEqual({ blocked: false });
    expect(await depositGuard(f.address, [{ ...accepted(), network: 'preview' }], 'preprod')).toEqual({ blocked: false });
  });

  it('blocks when any stored vault behind that script is closed', async () => {
    const open = { ...accepted(), vaultId: 'f'.repeat(64) };
    const closed = { ...f.record, status: 'candidate' as const };
    const verifier = async (record: VaultRecord) => record.vaultId === open.vaultId;
    expect(await depositGuard(f.address, [open, closed], 'preprod', verifier)).toMatchObject({ blocked: true, vaultId: f.id, reason: 'CANDIDATE' });
  });
});

describe('firstBlockedDeposit', () => {
  it('answers the first blocked destination in order, or not blocked', async () => {
    expect(await firstBlockedDeposit([keyAddress, enterprise], [accepted()], 'preprod')).toMatchObject({ blocked: true, vaultId: f.id });
    expect(await firstBlockedDeposit([keyAddress, otherScript], [accepted()], 'preprod')).toEqual({ blocked: false });
    expect(await firstBlockedDeposit([], [accepted()], 'preprod')).toEqual({ blocked: false });
  });
});
