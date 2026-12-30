/**
 * Bitcoin over WalletConnect (Reown's bip122 methods): what each request answers, or what the user
 * is asked and how the approval becomes the answer. `background.ts` supplies the wallet, the
 * approval screens and the network.
 *
 * A session belongs to the wallet's first address (0/0), which never changes. The addresses its
 * coins move through are told apart, by `getAccountAddresses` and `bip122_addressesChanged`.
 */
import * as bitcoin from 'bitcoinjs-lib';
import { MAX_MESSAGE_BYTES } from '@/chains/bitcoin/bitcoinMessage';
import { getBitcoinNetwork, spentAddress } from '@/chains/bitcoin/bitcoinPsbtBuilder';
import { assertApprovedPsbt } from '@/chains/bitcoin/psbtApproval';
import { parsePsbt } from '@/chains/bitcoin/psbtReview';

/** One entry of the address list. `publicKey` is this path's own key, never the account key. */
export interface WcBitcoinAddress {
  address: string;
  publicKey: string;
  path: string;
  intention: 'payment';
}

export interface WcBitcoinDeps {
  /** The first address (0/0): the session's account */
  baseAddress: string;
  addressType: string;
  network: string;
  hardware: boolean;
  isOwn(address: string): boolean;
  /** Bitcoin is under maintenance: nothing that can spend is prepared or signed */
  underMaintenance(): Promise<boolean>;
  addresses(): Promise<WcBitcoinAddress[]>;
  /** The unsigned PSBT of a payment, built as Send builds it */
  preparePayment(recipientAddress: string, amount: string): Promise<string>;
  /** Sends it. `psbtHex` keeps a payment Gero built, so it can be sped up. */
  broadcast(txHex: string, psbtHex?: string): Promise<string>;
}

export type WcBitcoinPlan =
  | { kind: 'answer'; result: unknown }
  | { kind: 'error'; code: number; message: string }
  | {
    kind: 'approve';
    portMethod: 'btcSignPsbt' | 'btcSignMessage';
    payload: Record<string, unknown>;
    /** Turns what the approval screen returned into the dApp's answer */
    finish(approved: unknown): Promise<unknown>;
  };

const UNAUTHORIZED = 4100;
const UNSUPPORTED = 4200;
const INVALID_PARAMS = -32602;

const refuse = (code: number, message: string): WcBitcoinPlan => ({ kind: 'error', code, message });

export async function planWcBitcoinRequest(method: string, rawParams: unknown, deps: WcBitcoinDeps): Promise<WcBitcoinPlan> {
  const params = (rawParams && typeof rawParams === 'object' ? rawParams : {}) as Record<string, unknown>;
  const { account } = params;
  // A request naming an account this wallet does not own is never answered
  if (account !== undefined && (typeof account !== 'string' || !deps.isOwn(account))) {
    return refuse(UNAUTHORIZED, 'Unauthorized: the account is not the one connected to this session');
  }
  if ((method === 'signPsbt' || method === 'sendTransfer') && await deps.underMaintenance()) {
    return refuse(UNAUTHORIZED, 'Bitcoin is under maintenance in Gero. Open Gero to check, then try again');
  }
  switch (method) {
    case 'getAccountAddresses': {
      const { intentions } = params;
      const wanted = !Array.isArray(intentions) || !intentions.length || intentions.includes('payment');
      return { kind: 'answer', result: wanted ? await deps.addresses() : [] };
    }
    case 'signPsbt': return planSignPsbt(params, deps);
    case 'signMessage': return planSignMessage(params, deps);
    case 'sendTransfer': return planTransfer(params, deps);
    default: return refuse(UNSUPPORTED, `Method not supported: ${method}`);
  }
}

function planSignPsbt(params: Record<string, unknown>, deps: WcBitcoinDeps): WcBitcoinPlan {
  let requested: bitcoin.Psbt;
  try {
    if (typeof params['psbt'] !== 'string' || !params['psbt']) throw new Error('No PSBT');
    requested = parsePsbt(params['psbt'], deps.network);
  } catch {
    return refuse(INVALID_PARAMS, 'psbt must be a base64 PSBT');
  }
  const signInputs = params['signInputs'] ?? [];
  if (!Array.isArray(signInputs)) return refuse(INVALID_PARAMS, 'signInputs must be a list');
  // An empty list means what no list does: every input of the wallet
  const listed: unknown[] | null = signInputs.length ? signInputs : null;
  const asked = listed && new Set(listed.map((entry) => (entry as { index?: unknown } | null)?.index));
  if (listed && ![...asked!].every((i) => Number.isInteger(i) && !!requested.data.inputs[i as number] && isOwnInput(requested, i as number, deps))) {
    return refuse(INVALID_PARAMS, 'signInputs must name inputs of this wallet');
  }
  if (!requested.data.inputs.some((_, i) => isOwnInput(requested, i, deps))) return refuse(INVALID_PARAMS, 'No input belongs to this wallet');
  const broadcast = params['broadcast'] === true;
  if (broadcast && !requested.data.inputs.every((input, i) => (asked ? asked.has(i) : isOwnInput(requested, i, deps)) || isSigned(input))) {
    return refuse(INVALID_PARAMS, 'broadcast needs every input to be signed');
  }
  const psbtHex = requested.toHex();
  return {
    kind: 'approve',
    portMethod: 'btcSignPsbt',
    payload: { psbtHex, options: { autoFinalized: false, ...(listed && { toSignInputs: listed }) }, broadcast },
    finish: async (approved) => {
      const signed = approvedPsbt(psbtHex, approved, deps.network);
      // A hardware device signs every input of its own: give back only what was asked for
      if (asked) signed.data.inputs.forEach((_, i) => { if (!asked.has(i)) signed.data.inputs[i] = requested.data.inputs[i]; });
      const psbt = signed.toBase64();
      // Not kept for Speed up: Gero cannot know what may change in a transaction a dApp built
      return broadcast ? { psbt, txid: await deps.broadcast(finalTransaction(signed)) } : { psbt };
    },
  };
}

function planSignMessage(params: Record<string, unknown>, deps: WcBitcoinDeps): WcBitcoinPlan {
  if (deps.hardware) return refuse(UNSUPPORTED, 'This hardware wallet cannot sign messages in Gero');
  const { message, protocol = 'ecdsa' } = params;
  const address = params['address'] ?? params['account'] ?? deps.baseAddress;
  if (typeof message !== 'string') return refuse(INVALID_PARAMS, 'message must be text');
  if (new TextEncoder().encode(message).length > MAX_MESSAGE_BYTES) return refuse(INVALID_PARAMS, 'message is too long');
  if (typeof address !== 'string' || !deps.isOwn(address)) return refuse(UNAUTHORIZED, 'Unauthorized: the address is not in this wallet');
  if (protocol !== 'ecdsa' && protocol !== 'bip322') return refuse(INVALID_PARAMS, 'protocol must be ecdsa or bip322');
  if (protocol === 'bip322' && deps.addressType === 'legacy') return refuse(UNSUPPORTED, 'BIP-322 is not supported for a legacy address');
  return {
    kind: 'approve',
    portMethod: 'btcSignMessage',
    payload: { message, type: protocol === 'bip322' ? 'bip322-simple' : 'ecdsa', address },
    finish: async (approved) => {
      if (typeof approved !== 'string' || !approved) throw new Error('No signature');
      return { address, signature: Buffer.from(approved, 'base64').toString('hex') };
    },
  };
}

async function planTransfer(params: Record<string, unknown>, deps: WcBitcoinDeps): Promise<WcBitcoinPlan> {
  const { recipientAddress, memo } = params;
  const amount = String(params['amount']);
  // Never sent without it: a swap or deposit with no memo can lose the money
  if (memo !== undefined && memo !== null && memo !== '') return refuse(UNSUPPORTED, 'A memo is not supported');
  if (typeof recipientAddress !== 'string' || !recipientAddress) return refuse(INVALID_PARAMS, 'recipientAddress is missing');
  if (!/^[1-9]\d{0,15}$/.test(amount)) return refuse(INVALID_PARAMS, 'amount must be satoshis');
  // `changeAddress` is not used: change always goes to a fresh address of this wallet
  let psbtHex: string;
  try {
    psbtHex = await deps.preparePayment(recipientAddress, amount);
  } catch {
    // OX Agent: [javascript-sensitive-data-protection] the dApp gets a fixed text, never the wallet's own error
    return refuse(UNAUTHORIZED, 'The payment could not be prepared: check the address, the amount and the balance');
  }
  return {
    kind: 'approve',
    portMethod: 'btcSignPsbt',
    payload: { psbtHex, options: { autoFinalized: false }, broadcast: true, payment: true },
    finish: async (approved) => ({
      txid: await deps.broadcast(finalTransaction(approvedPsbt(psbtHex, approved, deps.network)), psbtHex),
    }),
  };
}

type PsbtInput = bitcoin.Psbt['data']['inputs'][number];
const isFinal = (input: PsbtInput) => !!(input.finalScriptSig || input.finalScriptWitness);
const isSigned = (input: PsbtInput) => isFinal(input) || !!input.partialSig?.length || !!input.tapKeySig || !!input.tapScriptSig?.length;

function isOwnInput(psbt: bitcoin.Psbt, index: number, deps: WcBitcoinDeps): boolean {
  const address = spentAddress(psbt, index, getBitcoinNetwork(deps.network));
  return !!address && deps.isOwn(address);
}

/** The signed PSBT the approval screen returned, only if it is the transaction that was asked for. */
function approvedPsbt(requestedHex: string, approved: unknown, network: string): bitcoin.Psbt {
  if (typeof approved !== 'string' || !approved) throw new Error('No signed transaction');
  assertApprovedPsbt(requestedHex, approved);
  return parsePsbt(approved, network);
}

function finalTransaction(signed: bitcoin.Psbt): string {
  const psbt = signed.clone();
  psbt.data.inputs.forEach((input, i) => { if (!isFinal(input)) psbt.finalizeInput(i); });
  return psbt.extractTransaction().toHex();
}

/**
 * Tells sessions the address list when the wallet's coins changed (`bip122_addressesChanged`).
 * What was last told is kept in memory, so a new worker tells each session once.
 */
export function addressAnnouncer(emit: (topic: string, addresses: WcBitcoinAddress[]) => Promise<void>) {
  const told = new Map<string, string>();
  return {
    async announce(topics: readonly string[], addresses: WcBitcoinAddress[], outpoints: readonly string[]): Promise<void> {
      const state = JSON.stringify([addresses, [...outpoints].sort()]);
      for (const topic of topics) {
        const before = told.get(topic);
        if (before === state) continue;
        told.set(topic, state);
        try {
          await emit(topic, addresses);
        } catch {
          // Not delivered: the next change of the coins, or the next sync, tries again
          if (told.get(topic) === state) told.delete(topic);
        }
      }
    },
  };
}
