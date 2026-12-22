// The wallet's check of the Gero Drops claim transaction Nexus built. One honest claim (a
// treasury UTxO paying GERO to the wallet, one wallet UTxO paying the network fee, the min-UTxO
// and Gero's fee) must pass, and one altered copy per rule must not.
import { describe, expect, it } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { Ed25519KeyHashHex, Hash28ByteBase16, Hash32ByteBase16 } from '@cardano-sdk/crypto';
import { HexBlob } from '@cardano-sdk/util';
import { bech32 } from 'bech32';
import {
  DropClaimVerifyError,
  type DropClaimVerifyCode,
  type DropClaimVerifyContext,
  type ResolvedOutput,
  type WalletUtxoValue,
  verifyDropClaim,
} from './dropClaimVerify';
import type { DropClaimBuilt } from '@/api/drops-api';

const MAINNET = Cardano.NetworkId.Mainnet;
const TESTNET = Cardano.NetworkId.Testnet;

const PAY_A = '1864a6eb4242da06750913784d9afb549dc3022d01bbd316530f390c';
const PAY_B = 'b551db0a6c4f3e1d2a90b7c85e4f13d6a7b8c9d0e1f2a3b4c5d6e7f8';
const STAKE = '5ce6d8a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f6071829';
const STRANGER_KEY = '77'.repeat(28);
const DREP_KEY = 'd1'.repeat(28);
const CC_HOT_KEY = 'c3'.repeat(28);

function baseAddress(networkId: Cardano.NetworkId, payment: string, stake: string, script = false): string {
  return Cardano.BaseAddress.fromCredentials(
    networkId,
    { hash: Hash28ByteBase16(payment), type: script ? Cardano.CredentialType.ScriptHash : Cardano.CredentialType.KeyHash },
    { hash: Hash28ByteBase16(stake), type: Cardano.CredentialType.KeyHash },
  ).toAddress().toBech32();
}
function enterprise(networkId: Cardano.NetworkId, payment: string): string {
  return Cardano.EnterpriseAddress.fromCredentials(networkId, {
    hash: Hash28ByteBase16(payment), type: Cardano.CredentialType.KeyHash,
  }).toAddress().toBech32();
}

const RECEIVE = baseAddress(MAINNET, PAY_A, STAKE);
const CHANGE = baseAddress(MAINNET, PAY_B, STAKE);
const TREASURY = enterprise(MAINNET, 'ee'.repeat(28));
const FEE_ADDRESS = enterprise(MAINNET, 'fe'.repeat(28));
const STRANGER = baseAddress(MAINNET, STRANGER_KEY, '88'.repeat(28));
/** A script address under the wallet's own stake key: never the wallet's to be paid at. */
const SCRIPT_OWN_STAKE = baseAddress(MAINNET, 'cc'.repeat(28), STAKE, true);
const REWARD = Cardano.RewardAddress.fromCredentials(MAINNET, {
  hash: Hash28ByteBase16(STAKE), type: Cardano.CredentialType.KeyHash,
}).toAddress().toBech32() as Cardano.RewardAccount;

const GERO_POLICY = 'aa'.repeat(28);
const GERO_NAME = '4745524f';
const GERO = `${GERO_POLICY}${GERO_NAME}`;
const OWN_TOKEN = `${'bb'.repeat(28)}4f574e`;
const OTHER_TOKEN = `${'99'.repeat(28)}4f74686572`;

const TREASURY_TX = 'ab'.repeat(32);
const WALLET_TX = 'cd'.repeat(32);
const WALLET_TX_2 = 'ce'.repeat(32);
const TTL = 150_000_000;

const NETWORK_FEE = 200_000n;
const CLAIM_FEE = 500_000n;

const txIn = (txId: string, index: number): Cardano.TxIn => ({ txId: Cardano.TransactionId(txId), index });
const TREASURY_IN = txIn(TREASURY_TX, 0);
const WALLET_IN = txIn(WALLET_TX, 1);

const tokens = (entries: Record<string, bigint>) =>
  new Map(Object.entries(entries).map(([unit, quantity]) => [Cardano.AssetId(unit), quantity])) as Cardano.TokenMap;

const out = (address: string, coins: bigint, assets?: Record<string, bigint>): Cardano.TxOut => ({
  address: Cardano.PaymentAddress(address),
  value: { coins, ...(assets ? { assets: tokens(assets) } : {}) },
});

/**
 * The honest claim: the treasury UTxO (10 ADA, 50 000 GERO) and one wallet UTxO (5 ADA, 10 of a
 * token the wallet already holds). Outputs: 1.5 ADA + 1 000 GERO to the receive address, the
 * wallet's change (2.8 ADA + its token) to its change address, Gero's 0.5 ADA fee, and the
 * treasury's change. The wallet pays exactly network fee + Gero fee.
 */
function validTx(): Cardano.Tx {
  return {
    id: Cardano.TransactionId('00'.repeat(32)),
    body: {
      inputs: [TREASURY_IN, WALLET_IN],
      outputs: [
        out(RECEIVE, 1_500_000n, { [GERO]: 1_000n }),
        out(CHANGE, 2_800_000n, { [OWN_TOKEN]: 10n }),
        out(FEE_ADDRESS, CLAIM_FEE),
        out(TREASURY, 10_000_000n, { [GERO]: 49_000n }),
      ],
      fee: NETWORK_FEE,
      validityInterval: { invalidHereafter: Cardano.Slot(TTL) },
      requiredExtraSignatures: [Ed25519KeyHashHex(STAKE)],
    },
    witness: { signatures: new Map() },
    isValid: true,
  };
}

function claimTx(edit: (tx: Cardano.Tx) => void = () => undefined): { cbor: string; id: string } {
  const tx = validTx();
  edit(tx);
  const serialized = Serialization.Transaction.fromCore(tx);
  return { cbor: serialized.toCbor(), id: serialized.getId() };
}

const resolved = (address: string, lovelace: bigint, assets: Record<string, bigint> = {}): ResolvedOutput => ({
  address,
  lovelace,
  assets: new Map(Object.entries(assets)),
  hasDatum: false,
  hasScriptRef: false,
});
const EXTRA_FOREIGN = 'ef'.repeat(32);
const TREASURY_UTXO = resolved(TREASURY, 10_000_000n, { [GERO]: 50_000n });

const walletUtxo = (address: string, lovelace: bigint, assets: Record<string, bigint> = {}): WalletUtxoValue => ({
  address,
  lovelace,
  assets: new Map(Object.entries(assets)),
});

function quote(txHash: string, overrides: Partial<DropClaimBuilt> = {}): DropClaimBuilt {
  return {
    claimId: 'claim-1',
    txCbor: '',
    txHash,
    estimatedFee: Number(NETWORK_FEE),
    claimFeeLovelace: Number(CLAIM_FEE),
    feeAddress: FEE_ADDRESS,
    tokens: [{ policyId: GERO_POLICY, assetNameHex: GERO_NAME, amount: 1_000n }],
    requiredSigner: STAKE,
    ttlSlot: TTL,
    ...overrides,
  };
}

function context(txHash: string, overrides: Partial<DropClaimVerifyContext> = {}, quoted: Partial<DropClaimBuilt> = {}): DropClaimVerifyContext {
  return {
    walletUtxos: new Map([
      [`${WALLET_TX}#1`, walletUtxo(RECEIVE, 5_000_000n, { [OWN_TOKEN]: 10n })],
      [`${WALLET_TX_2}#0`, walletUtxo(CHANGE, 3_000_000n)],
    ]),
    foreignInputs: new Map([
      [`${TREASURY_TX}#0`, TREASURY_UTXO],
      [`${EXTRA_FOREIGN}#3`, resolved(TREASURY, 1_000_000n)],
    ]),
    walletAddresses: new Set([RECEIVE, CHANGE]),
    walletPaymentKeyHashes: new Set([PAY_A, PAY_B]),
    walletSignableKeyHashes: new Set([PAY_A, PAY_B, STAKE, DREP_KEY, CC_HOT_KEY]),
    stakeKeyHash: STAKE,
    quoted: quote(txHash, quoted),
    maxNetworkFee: 1_000_000n,
    maxProjectFee: 2_000_000n,
    ...overrides,
  };
}

function verify(
  tx: { cbor: string; id: string },
  overrides: Partial<DropClaimVerifyContext> = {},
  quoted: Partial<DropClaimBuilt> = {},
) {
  return verifyDropClaim(tx.cbor, tx.id, context(tx.id, overrides, quoted));
}

function refusedBy(code: DropClaimVerifyCode, run: () => unknown) {
  try {
    run();
  } catch (e) {
    expect(e).toBeInstanceOf(DropClaimVerifyError);
    expect((e as DropClaimVerifyError).code).toBe(code);
    return;
  }
  throw new Error(`expected a ${code} refusal, but the claim was accepted`);
}

describe('verifyDropClaim: the honest claim', () => {
  it('accepts it and summarises what the wallet pays and receives', () => {
    const tx = claimTx();
    expect(verify(tx)).toEqual({
      txId: tx.id,
      networkFee: NETWORK_FEE,
      claimFeeLovelace: CLAIM_FEE,
      feeAddress: FEE_ADDRESS,
      tokensReceived: [{ unit: GERO, amount: 1_000n }],
      walletLovelaceOut: NETWORK_FEE + CLAIM_FEE,
    });
  });

  it('accepts a claim with no Gero fee and no fee output', () => {
    const tx = claimTx((t) => {
      t.body.outputs.splice(2, 1);
      t.body.outputs[1] = out(CHANGE, 3_300_000n, { [OWN_TOKEN]: 10n });
    });
    expect(verify(tx, {}, { claimFeeLovelace: 0 }).walletLovelaceOut).toBe(NETWORK_FEE);
  });

  it('accepts a wallet that pays less than allowed (the treasury tops up the min-UTxO)', () => {
    const tx = claimTx((t) => {
      t.body.outputs[1] = out(CHANGE, 3_300_000n, { [OWN_TOKEN]: 10n });
      t.body.outputs[3] = out(TREASURY, 9_500_000n, { [GERO]: 49_000n });
    });
    expect(verify(tx).walletLovelaceOut).toBe(NETWORK_FEE + CLAIM_FEE - 500_000n);
  });

  it('accepts a quoted tx hash in upper case', () => {
    const tx = claimTx();
    expect(verify(tx, {}, { txHash: tx.id.toUpperCase() }).txId).toBe(tx.id);
  });
});

describe('verifyDropClaim: a zero Gero fee needs no fee address', () => {
  /** The honest claim with no Gero fee: no fee output, the wallet's change keeps the 0.5 ADA. */
  const freeClaim = (edit: (t: Cardano.Tx) => void = () => undefined) => claimTx((t) => {
    t.body.outputs.splice(2, 1);
    t.body.outputs[1] = out(CHANGE, 3_300_000n, { [OWN_TOKEN]: 10n });
    edit(t);
  });

  it('accepts a quote with no fee address when the Gero fee is 0', () => {
    const tx = freeClaim();
    expect(verify(tx, {}, { claimFeeLovelace: 0, feeAddress: null })).toEqual({
      txId: tx.id,
      networkFee: NETWORK_FEE,
      claimFeeLovelace: 0n,
      feeAddress: null,
      tokensReceived: [{ unit: GERO, amount: 1_000n }],
      walletLovelaceOut: NETWORK_FEE,
    });
  });

  it('refuses no fee address when a Gero fee is quoted', () => {
    refusedBy('QUOTE', () => verify(claimTx(), {}, { feeAddress: null }));
  });

  it('refuses any output to an address that is neither the wallet nor a spent treasury output', () => {
    // The treasury pays the stranger: the wallet loses nothing, yet no fee output is allowed and
    // nothing but the wallet and the treasury may receive.
    refusedBy('OUTPUTS', () => verify(freeClaim((t) => {
      t.body.outputs[2] = out(TREASURY, 9_500_000n, { [GERO]: 49_000n });
      t.body.outputs.push(out(STRANGER, 500_000n));
    }), {}, { claimFeeLovelace: 0, feeAddress: null }));
    // The old fee address is a stranger too once no fee is due.
    refusedBy('OUTPUTS', () => verify(freeClaim((t) => {
      t.body.outputs[2] = out(TREASURY, 9_500_000n, { [GERO]: 49_000n });
      t.body.outputs.push(out(FEE_ADDRESS, 500_000n));
    }), {}, { claimFeeLovelace: 0, feeAddress: null }));
  });

  it('still refuses ADA leaking from the wallet', () => {
    refusedBy('ADA', () => verify(freeClaim((t) => {
      t.body.outputs[1] = out(CHANGE, 2_800_000n, { [OWN_TOKEN]: 10n });
      t.body.outputs.push(out(TREASURY, 500_000n));
    }), {}, { claimFeeLovelace: 0, feeAddress: null }));
  });
});

describe('verifyDropClaim: transaction id', () => {
  it('refuses a body whose hash is not the given id', () => {
    const tx = claimTx();
    refusedBy('TX_ID', () => verifyDropClaim(tx.cbor, 'ab'.repeat(32), context('ab'.repeat(32))));
  });

  it('refuses an id that differs from the quoted tx hash', () => {
    const tx = claimTx();
    refusedBy('TX_ID', () => verify(tx, {}, { txHash: 'ab'.repeat(32) }));
  });

  it('refuses unreadable CBOR', () => {
    refusedBy('TX_ID', () => verifyDropClaim('84a0', 'ab'.repeat(32), context('ab'.repeat(32))));
    refusedBy('TX_ID', () => verifyDropClaim('zz', 'ab'.repeat(32), context('ab'.repeat(32))));
  });

  it('hashes the original body bytes, never a re-encoding', () => {
    // Re-encode the body with an indefinite-length outputs array: same value, other bytes, other id.
    const honest = claimTx();
    const serialized = Serialization.Transaction.fromCbor(HexBlob(honest.cbor));
    const bodyHex = serialized.body().toCbor();
    // 0x84 = definite array(4); swap for 0x9f ... 0xff around the outputs array.
    const outputsHex = Serialization.TransactionOutput.fromCore(validTx().body.outputs[0]).toCbor();
    const at = bodyHex.indexOf(`84${outputsHex}`);
    expect(at).toBeGreaterThan(0);
    const tail = bodyHex.slice(at + 2);
    const outputsLength = validTx().body.outputs
      .map((o) => Serialization.TransactionOutput.fromCore(o).toCbor().length)
      .reduce((a, b) => a + b, 0);
    const altered = `${bodyHex.slice(0, at)}9f${tail.slice(0, outputsLength)}ff${tail.slice(outputsLength)}`;
    const txHex = honest.cbor.replace(bodyHex, altered);
    const reparsed = Serialization.Transaction.fromCbor(HexBlob(txHex));
    const alteredId = reparsed.getId();
    expect(alteredId).not.toBe(honest.id);
    // The re-encoded id is refused; the altered bytes' own id is what the verifier computes.
    refusedBy('TX_ID', () => verifyDropClaim(txHex, honest.id, context(honest.id)));
    expect(verifyDropClaim(txHex, alteredId, context(alteredId)).txId).toBe(alteredId);
  });
});

describe('verifyDropClaim: the quote', () => {
  it('refuses a quote with no tokens, a zero or repeated token', () => {
    const tx = claimTx();
    refusedBy('QUOTE', () => verify(tx, {}, { tokens: [] }));
    refusedBy('QUOTE', () => verify(tx, {}, { tokens: [{ policyId: GERO_POLICY, assetNameHex: GERO_NAME, amount: 0n }] }));
    refusedBy('QUOTE', () => verify(tx, {}, {
      tokens: [
        { policyId: GERO_POLICY, assetNameHex: GERO_NAME, amount: 500n },
        { policyId: GERO_POLICY, assetNameHex: GERO_NAME, amount: 500n },
      ],
    }));
    refusedBy('QUOTE', () => verify(tx, {}, { tokens: [{ policyId: 'zz', assetNameHex: GERO_NAME, amount: 1n }] }));
  });

  it('refuses a negative or fractional Gero fee', () => {
    const tx = claimTx();
    refusedBy('QUOTE', () => verify(tx, {}, { claimFeeLovelace: -1 }));
    refusedBy('QUOTE', () => verify(tx, {}, { claimFeeLovelace: 0.5 }));
  });

  it('refuses a fee address that is one of the wallet addresses or unreadable', () => {
    const tx = claimTx();
    refusedBy('QUOTE', () => verify(tx, {}, { feeAddress: RECEIVE }));
    refusedBy('QUOTE', () => verify(tx, {}, { feeAddress: 'addr1nonsense' }));
  });
});

describe('verifyDropClaim: network', () => {
  it('refuses a fee address or body network id of another network', () => {
    const tx = claimTx();
    refusedBy('NETWORK', () => verify(tx, {}, { feeAddress: enterprise(TESTNET, 'fe'.repeat(28)) }));
    refusedBy('NETWORK', () => verify(claimTx((t) => { t.body.networkId = TESTNET; })));
    expect(verify(claimTx((t) => { t.body.networkId = MAINNET; })).txId).toBeTruthy();
  });
});

describe('verifyDropClaim: forbidden fields', () => {
  const cases: [string, (tx: Cardano.Tx) => void, DropClaimVerifyCode][] = [
    ['a mint', (tx) => { tx.body.mint = tokens({ [OTHER_TOKEN]: 1n }); }, 'FORBIDDEN_FIELD'],
    ['a withdrawal', (tx) => { tx.body.withdrawals = [{ stakeAddress: REWARD, quantity: 0n }]; }, 'FORBIDDEN_FIELD'],
    ['a certificate', (tx) => {
      tx.body.certificates = [{
        __typename: Cardano.CertificateType.StakeDeregistration,
        stakeCredential: { type: Cardano.CredentialType.KeyHash, hash: Hash28ByteBase16(STAKE) },
      }];
    }, 'FORBIDDEN_FIELD'],
    ['a treasury donation', (tx) => { tx.body.donation = 1n; }, 'FORBIDDEN_FIELD'],
    ['an auxiliary data hash', (tx) => { tx.body.auxiliaryDataHash = Hash32ByteBase16('00'.repeat(32)); }, 'FORBIDDEN_FIELD'],
    ['metadata', (tx) => {
      tx.auxiliaryData = { blob: new Map([[674n, new Map([['msg', ['hi']]])]]) };
    }, 'FORBIDDEN_FIELD'],
    ['a reference input', (tx) => { tx.body.referenceInputs = [txIn('ef'.repeat(32), 0)]; }, 'FORBIDDEN_FIELD'],
    ['a script integrity hash', (tx) => { tx.body.scriptIntegrityHash = Hash32ByteBase16('ab'.repeat(32)); }, 'FORBIDDEN_FIELD'],
    ['the invalid flag', (tx) => { tx.isValid = false; }, 'FORBIDDEN_FIELD'],
    ['a collateral input', (tx) => { tx.body.collaterals = [WALLET_IN]; }, 'COLLATERAL'],
    ['a collateral return', (tx) => { tx.body.collateralReturn = out(RECEIVE, 1_000_000n); }, 'COLLATERAL'],
    ['a total collateral', (tx) => { tx.body.totalCollateral = 1_000_000n; }, 'COLLATERAL'],
  ];
  for (const [name, edit, code] of cases) {
    it(`refuses ${name}`, () => refusedBy(code, () => verify(claimTx(edit))));
  }

  it('refuses a vote or a proposal', () => {
    refusedBy('FORBIDDEN_FIELD', () => verify(claimTx((tx) => {
      tx.body.votingProcedures = [{
        voter: { __typename: Cardano.VoterType.dRepKeyHash, credential: { type: Cardano.CredentialType.KeyHash, hash: Hash28ByteBase16(STAKE) } },
        votes: [{
          actionId: { id: Cardano.TransactionId('11'.repeat(32)), actionIndex: 0 },
          votingProcedure: { vote: Cardano.Vote.yes, anchor: null },
        }],
      }];
    })));
    refusedBy('FORBIDDEN_FIELD', () => verify(claimTx((tx) => {
      tx.body.proposalProcedures = [{
        deposit: 100_000_000_000n,
        rewardAccount: REWARD,
        governanceAction: { __typename: Cardano.GovernanceActionType.info_action },
        anchor: { url: 'https://example.org', dataHash: Hash32ByteBase16('00'.repeat(32)) },
      }];
    })));
  });
});

describe('verifyDropClaim: witness set', () => {
  it('refuses scripts, redeemers or datums in the witness set', () => {
    refusedBy('WITNESS', () => verify(claimTx((tx) => {
      tx.witness.scripts = [{
        __type: Cardano.ScriptType.Native,
        kind: Cardano.NativeScriptKind.RequireSignature,
        keyHash: Ed25519KeyHashHex(STAKE),
      }];
    })));
    refusedBy('WITNESS', () => verify(claimTx((tx) => {
      tx.witness.redeemers = [{
        purpose: Cardano.RedeemerPurpose.spend,
        index: 0,
        data: Serialization.PlutusData.fromCbor(HexBlob('d87980')).toCore(),
        executionUnits: { memory: 1, steps: 1 },
      }];
    })));
    refusedBy('WITNESS', () => verify(claimTx((tx) => {
      tx.witness.datums = [Serialization.PlutusData.fromCbor(HexBlob('d87980')).toCore()];
    })));
  });
});

describe('verifyDropClaim: validity', () => {
  it('refuses a missing or other TTL, or a validity start', () => {
    refusedBy('VALIDITY', () => verify(claimTx((tx) => { tx.body.validityInterval = {}; })));
    refusedBy('VALIDITY', () => verify(claimTx((tx) => { delete tx.body.validityInterval; })));
    refusedBy('VALIDITY', () => verify(claimTx((tx) => { tx.body.validityInterval = { invalidHereafter: Cardano.Slot(TTL + 1) }; })));
    refusedBy('VALIDITY', () => verify(claimTx(), {}, { ttlSlot: TTL - 1 }));
    refusedBy('VALIDITY', () => verify(claimTx((tx) => {
      tx.body.validityInterval = { invalidBefore: Cardano.Slot(1), invalidHereafter: Cardano.Slot(TTL) };
    })));
  });
});

describe('verifyDropClaim: required signers', () => {
  it('refuses an extra, missing or other required signer', () => {
    refusedBy('SIGNERS', () => verify(claimTx((tx) => {
      tx.body.requiredExtraSignatures!.push(Ed25519KeyHashHex(STRANGER_KEY));
    })));
    refusedBy('SIGNERS', () => verify(claimTx((tx) => {
      tx.body.requiredExtraSignatures!.push(Ed25519KeyHashHex(PAY_A));
    })));
    refusedBy('SIGNERS', () => verify(claimTx((tx) => { delete tx.body.requiredExtraSignatures; })));
    refusedBy('SIGNERS', () => verify(claimTx((tx) => { tx.body.requiredExtraSignatures = [Ed25519KeyHashHex(STRANGER_KEY)]; })));
  });

  it('refuses a quote whose required signer is not the wallet stake key', () => {
    refusedBy('SIGNERS', () => verify(claimTx(), {}, { requiredSigner: STRANGER_KEY }));
  });
});

describe('verifyDropClaim: inputs', () => {
  it('refuses a claim with only foreign inputs', () => {
    refusedBy('INPUTS', () => verify(claimTx((tx) => {
      tx.body.inputs = [TREASURY_IN, txIn('ef'.repeat(32), 3)];
    })));
  });

  it('refuses a claim with only wallet inputs', () => {
    refusedBy('INPUTS', () => verify(claimTx((tx) => {
      tx.body.inputs = [WALLET_IN, txIn(WALLET_TX_2, 0)];
    })));
  });

  it('refuses a repeated input', () => {
    refusedBy('INPUTS', () => verify(claimTx((tx) => { tx.body.inputs.push(WALLET_IN); })));
  });

  it('refuses a wallet UTxO that does not sit at a wallet key address', () => {
    refusedBy('INPUTS', () => verify(claimTx(), {
      walletUtxos: new Map([[`${WALLET_TX}#1`, walletUtxo(SCRIPT_OWN_STAKE, 5_000_000n, { [OWN_TOKEN]: 10n })]]),
    }));
    refusedBy('INPUTS', () => verify(claimTx(), {
      walletUtxos: new Map([[`${WALLET_TX}#1`, walletUtxo(STRANGER, 5_000_000n, { [OWN_TOKEN]: 10n })]]),
    }));
  });

  it('counts a foreign input as the treasury: a second foreign input is fine', () => {
    const tx = claimTx((t) => {
      t.body.inputs.push(txIn(EXTRA_FOREIGN, 3));
      t.body.outputs[3] = out(TREASURY, 11_000_000n, { [GERO]: 49_000n });
    });
    expect(verify(tx).walletLovelaceOut).toBe(NETWORK_FEE + CLAIM_FEE);
  });
});

describe('verifyDropClaim: fees', () => {
  it('refuses a network fee above the cap (1.5 ADA)', () => {
    refusedBy('NETWORK_FEE', () => verify(claimTx((tx) => { tx.body.fee = 1_500_000n; })));
  });

  it('refuses a Gero fee above the cap (3 ADA)', () => {
    const tx = claimTx((t) => {
      t.body.outputs[2] = out(FEE_ADDRESS, 3_000_000n);
      t.body.outputs[1] = out(CHANGE, 300_000n, { [OWN_TOKEN]: 10n });
    });
    refusedBy('PROJECT_FEE', () => verify(tx, {}, { claimFeeLovelace: 3_000_000 }));
  });

  it('refuses a fee output of the wrong amount', () => {
    refusedBy('FEE_OUTPUT', () => verify(claimTx((tx) => {
      tx.body.outputs[2] = out(FEE_ADDRESS, 3_000_000n);
      tx.body.outputs[1] = out(CHANGE, 300_000n, { [OWN_TOKEN]: 10n });
    })));
    refusedBy('FEE_OUTPUT', () => verify(claimTx((tx) => { tx.body.outputs[2] = out(FEE_ADDRESS, 400_000n); })));
  });

  it('refuses two fee outputs, none, or one when no fee is due', () => {
    refusedBy('FEE_OUTPUT', () => verify(claimTx((tx) => { tx.body.outputs.push(out(FEE_ADDRESS, CLAIM_FEE)); })));
    refusedBy('FEE_OUTPUT', () => verify(claimTx((tx) => { tx.body.outputs.splice(2, 1); })));
    refusedBy('FEE_OUTPUT', () => verify(claimTx(), {}, { claimFeeLovelace: 0 }));
  });

  it('refuses a fee output that carries tokens or a datum', () => {
    refusedBy('FEE_OUTPUT', () => verify(claimTx((tx) => { tx.body.outputs[2] = out(FEE_ADDRESS, CLAIM_FEE, { [GERO]: 1n }); })));
    refusedBy('FEE_OUTPUT', () => verify(claimTx((tx) => {
      tx.body.outputs[2] = { ...out(FEE_ADDRESS, CLAIM_FEE), datumHash: Hash32ByteBase16('00'.repeat(32)) };
    })));
  });
});

describe('verifyDropClaim: outputs to the wallet', () => {
  it('refuses an output to a wallet address with a datum or a reference script', () => {
    refusedBy('OUTPUTS', () => verify(claimTx((tx) => {
      tx.body.outputs[0] = { ...tx.body.outputs[0], datumHash: Hash32ByteBase16('00'.repeat(32)) };
    })));
    refusedBy('OUTPUTS', () => verify(claimTx((tx) => {
      tx.body.outputs[0] = { ...tx.body.outputs[0], datum: Serialization.PlutusData.fromCbor(HexBlob('d87980')).toCore() };
    })));
    refusedBy('OUTPUTS', () => verify(claimTx((tx) => {
      tx.body.outputs[1] = {
        ...tx.body.outputs[1],
        scriptReference: { __type: Cardano.ScriptType.Native, kind: Cardano.NativeScriptKind.RequireSignature, keyHash: Ed25519KeyHashHex(STAKE) },
      };
    })));
  });
});

describe('verifyDropClaim: conservation of the wallet', () => {
  it('refuses ADA leaking to a stranger beyond the fees', () => {
    refusedBy('OUTPUTS', () => verify(claimTx((tx) => {
      tx.body.outputs[1] = out(CHANGE, 1_800_000n, { [OWN_TOKEN]: 10n });
      tx.body.outputs.push(out(STRANGER, 1_000_000n));
    })));
  });

  it('refuses ADA leaking beyond the fees, even to the treasury', () => {
    refusedBy('ADA', () => verify(claimTx((tx) => {
      tx.body.outputs[1] = out(CHANGE, 1_800_000n, { [OWN_TOKEN]: 10n });
      tx.body.outputs.push(out(TREASURY, 1_000_000n));
    })));
  });

  it('refuses ADA paid to a script payment part under the own stake key', () => {
    refusedBy('OUTPUTS', () => verify(claimTx((tx) => {
      tx.body.outputs[1] = out(CHANGE, 1_800_000n, { [OWN_TOKEN]: 10n });
      tx.body.outputs.push(out(SCRIPT_OWN_STAKE, 1_000_000n));
    })));
  });

  it('refuses a context listing a script address as the wallet', () => {
    refusedBy('CONTEXT', () => verify(claimTx((tx) => {
      tx.body.outputs[1] = out(CHANGE, 1_800_000n, { [OWN_TOKEN]: 10n });
      tx.body.outputs.push(out(SCRIPT_OWN_STAKE, 1_000_000n));
    }), { walletAddresses: new Set([RECEIVE, CHANGE, SCRIPT_OWN_STAKE]) }));
  });

  it('refuses a second wallet input whose value is not returned', () => {
    refusedBy('ADA', () => verify(claimTx((tx) => { tx.body.inputs.push(txIn(WALLET_TX_2, 0)); })));
  });

  it('accepts a second wallet input returned as change', () => {
    const tx = claimTx((t) => {
      t.body.inputs.push(txIn(WALLET_TX_2, 0));
      t.body.outputs[1] = out(CHANGE, 5_800_000n, { [OWN_TOKEN]: 10n });
    });
    expect(verify(tx).walletLovelaceOut).toBe(NETWORK_FEE + CLAIM_FEE);
  });

  it('refuses a claim where the wallet loses a token', () => {
    refusedBy('WALLET_TOKENS', () => verify(claimTx((tx) => {
      tx.body.outputs[1] = out(CHANGE, 2_800_000n, { [OWN_TOKEN]: 9n });
      tx.body.outputs[3] = out(TREASURY, 10_000_000n, { [GERO]: 49_000n, [OWN_TOKEN]: 1n });
    })));
    refusedBy('WALLET_TOKENS', () => verify(claimTx((tx) => {
      tx.body.outputs[1] = out(CHANGE, 2_800_000n);
    })));
  });

  it('refuses a token sent back only to a non-wallet address', () => {
    refusedBy('WALLET_TOKENS', () => verify(claimTx((tx) => {
      tx.body.outputs[1] = out(CHANGE, 2_800_000n);
      tx.body.outputs[3] = out(TREASURY, 10_000_000n, { [GERO]: 49_000n, [OWN_TOKEN]: 10n });
    })));
  });

  it('refuses quoted tokens short by one unit', () => {
    refusedBy('TOKENS', () => verify(claimTx((tx) => {
      tx.body.outputs[0] = out(RECEIVE, 1_500_000n, { [GERO]: 999n });
      tx.body.outputs[3] = out(TREASURY, 10_000_000n, { [GERO]: 49_001n });
    })));
  });

  it('refuses quoted tokens paid only to the treasury or a stranger', () => {
    refusedBy('TOKENS', () => verify(claimTx((tx) => {
      tx.body.outputs[0] = out(RECEIVE, 1_500_000n);
      tx.body.outputs[3] = out(TREASURY, 10_000_000n, { [GERO]: 50_000n });
    })));
  });

  it('counts a quoted token the wallet already held only by what it gains', () => {
    // The wallet already holds 1 000 GERO in its input and the outputs return 1 500: a gain of 500.
    refusedBy('TOKENS', () => verify(claimTx((tx) => {
      tx.body.outputs[0] = out(RECEIVE, 1_500_000n, { [GERO]: 1_500n });
      tx.body.outputs[3] = out(TREASURY, 10_000_000n, { [GERO]: 49_500n });
    }), {
      walletUtxos: new Map([[`${WALLET_TX}#1`, walletUtxo(RECEIVE, 5_000_000n, { [OWN_TOKEN]: 10n, [GERO]: 1_000n })]]),
    }));
  });

  it("refuses the treasury's own value going to a stranger, as with no Gero fee", () => {
    // Only the wallet, Gero's fee and the spent treasury outputs' addresses may receive.
    refusedBy('OUTPUTS', () => verify(claimTx((t) => {
      t.body.outputs[3] = out(TREASURY, 9_000_000n, { [GERO]: 49_000n });
      t.body.outputs.push(out(STRANGER, 1_000_000n));
    })));
  });

  it("allows the treasury's change to go back to its own address in more than one output", () => {
    const tx = claimTx((t) => {
      t.body.outputs[3] = out(TREASURY, 9_000_000n, { [GERO]: 49_000n });
      t.body.outputs.push(out(TREASURY, 1_000_000n));
    });
    expect(verify(tx).walletLovelaceOut).toBe(NETWORK_FEE + CLAIM_FEE);
  });
});

describe('verifyDropClaim: every input resolved (fix round 1)', () => {
  // Y: a UTxO at the wallet's own key K that the wallet did not list (unsynced, confirming,
  // withheld). The signature for the listed X at K authorises Y too, so Y must never pass as treasury.
  const Y = 'd1'.repeat(32);
  const drain = (edit: (tx: Cardano.Tx) => void = () => undefined) => claimTx((t) => {
    t.body.inputs.push(txIn(Y, 0));
    t.body.outputs[3] = out(TREASURY, 30_000_000n, { [GERO]: 49_000n });
    edit(t);
  });
  const foreignWith = (entries: [string, ResolvedOutput][]) => new Map([
    [`${TREASURY_TX}#0`, TREASURY_UTXO],
    ...entries,
  ]);

  it('refuses the drain: an unlisted wallet UTxO spent as treasury', () => {
    // Unresolved.
    refusedBy('INPUTS', () => verify(drain()));
    // Resolved as foreign, at a wallet address.
    refusedBy('INPUTS', () => verify(drain(), { foreignInputs: foreignWith([[`${Y}#0`, resolved(RECEIVE, 20_000_000n)]]) }));
    // Resolved as foreign, at a wallet payment key under another stake part.
    refusedBy('INPUTS', () => verify(drain(), {
      foreignInputs: foreignWith([[`${Y}#0`, resolved(baseAddress(MAINNET, PAY_A, '88'.repeat(28)), 20_000_000n)]]),
    }));
    refusedBy('INPUTS', () => verify(drain(), { foreignInputs: foreignWith([[`${Y}#0`, resolved(enterprise(MAINNET, PAY_B), 20_000_000n)]]) }));
  });

  it('refuses a foreign input at the wallet stake key hash', () => {
    refusedBy('INPUTS', () => verify(drain(), { foreignInputs: foreignWith([[`${Y}#0`, resolved(enterprise(MAINNET, STAKE), 20_000_000n)]]) }));
  });

  it('refuses a foreign input at any other key the signer holds (DRep, CC)', () => {
    refusedBy('INPUTS', () => verify(drain(), { foreignInputs: foreignWith([[`${Y}#0`, resolved(enterprise(MAINNET, DREP_KEY), 20_000_000n)]]) }));
    refusedBy('INPUTS', () => verify(drain(), {
      foreignInputs: foreignWith([[`${Y}#0`, resolved(baseAddress(MAINNET, CC_HOT_KEY, '88'.repeat(28)), 20_000_000n)]]),
    }));
  });

  it('refuses a foreign input that is bootstrap, unreadable or of another network', () => {
    const byron = 'Ae2tdPwUPEZFRbyhz3cpfC2CumGzNkFBN2L42rcUc2yjQpEkxDbkPodpMAi';
    refusedBy('INPUTS', () => verify(drain(), { foreignInputs: foreignWith([[`${Y}#0`, resolved(byron, 20_000_000n)]]) }));
    refusedBy('INPUTS', () => verify(drain(), { foreignInputs: foreignWith([[`${Y}#0`, resolved('addr1nonsense', 20_000_000n)]]) }));
    refusedBy('INPUTS', () => verify(drain(), {
      foreignInputs: foreignWith([[`${Y}#0`, resolved(enterprise(TESTNET, 'ee'.repeat(28)), 20_000_000n)]]),
    }));
  });

  it('accepts a second foreign input at a stranger key once resolved and balanced', () => {
    const tx = drain();
    expect(verify(tx, { foreignInputs: foreignWith([[`${Y}#0`, resolved(STRANGER, 20_000_000n)]]) }).walletLovelaceOut)
      .toBe(NETWORK_FEE + CLAIM_FEE);
  });

  it('refuses a ref resolved both as the wallet UTxO and as foreign', () => {
    refusedBy('INPUTS', () => verify(claimTx(), { foreignInputs: foreignWith([[`${WALLET_TX}#1`, resolved(STRANGER, 5_000_000n)]]) }));
  });

  it('refuses a transaction that does not balance against the resolved inputs', () => {
    refusedBy('BALANCE', () => verify(claimTx(), { foreignInputs: foreignWith([[`${TREASURY_TX}#0`, resolved(TREASURY, 11_000_000n, { [GERO]: 50_000n })]]) }));
    refusedBy('BALANCE', () => verify(claimTx(), { foreignInputs: foreignWith([[`${TREASURY_TX}#0`, resolved(TREASURY, 10_000_000n, { [GERO]: 60_000n })]]) }));
    refusedBy('BALANCE', () => verify(claimTx(), {
      foreignInputs: foreignWith([[`${TREASURY_TX}#0`, resolved(TREASURY, 10_000_000n, { [GERO]: 50_000n, [OTHER_TOKEN]: 1n })]]),
    }));
  });

  it('refuses a malformed context', () => {
    const tx = claimTx();
    refusedBy('CONTEXT', () => verify(tx, { foreignInputs: foreignWith([['cd#1', resolved(STRANGER, 1n)]]) }));
    refusedBy('CONTEXT', () => verify(tx, { foreignInputs: foreignWith([[`${Y}#01`, resolved(STRANGER, 1n)]]) }));
    refusedBy('CONTEXT', () => verify(tx, { foreignInputs: foreignWith([[`${Y}#-1`, resolved(STRANGER, 1n)]]) }));
    refusedBy('CONTEXT', () => verify(tx, { foreignInputs: foreignWith([[`${TREASURY_TX.toUpperCase()}#0`, TREASURY_UTXO]]) }));
    refusedBy('CONTEXT', () => verify(tx, { foreignInputs: foreignWith([[`${Y}#0`, { ...resolved(STRANGER, 1n), hasDatum: undefined as unknown as boolean }]]) }));
    refusedBy('CONTEXT', () => verify(tx, { walletUtxos: new Map([[`${WALLET_TX}#1`, walletUtxo(RECEIVE, -1n)]]) }));
    refusedBy('CONTEXT', () => verify(tx, { walletUtxos: new Map([[`${WALLET_TX}#1`, walletUtxo(RECEIVE, 1n, { zz: 1n })]]) }));
    refusedBy('CONTEXT', () => verify(tx, { stakeKeyHash: 'abc' }));
    refusedBy('CONTEXT', () => verify(tx, { walletPaymentKeyHashes: new Set(['nothex']) }));
    refusedBy('CONTEXT', () => verify(tx, { walletSignableKeyHashes: new Set(['nothex']) }));
    refusedBy('CONTEXT', () => verify(tx, { walletSignableKeyHashes: undefined as unknown as Set<string> }));
  });

  it('accepts context refs in upper case', () => {
    const tx = claimTx();
    expect(verify(tx, {
      walletUtxos: new Map([[`${WALLET_TX.toUpperCase()}#1`, walletUtxo(RECEIVE, 5_000_000n, { [OWN_TOKEN]: 10n })]]),
      foreignInputs: new Map([[`${TREASURY_TX.toUpperCase()}#0`, TREASURY_UTXO]]),
    }).txId).toBe(tx.id);
  });
});

describe('verifyDropClaim: repeated body keys', () => {
  // The SDK keeps the last of a repeated key; the ledger would read the bytes otherwise. Append a
  // second entry for `key` to the honest body and bump the map's entry count.
  function withRepeatedKey(entryHex: string): { cbor: string; id: string } {
    const honest = claimTx();
    const bodyHex = Serialization.Transaction.fromCbor(HexBlob(honest.cbor)).body().toCbor();
    const count = parseInt(bodyHex.slice(0, 2), 16);
    expect(count).toBeGreaterThanOrEqual(0xa0);
    expect(count).toBeLessThan(0xb7);
    const altered = `${(count + 1).toString(16)}${bodyHex.slice(2)}${entryHex}`;
    const cbor = honest.cbor.replace(bodyHex, altered);
    // Hashed over the altered bytes, so only the repeated key can refuse it.
    return { cbor, id: Serialization.Transaction.fromCbor(HexBlob(cbor)).getId() };
  }

  it('refuses a second fee (key 2)', () => {
    refusedBy('TX_ID', () => verify(withRepeatedKey('021a000f4240')));
  });

  it('refuses a second TTL (key 3)', () => {
    refusedBy('TX_ID', () => verify(withRepeatedKey('03190001')));
  });
});

describe('verifyDropClaim: plain key-address treasury only (fix round 2)', () => {
  const Y = 'd2'.repeat(32);
  const second = (edit: (tx: Cardano.Tx) => void = () => undefined) => claimTx((t) => {
    t.body.inputs.push(txIn(Y, 0));
    t.body.outputs[3] = out(TREASURY, 30_000_000n, { [GERO]: 49_000n });
    edit(t);
  });
  const foreignWith = (value: ResolvedOutput) => new Map([[`${TREASURY_TX}#0`, TREASURY_UTXO], [`${Y}#0`, value]]);
  const pointer = (payment: string) => Cardano.PointerAddress.fromCredentials(
    MAINNET,
    { hash: Hash28ByteBase16(payment), type: Cardano.CredentialType.KeyHash },
    { slot: 1n, txIndex: Cardano.TxIndex(0), certIndex: Cardano.CertIndex(0) },
  ).toAddress().toBech32();

  it('accepts a plain foreign input at a stranger pointer address', () => {
    expect(verify(second(), { foreignInputs: foreignWith(resolved(pointer('ee'.repeat(28)), 20_000_000n)) }).txId).toBeTruthy();
  });

  it('refuses a foreign input at a pointer address of a wallet key or the stake key', () => {
    refusedBy('INPUTS', () => verify(second(), { foreignInputs: foreignWith(resolved(pointer(PAY_A), 20_000_000n)) }));
    refusedBy('INPUTS', () => verify(second(), { foreignInputs: foreignWith(resolved(pointer(STAKE), 20_000_000n)) }));
  });

  it('refuses a foreign input at a script credential', () => {
    const SCRIPT_ENTERPRISE = Cardano.EnterpriseAddress.fromCredentials(MAINNET, {
      hash: Hash28ByteBase16('dd'.repeat(28)), type: Cardano.CredentialType.ScriptHash,
    }).toAddress().toBech32();
    refusedBy('INPUTS', () => verify(second(), {
      foreignInputs: foreignWith(resolved(SCRIPT_ENTERPRISE, 20_000_000n)),
    }));
    refusedBy('INPUTS', () => verify(second(), { foreignInputs: foreignWith(resolved(SCRIPT_OWN_STAKE, 20_000_000n)) }));
    // The SDK cannot build a script pointer address (packParts misreads it), so it is encoded by
    // hand: header 0x51 (pointer, script payment, mainnet), the script hash, pointer (1, 0, 0).
    const scriptPointer = bech32.encode('addr', bech32.toWords(Buffer.from(`51${'dd'.repeat(28)}010000`, 'hex')), 200);
    expect(Cardano.Address.fromBech32(scriptPointer).asPointer()?.getPaymentCredential().type).toBe(Cardano.CredentialType.ScriptHash);
    refusedBy('INPUTS', () => verify(second(), { foreignInputs: foreignWith(resolved(scriptPointer, 20_000_000n)) }));
  });

  it('refuses a foreign input carrying a reference script or a datum', () => {
    refusedBy('INPUTS', () => verify(second(), { foreignInputs: foreignWith({ ...resolved(STRANGER, 20_000_000n), hasScriptRef: true }) }));
    refusedBy('INPUTS', () => verify(second(), { foreignInputs: foreignWith({ ...resolved(STRANGER, 20_000_000n), hasDatum: true }) }));
  });

  it('refuses a malformed fee cap', () => {
    const tx = claimTx();
    refusedBy('CONTEXT', () => verify(tx, { maxNetworkFee: -1n }));
    refusedBy('CONTEXT', () => verify(tx, { maxProjectFee: 2_000_000 as unknown as bigint }));
  });

  it('refuses a malformed wallet address list', () => {
    const tx = claimTx();
    refusedBy('CONTEXT', () => verify(tx, { walletAddresses: new Set(['addr1nonsense']) }));
    refusedBy('CONTEXT', () => verify(tx, { walletAddresses: new Set([RECEIVE, STRANGER]) }));
    refusedBy('CONTEXT', () => verify(tx, { walletAddresses: new Set([RECEIVE, baseAddress(TESTNET, PAY_B, STAKE)]) }));
    refusedBy('CONTEXT', () => verify(tx, { walletAddresses: new Set() }));
    refusedBy('CONTEXT', () => verify(tx, { walletAddresses: new Set([RECEIVE, 'Ae2tdPwUPEZFRbyhz3cpfC2CumGzNkFBN2L42rcUc2yjQpEkxDbkPodpMAi']) }));
  });

  it('normalises wallet addresses given in upper case', () => {
    const tx = claimTx();
    expect(verify(tx, { walletAddresses: new Set([RECEIVE.toUpperCase(), CHANGE]) }).txId).toBe(tx.id);
  });

  it('refuses a repeated key in the witness set', () => {
    const honest = claimTx();
    const witnessHex = Serialization.Transaction.fromCbor(HexBlob(honest.cbor)).witnessSet().toCbor();
    // An empty witness set (a0) given two empty vkey witness lists: key 0 twice.
    expect(witnessHex).toBe('a0');
    const cbor = honest.cbor.replace(/a0f5f6$/, 'a200800080f5f6');
    expect(cbor).not.toBe(honest.cbor);
    refusedBy('TX_ID', () => verifyDropClaim(cbor, honest.id, context(honest.id)));
  });
});
