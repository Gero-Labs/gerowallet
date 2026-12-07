// The release gate of vaults (Stage 0): mainnet opens to NEW value only while the flag service
// says `isVaultsMainnetEnabled` is true; off, missing or not loaded is closed. It holds back
// creating, joining, importing a never-used vault and the wallet's own Send into a vault. It never
// holds back the way out: spending, signing, closing out, migrating and a backup claim read no flag.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import { Cardano } from '@cardano-sdk/core';
import { Hash28ByteBase16 } from '@cardano-sdk/crypto';
import { Blockchain, Network, WalletType } from '@/models/types';
import { VAULT_NETWORKS, isVaultNetwork, isVaultNetworkOpen, openVaultNetworks, type VaultRecord, type VaultReleaseFlags, type VaultStore } from '@/modules/gerovault/contracts';
import { createEligibility, vaultKeyEligibility } from '@/modules/gerovault/create/eligibility';
import { UNAVAILABLE_KEYS } from '@/modules/gerovault/create/messages';
import { depositGuard } from '@/modules/gerovault/detail/depositGuard';
import { neverUsedOnChain } from '@/modules/gerovault/recovery/useRecoveryImport';

const mocks = vi.hoisted(() => ({ mainnet: undefined as unknown, flagReads: 0 }));
// GV-105: Ledger as a reviewed vault-key type (`vaultHardware.ts`).
const hardware = vi.hoisted(() => ({ allowed: ['Ledger'] as string[] }));
vi.mock('@/modules/gerovault/vaultHardware', async importOriginal => {
  const actual = await importOriginal<typeof import('@/modules/gerovault/vaultHardware')>();
  return { ...actual, isVaultKeyHardware: (type: string | null | undefined) => actual.isVaultKeyHardware(type, hardware.allowed) };
});
vi.mock('@/stores/featureFlagsStore', () => ({
  featureFlagsStore: {
    isVaultsMainnetEnabled: () => { mocks.flagReads++; return mocks.mainnet === true; },
    isVaultsEnabled: () => true,
    // The device flags (vaultHardware.ts) are their own gate, tested in vaultHardwareGate.spec.ts: open here.
    vaultHardwareFlags: () => ({ isVaultsLedgerEnabled: true, isVaultsTrezorEnabled: true, isVaultsKeystoneEnabled: true }),
  },
}));
vi.mock('@/stores/walletStore', async () => ({ walletStore: (await import('vue')).reactive({ loggedWallet: null as unknown }) }));
vi.mock('@/stores/networkStore', async () => ({ networkStore: (await import('vue')).reactive({ tip: null, epochParams: null }), isBitcoinTip: () => false }));
vi.mock('@/modules/gerovault/spend/chainReader', () => ({ useVaultChainReaderFactory: () => (network: string) => ({ network }) }));
vi.mock('@/modules/gerovault/spend/vaultSpendContext', async importOriginal => ({
  ...(await importOriginal<typeof import('@/modules/gerovault/spend/vaultSpendContext')>()),
  spendContextOf: async (record: VaultRecord) => ({ vaultId: record.vaultId }),
}));

import { walletStore } from '@/stores/walletStore';
import { vaultNetworkOpenNow, vaultReleaseFlags } from './releaseGate';
import { useVaultSpend } from '@/modules/gerovault/spend/useVaultSpend';

/** The flag as the service may hand it over: on, off, and the ways of not knowing. */
const FLAG_STATES: readonly [string, VaultReleaseFlags | null | undefined][] = [
  ['on', { isVaultsMainnetEnabled: true }],
  ['off', { isVaultsMainnetEnabled: false }],
  ['missing', {}],
  ['not loaded (undefined)', { isVaultsMainnetEnabled: undefined }],
  ['not loaded (null)', { isVaultsMainnetEnabled: null }],
  ['no flags at all', undefined],
  ['a string, not a boolean', { isVaultsMainnetEnabled: 'true' as unknown as boolean }],
];

const wallet = (network: string, overrides: Record<string, unknown> = {}) => ({
  id: 7, chain: Blockchain.CARDANO, network, type: WalletType.Normal, accountIndex: 0, ...overrides,
}) as never;
const gateOf = (flags: VaultReleaseFlags | null | undefined) => (network: unknown) => isVaultNetworkOpen(network, flags);

describe('the network gate', () => {
  it.each(FLAG_STATES)('with the mainnet flag %s', (name, flags) => {
    const open = name === 'on';
    expect(openVaultNetworks(flags)).toEqual(open ? ['preprod', 'mainnet'] : ['preprod']);
    expect(isVaultNetworkOpen('mainnet', flags)).toBe(open);
    expect(isVaultNetworkOpen('preprod', flags)).toBe(true);
    expect(isVaultNetworkOpen('preview', flags)).toBe(false);
    expect(isVaultNetworkOpen('Mainnet', flags)).toBe(false);
    expect(isVaultNetworkOpen(undefined, flags)).toBe(false);
  });

  it('has vaults on preprod and mainnet in this build, flags aside, and never on preview', () => {
    expect([...VAULT_NETWORKS].sort()).toEqual(['mainnet', 'preprod']);
    expect(isVaultNetwork('mainnet')).toBe(true);
    expect(isVaultNetwork('preprod')).toBe(true);
    expect(isVaultNetwork('preview')).toBe(false);
    expect(isVaultNetwork(null)).toBe(false);
  });

  it('reads the flag store at each call, closed until it says true', () => {
    mocks.mainnet = undefined;
    expect(vaultReleaseFlags()).toEqual({ isVaultsMainnetEnabled: false });
    expect(vaultNetworkOpenNow('mainnet')).toBe(false);
    expect(vaultNetworkOpenNow('preprod')).toBe(true);
    mocks.mainnet = true;
    expect(vaultNetworkOpenNow('mainnet')).toBe(true);
    expect(vaultNetworkOpenNow('preview')).toBe(false);
    mocks.mainnet = false;
    expect(vaultNetworkOpenNow('mainnet')).toBe(false);
  });
});

describe('creating a vault, and joining one by invitation (both read createEligibility)', () => {
  it.each(FLAG_STATES)('with the mainnet flag %s', (name, flags) => {
    const mainnet = createEligibility(wallet(Network.MAINNET), gateOf(flags));
    if (name === 'on') expect(mainnet).toEqual({ ok: true, walletId: 7, network: 'mainnet', keySource: 'password' });
    else expect(mainnet).toEqual({ ok: false, reason: 'NETWORK_NOT_OPEN' });
    expect(createEligibility(wallet(Network.PREPROD), gateOf(flags))).toMatchObject({ ok: true, network: 'preprod' });
    expect(createEligibility(wallet(Network.PREVIEW), gateOf(flags))).toEqual({ ok: false, reason: 'NETWORK_CLOSED' });
  });

  it('tells a network that is not open yet from one with no vaults at all, each with its own text', () => {
    // Mainnet behind the staged release: nothing about another network. Preview: no vaults in this build.
    expect(createEligibility(wallet(Network.MAINNET), () => false)).toEqual({ ok: false, reason: 'NETWORK_NOT_OPEN' });
    expect(createEligibility(wallet(Network.PREVIEW), () => true)).toEqual({ ok: false, reason: 'NETWORK_CLOSED' });
    expect(UNAVAILABLE_KEYS.NETWORK_NOT_OPEN).toBe('gerovault.create.unavailable.staged');
    expect(UNAVAILABLE_KEYS.NETWORK_CLOSED).toBe('gerovault.create.unavailable.network');
  });

  it('reads the pages\' own gate when none is handed in', () => {
    mocks.mainnet = false;
    expect(createEligibility(wallet(Network.MAINNET))).toEqual({ ok: false, reason: 'NETWORK_NOT_OPEN' });
    mocks.mainnet = true;
    expect(createEligibility(wallet(Network.MAINNET))).toMatchObject({ ok: true, network: 'mainnet' });
    mocks.mainnet = false;
  });

  it('keeps a held vault\'s own key requests (link this device) free of the flag', () => {
    mocks.mainnet = false;
    const before = mocks.flagReads;
    expect(vaultKeyEligibility(wallet(Network.MAINNET))).toEqual({ ok: true, walletId: 7, network: 'mainnet', keySource: 'password' });
    expect(vaultKeyEligibility(wallet(Network.MAINNET, { encryptionMethod: 'prf' }))).toMatchObject({ ok: true, keySource: 'passkey' });
    expect(vaultKeyEligibility(wallet(Network.PREVIEW))).toEqual({ ok: false, reason: 'NETWORK_CLOSED' });
    // GV-105: a Ledger holds its vault key on the device; a Trezor (GV-107) and a Keystone wait to be listed.
    expect(vaultKeyEligibility(wallet(Network.MAINNET, { type: WalletType.Ledger }))).toMatchObject({ ok: true, keySource: 'ledger' });
    // GV-108: a Keystone, reached by QR codes, only once listed (VAULT_KEY_HARDWARE_WALLET_TYPES, ownAccountKey.spec).
    expect(vaultKeyEligibility(wallet(Network.MAINNET, { type: WalletType.Keystone }))).toEqual({ ok: false, reason: 'WALLET_NOT_SUPPORTED' });
    expect(vaultKeyEligibility(wallet(Network.MAINNET, { type: WalletType.Trezor }))).toEqual({ ok: false, reason: 'WALLET_NOT_SUPPORTED' });
    expect(vaultKeyEligibility(wallet(Network.MAINNET, { type: WalletType.Keystone }))).toEqual({ ok: false, reason: 'WALLET_NOT_SUPPORTED' });
    expect(mocks.flagReads).toBe(before);
  });
});

describe('importing a recovery package', () => {
  it('counts a vault as new only when the chain was read and shows nothing of it', () => {
    expect(neverUsedOnChain({ funded: false, used: false })).toBe(true);
    // Funds at the address, a history, or anything unread: a recovery, never held back.
    expect(neverUsedOnChain({ funded: true, used: false })).toBe(false);
    expect(neverUsedOnChain({ funded: false })).toBe(false);
    expect(neverUsedOnChain({ used: false })).toBe(false);
    expect(neverUsedOnChain({})).toBe(false);
  });
});

describe('the wallet\'s own Send into a vault (the deposit guard)', () => {
  const script = (hash: string) => ({ type: Cardano.CredentialType.ScriptHash, hash: Hash28ByteBase16(hash) });
  const record = (network: 'mainnet' | 'preprod') => ({
    vaultId: 'ab'.repeat(32), network, status: 'accepted', name: 'Ops treasury',
    paymentScriptHash: 'a1'.repeat(28), stakeScriptHash: 'a2'.repeat(28), manifest: { cbor: '', hash: '', version: 1 },
  }) as unknown as VaultRecord;
  const addressOn = (id: Cardano.NetworkId) => Cardano.BaseAddress.fromCredentials(id, script('a1'.repeat(28)), script('a2'.repeat(28))).toAddress().toBech32();
  const verified = async () => true;

  it.each(FLAG_STATES)('with the mainnet flag %s', async (name, flags) => {
    const mainnet = await depositGuard(addressOn(Cardano.NetworkId.Mainnet), [record('mainnet')], 'mainnet', verified, gateOf(flags));
    if (name === 'on') expect(mainnet).toEqual({ blocked: false });
    else expect(mainnet).toEqual({ blocked: true, vaultId: 'ab'.repeat(32), vaultName: 'Ops treasury', reason: 'RELEASE_CLOSED' });
    // Preprod never reads the flag.
    expect(await depositGuard(addressOn(Cardano.NetworkId.Testnet), [record('preprod')], 'preprod', verified, gateOf(flags))).toEqual({ blocked: false });
  });

  it('says the release is closed before any funding check is asked', async () => {
    const verifier = vi.fn(async () => true);
    await depositGuard(addressOn(Cardano.NetworkId.Mainnet), [record('mainnet')], 'mainnet', verifier, () => false);
    expect(verifier).not.toHaveBeenCalled();
  });

  it('never blocks an address that is not one of this wallet\'s vaults, closed network or not', async () => {
    const other = Cardano.BaseAddress.fromCredentials(Cardano.NetworkId.Mainnet, script('b1'.repeat(28)), script('b2'.repeat(28))).toAddress().toBech32();
    expect(await depositGuard(other, [record('mainnet')], 'mainnet', verified, () => false)).toEqual({ blocked: false });
  });
});

describe('spending from a vault this wallet holds', () => {
  const record = (network: 'mainnet' | 'preprod' | 'preview') => ({ vaultId: 'cd'.repeat(32), network, status: 'accepted', paymentScriptHash: 'a1'.repeat(28), stakeScriptHash: 'a2'.repeat(28) }) as unknown as VaultRecord;
  const storeOf = (row: VaultRecord): VaultStore => ({ get: async () => row, list: async () => [row] }) as unknown as VaultStore;

  async function load(row: VaultRecord, network: string) {
    (walletStore as unknown as { loggedWallet: unknown }).loggedWallet = wallet(network);
    const spend = useVaultSpend(ref(row.vaultId), storeOf(row));
    await vi.waitFor(() => expect(spend.load.value.status).not.toBe('loading'));
    return spend.load.value;
  }

  it.each([['on', true], ['off', false], ['unknown', undefined]])('opens a mainnet vault with the mainnet flag %s, and never reads it', async (_name, flag) => {
    mocks.mainnet = flag;
    const before = mocks.flagReads;
    expect((await load(record('mainnet'), Network.MAINNET)).status).toBe('ready');
    expect((await load(record('preprod'), Network.PREPROD)).status).toBe('ready');
    expect(mocks.flagReads).toBe(before);
    mocks.mainnet = false;
  });

  it('stays closed on preview, and for a vault that is not on the wallet\'s network', async () => {
    expect(await load(record('preview'), Network.PREVIEW)).toEqual({ status: 'unavailable', reason: 'network_closed' });
    expect(await load(record('mainnet'), Network.PREPROD)).toEqual({ status: 'unavailable', reason: 'network_closed' });
  });
});

describe('the way out reads no release flag', () => {
  // Spending, signing (the worker's flow), proposals, staking, governance, close-out and migration,
  // payouts, the backup holder's claim and the services behind them. `vaultSpendCap` (the cap of a
  // vault a spend pays INTO) is the one release module they may import; it reads no flag either.
  const ROOTS = [
    'src/modules/gerovault/spend',
    'src/modules/gerovault/closeout',
    'src/modules/gerovault/backup',
    'src/modules/gerovault/proposals',
    'src/modules/gerovault/staking',
    'src/modules/gerovault/governance',
    'src/modules/gerovault/payouts',
    'src/modules/gerovault/history',
    'src/services/vaultProposals',
    'src/shared/gerovault',
  ];
  const EXTRA = [
    'src/modules/gerovault/views/GerovaultSpend.vue',
    'src/modules/gerovault/views/GerovaultImportSignatures.vue',
    'src/modules/gerovault/release/vaultSpendCap.ts',
    'src/modules/gerovault/release/releaseCaps.ts',
    'src/chrome/gerovaultHandlers.ts',
    'src/shared/utils/vaultSignGuard.ts',
  ];
  // The stage's vault count (`stageVaultCount.ts`) holds back a NEW vault only, never the way out.
  const FORBIDDEN = /releaseGate|isVaultsMainnetEnabled|vaultNetworkOpenNow|isVaultNetworkOpen|openVaultNetworks|createEligibility\b|stageVaultRoom|withStageReservation|workerStageReservation|stageReservations|GEROVAULT_STAGE_|release\/stageVaultCount/;
  let files: string[] = [];

  beforeAll(() => {
    const walk = (dir: string): string[] => readdirSync(dir).flatMap(name => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return name === '__fixtures__' ? [] : walk(path);
      return /\.(ts|vue)$/.test(name) && !/\.spec\.ts$/.test(name) ? [path] : [];
    });
    files = [...ROOTS.flatMap(walk), ...EXTRA];
  });

  it('in every file of the spend, sign, close-out, migrate and claim paths', () => {
    expect(files.length).toBeGreaterThan(60);
    const offenders = files.filter(file => FORBIDDEN.test(readFileSync(file, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('and the old single list of open networks is gone', () => {
    const walkAll = (dir: string): string[] => readdirSync(dir).flatMap(name => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? walkAll(path) : /\.(ts|vue)$/.test(name) && !/releaseGate\.spec\.ts$/.test(name) ? [path] : [];
    });
    const users = ['src/modules/gerovault', 'src/services', 'src/chrome'].flatMap(walkAll).filter(file => /\bSLICE_NETWORKS\b/.test(readFileSync(file, 'utf8')));
    expect(users).toEqual([]);
  });
});
