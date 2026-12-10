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
// FluidTokens also RE-CREATES positions (rewards added): a later transaction spends the position
// and pays the same proof token back to the staking script, minting nothing. Such a position is
// followed back to its mint, one hash-proven out-ref at a time, never by its name alone (names
// collide: consByteString wraps idx, so (txid, i) and (txid, i + 256) give the same name):
//  5. a transaction T that has NO mint entry for the proof token N (nor for the receipt N) must
//     spend exactly one input whose output, per its creating transaction's own bytes, holds N; that
//     output must sit at the deployment's staking script (payment credential `scriptHash`) and
//     hold exactly 1 of N. Zero holders (a token from nowhere) or two (one could be a fake twin)
//     is a rejection. The walk then continues at that input's creating transaction;
//  6. a transaction with ANY mint entry for N gets checks 2 to 4 (a burn of N is a rejection);
//  7. an input out-ref the caller remembers as an ancestor of a position already verified for the
//     same deployment, holding N, ends the walk there (out-refs are immutable, so its history is
//     the one already checked). The other inputs are still read: there must be no second holder;
//  8. at most MAX_HOPS moves and MAX_TX_READS distinct transactions per check. Beyond either the
//     answer is the final `too-deep`: the history of an out-ref never changes, so asking again
//     could only read the same transactions again.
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
import { outputRef, sameOutput } from '@/shared/utils/provenInputs';
import type { DappStakingPools } from '@/utils/dappStakingDeployments';

/** Why a position is not from one of the reviewed pools. Final for the reported UTxO. */
export type PoolRejection =
  /** The transaction has no output at the reported index. */
  | 'no-such-output'
  /** The transaction's output is not the reported UTxO (address or value). */
  | 'output-mismatch'
  /** The transaction minted (or burned) the proof token, but not exactly one (and one receipt). */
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
  | 'not-a-pool'
  /** A transaction that did not mint the proof token spent no input holding it. */
  | 'no-proof-input'
  /** A transaction that did not mint the proof token spent more than one input holding it. */
  | 'many-proof-inputs'
  /** The input holding the proof token was not at the staking script, or held more than one. */
  | 'proof-input-not-staked'
  /** An input's creating transaction has no output at its index. */
  | 'input-no-such-output'
  /** More than MAX_HOPS moves, or more than MAX_TX_READS transactions, back to the mint. */
  | 'too-deep';

/** One out-ref on a verified chain, from the position down to the output its mint created. */
export interface ChainLink {
  ref: string;
  output: Cardano.TxOut;
}

export type PoolCheck =
  | { verdict: 'verified'; chain: ChainLink[] }
  | { verdict: 'rejected'; reason: PoolRejection }
  /** The bytes of this transaction are needed (missing, or not that transaction). */
  | { verdict: 'need'; txId: string };

/** Re-created positions followed back to the mint: the most seen on mainnet was 11 (2026-12-10). */
export const MAX_HOPS = 16;
/**
 * Distinct transactions one check reads. A FluidTokens move spends the position, the config UTxO
 * and a few wallet inputs, so a hop reads about four: 11 moves read about 46.
 */
export const MAX_TX_READS = 64;

/** Parsed transactions, kept between the calls of one check so a re-run does not parse again. */
export type ParsedTxMemo = Map<string, { cbor: string; tx: Serialization.Transaction }>;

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
function transactionFrom(cbor: string | undefined, txId: string, memo?: ParsedTxMemo): Serialization.Transaction | null {
  if (typeof cbor !== 'string' || !cbor) return null;
  const known = memo?.get(txId);
  if (known && known.cbor === cbor) return known.tx;
  try {
    const tx = Serialization.Transaction.fromCbor(HexBlob(cbor));
    if (String(tx.getId()).toLowerCase() !== txId) return null;
    memo?.set(txId, { cbor, tx });
    return tx;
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

/** Output `index` of a valid transaction, or undefined when it created none there. */
function outputAt(tx: Serialization.Transaction, index: number): Cardano.TxOut | undefined {
  return tx.body().outputs()[index]?.toCore();
}

const TOO_DEEP: PoolCheck = { verdict: 'rejected', reason: 'too-deep' };

/**
 * Decide whether `position` (as reported) was staked through one of `pools`, following a
 * re-created position back to its mint. `cbor` returns the raw transaction CBOR a source has for a
 * tx id, or undefined; nothing it returns is trusted until it hashes to that id. `ancestor`
 * returns the proof token name the caller remembers for an out-ref on a chain it verified for
 * this deployment, or undefined.
 */
export function checkPoolPosition(args: {
  position: Cardano.Utxo;
  proofName: string;
  pools: DappStakingPools;
  /** The deployment's proof token policy: the stake must have minted the position's token. */
  proofPolicy: string;
  /** The deployment's receipt policy, when it has one: minted under the same name. */
  receiptPolicy?: string;
  /** The deployment's staking script: where every earlier holder of the proof token must sit. */
  scriptHash: string;
  cbor: (txId: string) => string | undefined;
  ancestor?: (ref: string) => string | undefined;
  memo?: ParsedTxMemo;
}): PoolCheck {
  const { position, cbor, memo } = args;
  const [txIn, reported] = position;
  const proofName = String(args.proofName).toLowerCase();
  const proofPolicy = String(args.proofPolicy).toLowerCase();
  const receiptPolicy = args.receiptPolicy ? String(args.receiptPolicy).toLowerCase() : '';
  const scriptHash = String(args.scriptHash).toLowerCase();
  const proofUnit = `${proofPolicy}${proofName}`;

  const reads = new Set<string>();
  /** A valid transaction `txId`, or why it cannot be used yet. */
  const read = (txId: string): Serialization.Transaction | PoolCheck => {
    reads.add(txId);
    if (reads.size > MAX_TX_READS) return TOO_DEEP;
    const tx = transactionFrom(cbor(txId), txId, memo);
    // The is-valid flag is outside the body the id hashes: a flipped one proves nothing.
    if (!tx || !tx.isValid()) return { verdict: 'need', txId };
    return tx;
  };

  const stakeTxId = String(txIn.txId).toLowerCase();
  const first = read(stakeTxId);
  if (!(first instanceof Serialization.Transaction)) return first;
  const output = outputAt(first, Number(txIn.index));
  if (!output) return { verdict: 'rejected', reason: 'no-such-output' };
  if (!sameOutput(reported, output)) return { verdict: 'rejected', reason: 'output-mismatch' };
  if (!PROOF_NAME.test(proofName)) return { verdict: 'rejected', reason: 'no-config-input' };

  const chain: ChainLink[] = [{ ref: outputRef({ txId: stakeTxId, index: Number(txIn.index) }), output }];
  let tx = first;
  for (let hops = 0; ; hops++) {
    const mint = tx.body().toCore().mint;
    const mintsName = mint?.has(proofUnit as Cardano.AssetId)
      || (receiptPolicy !== '' && mint?.has(`${receiptPolicy}${proofName}` as Cardano.AssetId));
    if (mintsName) {
      const minted = checkMint(tx, args.pools, { mint, proofPolicy, receiptPolicy, proofName }, read);
      return minted === null ? { verdict: 'verified', chain } : minted;
    }
    if (hops >= MAX_HOPS) return TOO_DEEP;

    // Which inputs held the proof token. Every input is read: a second holder must be seen.
    let holder: { ref: string; txId: string; output?: Cardano.TxOut } | null = null;
    let holders = 0;
    for (const input of tx.body().inputs().toCore()) {
      const inputTxId = String(input.txId).toLowerCase();
      const ref = outputRef({ txId: inputTxId, index: input.index });
      if (args.ancestor?.(ref) === proofName) {
        holders++;
        holder = { ref, txId: inputTxId };
        continue;
      }
      const creating = read(inputTxId);
      if (!(creating instanceof Serialization.Transaction)) return creating;
      const spent = outputAt(creating, input.index);
      if (!spent) return { verdict: 'rejected', reason: 'input-no-such-output' };
      const qty = spent.value.assets?.get(proofUnit as Cardano.AssetId) ?? 0n;
      if (qty === 0n) continue;
      holders++;
      holder = { ref, txId: inputTxId, output: spent };
    }
    if (holders === 0 || !holder) return { verdict: 'rejected', reason: 'no-proof-input' };
    if (holders > 1) return { verdict: 'rejected', reason: 'many-proof-inputs' };
    // A remembered ancestor: its history down to a reviewed pool was already checked.
    if (!holder.output) return { verdict: 'verified', chain };
    if (paymentScriptHash(String(holder.output.address)) !== scriptHash
      || holder.output.value.assets?.get(proofUnit as Cardano.AssetId) !== 1n) {
      return { verdict: 'rejected', reason: 'proof-input-not-staked' };
    }
    chain.push({ ref: holder.ref, output: holder.output });
    const next = read(holder.txId);
    if (!(next instanceof Serialization.Transaction)) return next;
    tx = next;
  }
}

/**
 * Checks 2 to 4 on the transaction that minted the proof token: null when it was minted through
 * one of `pools`, otherwise the answer.
 */
function checkMint(
  tx: Serialization.Transaction,
  pools: DappStakingPools,
  m: { mint: Cardano.TokenMap | undefined; proofPolicy: string; receiptPolicy: string; proofName: string },
  read: (txId: string) => Serialization.Transaction | PoolCheck,
): PoolCheck | null {
  if (!mintedOnce(m.mint, m.proofPolicy, m.proofName) || (m.receiptPolicy && !mintedOnce(m.mint, m.receiptPolicy, m.proofName))) {
    return { verdict: 'rejected', reason: 'proof-not-minted' };
  }
  const named = tx.body().inputs().toCore()
    .filter((input) => proofNameOf({ txId: String(input.txId), index: input.index }) === m.proofName);
  if (named.length !== 1) return { verdict: 'rejected', reason: 'no-config-input' };
  const configRef = { txId: String(named[0].txId).toLowerCase(), index: named[0].index };
  if (configRef.index > 255) return { verdict: 'rejected', reason: 'index-too-large' };

  const configTx = read(configRef.txId);
  if (!(configTx instanceof Serialization.Transaction)) return configTx;
  const configOut = outputAt(configTx, configRef.index);
  if (!configOut) return { verdict: 'rejected', reason: 'config-no-such-output' };
  if (paymentScriptHash(String(configOut.address)) !== pools.configScriptHash) {
    return { verdict: 'rejected', reason: 'not-config-script' };
  }
  if (!holdsOnePoolNft(configOut.value.assets, pools)) return { verdict: 'rejected', reason: 'not-a-pool' };
  return null;
}
