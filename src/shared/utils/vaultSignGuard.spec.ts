// The vault guard on its own: which CIP-1854 keys the generic signers may use (rule 1), and what
// of a transaction touches a known vault (rule 2), matched by credential. The signers that run it
// are in vaultHardwareSigners.spec.ts and src/chrome/vaultSign.walletBg.spec.ts.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Cardano } from '@cardano-sdk/core';
import { Ed25519KeyHashHex, Hash28ByteBase16 } from '@cardano-sdk/crypto';
import { VAULT_SIGN_REFUSAL_MESSAGE } from '@/chrome/config';
import type { Keys } from '@/models/types';

const { knownVaults } = vi.hoisted(() => ({ knownVaults: vi.fn() }));
vi.mock('@/shared/utils/knownVaults', () => ({ knownVaultScriptHashes: knownVaults }));

import {
  assertGenericSigningPaths,
  assertMultisigPathsAllowed,
  assertNoVaultSignature,
  findVaultTouch,
  isGenericSigningPath,
  isVaultIndexZeroPath,
  isVaultSignRefusal,
  plannedSigningPaths,
} from './vaultSignGuard';

const H = 0x80000000;
// Synthetic hashes, never a real vault's or wallet's.
const VAULT_PAYMENT = 'a1'.repeat(28);
const VAULT_STAKE = 'a2'.repeat(28);
const WALLET_PAYMENT = '11'.repeat(28);
const WALLET_STAKE = '22'.repeat(28);
const OTHER_STAKE = '33'.repeat(28);

const key = (hash: string) => ({ type: Cardano.CredentialType.KeyHash, hash: Hash28ByteBase16(hash) });
const script = (hash: string) => ({ type: Cardano.CredentialType.ScriptHash, hash: Hash28ByteBase16(hash) });
const base = (payment: Cardano.Credential, stake: Cardano.Credential) =>
  Cardano.BaseAddress.fromCredentials(Cardano.NetworkId.Mainnet, payment, stake).toAddress().toBech32() as Cardano.PaymentAddress;
const reward = (stake: Cardano.Credential) =>
  Cardano.RewardAddress.fromCredentials(Cardano.NetworkId.Mainnet, stake).toAddress().toBech32() as Cardano.RewardAccount;

const WALLET_ADDRESS = base(key(WALLET_PAYMENT), key(WALLET_STAKE));
const VAULT_ADDRESS = base(script(VAULT_PAYMENT), script(VAULT_STAKE));
/** The vault's payment script under another stake part: the same vault, another address. */
const VAULT_PAYMENT_OTHER_STAKE = base(script(VAULT_PAYMENT), key(OTHER_STAKE));
const VAULT_ENTERPRISE = Cardano.EnterpriseAddress.fromCredentials(Cardano.NetworkId.Mainnet, script(VAULT_PAYMENT))
  .toAddress().toBech32() as Cardano.PaymentAddress;

const VAULTS = { payment: new Set([VAULT_PAYMENT]), stake: new Set([VAULT_STAKE]) };
const NO_VAULTS = { payment: new Set<string>(), stake: new Set<string>() };

const txIn = (byte: string) => ({ txId: Cardano.TransactionId(byte.repeat(32)), index: 0 });
const WALLET_IN = txIn('f1');
const VAULT_IN = txIn('b1');
const utxo = (input: Cardano.TxIn, address: Cardano.PaymentAddress): Cardano.Utxo =>
  [{ ...input, address }, { address, value: { coins: 5_000_000n } }];

const tx = (body: Partial<Cardano.TxBody>): Cardano.Tx => ({
  id: Cardano.TransactionId('00'.repeat(32)),
  body: { inputs: [WALLET_IN], outputs: [{ address: WALLET_ADDRESS, value: { coins: 2_000_000n } }], fee: 200_000n, ...body },
  witness: { signatures: new Map() },
});

describe('rule 1: the CIP-1854 keys the generic signers may use', () => {
  it.each([
    "m/1854'/1815'/0'/0/0",
    "m/1854'/1815'/7'/0/0",
    "1854'/1815'/0'/0/0",
    [1854 + H, 1815 + H, H, 0, 0],
    [1854 + H, 1815 + H, 3 + H, 0, 0],
  ])('the payment key 0 of an account: %j', (path) => {
    expect(isGenericSigningPath(path)).toBe(true);
  });

  it.each([
    ['payment key 1', "m/1854'/1815'/0'/0/1"],
    ['payment key 2', "m/1854'/1815'/0'/0/2"],
    ['stake key 0', "m/1854'/1815'/0'/2/0"],
    ['stake key 1', "m/1854'/1815'/0'/2/1"],
    ['payment key 1 as numbers', [1854 + H, 1815 + H, H, 0, 1]],
    ['stake key 0 as numbers', [1854 + H, 1815 + H, H, 2, 0]],
    ['another role', "m/1854'/1815'/0'/1/0"],
    ['a hardened role', "m/1854'/1815'/0'/0'/0"],
    ['a hardened index', "m/1854'/1815'/0'/0/0'"],
    ['an unhardened account', "m/1854'/1815'/0/0/0"],
    ['an unhardened purpose', 'm/1854/1815/0/0/0'],
    ['another coin type', "m/1854'/1'/0'/0/0"],
    ['an account key', "m/1854'/1815'/0'"],
    ['a path deeper than a key', "m/1854'/1815'/0'/0/0/0"],
    ['a malformed level', "m/1854'/1815'/x'/0/0"],
  ])('never any other: %s', (_, path) => {
    expect(isGenericSigningPath(path)).toBe(false);
  });

  it.each([
    "m/1852'/1815'/0'/0/1",
    "m/1852'/1815'/0'/2/0",
    "m/1855'/1815'/0'",
    "m/18540'/1815'/0'/0/1",
    [1852 + H, 1815 + H, H, 2, 0],
  ])('leaves every key outside CIP-1854 to the signers: %j', (path) => {
    expect(isGenericSigningPath(path)).toBe(true);
  });

  it('refuses a list with one such key, with the vault refusal, and skips keys with no path', () => {
    expect(() => assertGenericSigningPaths(["m/1852'/1815'/0'/0/0", undefined, '', "m/1854'/1815'/0'/0/0"])).not.toThrow();
    let error: unknown;
    try {
      assertGenericSigningPaths(["m/1852'/1815'/0'/0/0", "m/1854'/1815'/0'/0/1"]);
    } catch (e) {
      error = e;
    }
    expect(error).toEqual(new Error(VAULT_SIGN_REFUSAL_MESSAGE));
    expect(isVaultSignRefusal(error)).toBe(true);
    expect(isVaultSignRefusal(new Error('Device disconnected'))).toBe(false);
  });

  it('reads the keys the shared plan signs with: the input’s key, then each other witness', () => {
    const keys: Keys = {
      payment: [{ address: WALLET_ADDRESS, cred: WALLET_PAYMENT, path: "m/1852'/1815'/0'/0/0" }],
      change: [],
      stake: [{ address: reward(key(WALLET_STAKE)), cred: WALLET_STAKE, path: "m/1854'/1815'/0'/2/0" }],
      script: [], ccCold: [], ccHot: [], drep105: [], drep129: [],
    };
    const paths = plannedSigningPaths(
      tx({ requiredExtraSignatures: [Ed25519KeyHashHex(WALLET_STAKE)] }),
      keys,
      [utxo(WALLET_IN, WALLET_ADDRESS)],
    );

    expect(paths).toEqual(["m/1852'/1815'/0'/0/0", "m/1854'/1815'/0'/2/0"]);
  });
});

describe('rule 2: what touches a known vault, by credential', () => {
  it('a spent input at the vault’s payment script', () => {
    const spend = tx({ inputs: [VAULT_IN, WALLET_IN] });
    expect(findVaultTouch(spend, VAULTS, [utxo(VAULT_IN, VAULT_ADDRESS), utxo(WALLET_IN, WALLET_ADDRESS)]))
      .toEqual([`spends:${VAULT_IN.txId}#0`]);
  });

  it.each([
    ['another stake key', VAULT_PAYMENT_OTHER_STAKE],
    ['no stake part', VAULT_ENTERPRISE],
  ])('a spent input at the vault’s payment script under %s', (_, address) => {
    expect(findVaultTouch(tx({ inputs: [VAULT_IN] }), VAULTS, [utxo(VAULT_IN, address)])).toEqual([`spends:${VAULT_IN.txId}#0`]);
  });

  it('a withdrawal from the vault’s stake script', () => {
    const withdraw = tx({ withdrawals: [{ stakeAddress: reward(script(VAULT_STAKE)), quantity: 1_000_000n }] });
    expect(findVaultTouch(withdraw, VAULTS, [utxo(WALLET_IN, WALLET_ADDRESS)])).toEqual([`withdraws:${reward(script(VAULT_STAKE))}`]);
  });

  it.each([
    ['a stake registration', { __typename: Cardano.CertificateType.StakeRegistration, stakeCredential: script(VAULT_STAKE) }],
    ['a stake delegation', {
      __typename: Cardano.CertificateType.StakeDelegation,
      stakeCredential: script(VAULT_STAKE),
      poolId: Cardano.PoolId.fromKeyHash(Ed25519KeyHashHex('44'.repeat(28))),
    }],
    ['a vote delegation', { __typename: Cardano.CertificateType.VoteDelegation, stakeCredential: script(VAULT_STAKE), dRep: { __typename: 'AlwaysAbstain' } }],
    ['a DRep registration', {
      __typename: Cardano.CertificateType.RegisterDelegateRepresentative,
      dRepCredential: script(VAULT_STAKE),
      deposit: 500_000_000n,
      anchor: null,
    }],
  ])('a certificate under the vault’s stake script: %s', (_, certificate) => {
    const certify = tx({ certificates: [certificate as Cardano.Certificate] });
    expect(findVaultTouch(certify, VAULTS, [utxo(WALLET_IN, WALLET_ADDRESS)])).toEqual(['certificate:0']);
  });

  it('nothing in a payment to the vault: no input of the vault', () => {
    const pay = tx({ outputs: [{ address: VAULT_ADDRESS, value: { coins: 10_000_000n } }, { address: WALLET_ADDRESS, value: { coins: 2_000_000n } }] });
    expect(findVaultTouch(pay, VAULTS, [utxo(WALLET_IN, WALLET_ADDRESS)])).toEqual([]);
  });

  it('nothing for the wallet’s own withdrawal and stake certificate', () => {
    const own = tx({
      withdrawals: [{ stakeAddress: reward(key(WALLET_STAKE)), quantity: 1_000_000n }],
      certificates: [{ __typename: Cardano.CertificateType.StakeRegistration, stakeCredential: key(WALLET_STAKE) }],
    });
    expect(findVaultTouch(own, VAULTS, [utxo(WALLET_IN, WALLET_ADDRESS)])).toEqual([]);
  });

  it('nothing for another script, or with no vault known', () => {
    const other = 'cc'.repeat(28);
    const spend = tx({ inputs: [VAULT_IN], withdrawals: [{ stakeAddress: reward(script(other)), quantity: 1n }] });
    expect(findVaultTouch(spend, VAULTS, [utxo(VAULT_IN, base(script(other), script(other)))])).toEqual([]);
    expect(findVaultTouch(tx({ inputs: [VAULT_IN] }), NO_VAULTS, [utxo(VAULT_IN, VAULT_ADDRESS)])).toEqual([]);
  });

  it('matches hashes whatever their case', () => {
    const upper = { payment: new Set([VAULT_PAYMENT.toUpperCase()]), stake: new Set<string>() };
    expect(findVaultTouch(tx({ inputs: [VAULT_IN] }), upper, [utxo(VAULT_IN, VAULT_ADDRESS)])).toEqual([`spends:${VAULT_IN.txId}#0`]);
  });

  it('reads the stake set for withdrawals and certificates, never the payment set', () => {
    const paymentOnly = { payment: new Set([VAULT_STAKE]), stake: new Set<string>() };
    const withdraw = tx({ withdrawals: [{ stakeAddress: reward(script(VAULT_STAKE)), quantity: 1n }] });
    expect(findVaultTouch(withdraw, paymentOnly, [])).toEqual([]);
  });
});

describe('assertNoVaultSignature', () => {
  const keys: Keys = {
    payment: [{ address: WALLET_ADDRESS, cred: WALLET_PAYMENT, path: "m/1852'/1815'/0'/0/0" }],
    change: [],
    stake: [{ address: reward(key(WALLET_STAKE)), cred: WALLET_STAKE, path: "m/1852'/1815'/0'/2/0" }],
    script: [], ccCold: [], ccHot: [], drep105: [], drep129: [],
  };
  const utxos = [utxo(VAULT_IN, VAULT_ADDRESS), utxo(WALLET_IN, WALLET_ADDRESS)];

  beforeEach(() => {
    knownVaults.mockReset();
    knownVaults.mockResolvedValue(NO_VAULTS);
  });

  it('passes the vault spend while no vault is known', async () => {
    await expect(assertNoVaultSignature(tx({ inputs: [VAULT_IN, WALLET_IN] }), keys, utxos)).resolves.toBeUndefined();
  });

  it('refuses it once the provider knows the vault', async () => {
    knownVaults.mockResolvedValue(VAULTS);
    await expect(assertNoVaultSignature(tx({ inputs: [VAULT_IN, WALLET_IN] }), keys, utxos)).rejects.toThrow(VAULT_SIGN_REFUSAL_MESSAGE);
  });

  it('refuses when the provider cannot answer', async () => {
    knownVaults.mockRejectedValue(new Error('vault store unreadable'));
    await expect(assertNoVaultSignature(tx({}), keys, utxos)).rejects.toThrow('vault store unreadable');
  });

  it('refuses a vault key in the plan without asking the provider', async () => {
    const vaultKey: Keys = { ...keys, payment: [{ ...keys.payment[0], path: "m/1854'/1815'/0'/0/1" }] };
    await expect(assertNoVaultSignature(tx({}), vaultKey, utxos)).rejects.toThrow(VAULT_SIGN_REFUSAL_MESSAGE);
    expect(knownVaults).not.toHaveBeenCalled();
  });

  it('refuses a plan naming the 0/0 multisig key once a stored vault holds a wallet\'s index 0', async () => {
    const multisig00: Keys = { ...keys, payment: [{ ...keys.payment[0], path: "m/1854'/1815'/0'/0/0" }] };
    await expect(assertNoVaultSignature(tx({}), multisig00, [utxo(WALLET_IN, WALLET_ADDRESS)])).resolves.toBeUndefined();
    knownVaults.mockResolvedValue({ ...NO_VAULTS, ownIndexZero: true });
    await expect(assertNoVaultSignature(tx({}), multisig00, [utxo(WALLET_IN, WALLET_ADDRESS)])).rejects.toThrow(VAULT_SIGN_REFUSAL_MESSAGE);
    await expect(assertNoVaultSignature(tx({}), keys, [utxo(WALLET_IN, WALLET_ADDRESS)])).resolves.toBeUndefined();
  });
});

describe('rule 1 with a stored vault at index 0', () => {
  beforeEach(() => {
    knownVaults.mockReset();
    knownVaults.mockResolvedValue(NO_VAULTS);
  });

  it('names only the 0/0 multisig key of account 0\'', () => {
    expect(isVaultIndexZeroPath("m/1854'/1815'/0'/0/0")).toBe(true);
    expect(isVaultIndexZeroPath([1854 + H, 1815 + H, H, 0, 0])).toBe(true);
    for (const path of ["m/1854'/1815'/1'/0/0", "m/1852'/1815'/0'/0/0", "m/1854'/1815'/0'/0/1", [1854 + H, 1815 + H, H + 1, 0, 0]]) {
      expect(isVaultIndexZeroPath(path)).toBe(false);
    }
  });

  it('lets the multisig paths a device adds through while no stored vault holds index 0', async () => {
    await expect(assertMultisigPathsAllowed([[1854 + H, 1815 + H, H, 0, 0]])).resolves.toBeUndefined();
    knownVaults.mockResolvedValue({ ...NO_VAULTS, ownIndexZero: false });
    await expect(assertMultisigPathsAllowed(["m/1854'/1815'/0'/0/0"])).resolves.toBeUndefined();
  });

  it('refuses 0/0 of account 0\' once one does, and another account\'s 0/0 still passes', async () => {
    knownVaults.mockResolvedValue({ ...NO_VAULTS, ownIndexZero: true });
    await expect(assertMultisigPathsAllowed([[1854 + H, 1815 + H, H, 0, 0]])).rejects.toThrow(VAULT_SIGN_REFUSAL_MESSAGE);
    await expect(assertMultisigPathsAllowed(["m/1854'/1815'/1'/0/0"])).resolves.toBeUndefined();
  });

  it('refuses other vault keys without asking the provider, and refuses when it cannot answer', async () => {
    await expect(assertMultisigPathsAllowed(["m/1854'/1815'/0'/0/1"])).rejects.toThrow(VAULT_SIGN_REFUSAL_MESSAGE);
    expect(knownVaults).not.toHaveBeenCalled();
    knownVaults.mockRejectedValue(new Error('vault store unreadable'));
    await expect(assertMultisigPathsAllowed(["m/1854'/1815'/0'/0/0"])).rejects.toThrow('vault store unreadable');
  });
});

describe('rule 1: a text path is judged by the purpose a signer would derive from it', () => {
  it.each([
    ['an empty level after the root', "m//1854'/1815'/0'/2/0"],
    ['an empty level after the root, payment key 1', "m//1854'/1815'/0'/0/1"],
    ['a leading zero', "m/01854'/1815'/0'/2/0"],
    ['leading zeros, unhardened', 'm/0001854/1815/0/2/0'],
    ['an upper-case root', "M/1854'/1815'/0'/2/0"],
    ['no root and a leading slash', "/1854'/1815'/0'/2/0"],
    ['spaces around the purpose', "m/ 1854' /1815'/0'/2/0"],
    ['trailing characters parseInt drops', "m/1854x'/1815'/0'/2/0"],
    ['a doubled hardened mark', "m/1854''/1815'/0'/2/0"],
    ['a hexadecimal purpose', "m/0x73e'/1815'/0'/2/0"],
    ['a decimal point', "m/1854.0'/1815'/0'/2/0"],
    ['a plus sign', "m/+1854'/1815'/0'/2/0"],
  ])('refuses a vault key spelled with %s', (_, path) => {
    expect(isGenericSigningPath(path)).toBe(false);
    expect(() => assertGenericSigningPaths([path])).toThrow(VAULT_SIGN_REFUSAL_MESSAGE);
  });

  it('allows the 0/0 key only in its plain spelling', () => {
    expect(isGenericSigningPath("m/1854'/1815'/0'/0/0")).toBe(true);
    // Leading zeros change no level's number: still that key, for every parser.
    expect(isGenericSigningPath("m/01854'/1815'/0'/0/0")).toBe(true);
    for (const path of ["m//1854'/1815'/0'/0/0", "M/1854'/1815'/0'/0/0", "m/1854'/1815'/0'/0/0/", "m/1854x'/1815'/0'/0/0"]) {
      expect(isGenericSigningPath(path)).toBe(false);
    }
  });

  it.each([
    "m/1852'/1815'/0'/0/0",
    "m//1852'/1815'/0'/2/0",
    "M/1852'/1815'/0'/0/3",
    "m/18540'/1815'/0'/0/1",
    "m/185'/1815'/0'/0/1",
    "m/44'/1815'/0'/0/1854",
    "m/1852'/1854'/0'/0/1",
    'm',
    'not a path',
  ])('still leaves every other purpose to the signers: %j', (path) => {
    expect(isGenericSigningPath(path)).toBe(true);
  });

  it('names the 0/0 key of account 0\' in any spelling a signer derives it from', () => {
    for (const path of ["m//1854'/1815'/0'/0/0", "M/1854'/1815'/0'/0/0", "m/01854'/1815'/00'/0/0", "/1854'/1815'/0'/0/0"]) {
      expect(isVaultIndexZeroPath(path)).toBe(true);
    }
    for (const path of ["m//1854'/1815'/1'/0/0", "m//1852'/1815'/0'/0/0", "m//1854'/1815'/0'/0/1", 'm', '']) {
      expect(isVaultIndexZeroPath(path)).toBe(false);
    }
  });
});

describe('rule 2: governance votes and mints under a vault script', () => {
  const OTHER_SCRIPT = 'cc'.repeat(28);
  const actionId = { id: Cardano.TransactionId('d1'.repeat(32)), actionIndex: 0 };
  const votes = [{ actionId, votingProcedure: { vote: Cardano.Vote.yes, anchor: null } }];
  const vote = (voter: Cardano.Voter): Cardano.VotingProcedures[number] => ({ voter, votes });
  const dRepScript = (hash: string): Cardano.Voter => ({ __typename: Cardano.VoterType.dRepScriptHash, credential: script(hash) }) as Cardano.Voter;
  const dRepKey = (hash: string): Cardano.Voter => ({ __typename: Cardano.VoterType.dRepKeyHash, credential: key(hash) }) as Cardano.Voter;
  const committeeScript = (hash: string): Cardano.Voter => ({ __typename: Cardano.VoterType.ccHotScriptHash, credential: script(hash) }) as Cardano.Voter;
  const asset = (policy: string, name = '474f4c44') => Cardano.AssetId(`${policy}${name}`);
  const walletUtxos = [utxo(WALLET_IN, WALLET_ADDRESS)];

  it('a vote cast by the vault’s stake script as a DRep', () => {
    const voting = tx({ votingProcedures: [vote(dRepKey(WALLET_STAKE)), vote(dRepScript(VAULT_STAKE))] });
    expect(findVaultTouch(voting, VAULTS, walletUtxos)).toEqual(['votes:1']);
  });

  it('a vote cast by either vault script, as a DRep or a committee member, whatever the case of the hash', () => {
    expect(findVaultTouch(tx({ votingProcedures: [vote(dRepScript(VAULT_PAYMENT))] }), VAULTS, walletUtxos)).toEqual(['votes:0']);
    expect(findVaultTouch(tx({ votingProcedures: [vote(committeeScript(VAULT_STAKE))] }), VAULTS, walletUtxos)).toEqual(['votes:0']);
    const upper = { payment: new Set<string>(), stake: new Set([VAULT_STAKE.toUpperCase()]) };
    expect(findVaultTouch(tx({ votingProcedures: [vote(dRepScript(VAULT_STAKE))] }), upper, walletUtxos)).toEqual(['votes:0']);
  });

  it('nothing for a key voter with the same hash, another script, or the wallet’s own vote', () => {
    const voting = tx({ votingProcedures: [vote(dRepKey(VAULT_STAKE)), vote(dRepScript(OTHER_SCRIPT)), vote(dRepKey(WALLET_STAKE))] });
    expect(findVaultTouch(voting, VAULTS, walletUtxos)).toEqual([]);
  });

  it('a mint or a burn under a policy that is a vault script, each policy once', () => {
    const mint = new Map([[asset(VAULT_PAYMENT), 5n], [asset(VAULT_PAYMENT, '4e4654'), -1n], [asset(OTHER_SCRIPT), 1n], [asset(VAULT_STAKE), -3n]]);
    expect(findVaultTouch(tx({ mint }), VAULTS, walletUtxos)).toEqual([`mints:${VAULT_PAYMENT}`, `mints:${VAULT_STAKE}`]);
    // A policy with no asset name, and a mint that arrived as a plain object.
    expect(findVaultTouch(tx({ mint: new Map([[asset(VAULT_STAKE, ''), 1n]]) }), VAULTS, walletUtxos)).toEqual([`mints:${VAULT_STAKE}`]);
    const plain = { [asset(VAULT_PAYMENT)]: 1n } as unknown as Cardano.TokenMap;
    expect(findVaultTouch(tx({ mint: plain }), VAULTS, walletUtxos)).toEqual([`mints:${VAULT_PAYMENT}`]);
  });

  it('nothing for a mint under another policy, or for tokens of a vault-named policy merely paid out', () => {
    expect(findVaultTouch(tx({ mint: new Map([[asset(OTHER_SCRIPT), 1n]]) }), VAULTS, walletUtxos)).toEqual([]);
    const pay = tx({ outputs: [{ address: WALLET_ADDRESS, value: { coins: 2_000_000n, assets: new Map([[asset(VAULT_PAYMENT), 1n]]) } }] });
    expect(findVaultTouch(pay, VAULTS, walletUtxos)).toEqual([]);
  });

  it('with no vault known, votes and mints are not looked at at all', () => {
    const body = { votingProcedures: [vote(dRepScript(VAULT_STAKE))], mint: new Map([[asset(VAULT_PAYMENT), 1n]]) };
    expect(findVaultTouch(tx(body), NO_VAULTS, walletUtxos)).toEqual([]);
    // Fields of a shape the guard does not know cannot make it throw, with or without vaults.
    const odd = tx({ votingProcedures: 'votes' as never, mint: 7 as never });
    expect(findVaultTouch(odd, NO_VAULTS, walletUtxos)).toEqual([]);
    expect(findVaultTouch(odd, VAULTS, walletUtxos)).toEqual([]);
  });

  it('assertNoVaultSignature refuses both once the vault is known, and signs them before', async () => {
    const keys: Keys = {
      payment: [{ address: WALLET_ADDRESS, cred: WALLET_PAYMENT, path: "m/1852'/1815'/0'/0/0" }],
      change: [], stake: [], script: [], ccCold: [], ccHot: [], drep105: [], drep129: [],
    };
    const voting = tx({ votingProcedures: [vote(dRepScript(VAULT_STAKE))] });
    const minting = tx({ mint: new Map([[asset(VAULT_PAYMENT), 1n]]) });
    knownVaults.mockReset();
    knownVaults.mockResolvedValue(NO_VAULTS);
    await expect(assertNoVaultSignature(voting, keys, walletUtxos)).resolves.toBeUndefined();
    await expect(assertNoVaultSignature(minting, keys, walletUtxos)).resolves.toBeUndefined();
    knownVaults.mockResolvedValue(VAULTS);
    await expect(assertNoVaultSignature(voting, keys, walletUtxos)).rejects.toThrow(VAULT_SIGN_REFUSAL_MESSAGE);
    await expect(assertNoVaultSignature(minting, keys, walletUtxos)).rejects.toThrow(VAULT_SIGN_REFUSAL_MESSAGE);
    await expect(assertNoVaultSignature(tx({ mint: new Map([[asset(OTHER_SCRIPT), 1n]]) }), keys, walletUtxos)).resolves.toBeUndefined();
  });
});
