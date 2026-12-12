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
//  5. every transaction on the walk must hold EXACTLY ONE of N over all its outputs. With a mint
//     of +1 (check 2) value preservation then means no input held N, so a twin of the name
//     (minted through a fake config at idx + 256) can never be spent into a genuine stake; with
//     no mint entry it means exactly one input held exactly one;
//  6. a transaction T with NO mint entry for N (nor for the receipt N): its inputs are read until
//     the first one whose output, per its creating transaction's own bytes, holds N. That output
//     must sit at the deployment's staking script (payment credential `scriptHash`) and hold
//     exactly 1 of N; by 5 it is the only holder, so later inputs are not read. No holder at all
//     is a rejection. The walk then continues at its creating transaction.
//     The inputs a spend redeemer names are read first, then the rest, each group in body order
//     (`scanOrder`). A position sits at the Plutus staking script, and the ledger refuses a
//     transaction that spends a Plutus script input without a spend redeemer for it (redeemers
//     index the inputs sorted by tx id, then index), so in a genuine move the holder is always
//     among the redeemed inputs, and the key or native-script inputs that fund it are never
//     fetched. This only orders the reads: by 5 there is exactly one holder whatever the order,
//     and an input is skipped only after its creating transaction proved it holds no N. The
//     rest are still read when no redeemed input holds N, because the witness set is outside the
//     id: a source could drop a redeemer, and that must not turn into a final rejection;
//  7. a transaction with ANY mint entry for N gets checks 2 to 4 (a burn of N is a rejection);
//  8. a holder the caller accepts as an ancestor (`isAncestor`: an out-ref on a chain it verified
//     for the same deployment, with the same output) ends the walk there: out-refs are immutable;
//  9. at most MAX_TX_READS transactions are read per call. Past that the answer is `paused` with
//     the deepest proven holder (`frontier`), and the caller resumes from it in a later call
//     (`resume`), so a long chain is checked over several calls. `need` carries the frontier too.
//     A move with more inputs before its holder than one call reads is resumed INSIDE it: the
//     frontier then also says how many of that move's inputs (in scan order) were read and held
//     no N (`scanned`), with the sha256 of their out-refs (`scanDigest`). A resumed call skips them
//     only when the digest matches the move's own scan order again (the order depends on the
//     witness set, which a source can change); otherwise it calls `refused` and reads the move
//     from its first input. A skip is never the evidence for a rejection: when none of the
//     inputs after it holds N, the call calls `refused` and reads the move from its first input
//     too, so only a full read of a move's inputs can answer `no-proof-input`. At the position itself (no holder proven yet) such a frontier has
//     `hops` 0. The only final bound is MAX_HOPS moves in all, far above any genuine chain.
//
// Bytes that are not the transaction asked for (undecodable, or hashing to another id) prove
// nothing either way: the answer is `need` that transaction again, never a rejection, because a
// source that serves the wrong bytes says nothing about the chain. The same goes for a
// transaction marked invalid: the is-valid flag is outside the body the id hashes, so a source
// can flip it, and a position that exists on chain came from a valid transaction anyway.
import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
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
  /** A transaction on the walk does not hold exactly one proof token over its outputs. */
  | 'proof-not-single'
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
  /** The input holding the proof token was not at the staking script, or held more than one. */
  | 'proof-input-not-staked'
  /** An input's creating transaction has no output at its index. */
  | 'input-no-such-output'
  /** More than MAX_HOPS moves back to the mint. */
  | 'too-deep';

/** One out-ref on a verified chain, from the position down to the output its mint created. */
export interface ChainLink {
  ref: string;
  output: Cardano.TxOut;
}

/** How far into a move's inputs (in scan order) the reads got, all of them holding no proof token. */
export interface ScanProgress {
  /** Inputs read, from the first in scan order. */
  scanned?: number;
  /** A digest of those inputs' out-refs, so a resumed call skips them only in the same order. */
  scanDigest?: string;
}

/**
 * The deepest proven holder reached: `hops` moves below the position (0: the position itself),
 * and how far into the inputs of its own transaction the walk got.
 */
export interface Frontier extends ChainLink, ScanProgress {
  hops: number;
}

/** Where a call resumes: a frontier an earlier call reported, accepted only if `matches` its output. */
export interface ResumePoint extends ScanProgress {
  ref: string;
  hops: number;
  matches: (output: Cardano.TxOut) => boolean;
  /** Called when the frontier is not used as stored: its output differs, or its scan does not match. */
  refused?: () => void;
}

export type PoolCheck =
  | { verdict: 'verified'; chain: ChainLink[] }
  | { verdict: 'rejected'; reason: PoolRejection }
  /** The bytes of this transaction are needed (missing, or not that transaction). */
  | { verdict: 'need'; txId: string; frontier?: Frontier }
  /** MAX_TX_READS reached this call: resume from `frontier` in a later one. */
  | { verdict: 'paused'; frontier?: Frontier };

/**
 * Moves followed back to the mint, over every call. The most seen on mainnet was 11
 * (2026-12-10); one move per reward add, so 256 is years of weekly adds.
 */
export const MAX_HOPS = 256;
/**
 * Transactions one call reads. A FluidTokens move reads its redeemed inputs up to the position
 * (the config input, then the position), so a call walks about 15 moves before it pauses.
 */
export const MAX_TX_READS = 32;

interface ParsedTx {
  cbor: string;
  tx: Serialization.Transaction;
  body: Cardano.TxBody;
  /** The inputs in the order the walk reads them (`scanOrder`), once worked out. */
  order?: Cardano.TxIn[];
}

/** Parsed transactions, kept between the calls of one check so a re-run does not parse again. */
export type ParsedTxMemo = Map<string, ParsedTx>;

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
function transactionFrom(cbor: string | undefined, txId: string, memo: ParsedTxMemo): ParsedTx | null {
  if (typeof cbor !== 'string' || !cbor) return null;
  const known = memo.get(txId);
  if (known && known.cbor === cbor) return known;
  try {
    const tx = Serialization.Transaction.fromCbor(HexBlob(cbor));
    if (String(tx.getId()).toLowerCase() !== txId) return null;
    const parsed = { cbor, tx, body: tx.body().toCore() };
    memo.set(txId, parsed);
    return parsed;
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

const compareTxIn = (a: Cardano.TxIn, b: Cardano.TxIn): number => {
  const x = String(a.txId).toLowerCase();
  const y = String(b.txId).toLowerCase();
  return x === y ? a.index - b.index : x < y ? -1 : 1;
};

/**
 * `parsed`'s inputs in the order the walk reads them: those a spend redeemer names first, then
 * the rest, each group in body order. A spend redeemer's index counts the inputs as the ledger
 * sorts them (tx id bytes, then index; lowercase hex sorts as the bytes do). A witness set that
 * cannot be read names none, which leaves body order.
 */
function scanOrder(parsed: ParsedTx): Cardano.TxIn[] {
  if (parsed.order) return parsed.order;
  // An input listed twice (a pre-Conway body may) is one input to the ledger, which counts the
  // redeemer indices over the set.
  const seen = new Set<string>();
  const inputs = parsed.body.inputs.filter((i) => {
    const ref = outputRef({ txId: String(i.txId).toLowerCase(), index: i.index });
    if (seen.has(ref)) return false;
    seen.add(ref);
    return true;
  });
  const sorted = [...inputs].sort(compareTxIn);
  const redeemed = new Set<Cardano.TxIn>();
  try {
    for (const redeemer of parsed.tx.witnessSet().redeemers()?.toCore() ?? []) {
      const input = redeemer.purpose === Cardano.RedeemerPurpose.spend ? sorted[redeemer.index] : undefined;
      if (input) redeemed.add(input);
    }
  } catch {
    redeemed.clear();
  }
  parsed.order = [...inputs.filter((i) => redeemed.has(i)), ...inputs.filter((i) => !redeemed.has(i))];
  return parsed.order;
}

/** The sha256 (64 hex) of the first `count` out-refs of `order`. */
export function scanDigestOf(order: readonly Cardano.TxIn[], count: number): string {
  const refs = order.slice(0, count).map((i) => outputRef({ txId: String(i.txId).toLowerCase(), index: i.index }));
  return bytesToHex(sha256(utf8ToBytes(refs.join(','))));
}

const quantityOf = (output: Cardano.TxOut, unit: string): bigint => output.value.assets?.get(unit as Cardano.AssetId) ?? 0n;

const TOO_DEEP: PoolCheck = { verdict: 'rejected', reason: 'too-deep' };

/**
 * Decide whether `position` (as reported) was staked through one of `pools`, following a
 * re-created position back to its mint. `cbor` returns the raw transaction CBOR a source has for a
 * tx id, or undefined; nothing it returns is trusted until it hashes to that id.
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
  /** Whether a proven holder is a remembered ancestor (same deployment, same output). */
  isAncestor?: (link: ChainLink) => boolean;
  /** A frontier reported by an earlier call for this position. */
  resume?: ResumePoint;
  memo?: ParsedTxMemo;
}): PoolCheck {
  const { position, cbor } = args;
  const memo = args.memo ?? new Map();
  const [txIn, reported] = position;
  const proofName = String(args.proofName).toLowerCase();
  const proofPolicy = String(args.proofPolicy).toLowerCase();
  const receiptPolicy = args.receiptPolicy ? String(args.receiptPolicy).toLowerCase() : '';
  const scriptHash = String(args.scriptHash).toLowerCase();
  const proofUnit = `${proofPolicy}${proofName}`;

  let frontier: Frontier | undefined;
  const reads = new Set<string>();
  /** A valid transaction `txId`, or why it cannot be used in this call. */
  const read = (txId: string): ParsedTx | PoolCheck => {
    if (!reads.has(txId) && reads.size >= MAX_TX_READS) return { verdict: 'paused', frontier };
    reads.add(txId);
    const parsed = transactionFrom(cbor(txId), txId, memo);
    // The is-valid flag is outside the body the id hashes: a flipped one proves nothing.
    if (!parsed || !parsed.tx.isValid()) return { verdict: 'need', txId, frontier };
    return parsed;
  };
  const isParsed = (x: ParsedTx | PoolCheck): x is ParsedTx => 'body' in x;
  /** A staked holder: at the staking script with exactly one proof token. */
  const staked = (output: Cardano.TxOut) => paymentScriptHash(String(output.address)) === scriptHash
    && quantityOf(output, proofUnit) === 1n;

  if (!PROOF_NAME.test(proofName)) return { verdict: 'rejected', reason: 'no-config-input' };

  let current: ParsedTx | null = null;
  /** The out-ref whose creating transaction is `current`. */
  let currentLink: ChainLink | null = null;
  let hops = 0;
  /** How far into `current`'s inputs an earlier call got, when its frontier is resumed. */
  let resumedScan: ScanProgress | undefined;
  const chain: ChainLink[] = [];
  const resume = args.resume;
  if (resume && resume.hops > 0) {
    const ref = String(resume.ref).toLowerCase();
    const match = /^([0-9a-f]{64})#(\d+)$/.exec(ref);
    const read1 = match ? read(match[1]) : null;
    if (read1 && !isParsed(read1)) return read1;
    const at = read1 && isParsed(read1) ? read1 : null;
    const output = at && match ? at.body.outputs[Number(match[2])] : undefined;
    if (at && output && staked(output) && resume.matches(output)) {
      current = at;
      currentLink = { ref, output };
      hops = resume.hops;
      chain.push(currentLink);
      frontier = { ref, output, hops };
      resumedScan = resume;
    } else {
      resume.refused?.();
    }
  }
  if (!current) {
    const stakeTxId = String(txIn.txId).toLowerCase();
    const first = read(stakeTxId);
    if (!isParsed(first)) return first;
    const output = first.body.outputs[Number(txIn.index)];
    if (!output) return { verdict: 'rejected', reason: 'no-such-output' };
    if (!sameOutput(reported, output)) return { verdict: 'rejected', reason: 'output-mismatch' };
    current = first;
    currentLink = { ref: outputRef({ txId: stakeTxId, index: Number(txIn.index) }), output };
    chain.push(currentLink);
    // A frontier at the position itself: only its scan of the position's own move is resumed.
    if (resume && resume.hops === 0) {
      if (String(resume.ref).toLowerCase() === currentLink.ref && resume.matches(output)) resumedScan = resume;
      else resume.refused?.();
    }
  }

  for (;;) {
    const { body } = current;
    const held = body.outputs.reduce((sum, output) => sum + quantityOf(output, proofUnit), 0n);
    if (held !== 1n) return { verdict: 'rejected', reason: 'proof-not-single' };
    const mint = body.mint;
    const mintsName = mint?.has(proofUnit as Cardano.AssetId)
      || (receiptPolicy !== '' && mint?.has(`${receiptPolicy}${proofName}` as Cardano.AssetId));
    if (mintsName) {
      const minted = checkMint(body, args.pools, { mint, proofPolicy, receiptPolicy, proofName }, read, isParsed);
      return minted === null ? { verdict: 'verified', chain } : minted;
    }
    if (hops >= MAX_HOPS) return TOO_DEEP;

    // The one input that held the proof token (5): the first one found, in scan order (6).
    const order = scanOrder(current);
    let start = 0;
    if (resumedScan?.scanned) {
      const { scanned, scanDigest } = resumedScan;
      if (scanned > 0 && scanned < order.length && scanDigest === scanDigestOf(order, scanned)) start = scanned;
      else resume?.refused?.();
    }
    resumedScan = undefined;
    const link = currentLink;
    /** The holder among `order[from..]`, null when none holds the token, or why the call stops. */
    const scanFrom = (from: number): { link: ChainLink; tx: ParsedTx } | PoolCheck | null => {
      for (let i = from; i < order.length; i++) {
        // Inputs 0..i-1 were read and hold no proof token: a pause from here keeps that progress.
        if (i > 0 && link) frontier = { ...link, hops, scanned: i, scanDigest: scanDigestOf(order, i) };
        const input = order[i];
        const inputTxId = String(input.txId).toLowerCase();
        const creating = read(inputTxId);
        if (!isParsed(creating)) return creating;
        const spent = creating.body.outputs[input.index];
        if (!spent) return { verdict: 'rejected', reason: 'input-no-such-output' };
        if (quantityOf(spent, proofUnit) === 0n) continue;
        if (!staked(spent)) return { verdict: 'rejected', reason: 'proof-input-not-staked' };
        return { link: { ref: outputRef({ txId: inputTxId, index: input.index }), output: spent }, tx: creating };
      }
      return null;
    };
    let found = scanFrom(start);
    // Inputs skipped on an earlier call's word are not proof that no input held the token: when
    // none of the rest does, the skip is refused and the move read from its first input (a
    // reordered witness set or a planted frontier then costs reads, never a rejection).
    if (found === null && start > 0) {
      resume?.refused?.();
      found = scanFrom(0);
    }
    if (!found) return { verdict: 'rejected', reason: 'no-proof-input' };
    if (!('link' in found)) return found;
    const holder = found;
    // A remembered ancestor: its history down to a reviewed pool was already checked.
    if (args.isAncestor?.(holder.link)) return { verdict: 'verified', chain };
    hops++;
    chain.push(holder.link);
    frontier = { ...holder.link, hops };
    current = holder.tx;
    currentLink = holder.link;
  }
}

/**
 * Checks 2 to 4 on the transaction that minted the proof token: null when it was minted through
 * one of `pools`, otherwise the answer.
 */
function checkMint(
  body: Cardano.TxBody,
  pools: DappStakingPools,
  m: { mint: Cardano.TokenMap | undefined; proofPolicy: string; receiptPolicy: string; proofName: string },
  read: (txId: string) => ParsedTx | PoolCheck,
  isParsed: (x: ParsedTx | PoolCheck) => x is ParsedTx,
): PoolCheck | null {
  if (!mintedOnce(m.mint, m.proofPolicy, m.proofName) || (m.receiptPolicy && !mintedOnce(m.mint, m.receiptPolicy, m.proofName))) {
    return { verdict: 'rejected', reason: 'proof-not-minted' };
  }
  const named = body.inputs
    .filter((input) => proofNameOf({ txId: String(input.txId), index: input.index }) === m.proofName);
  if (named.length !== 1) return { verdict: 'rejected', reason: 'no-config-input' };
  const configRef = { txId: String(named[0].txId).toLowerCase(), index: named[0].index };
  if (configRef.index > 255) return { verdict: 'rejected', reason: 'index-too-large' };

  const configTx = read(configRef.txId);
  if (!isParsed(configTx)) return configTx;
  const configOut = configTx.body.outputs[configRef.index];
  if (!configOut) return { verdict: 'rejected', reason: 'config-no-such-output' };
  if (paymentScriptHash(String(configOut.address)) !== pools.configScriptHash) {
    return { verdict: 'rejected', reason: 'not-config-script' };
  }
  if (!holdsOnePoolNft(configOut.value.assets, pools)) return { verdict: 'rejected', reason: 'not-a-pool' };
  return null;
}
