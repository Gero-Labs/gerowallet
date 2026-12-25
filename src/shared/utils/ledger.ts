import TransportWebUSB from '@ledgerhq/hw-transport-webusb';
import BluetoothTransport from '@ledgerhq/hw-transport-web-ble';
import {
  Ada,
  DeviceStatusError,
  GetExtendedPublicKeysResponse,
  GetVersionResponse,
  TxOutputFormat,
} from '@cardano-foundation/ledgerjs-hw-app-cardano';
import AppBtc from '@ledgerhq/hw-app-btc';
import { classifyBitcoinLedgerError } from '@/chains/bitcoin/ledgerBitcoinErrors';
import { getAppAndVersion as getBtcAppAndVersion } from '@ledgerhq/hw-app-btc/lib/getAppAndVersion';
import { Blockchain, Key, Keys, Provider } from '@/models/types';
import snackbar from '@/plugins/snackbar';
import hardwareLoading from '@/plugins/hardwareLoading';
import i18n from '@/plugins/i18n';
import Transport from '@ledgerhq/hw-transport';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { hdPathToArray, toStakeAddress } from '@/chrome/serialization';
import { NetworkInfo } from '@/utils/networks';
import * as Crypto from '@cardano-sdk/crypto';
import { LedgerTxTransformerContext, LedgerKeyAgent } from '@cardano-sdk/hardware-ledger';
import { util } from '@cardano-sdk/key-management';
import { GroupedAddress, AddressType, KeyRole, AccountKeyDerivationPath, CommunicationType } from '@cardano-sdk/key-management';
import { Bip32PublicKey } from '@cardano-sdk/crypto';
import { bech32 } from 'bech32';
import { HexBlob } from '@cardano-sdk/util';
import { debugLog } from '@/utils/debug';
import { DeviceModel } from '@ledgerhq/devices';
import { signLedgerTransaction } from '@/shared/utils/ledgerSignTransaction';
import { assertCip113SignAllowed } from '@/shared/utils/cip113SignPreflight';
import { trackError } from '@/services/usageCounters/trackError';
import { assertNoVaultSignature } from '@/shared/utils/vaultSignGuard';
import { accountIndexFromKeys, assertAccountIndices, cardanoAccountPath, accountXpub, type AccountXpub } from '@/shared/utils/walletAccount';
import type { BitcoinHardwareAccount } from '@/chains/bitcoin/bitcoinKeyManager';
import { bitcoinAccountPath, bitcoinAddressPath, ledgerXpubVersion } from '@/chains/bitcoin/bitcoinPaths';
import { toAccountXpub } from '@/chains/bitcoin/bitcoinKeyManager';

/**
 * The wallet's network as the Ledger agent's chain. The device builds the body's network id,
 * every change address and a signed message's address from it, so a hard-coded chain signs
 * something the wallet did not hand it on any other network.
 */
const ledgerChainId = (network: NetworkInfo): Cardano.ChainId => ({
  networkId: network.networkId as Cardano.NetworkId,
  networkMagic: network.networkParams.networkMagic,
});

/** The device's status when the owner rejected on the device: 0x6985 on Cardano app 8, 0x6E09 on app 7. */
const LEDGER_REJECTED_ON_DEVICE: ReadonlySet<number> = new Set([0x6985, 0x6E09]);

/** No Ledger was found or picked (`wallet.ledgerNoDevice`). */
const isLedgerNoDeviceMessage = (message: string | undefined): boolean =>
  !!message && (message.includes('No device selected') || message.includes('device not found'));

const timeout = (ms: number, message: string) => {
  return new Promise((_, reject) => {
    setTimeout(() => {
      reject(new Error(message));
    }, ms);
  });
};

/** A connect that landed after a newer connection of the other kind: it closed itself (stepAsideForNewer). */
export const LEDGER_TRANSPORT_SUPERSEDED = 'Ledger connection replaced by a newer one';

export default {
  _transport: null,
  _transportType: null,
  _transportClose: null,
  /** A USB connect in progress: a second caller waits for it instead of opening a second picker. */
  _usbConnecting: null as Promise<Transport> | null,
  /** A Bluetooth connect in progress, shared the same way: two connects would open two GATT links. */
  _btConnecting: null as Promise<Transport> | null,
  /** Device calls in progress (a signature waiting on the device): releaseTransport leaves the connection open. */
  _inUse: 0,
  _ledger: null,
  usbDevice: undefined,
  async initLedger(isBluetooth: boolean, path: string): Promise<{
    productName: string;
    version: GetVersionResponse;
    hwPublicKey: string;
    keys: {
      chainCode: string;
      path: string;
      publicKey: string;
    }[],
    btSupported: boolean;
  }> {
    try {
      const { productName, version, btSupported, ledgerKeys } = await this.exportLedgerPublicKeys(isBluetooth, [path]);
      const bip32PublicKey: Bip32PublicKey = Bip32PublicKey.fromHex(ledgerKeys[0].publicKeyHex + ledgerKeys[0].chainCodeHex);
      const words = bech32.toWords(bip32PublicKey.bytes());
      const hwPublicKey = bech32.encode('xpub', words, 1023);
      const keys = [{
        chainCode: ledgerKeys[0].chainCodeHex,
        path: path,
        publicKey: ledgerKeys[0].publicKeyHex,
      }];
      return { productName, version, hwPublicKey, keys, btSupported };
    } catch (error: unknown) {
      console.log('[LEDGER] Error initializing Ledger:', error);
      snackbar.setError(error instanceof Error ? error.message : String(error));
      this.usbDevice = undefined;
    }
    return this.usbDevice;
  },
  /**
   * Pair several Cardano accounts at once: the device exports every account key in
   * one request, so the user confirms once however many accounts are asked for.
   * Throws instead of returning undefined, so the caller can show what went wrong.
   */
  async initLedgerAccounts(isBluetooth: boolean, accountIndices: number[]): Promise<{
    productName: string;
    btSupported: boolean;
    accounts: AccountXpub[];
  }> {
    const paths = assertAccountIndices(accountIndices).map(cardanoAccountPath);
    const { productName, btSupported, ledgerKeys } = await this.exportLedgerPublicKeys(isBluetooth, paths);
    if (ledgerKeys.length !== paths.length) throw new Error(i18n.t('welcome.hardwareConnectionFailed') as string);
    const accounts = ledgerKeys.map((key, i) => accountXpub(key.publicKeyHex, key.chainCodeHex, paths[i]));
    return { productName, btSupported, accounts };
  },
  /** Connects, reads the device model and Cardano app version, then exports the keys at `paths`. */
  async exportLedgerPublicKeys(isBluetooth: boolean, paths: string[]): Promise<{
    productName: string;
    version: GetVersionResponse;
    btSupported: boolean;
    ledgerKeys: GetExtendedPublicKeysResponse;
  }> {
    const transport: Transport = isBluetooth ? await this.connectViaBT() : await this.connectViaUSB();
    const ledger: Ada = new Ada(transport);
    hardwareLoading.setText('Retrieving Hardware Wallet Name ...');
    const deviceModel: DeviceModel = ledger.transport.deviceModel;
    const btSupported: boolean = !!deviceModel.bluetoothSpec
    console.log('[LEDGER] Device Model:', deviceModel);
    const productName: string = deviceModel.productName;
    hardwareLoading.setText('Retrieving Cardano App Version ...');
    const version: GetVersionResponse = await this.retrieveCardanoAppVersion(ledger);
    hardwareLoading.setText('Please Confirm Exporting Hardware Wallet Public Keys on Your Ledger Device.');
    const ledgerKeys: GetExtendedPublicKeysResponse = await ledger.getExtendedPublicKeys({
      paths: paths.map(hdPathToArray),
    });
    return { productName, version, btSupported, ledgerKeys };
  },
  async retrieveCardanoAppVersion(ledger: Ada): Promise<GetVersionResponse> {
    try {
      let version: GetVersionResponse;
      await Promise.race([
        timeout(10000, null), // 10,000 = the maximum time to wait
        (async (): Promise<void> => {
          version = await ledger.getVersion();
        })(),
      ]);
      return version;
    } catch (e) {
      throw new Error(i18n.t('wallet.ledgerAppVersionFailed') as string);
    }
  },
  async connectViaUSB(): Promise<Transport> {
    const isSupported: boolean = await TransportWebUSB.isSupported();
    if (isSupported) {
      if (this._transportClose) {
        await this._transportClose;
      }
      if (this._transport && this._transportType === 'WebUSB') {
        return this._transport;
      }
      // A Bluetooth connection left open is closed first, not dropped open. Unconditional: the
      // signature switching transports is the one using the device.
      if (this._transport) await this.closeTransport();
      // A Ledger this page already has permission for opens without Chrome's device picker,
      // so it needs no click. Only when none is permitted (first use, or Chrome forgot it after
      // a reboot or a replug) is the picker shown: Chrome draws it only right after a click.
      // An error opening a permitted device (locked, busy in Ledger Live) is thrown as it is:
      // showing the picker for it would only end in "No device selected".
      // The click that starts a signature and the signature itself can both connect (the swap
      // opens the Ledger on the Swap click), so a connect in progress is shared.
      if (this._usbConnecting) return this._usbConnecting;
      this._usbConnecting = (async (): Promise<Transport> => {
        const transport: Transport = (await TransportWebUSB.openConnected()) ?? (await TransportWebUSB.request());
        await this.stepAsideForNewer(transport, 'WebUSB');
        transport.on('disconnect', () => {
          // Only this transport's own disconnect clears it, never a newer one's.
          if (this._transport === transport) this.setActiveTransport(null, null);
        });
        this.setActiveTransport(transport, 'WebUSB');
        return transport;
      })().finally(() => {
        this._usbConnecting = null;
      });
      return this._usbConnecting;
      } else {
        throw new Error(i18n.t('wallet.ledgerWebUSBNotSupported') as string);
      }
  },
  async connectViaBT(): Promise<Transport> {
    console.log('[LEDGER-BT] Starting Bluetooth connection process...');

    const isSupported = await BluetoothTransport.isSupported();
    console.log('[LEDGER-BT] Bluetooth support check:', isSupported);

    if (isSupported) {
      if (this._transportClose) {
        console.log('[LEDGER-BT] Closing existing transport...');
        await this._transportClose;
      }
      if (this._transport && this._transportType === 'WebBLE') {
        console.log('[LEDGER-BT] Reusing existing Bluetooth transport');
        return this._transport;
      }
      // A USB connection left open is closed first, not dropped open. Unconditional: the
      // signature switching transports is the one using the device.
      if (this._transport) await this.closeTransport();

      if (this._btConnecting) return this._btConnecting;
      this._btConnecting = (async (): Promise<Transport> => {
        console.log('[LEDGER-BT] Creating new Bluetooth transport...');
        let transport: Transport;
        try {
          transport = await BluetoothTransport.create(12e3);
          console.log('[LEDGER-BT] Bluetooth transport created successfully:', transport);
        } catch (error) {
          console.error('[LEDGER-BT] Bluetooth transport creation failed:', error);
          throw error;
        }
        // Outside the try: stepping aside for a newer connection is not a failed connect.
        await this.stepAsideForNewer(transport, 'WebBLE');

        transport.on('disconnect', () => {
          console.log('[LEDGER-BT] Bluetooth transport disconnected');
          if (this._transport === transport) this.setActiveTransport(null, null);
        });

        this.setActiveTransport(transport, 'WebBLE');
        return transport;
      })().finally(() => {
        this._btConnecting = null;
      });
      return this._btConnecting;
      } else {
        throw new Error(i18n.t('wallet.ledgerBluetoothNotSupported') as string);
      }
  },
  /**
   * Close the open connection, if any, so the Ledger is free for Ledger Live or another
   * wallet. The next connect waits for the close and reopens it (without the device picker
   * when Chrome still permits the Ledger). With `only`, closes it only when it is still that
   * connection.
   */
  async releaseTransport(only?: Transport): Promise<void> {
    // A signature still waiting on the device keeps its connection.
    if (this._inUse > 0) return;
    // A caller freeing the connection it opened leaves a newer one (a retry's) alone.
    if (only && this._transport !== only) return;
    await this.closeTransport();
  },
  /** Close the open connection whoever is using it. releaseTransport is the guarded one. */
  async closeTransport(): Promise<void> {
    const transport: Transport | null = this._transport;
    if (!transport) return;
    this.setActiveTransport(null, null);
    const closing: Promise<void> = transport.close().catch((e: unknown) => debugLog('Ledger: closing the transport failed', e));
    this._transportClose = closing;
    await closing;
    if (this._transportClose === closing) this._transportClose = null;
  },
  /**
   * A connect that lands after a connection of the other kind was opened meanwhile (a slow
   * Bluetooth connect, a USB picker left open, while the user retried the other way) closes
   * itself and throws, instead of replacing the newer connection a signature may be using and
   * leaving it open unreferenced.
   */
  async stepAsideForNewer(transport: Transport, type: 'WebUSB' | 'WebBLE'): Promise<void> {
    if (!this._transport || this._transportType === type) return;
    debugLog(`Ledger: a ${type} connect landed after a newer ${this._transportType} connection; closing it`);
    await transport.close().catch((e: unknown) => debugLog('Ledger: closing a superseded transport failed', e));
    throw new Error(LEDGER_TRANSPORT_SUPERSEDED);
  },
  async whileInUse<T>(run: () => Promise<T>): Promise<T> {
    this._inUse += 1;
    try {
      return await run();
    } finally {
      this._inUse -= 1;
    }
  },
  setActiveTransport(transport: Transport, type: string) {
    this._transportClose = null;
    this._transport = transport;
    this._transportType = type;
    if (!this._transport && this._ledger) {
      this._ledger = null;
    }
  },

  /** Sign on the Ledger. The connection stays open while it runs (releaseTransport waits). */
  txToLedger(
    tx: Cardano.Tx,
    keys: Keys,
    utxos: Cardano.Utxo[],
    isUsb: boolean,
    network: NetworkInfo,
    originalTxCbor?: string,
  ): Promise<Cardano.Signatures> {
    return this.whileInUse(() => this._txToLedger(tx, keys, utxos, isUsb, network, originalTxCbor));
  },
  async _txToLedger(
    tx: Cardano.Tx,
    keys: Keys,
    utxos: Cardano.Utxo[],
    isUsb: boolean,
    network: NetworkInfo,
    originalTxCbor?: string
  ): Promise<Cardano.Signatures> {
    hardwareLoading.setText(i18n.t('wallet.ledgerPreparingTransaction') as string);
    // Use original CBOR if provided (for multisig) to preserve exact byte representation
    // This is critical for multisig transactions where another party has already signed the original bytes
    const deserializedTx: Serialization.Transaction = originalTxCbor
      ? Serialization.Transaction.fromCbor(Serialization.TxCBOR(originalTxCbor))
      : Serialization.Transaction.fromCore(tx);
    // Ledger signs in the page, which cannot read the CIP-113 refusal index; every caller,
    // the dApp approvals included, passes through here, so the worker is asked here.
    await assertCip113SignAllowed(deserializedTx.toCbor(), i18n.t('wallet.ledgerSigningFailed') as string);
    // No vault owner's signature outside the vault screen (vaultSignGuard.ts), before any device is opened.
    await assertNoVaultSignature(deserializedTx.toCore(), keys, utxos);
    const txBody: Cardano.TxBody = tx.body;
    const knownAddresses: GroupedAddress[] = this.createKnownAddressesFromKeys(keys, network);
    const inputResolver: Cardano.InputResolver = this.createInputResolver(utxos);
    const txInKeyPathMap = await util.createTxInKeyPathMap(txBody, knownAddresses, inputResolver);

    const ledgerTxTransformerContext: LedgerTxTransformerContext = {
      chainId: ledgerChainId(network),
      accountIndex: accountIndexFromKeys(keys),
      outputsFormat: tx.body.outputs.map(_out => TxOutputFormat.MAP_BABBAGE),
      collateralReturnFormat: TxOutputFormat.MAP_BABBAGE,
      txInKeyPathMap,
      knownAddresses,
    }

    hardwareLoading.setText(i18n.t('wallet.ledgerConnectingDevice') as string);
    const transport: Transport = isUsb ? await this.connectViaUSB() : await this.connectViaBT();
    const ledger: Ada = new Ada(transport);

    hardwareLoading.setText(i18n.t('wallet.ledgerVerifyingApp') as string);
    await this.ensureLedgerVersion(ledger);

    hardwareLoading.setText(i18n.t('wallet.ledgerInitializingSigning') as string);
    // `deviceConnection` is what makes the agent adopt the transport opened
    // above. Without it, createWithDevice falls through to
    // establishDeviceConnection, which opens its OWN WebUSB transport for
    // CommunicationType.Web — there is no BLE communication type. Over
    // Bluetooth that discarded the connected device and then died on
    // "SecurityError: ... requestDevice ... permission request" for want of a
    // user gesture; over USB it merely prompted the user with a second chooser.
    const ledgerKeyAgent: LedgerKeyAgent = await LedgerKeyAgent.createWithDevice({
      chainId: ledgerTxTransformerContext.chainId,
      accountIndex: ledgerTxTransformerContext.accountIndex,
      communicationType: CommunicationType.Web,
      deviceConnection: await LedgerKeyAgent.createDeviceConnection(transport),
    }, {
      bip32Ed25519: await Crypto.SodiumBip32Ed25519.create(),
      logger: console
    });

    hardwareLoading.setText(i18n.t('wallet.ledgerPleaseConfirmDevice') as string);
    const res: Cardano.Signatures = await signLedgerTransaction(ledgerKeyAgent, deserializedTx.body(), {
      knownAddresses,
      txInKeyPathMap,
    })
    hardwareLoading.setLoading(false);
    return res;
  },
  /**
   * Produce the pool-OWNER witness on the Ledger (POOL_REGISTRATION_AS_OWNER).
   * The tx's fee input/change belong to a software hot key (third-party from the
   * device), so the device is asked to witness ONLY its stake (owner) key — it
   * refuses payment inputs in this mode by protocol. knownAddresses includes the
   * stake path (via createKnownAddressesFromKeys) so the owner reward account
   * resolves to DEVICE_OWNED; the hot-key input is intentionally absent from
   * txInKeyPathMap so its path stays null (owner-mode requirement).
   *
   * TODO(device-e2e): confirmed against a real device in Task 7. If the SDK
   * rejects an input with no path entry at all (rather than a null path) for
   * owner mode, `txInKeyPathMap` may need the hot input present with an
   * explicit third-party/no-path marker instead of being omitted — adjust here.
   */
  poolOwnerWitness(
    tx: Cardano.Tx, keys: Keys, utxos: Cardano.Utxo[], isUsb: boolean, network: NetworkInfo,
  ): Promise<Cardano.Signatures> {
    return this.whileInUse(() => this._poolOwnerWitness(tx, keys, utxos, isUsb, network));
  },
  async _poolOwnerWitness(
    tx: Cardano.Tx, keys: Keys, utxos: Cardano.Utxo[], isUsb: boolean, network: NetworkInfo,
  ): Promise<Cardano.Signatures> {
    const deserializedTx: Serialization.Transaction = Serialization.Transaction.fromCore(tx);
    const knownAddresses: GroupedAddress[] = this.createKnownAddressesFromKeys(keys, network);
    // Owner mode: do NOT map the hot-key inputs to device paths.
    const txInKeyPathMap = {};

    hardwareLoading.setText(i18n.t('wallet.ledgerConnectingDevice') as string);
    const transport: Transport = isUsb ? await this.connectViaUSB() : await this.connectViaBT();
    const ledger: Ada = new Ada(transport);

    hardwareLoading.setText(i18n.t('wallet.ledgerVerifyingApp') as string);
    await this.ensureLedgerVersion(ledger);

    hardwareLoading.setText(i18n.t('wallet.ledgerInitializingSigning') as string);
    const ledgerKeyAgent: LedgerKeyAgent = await LedgerKeyAgent.createWithDevice(
      {
        chainId: ledgerChainId(network),
        accountIndex: accountIndexFromKeys(keys),
        communicationType: CommunicationType.Web,
        deviceConnection: await LedgerKeyAgent.createDeviceConnection(transport),
      },
      { bip32Ed25519: await Crypto.SodiumBip32Ed25519.create(), logger: console },
    );

    hardwareLoading.setText(i18n.t('wallet.ledgerPleaseConfirmDevice') as string);
    const res: Cardano.Signatures = await signLedgerTransaction(ledgerKeyAgent, deserializedTx.body(), {
      knownAddresses,
      txInKeyPathMap,
    });
    hardwareLoading.setLoading(false);
    return res;
  },
  async ensureLedgerVersion(ledger: Ada) {
    const version: GetVersionResponse = await ledger.getVersion();
    if (!version) throw new Error(i18n.t('wallet.ledgerAppClosed') as string);
  },
  signData(
    address: string, payload: string, network: NetworkInfo, accountIndex: number, isUsb: boolean, knownAddresses?: GroupedAddress[],
  ): Promise<{signatureHex: string; signingPublicKeyHex: string; addressFieldHex: string}> {
    return this.whileInUse(() => this._signData(address, payload, network, accountIndex, isUsb, knownAddresses));
  },
  async _signData(address: string, payload: string, network: NetworkInfo, accountIndex: number, isUsb: boolean, knownAddresses?: GroupedAddress[]): Promise<{signatureHex: string; signingPublicKeyHex: string; addressFieldHex: string}> {
    const transport: Transport = isUsb ? await this.connectViaUSB() : await this.connectViaBT();
    const ledger: Ada = new Ada(transport);
    await this.ensureLedgerVersion(ledger);

    // Create LedgerKeyAgent instance for proper CIP-8/CIP-30 signing
    const ledgerKeyAgent: LedgerKeyAgent = await LedgerKeyAgent.createWithDevice({
      chainId: ledgerChainId(network),
      accountIndex: accountIndex,
      communicationType: CommunicationType.Web,
      deviceConnection: await LedgerKeyAgent.createDeviceConnection(transport),
    }, {
      bip32Ed25519: await Crypto.SodiumBip32Ed25519.create(),
      logger: console
    });

    // Convert address from hex to bech32 if needed
    let cardanoAddress: Cardano.Address;
    let addressBech32: string;

    if (address.startsWith('addr') || address.startsWith('stake')) {
      // Already in bech32 format
      cardanoAddress = Cardano.Address.fromString(address);
      addressBech32 = address;
    } else {
      // Hex format - convert to Address object and then to bech32
      const addressBytes = Buffer.from(address, 'hex');
      cardanoAddress = Cardano.Address.fromBytes(addressBytes);
      addressBech32 = cardanoAddress.toBech32();
    }

    // Determine if signing with a payment address or reward account
    const isRewardAccount = cardanoAddress.getType() === Cardano.AddressType.RewardKey ||
                            cardanoAddress.getType() === Cardano.AddressType.RewardScript;

    const signWith = isRewardAccount
      ? (addressBech32 as Cardano.RewardAccount)
      : (addressBech32 as Cardano.PaymentAddress);

    // Sign using CIP-8 data signing
    const signature = await ledgerKeyAgent.signCip8Data({
      knownAddresses: knownAddresses || [],
      signWith,
      payload: HexBlob(payload)
    });

    // Convert to the expected response format
    // addressFieldHex must be hex bytes for COSE structure
    return {
      signatureHex: signature.signature,
      signingPublicKeyHex: signature.key,
      addressFieldHex: Cardano.Address.fromBech32(addressBech32).toBytes()
    };
  },

  /**
   * Create GroupedAddress[] from a Keys object for Ledger transaction context
   * Maps wallet keys to the format expected by LedgerTxTransformerContext
   */
  createKnownAddressesFromKeys(keys: Keys, network: NetworkInfo): GroupedAddress[] {
    const knownAddresses: GroupedAddress[] = [];
    const accountIndex = accountIndexFromKeys(keys);

    // Process payment addresses (External)
    keys.payment.forEach((key: Key, _arrayIndex: number) => {
      if (key.address && key.path) {
        try {
          const networkId = network.networkId === 1 ? Cardano.NetworkId.Mainnet : Cardano.NetworkId.Testnet;
          const pathArray = hdPathToArray(key.path);
          const derivationIndex = pathArray[pathArray.length - 1]; // Last index in the path

          knownAddresses.push({
            type: AddressType.External, // Payment addresses are external
            index: derivationIndex,
            networkId,
            accountIndex,
            address: key.address as Cardano.PaymentAddress,
            rewardAccount: toStakeAddress(key.address, networkId) as Cardano.RewardAccount,
            stakeKeyDerivationPath: this.getStakeKeyDerivationPath(key, keys.stake)
          });
        } catch (error) {
          console.warn(`[LEDGER] Failed to process payment address ${key.address}:`, error);
        }
      }
    });

    // Process change addresses (Internal)
    keys.change.forEach((key: Key, _arrayIndex: number) => {
      if (key.address && key.path) {
        try {
          const networkId = network.networkId === 1 ? Cardano.NetworkId.Mainnet : Cardano.NetworkId.Testnet;
          const pathArray = hdPathToArray(key.path);
          const derivationIndex = pathArray[pathArray.length - 1]; // Last index in the path
          knownAddresses.push({
            type: AddressType.Internal, // Change addresses are internal
            index: derivationIndex,
            networkId,
            accountIndex,
            address: key.address as Cardano.PaymentAddress,
            rewardAccount: toStakeAddress(key.address, networkId) as Cardano.RewardAccount,
            stakeKeyDerivationPath: this.getStakeKeyDerivationPath(key, keys.stake)
          });
        } catch (error) {
          console.warn(`[LEDGER] Failed to process change address ${key.address}:`, error);
        }
      }
    });

    // Process stake/reward addresses
    if (keys.stake && keys.stake.length > 0) {
      keys.stake.forEach((key: Key, _arrayIndex: number) => {
        if (key.address && key.path) {
          try {
            const networkId = network.networkId === 1 ? Cardano.NetworkId.Mainnet : Cardano.NetworkId.Testnet;
            const pathArray = hdPathToArray(key.path);
            const derivationIndex = pathArray[pathArray.length - 1]; // Last index in the path

            // For stake addresses, we add them as reward accounts
            knownAddresses.push({
              type: AddressType.External, // Stake addresses use External type
              index: derivationIndex,
              networkId,
              accountIndex,
              address: key.address as Cardano.PaymentAddress, // The stake address itself
              rewardAccount: key.address as Cardano.RewardAccount, // Same as address for stake keys
              stakeKeyDerivationPath: {
                role: KeyRole.Stake,
                index: derivationIndex
              } as AccountKeyDerivationPath
            });
          } catch (error) {
            console.warn(`[LEDGER] Failed to process stake address ${key.address}:`, error);
          }
        }
      });
    }

    debugLog('[LEDGER] Created known addresses:', knownAddresses.length);
    return knownAddresses;
  },

  /**
   * Get a stake key derivation path for a payment address
   */
  getStakeKeyDerivationPath(paymentKey: Key, stakeKeys: Key[]): AccountKeyDerivationPath | undefined {
    try {
      // Find the associated stake key for this payment address
      const paymentAddress: Cardano.Address = Cardano.Address.fromString(paymentKey.address);

      if (paymentAddress.getType() === Cardano.AddressType.BasePaymentKeyStakeKey ||
          paymentAddress.getType() === Cardano.AddressType.BasePaymentScriptStakeKey) {

        // For base addresses, we need to provide a stake key derivation path
        // Since asReward() is returning undefined, let's use the first available stake key
        if (stakeKeys && stakeKeys.length > 0 && stakeKeys[0].path) {
          const pathArray = hdPathToArray(stakeKeys[0].path);
          return {
            role: KeyRole.Stake,
            index: pathArray[pathArray.length - 1] // The last element is the index
          } as AccountKeyDerivationPath;
        }
      }

      return undefined; // No stake key derivation path for enterprise addresses
    } catch (error) {
      console.warn('[LEDGER] Failed to get stake key derivation path:', error);
      return undefined;
    }
  },

  /**
   * Create InputResolver from UTXO set for transaction input resolution
   * This allows the Ledger transaction context to resolve transaction inputs
   */
  createInputResolver(utxos: Cardano.Utxo[]): Cardano.InputResolver {
    return {
      resolveInput: async (txIn: Cardano.TxIn): Promise<Cardano.TxOut | null> => {
        try {
          // Find the UTXO that matches the transaction input
          const utxo: Cardano.Utxo = utxos.find(([hydratedTxIn, _txOut]) =>
            hydratedTxIn.txId === txIn.txId && hydratedTxIn.index === txIn.index
          );

          if (utxo) {
            return utxo[1]; // Return the TxOut part of the UTXO
          }

          console.warn('[LEDGER] Could not resolve input:', txIn);
          return null;
        } catch (error) {
          console.error('[LEDGER] Error resolving input:', error);
          return null;
        }
      }
    };
  },
  /**
   * The device's own status error behind a Ledger failure, or undefined. `LedgerKeyAgent` and
   * `signLedgerTransaction` wrap it (`TransportError` / `AuthenticationError`, a ComposableError
   * holding it as `innerError`), so a caller checking `instanceof DeviceStatusError` on what it
   * caught never sees it. Follows `innerError` and `cause` a few levels down.
   */
  ledgerDeviceStatus(e: unknown): DeviceStatusError | undefined {
    let current: unknown = e;
    for (let depth = 0; depth < 5 && current; depth++) {
      if (current instanceof DeviceStatusError) return current;
      const wrapped = current as { innerError?: unknown; cause?: unknown };
      current = wrapped.innerError ?? wrapped.cause;
    }
    return undefined;
  },
  /**
   * The text a signing screen shows for a Ledger failure: the device's status in the user's
   * language when there is one (a rejection on the device included, however the SDK wrapped it),
   * otherwise `fallback`. The raw message is never shown: it carries the SDK's wrapping
   * ("Ledger transport failed due to …") or a transport stack.
   */
  ledgerSignErrorText(e: unknown, fallback: string): string {
    const { message, recognized } = this.classifyLedgerError(e);
    return recognized ? message : fallback;
  },
  /**
   * Map a Ledger failure to the message a user can act on.
   *
   * `recognized` says whether the mapping actually identified the failure.
   * Callers rendering into a page should fall back to their own copy when it is
   * false: the unrecognized branch is where raw transport errors live, and those
   * carry bundle paths and line numbers that must not reach the UI.
   */
  classifyLedgerError(e: unknown): { message: string; recognized: boolean } {
    const rawMessage = (e as { message?: unknown } | null | undefined)?.message;
    const message = typeof rawMessage === 'string' ? rawMessage : undefined;
    const t = (key: string) => i18n.t(key) as string;

    const device = this.ledgerDeviceStatus(e);
    if (device) {
      switch (device.code) {
        case 0x5515:
        case 0x6E11:
          return { message: t('wallet.ledgerDeviceLockedError'), recognized: true };
        case 0x6E01:
          return { message: t('wallet.ledgerOpenCardanoApp'), recognized: true };
        case 0x6E00:
          return { message: t('wallet.ledgerInvalidState'), recognized: true };
        case 0x6E04:
          return { message: t('wallet.ledgerAppVersionNotSupported'), recognized: true };
        case 0x6E10:
          return { message: t('wallet.ledgerInvalidStateRestart'), recognized: true };
        case 0x6982:
          return { message: t('wallet.ledgerSecurityNotSatisfied'), recognized: true };
        // Rejected on the device: 0x6985 on Cardano app 8, 0x6E09 on app 7.
        case 0x6985:
        case 0x6E09:
          return { message: t('wallet.ledgerTransactionRejected'), recognized: true };
        case 0x6A80:
          return { message: t('wallet.ledgerInvalidData'), recognized: true };
        default: {
          // Keep the status code for debugging while providing user-friendly copy
          const errorCode = device.code ? ` (Error code: 0x${device.code.toString(16).toUpperCase()})` : '';
          return { message: `${t('common.error')}${errorCode}. ${t('wallet.ledgerConnectionError')}`, recognized: true };
        }
      }
    }
    if (message?.includes('NetworkError') || message?.includes('Unable to reset the device')) {
      return { message: t('wallet.ledgerConnectionError'), recognized: true };
    }
    if (isLedgerNoDeviceMessage(message)) {
      return { message: t('wallet.ledgerNoDevice'), recognized: true };
    }
    // "Must be handling a user gesture to show a permission request": the Ledger may well be
    // plugged in, but Chrome forgot it and the device picker was asked for too long after a
    // click. Trying again asks right after the click.
    if (message?.includes('user gesture')) {
      return { message: t('wallet.ledgerPickAgain'), recognized: true };
    }
    // connectViaUSB and connectViaBT throw these already translated.
    if (message === t('wallet.ledgerWebUSBNotSupported') || message === t('wallet.ledgerBluetoothNotSupported')) {
      return { message, recognized: true };
    }
    if (message?.includes('Failed to Retrieve Cardano App Version')) {
      return { message: t('wallet.ledgerCannotConnectApp'), recognized: true };
    }
    // txToLedger also throws already-localized strings of its own — an app that
    // is closed, a version that could not be read. Pass those through; the
    // caller decides whether an unrecognized message is safe to render.
    return { message: message || t('wallet.ledgerSigningFailed'), recognized: false };
  },

  /**
   * Counts a Ledger failure by code only, never its message: the device answering with a refusal
   * (locked, wrong app, version, data it will not sign) is `hw_refused`, no Ledger found or picked
   * is `hw_not_found`. The owner rejecting on the device is their choice, not a failure: not counted.
   */
  countLedgerFailure(e: unknown): void {
    const device = this.ledgerDeviceStatus(e);
    if (device) {
      if (!LEDGER_REJECTED_ON_DEVICE.has(device.code)) trackError('hw_refused');
      return;
    }
    const message = (e as { message?: unknown } | null | undefined)?.message;
    if (isLedgerNoDeviceMessage(typeof message === 'string' ? message : undefined)) trackError('hw_not_found');
  },

  ledgerErrorHandling(e: unknown) {
    this.countLedgerFailure(e);
    const { message, recognized } = this.classifyLedgerError(e);
    if (recognized) {
      snackbar.setError(message);
      return;
    }
    console.error('Error signing with Ledger:', e);
    snackbar.setError(`${message}. ${i18n.t('common.pleaseTryAgain')}`);
  },

  // ============================================================================
  // BITCOIN LEDGER INTEGRATION
  // ============================================================================

  /**
   * A Bitcoin Ledger failure as an Error a screen can show: the wrong app, a locked
   * device, a rejection (ledgerBitcoinErrors.ts) or no device picked in the user's
   * language, any other device status by its code. Any other error without a device
   * status (transport) is returned as it is. The original stays as `cause`.
   */
  bitcoinLedgerError(error: unknown, network: string): unknown {
    const failure = classifyBitcoinLedgerError(error, network);
    const t = (key: string, values?: Record<string, unknown>) => i18n.t(key, values ?? {}) as string;
    let text: string;
    switch (failure.kind) {
      case 'open-app':
        text = t(failure.testnet ? 'wallet.ledgerOpenBitcoinTestApp' : 'wallet.ledgerOpenBitcoinApp');
        break;
      case 'locked':
        text = t('wallet.ledgerDeviceLockedError');
        break;
      case 'rejected':
        text = t('wallet.ledgerTransactionRejected');
        break;
      default:
        if (failure.code === null) {
          // No Ledger picked, or the picker asked too long after the click: Chrome's own words help nobody
          const { message } = (error ?? {}) as { message?: unknown };
          const raw = typeof message === 'string' ? message : '';
          if (isLedgerNoDeviceMessage(raw)) text = t('wallet.ledgerNoDevice');
          else if (raw.includes('user gesture')) text = t('wallet.ledgerPickAgain');
          else return error;
          break;
        }
        text = t('wallet.ledgerDeviceError', { message: `0x${failure.code.toString(16).toUpperCase().padStart(4, '0')}` });
    }
    return new Error(text, { cause: error });
  },

  /**
   * Initialize Bitcoin Ledger connection and get extended public key (xpub)
   * @param isBluetooth - Use Bluetooth or USB connection
   * @param addressType - Bitcoin address type ('legacy', 'segwit', 'taproot')
   * @param accountIndex - Account index (default 0)
   * @param network - 'Mainnet' or 'Testnet' (determines BIP44 coin type)
   * @returns Bitcoin xpub, version, and device info
   */
  async initBitcoinLedger(isBluetooth: boolean, addressType: string = 'segwit', accountIndex: number = 0, network: string = 'Mainnet'): Promise<{
    productName: string;
    version: string;
    xpub: string;
    btSupported: boolean;
  }> {
    try {
      let transport: Transport;
      if (!isBluetooth) {
        transport = await this.connectViaUSB();
      } else {
        transport = await this.connectViaBT();
      }

      const btc = new AppBtc({ transport });

      hardwareLoading.setText('Retrieving Hardware Wallet Name ...');
      const deviceModel: DeviceModel = transport.deviceModel;
      const btSupported: boolean = !!deviceModel.bluetoothSpec;
      const productName: string = deviceModel.productName;

      hardwareLoading.setText('Retrieving Bitcoin App Version ...');
      let version = 'unknown';
      try {
        const appConfig = await getBtcAppAndVersion(transport);
        version = appConfig.version;
      } catch (e) {
        // Non-fatal: some app versions or states don't support getAppAndVersion
        console.warn('[LEDGER] Could not get Bitcoin app version (is Bitcoin app open?):', e);
      }

      hardwareLoading.setText('Please Confirm Exporting Hardware Wallet Public Key on Your Ledger Device.');

      const path = bitcoinAccountPath(network, addressType, accountIndex);

      // The app encodes the key with its own network's version and hw-app-btc refuses any
      // other: the Bitcoin Test app answers only a `tpub`. Ask for that, then store it in the
      // wallet's `xpub` form, as a software wallet does (a `tpub` would be refused by every
      // derivation). The key bytes are unchanged.
      const deviceXpub = await btc.getWalletXpub({ path, xpubVersion: ledgerXpubVersion(network) });
      const xpub = toAccountXpub(deviceXpub);

      return { productName, version, xpub, btSupported };
    } catch (error: unknown) {
      console.log('[LEDGER] Error initializing Bitcoin Ledger:', error);
      this.usbDevice = undefined;
      // The pairing step shows the message; showing it here too made two toasts.
      throw this.bitcoinLedgerError(error, network);
    }
  },

  /**
   * Get Bitcoin address from Ledger with optional verification on device screen
   * @param addressType - Bitcoin address type
   * @param accountIndex - Account index
   * @param addressIndex - Address index
   * @param isChange - Internal (change) address or external (receive)
   * @param verify - Display address on device for verification
   * @param isUsb - Use USB or Bluetooth
   * @returns Bitcoin address
   */
  async getBitcoinAddress(
    addressType: string = 'segwit',
    accountIndex: number = 0,
    addressIndex: number = 0,
    isChange: boolean = false,
    verify: boolean = false,
    isUsb: boolean = true,
    network: string = 'Mainnet'
  ): Promise<string> {
    try {
      const transport: Transport = isUsb ? await this.connectViaUSB() : await this.connectViaBT();
      const btc = new AppBtc({ transport });

      const path = bitcoinAddressPath(network, addressType, accountIndex, isChange, addressIndex);

      if (verify) {
        hardwareLoading.setText('Please Verify Address on Your Ledger Device.');
      }

      // Get address from Ledger
      const result = await btc.getWalletPublicKey(path, {
        format: addressType === 'legacy' ? 'legacy' : (addressType === 'taproot' ? 'bech32m' : 'bech32'),
        verify,
      });

      return result.bitcoinAddress;
    } catch (error: unknown) {
      console.error('[LEDGER] Error getting Bitcoin address:', error);
      throw this.bitcoinLedgerError(error, network);
    }
  },

  /**
   * Sign a Bitcoin transaction (PSBT) with the Ledger's account
   * @param psbt - Unsigned PSBT, hex or base64
   * @param account - The wallet's account: its xpub, network, address type and index
   * @param isUsb - Use USB or Bluetooth
   * @returns The same PSBT with the device's signatures, in hex (not finalized)
   */
  async signBitcoinTransaction(
    psbt: string,
    account: BitcoinHardwareAccount,
    isUsb: boolean = true
  ): Promise<string> {
    try {
      // Loaded here so the Cardano screens that use this module don't bundle Bitcoin's crypto.
      const { ledgerSignPsbtOptions, mergeLedgerSignatures, parseBitcoinPsbt, withoutOutputPaths, withPreviousTransactions } = await import('@/chains/bitcoin/ledgerPsbt');
      const { BitcoinApi } = await import('@/api/bitcoin-api');
      const unsigned = parseBitcoinPsbt(psbt, account.network);
      const options = ledgerSignPsbtOptions(account, unsigned);
      const transport: Transport = isUsb ? await this.connectViaUSB() : await this.connectViaBT();
      const btc = new AppBtc({ transport });

      hardwareLoading.setText('Please Confirm Transaction on Your Ledger Device.');

      // After connecting: WebUSB and Bluetooth need the click to be recent
      const api = new BitcoinApi({ chain: Blockchain.BITCOIN, network: account.network }, Provider.BLOCKSTREAM);
      const full = await withPreviousTransactions(unsigned, (txid) => api.getTransactionHex(txid));
      const { psbt: signed } = await btc.signPsbtBuffer(withoutOutputPaths(full).toBuffer(), options);

      hardwareLoading.setLoading(false);
      return mergeLedgerSignatures(unsigned, signed).toHex();
    } catch (error: unknown) {
      console.error('[LEDGER] Error signing Bitcoin transaction:', error);
      hardwareLoading.setLoading(false);
      throw this.bitcoinLedgerError(error, account.network);
    }
  },

  /**
   * Sign a message (BIP-137) with the key of the account's first receiving address,
   * m/purpose'/coin'/account'/0/0. The device shows the message, or its hash when the
   * text has characters it cannot display, and asks to confirm.
   * @param message - UTF-8 text
   * @param account - The wallet's account: its network, address type and index
   * @param isUsb - Use USB or Bluetooth
   * @returns Base64: header byte (31 + recovery id, compressed key), then r and s
   */
  async signBitcoinMessage(message: string, account: BitcoinHardwareAccount, isUsb: boolean = true): Promise<string> {
    try {
      const { bip137Signature } = await import('@/chains/bitcoin/bip137');
      const path = bitcoinAddressPath(account.network, account.addressType || 'segwit', account.accountIndex, false, 0);
      const transport: Transport = isUsb ? await this.connectViaUSB() : await this.connectViaBT();
      const btc = new AppBtc({ transport });
      // The caller's hardwareLoading.begin() already shows the translated prompt.
      const { v, r, s } = await btc.signMessage(path, Buffer.from(message, 'utf8').toString('hex'));
      hardwareLoading.setLoading(false);
      return bip137Signature(v, Buffer.from(r.padStart(64, '0') + s.padStart(64, '0'), 'hex'));
    } catch (error: unknown) {
      console.error('[LEDGER] Error signing Bitcoin message:', error);
      hardwareLoading.setLoading(false);
      throw this.bitcoinLedgerError(error, account.network);
    }
  },

  /**
   * Verify Bitcoin address on Ledger device screen
   * @param addressType - Bitcoin address type
   * @param accountIndex - Account index
   * @param addressIndex - Address index
   * @param isChange - Internal or external address
   * @param isUsb - Use USB or Bluetooth
   * @param network - The wallet's network, which picks the coin type of the path
   */
  async verifyBitcoinAddress(
    addressType: string = 'segwit',
    accountIndex: number = 0,
    addressIndex: number = 0,
    isChange: boolean = false,
    isUsb: boolean = true,
    network: string = 'Mainnet'
  ): Promise<void> {
    hardwareLoading.setLoading(true);
    try {
      await this.getBitcoinAddress(addressType, accountIndex, addressIndex, isChange, true, isUsb, network);
      hardwareLoading.setLoading(false);
      snackbar.fireSuccess(i18n.t('wallet.ledgerAddressVerified') as string);
    } catch (error: unknown) {
      hardwareLoading.setLoading(false);
      throw error;
    }
  }
};
