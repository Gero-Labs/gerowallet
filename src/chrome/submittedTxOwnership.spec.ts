import { describe, expect, it } from 'vitest';
import { Cardano } from '@cardano-sdk/core';
import { Ed25519PublicKey, ready, type Ed25519PublicKeyHex, type Ed25519SignatureHex } from '@cardano-sdk/crypto';
import { submittedTxConcernsWallet } from './submittedTxOwnership';

// Hashing needs libsodium loaded: without this, the file loads only when an earlier file in the same worker happened to load it.
await ready();

const PAY_KEY = 'a1'.repeat(32);
const STAKE_KEY = 'b2'.repeat(32);
const OTHER_KEY = 'c3'.repeat(32);
const hashOf = (key: string) => Ed25519PublicKey.fromHex(key as Ed25519PublicKeyHex).hash().hex();
const own = { payment: new Set([hashOf(PAY_KEY)]), stake: hashOf(STAKE_KEY) };

const credential = (type: Cardano.CredentialType, hash: string) => ({ type, hash: hash as Cardano.Credential['hash'] });
const enterprise = (keyHash: string) => Cardano.EnterpriseAddress.fromCredentials(
  Cardano.NetworkId.Testnet, credential(Cardano.CredentialType.KeyHash, keyHash),
).toAddress().toBech32() as Cardano.PaymentAddress;
// The vault's address: its payment script, its stake script.
const VAULT = Cardano.BaseAddress.fromCredentials(
  Cardano.NetworkId.Testnet,
  credential(Cardano.CredentialType.ScriptHash, 'e'.repeat(56)),
  credential(Cardano.CredentialType.ScriptHash, 'f'.repeat(56)),
).toAddress().toBech32() as Cardano.PaymentAddress;

function tx(signers: string[], outputs: Cardano.PaymentAddress[]): Cardano.Tx {
  return {
    id: Cardano.TransactionId('0'.repeat(64)),
    body: {
      inputs: [{ txId: Cardano.TransactionId('1'.repeat(64)), index: 0 }],
      outputs: outputs.map(address => ({ address, value: { coins: 2_000_000n } })),
      fee: 200_000n,
    },
    witness: { signatures: new Map(signers.map(key => [key as Ed25519PublicKeyHex, '00'.repeat(64) as Ed25519SignatureHex])) },
    isValid: true,
  } as Cardano.Tx;
}

describe('submittedTxConcernsWallet', () => {
  it('is the wallet’s when one of its payment keys witnessed it, whoever it pays', () => {
    expect(submittedTxConcernsWallet(tx([PAY_KEY], [VAULT]), own)).toBe(true);
  });

  it('is the wallet’s when its stake key witnessed it (a delegation or vote of the wallet)', () => {
    expect(submittedTxConcernsWallet(tx([OTHER_KEY, STAKE_KEY], [VAULT]), own)).toBe(true);
  });

  it('is the wallet’s when it pays one of the wallet’s addresses, signed by someone else (a vault paying it)', () => {
    expect(submittedTxConcernsWallet(tx([OTHER_KEY], [VAULT, enterprise(hashOf(PAY_KEY))]), own)).toBe(true);
  });

  it('is not the wallet’s when only another key signed it and it pays only the vault (a vault proposal)', () => {
    expect(submittedTxConcernsWallet(tx([OTHER_KEY], [VAULT]), own)).toBe(false);
  });

  it('skips a witness key that is not a key, and still finds the wallet’s', () => {
    expect(submittedTxConcernsWallet(tx(['zz', PAY_KEY], [VAULT]), own)).toBe(true);
    expect(submittedTxConcernsWallet(tx(['zz'], [VAULT]), own)).toBe(false);
  });
});
