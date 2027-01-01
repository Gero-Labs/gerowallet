import { Collectible, Token } from '@/models/send-flow.types';

const HARDENED = 2147483648;

const WalletType = {
  Trezor: 'Trezor',
  Ledger: 'Ledger',
  Keystone: 'Keystone',
  Normal: 'Normal',
  Google: 'Google',
  // Dev-only read-only wallet watching a user-supplied address (no keys).
  // Creation UI is gated to dev builds; the type itself must exist in all
  // builds so a dev-profile DB carrying one doesn't break a prod build.
  Watch: 'Watch',
};

type WalletTypeValue = typeof WalletType[keyof typeof WalletType];

export interface Wallet {
  order?: number;
  isFavorite?: boolean;
  categoryId?: string | null;
  /** Added from an import and not yet pointed at in the wallet list (the list shows a dot). */
  newlyAdded?: boolean;
  baseAddress?: string;
  stakeAddress?: string;
  id: number;
  name: string;
  chain: string;
  network: string;
  icon?: string;
  type?: WalletTypeValue;
  addressType?: string; // Version 15+: 'legacy' | 'segwit' | 'taproot' (Bitcoin) | 'shelley' (Cardano)
  // PRF Encryption Support (Version 14+)
  encryptedPrivateKey?: string;
  encryptedMnemonic?: string;
  encryptionMethod?: 'password' | 'prf' | 'mpc'; // Encryption method for wallet keys
  prfEncryptedPrivateKey?: string; // Private key encrypted with PRF (hex)
  prfEncryptedMnemonic?: string; // Mnemonic encrypted with PRF (hex)
  /** Recovery material stays with the source wallet. This parent has no mnemonic to display. */
  recoverySource?: 'eternl';
  /** Commit the identity before initializing its separate settings database. */
  pendingWalletDefaults?: boolean;
  webAuthnCredentialId?: string; // WebAuthn credential ID (base64)
  /**
   * Where that credential lives, as the authenticator reported it at
   * registration ("internal" for Windows Hello / Touch ID, "usb" for a security
   * key, "hybrid" for a phone).
   *
   * Replayed in `allowCredentials` so the browser prompts for the RIGHT
   * authenticator. Without it Chrome cannot tell an on-device passkey from one
   * on a phone and offers all of them, which is what put a phone / security-key
   * picker in front of Windows Hello users. Undefined for wallets registered
   * before this was recorded — those keep the picker rather than being told to
   * look somewhere the credential may not be.
   */
  webAuthnTransports?: AuthenticatorTransport[];
  mpcPrfSaltId?: string; // MPC passkey PRF salt id (stable, non-secret)
  prfSpendingPassword?: string; // Optional spending password hash (PBKDF2-HMAC-SHA512)
  publicKey?: string; // Account xpub (bech32)
  /**
   * HD account `publicKey` was derived at (m/1852'/1815'/accountIndex'). Absent on
   * every record created before multi-account support, which are account 0. Read it
   * through resolveAccountIndex() (src/shared/utils/walletAccount.ts), which refuses
   * a value the wallet cannot sign for. Non-indexed: no schema bump.
   */
  accountIndex?: number;
  /**
   * Set on an account other than #0: the id of the account-#0 record of the same
   * device or seed, which the wallet list groups it under. Non-indexed.
   */
  parentWalletId?: number;
  /**
   * Set by the GeroWalletDatabase v17 upgrade on Midnight wallets that may have
   * been marked backed up without the user confirming the phrase (#1333), and
   * cleared at login by applyPendingBackupRecheck(). Non-indexed: no new index.
   */
  backupRecheckPending?: boolean;
  /**
   * Set by the GeroWalletDatabase v18 upgrade on Midnight wallets it moved from
   * the retired Stagenet to Preview (issue 1453), and cleared at login by
   * applyPendingPreviewMove(), which drops the old chain's local state. Holds
   * the Stagenet unshielded address that state was scoped by. Non-indexed.
   */
  previewMovePending?: { stagenetUnshielded: string };
  /**
   * Keystone (Cardano and Bitcoin): the firmware version the device reported when it was
   * paired, e.g. "3.2.0". Firmware 1.7.2 and later report it; older firmware answers with
   * a fixed "1.1.0", which keystoneFirmwareVersion() does not record. A Keystone paired
   * before Gero recorded it, or a Bitcoin account exported as a lone crypto-hdkey, has
   * none. Pairing the same device again is refused but refreshes it on every Keystone record
   * of that seed (createNewHardwareWallet), so a Keystone updated since it was paired can
   * report its new version. Two Keystones holding one seed share it: it is the version the
   * one last paired reported. Non-indexed: no schema bump.
   */
  firmwareVersion?: string;
  /**
   * Trezor Cardano wallets: Connect's derivation type the wallet was paired with
   * (LEDGER 0, ICARUS 1, ICARUS_TREZOR 2), named on every Cardano call to the device.
   * Absent on a wallet paired before it was stored (issue 1495), which was paired with
   * ICARUS_TREZOR: read it only through trezorDerivationOf(). Non-indexed: no schema bump.
   */
  trezorDerivationType?: number;
  userId?: string; // Google `sub` for Google/MPC wallets (NOT email)
  mpcDeviceShare?: string; // AES-encrypted encoded device share (non-indexed)
  mpcDeviceShareNext?: string; // Staged next device share during crash-safe re-split (non-indexed)
  watchAddress?: string; // Watch wallets only: the watched base address (no keys)
}

export type NetworkScheme = {
  blockchain: string;
  network: string;
};

const Theme = {
  GERO: 'gero',
};

const purpose = {
  hdwallet: 1852,
  minting: 1855,
  multisig: 1854,
  voting: 1694,
};

const coin_type = {
  cardano: 1815,
  midnight: 2400,
};

const CoreAddressTypes = {
  CARDANO_LEGACY: 0,
  CARDANO_BASE: 1,
  CARDANO_PTR: 2,
  CARDANO_ENTERPRISE: 3,
  CARDANO_REWARD: 4,
  /**
   * Note: we store Shelley addresses as the full payload (not just payment key)
   * since it's easier to extract a key from a payload then the inverse
   *
   * This also matches how the remote works as it has to return the full payload
   * so we can tell the address type
   */
  JORMUNGANDR_SINGLE: 1_00,
  JORMUNGANDR_GROUP: 1_01,
  JORMUNGANDR_ACCOUNT: 1_02,
  JORMUNGANDR_MULTISIG: 1_03,
  ERGO_P2PK: 2_00,
  ERGO_P2SH: 2_01,
  ERGO_P2S: 2_02,
};

const WalletTypePurpose = {
  BIP44: HARDENED + 44,
  CIP1852: HARDENED + purpose.hdwallet,
};

const CoinTypes = {
  CARDANO: HARDENED + coin_type.cardano, // HARD_DERIVATION_START + 1815;
  ERGO: HARDENED + 429, // HARD_DERIVATION_START + 429;
  BITCOIN: HARDENED + 0, // HARD_DERIVATION_START + 0 (Bitcoin BIP44 coin type);
  MIDNIGHT: HARDENED + coin_type.midnight, // HARD_DERIVATION_START + 2400 (Midnight BIP44 coin type)
  SOLANA: HARDENED + 501, // SLIP-44 coin type 501 (src/chains/solana/solanaPaths.ts)
};

const BIP44_SCAN_SIZE = 20;

const ChainDerivations = {
  EXTERNAL: 0,
  INTERNAL: 1,
  CHIMERIC_ACCOUNT: 2,
  DREP: 3,
  CONSTITUTIONAL_COMMITTEE_COLD: 4,
  CONSTITUTIONAL_COMMITTEE_HOT: 5,
};

enum Provider {
  UNDEFINED,
  KOIOS,
  BLOCKFROST,
  YACI,
  BLOCKSTREAM,
  NEXUS,
}

const Blockchain = {
  CARDANO: 'Cardano',
  BITCOIN: 'Bitcoin',
  MIDNIGHT: 'Midnight',
  // Gated by `isSolanaEnabled` (default off). The key is the Gero Sync wire name ('SOLANA').
  SOLANA: 'Solana',
};

const Network = {
  MAINNET: 'Mainnet',
  PREVIEW: 'Preview',
  PREPROD: 'Preprod',
  TESTNET: 'Testnet',
  // Solana-only. Solana mainnet uses MAINNET; no Cardano network carries this name.
  DEVNET: 'Devnet',
  MUSASHI: 'Musashi',
};

const ERROR = {
  accessDenied: 'Access denied',
  wrongPassword: 'Wrong password',
  txTooBig: 'Transaction too big',
  txNotPossible: 'Transaction not possible',
  storeNotEmpty: 'Storage key is already set',
  onlyOneAccount: 'Only one account exist in the wallet',
  fullMempool: 'fullMempool',
  submit: 'submit',
};

export type Cardano = {
  [key: string]: {
    name: string;
    icon: string;
    apiVersion: string;
    enable: (extensions?: Extensions) => Promise<WalletInstance>;
    isEnabled: () => Promise<boolean>;
    supportedExtensions: Extension[];
  };
};
export type TransactionSignatureRequest = {
  cbor: string;
  partialSign: boolean;
};

export type DataSignature = {
  signature: string;
  key: string;
};

export type Paginate = {
  page: number;
  limit: number;
};

export type PaginateError = {
  maxSize: number;
};

export type CollateralParams = {
  amount: string | number;
};

export type WalletInstance = {
  experimental: ExperimentalFeatures;
  getBalance(): Promise<string>;
  // The extensions enabled for this instance (CIP-30 api.getExtensions). Decided
  // per enable() call, so it is not the same list as supportedExtensions.
  getExtensions(): Promise<Extension[]>;
  getChangeAddress(): Promise<string>;
  getNetworkId(): Promise<number>;
  getRewardAddresses(): Promise<string[]>;
  getUnusedAddresses(): Promise<string[]>;
  getUsedAddresses(paginate: Paginate | undefined): Promise<string[]>;
  getUtxos(amount: string | undefined): Promise<string[] | undefined>;
  signData(address: string, payload: string): Promise<DataSignature>;
  signTx(tx: string, partialSign: boolean): Promise<string>;
  signTxs?(txs: TransactionSignatureRequest[]): Promise<string[]>;
  signTxs?(txs: string[], partialSign: boolean): Promise<string[]>;
  submitTx(tx: string): Promise<string>;
};
export type ExperimentalFeatures = {
  getCollateral(): Promise<string[] | undefined>;
  signTxs?(txs: TransactionSignatureRequest[]): Promise<string[]>;
  signTxs?(txs: string[], partialSign: boolean): Promise<string[]>;
};
export type Extension = {
  cip: number;
};
export type Extensions = {
  extensions: Extension[];
};

const Currency = {
  AUD: { short: 'aud', description: 'Australian Dollar', symbol: 'A$' },
  CAD: { short: 'cad', description: 'Canadian Dollar', symbol: 'C$' },
  EUR: { short: 'eur', description: 'Euro', symbol: '€' },
  GBP: { short: 'gbp', description: 'Sterling', symbol: '£' },
  USD: { short: 'usd', description: 'United States Dollar', symbol: '$' },
  ILS: { short: 'ils', description: 'Israeli Shekel', symbol: '₪' },
  JPY: { short: 'jpy', description: 'Japanese Yen', symbol: '¥' },
  // Not a fiat: amounts in plain ADA
  ADA: { short: 'ada', description: 'Cardano', symbol: '₳' },
};

export type Asset = {
  unit: string;
  quantity: string;
};

export const TX = {
  invalid_hereafter: 3600 * 2, //2h from current slot
};

export type TxOutput = {
  recipientAddress: string;
  value: string;
  tokens?: UTxO[];
};

export type Withdrawal = {
  address: string;
  amount: string;
};

export const DEFAULT_TTL: number = 14400;

export type Proof = {
  pi_a: string[];
  pi_b: string[][];
  pi_c: string[];
  protocol: string;
  curve: string;
};

export type UTxO = {
  tx_hash: string;
  tx_index: number;
  payment_addr: {
    bech32: string;
  };
  asset_list: {
    policy_id: string;
    asset_name: string;
    quantity: string;
  }[];
  reference_script: {
    hash: string;
    size: number;
    type: string;
    bytes: string;
    value: unknown;
  };
  stake_addr: string;
  datum_hash: string;
  inline_datum: {
    bytes: string;
    value: unknown;
  };
  value: string;
};

export type Tip = {
  time: number;
  height: number;
  hash: string;
  slot: number;
  epoch: number;
  epoch_slot: number;
  slot_leader: string;
  size: number;
  tx_count: number;
  output: string;
  fees: string;
  block_vrf: string;
  previous_block: string;
  next_block: string;
  confirmations: number;
};

export type { WalletTypeValue };

export {
  purpose,
  HARDENED,
  CoreAddressTypes,
  WalletType,
  Theme,
  WalletTypePurpose,
  CoinTypes,
  BIP44_SCAN_SIZE,
  ChainDerivations,
  Provider,
  Blockchain,
  Network,
  ERROR,
  Currency,
  coin_type,
};

// ============================================================================
// WALLET UI TYPES - Component Props and Interfaces
// ============================================================================

// Component Props Types
export interface ButtonProps {
  text: string;
  disabled?: boolean;
  loading?: boolean;
  onClick?: () => void;
}

export interface FeatureCardProps {
  icon: 'conversion' | 'global' | 'track';
  title: string;
  description: string;
}

export interface ModalProps {
  open: boolean;
  onClose?: () => void;
}

// Section Types
export interface SectionProps {
  className?: string;
  children?: unknown;
}

// Legacy Transaction Type (for backward compatibility)
export interface Transaction {
  id: number;
  date: string;
  name: string;
  avatarText?: string;
  icon?: string;
  amount: string;
  category: string;
  categoryClass: string;
  categoryDotClass: string;
}

export interface ExchangeRate {
  id: number;
  pair: string;
  value: string;
  currency: string;
  icon: string;
  change: string;
  trend: 'positive' | 'negative';
  trendIcon: string;
}

export interface Activity {
  id: number;
  type: string;
  cryptoAmount: string;
  fiatAmount: string;
  date: string;
  status: string;
}

export interface Key {
  address?: string;
  cred: string;
  path: string;
  used?: boolean;
}

export interface Keys {
  ccCold: Key[];
  ccHot: Key[];
  change: Key[];
  drep105: Key[];
  drep129: Key[];
  payment: Key[];
  script: Key[];
  stake: Key[];
}

// Pagination interfaces
export interface PaginationMeta {
  page: number;
  total_items: number;
  per_page: number;
  total_pages: number;
}

export interface PaginatedResponse<T> {
  items: T[];
  meta: PaginationMeta;
}

export interface PaginationParams {
  page?: number;
  per_page?: number;
  search?: string;
  hide_saturated?: boolean;
  pledge_met?: boolean;
  sort_by?: string;
  sort_direction?: string;
}

export interface Contact {
  name: string;
  address: string;
  handle?: string;
}

export interface SendData {
  selectedTokens: (Token & { balance?: string | number; name?: string; img?: string })[];
  selectedCollectibles: Record<string, Collectible & { unit: string }>;
  recipientAddress: string;
  selectedWallet: Wallet | Record<string, never>;
  minAda: number;
  adaShortage: number;
}
