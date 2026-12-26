/**
 * "Prove for your phone", as a Midnight wallet's settings show and change it.
 *
 * The switch is about Midnight, and is shown only in a Midnight wallet (the owner's ask of
 * 2026-12-25). What it switches is kept with a CARDANO wallet: the phone asks for a proof over
 * that wallet's Remote signing pairing (`proveService.ts`), and this computer answers only while
 * that wallet is the open one (`walletManager.createCrossDeviceBridge`). So a Midnight wallet's
 * settings read and write the setting of its Cardano twin, the software wallet of the same
 * recovery phrase and account on the matching network, found by its account key.
 *
 * The twin is never the open wallet here (one wallet is open at a time, and this answers only for
 * an open Midnight one), so its stored row is the only copy and the worker's in-memory settings
 * are not involved: the Cardano wallet reads the row at its next login.
 */
import { Blockchain, WalletType } from '@/models/types';
import { isSameWalletKey } from '@/db/walletIdentity';
import { cardanoTwinNetwork } from '@/chains/midnight/midnightConfig';
import {
  hasProofServingDevice,
  isServingProofsTo,
  setDeviceServeProofs,
  setServeProofs,
  type RemoteSigningSettings,
} from './crossDeviceTrust';

/** A paired device as the page draws it. Never its key. */
export interface PhoneProvingDevice {
  deviceId: string;
  label: string;
  platform: string;
  serveProofs: boolean;
}

export interface PhoneProvingView {
  /** The Cardano wallet whose phone pairing the proving runs over; null: this Gero holds none. */
  wallet: { id: number; name: string } | null;
  /** Remote signing is on for that wallet, so a phone can be paired with it. */
  remoteSigning: boolean;
  serveProofs: boolean;
  devices: PhoneProvingDevice[];
}

/** The master switch, or with `deviceId` one paired device's own. */
export interface PhoneProvingChange {
  enabled: boolean;
  deviceId?: string;
}

type Listed = { id?: unknown; name?: unknown; chain?: unknown; network?: unknown; type?: unknown; publicKey?: unknown } | null | undefined;
type WalletList = Readonly<Record<string | number, Listed>> | null | undefined;

export interface PhoneProvingDeps {
  /** The open wallet when it is a Midnight one: its network and the account key of its Cardano side. */
  openMidnight: () => Promise<{ network: string; cardanoXpub?: string } | null>;
  wallets: () => Promise<WalletList>;
  /** A wallet's stored Remote signing settings; null when the read itself failed. */
  read: (walletId: number) => Promise<RemoteSigningSettings | null>;
  save: (walletId: number, settings: RemoteSigningSettings) => Promise<void>;
}

/**
 * The Cardano wallet a Midnight wallet's phone proving runs over: a software wallet (the kind
 * Remote signing pairs) with the Midnight wallet's own Cardano account key, on the network its
 * chain is anchored to.
 */
export function findCardanoTwin(
  wallets: WalletList,
  cardanoXpub: string | undefined,
  midnightNetwork: string,
): { id: number; name: string } | null {
  if (!cardanoXpub || !wallets) return null;
  const network = cardanoTwinNetwork(midnightNetwork);
  const twin = Object.values(wallets).find(wallet => !!wallet
    && wallet.chain === Blockchain.CARDANO
    && wallet.type === WalletType.Normal
    && wallet.network === network
    && typeof wallet.id === 'number'
    && typeof wallet.publicKey === 'string'
    && isSameWalletKey(Blockchain.CARDANO, wallet.publicKey, cardanoXpub));
  return twin ? { id: twin.id as number, name: typeof twin.name === 'string' ? twin.name : '' } : null;
}

const NO_WALLET: PhoneProvingView = { wallet: null, remoteSigning: false, serveProofs: false, devices: [] };

function viewOf(wallet: { id: number; name: string }, settings: RemoteSigningSettings): PhoneProvingView {
  return {
    wallet,
    remoteSigning: settings.enabled,
    serveProofs: settings.serveProofs,
    devices: Object.values(settings.trustedDevices).map(device => ({
      deviceId: device.deviceId,
      label: device.label,
      platform: device.platform,
      serveProofs: device.serveProofs === true,
    })),
  };
}

export function createPhoneProving(deps: PhoneProvingDeps) {
  // One change at a time: each reads the row, changes one thing and writes it back.
  let queue: Promise<unknown> = Promise.resolve();

  async function target(): Promise<{ id: number; name: string } | null | undefined> {
    const open = await deps.openMidnight();
    if (!open) return undefined;
    return findCardanoTwin(await deps.wallets(), open.cardanoXpub, open.network);
  }

  /** Settings that could not be read are not the defaults: showing or saving those would drop a pairing. */
  async function stored(walletId: number): Promise<RemoteSigningSettings> {
    const settings = await deps.read(walletId);
    if (!settings) throw new Error('unreadable');
    return settings;
  }

  return {
    /** Null while the open wallet is not a Midnight one. Throws `unreadable`. */
    async get(): Promise<PhoneProvingView | null> {
      const wallet = await target();
      if (wallet === undefined) return null;
      if (!wallet) return NO_WALLET;
      return viewOf(wallet, await stored(wallet.id));
    },

    set(change: PhoneProvingChange): Promise<PhoneProvingView | null> {
      const run = queue.then(async () => {
        const wallet = await target();
        if (wallet === undefined) return null;
        if (!wallet) return NO_WALLET;
        const before = await stored(wallet.id);
        const after = change.deviceId === undefined
          ? setServeProofs(before, change.enabled)
          : setDeviceServeProofs(before, change.deviceId, change.enabled);
        // `setDeviceServeProofs` answers the same object for a device that is not paired.
        if (after !== before) await deps.save(wallet.id, after);
        return viewOf(wallet, after);
      });
      queue = run.catch(() => undefined);
      return run;
    },
  };
}

/**
 * The worker's two serving gates: whether this computer says it can prove (`hasProver` in its
 * registration) and whether it proves for one device. Both follow the owner's stored switches,
 * and only while the feature itself is released (`isPhoneProvingEnabled`, read by the worker from
 * the flag mirror): held back, the card that shows the switches is hidden, so a switch turned on
 * earlier must not keep this computer advertised or serving where its owner cannot see it.
 * Both arguments are read at each ask.
 */
export function provingGates(offered: () => boolean, settings: () => RemoteSigningSettings) {
  return {
    isAdvertised: (): boolean => offered() && settings().serveProofs && hasProofServingDevice(settings()),
    isServingEnabled: (deviceId: string): boolean => offered() && isServingProofsTo(settings(), deviceId),
  };
}
