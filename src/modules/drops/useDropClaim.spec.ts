// The page side of a Gero Drops claim: read the balances, have the worker prepare and verify the
// claim, sign it, have Nexus co-sign it with the treasury key, submit. The co-signature checks
// are pinned by usePreparedTxFlow.spec.ts with real keys; here the merge is stubbed and what is
// checked is the wiring and the error states.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { send, walletState, getDropBalances, cosignDropClaim, merge } = vi.hoisted(() => ({
  send: vi.fn(),
  walletState: {
    keys: { payment: [], change: [], stake: [] },
    utxos: [] as unknown[],
    loggedWallet: { type: 'Normal', network: 'Preprod', stakeAddress: 'stake_test1own' } as
      | { type: string; network: string; stakeAddress?: string }
      | undefined,
  },
  getDropBalances: vi.fn(),
  cosignDropClaim: vi.fn(),
  merge: vi.fn(),
}));

vi.mock('@/chrome/messaging', () => ({
  Messaging: { sendToBackgroundFromOptions: (...args: unknown[]) => send(...args) },
}));
vi.mock('@/stores/walletStore', () => ({ walletStore: walletState }));
vi.mock('@/shared/composables/useHardwareTxSigner', () => ({
  signsOnDevice: () => false,
  useHardwareTxSigner: () => ({ sign: vi.fn(), keystone: {} }),
}));
vi.mock('@/plugins/hardwareLoading', () => ({ default: { begin: vi.fn(), end: vi.fn() } }));
vi.mock('@/shared/utils/cosignWitness', () => ({
  mergeCosignWitness: (...args: unknown[]) => merge(...args),
}));
vi.mock('@/api/drops-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/drops-api')>()),
  getDropBalances: (...args: unknown[]) => getDropBalances(...args),
  cosignDropClaim: (...args: unknown[]) => cosignDropClaim(...args),
}));

import { dropClaimErrorKind, useDropClaim } from './useDropClaim';
import { DropsApiError } from '@/api/drops-api';
import { DROP_CLAIM_EXPIRED_MESSAGE } from '@/chrome/dropClaimSigning';
import { MessageTypes } from '@/models/MessageTypes';

const TX_CBOR = '84a400d9010281825820aa';
const TX_ID = 'ab'.repeat(32);
const SUMMARY = { txId: TX_ID, networkFee: '180000', claimFeeLovelace: '1000000', feeAddress: 'addr_fee', tokensReceived: [], walletLovelaceOut: '1180000' };

type Handler = (data: Record<string, unknown>) => unknown;
function respond(handlers: Partial<Record<string, Handler>>) {
  send.mockImplementation(async ({ method, data }: { method: string; data: Record<string, unknown> }) => {
    const handler = handlers[method];
    if (!handler) throw new Error(`unexpected ${method}`);
    return { data: handler(data) };
  });
}
const methods = () => send.mock.calls.map(([message]) => (message as { method: string }).method);
const messageOf = (method: string) =>
  send.mock.calls.map(([message]) => message as { method: string; data: Record<string, unknown> }).find((m) => m.method === method);

function worker(sign: Handler = () => ({ witnesses: 'user-witness' })) {
  respond({
    [MessageTypes.DROPS_PREPARE_CLAIM]: () => ({ success: true, result: { txCbor: TX_CBOR, txId: TX_ID, claimId: 'claim-9', summary: SUMMARY } }),
    [MessageTypes.VERIFY_SPENDING_PASSWORD]: () => ({ success: true }),
    [MessageTypes.SIGN_TX]: sign,
    [MessageTypes.SUBMIT_TX]: () => ({ txId: TX_ID }),
  });
}

describe('useDropClaim', () => {
  beforeEach(() => {
    send.mockReset();
    getDropBalances.mockReset();
    cosignDropClaim.mockReset();
    merge.mockReset();
    merge.mockImplementation(async (_cbor: string, _id: string, user: string, extra: string) => `${user}+${extra}`);
    walletState.loggedWallet = { type: 'Normal', network: 'Preprod', stakeAddress: 'stake_test1own' };
  });

  it('load reads the balances of the logged wallet stake address on its network', async () => {
    const balances = { projects: [], claimFeeLovelace: 1_000_000 };
    getDropBalances.mockResolvedValue(balances);
    const drops = useDropClaim();

    expect(await drops.load()).toBe(true);

    expect(getDropBalances).toHaveBeenCalledWith('stake_test1own', 'Preprod');
    expect(drops.balances.value).toEqual(balances);
    expect(drops.loadError.value).toBeNull();
  });

  it('a failed load keeps a closed state, never the server text', async () => {
    getDropBalances.mockRejectedValue(new DropsApiError('RATE_LIMITED'));
    const drops = useDropClaim();

    expect(await drops.load()).toBe(false);
    expect(drops.balances.value).toBeNull();
    expect(drops.loadError.value).toBe('tryLater');
  });

  it('claim sends the project ids and nothing else, and keeps the claim id', async () => {
    worker();
    const drops = useDropClaim();

    expect(await drops.claim([3, 1])).toBe(true);

    expect(messageOf(MessageTypes.DROPS_PREPARE_CLAIM)?.data).toEqual({ projectIds: [3, 1] });
    expect(drops.prepared.value?.fields).toEqual({ claimId: 'claim-9' });
    expect(drops.stage.value).toBe('review');
  });

  it('signs, has Nexus co-sign with the claim id and the user witness, and submits the merged set over the unchanged CBOR', async () => {
    worker();
    cosignDropClaim.mockResolvedValue('treasury-witness');
    const drops = useDropClaim();
    await drops.claim([1]);

    expect(await drops.signAndSubmit({ password: 'pw' })).toBe(true);

    expect(cosignDropClaim).toHaveBeenCalledTimes(1);
    expect(cosignDropClaim).toHaveBeenCalledWith('claim-9', 'user-witness', 'Preprod');
    expect(merge).toHaveBeenCalledWith(TX_CBOR, TX_ID, 'user-witness', 'treasury-witness');
    expect(messageOf(MessageTypes.SUBMIT_TX)?.data).toEqual({ txCbor: TX_CBOR, witnessHex: 'user-witness+treasury-witness' });
    expect(drops.stage.value).toBe('done');
    expect(drops.errorKind.value).toBeNull();
  });

  it('a co-sign CLAIM_EXPIRED is cosignUnsure (Nexus holds the signature) and the wallet submits nothing', async () => {
    worker();
    cosignDropClaim.mockRejectedValue(new DropsApiError('CLAIM_EXPIRED'));
    const drops = useDropClaim();
    await drops.claim([1]);

    expect(await drops.signAndSubmit({ password: 'pw' })).toBe(false);

    expect(drops.failure.value?.code).toBe('CLAIM_EXPIRED');
    expect(drops.errorKind.value).toBe('cosignUnsure');
    expect(methods()).not.toContain(MessageTypes.SUBMIT_TX);
    expect(drops.prepared.value).toBeNull();
  });

  it('a co-signature that fails the checks (COSIGN_INVALID) is cosignUnsure and the wallet submits nothing', async () => {
    worker();
    cosignDropClaim.mockResolvedValue('treasury-witness');
    merge.mockRejectedValue(new Error('bad'));
    const drops = useDropClaim();
    await drops.claim([1]);

    expect(await drops.signAndSubmit({ password: 'pw' })).toBe(false);
    expect(drops.failure.value?.code).toBe('COSIGN_INVALID');
    expect(drops.errorKind.value).toBe('cosignUnsure');
    expect(methods()).not.toContain(MessageTypes.SUBMIT_TX);
  });

  it.each([
    ['RATE_LIMITED'],
    ['UNAVAILABLE'],
  ])('a co-sign %s is cosignUnsure, never tryLater', async (code) => {
    worker();
    cosignDropClaim.mockRejectedValue(new DropsApiError(code as 'RATE_LIMITED'));
    const drops = useDropClaim();
    await drops.claim([1]);

    expect(await drops.signAndSubmit({ password: 'pw' })).toBe(false);
    expect(drops.errorKind.value).toBe('cosignUnsure');
  });

  it('a co-sign that throws something unknown (timeout) is cosignUnsure', async () => {
    worker();
    cosignDropClaim.mockRejectedValue(new Error('timeout'));
    const drops = useDropClaim();
    await drops.claim([1]);

    expect(await drops.signAndSubmit({ password: 'pw' })).toBe(false);
    expect(drops.failure.value?.code).toBe('COSIGN_FAILED');
    expect(drops.errorKind.value).toBe('cosignUnsure');
  });

  it('a spent input at SUBMIT_TX after a successful co-sign is cosignUnsure', async () => {
    respond({
      [MessageTypes.DROPS_PREPARE_CLAIM]: () => ({ success: true, result: { txCbor: TX_CBOR, txId: TX_ID, claimId: 'claim-9', summary: SUMMARY } }),
      [MessageTypes.VERIFY_SPENDING_PASSWORD]: () => ({ success: true }),
      [MessageTypes.SIGN_TX]: () => ({ witnesses: 'user-witness' }),
      [MessageTypes.SUBMIT_TX]: () => ({ error: 'BadInputsUTxO' }),
    });
    cosignDropClaim.mockResolvedValue('treasury-witness');
    const drops = useDropClaim();
    await drops.claim([1]);

    expect(await drops.signAndSubmit({ password: 'pw' })).toBe(false);
    expect(drops.failure.value?.code).toBe('INPUT_SPENT');
    expect(drops.errorKind.value).toBe('cosignUnsure');
  });

  it.each([['CLAIM_EXPIRED'], ['CLAIM_UNKNOWN']])('%s from the build (before any co-sign) is buildAgain', async (code) => {
    respond({ [MessageTypes.DROPS_PREPARE_CLAIM]: () => ({ success: false, error: 'x', errorCode: code }) });
    const drops = useDropClaim();

    expect(await drops.claim([1])).toBe(false);
    expect(drops.errorKind.value).toBe('buildAgain');
  });

  it('the worker refusing an expired claim at SIGN_TX is the build-again state; Nexus is never asked', async () => {
    worker(() => ({ error: DROP_CLAIM_EXPIRED_MESSAGE }));
    const drops = useDropClaim();
    await drops.claim([1]);

    expect(await drops.signAndSubmit({ password: 'pw' })).toBe(false);
    expect(drops.errorKind.value).toBe('buildAgain');
    expect(cosignDropClaim).not.toHaveBeenCalled();
  });

  it('a worker prepare refusal lands as its state', async () => {
    respond({ [MessageTypes.DROPS_PREPARE_CLAIM]: () => ({ success: false, error: 'x', errorCode: 'INSUFFICIENT_FUNDS' }) });
    const drops = useDropClaim();

    expect(await drops.claim([1])).toBe(false);
    expect(drops.errorKind.value).toBe('insufficientFunds');
  });
});

describe('dropClaimErrorKind', () => {
  it.each([
    'CONTEXT', 'TX_ID', 'QUOTE', 'NETWORK', 'FORBIDDEN_FIELD', 'COLLATERAL', 'WITNESS', 'VALIDITY', 'SIGNERS', 'INPUTS',
    'NETWORK_FEE', 'PROJECT_FEE', 'OUTPUTS', 'FEE_OUTPUT', 'WALLET_TOKENS', 'TOKENS', 'ADA', 'BALANCE',
  ])('%s did not pass the wallet checks', (code) => {
    expect(dropClaimErrorKind(code)).toBe('checksFailed');
  });

  it.each([
    ['CLAIM_EXPIRED', 'buildAgain'],
    ['CLAIM_UNKNOWN', 'buildAgain'],
    ['QUOTE_TTL', 'buildAgain'],
    ['EXPIRED', 'buildAgain'],
    ['INPUT_SPENT', 'buildAgain'],
    ['INSUFFICIENT_FUNDS', 'insufficientFunds'],
    ['TIP_UNKNOWN', 'syncing'],
    ['RATE_LIMITED', 'tryLater'],
    ['TREASURY_BUSY', 'tryLater'],
    ['INPUT_IN_USE', 'tryLater'],
    ['INPUTS_UNPROVEN', 'tryLater'],
    ['UNAVAILABLE', 'tryLater'],
    ['NOTHING_TO_CLAIM', 'nothingToClaim'],
    ['WALLET_UNSUPPORTED', 'unsupported'],
    ['NETWORK_UNSUPPORTED', 'unsupported'],
    ['WRONG_PASSWORD', 'wrongPassword'],
    ['SIGN_FAILED', 'signFailed'],
    ['SUBMIT_FAILED', 'mayHaveBeenSent'],
    ['BUILD_FAILED', 'failed'],
    ['COSIGN_FAILED', 'failed'],
    ['BAD_WITNESS', 'failed'],
    ['SOMETHING_NEW', 'failed'],
  ])('%s is %s', (code, kind) => {
    expect(dropClaimErrorKind(code)).toBe(kind);
  });

  it.each(['COSIGN_INVALID', 'COSIGN_FAILED', 'CLAIM_EXPIRED', 'RATE_LIMITED', 'UNAVAILABLE', 'INPUT_SPENT', 'SUBMIT_FAILED', 'TX_ID'])(
    '%s after the co-sign request is cosignUnsure',
    (code) => {
      expect(dropClaimErrorKind(code, true)).toBe('cosignUnsure');
    },
  );
});
