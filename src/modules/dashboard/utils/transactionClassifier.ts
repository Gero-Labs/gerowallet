import { Cardano, Serialization } from '@cardano-sdk/core';
import { decodeListingDatum, listingTag } from '@/chrome/nftMarket/listingDatum';
import { Blockchain, Network } from '@/models/types';
import { isCardanoTx, StoredTransaction } from '@/models/transaction.types';
import { DUST_MAPPING_VALIDATOR } from '@/shared/composables/useCnightDustRegistration';
import { inlineDatumCbor } from '@/shared/utils/utxoCbor';
import { LEGACY_SCRIPTS } from '@/utils/legacyMarketScripts';
import networks from '@/utils/networks';
import { getCertificateBaseStatus, poolDelegationStatuses } from '@/modules/dashboard/utils/transactionStatus';
import { POOL_DELEGATION_CERTIFICATES } from '@/shared/utils/stakeCertificates';

/**
 * Transaction classification shared by the history list (TransactionsCard) and
 * the details view (TransactionDetails), so a row and its details always agree
 * on what a transaction was: its title, its type glyph and its tags.
 *
 * Everything here is read-only, on-chain detection: the wallet compares
 * addresses, scripts and metadata already in the stored record and calls no
 * partner service.
 */

type Translator = (key: string, params?: Record<string, unknown>) => string;

export interface TxContact {
  label: string;
  isHandle: boolean;
}

/** The wallet-side facts a transaction is classified against. */
export interface TxClassifyContext {
  stakeAddress?: string;
  network?: string;
  /** The wallet's payment and change addresses. */
  walletAddresses: Set<string>;
  /** Contact address → display label. */
  contacts: Map<string, TxContact>;
  /**
   * The script hashes of every Gero NFT market deployment of the wallet's network (a superseded
   * one stays until its listings drain), from `networks.resolveNftMarketDeployments`. Empty where
   * the market is not configured (mainnet, for now), so nothing is tagged there.
   */
  marketScriptHashes?: ReadonlySet<string>;
  /**
   * The reference-script UTxOs (`txHash#index`) of every Gero deployment of the network. A buy,
   * reprice or cancel carries the one of its deployment in its reference inputs, which is how a
   * record whose input addresses are not known (a live one) still shows it ran the market's script.
   */
  marketReferenceScripts?: ReadonlySet<string>;
  /**
   * The fee address of every Gero deployment of the network, in full. A purchase always pays it:
   * the contract requires one combined fee output at the deployment's whole fee address (rules.md),
   * so a sale the wallet made as seller shows an output there.
   */
  marketFeeAddresses?: ReadonlySet<string>;
  /** The wallet's own stake KEY hash (56 lower-case hex), read from its reward address; null when unreadable. */
  stakeKeyHash?: string | null;
  /** The wallet's payment and change key hashes: who may own a listing of its. */
  paymentKeyHashes?: ReadonlySet<string>;
}

interface WalletLike { stakeAddress?: string; network?: string; chain?: string }
interface KeysLike { payment?: { address?: string; cred?: string }[]; change?: { address?: string; cred?: string }[] }
interface ContactLike { address?: string; name?: string; handle?: string }

const KEY_HASH = /^[0-9a-f]{56}$/;

/** The stake KEY hash of a reward address, lower case; null for anything else (a script, a malformed string). */
function stakeKeyHashOfReward(stakeAddress: string | undefined): string | null {
  if (!stakeAddress) return null;
  try {
    const credential = Cardano.Address.fromBech32(stakeAddress).asReward()?.getPaymentCredential();
    return credential?.type === Cardano.CredentialType.KeyHash ? String(credential.hash).toLowerCase() : null;
  } catch {
    return null;
  }
}

export function buildClassifyContext(
  wallet: WalletLike | null | undefined,
  keys: KeysLike | null | undefined,
  contacts: Record<string, ContactLike> | null | undefined,
): TxClassifyContext {
  const walletAddresses = new Set<string>();
  const paymentKeyHashes = new Set<string>();
  for (const key of [...(keys?.payment ?? []), ...(keys?.change ?? [])]) {
    if (key.address) walletAddresses.add(key.address);
    if (typeof key.cred === 'string' && KEY_HASH.test(key.cred.toLowerCase())) paymentKeyHashes.add(key.cred.toLowerCase());
  }
  const contactMap = new Map<string, TxContact>();
  for (const contact of Object.values(contacts ?? {})) {
    if (contact.address && contact.name) {
      contactMap.set(contact.address, { label: contact.handle || contact.name, isHandle: !!contact.handle });
    }
  }
  // The market's scripts of this wallet's network. Only Cardano has them (a Bitcoin record's addresses never parse as one).
  const chain = wallet?.chain ?? Blockchain.CARDANO;
  const deployments = chain === Blockchain.CARDANO && wallet?.network ? networks.resolveNftMarketDeployments(chain, wallet.network) : [];
  return {
    stakeAddress: wallet?.stakeAddress,
    network: wallet?.network,
    walletAddresses,
    contacts: contactMap,
    marketScriptHashes: new Set(deployments.map((deployment) => deployment.scriptHash.toLowerCase())),
    marketReferenceScripts: new Set(deployments.map((deployment) => deployment.referenceScript.toLowerCase())),
    marketFeeAddresses: new Set(deployments.map((deployment) => deployment.feeAddress)),
    stakeKeyHash: stakeKeyHashOfReward(wallet?.stakeAddress),
    paymentKeyHashes,
  };
}

/** Bitcoin records carry a `type`; Cardano records do not. */
const btcType = (item: StoredTransaction): string | undefined => (item as { type?: string }).type;

// Script hash of an address's payment part, or null for key/Byron/unparseable
// addresses. Cached: the same few hundred addresses recur across a history.
const paymentScriptHashes = new Map<string, string | null>();
export const paymentScriptHash = (address: string | undefined): string | null => {
  if (!address) return null;
  const cached = paymentScriptHashes.get(address);
  if (cached !== undefined) return cached;
  let hash: string | null = null;
  try {
    const payment = Cardano.Address.fromBech32(address).getProps().paymentPart;
    hash = payment?.type === Cardano.CredentialType.ScriptHash ? payment.hash : null;
  } catch {
    hash = null;
  }
  if (paymentScriptHashes.size > 5000) paymentScriptHashes.clear();
  paymentScriptHashes.set(address, hash);
  return hash;
};

const addressesOf = (item: StoredTransaction): string[] => [
  ...(item.utxo?.inputs ?? []).map((input) => input.address),
  ...(item.utxo?.outputs ?? []).map((output) => output.address),
  ...(isCardanoTx(item) ? (item.body?.outputs ?? []).map((output) => output.address) : []),
];

const spendsScript = (item: StoredTransaction, scriptHash: string): boolean =>
  item.utxo?.inputs?.some((input) => paymentScriptHash(input.address) === scriptHash) ?? false;

/** The CIP-20 (label 674) message lines of a transaction. */
const metadataMessages = (item: StoredTransaction): string[] => {
  const msg = isCardanoTx(item) ? item.auxiliaryData?.blob?.[674]?.msg : undefined;
  if (typeof msg === 'string') return [msg];
  return Array.isArray(msg) ? msg.filter((line): line is string => typeof line === 'string') : [];
};

// Minswap scripts, matched on the payment credential: an order address carries its
// owner's stake key, so no single bech32 string covers every order. Hashes as
// published by Minswap (minswap-dex-v2 README; @minswap/sdk constants).
const MINSWAP_V1_ORDER_SCRIPT_HASH = 'a65ca58a4e9c755fa830173d2a5caed458ac0c73f97db7faae2e7e3b';
export const MINSWAP_V2_ORDER_SCRIPT_HASH = 'c3e28c36c3447315ba5a56f33da6a6ddc1770a876a8d9f0cb3a97c4c';
// Not addr1w9e7ft4…9lvhq7: that is the cNIGHT→DUST mapping validator
// (DUST_MAPPING_VALIDATOR); matching it once titled every DUST registration "DEX Order".
export const MINSWAP_V2_POOL_SCRIPT_HASH = 'ea07b733d932129c378af627436e7cbc2ef0bf96e0036bb51b3bde6b';
/** SundaeSwap V3 and V4 order scripts (the same hashes orderRecipients.ts verifies orders against). */
const SUNDAESWAP_ORDER_SCRIPT_HASHES = new Set([
  'fa6a58bbe2d0ff05534431c8e2f0ef2cbdc1602a8456e4b13c8f3077', // V3
  '07eb2fb09d9dd6603870ce6f84c8f8506249152173ddf0c77f1f07ec', // V4
]);

/**
 * Minswap's Forward Adapter: its aggregator places an order here, and a later
 * transaction forwards it into another DEX's own order (mainnet e99e9538…, 674
 * message "Minswap: Forward Adapter Order", spends this script's order placed by
 * 2c29988f… and pays a SundaeSwap V4 order). The swap is Minswap's route, filled on
 * the other DEX.
 */
const MINSWAP_FORWARD_ADAPTER_SCRIPT_HASH = '0e56d46a48f95c7ef5105d23001429543afacd293e5c4ef8efe9fdd8';

/**
 * Order scripts only (no pools): an output here is an order waiting for its next step.
 * The swap chain grouping uses them to bridge a step the wallet never syncs.
 */
export const DEX_ORDER_SCRIPT_HASHES: ReadonlySet<string> = new Set([
  MINSWAP_FORWARD_ADAPTER_SCRIPT_HASH,
  MINSWAP_V1_ORDER_SCRIPT_HASH,
  MINSWAP_V2_ORDER_SCRIPT_HASH,
  ...SUNDAESWAP_ORDER_SCRIPT_HASHES,
]);

const MINSWAP_SCRIPT_HASHES = new Set([
  MINSWAP_FORWARD_ADAPTER_SCRIPT_HASH,
  MINSWAP_V1_ORDER_SCRIPT_HASH,
  MINSWAP_V2_ORDER_SCRIPT_HASH,
  MINSWAP_V2_POOL_SCRIPT_HASH,
]);

/**
 * A pending Cardano transaction older than an hour never reached the chain (its TTL
 * has passed). Bitcoin has no TTL: a low-fee transaction can wait in the mempool for
 * days and still confirm, so a Bitcoin record stays pending until it does.
 */
export const isPendingTooLong = (item: StoredTransaction, now: number = Date.now()): boolean => {
  if (!item.pending || btcType(item) !== undefined) return false;
  return now / 1000 - item.tx_timestamp > 60 * 60;
};

/**
 * Newest first, with payments still waiting to confirm above all others. Block times can run ahead
 * of the clock (Testnet4 by up to two hours), so a time alone puts a payment just sent below older
 * ones. A failed one is not waiting and keeps its place.
 */
export const compareNewestFirst = (a: StoredTransaction, b: StoredTransaction): number => {
  const waiting = (item: StoredTransaction): number => (item.pending && !isPendingTooLong(item) ? 1 : 0);
  return waiting(b) - waiting(a) || b.tx_timestamp - a.tx_timestamp;
};

/** The stake key deposit (2 ADA), which a stake deregistration returns to the wallet. */
const STAKE_KEY_DEPOSIT_LOVELACE = 2_000_000;
/** A fee bound for telling a returned deposit from rewards: no wallet transaction here costs 1 ADA. */
const MAX_FEE_LOVELACE = 1_000_000;

export const isWithdrawal = (item: StoredTransaction, ctx: TxClassifyContext): boolean => {
  if (!isCardanoTx(item)) {
    // A record Gero Sync just pushed is "thin" (no CBOR, so no body) until the background
    // heal fills it in. Its UTxOs still tell most of it: every input and output the wallet's
    // own and the wallet richer afterwards means ADA came in from outside the UTxOs, which is
    // a reward withdrawal or a returned stake deposit. A gain of the deposit less a fee is
    // read as the deposit (an unstake) and left to the body; anything else as a withdrawal.
    // Read as a self transfer, it was titled one and its gain labelled the network fee. The
    // title is the body's again once the heal fills it in.
    const gain = Number(item.receivedAmount) - Number(item.sentAmount);
    const returnedDeposit = gain > STAKE_KEY_DEPOSIT_LOVELACE - MAX_FEE_LOVELACE && gain <= STAKE_KEY_DEPOSIT_LOVELACE;
    return btcType(item) === undefined
      && isInternalTransfer(item, ctx)
      && gain > 0
      && !returnedDeposit;
  }
  return (
    item.body?.withdrawals?.length > 0 &&
    ctx.stakeAddress &&
    item.body?.withdrawals.some((withdrawal) => withdrawal.stakeAddress === ctx.stakeAddress)
  ) ?? false;
};

export const getTxContacts = (item: StoredTransaction, ctx: TxClassifyContext): TxContact[] | null => {
  if (ctx.contacts.size === 0 || !item.utxo) return null;
  const found = new Map<string, TxContact>();
  for (const input of item.utxo.inputs || []) {
    const info = ctx.contacts.get(input.address);
    if (info) found.set(info.label, info);
  }
  // Outputs from the decoded body (CardanoTx only)
  if (isCardanoTx(item)) {
    for (const output of item.body?.outputs || []) {
      const info = ctx.contacts.get(output.address);
      if (info) found.set(info.label, info);
    }
  }
  return Array.from(found.values());
};

export const isInternalTransfer = (item: StoredTransaction, ctx: TxClassifyContext): boolean => {
  if (ctx.walletAddresses.size === 0 || !item.utxo) return false;

  const allInputsInternal = item.utxo.inputs?.every((input) => ctx.walletAddresses.has(input.address));

  // Prefer the utxo output set — it is the full on-chain output list and is
  // present even for records stored before the backend had the tx CBOR (no
  // `body`, so isCardanoTx() is false for them); `body.outputs` is the fallback
  // for just-submitted pending txs (utxo is null until confirmation). Match by
  // full (base) address — the wallet only monitors its base addresses, so an
  // output to an enterprise address derived from the same payment key (e.g. a
  // self-send to the collateral pool) is NOT tracked balance and reads as an
  // ordinary Sent, matching how other Cardano wallets classify it.
  const outputAddresses = item.utxo.outputs?.length
    ? item.utxo.outputs.map((output) => output.address)
    : (isCardanoTx(item) ? item.body?.outputs?.map((output) => output.address) : undefined);

  // Without a verifiable output list, never claim the tx is internal
  if (!outputAddresses?.length) return false;

  // Internal when ALL inputs AND ALL outputs belong to this wallet
  return !!allInputsInternal && outputAddresses.every((address) => ctx.walletAddresses.has(address));
};

export const isStrike = (item: StoredTransaction): boolean => {
  // body/witness are only present on full Cardano records; address checks below
  // also run on the utxo set so thin records (no CBOR stored) are still tagged
  const cardano = isCardanoTx(item) ? item : undefined;
  // Strike Finance perpetual trading transactions
  const STRIKE_SCRIPT_HASH = 'be7544ca7d42c903268caecae465f3f8b5a7e7607d09165e471ac8b5';
  const STRIKE_CONTRACT_ADDRESS = 'addr1wytzw530pgjxm4wxsxj5ufp23cxacrvzmytpjnlcgq6t7vsgz25ef';

  // Check for Strike contract address (primary indicator of platform interaction)
  const hasStrikeAddress =
    item.utxo?.inputs?.some((input) => input.address === STRIKE_CONTRACT_ADDRESS) ||
    item.utxo?.outputs?.some((output) => output.address === STRIKE_CONTRACT_ADDRESS) ||
    cardano?.body?.outputs?.some((output) => output.address === STRIKE_CONTRACT_ADDRESS);

  // Check for Strike script hash in witness (indicates contract execution)
  const hasStrikeScript = cardano?.witness?.scripts?.some(
    (script) => Serialization.Script.fromCore(script).hash() === STRIKE_SCRIPT_HASH
  );

  // Only tag as Strike if there's actual platform interaction, not just position NFT transfers
  return hasStrikeAddress || hasStrikeScript || false;
};

// Detects a cNIGHT→DUST registration: it locks its mapping NFT at the DUST
// mapping validator, so a registration has an OUTPUT to the validator address.
// (Deregistration spends that UTxO as an input, so keying on the output keeps
// this registration-specific.)
export const isDustRegistration = (item: StoredTransaction, ctx: TxClassifyContext): boolean => {
  const cardano = isCardanoTx(item) ? item : undefined;
  const validator = DUST_MAPPING_VALIDATOR[ctx.network ?? ''];
  if (!validator) return false;
  return cardano?.body?.outputs?.some((output) => output.address === validator.address)
    || item.utxo?.outputs?.some((output) => output.address === validator.address)
    || false;
};

// Detects historical DexHunter swap transactions (pre-aggregator-embed migration).
// This is read-only on-chain detection of transactions users made before the
// migration: the wallet reads addresses and metadata already on chain and calls
// no DexHunter service. Swap routing is Gero's own, via Nexus. See
// src/modules/swap/components/GeroSwapEmbed.vue.
// No order address here: aggregators place their orders on the routed DEX's own
// contract (the address once used was a Minswap V2 order address carrying one
// wallet's stake key), so the fee address and the 674 message identify DexHunter.
export const isDexHunter = (item: StoredTransaction): boolean => {
  const cardano = isCardanoTx(item) ? item : undefined;

  // Check for DexHunter fee address (indicates completed trade)
  const DEXHUNTER_FEE_ADDRESS =
    'addr1q8l7hny7x96fadvq8cukyqkcfca5xmkrvfrrkt7hp76v3qvssm7fz9ajmtd58ksljgkyvqu6gl23hlcfgv7um5v0rn8qtnzlfk';
  const hasDexHunterFeeAddress =
    item.utxo?.outputs?.some((output) => output.address === DEXHUNTER_FEE_ADDRESS) ||
    cardano?.body?.outputs?.some((output) => output.address === DEXHUNTER_FEE_ADDRESS);

  // Check metadata for DexHunter Trade message (indicates trade execution)
  const hasDexHunterMetadata = metadataMessages(item).some((m) => m.includes('Dexhunter') || m.includes('DexHunter'));

  return hasDexHunterFeeAddress || hasDexHunterMetadata || false;
};

/**
 * A swap placed through Gero's own aggregator (built by Nexus), which writes
 * `674: { msg: ['Gero Swap'] }`. The order itself sits on the routed DEX's contract.
 */
export const isGeroSwap = (item: StoredTransaction): boolean =>
  metadataMessages(item).some((m) => /gero ?swap/i.test(m));

// SteelSwap is an aggregator: its orders sit on the routed DEX's own contract (a
// Minswap V2 order is Minswap's script, whoever placed it), so only its 674 message,
// e.g. { 674: { msg: ['CarDeM', 'SteelSwap: 1.18.0'] } }, identifies it.
export const isSteelSwap = (item: StoredTransaction): boolean =>
  metadataMessages(item).some((m) => m.includes('SteelSwap'));

export const isMinswap = (item: StoredTransaction): boolean => {
  const cardano = isCardanoTx(item) ? item : undefined;

  // A Minswap order (V1 or V2) or V2 pool among the inputs/outputs. Pool operations
  // spend the pool UTxO; orders are placed at, and later spent from, the order script.
  // This also catches pool txs with no 674 metadata and no locally-stored datums,
  // without false-positiving on plain Minswap-LP-token transfers.
  const hasMinswapScriptAddress = addressesOf(item).some(
    (address) => MINSWAP_SCRIPT_HASHES.has(paymentScriptHash(address) ?? ''),
  );

  // Check for Minswap metadata message (indicates platform interaction)
  const hasMinswapMetadata = metadataMessages(item).some((m) => m.includes('Minswap'));

  // Check for Minswap pool NFT policy in datum CBOR (indicates pool interaction)
  const hasMinswapInOutputDatum = (cardano?.body?.outputs as Array<Cardano.TxOut & { datum?: { cbor?: string } }>)?.some(
    (output) => output.datum?.cbor?.includes('f5808c2c990d86da54bfc97d89cee6efa20cd8461616359478d96b4c')
  );

  // Check for Minswap pool NFT policy in witness datums (indicates pool interaction)
  const hasMinswapInWitnessDatum = (cardano?.witness?.datums as Array<{ cbor?: string }> | undefined)?.some(
    (datum) => datum.cbor?.includes('f5808c2c990d86da54bfc97d89cee6efa20cd8461616359478d96b4c')
  );

  // Only tag as Minswap if there's actual DEX interaction, not just LP token transfers
  return hasMinswapScriptAddress || hasMinswapMetadata || hasMinswapInOutputDatum || hasMinswapInWitnessDatum || false;
};

// Whether every input's address is known. The wallet loader fills an input's address
// from its producing output only when that output is synced locally, so a live-synced
// fill can carry the wallet's own order input resolved and the pool input still blank.
const inputsResolved = (item: StoredTransaction): boolean =>
  (item.utxo?.inputs?.length ?? 0) > 0 && item.utxo!.inputs.every((input) => !!input.address);

/**
 * A Minswap V2 order spent without its pool: the order was cancelled by its owner
 * (or refunded on expiry), not filled. A fill always spends the pool UTxO as well, so
 * with any input unresolved "no pool" is unproven and it stays a DEX order.
 */
export const isDexOrderCancellation = (item: StoredTransaction): boolean =>
  inputsResolved(item) &&
  spendsScript(item, MINSWAP_V2_ORDER_SCRIPT_HASH) &&
  !spendsScript(item, MINSWAP_V2_POOL_SCRIPT_HASH);

export const isJpgStore = (item: StoredTransaction): boolean => {
  const cardano = isCardanoTx(item) ? item : undefined;
  // Check for jpg.store marketplace script address
  const JPGSTORE_SCRIPT_ADDRESS =
    'addr1zxgx3far7qygq0k6epa0zcvcvrevmn0ypsnfsue94nsn3tvpw288a4x0xf8pxgcntelxmyclq83s0ykeehchz2wtspks905plm';

  // The V3 listing script (the CRFA registry calls it "AskV1" in that marketplace's
  // release V3). Spending it is a sale or delist; paying to it is a new listing.
  const JPGSTORE_ASK_V1_ADDRESS =
    'addr1x8rjw3pawl0kelu4mj3c8x20fsczf5pl744s9mxz9v8n7efvjel5h55fgjcxgchp830r7h2l5msrlpt8262r3nvr8ekstg4qrx';

  const isMarketplaceAddress = (address: string | undefined): boolean =>
    address === JPGSTORE_SCRIPT_ADDRESS || address === JPGSTORE_ASK_V1_ADDRESS;

  const hasJpgStoreAddress =
    item.utxo?.inputs?.some((input) => isMarketplaceAddress(input.address)) ||
    item.utxo?.outputs?.some((output) => isMarketplaceAddress(output.address)) ||
    cardano?.body?.outputs?.some((output) => isMarketplaceAddress(output.address));

  // Check for jpg.store auxiliary data structure (fields 0-10, 30)
  const hasJpgStoreMetadata =
    cardano?.auxiliaryData?.blob &&
    (cardano.auxiliaryData.blob[0] ||
      cardano.auxiliaryData.blob[1] ||
      cardano.auxiliaryData.blob[2] ||
      cardano.auxiliaryData.blob[3] ||
      cardano.auxiliaryData.blob[4] ||
      cardano.auxiliaryData.blob[5] ||
      cardano.auxiliaryData.blob[6] ||
      cardano.auxiliaryData.blob[7] ||
      cardano.auxiliaryData.blob[8] ||
      cardano.auxiliaryData.blob[9] ||
      cardano.auxiliaryData.blob[10] ||
      cardano.auxiliaryData.blob[30]);

  // Check for datum hash (indicating a marketplace listing)
  const hasDatumHash = cardano?.body?.outputs?.some((output) => output.datumHash);

  return hasJpgStoreAddress || (hasJpgStoreMetadata && hasDatumHash) || false;
};

export const isWingRiders = (item: StoredTransaction): boolean => {
  const cardano = isCardanoTx(item) ? item : undefined;
  // WingRiders V1 order address
  const WINGRIDERS_V1_ORDER_ADDRESS = 'addr1wxr2a8htmzuhj39y2gq7ftkpxv98y2g67tg8zezthgq4jkg0a4ul4';

  // WingRiders V2 order address
  const WINGRIDERS_V2_ORDER_ADDRESS = 'addr1w8qnfkpe5e99m7umz4vxnmelxs5qw5dxytmfjk964rla98q605wte';

  // Check for WingRiders order contract addresses (indicates DEX interaction)
  const hasWingRidersOrderAddress =
    item.utxo?.inputs?.some(
      (input) => input.address === WINGRIDERS_V1_ORDER_ADDRESS || input.address === WINGRIDERS_V2_ORDER_ADDRESS
    ) ||
    item.utxo?.outputs?.some(
      (output) => output.address === WINGRIDERS_V1_ORDER_ADDRESS || output.address === WINGRIDERS_V2_ORDER_ADDRESS
    ) ||
    cardano?.body?.outputs?.some(
      (output) => output.address === WINGRIDERS_V1_ORDER_ADDRESS || output.address === WINGRIDERS_V2_ORDER_ADDRESS
    );

  // Check for WingRiders V1 pool validity asset policy in datum CBOR (indicates pool interaction)
  const enrichedOutputs = cardano?.body?.outputs as Array<Cardano.TxOut & { datum?: { cbor?: string } }>;
  const enrichedDatums = cardano?.witness?.datums as Array<{ cbor?: string }> | undefined;

  const hasWingRidersV1InDatum =
    enrichedDatums?.some((datum) =>
      datum.cbor?.includes('026a18d04a0c642759bb3d83b12e3344894e5c1c7b2aeb1a2113a5704c')
    ) ||
    enrichedOutputs?.some((output) =>
      output.datum?.cbor?.includes('026a18d04a0c642759bb3d83b12e3344894e5c1c7b2aeb1a2113a5704c')
    );

  // Check for WingRiders V2 pool validity asset policy in datum CBOR (indicates pool interaction)
  const hasWingRidersV2InDatum =
    enrichedDatums?.some((datum) =>
      datum.cbor?.includes('6fdc63a1d71dc2c65502b79baae7fb543185702b12c3c5fb639ed7374c')
    ) ||
    enrichedOutputs?.some((output) =>
      output.datum?.cbor?.includes('6fdc63a1d71dc2c65502b79baae7fb543185702b12c3c5fb639ed7374c')
    );

  return hasWingRidersOrderAddress || hasWingRidersV1InDatum || hasWingRidersV2InDatum || false;
};

export const isVyFi = (item: StoredTransaction): boolean => {
  if (!isCardanoTx(item)) return false;
  // Check for VyFi metadata message (indicates platform interaction)
  const msg = item.auxiliaryData?.blob?.[674]?.msg;
  return typeof msg === 'string' && msg.includes('VyFi');
};

export const isSundaeSwap = (item: StoredTransaction): boolean => {
  const cardano = isCardanoTx(item) ? item : undefined;
  // SundaeSwap V1 addresses
  const SUNDAESWAP_V1_ORDER_ADDRESS = 'addr1wxaptpmxcxawvr3pzlhgnpmzz3ql43n2tc8mn3av5kx0yzs09tqh8';
  const SUNDAESWAP_V1_POOL_ADDRESS = 'addr1w9qzpelu9hn45pefc0xr4ac4kdxeswq7pndul2vuj59u8tqaxdznu';

  // SundaeSwap V3 pool address (primary indicator)
  const SUNDAESWAP_V3_POOL_ADDRESS =
    'addr1x8srqftqemf0mjlukfszd97ljuxdp44r372txfcr75wrz26rnxqnmtv3hdu2t6chcfhl2zzjh36a87nmd6dwsu3jenqsslnz7e';

  // V3 and V4 orders sit at a per-user address (the order script with the owner's own
  // stake part), so they are matched by payment script hash, as in orderRecipients.ts.
  if (addressesOf(item).some((address) => SUNDAESWAP_ORDER_SCRIPT_HASHES.has(paymentScriptHash(address) ?? ''))) {
    return true;
  }

  // Check for SundaeSwap contract addresses (indicates DEX interaction)
  return (
    item.utxo?.inputs?.some(
      (input) =>
        input.address === SUNDAESWAP_V1_ORDER_ADDRESS ||
        input.address === SUNDAESWAP_V1_POOL_ADDRESS ||
        input.address === SUNDAESWAP_V3_POOL_ADDRESS
    ) ||
    item.utxo?.outputs?.some(
      (output) =>
        output.address === SUNDAESWAP_V1_ORDER_ADDRESS ||
        output.address === SUNDAESWAP_V1_POOL_ADDRESS ||
        output.address === SUNDAESWAP_V3_POOL_ADDRESS
    ) ||
    cardano?.body?.outputs?.some(
      (output) =>
        output.address === SUNDAESWAP_V1_ORDER_ADDRESS ||
        output.address === SUNDAESWAP_V1_POOL_ADDRESS ||
        output.address === SUNDAESWAP_V3_POOL_ADDRESS
    )
  ) ?? false;
};

export const isSplash = (item: StoredTransaction): boolean => {
  if (!isCardanoTx(item)) return false;
  // Splash DEX batcher key (primary indicator)
  const SPLASH_BATCHER_KEY = '5cb2c968e5d1c7197a6ce7615967310a375545d9bc65063a964335b2';

  // Splash order script hash
  const SPLASH_ORDER_SCRIPT_HASH = '464eeee89f05aff787d40045af2a40a83fd96c513197d32fbc54ff02';

  // Check for Splash batcher key in required signatures (indicates DEX interaction)
  const hasSplashBatcherKey = item.body?.requiredExtraSignatures?.some((sig) => sig === SPLASH_BATCHER_KEY);

  // Check for Splash order script in witness scripts
  const hasSplashScript = item.witness?.scripts?.some(
    (script) => Serialization.Script.fromCore(script).hash() === SPLASH_ORDER_SCRIPT_HASH
  );

  return hasSplashBatcherKey || hasSplashScript || false;
};

export const isMuesliSwap = (item: StoredTransaction): boolean => {
  const cardano = isCardanoTx(item) ? item : undefined;
  // MuesliSwap order address
  const MUESLISWAP_ORDER_ADDRESS =
    'addr1zyq0kyrml023kwjk8zr86d5gaxrt5w8lxnah8r6m6s4jp4g3r6dxnzml343sx8jweqn4vn3fz2kj8kgu9czghx0jrsyqqktyhv';

  // Check for MuesliSwap order contract address (indicates DEX interaction)
  const hasMuesliSwapOrderAddress =
    item.utxo?.inputs?.some((input) => input.address === MUESLISWAP_ORDER_ADDRESS) ||
    item.utxo?.outputs?.some((output) => output.address === MUESLISWAP_ORDER_ADDRESS) ||
    cardano?.body?.outputs?.some((output) => output.address === MUESLISWAP_ORDER_ADDRESS);

  const enrichedOutputs = cardano?.body?.outputs as Array<Cardano.TxOut & { datum?: { cbor?: string } }>;
  const enrichedDatums = cardano?.witness?.datums as Array<{ cbor?: string }> | undefined;

  // Check for MuesliSwap V1 pool NFT policy in datum CBOR (indicates pool interaction)
  const hasMuesliSwapV1InDatum =
    enrichedDatums?.some((datum) =>
      datum.cbor?.includes('909133088303c49f3a30f1cc8ed553a73857a29779f6c6561cd8093f')
    ) ||
    enrichedOutputs?.some((output) =>
      output.datum?.cbor?.includes('909133088303c49f3a30f1cc8ed553a73857a29779f6c6561cd8093f')
    );

  // Check for MuesliSwap V2 pool NFT policy in datum CBOR (indicates pool interaction)
  const hasMuesliSwapV2InDatum =
    enrichedDatums?.some((datum) =>
      datum.cbor?.includes('7a8041a0693e6605d010d5185b034d55c79eaf7ef878aae3bdcdbf67')
    ) ||
    enrichedOutputs?.some((output) =>
      output.datum?.cbor?.includes('7a8041a0693e6605d010d5185b034d55c79eaf7ef878aae3bdcdbf67')
    );

  // Check for MuesliSwap factory token in assets (indicates pool interaction)
  const hasMuesliSwapFactoryToken = item.assets?.some((asset) =>
    asset.unit?.includes('de9b756719341e79785aa13c164e7fe68c189ed04d61c9876b2fe53f4d7565736c69537761705f414d4d')
  );

  return hasMuesliSwapOrderAddress || hasMuesliSwapV1InDatum || hasMuesliSwapV2InDatum || hasMuesliSwapFactoryToken || false;
};

export const isCashback = (item: StoredTransaction): boolean => {
  return !!item.utxo?.inputs?.some((input) =>
    [
      'DdzFFzCqrhtBatWqyFge4w6M6VLgNUwRHiXTAg3xfQCUdTcjJxSrPHVZJBsQprUEc5pRhgMWQaGciTssoZVwrSKmG1fneZ1AeCtLgs5Y',
      'addr1qxj7hjwxkxlf2tyahw5fchm2w5tjm5xcedqywyd9gjh8hhpq3lssfl2enmaypvwdyfmpcvzkpdtlpa8ur332rnc0ksyq7eq6sd',
    ].includes(input.address)
  );
};

export const isStakeRegistration = (item: StoredTransaction): boolean => {
  if (!isCardanoTx(item)) return false;
  const certs = item.body?.certificates;
  return (
    (certs?.length ?? 0) > 0 &&
    certs!.some(
      (certificate) =>
        certificate.__typename === Cardano.CertificateType.StakeRegistration ||
        certificate.__typename === Cardano.CertificateType.StakeRegistrationDelegation ||
        certificate.__typename === Cardano.CertificateType.Registration
    )
  );
};

export const isStakeDeRegistration = (item: StoredTransaction): boolean => {
  if (!isCardanoTx(item)) return false;
  const certs = item.body?.certificates;
  return (
    (certs?.length ?? 0) > 0 &&
    certs!.some(
      (certificate) =>
        certificate.__typename === Cardano.CertificateType.Unregistration ||
        certificate.__typename === Cardano.CertificateType.StakeDeregistration
    )
  );
};

// ---------------------------------------------------------------------------
// Gero NFT market: what a transaction did to the wallet's listings
// ---------------------------------------------------------------------------

/** The market actions a transaction can be tagged with: the suffix of `nftMarket.activity.<action>`. */
export type GeroMarketAction = 'listed' | 'repriced' | 'cancelled' | 'sold' | 'bought' | 'moved';

const LEGACY_SCRIPT_HASHES: ReadonlySet<string> = new Set(Object.values(LEGACY_SCRIPTS).map((script) => script.scriptHash));
/** The pinned reference scripts a closed marketplace's cancel carries (a move is such a cancel plus a Gero listing). */
const LEGACY_REFERENCE_SCRIPTS: ReadonlySet<string> = new Set(Object.values(LEGACY_SCRIPTS).map((script) => script.referenceScript.toLowerCase()));

/** The stake KEY hash of a base address, lower case; null for any other shape (a script, a pointer, unreadable). */
function stakeKeyHashOfAddress(address: string | undefined | null): string | null {
  if (!address) return null;
  try {
    const stake = Cardano.Address.fromBech32(address).asBase()?.getStakeCredential();
    return stake?.type === Cardano.CredentialType.KeyHash ? String(stake.hash).toLowerCase() : null;
  } catch {
    return null;
  }
}

const marketHashesOf = (ctx: TxClassifyContext): ReadonlySet<string> => ctx.marketScriptHashes ?? new Set<string>();
const atScript = (address: string | undefined | null, hashes: ReadonlySet<string>): boolean => hashes.has(paymentScriptHash(address ?? undefined) ?? '');

/**
 * `txHash#index` of every reference input of a record that carries its body (decoded from the
 * CBOR, so live records have it too; a thin history record without CBOR has none).
 */
function referenceInputsOf(item: StoredTransaction): Set<string> {
  const refs = new Set<string>();
  if (!isCardanoTx(item)) return refs;
  for (const ref of item.body?.referenceInputs ?? []) {
    if (ref?.txId) refs.add(`${String(ref.txId).toLowerCase()}#${ref.index}`);
  }
  return refs;
}

const referencesAny = (refs: ReadonlySet<string>, scripts: ReadonlySet<string> | undefined): boolean =>
  !!scripts && [...scripts].some((script) => refs.has(script));

/**
 * Whether a transaction touches the Gero market: an input or an output at any configured
 * deployment's listing script, or the deployment's reference script among its reference inputs (the
 * only trace a live record leaves when the addresses of its inputs are not known yet). The listing
 * address is matched on its payment credential, as it carries its seller's own stake key, so no
 * single bech32 string covers every listing. Hashes and reference scripts come from the reviewed
 * deployments (nftMarketDeployments.ts), never from here.
 */
export const isGeroMarket = (item: StoredTransaction, ctx: TxClassifyContext): boolean => {
  const hashes = marketHashesOf(ctx);
  if (hashes.size === 0) return false;
  return addressesOf(item).some((address) => atScript(address, hashes)) || referencesAny(referenceInputsOf(item), ctx.marketReferenceScripts);
};

/**
 * Whether a listing the transaction CREATES is the wallet's own: its address carries the wallet's
 * stake key, and its inline datum, when the record has one, names the wallet as owner (a payment
 * key) AND seller (an address), both halves, as the wallet's own listings are recognised
 * (ownListings.ts). Anyone can lock anything at the script under any stake key with any datum, so a
 * datum that does not read, or names someone else, is not. Outputs carry their inline datum on
 * every record, history and live; a missing one is not held against it.
 */
function isOwnListingOutput(output: { address?: string; inline_datum?: unknown }, ctx: TxClassifyContext): boolean {
  if (!ctx.stakeKeyHash || stakeKeyHashOfAddress(output.address) !== ctx.stakeKeyHash) return false;
  if (output.inline_datum === null || output.inline_datum === undefined || output.inline_datum === '') return true;
  try {
    const cbor = inlineDatumCbor(output.inline_datum);
    if (!cbor) return true;
    const datum = decodeListingDatum(cbor, ctx.network === Network.MAINNET ? Cardano.NetworkId.Mainnet : Cardano.NetworkId.Testnet);
    return !!ctx.paymentKeyHashes?.has(datum.owner) && ctx.walletAddresses.has(datum.sellerAddress);
  } catch {
    return false;
  }
}

/** An inline datum that is exactly a listing tag, `5820` and 32 bytes, lower case; null for anything else. */
function tagDatumOf(raw: unknown): string | null {
  if (typeof raw !== 'string' && (typeof raw !== 'object' || raw === null)) return null;
  try {
    const cbor = inlineDatumCbor(raw);
    const hex = cbor ? String(cbor).toLowerCase() : '';
    return /^5820[0-9a-f]{64}$/.test(hex) ? hex : null;
  } catch {
    return null;
  }
}

/**
 * The wallet sold something. Three things, all read from the record:
 *  (a) one of its own outputs carries, as its inline datum, the tag of an input the transaction
 *      spends. The contract makes a buy pay the seller with the listing's tag as the datum
 *      (rules.md G1, verifyBuy `hasTag`), and the tag is a hash of that exact input's reference, so
 *      it binds the payout to the listing that was spent;
 *  (b) some output of the same transaction pays the network deployment's fee address, in full. A
 *      real purchase always does (one combined fee output, required by the contract), while the tag
 *      alone is a public hash anyone can write into an output they send to the wallet;
 *  (c) the wallet neither funds nor signs it (the caller checks this).
 * The listing's own datum is on no record (an input carries only its reference, address and amount),
 * so the input is judged by its address when that is known (at a deployment's script under the
 * wallet's stake key) and by the tag alone when it is not (a live record: the buyer's side of the
 * chain is not synced locally); (b) is what keeps the latter from being a forged label.
 */
function paidAsSeller(spent: readonly { tx_hash?: string; output_index?: number; address?: string | null }[], created: readonly { address?: string; inline_datum?: unknown }[], ctx: TxClassifyContext, hashes: ReadonlySet<string>): boolean {
  const payouts = new Set<string>();
  for (const output of created) {
    if (!output.address || !ctx.walletAddresses.has(output.address)) continue;
    const datum = tagDatumOf(output.inline_datum);
    if (datum) payouts.add(datum);
  }
  if (payouts.size === 0) return false;
  // (b) The fee address of a deployment of this network is paid: no purchase omits it.
  const feeAddresses = ctx.marketFeeAddresses;
  if (!feeAddresses || feeAddresses.size === 0 || !created.some((output) => !!output.address && feeAddresses.has(output.address))) return false;
  return spent.some((input) => {
    if (input.address) {
      // A known address must be a listing of this wallet's: at a deployment's script, under its stake key.
      if (!ctx.stakeKeyHash || !atScript(input.address, hashes) || stakeKeyHashOfAddress(input.address) !== ctx.stakeKeyHash) return false;
    }
    try {
      return payouts.has(`5820${listingTag(String(input.tx_hash), Number(input.output_index))}`);
    } catch {
      return false;
    }
  });
}

/**
 * What a transaction did with the wallet's Gero market listings, from which side the wallet is on
 * (read-only, on the stored record, no service called). It reads only what a stored record really
 * carries: history records keep an input's reference, address and amount; live records keep the
 * reference only, and the address once the producing output is synced locally. No input carries a
 * datum or a flag. Outputs carry their address and inline datum, and a record with a body keeps
 * its reference inputs and required signers.
 *
 *   listed     the wallet funds a new listing of its own; nothing of the market's is spent
 *   repriced   its own listing is spent (or the market's script ran) and a listing of its own is created
 *   cancelled  its own listing is spent (or the script ran with none known) and none is created, and the
 *              deployment's fee address is not paid
 *   sold       one of its own outputs carries the tag of a spent input, the deployment's fee address is paid,
 *              and the wallet funds none of it and signs none of it
 *   bought     a listing is spent (or the script ran and the wallet gained an NFT), the deployment's fee
 *              address is paid, and the wallet funds it
 *   moved      a closed marketplace's listing is spent (its input, or its reference script) and a Gero listing
 *              of the wallet's is created
 *
 * The fee address tells a cancel from a buy: the contract makes a buy pay one combined fee output at the
 * deployment's whole fee address and a cancel or reprice never does, so it decides between `cancelled`
 * and `bought` whoever signs (a buy may name its buyer as a required signer; a cancel may be recorded
 * without its owner's signature, and a listing locked under the wallet's stake key by a stranger and
 * bought by the wallet still pays it).
 *
 * Every tag but `sold` is anchored by the wallet being a party to the transaction: an input at one of
 * its own addresses funds it, or its key is a required signer, which a stranger cannot fake. `sold`
 * has no wallet input (a buyer pays), so it is anchored by the tag. Only a confirmed record has
 * outputs to read, so a pending one gets no tag until it confirms.
 */
export const geroMarketActions = (item: StoredTransaction, ctx: TxClassifyContext): GeroMarketAction[] => {
  const hashes = marketHashesOf(ctx);
  if (hashes.size === 0 || !item.utxo) return [];
  const refs = referenceInputsOf(item);
  const spent = (item.utxo.inputs ?? []).filter((input) => !refs.has(`${String(input.tx_hash).toLowerCase()}#${input.output_index}`));
  const created = item.utxo.outputs ?? [];
  if (spent.length === 0) return [];

  const walletFunds = spent.some((input) => !!input.address && ctx.walletAddresses.has(input.address));
  const signers = isCardanoTx(item) ? item.body?.requiredExtraSignatures ?? [] : [];
  const walletSigns = signers.some((signer) => !!ctx.paymentKeyHashes?.has(String(signer).toLowerCase()));

  const actions: GeroMarketAction[] = [];
  if ((walletFunds || walletSigns) && isGeroMarket(item, ctx)) {
    const geroIn = spent.filter((input) => atScript(input.address, hashes));
    const ownIn = geroIn.filter((input) => !!ctx.stakeKeyHash && stakeKeyHashOfAddress(input.address) === ctx.stakeKeyHash);
    const geroOut = created.filter((output) => atScript(output.address, hashes));
    const createsOwn = geroOut.some((output) => isOwnListingOutput(output, ctx));
    const refsGero = referencesAny(refs, ctx.marketReferenceScripts);
    const spendsLegacy = referencesAny(refs, LEGACY_REFERENCE_SCRIPTS) || spent.some((input) => LEGACY_SCRIPT_HASHES.has(paymentScriptHash(input.address ?? undefined) ?? ''));
    const gainsNft = (item.assets ?? []).some((asset) => asset.unit !== 'lovelace' && asset.quantity > 0);
    // A purchase always pays the deployment's fee address; a cancel and a reprice never do.
    const paysFee = !!ctx.marketFeeAddresses && created.some((output) => !!output.address && !!ctx.marketFeeAddresses?.has(output.address));

    if (spendsLegacy && createsOwn && geroIn.length === 0) actions.push('moved');
    else if (createsOwn && !spendsLegacy && geroIn.length === 0 && !refsGero) actions.push('listed');
    else if (createsOwn && !spendsLegacy && (ownIn.length > 0 || (refsGero && geroIn.length === 0))) actions.push('repriced');
    else if (geroOut.length === 0 && !paysFee && (ownIn.length > 0 || (refsGero && geroIn.length === 0))) actions.push('cancelled');
    if (walletFunds && paysFee && (geroIn.length > 0 || (refsGero && gainsNft))) actions.push('bought');
  }
  if (!walletFunds && !walletSigns && paidAsSeller(spent, created, ctx, hashes)) actions.push('sold');
  return actions;
};

/** Any recognised DEX/aggregator interaction — titles the tx "DEX Order". */
export const isDexTransaction = (item: StoredTransaction): boolean =>
  isMinswap(item) || isSundaeSwap(item) || isSplash(item) || isDexHunter(item) || isSteelSwap(item) || isGeroSwap(item);

/**
 * Adds the fund-movement part of a transaction's title. Certificate
 * transactions are titled by their certificates instead.
 */
export const addFundTransferStatus = (
  item: StoredTransaction,
  statuses: string[],
  t: Translator,
  ctx: TxClassifyContext,
): void => {
  if (isCardanoTx(item) && item.body?.certificates && item.body.certificates.length > 0) {
    return;
  }
  // A detected DEX interaction (swap / add-remove liquidity) reads wrong as
  // "Sent Funds". Title it "DEX Order" — accurate whichever pool op it is; the
  // venue tag (Minswap, etc.) names the platform.
  // An order spent without its pool came back unfilled: a refund, not a swap.
  if (isDexOrderCancellation(item)) {
    statuses.push(t('transactions.orderCancelled'));
    return;
  }
  if (isDexTransaction(item)) {
    statuses.push(t('transactions.dexOrder'));
    return;
  }
  // A reward withdrawal: named for it. Paid back to the wallet's own addresses it is
  // also an internal transfer, and was titled "Self Transfer".
  if (isWithdrawal(item, ctx)) {
    statuses.push(t('transactions.withdrawal'));
    if (isInternalTransfer(item, ctx)) return;
  }
  // Every input and output is the wallet's own: nothing left the wallet but the
  // fee, so "Sent Funds" would overstate it.
  if (isInternalTransfer(item, ctx)) {
    statuses.push(t('transactions.selfTransfer'));
    return;
  }
  const hasReceivedFunds = item.receivedAmount - item.sentAmount > 0;
  const hasSentFunds = item.receivedAmount - item.sentAmount < 0;
  const receivedTokenCount = item.assets?.filter((asset) => asset.unit !== 'lovelace' && asset.quantity > 0).length ?? 0;
  const sentTokenCount = item.assets?.filter((asset) => asset.unit !== 'lovelace' && asset.quantity < 0).length ?? 0;
  const hasReceivedTokens = receivedTokenCount > 0;
  const hasSentTokens = sentTokenCount > 0;

  // When tokens are present, a small ADA amount is just the min UTxO locked with the tokens.
  // In that case, label as token-only (e.g. "Received Tokens" instead of "Received Funds & Tokens").
  // TODO: min UTxO threshold (currently 2 ADA) should be derived from protocol params
  // (coinsPerUtxoByte) rather than hardcoded, as it can change with protocol updates.
  const netAdaAbs = Math.abs(item.receivedAmount - item.sentAmount) / 1_000_000;
  const isMinUtxoOnly = netAdaAbs <= 2;

  const receivedTokenLabel = receivedTokenCount === 1 ? t('transactions.receivedToken') : t('transactions.receivedTokens');
  const sentTokenLabel = sentTokenCount === 1 ? t('transactions.sentToken') : t('transactions.sentTokens');
  const receivedFundsAndTokensLabel = receivedTokenCount === 1 ? t('transactions.receivedFundsAndToken') : t('transactions.receivedFundsAndTokens');
  const sentFundsAndTokensLabel = sentTokenCount === 1 ? t('transactions.sentFundsAndToken') : t('transactions.sentFundsAndTokens');

  if (hasReceivedFunds && hasReceivedTokens && isMinUtxoOnly) {
    statuses.push(receivedTokenLabel);
  } else if (hasSentFunds && hasSentTokens && isMinUtxoOnly) {
    statuses.push(sentTokenLabel);
  } else if (hasReceivedFunds && hasReceivedTokens) {
    statuses.push(receivedFundsAndTokensLabel);
  } else if (hasSentFunds && hasSentTokens) {
    statuses.push(sentFundsAndTokensLabel);
  } else if (hasReceivedFunds && hasSentTokens) {
    statuses.push(t('transactions.receivedFundsAndSentTokens'));
  } else if (hasSentFunds && hasReceivedTokens) {
    statuses.push(t('transactions.sentFundsAndReceivedTokens'));
  } else if (hasReceivedFunds) {
    statuses.push(t('transactions.receivedFunds'));
  } else if (hasSentFunds) {
    statuses.push(t('transactions.sentFunds'));
  } else if (hasReceivedTokens) {
    statuses.push(receivedTokenLabel);
  } else if (hasSentTokens) {
    statuses.push(sentTokenLabel);
  }
};

/** The history list can supply pool tickers as they arrive. */
export const buildTxTitle = (
  item: StoredTransaction,
  ctx: TxClassifyContext,
  t: Translator,
  poolTickers?: ReadonlyMap<string, string>,
): string => {
  switch (btcType(item)) {
    case undefined:
      break;
    case 'receive':
      return t('transactions.receivedFunds');
    case 'send':
      return t('transactions.sentFunds');
    case 'self':
      return t('transactions.selfTransfer');
    default:
      return t('transactions.transaction');
  }

  const statuses: string[] = [];
  if (isCardanoTx(item) && item.body?.certificates?.length > 0) {
    item.body.certificates.forEach((certificate: Cardano.Certificate) => {
      const ticker = 'poolId' in certificate && POOL_DELEGATION_CERTIFICATES.has(certificate.__typename)
        ? poolTickers?.get(certificate.poolId)
        : undefined;
      if (ticker) {
        statuses.push(...poolDelegationStatuses(certificate.__typename, ticker, t));
        return;
      }
      const status = getCertificateBaseStatus(certificate.__typename, t);
      if (status) statuses.push(status);
    });
  }
  addFundTransferStatus(item, statuses, t, ctx);
  // Nothing moved for the wallet (net zero ADA, no token change) and no certificate
  // or recognised venue: the row would have no title at all. Name it as the detail
  // view does.
  return statuses.length > 0 ? statuses.join(', ') : t('transactions.transaction');
};

// ---------------------------------------------------------------------------
// Row type: the glyph a transaction is drawn with
// ---------------------------------------------------------------------------

export type TxKind =
  | 'failed'
  | 'pending'
  | 'swap'
  | 'cancelled'
  | 'stake'
  | 'vote'
  | 'withdrawal'
  | 'self'
  | 'in'
  | 'out'
  | 'neutral';

/** Semantic tone of a glyph: incoming green, protocol actions the chain accent, the rest neutral. */
export type TxTone = 'in' | 'accent' | 'neutral' | 'warning' | 'error';

const GOVERNANCE_CERTIFICATES = new Set<string>([
  Cardano.CertificateType.VoteDelegation,
  Cardano.CertificateType.VoteRegistrationDelegation,
  Cardano.CertificateType.StakeVoteDelegation,
  Cardano.CertificateType.StakeVoteRegistrationDelegation,
  Cardano.CertificateType.RegisterDelegateRepresentative,
  Cardano.CertificateType.UnregisterDelegateRepresentative,
  Cardano.CertificateType.UpdateDelegateRepresentative,
  Cardano.CertificateType.AuthorizeCommitteeHot,
  Cardano.CertificateType.ResignCommitteeCold,
]);

export const TX_KIND_ICON: Record<TxKind, string> = {
  failed: 'mdi-alert-circle-outline',
  pending: 'mdi-clock-outline',
  swap: 'mdi-swap-horizontal',
  cancelled: 'mdi-undo-variant',
  stake: 'mdi-layers-outline',
  vote: 'mdi-vote-outline',
  withdrawal: 'mdi-hand-coin-outline',
  self: 'mdi-sync',
  in: 'mdi-arrow-bottom-left',
  out: 'mdi-arrow-top-right',
  neutral: 'mdi-swap-vertical',
};

export const TX_KIND_TONE: Record<TxKind, TxTone> = {
  failed: 'error',
  pending: 'warning',
  swap: 'accent',
  cancelled: 'neutral',
  stake: 'accent',
  vote: 'accent',
  withdrawal: 'in',
  self: 'neutral',
  in: 'in',
  out: 'neutral',
  neutral: 'neutral',
};

export const classifyTxKind = (item: StoredTransaction, ctx: TxClassifyContext, now: number = Date.now()): TxKind => {
  if (isPendingTooLong(item, now)) return 'failed';
  if (item.pending) return 'pending';
  if (isCardanoTx(item) && item.body?.certificates?.length) {
    return item.body.certificates.some((c) => GOVERNANCE_CERTIFICATES.has(c.__typename)) ? 'vote' : 'stake';
  }
  if (isDexOrderCancellation(item)) return 'cancelled';
  if (isDexTransaction(item)) return 'swap';
  if (isWithdrawal(item, ctx)) return 'withdrawal';
  const type = btcType(item);
  if (type === 'self' || isInternalTransfer(item, ctx)) return 'self';
  const net = item.receivedAmount - item.sentAmount;
  if (type === 'receive' || net > 0) return 'in';
  if (type === 'send' || net < 0) return 'out';
  // Token-only movement
  if (item.assets?.some((a) => a.unit !== 'lovelace' && a.quantity > 0)) return 'in';
  if (item.assets?.some((a) => a.unit !== 'lovelace' && a.quantity < 0)) return 'out';
  return 'neutral';
};

// ---------------------------------------------------------------------------
// Tags: protocol events, venues and contacts, drawn as neutral outlined tags
// ---------------------------------------------------------------------------

/** A transaction through Minswap's Forward Adapter (by its script or its 674 message). */
export const isMinswapForward = (item: StoredTransaction): boolean =>
  metadataMessages(item).some((m) => m.includes('Minswap: Forward Adapter')) ||
  addressesOf(item).some((address) => paymentScriptHash(address) === MINSWAP_FORWARD_ADAPTER_SCRIPT_HASH);

/** DEX venue tags another aggregator can route an order into. */
const ROUTED_VENUE_KEYS = new Set(['sundaeswap', 'wingriders', 'muesliswap', 'vyfi', 'splash']);

/**
 * Minswap's Forward Adapter routes an order into another DEX, so such a transaction
 * matched both: two equal venue tags ("Minswap", "SundaeSwap") read as two swaps.
 * They become one tag naming the DEX it was filled on and the route
 * ("SundaeSwap via Minswap"). Without a routed venue the Minswap tag stays.
 */
const routeThroughMinswap = (item: StoredTransaction, tags: TxTag[], t: Translator): void => {
  if (!isMinswapForward(item)) return;
  const routed = tags.filter((tag) => ROUTED_VENUE_KEYS.has(tag.key));
  if (routed.length === 0) return;
  const router = t('transactions.minswap');
  for (const tag of routed) tag.label = t('transactions.routedVia', { venue: tag.label, router });
  const minswap = tags.findIndex((tag) => tag.key === 'minswap');
  if (minswap !== -1) tags.splice(minswap, 1);
};

export interface TxTag {
  key: string;
  label: string;
  /** Contact tags carry a person icon. */
  icon?: string;
  /** ADA Handle tags render the `$` prefix. */
  handle?: boolean;
}

export const buildTxTags = (item: StoredTransaction, ctx: TxClassifyContext, t: Translator, kind: TxKind): TxTag[] => {
  const tags: TxTag[] = [];
  if (isStakeRegistration(item)) tags.push({ key: 'stakeRegistration', label: t('transactions.stakeRegistration') });
  if (isStakeDeRegistration(item)) tags.push({ key: 'stakeDeregistration', label: t('transactions.stakeDeregistration') });
  // A withdrawal row's title already says it; the tag is for one titled otherwise (an
  // unstake that also claims the rewards is titled by its certificate).
  if (kind !== 'withdrawal' && isWithdrawal(item, ctx)) tags.push({ key: 'withdrawal', label: t('transactions.withdrawal') });
  if (isCashback(item)) tags.push({ key: 'cashback', label: t('cashback.cashback') });
  // A plain self transfer already says so in its title, and a withdrawal is paid back to the wallet.
  if (kind !== 'self' && kind !== 'withdrawal' && isInternalTransfer(item, ctx)) tags.push({ key: 'internal', label: t('common.internal') });
  for (const contact of getTxContacts(item, ctx) ?? []) {
    tags.push(contact.isHandle
      ? { key: `handle-${contact.label}`, label: contact.label.replace(/^\$/, ''), handle: true }
      : { key: `contact-${contact.label}`, label: contact.label, icon: 'mdi-account-outline' });
  }
  if (isStrike(item)) tags.push({ key: 'strike', label: t('transactions.strike') });
  if (isDustRegistration(item, ctx)) tags.push({ key: 'dust', label: t('transactions.dustRegistration') });
  if (isDexHunter(item)) tags.push({ key: 'dexhunter', label: t('transactions.dexhunter') });
  if (isGeroSwap(item)) tags.push({ key: 'geroswap', label: t('transactions.geroSwap') });
  if (isSteelSwap(item)) tags.push({ key: 'steelswap', label: t('transactions.steelswap') });
  if (isMinswap(item)) tags.push({ key: 'minswap', label: t('transactions.minswap') });
  // Brand names, not copy
  if (isJpgStore(item)) tags.push({ key: 'jpgstore', label: 'jpg.store' });
  if (isWingRiders(item)) tags.push({ key: 'wingriders', label: t('transactions.wingRiders') });
  if (isMuesliSwap(item)) tags.push({ key: 'muesliswap', label: t('transactions.muesliswap') });
  if (isVyFi(item)) tags.push({ key: 'vyfi', label: 'VyFi' });
  if (isSundaeSwap(item)) tags.push({ key: 'sundaeswap', label: t('transactions.sundaeswap') });
  if (isSplash(item)) tags.push({ key: 'splash', label: t('transactions.splash') });
  routeThroughMinswap(item, tags, t);
  for (const action of geroMarketActions(item, ctx)) {
    tags.push({ key: `gero-market-${action}`, label: t(`nftMarket.activity.${action}`) });
  }
  return tags;
};

/** `filters.toCurrency` writes "- ₳1.00"; display a real minus sign. */
export const withMinusSign = (value: string): string => value.replace(/^- /, '− ');
