import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Vue from 'vue';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { walletStore } from '@/stores/walletStore';
import { Messaging } from '@/chrome/messaging';
import { MessageTypes } from '@/models/MessageTypes';
import { Blockchain, Network, WalletType } from '@/models/types';
import { nexusTxApi } from '@/api/nexus-tx-api';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { buildCardanoTransaction } from '@/shared/utils/builder';
import snackbar from '@/plugins/snackbar';
import { useDelegation } from './useDelegation';
import { useUnstake } from './useUnstake';
import { useDRepDelegation } from '@/modules/governance/composables/useDRepDelegation';

vi.mock('@/stores/walletStore', () => ({ walletStore: Vue.reactive({
  loggedWallet: null, account: null, keys: null, utxos: [], collateral: null, transactions: [],
}) }));
vi.mock('@/stores/networkStore', () => ({ networkStore: Vue.reactive({ epochParams: { stakeKeyDeposit: '2000000' }, tip: { slot: 100 } }) }));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: vi.fn() } }));
// The double answers the key, followed by the values the message was given.
vi.mock('@/shared/composables/useTranslation', () => ({
  useTranslation: () => ({ t: (key: string, values?: Record<string, unknown>) => (values ? `${key} ${Object.values(values).join(' ')}` : key) }),
}));
vi.mock('@/stores/stakingStore', () => ({ default: {} }));
vi.mock('@/utils/networks', () => ({ default: {} }));
vi.mock('@/shared/utils/builder', () => ({ buildCardanoTransaction: vi.fn() }));
vi.mock('@/api/nexus-tx-api', () => ({
  nexusTxApi: { buildDelegationTx: vi.fn(), buildVoteDelegationTx: vi.fn(), buildStakeRegistrationTx: vi.fn() },
  walletUtxosToNexusInputs: () => [],
  cardanoUtxoToNexusInput: vi.fn(),
}));
vi.mock('@/stores/featureFlagsStore', () => ({ featureFlagsStore: {
  isNexusDelegateEnabled: vi.fn(), isNexusVoteDelegationEnabled: vi.fn(), isNexusUnstakeEnabled: vi.fn(),
} }));
vi.mock('@/plugins/snackbar', () => ({ default: { setError: vi.fn() } }));

const address = 'addr_test1qqy44ytv354nqrs0f3hfsecj45w623wgqskt7nx84qd8v6lgxeg90kc8dfzpcg9xl8nuhvdesgq5cz6ejq83vk60hpns2c2kwh';
const poolId = 'pool1nmfr5j5rnqndprtazre802glpc3h865sy50mxdny65kfgf3e5eh';
const stakeAddress = 'stake_test1ur5rv5zhmvrk53quyzn0ne7tkxucyq2vpdveqrcktd8msec8els9q';
const credential = { type: Cardano.CredentialType.KeyHash, hash: 'e8365057db076a441c20a6f9e7cbb1b982014c0b59900f165b4fb867' as Cardano.Credential['hash'] };

function transaction(certificates: Cardano.Certificate[]): Cardano.Tx {
  return { id: Cardano.TransactionId('0'.repeat(64)), body: { inputs: [], outputs: [{ address: address as Cardano.PaymentAddress, value: { coins: 4000000n } }], fee: 178000n, certificates }, witness: { signatures: new Map() } };
}

function fresh(account: Record<string, unknown>) {
  vi.mocked(Messaging.sendToBackgroundFromOptions).mockResolvedValue({ data: account });
}

describe('stake transaction registration preflight', () => {
  afterEach(() => vi.restoreAllMocks());
  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    Object.assign(walletStore, {
      loggedWallet: { id: 1, stakeAddress, network: Network.PREPROD, chain: Blockchain.CARDANO, type: WalletType.Normal },
      account: { controlled_amount: '9997276308' }, // The balance-only record from the failed Preprod run.
      keys: { stake: [{ cred: credential.hash }], payment: [{ address }] },
    });
    fresh({ active: true, pool_id: 'pool1existing', drep_id: 'drep_always_abstain' });
    vi.mocked(featureFlagsStore.isNexusDelegateEnabled).mockReturnValue(true);
    vi.mocked(featureFlagsStore.isNexusVoteDelegationEnabled).mockReturnValue(true);
    vi.mocked(featureFlagsStore.isNexusUnstakeEnabled).mockReturnValue(true);
    vi.mocked(nexusTxApi.buildDelegationTx).mockImplementation(async () => ({
      tx_cbor: Serialization.Transaction.fromCore(transaction([{ __typename: Cardano.CertificateType.StakeDelegation, stakeCredential: credential, poolId: Cardano.PoolId(poolId) }])).toCbor(),
      tx_hash: '0'.repeat(64),
    }));
    vi.mocked(nexusTxApi.buildVoteDelegationTx).mockImplementation(async () => ({ tx_cbor: Serialization.Transaction.fromCore(transaction([])).toCbor(), tx_hash: '0'.repeat(64) }));
    vi.mocked(nexusTxApi.buildStakeRegistrationTx).mockImplementation(async () => ({ tx_cbor: Serialization.Transaction.fromCore(transaction([])).toCbor(), tx_hash: '0'.repeat(64) }));
    vi.mocked(buildCardanoTransaction).mockImplementation(async ({ certificates }) => transaction(certificates));
  });

  it('keeps the dialog choice and the certificate together when a recommendation completes after Abstain', async () => {
    vi.mocked(featureFlagsStore.isNexusVoteDelegationEnabled).mockReturnValue(false);
    const { RECOMMENDED_DREP_MAINNET: id } = await import('@/utils/recommendedDRep');
    const dRep = Cardano.DRepID.toCredential(Cardano.DRepID(id));
    const flow = useDRepDelegation();
    let release: (() => void) | undefined;
    vi.mocked(buildCardanoTransaction).mockImplementationOnce(({ certificates }) =>
      new Promise<Cardano.Tx>(resolve => { release = () => resolve(transaction(certificates)); })
    );

    const first = flow.delegateToDRep({ id, name: 'Gero', hex: dRep.hash, has_script: false });
    await vi.waitFor(() => expect(release).toBeDefined());
    await flow.delegateToPredefined('abstain');
    release!();
    await first;

    expect(flow.isDialogOpen.value).toBe(true);
    const selected = flow.selectedDRep.value!;
    const expected = selected.id === id ? dRep : { __typename: 'AlwaysAbstain' };
    expect(flow.tx.value?.body.certificates?.[0]).toMatchObject({ dRep: expected });
  });

  it('keeps the pool, the vote and the transaction of the last choice when an earlier build finishes later', async () => {
    const vote = { id: 'drep1gero', name: 'Gero', hex: 'ab'.repeat(28), has_script: false };
    const other = 'pool1pu5jlj4q9w9jlxeu370a3c9myx47md5j5m2str0naunn2q3lkdy';
    let fail: ((reason: Error) => void) | undefined;
    let release: (() => void) | undefined;
    vi.mocked(nexusTxApi.buildVoteDelegationTx)
      .mockImplementationOnce(() => new Promise(resolve => {
        release = () => resolve({ tx_cbor: Serialization.Transaction.fromCore(transaction([])).toCbor(), tx_hash: '0'.repeat(64) });
      }))
      .mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    const flow = useDelegation();
    const first = flow.delegate({ pool_id_bech32: other }, vote);
    await vi.waitFor(() => expect(release).toBeDefined());
    const second = flow.delegate({ pool_id_bech32: other }, vote);
    await vi.waitFor(() => expect(fail).toBeDefined());
    await flow.delegate({ pool_id_bech32: poolId });
    const chosen = flow.txData.value;
    release!();
    fail!(new Error('late'));
    await Promise.all([first, second]);

    expect(flow.selectedPool.value).toEqual({ pool_id_bech32: poolId });
    expect(flow.selectedVote.value).toBeNull();
    expect(flow.txData.value).toBe(chosen);
    expect(flow.txData.value?.body.certificates).toEqual([expect.objectContaining({ poolId })]);
    // The failure of a build nobody waits for any more is not the user's news.
    expect(snackbar.setError).not.toHaveBeenCalled();
  });

  it('builds pool-only redelegation from a balance-only cache, without a second registration', async () => {
    const delegation = useDelegation();
    await delegation.delegate({ pool_id_bech32: poolId });
    expect(Messaging.sendToBackgroundFromOptions).toHaveBeenCalledWith({ method: MessageTypes.REFRESH_STAKE_ACCOUNT, data: { walletId: 1, stakeAddress, network: Network.PREPROD } });
    expect(nexusTxApi.buildVoteDelegationTx).not.toHaveBeenCalled();
    expect(nexusTxApi.buildDelegationTx).toHaveBeenCalledWith(expect.objectContaining({ stakeAddress, poolId }), Network.PREPROD);
    expect(delegation.txData.value?.body.certificates).toEqual([{ __typename: Cardano.CertificateType.StakeDelegation, stakeCredential: credential, poolId }]);
    expect(delegation.isDelegateDialogOpen.value).toBe(true);
  });

  it.each([[WalletType.Normal, false], [WalletType.Trezor, true]])('omits registration and its deposit in the local %s builder', async (type, nexus) => {
    walletStore.loggedWallet.type = type;
    vi.mocked(featureFlagsStore.isNexusDelegateEnabled).mockReturnValue(nexus as boolean);
    await useDelegation().delegate({ pool_id_bech32: poolId });
    expect(buildCardanoTransaction).toHaveBeenCalledWith(expect.objectContaining({
      implicitCoin: 0n, certificates: [{ __typename: Cardano.CertificateType.StakeDelegation, stakeCredential: credential, poolId }],
    }));
  });

  it('includes the deposit only for an explicitly unregistered key in the local builder', async () => {
    fresh({ active: false, pool_id: null, drep_id: null });
    vi.mocked(featureFlagsStore.isNexusDelegateEnabled).mockReturnValue(false);
    await useDelegation().delegate({ pool_id_bech32: poolId });
    expect(buildCardanoTransaction).toHaveBeenCalledWith(expect.objectContaining({
      implicitCoin: 2000000n, certificates: [expect.objectContaining({ __typename: Cardano.CertificateType.StakeRegistrationDelegation, deposit: 2000000n })],
    }));
  });

  it('does not re-register a stake key when changing its DRep from a thin cache', async () => {
    await useDRepDelegation().delegateToPredefined('noConfidence');
    expect(nexusTxApi.buildVoteDelegationTx).toHaveBeenCalledWith(expect.objectContaining({
      drepId: 'drep_always_no_confidence', includeStakeRegistration: false,
    }), Network.PREPROD);
  });

  it('allows unstaking an already registered wallet whose cached stake state is absent', async () => {
    const unstake = useUnstake();
    await unstake.unstake();
    expect(nexusTxApi.buildStakeRegistrationTx).toHaveBeenCalledWith(expect.objectContaining({ deregister: true, stakeAddress }), Network.PREPROD);
    expect(unstake.unstakeDialog.value).toBe(true);
  });

  it('uses freshly fetched rewards when building a deregistration and withdrawal', async () => {
    fresh({ active: true, drep_id: 'drep_always_abstain', withdrawable_amount: '1000000' });
    await useUnstake().unstake();
    expect(nexusTxApi.buildStakeRegistrationTx).not.toHaveBeenCalled();
    expect(buildCardanoTransaction).toHaveBeenCalledWith(expect.objectContaining({
      implicitCoin: -2000000n, withdrawals: [{ stakeAddress, quantity: 1000000n }],
    }));
  });

  it('registers a fresh key even when the cache still describes an old delegation', async () => {
    walletStore.account = { active: true, drep_id: 'drep_always_abstain' } as typeof walletStore.account;
    fresh({ active: false, pool_id: null, drep_id: null });
    await useDelegation().delegate({ pool_id_bech32: poolId });
    expect(nexusTxApi.buildDelegationTx).toHaveBeenCalledWith(expect.objectContaining({ poolId, includeStakeRegistration: true }), Network.PREPROD);
    expect(nexusTxApi.buildVoteDelegationTx).not.toHaveBeenCalled();
  });

  // Staking with a pool and delegating the vote are separate actions (decided 2026-11-30): no vote certificate.
  it('delegates pool-only, without registration, for a registered key that has no DRep', async () => {
    fresh({ active: true, pool_id: null, drep_id: null });
    await useDelegation().delegate({ pool_id_bech32: poolId });
    expect(nexusTxApi.buildDelegationTx).toHaveBeenCalledWith(expect.objectContaining({ poolId, includeStakeRegistration: false }), Network.PREPROD);
    expect(nexusTxApi.buildVoteDelegationTx).not.toHaveBeenCalled();
  });

  describe('pool and vote together, when the user chose both', () => {
    const vote = { id: 'drep1gero', name: 'Gero', hex: 'ab'.repeat(28), has_script: false };
    const dRep = { type: Cardano.CredentialType.KeyHash, hash: vote.hex };

    it.each([
      [WalletType.Normal, true, false],
      [WalletType.Normal, false, true],
      [WalletType.Ledger, false, true],
    ])('asks Nexus for one transaction (%s, registered: %s)', async (type, active, register) => {
      walletStore.loggedWallet.type = type;
      fresh({ active, pool_id: null, drep_id: null });
      const delegation = useDelegation();
      await delegation.delegate({ pool_id_bech32: poolId }, vote);
      expect(nexusTxApi.buildDelegationTx).not.toHaveBeenCalled();
      expect(nexusTxApi.buildVoteDelegationTx).toHaveBeenCalledTimes(1);
      const request = vi.mocked(nexusTxApi.buildVoteDelegationTx).mock.calls[0][0];
      expect(request).toMatchObject({ poolId, drepId: vote.id, includeStakeRegistration: register });
      expect(request.certificateEncoding).toBe(type === WalletType.Ledger ? 'separate' : undefined);
      expect(delegation.selectedVote.value).toEqual(vote);
      expect(delegation.isDelegateDialogOpen.value).toBe(true);
    });

    it('builds both certificates locally for a Trezor, separately', async () => {
      walletStore.loggedWallet.type = WalletType.Trezor;
      await useDelegation().delegate({ pool_id_bech32: poolId }, vote);
      expect(nexusTxApi.buildVoteDelegationTx).not.toHaveBeenCalled();
      expect(buildCardanoTransaction).toHaveBeenCalledWith(expect.objectContaining({ certificates: [
        { __typename: Cardano.CertificateType.StakeDelegation, stakeCredential: credential, poolId },
        { __typename: Cardano.CertificateType.VoteDelegation, stakeCredential: credential, dRep },
      ] }));
    });

    it('never falls back to the pool alone when Nexus builds only pool delegations', async () => {
      vi.mocked(featureFlagsStore.isNexusVoteDelegationEnabled).mockReturnValue(false);
      await useDelegation().delegate({ pool_id_bech32: poolId }, vote);
      expect(nexusTxApi.buildDelegationTx).not.toHaveBeenCalled();
      expect(buildCardanoTransaction).toHaveBeenCalledWith(expect.objectContaining({ certificates: [
        { __typename: Cardano.CertificateType.StakeVoteDelegation, stakeCredential: credential, poolId, dRep },
      ] }));
    });

    it('builds nothing for a DRep without a credential, and forgets the vote on the next pool', async () => {
      const delegation = useDelegation();
      await delegation.delegate({ pool_id_bech32: poolId }, { ...vote, hex: undefined });
      expect(delegation.isDelegateDialogOpen.value).toBe(false);
      expect(snackbar.setError).toHaveBeenCalled();
      await delegation.delegate({ pool_id_bech32: poolId });
      expect(delegation.selectedVote.value).toBeNull();
      expect(nexusTxApi.buildVoteDelegationTx).not.toHaveBeenCalled();
    });
  });

  it.each([{ data: { controlled_amount: '20000000' } }, { error: 'offline' }, undefined])('does not build or open signing when stake state is unavailable: %j', async response => {
    vi.mocked(Messaging.sendToBackgroundFromOptions).mockResolvedValue(response);
    const delegation = useDelegation();
    await delegation.delegate({ pool_id_bech32: poolId });
    expect(nexusTxApi.buildDelegationTx).not.toHaveBeenCalled();
    expect(nexusTxApi.buildVoteDelegationTx).not.toHaveBeenCalled();
    expect(buildCardanoTransaction).not.toHaveBeenCalled();
    expect(delegation.isDelegateDialogOpen.value).toBe(false);
    expect(snackbar.setError).toHaveBeenCalled();
  });

  it('discards preflight for a wallet switched during the lookup', async () => {
    vi.mocked(Messaging.sendToBackgroundFromOptions).mockImplementation(async () => {
      walletStore.loggedWallet = { ...walletStore.loggedWallet, id: 2 };
      return { data: { active: true } };
    });
    await useDelegation().delegate({ pool_id_bech32: poolId });
    expect(nexusTxApi.buildDelegationTx).not.toHaveBeenCalled();
    expect(nexusTxApi.buildVoteDelegationTx).not.toHaveBeenCalled();
    expect(snackbar.setError).toHaveBeenCalledWith(expect.stringContaining('staking.walletChanged'));
  });

  it.each([true, false])('discards pool delegation after a wallet switch during the %s Nexus build', async nexus => {
    vi.mocked(featureFlagsStore.isNexusDelegateEnabled).mockReturnValue(nexus);
    const switchWallet = async () => {
      walletStore.loggedWallet = { ...walletStore.loggedWallet, id: 2 };
      return transaction([]);
    };
    vi.mocked(nexusTxApi.buildDelegationTx).mockImplementation(async () => ({
      tx_cbor: Serialization.Transaction.fromCore(await switchWallet()).toCbor(), tx_hash: '0'.repeat(64),
    }));
    vi.mocked(buildCardanoTransaction).mockImplementation(switchWallet);
    const delegation = useDelegation();
    await delegation.delegate({ pool_id_bech32: poolId });
    expect(delegation.txData.value).toBeNull();
    expect(delegation.isDelegateDialogOpen.value).toBe(false);
  });

  it.each([true, false])('discards DRep delegation after a wallet switch during the %s Nexus build', async nexus => {
    vi.mocked(featureFlagsStore.isNexusVoteDelegationEnabled).mockReturnValue(nexus);
    const switchWallet = async () => {
      walletStore.loggedWallet = { ...walletStore.loggedWallet, id: 2 };
      return transaction([]);
    };
    vi.mocked(nexusTxApi.buildVoteDelegationTx).mockImplementation(async () => ({
      tx_cbor: Serialization.Transaction.fromCore(await switchWallet()).toCbor(), tx_hash: '0'.repeat(64),
    }));
    vi.mocked(buildCardanoTransaction).mockImplementation(switchWallet);
    const delegation = useDRepDelegation();
    await delegation.delegateToPredefined('abstain');
    expect(delegation.tx.value).toBeUndefined();
    expect(delegation.isDialogOpen.value).toBe(false);
  });

  describe('separate certificates for a Ledger wallet (issue 1431)', () => {
    const abstain = { __typename: 'AlwaysAbstain' };
    const registration = { __typename: Cardano.CertificateType.Registration, stakeCredential: credential, deposit: 2000000n };
    const poolDelegation = { __typename: Cardano.CertificateType.StakeDelegation, stakeCredential: credential, poolId };
    const voteDelegation = (dRep: unknown) => ({ __typename: Cardano.CertificateType.VoteDelegation, stakeCredential: credential, dRep });
    const UNREGISTERED = { active: false, pool_id: null, drep_id: null };
    const NO_DREP = { active: true, pool_id: 'pool1existing', drep_id: null };

    beforeEach(() => {
      walletStore.loggedWallet.type = WalletType.Ledger;
    });

    it('asks Nexus for a pool-only delegation of a registered key', async () => {
      fresh(NO_DREP);
      await useDelegation().delegate({ pool_id_bech32: poolId });
      expect(nexusTxApi.buildDelegationTx).toHaveBeenCalledWith(expect.objectContaining({ poolId, includeStakeRegistration: false }), Network.PREPROD);
      expect(nexusTxApi.buildVoteDelegationTx).not.toHaveBeenCalled();
    });

    it('builds the registration and pool delegation of a new key locally, as separate certificates', async () => {
      fresh(UNREGISTERED);
      await useDelegation().delegate({ pool_id_bech32: poolId });
      expect(nexusTxApi.buildDelegationTx).not.toHaveBeenCalled();
      expect(buildCardanoTransaction).toHaveBeenCalledWith(expect.objectContaining({ implicitCoin: 2000000n, certificates: [registration, poolDelegation] }));
    });

    it('uses the Nexus pool-only build for a software wallet registering a new key', async () => {
      walletStore.loggedWallet.type = WalletType.Normal;
      fresh(UNREGISTERED);
      await useDelegation().delegate({ pool_id_bech32: poolId });
      expect(nexusTxApi.buildDelegationTx).toHaveBeenCalledWith(expect.objectContaining({ poolId, includeStakeRegistration: true }), Network.PREPROD);
      expect(nexusTxApi.buildVoteDelegationTx).not.toHaveBeenCalled();
    });

    it.each([
      [UNREGISTERED, 2000000n, [registration, poolDelegation]],
      [NO_DREP, 0n, [poolDelegation]],
      [{ active: true, pool_id: 'pool1existing', drep_id: 'drep_always_abstain' }, 0n, [poolDelegation]],
    ])('builds separate certificates locally: %j', async (account, implicitCoin, certificates) => {
      fresh(account);
      vi.mocked(featureFlagsStore.isNexusDelegateEnabled).mockReturnValue(false);
      await useDelegation().delegate({ pool_id_bech32: poolId });
      expect(buildCardanoTransaction).toHaveBeenCalledWith(expect.objectContaining({ implicitCoin, certificates }));
    });

    it('asks Nexus for a separate registration + vote delegation to a DRep', async () => {
      fresh(UNREGISTERED);
      await useDRepDelegation().delegateToPredefined('abstain');
      expect(nexusTxApi.buildVoteDelegationTx).toHaveBeenCalledWith(expect.objectContaining({
        drepId: 'drep_always_abstain', includeStakeRegistration: true, certificateEncoding: 'separate',
      }), Network.PREPROD);
      expect(vi.mocked(nexusTxApi.buildVoteDelegationTx).mock.calls[0][0].poolId).toBeUndefined();
    });

    it.each([WalletType.Ledger, WalletType.Trezor])('registers separately before a %s DRep delegation built locally', async type => {
      walletStore.loggedWallet.type = type;
      fresh(UNREGISTERED);
      vi.mocked(featureFlagsStore.isNexusVoteDelegationEnabled).mockReturnValue(false);
      await useDRepDelegation().delegateToPredefined('noConfidence');
      expect(buildCardanoTransaction).toHaveBeenCalledWith(expect.objectContaining({
        implicitCoin: 2000000n, certificates: [registration, voteDelegation({ __typename: 'AlwaysNoConfidence' })],
      }));
    });

    it('keeps the combined registration + vote delegation for a software wallet built locally', async () => {
      walletStore.loggedWallet.type = WalletType.Normal;
      fresh(UNREGISTERED);
      vi.mocked(featureFlagsStore.isNexusVoteDelegationEnabled).mockReturnValue(false);
      await useDRepDelegation().delegateToPredefined('abstain');
      expect(buildCardanoTransaction).toHaveBeenCalledWith(expect.objectContaining({
        implicitCoin: 2000000n,
        certificates: [{ __typename: Cardano.CertificateType.VoteRegistrationDelegation, stakeCredential: credential, dRep: abstain, deposit: 2000000n }],
      }));
    });
  });

  it.each([true, false])('discards unstaking after a wallet switch during the %s Nexus build', async nexus => {
    vi.mocked(featureFlagsStore.isNexusUnstakeEnabled).mockReturnValue(nexus);
    const switchWallet = async () => {
      walletStore.loggedWallet = { ...walletStore.loggedWallet, id: 2 };
      return transaction([]);
    };
    vi.mocked(nexusTxApi.buildStakeRegistrationTx).mockImplementation(async () => ({
      tx_cbor: Serialization.Transaction.fromCore(await switchWallet()).toCbor(), tx_hash: '0'.repeat(64),
    }));
    vi.mocked(buildCardanoTransaction).mockImplementation(switchWallet);
    const unstake = useUnstake();
    await unstake.unstake();
    expect(unstake.txData.value).toBeNull();
    expect(unstake.unstakeDialog.value).toBe(false);
  });
});
