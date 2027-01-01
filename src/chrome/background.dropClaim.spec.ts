// The DROPS_PREPARE_CLAIM handler of background.ts. background.ts itself cannot be loaded by a
// unit test, so the handler body is built by dropClaimPrepareHandler() from injected
// dependencies and tested here as behaviour, with the REAL verifier (dropClaimVerify.ts) and
// real hash proofs of the foreign inputs; the registration in background.ts is pinned by its
// source.
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { Ed25519KeyHashHex, Hash28ByteBase16 } from '@cardano-sdk/crypto';
import { Blockchain, Network, type Keys } from '@/models/types';
import { MessageTypes } from '@/models/MessageTypes';
import { DropsApiError, type DropClaimBuilt, type DropClaimRequest } from '@/api/drops-api';
import { EXTENSION_PAGE_ONLY_METHODS, isOptionsSenderAllowed } from './senderTrust';
import {
  DROPS_HARDWARE_WALLET_TYPES,
  DROPS_MAX_TTL_SLOTS,
  DROPS_TIP_MAX_AGE_MS,
  DROPS_TIP_MAX_AHEAD_MS,
  currentTipSlot,
  type DropClaimHandlerDeps,
  type DropClaimHandlerWallet,
  dropClaimPrepareHandler,
  isGeroDropsHardware,
} from './dropClaimPrepare';

const MAINNET = Cardano.NetworkId.Mainnet;
const PAY_A = '1864a6eb4242da06750913784d9afb549dc3022d01bbd316530f390c';
const PAY_B = 'b551db0a6c4f3e1d2a90b7c85e4f13d6a7b8c9d0e1f2a3b4c5d6e7f8';
const STAKE = '5ce6d8a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f6071829';

const keyCred = (hash: string) => ({ hash: Hash28ByteBase16(hash), type: Cardano.CredentialType.KeyHash });
const base = (payment: string, stake: string) =>
  Cardano.BaseAddress.fromCredentials(MAINNET, keyCred(payment), keyCred(stake)).toAddress().toBech32();
const enterprise = (payment: string) => Cardano.EnterpriseAddress.fromCredentials(MAINNET, keyCred(payment)).toAddress().toBech32();

const RECEIVE = base(PAY_A, STAKE);
const CHANGE = base(PAY_B, STAKE);
const REWARD = Cardano.RewardAddress.fromCredentials(MAINNET, keyCred(STAKE)).toAddress().toBech32();
const TREASURY = enterprise('ee'.repeat(28));
const FEE_ADDRESS = enterprise('fe'.repeat(28));
const STRANGER = base('77'.repeat(28), '88'.repeat(28));
const ATTACKER = base('66'.repeat(28), '66'.repeat(28));

const GERO_POLICY = 'aa'.repeat(28);
const GERO_NAME = '4745524f';
const GERO = `${GERO_POLICY}${GERO_NAME}`;
const TTL = 150_000_000;
/** The worker's chain tip: ten minutes before the honest claim's validity ends. */
const TIP = TTL - 600;
const NETWORK_FEE = 200_000n;
const CLAIM_FEE = 500_000n;

const KEYS: Keys = {
  payment: [{ address: RECEIVE, cred: PAY_A, path: "m/1852'/1815'/0'/0/0" }],
  change: [{ address: CHANGE, cred: PAY_B, path: "m/1852'/1815'/0'/1/0" }],
  stake: [{ address: REWARD, cred: STAKE, path: "m/1852'/1815'/0'/2/0" }],
  drep105: [{ cred: '11'.repeat(28), path: "m/1852'/1815'/0'/3/0" }],
  drep129: [{ cred: '11'.repeat(28), path: "m/1852'/1815'/0'/3/0" }],
  ccCold: [{ cred: '12'.repeat(28), path: "m/1852'/1815'/0'/4/0" }],
  ccHot: [{ cred: '13'.repeat(28), path: "m/1852'/1815'/0'/5/0" }],
  script: [],
};

const tokens = (entries: Record<string, bigint>) =>
  new Map(Object.entries(entries).map(([unit, q]) => [Cardano.AssetId(unit), q])) as Cardano.TokenMap;
const out = (address: string, coins: bigint, assets?: Record<string, bigint>): Cardano.TxOut => ({
  address: Cardano.PaymentAddress(address),
  value: { coins, ...(assets ? { assets: tokens(assets) } : {}) },
});
const txIn = (txId: string, index: number): Cardano.TxIn => ({ txId: Cardano.TransactionId(txId), index });

/** A transaction that created `outputs`: its CBOR proves them under its own id. */
function creatingTx(seed: string, outputs: Cardano.TxOut[]): { id: string; cbor: string } {
  const tx = Serialization.Transaction.fromCore({
    id: Cardano.TransactionId('00'.repeat(32)),
    body: { inputs: [txIn(seed.repeat(32), 0)], outputs, fee: 170_000n },
    witness: { signatures: new Map() },
  });
  return { id: tx.getId(), cbor: tx.toCbor() };
}

const TREASURY_CREATOR = creatingTx('01', [out(TREASURY, 10_000_000n, { [GERO]: 50_000n })]);
const TREASURY_REF = `${TREASURY_CREATOR.id}#0`;

const WALLET_TX = 'cd'.repeat(32);
const utxo = (txId: string, index: number, address: string, coins: bigint, assets?: Record<string, bigint>, extra: Partial<Cardano.TxOut> = {}): Cardano.Utxo => [
  { txId: Cardano.TransactionId(txId), index, address: Cardano.PaymentAddress(address) },
  { ...out(address, coins, assets), ...extra },
];
const FEE_UTXO = utxo(WALLET_TX, 1, RECEIVE, 5_000_000n);

interface BuildShape {
  /** Lovelace moved from the wallet's change to a stranger. */
  leak?: bigint;
  /** Extra inputs Nexus slips in. */
  extraInputs?: Cardano.TxIn[];
  /** Lovelace those extra inputs add to the treasury's change, so the transaction balances. */
  treasuryExtra?: bigint;
  /** The claim's validity end (body and quote), TTL unless given. */
  ttl?: number;
}

/** Nexus's builder: the honest claim over the fee inputs it was given, or a hostile variant. */
function nexusBuild(shape: BuildShape = {}) {
  return vi.fn(async (req: DropClaimRequest): Promise<DropClaimBuilt> => {
    const feeIns = req.feeInputs.map((i) => txIn(i.txHash, i.outputIndex));
    const leak = shape.leak ?? 0n;
    const outputs = [
      out(RECEIVE, 1_500_000n, { [GERO]: 1_000n }),
      out(CHANGE, 5_000_000n - 1_500_000n - NETWORK_FEE - CLAIM_FEE - leak),
      out(FEE_ADDRESS, CLAIM_FEE),
      out(TREASURY, 10_000_000n + (shape.treasuryExtra ?? 0n), { [GERO]: 49_000n }),
      ...(leak > 0n ? [out(STRANGER, leak)] : []),
    ];
    const tx = Serialization.Transaction.fromCore({
      id: Cardano.TransactionId('00'.repeat(32)),
      body: {
        inputs: [txIn(TREASURY_CREATOR.id, 0), ...feeIns, ...(shape.extraInputs ?? [])],
        outputs,
        fee: NETWORK_FEE,
        validityInterval: { invalidHereafter: Cardano.Slot(shape.ttl ?? TTL) },
        requiredExtraSignatures: [Ed25519KeyHashHex(STAKE)],
      },
      witness: { signatures: new Map() },
    });
    return {
      claimId: 'claim-7',
      txCbor: tx.toCbor(),
      txHash: tx.getId(),
      estimatedFee: Number(NETWORK_FEE),
      claimFeeLovelace: Number(CLAIM_FEE),
      feeAddress: FEE_ADDRESS,
      tokens: [{ policyId: GERO_POLICY, assetNameHex: GERO_NAME, amount: 1_000n }],
      requiredSigner: STAKE,
      ttlSlot: shape.ttl ?? TTL,
    };
  });
}

function wallet(overrides: Partial<DropClaimHandlerWallet> = {}, proven: Cardano.Utxo[] = [FEE_UTXO]): DropClaimHandlerWallet {
  return {
    id: 1,
    chain: Blockchain.CARDANO,
    network: Network.MAINNET,
    type: 'Normal',
    baseAddress: RECEIVE,
    provenSpendableUtxos: vi.fn(async () => proven),
    ...overrides,
  };
}

function setup(overrides: Partial<DropClaimHandlerDeps> = {}, initial: DropClaimHandlerWallet | null = wallet(), creators = [TREASURY_CREATOR]) {
  let current: DropClaimHandlerWallet | null = initial;
  const sendResponse = vi.fn();
  const source = vi.fn(async (hashes: string[]) =>
    new Map(creators.filter((c) => hashes.includes(c.id)).map((c) => [c.id, c.cbor])));
  const deps: DropClaimHandlerDeps = {
    booted: vi.fn().mockResolvedValue(undefined),
    getWallet: vi.fn(() => current),
    getState: vi.fn(() => ({ keys: KEYS, collateral: null })),
    build: nexusBuild(),
    cborSources: vi.fn(() => [source]),
    registerSigning: vi.fn().mockResolvedValue(undefined),
    tipSlot: vi.fn(() => TIP),
    ...overrides,
  };
  const handler = dropClaimPrepareHandler(deps);
  const run = (data: unknown = { projectIds: [1] }) => handler({ id: 'req-9', data }, sendResponse);
  return { deps, sendResponse, run, source, setWallet: (next: DropClaimHandlerWallet | null) => { current = next; } };
}

const replyData = (sendResponse: ReturnType<typeof vi.fn>) => sendResponse.mock.calls[0][0].data;
const buildCalls = (deps: DropClaimHandlerDeps) => (deps.build as ReturnType<typeof vi.fn>).mock.calls;

describe('the DROPS_PREPARE_CLAIM handler: an honest claim', () => {
  it('replies once with the verified transaction and a JSON-safe summary', async () => {
    const { run, sendResponse, deps } = setup();
    await run();
    expect(sendResponse).toHaveBeenCalledTimes(1);
    const reply = sendResponse.mock.calls[0][0];
    expect(reply).toMatchObject({ id: 'req-9', target: 'gerowallet', sender: 'extension' });
    const [{ txHash, txCbor }] = await Promise.all((deps.build as ReturnType<typeof vi.fn>).mock.results.map((r) => r.value));
    expect(reply.data).toEqual({
      success: true,
      result: {
        txCbor,
        txId: txHash,
        claimId: 'claim-7',
        summary: {
          txId: txHash,
          networkFee: '200000',
          claimFeeLovelace: '500000',
          feeAddress: FEE_ADDRESS,
          tokensReceived: [{ unit: GERO, amount: '1000' }],
          walletLovelaceOut: '700000',
        },
      },
    });
    // The reply survives the messaging layer's JSON.
    expect(() => JSON.stringify(reply)).not.toThrow();
  });

  it('registers the one signature it allows: this wallet, this id, only the verified wallet inputs', async () => {
    const { run, deps, sendResponse } = setup();
    await run();
    const txId = replyData(sendResponse).result.txId;
    expect(deps.registerSigning).toHaveBeenCalledTimes(1);
    const [record] = (deps.registerSigning as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(record.walletId).toBe(1);
    expect(record.txId).toBe(txId);
    expect(record.walletInputs).toEqual([FEE_UTXO]);
    expect([...record.foreignInputRefs]).toEqual([TREASURY_REF]);
    expect(record.keys).toEqual(KEYS);
  });

  it('takes the stake address, the change address and the fee inputs from the worker, never the request', async () => {
    const { run, deps } = setup();
    await run({
      projectIds: [1, 2],
      stakeAddress: 'stake1u_attacker',
      changeAddress: ATTACKER,
      feeInputs: [{ txHash: 'ff'.repeat(32), outputIndex: 0 }],
      walletId: 99,
      network: Network.PREPROD,
    });
    const [request, network] = buildCalls(deps)[0];
    expect(network).toBe(Network.MAINNET);
    expect(request).toEqual({
      stakeAddress: REWARD,
      projectIds: [1, 2],
      changeAddress: RECEIVE,
      feeInputs: [{ txHash: WALLET_TX, outputIndex: 1 }],
    });
  });

  it('waits for the worker to boot before it reads the wallet', async () => {
    let boot!: () => void;
    const booted = vi.fn(() => new Promise<void>((resolve) => { boot = resolve; }));
    const { run, sendResponse, deps } = setup({ booted });
    const done = run();
    await Promise.resolve();
    expect(deps.getWallet).not.toHaveBeenCalled();
    boot();
    await done;
    expect(replyData(sendResponse).success).toBe(true);
  });
});

describe('the DROPS_PREPARE_CLAIM handler: fee inputs', () => {
  it('answers INSUFFICIENT_FUNDS without asking Nexus when less than 2.5 ADA is spendable', async () => {
    const { run, sendResponse, deps } = setup({}, wallet({}, [utxo(WALLET_TX, 0, RECEIVE, 2_400_000n)]));
    await run();
    expect(deps.build).not.toHaveBeenCalled();
    expect(replyData(sendResponse)).toMatchObject({ success: false, errorCode: 'INSUFFICIENT_FUNDS' });
  });

  it('counts only proven, plain UTxOs at the wallet key addresses', async () => {
    const script = Cardano.BaseAddress.fromCredentials(
      MAINNET, { hash: Hash28ByteBase16('cc'.repeat(28)), type: Cardano.CredentialType.ScriptHash }, keyCred(STAKE),
    ).toAddress().toBech32();
    const proven = [
      utxo('a1'.repeat(32), 0, script, 50_000_000n),
      utxo('a2'.repeat(32), 0, RECEIVE, 50_000_000n, undefined, { datumHash: Hash28ByteBase16('dd'.repeat(28)) as unknown as Cardano.DatumHash }),
      utxo('a3'.repeat(32), 0, STRANGER, 50_000_000n),
      utxo('a4'.repeat(32), 0, enterprise(PAY_A), 50_000_000n),
      utxo('a5'.repeat(32), 0, RECEIVE, 1_000_000n),
    ];
    const { run, sendResponse, deps } = setup({}, wallet({}, proven));
    await run();
    expect(deps.build).not.toHaveBeenCalled();
    expect(replyData(sendResponse).errorCode).toBe('INSUFFICIENT_FUNDS');
  });

  it('prefers ADA-only UTxOs and uses as few as cover the claim', async () => {
    const proven = [
      utxo('b1'.repeat(32), 0, RECEIVE, 1_000_000n),
      utxo('b2'.repeat(32), 0, CHANGE, 20_000_000n, { [`${'bb'.repeat(28)}4f574e`]: 5n }),
      utxo('b3'.repeat(32), 2, CHANGE, 6_000_000n),
      utxo('b4'.repeat(32), 0, RECEIVE, 3_000_000n),
    ];
    const { run, deps } = setup({ build: vi.fn().mockRejectedValue(new DropsApiError('NOTHING_TO_CLAIM')) }, wallet({}, proven));
    await run();
    expect(buildCalls(deps)[0][0].feeInputs).toEqual([{ txHash: 'b3'.repeat(32), outputIndex: 2 }]);
  });

  it('counts neither the min-ADA a token-bearing UTxO must keep nor the dApp collateral', async () => {
    const withTokens = utxo('d1'.repeat(32), 0, RECEIVE, 2_000_000n, { [`${'bb'.repeat(28)}4f574e`]: 5n });
    const adaOnly = utxo('d2'.repeat(32), 0, CHANGE, 1_000_000n);
    // 3 ADA in coins, but about 0.8 ADA of the token UTxO is spendable: under 2.5 ADA.
    const tokens = setup({}, wallet({}, [withTokens, adaOnly]));
    await tokens.run();
    expect(tokens.deps.build).not.toHaveBeenCalled();
    expect(replyData(tokens.sendResponse).errorCode).toBe('INSUFFICIENT_FUNDS');

    const collateral = utxo('d3'.repeat(32), 0, RECEIVE, 5_000_000n);
    const onlyCollateral = setup({ getState: vi.fn(() => ({ keys: KEYS, collateral })) }, wallet({}, [collateral, adaOnly]));
    await onlyCollateral.run();
    expect(onlyCollateral.deps.build).not.toHaveBeenCalled();
    expect(replyData(onlyCollateral.sendResponse).errorCode).toBe('INSUFFICIENT_FUNDS');

    // The same UTxOs without the reservation: enough.
    const free = setup({ build: vi.fn().mockRejectedValue(new DropsApiError('NOTHING_TO_CLAIM')) }, wallet({}, [collateral, adaOnly]));
    await free.run();
    expect(free.deps.build).toHaveBeenCalledTimes(1);
  });

  it('keeps the dApp collateral for last', async () => {
    const collateral = utxo('c1'.repeat(32), 0, RECEIVE, 5_000_000n);
    const other = utxo('c2'.repeat(32), 0, RECEIVE, 4_600_000n);
    const { run, deps } = setup({
      getState: vi.fn(() => ({ keys: KEYS, collateral })),
      build: vi.fn().mockRejectedValue(new DropsApiError('NOTHING_TO_CLAIM')),
    }, wallet({}, [collateral, other]));
    await run();
    expect(buildCalls(deps)[0][0].feeInputs).toEqual([{ txHash: 'c2'.repeat(32), outputIndex: 0 }]);
  });
});

describe('the DROPS_PREPARE_CLAIM handler: refusals', () => {
  it.each([
    ['a Ledger', 'Ledger'],
    ['a Trezor', 'Trezor'],
    ['a Keystone', 'Keystone'],
    ['a watch wallet', 'Watch'],
  ])('refuses %s before asking Nexus', async (_name, type) => {
    const { run, sendResponse, deps } = setup({}, wallet({ type }));
    await run();
    expect(deps.build).not.toHaveBeenCalled();
    expect(replyData(sendResponse)).toMatchObject({ success: false, errorCode: 'WALLET_UNSUPPORTED' });
  });

  it('lists no hardware wallet yet', () => {
    expect(DROPS_HARDWARE_WALLET_TYPES).toEqual([]);
    expect(isGeroDropsHardware('Ledger')).toBe(false);
    expect(isGeroDropsHardware('Ledger', ['Ledger'])).toBe(true);
    expect(isGeroDropsHardware('Normal', ['Normal'])).toBe(false);
  });

  it.each([Network.PREVIEW])('refuses %s', async (network) => {
    const { run, sendResponse, deps } = setup({}, wallet({ network }));
    await run();
    expect(deps.build).not.toHaveBeenCalled();
    expect(replyData(sendResponse).errorCode).toBe('NETWORK_UNSUPPORTED');
  });

  it('refuses another chain', async () => {
    const { run, sendResponse } = setup({}, wallet({ chain: Blockchain.BITCOIN }));
    await run();
    expect(replyData(sendResponse).errorCode).toBe('WALLET_UNSUPPORTED');
  });

  it('refuses a key set missing signing creds', async () => {
    const { run, sendResponse, deps } = setup({ getState: vi.fn(() => ({ keys: { ...KEYS, ccHot: [] }, collateral: null })) });
    await run();
    expect(deps.build).not.toHaveBeenCalled();
    expect(replyData(sendResponse).errorCode).toBe('WALLET_UNSUPPORTED');
  });

  it.each([
    ['no request', null],
    ['no projects', { projectIds: [] }],
    ['a repeated project', { projectIds: [1, 1] }],
    ['a negative id', { projectIds: [-1] }],
    ['a fraction', { projectIds: [1.5] }],
    ['a string id', { projectIds: ['1'] }],
    ['eleven projects', { projectIds: Array.from({ length: 11 }, (_, i) => i + 1) }],
  ])('refuses %s', async (_name, data) => {
    const { run, sendResponse, deps } = setup();
    await run(data);
    expect(deps.build).not.toHaveBeenCalled();
    expect(replyData(sendResponse).errorCode).toBe('INVALID_REQUEST');
  });

  it('answers the verifier code, in fixed words, when Nexus builds a hostile claim', async () => {
    const { run, sendResponse, deps } = setup({ build: nexusBuild({ leak: 1_000_000n }) });
    await run();
    const data = replyData(sendResponse);
    expect(data).toMatchObject({ success: false, errorCode: 'OUTPUTS' });
    expect(data.error).not.toContain('addr');
    expect(deps.registerSigning).not.toHaveBeenCalled();
  });

  it('refuses a claim that spends a wallet UTxO it did not choose, even a proven one', async () => {
    const unlistedCreator = creatingTx('02', [out(RECEIVE, 9_000_000n)]);
    const { run, sendResponse, deps } = setup(
      { build: nexusBuild({ extraInputs: [txIn(unlistedCreator.id, 0)], treasuryExtra: 9_000_000n }) },
      wallet(),
      [TREASURY_CREATOR, unlistedCreator],
    );
    await run();
    expect(replyData(sendResponse)).toMatchObject({ success: false, errorCode: 'INPUTS' });
    expect(deps.registerSigning).not.toHaveBeenCalled();
  });

  it('refuses a treasury input at any other key the signer holds (its DRep key)', async () => {
    const drepCreator = creatingTx('03', [out(enterprise(KEYS.drep105[0].cred), 9_000_000n)]);
    const { run, sendResponse, deps } = setup(
      { build: nexusBuild({ extraInputs: [txIn(drepCreator.id, 0)], treasuryExtra: 9_000_000n }) },
      wallet(),
      [TREASURY_CREATOR, drepCreator],
    );
    await run();
    expect(replyData(sendResponse)).toMatchObject({ success: false, errorCode: 'INPUTS' });
    expect(deps.registerSigning).not.toHaveBeenCalled();
  });

  it('accepts a claim valid until exactly DROPS_MAX_TTL_SLOTS after the tip', async () => {
    const { run, sendResponse, deps } = setup({ build: nexusBuild({ ttl: TIP + DROPS_MAX_TTL_SLOTS }) });
    await run();
    expect(replyData(sendResponse).success).toBe(true);
    expect(deps.registerSigning).toHaveBeenCalledTimes(1);
  });

  it('refuses a claim valid one slot longer than that', async () => {
    const { run, sendResponse, deps } = setup({ build: nexusBuild({ ttl: TIP + DROPS_MAX_TTL_SLOTS + 1 }) });
    await run();
    expect(replyData(sendResponse)).toMatchObject({ success: false, errorCode: 'QUOTE_TTL' });
    expect(deps.registerSigning).not.toHaveBeenCalled();
  });

  it.each([TIP, TIP - 1])('refuses a claim whose validity ends at or before the tip (%i)', async (ttl) => {
    const { run, sendResponse, deps } = setup({ build: nexusBuild({ ttl }) });
    await run();
    expect(replyData(sendResponse)).toMatchObject({ success: false, errorCode: 'QUOTE_TTL' });
    expect(deps.registerSigning).not.toHaveBeenCalled();
  });

  it('refuses when the worker knows no current tip', async () => {
    const { run, sendResponse, deps } = setup({ tipSlot: vi.fn(() => null) });
    await run();
    expect(replyData(sendResponse)).toMatchObject({ success: false, errorCode: 'TIP_UNKNOWN' });
    expect(deps.registerSigning).not.toHaveBeenCalled();
    expect(deps.tipSlot).toHaveBeenCalledWith(Network.MAINNET);
  });

  it('offers no claim it could not register for its one signature', async () => {
    const { run, sendResponse } = setup({ registerSigning: vi.fn().mockRejectedValue(new Error('session storage down')) });
    await run();
    expect(replyData(sendResponse)).toMatchObject({ success: false, errorCode: 'BUILD_FAILED' });
  });

  it('refuses a claim with an input no source can prove', async () => {
    const { run, sendResponse, deps } = setup({}, wallet(), []);
    await run();
    expect(replyData(sendResponse)).toMatchObject({ success: false, errorCode: 'INPUTS_UNPROVEN' });
    expect(deps.registerSigning).not.toHaveBeenCalled();
  });

  it('passes a Nexus refusal code through, never its text', async () => {
    const { run, sendResponse } = setup({ build: vi.fn().mockRejectedValue(new DropsApiError('NOTHING_TO_CLAIM')) });
    await run();
    expect(replyData(sendResponse)).toMatchObject({ success: false, errorCode: 'NOTHING_TO_CLAIM' });
  });

  it('answers BUILD_FAILED for an unexpected build failure, without its text', async () => {
    const { run, sendResponse } = setup({ build: vi.fn().mockRejectedValue(new Error(`boom ${ATTACKER}`)) });
    await run();
    const data = replyData(sendResponse);
    expect(data.errorCode).toBe('BUILD_FAILED');
    expect(data.error).not.toContain(ATTACKER);
  });

  it('refuses the result when the wallet changed while Nexus was building', async () => {
    const control = { setWallet: (_w: DropClaimHandlerWallet | null) => undefined as void };
    const honest = nexusBuild();
    const build = vi.fn(async (req: DropClaimRequest) => {
      control.setWallet(wallet({ id: 2 }));
      return honest(req);
    });
    const { run, sendResponse, deps, setWallet } = setup({ build });
    control.setWallet = setWallet;
    await run();
    expect(replyData(sendResponse).errorCode).toBe('WALLET_UNSUPPORTED');
    expect(deps.registerSigning).not.toHaveBeenCalled();
  });

  it('replies exactly once, even when the reply throws', async () => {
    const { run, sendResponse } = setup();
    sendResponse.mockImplementation(() => { throw new Error('port closed'); });
    await expect(run()).resolves.toBeUndefined();
    expect(sendResponse).toHaveBeenCalledTimes(1);
  });
});

describe('DROPS_PREPARE_CLAIM wiring', () => {
  it('has its own message type, for extension pages only', () => {
    expect(MessageTypes.DROPS_PREPARE_CLAIM).toBe('DROPS_PREPARE_CLAIM');
    expect(EXTENSION_PAGE_ONLY_METHODS.has('DROPS_PREPARE_CLAIM')).toBe(true);
  });

  it('refuses a content script (a web page) as the sender', () => {
    const own = { id: 'ext-id', root: 'chrome-extension://ext-id/' };
    const contentScript = { id: 'ext-id', url: 'https://evil.example/claim', tab: { id: 3 } } as unknown as chrome.runtime.MessageSender;
    const page = { id: 'ext-id', url: 'chrome-extension://ext-id/options.html' } as unknown as chrome.runtime.MessageSender;
    expect(isOptionsSenderAllowed('DROPS_PREPARE_CLAIM', contentScript, own)).toBe(false);
    expect(isOptionsSenderAllowed('DROPS_PREPARE_CLAIM', page, own)).toBe(true);
  });

  const bg = readFileSync(join(__dirname, 'background.ts'), 'utf8');
  const registration = (() => {
    const marker = 'app.addToOptions(MessageTypes.DROPS_PREPARE_CLAIM,';
    const start = bg.indexOf(marker);
    expect(start, `${marker} not found in background.ts`).toBeGreaterThan(-1);
    const next = bg.indexOf('\napp.add', start + marker.length);
    return bg.slice(start, next < 0 ? undefined : next);
  })();

  it('is registered with the real builder, proof sources, signing record and booted gate', () => {
    expect(registration).toContain('dropClaimPrepareHandler({');
    expect(registration).toContain('booted,');
    expect(registration).toContain('buildDropClaim(');
    expect(registration).toContain('backendSource(');
    expect(registration).toContain('registerSigning: registerDropClaimSigning');
    expect(registration).toContain('currentDropTipSlot(network, NetworkStore.state.tip, Date.now())');
    expect(registration).toContain('walletManager.getWallet()');
    expect(registration).toContain('WalletStore.state.keys');
    expect(registration).not.toContain('request.data');
  });

  it('drops the live record on lock, logout and every wallet switch', () => {
    const manager = readFileSync(join(__dirname, '..', 'services', 'walletManager.service.ts'), 'utf8');
    const body = (marker: string) => {
      const start = manager.indexOf(marker);
      expect(start, `${marker} not found`).toBeGreaterThan(-1);
      return manager.slice(start, start + 400);
    };
    // Both locks (the person's, and a paired assistant's for one named wallet) run the same steps.
    expect(body('async lock(): Promise<void> {')).toContain('await this.applyLock();');
    expect(body('async lockIfLogged(walletId: number): Promise<boolean> {')).toContain('return this.applyLock(walletId);');
    expect(body('private async applyLock(onlyWalletId?: number): Promise<boolean> {')).toContain('clearDropClaimSigning()');
    // login() logs the outgoing wallet out on a switch.
    expect(body('async logout(clearAllMpcCaches = true')).toContain('clearDropClaimSigning()');
  });
});

describe('currentTipSlot: the worker\'s own tip, current and of this network', () => {
  // Mainnet's slot clock: slot 4492800 began at Unix second 1596059091, one slot a second.
  const NOW = 1_800_000_000_000;
  const mainnetSlotAt = (ms: number) => 4_492_800 + Math.floor(ms / 1000 - 1_596_059_091);

  it('reads a fresh mainnet tip', () => {
    const slot = mainnetSlotAt(NOW - 60_000);
    expect(currentTipSlot(Network.MAINNET, { slot, blockNo: 1 }, NOW)).toBe(slot);
  });

  it('refuses a tip older than DROPS_TIP_MAX_AGE_MS', () => {
    expect(currentTipSlot(Network.MAINNET, { slot: mainnetSlotAt(NOW - DROPS_TIP_MAX_AGE_MS - 1000) }, NOW)).toBeNull();
  });

  it('refuses a tip further ahead of this device\'s clock than DROPS_TIP_MAX_AHEAD_MS', () => {
    expect(currentTipSlot(Network.MAINNET, { slot: mainnetSlotAt(NOW + DROPS_TIP_MAX_AHEAD_MS + 1000) }, NOW)).toBeNull();
  });

  it('refuses a tip of another network (preprod slots read on the mainnet clock)', () => {
    expect(currentTipSlot(Network.PREPROD, { slot: mainnetSlotAt(NOW) }, NOW)).toBeNull();
  });

  it('refuses no tip, a Bitcoin tip, an unsupported network and a malformed slot', () => {
    expect(currentTipSlot(Network.MAINNET, null, NOW)).toBeNull();
    expect(currentTipSlot(Network.MAINNET, { chain: 'BITCOIN', height: 1, slot: mainnetSlotAt(NOW) }, NOW)).toBeNull();
    expect(currentTipSlot(Network.PREVIEW, { slot: mainnetSlotAt(NOW) }, NOW)).toBeNull();
    expect(currentTipSlot(Network.MAINNET, { slot: 'soon' }, NOW)).toBeNull();
  });
});
