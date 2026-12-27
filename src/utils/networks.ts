import { Blockchain, Network, Provider } from '@/models/types';
import { SLOTS_PER_EPOCH } from '@/shared/utils/transaction';
import {
  CIP113_ALLOWED_NETWORKS,
  CIP113_BASE_MAINNET as CIP113_DEPLOYMENTS_MAINNET,
  CIP113_BASE_PREPROD as CIP113_DEPLOYMENTS_PREPROD,
  CIP113_BASE_PREVIEW as CIP113_DEPLOYMENTS_PREVIEW,
  CIP113_GLOBAL_MAINNET as CIP113_GLOBAL_DEPLOYMENTS_MAINNET,
  CIP113_GLOBAL_PREPROD as CIP113_GLOBAL_DEPLOYMENTS_PREPROD,
  CIP113_GLOBAL_PREVIEW as CIP113_GLOBAL_DEPLOYMENTS_PREVIEW,
  CIP113_REGISTRY_MAINNET as CIP113_REGISTRY_DEPLOYMENTS_MAINNET,
  CIP113_REGISTRY_PREPROD as CIP113_REGISTRY_DEPLOYMENTS_PREPROD,
  CIP113_REGISTRY_PREVIEW as CIP113_REGISTRY_DEPLOYMENTS_PREVIEW,
  CIP113_SEND_ALLOWED_NETWORKS,
  CIP113_TRANSFER_MAINNET as CIP113_TRANSFER_DEPLOYMENTS_MAINNET,
  CIP113_TRANSFER_PREPROD as CIP113_TRANSFER_DEPLOYMENTS_PREPROD,
  CIP113_TRANSFER_PREVIEW as CIP113_TRANSFER_DEPLOYMENTS_PREVIEW,
} from '@/utils/cip113Deployments';
import {
  NFT_MARKET_ALLOWED_NETWORKS,
  NFT_MARKET_DEPLOYMENTS_MAINNET as NFT_MARKET_LISTED_MAINNET,
  NFT_MARKET_DEPLOYMENTS_PREPROD as NFT_MARKET_LISTED_PREPROD,
  type NftMarketDeployment,
} from '@/utils/nftMarketDeployments';
import {
  DAPP_STAKING_MAINNET as DAPP_STAKING_LISTED_MAINNET,
  DAPP_STAKING_PREPROD as DAPP_STAKING_LISTED_PREPROD,
  DAPP_STAKING_PREVIEW as DAPP_STAKING_LISTED_PREVIEW,
  validDappStakingDeployments,
  type DappStakingDeployment,
} from '@/utils/dappStakingDeployments';
import cardanoBlueLogo from '@/assets/svg/cardano-blue.svg';
import cardanoSvg from '@/assets/svg/cardano.svg';
import midnightLogo from '@/assets/svg/midnight.svg';
import bitcoinLogo from '@/assets/bitcoin-logo.svg';
import solanaLogo from '@/assets/svg/solana.svg';

/** Solana entries share everything but their network, title and ticker. Every feature is off until it's built. */
function solanaNetwork(network: string, title: string, networkId: number, ticker: string): NetworkInfo {
  return {
    icon: solanaLogo,
    // The Solana gradient avatar (assets solanaSvg, iconResolver 'solana').
    iconColor: 'solana',
    title,
    blockchain: Blockchain.SOLANA,
    network,
    // Ledger, Trezor and Keystone (chains/solana/solanaHardwarePolicy.ts).
    supportedHardware: true,
    networkId,
    currencySymbol: ticker,
    currencyTicker: ticker,
    currencyName: network === Network.MAINNET ? 'Solana' : 'Solana Devnet',
    currencyDescription: 'Solana Native Currency',
    currencyImage: solanaLogo,
    protocolParams: {
      min_fee_a: 0,
      min_fee_b: 0,
      max_tx_size: 1232,
      min_utxo_value: '0',
      key_deposit: '0',
      pool_deposit: '0',
      max_val_size: 0,
      price_mem: 0,
      price_step: 0,
      coins_per_utxo_size: '0',
    },
    geroPool: '',
    defaultProvider: Provider.UNDEFINED,
    cashbackSupport: false,
    stakingSupport: false,
    governanceSupport: false,
    daoSupport: false,
    // Off until the Solana send flow exists: every other send path is Cardano/Bitcoin-shaped.
    transactionSupport: false,
    swapSupport: false,
    buySupport: false,
    perpetualsSupport: false,
    geroCardSupport: false,
    goMiningSupport: false,
    ordinalsSupport: false,
    thorchainSupport: false,
    lightningSupport: false,
    networkParams: {
      networkMagic: 0,
    },
  };
}

export interface NetworkInfo {
  icon: string;
  iconColor: string;  // Wallet icon color for this blockchain
  title: string;
  blockchain: string;
  network: string;
  comingSoon?: boolean;  // Network shown but not yet selectable
  testnetNote?: string;  // i18n key: what this testnet is good for, shown where a wallet's network is chosen
  supportedHardware: boolean;
  networkId: number;
  currencySymbol: string;
  currencyTicker: string;
  currencyName: string;
  currencyDescription: string;
  currencyImage: string;
  protocolParams: {
    min_fee_a: number;
    min_fee_b: number;
    max_tx_size: number;
    min_utxo_value: string;
    key_deposit: string;
    pool_deposit: string;
    max_val_size: number;
    price_mem: number;
    price_step: number;
    coins_per_utxo_size: string;
  },
  geroPool: string;
  defaultProvider: Provider;
  cashbackSupport: boolean;
  stakingSupport: boolean;
  governanceSupport: boolean;
  daoSupport: boolean;
  transactionSupport: boolean;
  swapSupport: boolean;
  buySupport: boolean;
  perpetualsSupport: boolean;
  geroCardSupport: boolean;
  goMiningSupport: boolean;
  ordinalsSupport: boolean;
  thorchainSupport: boolean;
  lightningSupport: boolean;
  // CIP-113 `programmable_logic_base` script hashes. A list so a rollover can overlap;
  // superseded deployments are removed on testnets and retained on mainnet until they
  // drain (see cip113Deployments.ts). Empty means CIP-113 is
  // unavailable on this network, and it fails closed.
  programmableLogicBaseScriptHashes?: string[];
  // CIP-113 registry node policies: only a policy minted as a node NFT under one of these is
  // a CIP-113 token (see cip113Deployments.ts). Empty means nothing is ever registered.
  cip113RegistryPolicyIds?: string[];
  // CIP-113 `programmable_logic_global` stake scripts, withdrawn in every transfer.
  cip113GlobalScriptHashes?: string[];
  // CIP-113 core `transfer` stake scripts. Empty where Gero's Send is unsupported.
  cip113TransferScriptHashes?: string[];
  // Gero NFT market listing-contract deployments, newest version first (see
  // nftMarketDeployments.ts). Empty means the market is unavailable on this network.
  nftMarketDeployments?: readonly NftMarketDeployment[];
  // dApp staking contracts whose staked tokens are shown, display only (see
  // dappStakingDeployments.ts). Empty means none on this network.
  dappStakingDeployments?: readonly DappStakingDeployment[];
  /**
   * RealFi Earn (USDr / sUSDr yield) availability for this network.
   *
   * Optional and resolved with `?? false`, so a network that predates the feature
   * stays off without touching its entry — only the networks that opt in carry it.
   * Cardano PREPROD only while the integration is validated against RealFi's
   * testnet; mainnet flips on when their mainnet ships and we have signed off.
   */
  realFiSupport?: boolean;
  /**
   * The AI assistant connector (`src/chrome/agentBridge/`) serves wallets on this network. The
   * connector keeps no list of chains or networks of its own: it asks here. On for the networks
   * of a chain its reads are written for (Cardano today). Optional and resolved as false.
   */
  agentAccessSupport?: boolean;
  /**
   * The name x402 services use for this network (the canonical ids of the x402 scheme of its
   * chain, e.g. `cardano:mainnet`). The owner's x402 checkout exists where this is set and reads
   * an offer only if it carries this name. Absent: no checkout on this network.
   */
  x402Network?: string;
  networkParams: {
    networkMagic: number;
    /** Shelley genesis slotLength (converted to milliseconds) and epochLength. */
    slotTiming?: { slotLengthMs: number; slotsPerEpoch: number };
  }
}

// Hashes come from cip113Deployments.ts. Re-validated here because they are taken as
// granted downstream, so this is the only guard against a mistyped literal.
function normalizeCip113BaseScriptHashes(hashes: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const entry of hashes) {
    const hash = entry.trim().toLowerCase();
    if (/^[0-9a-f]{56}$/.test(hash)) {
      seen.add(hash);
    }
  }
  return Array.from(seen);
}

const CIP113_BASE_MAINNET: string[] = normalizeCip113BaseScriptHashes(CIP113_DEPLOYMENTS_MAINNET);
const CIP113_BASE_PREPROD: string[] = normalizeCip113BaseScriptHashes(CIP113_DEPLOYMENTS_PREPROD);
const CIP113_BASE_PREVIEW: string[] = normalizeCip113BaseScriptHashes(CIP113_DEPLOYMENTS_PREVIEW);
// Same 56-hex shape check for the registry policies.
const CIP113_REGISTRY_MAINNET: string[] = normalizeCip113BaseScriptHashes(CIP113_REGISTRY_DEPLOYMENTS_MAINNET);
const CIP113_REGISTRY_PREPROD: string[] = normalizeCip113BaseScriptHashes(CIP113_REGISTRY_DEPLOYMENTS_PREPROD);
const CIP113_REGISTRY_PREVIEW: string[] = normalizeCip113BaseScriptHashes(CIP113_REGISTRY_DEPLOYMENTS_PREVIEW);
// And for the PLG and core transfer stake scripts.
const CIP113_GLOBAL_MAINNET: string[] = normalizeCip113BaseScriptHashes(CIP113_GLOBAL_DEPLOYMENTS_MAINNET);
const CIP113_GLOBAL_PREPROD: string[] = normalizeCip113BaseScriptHashes(CIP113_GLOBAL_DEPLOYMENTS_PREPROD);
const CIP113_GLOBAL_PREVIEW: string[] = normalizeCip113BaseScriptHashes(CIP113_GLOBAL_DEPLOYMENTS_PREVIEW);
const CIP113_TRANSFER_MAINNET: string[] = normalizeCip113BaseScriptHashes(CIP113_TRANSFER_DEPLOYMENTS_MAINNET);
const CIP113_TRANSFER_PREPROD: string[] = normalizeCip113BaseScriptHashes(CIP113_TRANSFER_DEPLOYMENTS_PREPROD);
const CIP113_TRANSFER_PREVIEW: string[] = normalizeCip113BaseScriptHashes(CIP113_TRANSFER_DEPLOYMENTS_PREVIEW);

// Deployments come from nftMarketDeployments.ts. Re-validated here for the same reason as the
// CIP-113 hashes (the script hash and out-ref are taken as granted downstream), plus the
// contract's parameter review rules from docs/rules.md, which the contract does not enforce
// itself. An entry that fails any check is dropped, so a mistyped literal fails closed. The
// result is a copy, newest version first, one entry per script hash.
function normalizeNftMarketDeployments(
  deployments: readonly NftMarketDeployment[],
  feeAddressPattern: RegExp,
): NftMarketDeployment[] {
  const byScriptHash = new Map<string, NftMarketDeployment>();
  for (const entry of deployments) {
    const scriptHash = typeof entry.scriptHash === 'string' ? entry.scriptHash.trim().toLowerCase() : '';
    const referenceScript = typeof entry.referenceScript === 'string' ? entry.referenceScript.trim().toLowerCase() : '';
    const feeAddress = typeof entry.feeAddress === 'string' ? entry.feeAddress.trim() : '';
    const { version, feeBps, minFeeLovelace, maxFeeLovelace } = entry;
    if (
      !/^[0-9a-f]{56}$/.test(scriptHash)
      || !/^[0-9a-f]{64}#\d+$/.test(referenceScript)
      || !feeAddressPattern.test(feeAddress)
      || !Number.isInteger(version) || version < 1
      || !Number.isInteger(feeBps) || feeBps <= 0 || feeBps > 1000
      || typeof minFeeLovelace !== 'bigint' || minFeeLovelace < 0n
      || !(maxFeeLovelace === null || (typeof maxFeeLovelace === 'bigint' && maxFeeLovelace >= minFeeLovelace))
    ) {
      continue;
    }
    if (!byScriptHash.has(scriptHash)) {
      byScriptHash.set(scriptHash, { ...entry, scriptHash, referenceScript, feeAddress });
    }
  }
  return Array.from(byScriptHash.values()).sort((a, b) => b.version - a.version);
}

// A fee address is checked by its prefix (a mainnet list takes `addr1`, the testnet lists
// `addr_test1`), its bech32 character set and a minimum length; the bech32 checksum is not
// verified here.
const MAINNET_ADDRESS = /^addr1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{50,}$/;
const TESTNET_ADDRESS = /^addr_test1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{50,}$/;
const NFT_MARKET_MAINNET: NftMarketDeployment[] = normalizeNftMarketDeployments(NFT_MARKET_LISTED_MAINNET, MAINNET_ADDRESS);
const DAPP_STAKING_MAINNET: DappStakingDeployment[] = validDappStakingDeployments(DAPP_STAKING_LISTED_MAINNET);
const DAPP_STAKING_PREPROD: DappStakingDeployment[] = validDappStakingDeployments(DAPP_STAKING_LISTED_PREPROD);
const DAPP_STAKING_PREVIEW: DappStakingDeployment[] = validDappStakingDeployments(DAPP_STAKING_LISTED_PREVIEW);
const NFT_MARKET_PREPROD: NftMarketDeployment[] = normalizeNftMarketDeployments(NFT_MARKET_LISTED_PREPROD, TESTNET_ADDRESS);


export default {
  networks: [
    {
      icon: cardanoBlueLogo,
      iconColor: 'blue',
      title: 'Cardano Mainnet',
      blockchain: Blockchain.CARDANO,
      network: Network.MAINNET,
      supportedHardware: true,
      networkId: 1,
      currencySymbol: '₳',
      currencyTicker: 'ADA',
      currencyName: 'Cardano',
      currencyDescription: 'Cardano Native Token',
      currencyImage: cardanoSvg,
      protocolParams: {
        min_fee_a: 44,
        min_fee_b: 155381,
        max_tx_size: 16384,
        min_utxo_value: "0",
        key_deposit: "2000000",
        pool_deposit: "500000000",
        max_val_size: 5000,
        price_mem: 0.0577,
        price_step: 0.0000721,
        coins_per_utxo_size: "4310"
      },
      geroPool: 'pool12yscr8j3zs34ewxrwlk0p2w5uvgcnrzywpp78ddjsj8kxd530f9',
      defaultProvider: Provider.KOIOS,
      cashbackSupport: true,
      stakingSupport: true,
      governanceSupport: true,
      daoSupport: true,
      transactionSupport:true,
      swapSupport: true,
      buySupport: true,
      perpetualsSupport: true,
      geroCardSupport: true,
      goMiningSupport: false,
      ordinalsSupport: false,
      thorchainSupport: false,
      lightningSupport: false,
      programmableLogicBaseScriptHashes: CIP113_BASE_MAINNET,
      cip113RegistryPolicyIds: CIP113_REGISTRY_MAINNET,
      cip113GlobalScriptHashes: CIP113_GLOBAL_MAINNET,
      cip113TransferScriptHashes: CIP113_TRANSFER_MAINNET,
      nftMarketDeployments: NFT_MARKET_MAINNET,
      dappStakingDeployments: DAPP_STAKING_MAINNET,
      // RealFi launched on mainnet 2026-10-01. Still behind isRealFiEnabled: this says
      // the network CAN reach RealFi, the flag says whether it is switched on.
      realFiSupport: true,
      agentAccessSupport: true,
      x402Network: 'cardano:mainnet',
      networkParams: {
        networkMagic: 764824073,
        slotTiming: { slotLengthMs: 1_000, slotsPerEpoch: SLOTS_PER_EPOCH },
      }
    },
    {
      icon: cardanoBlueLogo,
      iconColor: 'blue',
      title: 'Cardano Preprod',
      testnetNote: 'welcome.networkNotePreprod',
      blockchain: Blockchain.CARDANO,
      network: Network.PREPROD,
      supportedHardware: false,
      networkId: 0,
      currencySymbol: 't₳',
      currencyTicker: 'tADA',
      currencyName: 'Cardano',
      currencyDescription: 'Cardano Native Token',
      currencyImage: cardanoSvg,
      protocolParams: {
        min_fee_a: 44,
        min_fee_b: 155381,
        max_tx_size: 16384,
        min_utxo_value: "0",
        key_deposit: "2000000",
        pool_deposit: "500000000",
        max_val_size: 5000,
        price_mem: 0.0577,
        price_step: 0.0000721,
        coins_per_utxo_size: "4310"
      },
      defaultProvider: Provider.KOIOS,
      cashbackSupport: false,
      stakingSupport: true,
      governanceSupport: true,
      daoSupport: false,
      transactionSupport:true,
      swapSupport: false,
      buySupport: false,
      perpetualsSupport: false,
      geroCardSupport: false,
      goMiningSupport: false,
      ordinalsSupport: false,
      thorchainSupport: false,
      lightningSupport: false,
      programmableLogicBaseScriptHashes: CIP113_BASE_PREPROD,
      cip113RegistryPolicyIds: CIP113_REGISTRY_PREPROD,
      cip113GlobalScriptHashes: CIP113_GLOBAL_PREPROD,
      cip113TransferScriptHashes: CIP113_TRANSFER_PREPROD,
      nftMarketDeployments: NFT_MARKET_PREPROD,
      dappStakingDeployments: DAPP_STAKING_PREPROD,
      // RealFi runs its public testnet on Cardano preprod; this is the only
      // network the Earn surface is reachable from today.
      realFiSupport: true,
      agentAccessSupport: true,
      x402Network: 'cardano:preprod',
      networkParams: {
        networkMagic: 1,
        slotTiming: { slotLengthMs: 1_000, slotsPerEpoch: SLOTS_PER_EPOCH },
      }
    },
    {
      icon: cardanoBlueLogo,
      iconColor: 'blue',
      title: 'Cardano Preview',
      testnetNote: 'welcome.networkNotePreview',
      blockchain: Blockchain.CARDANO,
      network: Network.PREVIEW,
      supportedHardware: false,
      networkId: 0,
      currencySymbol: 't₳',
      currencyTicker: 'tADA',
      currencyName: 'Cardano',
      currencyDescription: 'Cardano Native Token',
      currencyImage: cardanoSvg,
      protocolParams: {
        min_fee_a: 44,
        min_fee_b: 155381,
        max_tx_size: 16384,
        min_utxo_value: "0",
        key_deposit: "2000000",
        pool_deposit: "500000000",
        max_val_size: 5000,
        price_mem: 0.0577,
        price_step: 0.0000721,
        coins_per_utxo_size: "4310"
      },
      defaultProvider: Provider.KOIOS,
      cashbackSupport: false,
      stakingSupport: true,
      governanceSupport: false,
      daoSupport: false,
      transactionSupport:true,
      swapSupport: false,
      buySupport: false,
      perpetualsSupport: false,
      geroCardSupport: false,
      goMiningSupport: false,
      ordinalsSupport: false,
      thorchainSupport: false,
      lightningSupport: false,
      programmableLogicBaseScriptHashes: CIP113_BASE_PREVIEW,
      cip113RegistryPolicyIds: CIP113_REGISTRY_PREVIEW,
      cip113GlobalScriptHashes: CIP113_GLOBAL_PREVIEW,
      cip113TransferScriptHashes: CIP113_TRANSFER_PREVIEW,
      dappStakingDeployments: DAPP_STAKING_PREVIEW,
      agentAccessSupport: true,
      x402Network: 'cardano:preview',
      networkParams: {
        networkMagic: 2
      }
    },
    // Bitcoin visibility is gated by the isBitcoinEnabled feature flag (gero-sync),
    // enforced in NetworkSelector.isFamilySelectable — NOT by removing the entries.
    // With the flag OFF the Bitcoin family renders as a disabled "Soon" tile and no
    // wallet can be created, so BTC stays hidden from onboarding; flip the flag to
    // reveal it without a client release. (Replaces the old BITCOIN_REMOVED_2_7
    // comment-out; mainnet stays comingSoon until validated — testnet is live.)
    // The isBitcoinMainnetEnabled flag (gero-sync, default off) lifts Mainnet's comingSoon
    // through networkAvailable() without a release; nothing else reads comingSoon.
    // Bitcoin Mainnet
    {
      icon: bitcoinLogo,
      iconColor: 'yellow',
      title: 'Bitcoin Mainnet',
      blockchain: Blockchain.BITCOIN,
      network: Network.MAINNET,
      comingSoon: true,
      supportedHardware: true,
      networkId: 0,
      currencySymbol: '\u20BF',  // ₿ symbol
      currencyTicker: 'BTC',
      currencyName: 'Bitcoin',
      currencyDescription: 'Bitcoin Native Currency',
      currencyImage: bitcoinLogo,
      protocolParams: {
        min_fee_a: 0,
        min_fee_b: 0,
        max_tx_size: 0,
        min_utxo_value: "0",
        key_deposit: "0",
        pool_deposit: "0",
        max_val_size: 0,
        price_mem: 0,
        price_step: 0,
        coins_per_utxo_size: "0"
      },
      geroPool: '',
      defaultProvider: Provider.BLOCKSTREAM,
      cashbackSupport: false,
      stakingSupport: false,
      governanceSupport: false,
      daoSupport: false,
      transactionSupport: true,
      swapSupport: false,
      buySupport: true,
      perpetualsSupport: false,
      geroCardSupport: false,
      goMiningSupport: true,
      // Off: the ordinals indexer (Hiro) refuses unauthenticated requests, so the
      // page can't list inscriptions; sends keep small coins out (bitcoinSendGuards.ts).
      ordinalsSupport: false,
      thorchainSupport: true,
      lightningSupport: true,
      networkParams: {
        networkMagic: 0xF9BEB4D9  // Bitcoin mainnet magic bytes
      }
    },
    // Bitcoin Testnet. Display title says "Testnet4" (the onboarding pill strips the
    // "Bitcoin " prefix → "Testnet4") so users pick a matching faucet — the backend
    // testnet Esplora is mempool.space/testnet4. `network` stays TESTNET (drives
    // subscribe/Esplora selection); only the label is variant-specific. Keep this in
    // sync with gero-sync's bitcoin.testnet.esplora-url if the testnet source moves.
    {
      icon: bitcoinLogo,
      iconColor: 'yellow',
      title: 'Bitcoin Testnet4',
      blockchain: Blockchain.BITCOIN,
      network: Network.TESTNET,
      supportedHardware: true,
      networkId: 1,
      currencySymbol: 'tBTC',
      currencyTicker: 'tBTC',
      currencyName: 'Bitcoin Testnet',
      currencyDescription: 'Bitcoin Test Network Currency',
      currencyImage: bitcoinLogo,
      protocolParams: {
        min_fee_a: 0,
        min_fee_b: 0,
        max_tx_size: 0,
        min_utxo_value: "0",
        key_deposit: "0",
        pool_deposit: "0",
        max_val_size: 0,
        price_mem: 0,
        price_step: 0,
        coins_per_utxo_size: "0"
      },
      geroPool: '',
      defaultProvider: Provider.BLOCKSTREAM,
      cashbackSupport: false,
      stakingSupport: false,
      governanceSupport: false,
      daoSupport: false,
      transactionSupport: true,
      swapSupport: false,
      buySupport: false,
      perpetualsSupport: false,
      geroCardSupport: false,
      // GoMining's sandbox takes order payments in testnet BTC. The page asks
      // gero-backend which network it serves and refuses any other.
      goMiningSupport: true,
      ordinalsSupport: false,
      thorchainSupport: false,
      lightningSupport: true,
      networkParams: {
        networkMagic: 0x0709110B  // Bitcoin testnet magic bytes
      }
    },
    // Midnight Preview (testnet, relaunched as a new ledger 9 chain on
    // 2026-11-06). It replaced Stagenet, whose wallets moved here (gero-db v18).
    {
      icon: midnightLogo,
      iconColor: 'grey',
      title: 'Midnight Preview',
      blockchain: Blockchain.MIDNIGHT,
      network: Network.PREVIEW,
      // No hardware wallet support: Midnight ZK proof generation requires the
      // secret key in cleartext, which Ledger/Trezor cannot expose.
      supportedHardware: false,
      networkId: 0,
      currencySymbol: 'tNIGHT',
      currencyTicker: 'tNIGHT',
      currencyName: 'Midnight Preview',
      currencyDescription: 'Midnight Preview Network Token',
      currencyImage: midnightLogo,
      // Midnight uses Substrate fee model (DUST), not Cardano protocol params.
      // These fields stay zeroed; Midnight-specific parameters live elsewhere.
      protocolParams: {
        min_fee_a: 0,
        min_fee_b: 0,
        max_tx_size: 0,
        min_utxo_value: "0",
        key_deposit: "0",
        pool_deposit: "0",
        max_val_size: 0,
        price_mem: 0,
        price_step: 0,
        coins_per_utxo_size: "0"
      },
      geroPool: '',
      defaultProvider: Provider.UNDEFINED,
      cashbackSupport: false,
      stakingSupport: false,
      governanceSupport: false,
      daoSupport: false,
      transactionSupport: true,
      swapSupport: false,
      buySupport: false,
      zkFoldSupport: false,
      perpetualsSupport: false,
      geroCardSupport: false,
      goMiningSupport: false,
      ordinalsSupport: false,
      thorchainSupport: false,
      lightningSupport: false,
      networkParams: {
        networkMagic: 0  // Midnight uses Substrate; magic bytes don't apply
      }
    },
    // Midnight Preprod (testnet)
    {
      icon: midnightLogo,
      iconColor: 'grey',
      title: 'Midnight Preprod',
      blockchain: Blockchain.MIDNIGHT,
      network: Network.PREPROD,
      supportedHardware: false,
      networkId: 0,
      currencySymbol: 'tNIGHT',
      currencyTicker: 'tNIGHT',
      currencyName: 'Midnight Preprod',
      currencyDescription: 'Midnight Preprod Network Token',
      currencyImage: midnightLogo,
      protocolParams: {
        min_fee_a: 0,
        min_fee_b: 0,
        max_tx_size: 0,
        min_utxo_value: "0",
        key_deposit: "0",
        pool_deposit: "0",
        max_val_size: 0,
        price_mem: 0,
        price_step: 0,
        coins_per_utxo_size: "0"
      },
      geroPool: '',
      defaultProvider: Provider.UNDEFINED,
      cashbackSupport: false,
      stakingSupport: false,
      governanceSupport: false,
      daoSupport: false,
      transactionSupport: true,
      swapSupport: false,
      buySupport: false,
      zkFoldSupport: false,
      perpetualsSupport: false,
      geroCardSupport: false,
      goMiningSupport: false,
      ordinalsSupport: false,
      thorchainSupport: false,
      lightningSupport: false,
      networkParams: {
        networkMagic: 0
      }
    },
    // Midnight Mainnet
    {
      icon: midnightLogo,
      iconColor: 'grey',
      title: 'Midnight Mainnet',
      blockchain: Blockchain.MIDNIGHT,
      network: Network.MAINNET,
      supportedHardware: false,
      networkId: 1,
      currencySymbol: 'NIGHT',
      currencyTicker: 'NIGHT',
      currencyName: 'Midnight',
      currencyDescription: 'Midnight Native Token',
      currencyImage: midnightLogo,
      protocolParams: {
        min_fee_a: 0,
        min_fee_b: 0,
        max_tx_size: 0,
        min_utxo_value: "0",
        key_deposit: "0",
        pool_deposit: "0",
        max_val_size: 0,
        price_mem: 0,
        price_step: 0,
        coins_per_utxo_size: "0"
      },
      geroPool: '',
      defaultProvider: Provider.UNDEFINED,
      cashbackSupport: false,
      stakingSupport: false,
      governanceSupport: false,
      daoSupport: false,
      transactionSupport: true,
      swapSupport: false,
      buySupport: false,
      perpetualsSupport: false,
      geroCardSupport: false,
      goMiningSupport: false,
      ordinalsSupport: false,
      thorchainSupport: false,
      lightningSupport: false,
      networkParams: {
        networkMagic: 0
      }
    },
    // Solana: behind isSolanaEnabled. While it is off, NetworkSelector leaves the family
    // out entirely (no "Soon" tile). Nexus and Gero Sync serve mainnet and devnet only.
    // Mainnet ships comingSoon; the isSolanaMainnetEnabled flag (gero-sync, default off) lifts it
    // through networkAvailable() without a release. While it is off, Devnet is pickable in dev mode
    // only (NetworkSelector needs a live mainnet for regular users).
    { ...solanaNetwork(Network.MAINNET, 'Solana Mainnet', 0, 'SOL'), comingSoon: true },
    solanaNetwork(Network.DEVNET, 'Solana Devnet', 1, 'SOL'),
  ]  as NetworkInfo[],
  resolveNetwork(chain: string, network: string): NetworkInfo {
    return this.networks.find(element => element.blockchain === chain && element.network === network);
  },
  resolveNetworkId(chain: string, network: string): number {
    return this.resolveNetwork(chain, network)?.networkId;
  },
  resolveCurrencySymbol(chain: string, network: string): string {
    if (!chain || !network) {
      return ''
    }
    return this.resolveNetwork(chain, network)?.currencySymbol
  },
  resolveCurrencyTicker(chain: string, network: string): string {
    if (!chain || !network) {
      return ''
    }
    return this.resolveNetwork(chain, network)?.currencyTicker
  },
  resolveCurrencyName(chain: string, network: string): string {
    if (!chain || !network) {
      return ''
    }
    return this.resolveNetwork(chain, network)?.currencyName
  },
  resolveCurrencyImage(chain: string, network: string): string {
    if (!chain || !network) {
      return ''
    }
    return this.resolveNetwork(chain, network)?.currencyImage
  },
  resolvePool(chain: string, network: string): string {
    return this.resolveNetwork(chain, network)?.geroPool
  },
  resolveDefaultProvider(chain: string, network: string): Provider {
    if (!chain || !network) {
      return Provider.UNDEFINED
    }
    return this.resolveNetwork(chain, network)?.defaultProvider
  },
  resolveCashbackSupport(chain: string, network: string): boolean {
    if (!chain || !network) {
      return false
    }
    return this.resolveNetwork(chain, network)?.cashbackSupport
  },
  resolveStakingSupport(chain: string, network: string): boolean {
    if (!chain || !network) {
      return false
    }
    return this.resolveNetwork(chain, network)?.stakingSupport
  },
  resolveGovernanceSupport(chain: string, network: string): boolean {
    if (!chain || !network) {
      return false
    }
    return this.resolveNetwork(chain, network)?.governanceSupport
  },
  resolveGeroCardSupport(chain: string, network: string): boolean {
    if (!chain || !network) {
      return false
    }
    return this.resolveNetwork(chain, network)?.geroCardSupport
  },
  /**
   * RealFi Earn availability for a wallet's chain + network.
   *
   * Answers only "can this wallet reach RealFi at all" — it is deliberately
   * independent of `featureFlagsStore.isRealFiEnabled()`, which answers "is the
   * feature live". Both must pass; the router and the nav item AND them together,
   * the same way Pool Operator combines staking support with its own flag.
   */
  resolveRealFiSupport(chain: string, network: string): boolean {
    if (!chain || !network) {
      return false
    }
    return this.resolveNetwork(chain, network)?.realFiSupport ?? false
  },
  resolveGoMiningSupport(chain: string, network: string): boolean {
    if (!chain || !network) {
      return false
    }
    return this.resolveNetwork(chain, network)?.goMiningSupport ?? false
  },
  resolveOrdinalsSupport(chain: string, network: string): boolean {
    if (!chain || !network) {
      return false
    }
    return this.resolveNetwork(chain, network)?.ordinalsSupport ?? false
  },
  resolveThorchainSupport(chain: string, network: string): boolean {
    if (!chain || !network) {
      return false
    }
    return this.resolveNetwork(chain, network)?.thorchainSupport ?? false
  },
  resolveLightningSupport(chain: string, network: string): boolean {
    if (!chain || !network) {
      return false
    }
    return this.resolveNetwork(chain, network)?.lightningSupport ?? false
  },
  // Support is derived from the configured hashes rather than tracked separately.
  resolveProgrammableLogicBaseScriptHashes(chain: string, network: string): string[] {
    if (!chain || !network) {
      return []
    }
    // Allowlist first, before the configured hashes are even consulted: a hash list on its
    // own must never be enough to bring a network up. See CIP113_ALLOWED_NETWORKS.
    if (!CIP113_ALLOWED_NETWORKS.includes(network)) {
      return []
    }
    return this.resolveNetwork(chain, network)?.programmableLogicBaseScriptHashes || []
  },
  // Behind the same two gates as the PLB hashes: with no PLB there is nothing to check.
  resolveCip113RegistryPolicyIds(chain: string, network: string): string[] {
    if (this.resolveProgrammableLogicBaseScriptHashes(chain, network).length === 0) {
      return []
    }
    return this.resolveNetwork(chain, network)?.cip113RegistryPolicyIds || []
  },
  // Behind the same two gates as the PLB hashes.
  resolveCip113GlobalScriptHashes(chain: string, network: string): string[] {
    if (this.resolveProgrammableLogicBaseScriptHashes(chain, network).length === 0) {
      return []
    }
    return this.resolveNetwork(chain, network)?.cip113GlobalScriptHashes || []
  },
  /**
   * The scripts Gero's own Send runs, or null where Send is unsupported. Four gates, all
   * build-time: the two PLB gates, CIP113_SEND_ALLOWED_NETWORKS, and a listed PLG and core
   * transfer hash.
   */
  resolveCip113TransferScripts(chain: string, network: string): { base: string[]; global: string[]; transfer: string[] } | null {
    if (!CIP113_SEND_ALLOWED_NETWORKS.includes(network)) {
      return null
    }
    const base = this.resolveProgrammableLogicBaseScriptHashes(chain, network)
    const global = this.resolveCip113GlobalScriptHashes(chain, network)
    const transfer = base.length === 0 ? [] : this.resolveNetwork(chain, network)?.cip113TransferScriptHashes || []
    if (base.length === 0 || global.length === 0 || transfer.length === 0) {
      return null
    }
    return { base, global, transfer }
  },
  resolveProgrammableTokenSupport(chain: string, network: string): boolean {
    return this.resolveProgrammableLogicBaseScriptHashes(chain, network).length > 0
  },
  // The Gero NFT market's listing-contract deployments, newest first: new listings use index 0,
  // older ones stay listed until their listings drain. Support is derived from the list.
  resolveNftMarketDeployments(chain: string, network: string): readonly NftMarketDeployment[] {
    if (!chain || !network) {
      return []
    }
    // Allowlist first, before the configured deployments are even consulted: a list on its own
    // must never be enough to bring a network up. See NFT_MARKET_ALLOWED_NETWORKS.
    if (!NFT_MARKET_ALLOWED_NETWORKS.includes(network)) {
      return []
    }
    return this.resolveNetwork(chain, network)?.nftMarketDeployments || []
  },
  resolveDappStakingDeployments(chain: string, network: string): readonly DappStakingDeployment[] {
    if (!chain || !network) {
      return []
    }
    return this.resolveNetwork(chain, network)?.dappStakingDeployments || []
  },
  isNftMarketSupported(chain: string, network: string): boolean {
    return this.resolveNftMarketDeployments(chain, network).length > 0
  },
  resolveDaoSupport(chain: string, network: string): boolean {
    if (!chain || !network) {
      return false
    }
    return this.resolveNetwork(chain, network)?.daoSupport
  },
  resolveTransactionsSupport(chain: string, network: string): boolean {
    if (!chain || !network) {
      return false
    }
    return this.resolveNetwork(chain, network)?.transactionSupport
  },
  /**
   * Whether the Transactions page has a history view for this chain: every chain with
   * transactionSupport, and Solana, whose history page needs no Cardano-shaped send path
   * (its transactionSupport stays off for those).
   */
  resolveTransactionHistorySupport(chain: string, network: string): boolean {
    return this.resolveTransactionsSupport(chain, network)
      || (chain === Blockchain.SOLANA && !!this.resolveNetwork(chain, network));
  },
  resolveSwapSupport(chain: string, network: string): boolean {
    if (!chain || !network) {
      return false
    }
    return this.resolveNetwork(chain, network)?.swapSupport
  },
  resolveBuySupported(chain: string, network: string): boolean {
    if (!chain || !network) {
      return false
    }
    return this.resolveNetwork(chain, network)?.buySupport
  },
  resolvePerpetualsSupport(chain: string, network: string): boolean {
    if (!chain || !network) {
      return false
    }
    return this.resolveNetwork(chain, network)?.perpetualsSupport
  },
  resolveNetworkMagic(chain: string, network: string): number {
    return this.resolveNetwork(chain, network)?.networkParams?.networkMagic || 0;
  },
  /** Whether the AI assistant connector serves wallets of this chain on this network. */
  resolveAgentAccessSupport(chain: string, network: string): boolean {
    return this.resolveNetwork(chain, network)?.agentAccessSupport === true;
  },
  /** Whether the AI assistant connector serves any network of this chain: its menu entry, page and route ask this. */
  resolveAgentAccessChain(chain: string): boolean {
    return this.networks.some(info => info.blockchain === chain && info.agentAccessSupport === true);
  },
  /** The names of the networks the AI assistant connector serves, of one chain or of all, each once. */
  agentAccessNetworks(chain?: string): string[] {
    const served = this.networks.filter(info => info.agentAccessSupport === true && (chain === undefined || info.blockchain === chain));
    return [...new Set(served.map(info => info.network))];
  },
  /** The name x402 services use for this network, or undefined where there is no x402 checkout. */
  resolveX402Network(chain: string, network: string): string | undefined {
    const name = this.resolveNetwork(chain, network)?.x402Network;
    return typeof name === 'string' && name ? name : undefined;
  },
  resolveIconColor(chain: string, network: string): string {
    return this.resolveNetwork(chain, network)?.iconColor || 'green';
  },
};
