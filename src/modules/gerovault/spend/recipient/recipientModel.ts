/**
 * Who a vault payment goes to (GV-99): a contact, another of the owner's vaults, a `$handle`, or a
 * pasted address. Whatever was typed, the choice is ONE address, fixed when it is picked: a contact
 * edited later or a handle that changes owner never changes the address a proposal pays.
 *
 * Names are this device's labels (a contact's name, a vault's name): shown beside the address,
 * never instead of it, and never sent with the proposal. A handle is resolved through gero-backend's
 * signed handle service, mainnet only, and every co-owner's device resolves it again (GV-102).
 */
import { Cardano } from '@cardano-sdk/core';
import adaHandleApi from '@/api/ada-handle.api';
import { hexToBytes } from '@/shared/gerovault/cbor';
import { decodeAddressBytes } from '@/shared/gerovault/decode/address';
import { readRecipientAddress } from '@/modules/gerovault/spend/buildSpend';
import { VaultSpendError } from '@/modules/gerovault/spend/errors';
import type { KnownVault } from '@/modules/gerovault/spend/review';
import type { VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';

export type RecipientSource =
  | { readonly kind: 'address' }
  | { readonly kind: 'contact'; readonly name: string }
  | { readonly kind: 'vault'; readonly vaultId: string; readonly name?: string }
  | { readonly kind: 'handle'; readonly handle: string; readonly resolvedAtMs: number };

export interface RecipientChoice {
  /** Bech32, checked against the vault's network. The one thing the proposal pays. */
  readonly address: string;
  readonly source: RecipientSource;
  /** Its payment credential is a script that is not one of the owner's vaults. */
  readonly scriptWarning: boolean;
}

/** One recipient field's state: what was typed, and the address picked from it (null until one is). */
export interface RecipientValue {
  entry: string;
  choice: RecipientChoice | null;
}

export type RecipientRefusal =
  | 'unreadable'
  | 'wrong_network'
  | 'self'
  | 'self_handle'
  | 'handle_testnet'
  | 'handle_invalid'
  | 'handle_not_found'
  | 'handle_unreachable';

export class RecipientRefused extends Error {
  readonly refusal: RecipientRefusal;

  constructor(refusal: RecipientRefusal) {
    super(refusal);
    this.name = 'RecipientRefused';
    this.refusal = refusal;
  }
}

export type RecipientContext = Pick<VaultSpendContext, 'networkId' | 'paymentScriptHash'> & {
  readonly knownVaults: readonly KnownVault[];
};

export interface ContactRecord {
  readonly name: string;
  readonly address: string;
  readonly handle?: string;
}

/** A handle as ADA Handle writes it: `$` then 1 to 15 of a-z, 0-9, `.`, `-`, `_`, optionally `@root` (a sub-handle). */
const HANDLE = /^\$[a-z0-9._-]{1,15}(@[a-z0-9._-]{1,15})?$/;

export function looksLikeHandle(text: string): boolean {
  return text.trim().startsWith('$');
}

export function isValidHandle(text: string): boolean {
  return HANDLE.test(text.trim().toLowerCase());
}

/** Text that is meant as an address rather than a name to look up. */
export function looksLikeAddress(text: string): boolean {
  return /^addr(_test)?1[0-9a-z]+$/.test(text.trim());
}

/**
 * The address checked as a vault output: readable, on the vault's network, base or enterprise,
 * and not the vault itself (any stake part: the payment script decides who can spend it).
 */
export function checkRecipient(text: string, context: RecipientContext, source: RecipientSource): RecipientChoice {
  let address: string;
  try {
    address = readRecipientAddress(text, context);
  } catch (error) {
    if (error instanceof VaultSpendError && error.detail === 'network_mismatch') throw new RecipientRefused('wrong_network');
    throw new RecipientRefused('unreadable');
  }
  const view = decodeAddressBytes(hexToBytes(Cardano.Address.fromBech32(address).toBytes()) ?? new Uint8Array(), 'recipient', context.networkId);
  if (view.payment.kind === 'script' && view.payment.hash === context.paymentScriptHash) {
    throw new RecipientRefused(source.kind === 'handle' ? 'self_handle' : 'self');
  }
  const otherVault = context.knownVaults.find(v => v.baseAddressHex === view.hex);
  return { address, source, scriptWarning: view.payment.kind === 'script' && !otherVault };
}

/** The other vault an address is, by its full address. */
export function vaultOf(address: string, knownVaults: readonly KnownVault[]): KnownVault | undefined {
  try {
    const hex = Cardano.Address.fromBech32(address).toBytes();
    return knownVaults.find(v => v.baseAddressHex === hex);
  } catch {
    return undefined;
  }
}

/** The contact saved for exactly this address, if any. */
export function contactOf(address: string, contacts: Readonly<Record<string, ContactRecord>>): ContactRecord | undefined {
  return Object.values(contacts).find(c => c.address === address);
}

export interface RecipientMatch {
  readonly kind: 'contact' | 'vault';
  readonly name: string;
  readonly address: string;
  readonly handle?: string;
  readonly vaultId?: string;
}

/**
 * Contacts and the owner's other vaults that match what was typed: on the name, the handle, or the
 * address's last characters. All of them for an empty query (the Contacts button). Vaults first.
 */
export function matchRecipients(
  query: string,
  contacts: Readonly<Record<string, ContactRecord>>,
  vaults: readonly { readonly vaultId: string; readonly name: string; readonly address: string }[],
  max = 8,
): RecipientMatch[] {
  const q = query.trim().toLowerCase();
  const hit = (name: string, address: string, handle?: string) => !q
    || name.toLowerCase().includes(q)
    || (handle ?? '').toLowerCase().includes(q)
    || (q.length >= 4 && address.toLowerCase().endsWith(q));
  const out: RecipientMatch[] = [
    ...vaults.filter(v => hit(v.name, v.address)).map(v => ({ kind: 'vault' as const, name: v.name, address: v.address, vaultId: v.vaultId })),
    ...Object.values(contacts)
      .filter(c => typeof c.address === 'string' && hit(c.name ?? '', c.address, c.handle))
      .map(c => ({ kind: 'contact' as const, name: c.name, address: c.address, ...(c.handle ? { handle: c.handle } : {}) })),
  ];
  return out.slice(0, max);
}

export interface ResolvedHandle {
  readonly address: string;
  readonly image?: string;
}

/**
 * The address a handle points at now, through gero-backend's signed handle service. Refuses on a
 * testnet (handles are mainnet only), an invalid handle, one that does not exist, or a service
 * that does not answer.
 */
/** The handle service's answer, as much of it as is read. */
export type HandleResponse = { status: number; data?: { resolved_addresses?: { ada?: unknown }; image?: unknown } };

export async function resolveHandle(
  handle: string,
  mainnet: boolean,
  read: (h: string) => Promise<HandleResponse> = h => adaHandleApi.resolve(h),
): Promise<ResolvedHandle> {
  if (!mainnet) throw new RecipientRefused('handle_testnet');
  const text = handle.trim().toLowerCase();
  if (!isValidHandle(text)) throw new RecipientRefused('handle_invalid');
  let response: HandleResponse;
  try {
    response = await read(text.slice(1));
  } catch (error) {
    const status = (error as { response?: { status?: number } })?.response?.status;
    throw new RecipientRefused(status === 404 ? 'handle_not_found' : 'handle_unreachable');
  }
  const address = response.data?.resolved_addresses?.ada;
  if (response.status !== 200 || typeof address !== 'string' || address === '') throw new RecipientRefused('handle_not_found');
  return { address, ...(typeof response.data?.image === 'string' ? { image: response.data.image } : {}) };
}

/** i18n keys of the refusals, under the field. */
export const RECIPIENT_REFUSAL_KEYS: Readonly<Record<RecipientRefusal, string>> = {
  unreadable: 'gerovault.recipient.error.unreadable',
  wrong_network: 'gerovault.recipient.error.wrongNetwork',
  self: 'gerovault.recipient.error.self',
  self_handle: 'gerovault.recipient.error.selfHandle',
  handle_testnet: 'gerovault.recipient.error.handleTestnet',
  handle_invalid: 'gerovault.recipient.error.handleInvalid',
  handle_not_found: 'gerovault.recipient.error.handleNotFound',
  handle_unreachable: 'gerovault.recipient.error.handleUnreachable',
};
