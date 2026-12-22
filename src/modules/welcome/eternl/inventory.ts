/**
 * Public-only validation for Eternl V2 imports.
 * Accepts only public account data. No file I/O, passwords, network,
 * signature requests, balance queries, or writes to wallet storage.
 */
import { bech32 } from 'bech32';
import { ed25519 } from '@noble/curves/ed25519';
import { Blockchain, Network } from '@/models/types';
import { findDuplicateWallet, type WalletIdentitySource } from '@/db/walletIdentity';

const marker = 'ETERNL_V2:';
const networkNames = new Map([
  ['mainnet', Network.MAINNET],
  ['preprod', Network.PREPROD],
  ['preview', Network.PREVIEW],
]);

/** A shape check only. Never treat the result as proof of origin or integrity. */
export function inspectEnvelope(text: string) {
  if (typeof text !== 'string' || !text.startsWith(marker)) return null;
  const hexLength = text.length - marker.length;
  if (hexLength <= 120 || hexLength % 2 !== 0 || /[^a-f0-9]/i.test(text.slice(marker.length))) return null;
  return { format: 'eternl-v2' as const, packedBytes: hexLength / 2 };
}

type PublicInput =
  | { kind: 'account-export'; value: string }
  | { kind: 'eternl-2.3.5-bridge'; value: string }
  | { kind: 'wallet-account'; value: string };

function normalize(input: PublicInput): string {
  try {
    let bytes: Uint8Array;
    if (typeof input.value !== 'string' || input.value.length > 128) throw Error();
    if (input.kind === 'eternl-2.3.5-bridge') {
      // Specific to Eternl's observed raw hex. Never infer a derivation path.
      if (!/^[a-f0-9]{128}$/i.test(input.value)) throw Error();
      bytes = Uint8Array.from(input.value.match(/../g)!, pair => parseInt(pair, 16));
    } else {
      if (input.kind !== 'account-export' && input.kind !== 'wallet-account') throw Error();
      const { prefix, words } = bech32.decode(input.value, 128);
      if (prefix !== (input.kind === 'account-export' ? 'acct_xvk' : 'xpub')) throw Error();
      bytes = Uint8Array.from(bech32.fromWords(words));
    }
    if (bytes.length !== 64) throw Error();
    const key = ed25519.Point.fromHex(bytes.subarray(0, 32));
    if (key.isSmallOrder() || !key.isTorsionFree()) throw Error();
    return bech32.encode('xpub', bech32.toWords(bytes), 128);
  } catch {
    throw new Error('Invalid public account key');
  }
}

function identify(input: PublicInput, networkId: string, existing: WalletIdentitySource[]) {
  const network = networkNames.get(networkId);
  if (!network) throw new Error('Unsupported network');
  const identity = { chain: Blockchain.CARDANO, network, publicKey: normalize(input) };
  return { ...identity, duplicate: !!findDuplicateWallet(identity, existing), canSign: false as const };
}

/** Network must be confirmed separately. An account key encodes neither network nor index. */
export function previewAccount(
  input: Exclude<PublicInput, { kind: 'wallet-account' }>,
  confirmedNetwork: string,
  existing: WalletIdentitySource[] = []
) {
  if (input.kind !== 'account-export' && input.kind !== 'eternl-2.3.5-bridge') throw new Error('Unsupported source');
  return { ...identify(input, confirmedNetwork, existing), index: null };
}

export interface PublicAccount {
  id: string;
  path: number[];
  pub: string;
  signType: string;
  pubIsAddress?: boolean;
  paymentScript?: unknown;
  stakeScript?: unknown;
  drepScript?: unknown;
  scriptMeta?: unknown;
}

/** A projection of one wallet's two lists. Never pass the original wallet or settings. */
export interface PublicInventory {
  networkId: string;
  signType: string;
  accounts: PublicAccount[];
  details: { account: PublicAccount; settings: { id: string; networkId: string } }[];
}

function routeFor(signType: string) {
  switch (signType) {
    case 'mnemonic':
      return 'restore-software';
    case 'ledger':
    case 'trezor':
    case 'keystone':
      return 'pair-device';
    case 'readonly':
      return 'view-only';
    default:
      return 'unsupported';
  }
}

function scripted(a: PublicAccount) {
  return a.paymentScript != null || a.stakeScript != null || a.drepScript != null || a.scriptMeta != null;
}

/** Call per wallet. Preserve sparse indices. Report missing roots instead of renumbering. */
export function previewInventory(
  source: PublicInventory,
  confirmedNetwork: string,
  existing: WalletIdentitySource[] = []
) {
  if (!networkNames.has(confirmedNetwork) || source.networkId !== confirmedNetwork) throw new Error('Network mismatch');
  const route = routeFor(source.signType);
  if (route === 'unsupported') throw new Error('Unsupported wallet type');
  if (
    !Array.isArray(source.accounts) ||
    !Array.isArray(source.details) ||
    !source.accounts.length ||
    source.accounts.length !== source.details.length
  ) {
    throw new Error('Incomplete account lists');
  }
  const details = new Map(source.details.map(entry => [entry.account.id, entry]));
  const seenKeys = new Set<string>();
  const seenIndices = new Set<number>();
  const accounts = [];
  const skipped: string[] = [];
  for (const a of source.accounts) {
    const entry = details.get(a.id);
    const b = entry?.account;
    if (
      !b ||
      typeof a.id !== 'string' ||
      !a.id ||
      entry.settings?.id !== a.id ||
      entry.settings.networkId !== source.networkId ||
      a.signType !== source.signType ||
      b.signType !== a.signType ||
      b.pub !== a.pub ||
      b.pubIsAddress !== a.pubIsAddress ||
      !Array.isArray(a.path) ||
      !Array.isArray(b.path) ||
      a.path.length !== 3 ||
      b.path.length !== 3 ||
      !a.path.every((part, i) => Number.isInteger(part) && part === b.path[i])
    ) {
      throw new Error('Inconsistent account lists');
    }
    details.delete(a.id);
    if (scripted(a) || scripted(b)) {
      skipped.push('script');
      continue;
    }
    if (a.pubIsAddress) {
      skipped.push('address-only');
      continue;
    }
    const [purpose, coin, index] = a.path;
    if (coin !== 1815 || index < 0 || index >= 2 ** 31) throw new Error('Invalid account path');
    if (purpose === 1854) {
      skipped.push('multisig');
      continue;
    }
    if (purpose !== 1852) {
      skipped.push('unsupported purpose');
      continue;
    }
    const candidate = identify({ kind: 'wallet-account', value: a.pub }, confirmedNetwork, existing);
    if (seenKeys.has(candidate.publicKey) || seenIndices.has(index)) throw new Error('Conflicting account identity');
    seenKeys.add(candidate.publicKey);
    seenIndices.add(index);
    // An Eternl watch account may use a placeholder index of zero.
    accounts.push({ ...candidate, index: route === 'view-only' ? null : index });
  }
  if (details.size) throw new Error('Unmatched account details');
  return {
    route,
    accounts,
    skipped,
    needsAccountZero: route !== 'view-only' && accounts.length > 0 && !seenIndices.has(0),
  };
}
