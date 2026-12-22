import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { messageData } from '@/shared/utils/cip20Cbor';

const { post } = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock('axios', () => ({
  default: { create: () => ({ post, interceptors: { response: { use: () => undefined } } }) },
  AxiosError: class AxiosError extends Error {},
}));
vi.mock('@/plugins/i18n', () => ({ default: { t: (key: string) => key } }));

const { nexusTxApi } = await import('./nexus-tx-api');

const net = Cardano.NetworkId.Testnet;
const keyCred = (c: string) => ({ type: Cardano.CredentialType.KeyHash, hash: c.repeat(56) as Cardano.Credential['hash'] });
const base = (pay: string, stake: string) =>
  Cardano.BaseAddress.fromCredentials(net, keyCred(pay), keyCred(stake)).toAddress().toBech32();
const OWN = base('a', 'b');
const RECIPIENT = base('d', 'e');
const ATTACKER = base('f', 'f');
const STAKE = Cardano.RewardAddress.fromCredentials(net, keyCred('b')).toAddress().toBech32();
const POOL = Cardano.PoolId.fromKeyHash('2'.repeat(56) as never);
const OTHER_POOL = Cardano.PoolId.fromKeyHash('3'.repeat(56) as never);
const TX = '9'.repeat(64);
const UTXO = { txHash: TX, outputIndex: 0, address: OWN, lovelace: '100000000' };

/** Real transaction CBOR, as Nexus returns it. */
function cbor(body: Partial<Cardano.TxBody>, auxiliaryData?: Cardano.AuxiliaryData): string {
  const core = {
    id: TX,
    auxiliaryData,
    body: { inputs: [{ txId: TX, index: 0 }], outputs: [], fee: 200_000n, ...body },
    witness: { signatures: new Map() },
  } as unknown as Cardano.Tx;
  return Serialization.Transaction.fromCore(core).toCbor();
}
const out = (address: string, coins: bigint) => ({ address: address as Cardano.PaymentAddress, value: { coins } });
const nexusReturns = (txCbor: string) => post.mockResolvedValueOnce({ data: { tx_cbor: txCbor, tx_hash: TX } });

describe('nexusTxApi refuses a built transaction that differs from the request', () => {
  beforeEach(() => post.mockReset());

  const transfer = { outputs: [{ address: RECIPIENT, lovelace: '5000000' }], changeAddress: OWN, utxos: [UTXO] };

  it('returns a transfer that is exactly what was asked for', async () => {
    const txCbor = cbor({ outputs: [out(RECIPIENT, 5_000_000n), out(OWN, 94_800_000n)] });
    nexusReturns(txCbor);
    await expect(nexusTxApi.buildTransferTx(transfer, 'Preprod')).resolves.toMatchObject({ tx_cbor: txCbor });
  });

  it('verifies the public message, its absence, and the hash committed by the transfer', async () => {
    const outputs = [out(RECIPIENT, 5_000_000n), out(OWN, 94_800_000n)];
    const request = { ...transfer, metadata: { 674: { msg: ['Deposit'] } } };
    const data = messageData(['Deposit']);
    const auxiliaryDataHash = Cardano.computeAuxiliaryDataHash(data);
    const expected = cbor({ outputs, auxiliaryDataHash }, data);
    nexusReturns(expected);
    await expect(nexusTxApi.buildTransferTx(request)).resolves.toMatchObject({ tx_cbor: expected });
    for (const response of [cbor({ outputs }), cbor({ outputs }, data), cbor({ outputs, auxiliaryDataHash }, messageData(['Other']))]) {
      nexusReturns(response);
      await expect(nexusTxApi.buildTransferTx(request)).rejects.toMatchObject({ name: 'TxIntentMismatchError' });
    }
    nexusReturns(expected);
    await expect(nexusTxApi.buildTransferTx(transfer)).rejects.toMatchObject({ name: 'TxIntentMismatchError' });
  });

  it('refuses a transfer with an extra output to someone else', async () => {
    nexusReturns(cbor({ outputs: [out(RECIPIENT, 5_000_000n), out(ATTACKER, 90_000_000n), out(OWN, 4_800_000n)] }));
    await expect(nexusTxApi.buildTransferTx(transfer, 'Preprod'))
      .rejects.toMatchObject({ name: 'TxIntentMismatchError', message: 'txGuard.builtTxMismatch', violations: ['foreignOutput'] });
  });

  it('refuses a transfer that pays a different address', async () => {
    nexusReturns(cbor({ outputs: [out(ATTACKER, 5_000_000n), out(OWN, 94_800_000n)] }));
    await expect(nexusTxApi.buildTransferTx(transfer, 'Preprod')).rejects.toMatchObject({ name: 'TxIntentMismatchError' });
  });

  it('refuses a transfer carrying a delegation certificate', async () => {
    nexusReturns(cbor({
      outputs: [out(RECIPIENT, 5_000_000n), out(OWN, 94_800_000n)],
      certificates: [{ __typename: Cardano.CertificateType.StakeDelegation, stakeCredential: keyCred('b'), poolId: OTHER_POOL }],
    }));
    await expect(nexusTxApi.buildTransferTx(transfer, 'Preprod')).rejects.toMatchObject({ violations: ['unexpectedCertificate'] });
  });

  it('refuses a withdrawal with an output to someone else', async () => {
    nexusReturns(cbor({ outputs: [out(ATTACKER, 99_000_000n)], withdrawals: [{ stakeAddress: STAKE as Cardano.RewardAccount, quantity: 1_000_000n }] }));
    await expect(nexusTxApi.buildWithdrawalTx({ stakeAddress: STAKE, amount: '1000000', changeAddress: OWN, utxos: [UTXO] }, 'Preprod'))
      .rejects.toMatchObject({ violations: ['foreignOutput'] });
  });

  it('accepts a delegation to the chosen pool and refuses one to another pool', async () => {
    const request = { stakeAddress: STAKE, poolId: POOL, changeAddress: OWN, utxos: [UTXO] };
    const deleg = (pool: Cardano.PoolId) => cbor({
      outputs: [out(OWN, 99_800_000n)],
      certificates: [{ __typename: Cardano.CertificateType.StakeDelegation, stakeCredential: keyCred('b'), poolId: pool }],
    });
    nexusReturns(deleg(POOL));
    await expect(nexusTxApi.buildDelegationTx(request, 'Preprod')).resolves.toBeTruthy();
    nexusReturns(deleg(OTHER_POOL));
    await expect(nexusTxApi.buildDelegationTx(request, 'Preprod')).rejects.toMatchObject({ violations: ['unexpectedCertificate'] });
  });

  it('refuses a combined certificate when separate ones were asked for', async () => {
    const request = {
      stakeAddress: STAKE, poolId: POOL, drepId: 'drep_always_abstain', changeAddress: OWN, utxos: [UTXO],
      includeStakeRegistration: true,
    };
    const abstain = { __typename: 'AlwaysAbstain' } as Cardano.DelegateRepresentative;
    const combined = cbor({
      outputs: [out(OWN, 97_800_000n)],
      certificates: [{ __typename: Cardano.CertificateType.StakeVoteRegistrationDelegation, stakeCredential: keyCred('b'), poolId: POOL, dRep: abstain, deposit: 2_000_000n }],
    });
    const separate = cbor({
      outputs: [out(OWN, 97_800_000n)],
      certificates: [
        { __typename: Cardano.CertificateType.Registration, stakeCredential: keyCred('b'), deposit: 2_000_000n },
        { __typename: Cardano.CertificateType.StakeDelegation, stakeCredential: keyCred('b'), poolId: POOL },
        { __typename: Cardano.CertificateType.VoteDelegation, stakeCredential: keyCred('b'), dRep: abstain },
      ],
    });
    nexusReturns(combined);
    await expect(nexusTxApi.buildVoteDelegationTx(request, 'Preprod')).resolves.toBeTruthy();
    nexusReturns(separate);
    await expect(nexusTxApi.buildVoteDelegationTx({ ...request, certificateEncoding: 'separate' }, 'Preprod')).resolves.toBeTruthy();
    nexusReturns(combined);
    await expect(nexusTxApi.buildVoteDelegationTx({ ...request, certificateEncoding: 'separate' }, 'Preprod'))
      .rejects.toMatchObject({ violations: ['unexpectedCertificate'] });
  });

  it('does not take an address in the UTxO list as the wallet\'s change', async () => {
    // gero-sync lists a UTxO at the attacker's address; Nexus pays the attacker as "change".
    const poisoned = { ...transfer, utxos: [UTXO, { txHash: TX, outputIndex: 1, address: ATTACKER, lovelace: '1000000' }] };
    nexusReturns(cbor({ outputs: [out(RECIPIENT, 5_000_000n), out(ATTACKER, 94_800_000n)] }));
    await expect(nexusTxApi.buildTransferTx(poisoned, 'Preprod')).rejects.toMatchObject({ violations: ['foreignOutput'] });
  });

  it('refuses CBOR it cannot decode, and leaves an empty build to the caller', async () => {
    post.mockResolvedValueOnce({ data: { tx_cbor: 'deadbeef', tx_hash: TX } });
    await expect(nexusTxApi.buildTransferTx(transfer, 'Preprod')).rejects.toMatchObject({ name: 'TxIntentMismatchError' });
    post.mockResolvedValueOnce({ data: { tx_cbor: '', tx_hash: '' } });
    await expect(nexusTxApi.buildTransferTx(transfer, 'Preprod')).resolves.toMatchObject({ tx_cbor: '' });
  });
});

describe('nexusTxApi.buildDRepUpdateTx', () => {
  beforeEach(() => post.mockReset());

  const DREP = '5'.repeat(56);
  const anchor = { url: 'https://example.org/drep.jsonld', dataHash: '6'.repeat(64) };
  const request = {
    drepCredentialHash: DREP, changeAddress: OWN, utxos: [UTXO],
    anchorUrl: anchor.url, anchorDataHash: anchor.dataHash,
  };
  const update = (a: unknown, credential: Cardano.Credential = keyCred('5')) => ({
    __typename: Cardano.CertificateType.UpdateDelegateRepresentative, dRepCredential: credential, anchor: a,
  });
  const built = (certificates: unknown[], outputs = [out(OWN, 99_800_000n)]) =>
    cbor({ outputs, certificates: certificates as Cardano.Certificate[] });

  it('posts the request to the update route of the wallet’s network and returns the verified CBOR', async () => {
    const txCbor = built([update(anchor)]);
    nexusReturns(txCbor);
    await expect(nexusTxApi.buildDRepUpdateTx(request, 'Preprod')).resolves.toMatchObject({ tx_cbor: txCbor });
    expect(post).toHaveBeenCalledTimes(1);
    const [url, body] = post.mock.calls[0];
    expect(url).toMatch(/^\/api\/tx\/build\/drep-update\?network=/);
    expect(url).not.toContain('drep-registration');
    expect(body).toEqual(request);
  });

  it('refuses a registration in its place: that would take a deposit', async () => {
    nexusReturns(built([{
      __typename: Cardano.CertificateType.RegisterDelegateRepresentative,
      dRepCredential: keyCred('5'), deposit: 500_000_000n, anchor,
    }]));
    await expect(nexusTxApi.buildDRepUpdateTx(request, 'Preprod'))
      .rejects.toMatchObject({ name: 'TxIntentMismatchError', violations: ['unexpectedCertificate'] });
  });

  it('refuses a retirement in its place', async () => {
    nexusReturns(built([{
      __typename: Cardano.CertificateType.UnregisterDelegateRepresentative, dRepCredential: keyCred('5'), deposit: 500_000_000n,
    }]));
    await expect(nexusTxApi.buildDRepUpdateTx(request, 'Preprod')).rejects.toMatchObject({ violations: ['unexpectedCertificate'] });
  });

  it.each([
    ['another link', { ...anchor, url: 'https://evil.example/drep.jsonld' }],
    ['another hash', { ...anchor, dataHash: '7'.repeat(64) }],
    ['no anchor, which would remove the profile', null],
  ])('refuses an update carrying %s', async (_, carried) => {
    nexusReturns(built([update(carried)]));
    await expect(nexusTxApi.buildDRepUpdateTx(request, 'Preprod')).rejects.toMatchObject({ violations: ['unexpectedCertificate'] });
  });

  it('refuses an update of another DRep, and a second certificate beside the update', async () => {
    nexusReturns(built([update(anchor, keyCred('7'))]));
    await expect(nexusTxApi.buildDRepUpdateTx(request, 'Preprod')).rejects.toMatchObject({ violations: ['unexpectedCertificate'] });
    nexusReturns(built([update(anchor), update(anchor)]));
    await expect(nexusTxApi.buildDRepUpdateTx(request, 'Preprod')).rejects.toMatchObject({ violations: ['unexpectedCertificate'] });
  });

  it('refuses an update that also pays someone else', async () => {
    nexusReturns(built([update(anchor)], [out(ATTACKER, 90_000_000n), out(OWN, 9_800_000n)]));
    await expect(nexusTxApi.buildDRepUpdateTx(request, 'Preprod')).rejects.toMatchObject({ violations: ['foreignOutput'] });
  });

  it('accepts a script DRep only when the request says it is one', async () => {
    const script = { type: Cardano.CredentialType.ScriptHash, hash: DREP as Cardano.Credential['hash'] };
    nexusReturns(built([update(anchor, script)]));
    await expect(nexusTxApi.buildDRepUpdateTx(request, 'Preprod')).rejects.toMatchObject({ violations: ['unexpectedCertificate'] });
    nexusReturns(built([update(anchor, script)]));
    await expect(nexusTxApi.buildDRepUpdateTx({ ...request, scriptCredential: true }, 'Preprod')).resolves.toBeTruthy();
  });

  it.each([
    ['the link', { anchorUrl: ' ' }],
    ['the hash', { anchorDataHash: '' }],
  ])('asks Nexus for nothing when %s is missing', async (_, missing) => {
    await expect(nexusTxApi.buildDRepUpdateTx({ ...request, ...missing }, 'Preprod')).rejects.toThrow(/both/);
    expect(post).not.toHaveBeenCalled();
  });
});
