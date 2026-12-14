import { beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { entropyToMnemonic } from 'bip39';
import { deriveAccountXpubsFromMnemonic } from '@/shared/utils/softwareAccounts';
import { ready } from '@cardano-sdk/crypto';
import { ed25519 } from '@noble/curves/ed25519';
import { bech32 } from 'bech32';
import * as CSL from '@emurgo/cardano-serialization-lib-nodejs';
import { getAddress, getRewardAddress } from '@/chrome/serialization';
import { accountXpub, cardanoAccountPath } from '@/shared/utils/walletAccount';
import { inspectEnvelope, previewAccount, previewInventory, type PublicInventory } from './public-preview';

// Synthetic public points for format, duplicate, and address tests.
const raw = (n: number) =>
  Buffer.concat([Buffer.from(ed25519.Point.BASE.multiply(BigInt(n + 42)).toBytes()), Buffer.alloc(32, n + 1)]);
const encode = (bytes: Uint8Array, prefix = 'xpub') => bech32.encode(prefix, bech32.toWords(bytes), 150);
const typed = (n: number) => ({ kind: 'account-export' as const, value: encode(raw(n), 'acct_xvk') });
const bridge = (n: number) => ({ kind: 'eternl-2.3.5-bridge' as const, value: raw(n).toString('hex') });
const fixture = (indices = [7, 0], signType = 'mnemonic'): PublicInventory => {
  const accounts = indices.map((index, i) => ({
    id: 'a' + i,
    path: [1852, 1815, index],
    pub: encode(raw(index)),
    signType,
  }));
  return {
    networkId: 'preview',
    signType,
    accounts,
    details: structuredClone(accounts)
      .reverse()
      .map(account => ({
        account,
        settings: { id: account.id, networkId: 'preview' },
      })),
  };
};
beforeAll(async () => {
  await ready();
});

// SHA-256 of each canonical public xpub string from the Eternl 2.3.5.0
// function-level test. Use public, all-zero BIP-39 test entropy only.
// Never send funds to these vectors. No real wallet inputs.
describe('Eternl and Gero account derivation', () => {
  it('matches the Eternl 12-word vector at indices 0 and 7', async () => {
    const expected = [
      '3911dbad46c9b68d430ac4a9a79ec9d44b957f887aa5230db924d3966bec930d',
      '34c4f79b603df09b77aae5b344334ba541d6da22ad6e24e68978c2dde647d27a',
    ];
    const phrase = entropyToMnemonic('00'.repeat(16));
    const accounts = await deriveAccountXpubsFromMnemonic(phrase, [0, 7]);
    expect(accounts.map(a => a.accountIndex)).toEqual([0, 7]);
    expect(accounts.map(a => createHash('sha256').update(a.publicKey).digest('hex'))).toEqual(expected);
  });
  it('matches the Eternl 15-word vector at indices 0 and 7', async () => {
    const expected = [
      '97e609cdd639ca3cddf6d4c1aed170f358b97126f56853432513d18971ed33d0',
      '4fa64292f72835498170a921945577440864867057c98ea79e9cbd394af25a45',
    ];
    const phrase = entropyToMnemonic('00'.repeat(20));
    const accounts = await deriveAccountXpubsFromMnemonic(phrase, [0, 7]);
    expect(accounts.map(a => a.accountIndex)).toEqual([0, 7]);
    expect(accounts.map(a => createHash('sha256').update(a.publicKey).digest('hex'))).toEqual(expected);
  });
  it('matches the Eternl 24-word vector at indices 0 and 7', async () => {
    const expected = [
      'b9902ad115fe02eaae030773647dcfd3de61b51d354bbd8ea2b1489271a1e739',
      '76402a103cd3cfc7e5105dd9d0d72596148dd80165b2d2a2135c844792c18ae8',
    ];
    const phrase = entropyToMnemonic('00'.repeat(32));
    const accounts = await deriveAccountXpubsFromMnemonic(phrase, [0, 7]);
    expect(accounts.map(a => a.accountIndex)).toEqual([0, 7]);
    expect(accounts.map(a => createHash('sha256').update(a.publicKey).digest('hex'))).toEqual(expected);
  });
});

describe('Eternl format recognition', () => {
  it('reports only the packed length of a synthetic envelope with the observed size', () => {
    const text = 'ETERNL_V2:' + 'ab'.repeat(8328);
    expect(inspectEnvelope(text)).toEqual({ format: 'eternl-v2', packedBytes: 8328 });
  });
  it('does not guess from JSON, legacy hex, truncated data, or other versions', () => {
    const hex = 'ab'.repeat(64);
    for (const value of [
      '{}',
      hex,
      'ETERNL_V3:' + hex,
      'ETERNL_V2:' + 'a'.repeat(120),
      'ETERNL_V2:' + hex + 'a',
      'ETERNL_V2:' + hex + 'gg',
      'ETERNL_V2:' + hex + '\r\n',
    ]) {
      expect(inspectEnvelope(value)).toBeNull();
    }
  });
});

describe('Eternl public account compatibility', () => {
  it.each(['mainnet', 'preprod', 'preview'])('matches Gero and independent Cardano addresses on %s', network => {
    const candidate = previewAccount(typed(7), network);
    expect(candidate).toEqual(previewAccount(bridge(7), network));
    expect(candidate.index).toBeNull();
    expect(candidate.canSign).toBe(false);
    const hex = raw(7).toString('hex');
    const gero = accountXpub(hex.slice(0, 64), hex.slice(64), cardanoAccountPath(7));
    expect(candidate.publicKey).toBe(gero.publicKey);

    const id = network === 'mainnet' ? 1 : 0;
    const pub = CSL.Bip32PublicKey.from_bytes(raw(7));
    const credential = (role: number) => CSL.Credential.from_keyhash(pub.derive(role).derive(0).to_raw_key().hash());
    const receive = CSL.BaseAddress.new(id, credential(0), credential(2)).to_address().to_bech32();
    const reward = CSL.RewardAddress.new(id, credential(2)).to_address().to_bech32();
    const { publicKey, chain, network: destination } = candidate;
    expect(getAddress(publicKey, chain, destination, 0).toBech32()).toBe(receive);
    expect(getRewardAddress(publicKey, chain, destination).toBech32()).toBe(reward);
  });
  it('uses the exact network even when two networks share a testnet address prefix', () => {
    const existing = [previewAccount(typed(1), 'preprod')];
    expect(previewAccount(bridge(1), 'preprod', existing).duplicate).toBe(true);
    expect(previewAccount(bridge(1), 'preview', existing).duplicate).toBe(false);
    expect(() => previewAccount(typed(1), 'testnet')).toThrow('Unsupported network');
  });
  it('rejects shared keys, invalid lengths, low-order points and invalid checksums', () => {
    const valid = typed(2).value;
    const invalidChecksum = valid.slice(0, -1) + (valid.endsWith('q') ? 'p' : 'q');
    for (const value of [
      encode(raw(1), 'acct_shared_xvk'),
      encode(raw(1)),
      invalidChecksum,
      encode(raw(2).subarray(0, 32), 'acct_xvk'),
      encode(Buffer.alloc(64), 'acct_xvk'),
    ]) {
      expect(() => previewAccount({ ...typed(1), value }, 'preview')).toThrow('Invalid public account key');
    }
    for (const value of ['5840' + bridge(1).value, '00', 'x'.repeat(128)]) {
      expect(() => previewAccount({ ...bridge(1), value }, 'preview')).toThrow('Invalid public account key');
    }
  });
  it('preserves sparse indices and joins by id even with different list order', () => {
    const sample = fixture();
    const known = [previewAccount(typed(7), 'preview')];
    const preview = previewInventory(sample, 'preview', known);
    expect(preview.accounts.map(a => [a.index, a.duplicate, a.canSign])).toEqual([
      [7, true, false],
      [0, false, false],
    ]);
    expect(preview.needsAccountZero).toBe(false);
    expect(previewInventory(fixture([7]), 'preview').needsAccountZero).toBe(true);
  });
  it('ignores optional sections and excludes a CIP-1854 companion even in a software wallet', () => {
    const sample = fixture([0, 1]);
    sample.accounts[1].path = sample.details[0].account.path = [1854, 1815, 0];
    const decorated = {
      ...sample,
      extra: 'never-forward',
      details: sample.details.map(d => ({ ...d, notes: ['private-note'] })),
    };
    const result = previewInventory(decorated, 'preview');
    expect(result.accounts).toHaveLength(1);
    expect(result.skipped).toEqual(['multisig']);
    expect(JSON.stringify(result)).not.toMatch(/private-note|never-forward/);
  });
  it('keeps address-only and script records out of ordinary accounts', () => {
    const sample = fixture([0, 1], 'readonly');
    sample.accounts[0].pubIsAddress = sample.details[1].account.pubIsAddress = true;
    sample.accounts[1].paymentScript = {};
    const result = previewInventory(sample, 'preview');
    expect(result.skipped).toEqual(['address-only', 'script']);
    expect(result.accounts).toEqual([]);
    expect(previewInventory(fixture([0], 'readonly'), 'preview').accounts[0].index).toBeNull();
  });
  it('requires pairing for supported hardware and refuses unknown signer types', () => {
    for (const type of ['ledger', 'trezor', 'keystone']) {
      expect(previewInventory(fixture([0], type), 'preview').route).toBe('pair-device');
    }
    for (const type of ['multisig', 'virtual', 'cli', 'unknown', 'bitbox', 'onekey']) {
      expect(() => previewInventory(fixture([0], type), 'preview')).toThrow('Unsupported wallet type');
    }
  });
  it('rejects cross-network data and incomplete or contradictory account lists', () => {
    expect(() => previewInventory(fixture(), 'mainnet')).toThrow('Network mismatch');
    for (const change of [
      (s: PublicInventory) => {
        s.details.pop();
      },
      (s: PublicInventory) => {
        s.details[0].settings.networkId = 'preprod';
      },
      (s: PublicInventory) => {
        s.details[0].account.pub = encode(raw(5));
      },
      (s: PublicInventory) => {
        s.details[0].account.path[2] = 5;
      },
      (s: PublicInventory) => {
        s.details[0].account.id = 'a0';
      },
      (s: PublicInventory) => {
        s.accounts[0].path = s.details[1].account.path = [1852, 1815, 2 ** 31];
      },
      (s: PublicInventory) => {
        s.accounts[0].path = s.details[1].account.path = [1852, 0, 1];
      },
      (s: PublicInventory) => {
        s.accounts[0].path = s.details[1].account.path = [1852, 1815, 0];
      },
    ]) {
      const data = fixture();
      change(data);
      expect(() => previewInventory(data, 'preview')).toThrow();
    }
  });
});
