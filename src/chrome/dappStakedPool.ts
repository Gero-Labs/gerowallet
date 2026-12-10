// Whether a dApp-staked position came from one of the dApp's OWN pools (pure, fails closed).
//
// FluidTokens' staking scripts mint the proof token while a "config" UTxO at the config script is
// spent and re-created, but no script checks that the config UTxO is a real pool: it never asks
// for the pool NFT. So anyone can mint a genuine proof token through a pool of their own. What the
// proof token does pin is WHICH UTxO was spent: its asset name is
//   sha256(byte(idx) ‖ txid)
// of the config out-ref (UPLC `consByteString idx txid`, which in PlutusV2 takes idx mod 256).
//
// So a position at out-ref (T, i) with proof token name N is from a real pool when:
//  1. T's bytes hash to T, T is valid, and its output i is exactly the reported UTxO;
//  2. T minted exactly +1 of the proof token N (and +1 of the receipt N, when the deployment has
//     a receipt policy): only then is T the stake that made the position, so the name speaks
//     about T's inputs. Without this, a later transaction that carried a token minted elsewhere
//     into a position and happened to spend the named out-ref would pass;
//  3. exactly one input r of T has sha256(byte(r.idx) ‖ r.txid) == N, and r.idx <= 255
//     (a higher index wraps in the contract, so it could name another out-ref: refused);
//  4. r.txid's bytes hash to r.txid, and its output r.idx sits at an address whose payment
//     credential is the config script and holds exactly one unit of the pool NFT policy,
//     quantity 1, named in the reviewed list.
//
// Bytes that are not the transaction asked for (undecodable, or hashing to another id) prove
// nothing either way: the answer is `need` that transaction again, never a rejection, because a
// source that serves the wrong bytes says nothing about the chain. The same goes for a
// transaction marked invalid: the is-valid flag is outside the body the id hashes, so a source
// can flip it, and a position that exists on chain came from a valid transaction anyway.
import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { provenTxOutput, sameOutput } from '@/shared/utils/provenInputs';
import type { DappStakingPools } from '@/utils/dappStakingDeployments';

/** Why a position is not from one of the reviewed pools. Final for the reported UTxO. */
export type PoolRejection =
  /** The transaction has no output at the reported index. */
  | 'no-such-output'
  /** The transaction's output is not the reported UTxO (address or value). */
  | 'output-mismatch'
  /** The transaction did not mint exactly one proof token (and receipt) of the position's name. */
  | 'proof-not-minted'
  /** No input (or more than one) of the transaction is the out-ref the proof token names. */
  | 'no-config-input'
  /** The named input's index is above 255, where the contract's name would wrap. */
  | 'index-too-large'
  /** The config input's creating transaction has no output at its index. */
  | 'config-no-such-output'
  /** The config input was not at the config script. */
  | 'not-config-script'
  /** The config input did not hold exactly one reviewed pool NFT. */
  | 'not-a-pool';

export type PoolCheck =
  | { verdict: 'verified' }
  | { verdict: 'rejected'; reason: PoolRejection }
  /** The bytes of this transaction are needed (missing, or not that transaction). */
  | { verdict: 'need'; txId: string };

const TX_ID = /^[0-9a-f]{64}$/;
const PROOF_NAME = /^[0-9a-f]{64}$/;

/** The proof token name the contract gives a stake that spent `ref`: sha256(byte(idx mod 256) ‖ txid). */
export function proofNameOf(ref: { txId: string; index: number }): string {
  const txId = String(ref.txId).toLowerCase();
  if (!TX_ID.test(txId)) return '';
  const preimage = new Uint8Array(33);
  preimage[0] = Number(ref.index) & 0xff;
  preimage.set(hexToBytes(txId), 1);
  return bytesToHex(sha256(preimage));
}

/** The transaction `txId` from `cbor`, only if the bytes are that transaction. */
function transactionFrom(cbor: string | undefined, txId: string): { tx: Serialization.Transaction; cbor: string } | null {
  if (typeof cbor !== 'string' || !cbor) return null;
  try {
    const tx = Serialization.Transaction.fromCbor(HexBlob(cbor));
    return String(tx.getId()).toLowerCase() === txId ? { tx, cbor } : null;
  } catch {
    return null;
  }
}

function paymentScriptHash(address: string): string | null {
  try {
    const part = Cardano.Address.fromString(address)?.getProps().paymentPart;
    return part && part.type === Cardano.CredentialType.ScriptHash ? String(part.hash) : null;
  } catch {
    return null;
  }
}

/** Exactly one unit of `policy` in `assets`, quantity 1, named in `names`. */
function holdsOnePoolNft(assets: Cardano.TokenMap | undefined, pools: DappStakingPools): boolean {
  const under = [...(assets ?? new Map<Cardano.AssetId, bigint>())]
    .filter(([unit]) => String(unit).startsWith(pools.poolNftPolicy));
  if (under.length !== 1) return false;
  const [unit, qty] = under[0];
  return qty === 1n && pools.poolNftNames.includes(String(unit).slice(pools.poolNftPolicy.length));
}

/** Exactly +1 of `unit` minted, and nothing else under its policy (`policy` is 56 hex). */
function mintedOnce(mint: Cardano.TokenMap | undefined, policy: string, name: string): boolean {
  const under = [...(mint ?? new Map<Cardano.AssetId, bigint>())]
    .filter(([unit]) => String(unit).startsWith(policy));
  return under.length === 1 && String(under[0][0]) === `${policy}${name}` && under[0][1] === 1n;
}

/**
 * Decide whether `position` (as reported) was staked through one of `pools`. `cbor` returns the
 * raw transaction CBOR a source has for a tx id, or undefined; nothing it returns is trusted
 * until it hashes to that id.
 */
export function checkPoolPosition(args: {
  position: Cardano.Utxo;
  proofName: string;
  pools: DappStakingPools;
  /** The deployment's proof token policy: the stake must have minted the position's token. */
  proofPolicy: string;
  /** The deployment's receipt policy, when it has one: minted under the same name. */
  receiptPolicy?: string;
  cbor: (txId: string) => string | undefined;
}): PoolCheck {
  const { position, pools, cbor } = args;
  const [txIn, reported] = position;
  const stakeTxId = String(txIn.txId).toLowerCase();
  const proofName = String(args.proofName).toLowerCase();

  const stake = transactionFrom(cbor(stakeTxId), stakeTxId);
  if (!stake) return { verdict: 'need', txId: stakeTxId };
  if (!stake.tx.isValid()) return { verdict: 'need', txId: stakeTxId };
  const output = provenTxOutput(stake.cbor, stakeTxId, Number(txIn.index));
  if (!output.output) return { verdict: 'rejected', reason: 'no-such-output' };
  if (!sameOutput(reported, output.output.toCore())) return { verdict: 'rejected', reason: 'output-mismatch' };

  if (!PROOF_NAME.test(proofName)) return { verdict: 'rejected', reason: 'no-config-input' };
  const mint = stake.tx.body().toCore().mint;
  const proofPolicy = String(args.proofPolicy).toLowerCase();
  const receiptPolicy = args.receiptPolicy ? String(args.receiptPolicy).toLowerCase() : '';
  if (!mintedOnce(mint, proofPolicy, proofName) || (receiptPolicy && !mintedOnce(mint, receiptPolicy, proofName))) {
    return { verdict: 'rejected', reason: 'proof-not-minted' };
  }
  const named = stake.tx.body().inputs().toCore()
    .filter((input) => proofNameOf({ txId: String(input.txId), index: input.index }) === proofName);
  if (named.length !== 1) return { verdict: 'rejected', reason: 'no-config-input' };
  const configRef = { txId: String(named[0].txId).toLowerCase(), index: named[0].index };
  if (configRef.index > 255) return { verdict: 'rejected', reason: 'index-too-large' };

  const configTx = transactionFrom(cbor(configRef.txId), configRef.txId);
  if (!configTx) return { verdict: 'need', txId: configRef.txId };
  const config = provenTxOutput(configTx.cbor, configRef.txId, configRef.index);
  if (!config.output) return { verdict: 'rejected', reason: 'config-no-such-output' };
  const configOut = config.output.toCore();
  if (paymentScriptHash(String(configOut.address)) !== pools.configScriptHash) {
    return { verdict: 'rejected', reason: 'not-config-script' };
  }
  if (!holdsOnePoolNft(configOut.value.assets, pools)) return { verdict: 'rejected', reason: 'not-a-pool' };
  return { verdict: 'verified' };
}
