import { describe, it, expect } from 'vitest';
import { Cardano } from '@cardano-sdk/core';
import { Hash28ByteBase16 } from '@cardano-sdk/crypto';
import { toStakeAddress, hasScriptPaymentCredential, classifyUtxoAddress } from './serialization';

// Both addresses are from mainnet tx
// daf2524d4a30e201e6c678f10f43d8934e0e0709550e6ce3e64e7bafcd2a8dce, where a
// 104 ADA send to a Strike script address was accounted as an incoming payment
// because the script carries the sender's OWN stake credential.
const OWN_BASE_ADDRESS =
  'addr1q8xf2scs38ttgmhmgpuxv73fcckwa65r56rptlhv3akdyty0wdhwf8eevhfg8cxc6r70ncprncasd2x87x7q9ezxe95q37pkan';
const SCRIPT_ADDRESS_WITH_OWN_STAKE =
  'addr1z8p79rpkcdz8x9d6tft0x0dx5mwuzac2sa4gm8cvkw5hcny0wdhwf8eevhfg8cxc6r70ncprncasd2x87x7q9ezxe95qz8xxe9';
const MAINNET = Cardano.NetworkId.Mainnet;

describe('hasScriptPaymentCredential', () => {
  it('reports false for a base address whose payment credential is a key hash', () => {
    expect(hasScriptPaymentCredential(OWN_BASE_ADDRESS)).toBe(false);
  });

  it('reports true for a base address whose payment credential is a script hash', () => {
    expect(hasScriptPaymentCredential(SCRIPT_ADDRESS_WITH_OWN_STAKE)).toBe(true);
  });

  it('reports false for an unparseable or empty address rather than throwing', () => {
    expect(hasScriptPaymentCredential('')).toBe(false);
    expect(hasScriptPaymentCredential('not-an-address')).toBe(false);
  });

  it('is the only thing separating the two: their stake addresses are identical', () => {
    // This is why stake-credential matching alone cannot decide ownership.
    expect(toStakeAddress(SCRIPT_ADDRESS_WITH_OWN_STAKE, MAINNET))
      .toBe(toStakeAddress(OWN_BASE_ADDRESS, MAINNET));
  });
});

describe('classifyUtxoAddress - dApp staking partition', () => {
  const NETWORK_ID = Cardano.NetworkId.Testnet;
  const SCRIPT = 'aa'.repeat(28);
  const OWN_PAYMENT = '00'.repeat(27) + '01';
  const OWN_STAKE = '00'.repeat(27) + '02';
  const OTHER_STAKE = '00'.repeat(27) + 'fe';
  const ownPayment = new Set([OWN_PAYMENT]);
  const dappScripts = new Set([SCRIPT]);
  const dappOwners = new Set([OWN_STAKE]);
  const none = new Set<string>();

  const base = (
    payment: string, paymentType: Cardano.CredentialType,
    stake: string, stakeType: Cardano.CredentialType,
  ) =>
    Cardano.BaseAddress.fromCredentials(
      NETWORK_ID,
      { hash: Hash28ByteBase16(payment), type: paymentType },
      { hash: Hash28ByteBase16(stake), type: stakeType },
    ).toAddress().toBech32();
  const K = Cardano.CredentialType.KeyHash;
  const S = Cardano.CredentialType.ScriptHash;

  const classify = (address: string, scripts = dappScripts) =>
    classifyUtxoAddress(address, ownPayment, none, none, none, none, scripts, dappOwners);

  it('is dapp-staked for the staking script under the wallet stake key', () => {
    expect(classify(base(SCRIPT, S, OWN_STAKE, K))).toBe('dapp-staked');
  });

  it('is dapp-staked-other under another stake key', () => {
    expect(classify(base(SCRIPT, S, OTHER_STAKE, K))).toBe('dapp-staked-other');
  });

  it('is dapp-staked-other when the wallet payment key sits in the stake slot', () => {
    expect(classify(base(SCRIPT, S, OWN_PAYMENT, K))).toBe('dapp-staked-other');
  });

  it('keeps an ordinary own address spendable', () => {
    expect(classify(base(OWN_PAYMENT, K, OWN_STAKE, K))).toBe('spendable');
  });

  it('is foreign for an unparseable address once only the dApp set is non-empty', () => {
    expect(classify('not-an-address')).toBe('foreign');
  });

  it('changes nothing with both dApp sets empty', () => {
    const noDapp = (address: string) => classifyUtxoAddress(address, ownPayment, none, none);
    expect(noDapp(base(SCRIPT, S, OWN_STAKE, K))).toBe('foreign');
    expect(noDapp(base(OWN_PAYMENT, K, OWN_STAKE, K))).toBe('spendable');
    expect(noDapp('not-an-address')).toBe('spendable');
  });
});
