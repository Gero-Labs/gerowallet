/**
 * Bitcoin PSBT (Partially Signed Bitcoin Transaction) Builder
 *
 * Builds unsigned PSBTs for Bitcoin transactions that can be signed by:
 * - Software wallets (private key signing)
 * - Hardware wallets (Ledger, Trezor, Keystone)
 * - Multi-signature wallets (future support)
 */

import * as bitcoin from 'bitcoinjs-lib';
import { assertFeeRateWithinLimits, assertFeeWithinLimits, spendableUtxos } from './bitcoinSendGuards';
import { HDKey } from '@scure/bip32';
import type { IUnifiedUtxo, IOutput, IBuildTxParams, IUnsignedTx } from '@/chains/common/interfaces';
import { selectCoins, CoinSelectionStrategy, calculateTxSize, outputExtraVbytes } from './bitcoinCoinSelection';
import { antiFeeSniping, type SnipingInput, type TipForLocktime } from './antiFeeSniping';

/** The unsigned PSBT in the three forms callers use. */
export interface BitcoinPsbtRaw {
  psbt: bitcoin.Psbt;
  hex: string;
  base64: string;
}

export type BitcoinUnsignedTx = IUnsignedTx<BitcoinPsbtRaw>;

/**
 * PSBT build options
 */
export interface PsbtBuildOptions {
  /** Fee rate in satoshis per vbyte */
  feeRate: number;

  /** Change address (required if change output will be created) */
  changeAddress: string;

  /** Where the change address sits in `account`, so a signer and Speed up know the output as change */
  changeAt?: Pick<ChangeAddress, 'chain' | 'index'>;

  /** Coin selection strategy */
  strategy?: CoinSelectionStrategy;

  /** Sequence number for inputs (default: 0xfffffffd for RBF) */
  sequence?: number;

  /** Locktime (default: 0) */
  locktime?: number;

  /**
   * Anti-fee-sniping from the chain tip, chosen once the inputs are known (BIP-326: a
   * locktime, or for Taproot coins sometimes one input's relative lock). Replaces `locktime`.
   */
  antiFeeSniping?: AntiFeeSnipingContext;

  /** Enable Replace-By-Fee (RBF) */
  rbfEnabled?: boolean;

  /** The account whose keys spend the inputs, for their derivation metadata (improves signing accuracy) */
  account?: PsbtAccount;
}

/** What a send's anti-fee-sniping fields are chosen from (antiFeeSniping.ts). */
export interface AntiFeeSnipingContext {
  tip: TipForLocktime | null;
  now: number;
  /** A number in [0, 1), as `Math.random` returns (tests fix it). */
  random?: () => number;
  /**
   * False keeps the locktime: a Payjoin proposal must give every input one sequence
   * (payjoinChecks.ts), so one input's relative lock would refuse it. Default true.
   */
  relativeLock?: boolean;
}

/**
 * The height of the block holding a coin, from the sync server's status (Esplora shape),
 * or null when it is unconfirmed or the status does not say.
 */
export function utxoBlockHeight(utxo: IUnifiedUtxo): number | null {
  if (!utxo.confirmed) return null;
  const status = (utxo.raw as { status?: { block_height?: unknown } } | null | undefined)?.status;
  const height = status?.block_height;
  return typeof height === 'number' && Number.isSafeInteger(height) && height > 0 ? height : null;
}

/**
 * The account an input's key belongs to, as PSBT derivation metadata names it (BIP174).
 * Hardware signers recognise an input as theirs by the master fingerprint and full path.
 */
export interface PsbtAccount {
  /** Account xpub, m/purpose'/coinType'/account' */
  xpub: string;
  /** That account's full path, e.g. m/84'/1'/0' */
  path: string;
  /** The wallet's master key fingerprint (8 hex characters), when Gero knows it */
  masterFingerprint?: string;
}

/** One of the account's own addresses, for the change of a send. */
export interface ChangeAddress {
  address: string;
  chain: 0 | 1;
  index: number;
}

/**
 * BIP174 has no "unknown" master fingerprint: zero is the usual placeholder, which no
 * device claims as its own.
 */
const UNKNOWN_MASTER_FINGERPRINT = Buffer.alloc(4);

/**
 * Get Bitcoin network object
 */
export function getBitcoinNetwork(network: string): bitcoin.Network {
  switch (network.toLowerCase()) {
    case 'mainnet':
      return bitcoin.networks.bitcoin;
    case 'testnet':
    case 'preprod':
    case 'preview':
      return bitcoin.networks.testnet;
    default:
      throw new Error(`Unknown Bitcoin network: ${network}`);
  }
}

/** A PSBT input as `Psbt.addInput` takes it */
type PsbtInputData = Parameters<bitcoin.Psbt['addInput']>[0];

/**
 * Whether `script` pays a Taproot (P2TR) output: OP_1 followed by a 32-byte key
 */
export function isTaprootScript(script: Uint8Array): boolean {
  return script.length === 34 && script[0] === bitcoin.opcodes['OP_1'] && script[1] === 0x20;
}

/**
 * Convert IUnifiedUtxo to PSBT input format
 * Includes witness UTXO data required for SegWit signing
 * Optionally adds derivation metadata for correct key derivation during signing:
 * bip32Derivation, or for a Taproot input its internal key and tapBip32Derivation
 * (BIP371), since bitcoinjs-lib refuses bip32Derivation on a Taproot input
 */
export function utxoToPsbtInput(
  utxo: IUnifiedUtxo,
  network: bitcoin.Network,
  sequence: number,
  account?: PsbtAccount
): PsbtInputData {
  // Convert hex string to Buffer
  const txidBuffer = Buffer.from(utxo.txHash, 'hex').reverse(); // Reverse for little-endian

  // Create witness UTXO (required for SegWit P2WPKH)
  const witnessUtxo = {
    script: bitcoin.address.toOutputScript(utxo.address, network),
    value: Number(utxo.value), // PSBT expects number, not bigint
  };

  const input: PsbtInputData = {
    hash: txidBuffer,
    index: utxo.index,
    witnessUtxo,
    sequence,
  };

  // Add the derivation metadata if we have derivation info and the account: the wallet's
  // master fingerprint and the key's full path from the master key
  if (account && utxo.derivationChain !== undefined && utxo.derivationIndex !== undefined) {
    try {
      Object.assign(input, keyPathOf(witnessUtxo.script, account, utxo.derivationChain, utxo.derivationIndex));
    } catch (e) {
      console.warn('Failed to add bip32Derivation to PSBT input:', e);
    }
  }

  return input;
}

type KeyPath = Pick<PsbtInputData, 'bip32Derivation' | 'tapInternalKey' | 'tapBip32Derivation'>;

/** The key and full path of the account's address at `chain`/`index`, as a PSBT input or output names it. */
function keyPathOf(script: Uint8Array, account: PsbtAccount, chain: number, index: number): KeyPath {
  const masterFingerprint = /^[0-9a-f]{8}$/i.test(account.masterFingerprint ?? '')
    ? Buffer.from(account.masterFingerprint!, 'hex')
    : UNKNOWN_MASTER_FINGERPRINT;
  const path = `${account.path}/${chain}/${index}`;
  const { publicKey } = HDKey.fromExtendedKey(account.xpub).derive(`m/${chain}/${index}`);
  if (!publicKey) return {};
  if (!isTaprootScript(script)) return { bip32Derivation: [{ masterFingerprint, pubkey: Buffer.from(publicKey), path }] };
  // BIP86 key-path output: the x-only child key is its internal key
  const internalKey = Buffer.from(publicKey.subarray(1, 33));
  return { tapInternalKey: internalKey, tapBip32Derivation: [{ masterFingerprint, pubkey: internalKey, path, leafHashes: [] }] };
}

/**
 * The change output of a send. It names its key path: that is how a hardware wallet knows it as
 * change and does not list it as a payment, and how Speed up knows it later (replacementTx.ts).
 */
export function changeOutput(
  change: string | ChangeAddress,
  value: number,
  network: bitcoin.Network,
  account?: PsbtAccount,
): { script: Buffer; value: number } & KeyPath {
  const script = bitcoin.address.toOutputScript(typeof change === 'string' ? change : change.address, network);
  return { script, value, ...(typeof change !== 'string' && account && keyPathOf(script, account, change.chain, change.index)) };
}

/**
 * Build unsigned PSBT from selected UTXOs and outputs
 *
 * @param params Transaction build parameters
 * @param network Bitcoin network (Mainnet/Testnet)
 * @param options PSBT build options
 * @returns Unsigned transaction with PSBT
 */
export function buildPsbt(
  params: IBuildTxParams,
  network: string,
  options: PsbtBuildOptions
): BitcoinUnsignedTx {
  const bitcoinNetwork = getBitcoinNetwork(network);

  // Validate inputs
  if (!params.utxos || params.utxos.length === 0) {
    throw new Error('No UTXOs provided for transaction building');
  }

  if (!params.outputs || params.outputs.length === 0) {
    throw new Error('No outputs provided for transaction building');
  }

  // OX Agent: [javascript-authorization-security] Refuses a fee rate outside the wallet's signing limits
  assertFeeRateWithinLimits(options.feeRate);

  // Perform coin selection over the UTxOs a send may spend (small coins that may
  // hold inscriptions or runes stay out on mainnet: bitcoinSendGuards.ts).
  const selection = selectCoins(
    spendableUtxos(params.utxos, network),
    params.outputs,
    options.feeRate,
    options.changeAddress,
    options.strategy || CoinSelectionStrategy.ACCUMULATIVE
  );

  // Determine sequence number for inputs
  // 0xfffffffd (4294967293) = RBF enabled (BIP 125)
  // 0xfffffffe (4294967294) = RBF disabled, locktime enabled
  // 0xffffffff (4294967295) = RBF disabled, locktime disabled
  const sequence = options.sequence !== undefined
    ? options.sequence
    : (options.rbfEnabled !== false ? 0xfffffffd : 0xfffffffe);

  // One source for the locktime: a fixed one, or one chosen from the tip, never both
  if (options.antiFeeSniping && options.locktime) {
    throw new Error('Give a locktime or anti-fee-sniping, not both');
  }
  // Anti-fee-sniping (BIP-326) needs the inputs, so it is chosen after coin selection. Only
  // the default RBF sequence may become one input's relative lock: a caller's own stays.
  const sniping = options.antiFeeSniping
    ? antiFeeSniping(
      options.antiFeeSniping.tip,
      selection.selectedUtxos.map((utxo): SnipingInput => ({
        taproot: isTaprootScript(bitcoin.address.toOutputScript(utxo.address, bitcoinNetwork)),
        height: utxoBlockHeight(utxo),
      })),
      options.antiFeeSniping.now,
      options.antiFeeSniping.relativeLock !== false && options.sequence === undefined && sequence === 0xfffffffd,
      options.antiFeeSniping.random,
    )
    : null;
  const locktime = sniping ? sniping.locktime : options.locktime || 0;
  // A locktime binds only while an input is not final: refuse one it would not bind
  if (locktime > 0 && sequence === 0xffffffff) {
    throw new Error('A locktime needs inputs that are not final');
  }

  // Create PSBT
  const psbt = new bitcoin.Psbt({ network: bitcoinNetwork });

  // Set transaction version (2 = supports BIP68 relative timelocks)
  psbt.setVersion(2);

  // Set locktime if specified (inputs are not final, checked above, so it binds)
  if (locktime > 0) {
    psbt.setLocktime(locktime);
  }

  // Add inputs from selected UTXOs
  for (const [i, utxo] of selection.selectedUtxos.entries()) {
    // A relative lock in blocks (BIP-68) is below 0xfffffffd, so it still signals RBF
    const inputSequence = sniping?.relative?.input === i ? sniping.relative.sequence : sequence;
    const input = utxoToPsbtInput(utxo, bitcoinNetwork, inputSequence, options.account);
    psbt.addInput(input);
  }

  // Add recipient outputs
  for (const output of params.outputs) {
    psbt.addOutput({
      address: output.address,
      value: Number(output.value), // PSBT expects number
    });
  }

  // Add change output if needed
  if (selection.changeAmount > BigInt(0)) {
    const change = options.changeAt ? { address: options.changeAddress, ...options.changeAt } : options.changeAddress;
    psbt.addOutput(changeOutput(change, Number(selection.changeAmount), bitcoinNetwork, options.account));
  }

  // Validate transaction balance
  const inputTotal = selection.selectedUtxos.reduce(
    (sum, utxo) => sum + utxo.value,
    BigInt(0)
  );
  const outputTotal = params.outputs.reduce(
    (sum, output) => sum + output.value,
    BigInt(0)
  );
  const changeTotal = selection.changeAmount;
  const calculatedTotal = outputTotal + changeTotal + selection.fee;

  if (inputTotal !== calculatedTotal) {
    throw new Error(
      `Transaction balance mismatch: inputs=${inputTotal}, outputs+change+fee=${calculatedTotal}`
    );
  }
  assertFeeWithinLimits(selection.fee);

  // Get PSBT hex for storage/transmission
  const psbtHex = psbt.toHex();
  const psbtBase64 = psbt.toBase64();

  // Create unsigned transaction result
  const unsignedTx: BitcoinUnsignedTx = {
    raw: {
      psbt,           // bitcoinjs-lib PSBT object
      hex: psbtHex,   // Hex encoding (for storage)
      base64: psbtBase64, // Base64 encoding (for QR codes, hardware wallets)
    },
    fee: selection.fee,
    inputs: selection.selectedUtxos,
    outputs: [
      ...params.outputs,
      // Add change output to outputs list if created
      ...(selection.changeAmount > BigInt(0)
        ? [{ address: options.changeAddress, value: selection.changeAmount }]
        : []),
    ],
  };

  return unsignedTx;
}

/**
 * Build PSBT for a simple send transaction
 *
 * @param utxos Available UTXOs
 * @param recipientAddress Recipient Bitcoin address
 * @param amount Amount to send in satoshis
 * @param change Change address, with its place in the account when known
 * @param feeRate Fee rate in sat/vB
 * @param network Bitcoin network
 * @param account The account spending the UTXOs, for the inputs' derivation metadata
 * @param locktime The transaction's locktime, 0 for none, or the tip to choose anti-fee-sniping
 *   fields from once the inputs are known (antiFeeSniping.ts, BIP-326)
 * @returns Unsigned transaction with PSBT
 */
export function buildSimpleSendPsbt(
  utxos: IUnifiedUtxo[],
  recipientAddress: string,
  amount: bigint,
  change: string | ChangeAddress,
  feeRate: number,
  network: string,
  account?: PsbtAccount,
  locktime: number | AntiFeeSnipingContext = 0,
): BitcoinUnsignedTx {
  const outputs: IOutput[] = [
    {
      address: recipientAddress,
      value: amount,
    },
  ];

  const changeAddress = typeof change === 'string' ? change : change.address;
  const params: IBuildTxParams = {
    outputs,
    utxos,
    changeAddress,
    feeRate,
  };

  const options: PsbtBuildOptions = {
    feeRate,
    changeAddress,
    ...(typeof change !== 'string' && { changeAt: { chain: change.chain, index: change.index } }),
    rbfEnabled: true, // Enable RBF by default
    account,
    ...(typeof locktime === 'number' ? { locktime } : { antiFeeSniping: locktime }),
  };

  return buildPsbt(params, network, options);
}

/**
 * Build PSBT for "send all" transaction (sweep wallet)
 *
 * @param utxos Available UTXOs
 * @param recipientAddress Recipient Bitcoin address
 * @param feeRate Fee rate in sat/vB
 * @param network Bitcoin network
 * @returns Unsigned transaction with PSBT
 */
export function buildSendAllPsbt(
  utxos: IUnifiedUtxo[],
  recipientAddress: string,
  feeRate: number,
  network: string
): BitcoinUnsignedTx {
  const bitcoinNetwork = getBitcoinNetwork(network);
  assertFeeRateWithinLimits(feeRate);

  // Use all confirmed UTXOs a send may spend (bitcoinSendGuards.ts)
  const confirmedUtxos = spendableUtxos(utxos.filter((utxo) => utxo.confirmed), network);

  if (confirmedUtxos.length === 0) {
    throw new Error('No confirmed UTXOs available');
  }

  // Calculate total input value
  const inputTotal = confirmedUtxos.reduce((sum, utxo) => sum + utxo.value, BigInt(0));

  // Estimate fee (all inputs, 1 output, no change)
  const psbtTemp = new bitcoin.Psbt({ network: bitcoinNetwork });

  // Add all inputs to estimate size
  for (const utxo of confirmedUtxos) {
    const input = utxoToPsbtInput(utxo, bitcoinNetwork, 0xfffffffd);
    psbtTemp.addInput(input);
  }

  // Add dummy output for size calculation
  psbtTemp.addOutput({
    address: recipientAddress,
    value: 1000, // Dummy value
  });

  // Extract transaction to get size
  // Note: This won't work without signatures, so we'll estimate manually
  const estimatedVsize = calculateTxSize(confirmedUtxos.length, 1, outputExtraVbytes(recipientAddress));
  const fee = BigInt(Math.ceil(estimatedVsize * feeRate));

  // Calculate amount to send (all inputs minus fee)
  const sendAmount = inputTotal - fee;

  if (sendAmount <= BigInt(0)) {
    throw new Error('Insufficient funds to cover fee');
  }
  assertFeeWithinLimits(fee);

  // Build PSBT with exact amount
  const psbt = new bitcoin.Psbt({ network: bitcoinNetwork });
  psbt.setVersion(2);

  // Add all inputs
  for (const utxo of confirmedUtxos) {
    const input = utxoToPsbtInput(utxo, bitcoinNetwork, 0xfffffffd);
    psbt.addInput(input);
  }

  // Add single output with all funds minus fee
  psbt.addOutput({
    address: recipientAddress,
    value: Number(sendAmount),
  });

  const psbtHex = psbt.toHex();
  const psbtBase64 = psbt.toBase64();

  const unsignedTx: BitcoinUnsignedTx = {
    raw: {
      psbt,
      hex: psbtHex,
      base64: psbtBase64,
    },
    fee,
    inputs: confirmedUtxos,
    outputs: [{ address: recipientAddress, value: sendAmount }],
  };

  return unsignedTx;
}

/**
 * Parse PSBT from hex string
 *
 * @param psbtHex PSBT in hexadecimal format
 * @param network Bitcoin network
 * @returns Parsed PSBT object
 */
export function parsePsbtFromHex(psbtHex: string, network: string): bitcoin.Psbt {
  const bitcoinNetwork = getBitcoinNetwork(network);
  return bitcoin.Psbt.fromHex(psbtHex, { network: bitcoinNetwork });
}

/** A PSBT given as hex or base64. */
export function parseBitcoinPsbt(value: string, network: string): bitcoin.Psbt {
  const opts = { network: getBitcoinNetwork(network) };
  return /^[\da-f]+$/i.test(value) ? bitcoin.Psbt.fromHex(value, opts) : bitcoin.Psbt.fromBase64(value, opts);
}

/**
 * The address input `i` spends from, read from the previous output its PSBT data carries
 */
export function spentAddress(psbt: bitcoin.Psbt, i: number, network: bitcoin.Network): string | undefined {
  const input = psbt.data.inputs[i];
  try {
    const script = input.witnessUtxo?.script
      ?? (input.nonWitnessUtxo && bitcoin.Transaction.fromBuffer(input.nonWitnessUtxo).outs[psbt.txInputs[i].index]?.script);
    return script ? bitcoin.address.fromOutputScript(script, network) : undefined;
  } catch {
    return undefined; // no standard address script
  }
}

/**
 * Parse PSBT from base64 string
 *
 * @param psbtBase64 PSBT in base64 format
 * @param network Bitcoin network
 * @returns Parsed PSBT object
 */
export function parsePsbtFromBase64(psbtBase64: string, network: string): bitcoin.Psbt {
  const bitcoinNetwork = getBitcoinNetwork(network);
  return bitcoin.Psbt.fromBase64(psbtBase64, { network: bitcoinNetwork });
}

/**
 * Extract transaction details from PSBT
 *
 * @param psbt PSBT object
 * @returns Transaction details
 */
export function extractPsbtDetails(psbt: bitcoin.Psbt): {
  inputCount: number;
  outputCount: number;
  fee: bigint;
  totalInput: bigint;
  totalOutput: bigint;
} {
  const inputs = psbt.data.inputs;
  const outputs = psbt.txOutputs;

  // Calculate total input value
  let totalInput = BigInt(0);
  for (const input of inputs) {
    if (input.witnessUtxo) {
      totalInput += BigInt(input.witnessUtxo.value);
    }
  }

  // Calculate total output value
  let totalOutput = BigInt(0);
  for (const output of outputs) {
    totalOutput += BigInt(output.value);
  }

  const fee = totalInput - totalOutput;

  return {
    inputCount: inputs.length,
    outputCount: outputs.length,
    fee,
    totalInput,
    totalOutput,
  };
}

/**
 * Validate PSBT structure and balances
 *
 * @param psbt PSBT object
 * @throws Error if PSBT is invalid
 */
export function validatePsbt(psbt: bitcoin.Psbt): void {
  const details = extractPsbtDetails(psbt);

  if (details.inputCount === 0) {
    throw new Error('PSBT has no inputs');
  }

  if (details.outputCount === 0) {
    throw new Error('PSBT has no outputs');
  }

  if (details.fee < BigInt(0)) {
    throw new Error(`PSBT has negative fee: ${details.fee}`);
  }

  if (details.totalInput === BigInt(0)) {
    throw new Error('PSBT has zero input value');
  }

  if (details.totalOutput === BigInt(0)) {
    throw new Error('PSBT has zero output value');
  }

  if (details.totalInput < details.totalOutput) {
    throw new Error('PSBT inputs are less than outputs (negative fee)');
  }
}

/**
 * Combine multiple signed PSBTs (for multi-sig or partial signing)
 *
 * @param psbt Base PSBT
 * @param signedPsbts Array of signed PSBTs to combine
 * @returns Combined PSBT
 */
export function combinePsbts(psbt: bitcoin.Psbt, signedPsbts: bitcoin.Psbt[]): bitcoin.Psbt {
  const combined = psbt.clone();

  for (const signedPsbt of signedPsbts) {
    combined.combine(signedPsbt);
  }

  return combined;
}

/**
 * Finalize PSBT after all signatures are added
 * Extracts the final signed transaction
 *
 * @param psbt Signed PSBT
 * @returns Final transaction hex and txid
 */
export function finalizePsbt(psbt: bitcoin.Psbt): {
  txHex: string;
  txId: string;
} {
  // Finalize all inputs (add witness/scriptSig)
  psbt.finalizeAllInputs();

  // Extract final transaction
  const tx = psbt.extractTransaction();
  const txHex = tx.toHex();
  const txId = tx.getId();

  return { txHex, txId };
}
