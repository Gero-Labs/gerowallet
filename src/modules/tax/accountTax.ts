/**
 * An account's History › Tax: which stake address is read, how its stake key proves it, and which
 * other wallets it can be read together with. Pure: the wallet records come in.
 *
 * - The account is its mainnet reward address (`stake1u…`): Nexus's wallet is a stake address and
 *   every address carrying that stake part. Off mainnet, or for any other chain, there is none.
 * - Its stake key proves it (`taxGrants.ts`), by the wallet's own way of signing data. A watch
 *   wallet holds no key, and a Google wallet from before MPC has no HD stake key: neither can.
 * - Read together: the user's other mainnet Cardano accounts, only while this page holds a grant
 *   for them (the worker signs only for the account logged in, so another one is proved from its
 *   own History), and the logged wallet's accepted mainnet vaults (a script stake address needs
 *   no proof). At most `TAX_MAX_WALLETS` with this one.
 */
import { WalletType, type Wallet } from '@/models/types';
import { walletDisplayName } from '@/shared/utils/walletAccount';
import { TAX_MAX_WALLETS } from './taxClient';
import { needsGrant } from './taxGrants';
import type { TaxWallet } from './taxWallets';

export type TaxAccountRecord = Pick<Wallet,
  'id' | 'name' | 'chain' | 'network' | 'type' | 'accountIndex' | 'parentWalletId' | 'stakeAddress'
  | 'encryptionMethod' | 'prfEncryptedPrivateKey' | 'webAuthnCredentialId'>;

/** How the account's stake key signs the proof, or `unavailable`. */
export type TaxProofMethod = 'password' | 'passkey' | 'mpc' | 'ledger' | 'trezor' | 'keystone' | 'unavailable';

const CARDANO = 'Cardano';
const MAINNET = 'mainnet';

/** The network as the tax read names it: `mainnet` is the only one read. */
export function taxNetworkOf(wallet: Pick<Wallet, 'network'> | null | undefined): string | undefined {
  return wallet?.network ? wallet.network.toLowerCase() : undefined;
}

/** True for a Cardano mainnet account. */
export function isTaxMainnetAccount(wallet: Pick<Wallet, 'chain' | 'network'> | null | undefined): boolean {
  return wallet?.chain === CARDANO && taxNetworkOf(wallet) === MAINNET;
}

/**
 * The account's mainnet key stake address: the first of `candidates` that is one (the record's own,
 * then the keys the wallet derived). Undefined off mainnet, or when none is.
 */
export function accountTaxStakeAddress(
  wallet: Pick<Wallet, 'chain' | 'network'> | null | undefined,
  candidates: readonly (string | undefined)[],
): string | undefined {
  if (!isTaxMainnetAccount(wallet)) return undefined;
  return candidates.find((a): a is string => typeof a === 'string' && needsGrant(a));
}

export function taxProofMethod(wallet: TaxAccountRecord | null | undefined): TaxProofMethod {
  if (!wallet || wallet.chain !== CARDANO) return 'unavailable';
  switch (wallet.type) {
    case WalletType.Normal: {
      const prf = wallet.encryptionMethod === 'prf' || (!!wallet.prfEncryptedPrivateKey && !!wallet.webAuthnCredentialId);
      return prf ? 'passkey' : 'password';
    }
    case WalletType.Google:
      return wallet.encryptionMethod === 'mpc' ? 'mpc' : 'unavailable';
    case WalletType.Ledger:
      return 'ledger';
    case WalletType.Trezor:
      return 'trezor';
    case WalletType.Keystone:
      return 'keystone';
    default:
      return 'unavailable';
  }
}

export interface TaxTogether {
  /** What can be read together now. */
  readonly offered: TaxWallet[];
  /** Other mainnet accounts not offered yet, for want of a proof in this page. */
  readonly unproved: number;
}

/**
 * The wallets an account can be read together with: other mainnet Cardano accounts whose stake
 * address `readable` allows (a grant held), then the vaults, at most `TAX_MAX_WALLETS - 1`.
 * `stakeAddressOf` gives an account's mainnet key stake address, or undefined.
 */
export function accountTaxTogether(
  self: Pick<Wallet, 'id'>,
  wallets: readonly TaxAccountRecord[],
  stakeAddressOf: (wallet: TaxAccountRecord) => string | undefined,
  readable: (stakeAddress: string) => boolean,
  vaults: readonly TaxWallet[] = [],
): TaxTogether {
  const offered: TaxWallet[] = [];
  const seen = new Set<string>();
  let unproved = 0;
  const own = wallets.find(w => w.id === self.id);
  const ownStake = own ? stakeAddressOf(own) : undefined;
  if (ownStake) seen.add(ownStake);
  for (const w of wallets) {
    if (w.id === self.id || !isTaxMainnetAccount(w) || w.type === WalletType.Watch) continue;
    const stakeAddress = stakeAddressOf(w);
    if (!stakeAddress || seen.has(stakeAddress)) continue;
    seen.add(stakeAddress);
    if (!readable(stakeAddress)) {
      unproved += 1;
      continue;
    }
    offered.push({ id: `account:${w.id}`, name: walletDisplayName(w, wallets as TaxAccountRecord[]), stakeAddress });
  }
  for (const v of vaults) {
    if (seen.has(v.stakeAddress)) continue;
    seen.add(v.stakeAddress);
    offered.push({ id: `vault:${v.id}`, name: v.name, stakeAddress: v.stakeAddress });
  }
  return { offered: offered.slice(0, TAX_MAX_WALLETS - 1), unproved };
}
