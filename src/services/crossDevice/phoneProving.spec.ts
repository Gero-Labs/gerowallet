// "Prove for your phone" as a Midnight wallet's settings show it: the setting is kept with the
// Cardano wallet of the same recovery phrase, whose phone pairing the proving runs over.
import { describe, expect, it, vi } from 'vitest';
import { Blockchain, WalletType } from '@/models/types';
import { defaultRemoteSigningSettings, type RemoteSigningSettings } from './crossDeviceTrust';
import { createPhoneProving, findCardanoTwin, provingGates, type PhoneProvingDeps } from './phoneProving';

const XPUB = 'a'.repeat(128);
const OTHER = 'b'.repeat(128);

const cardano = (id: number, over: Record<string, unknown> = {}) => ({
  id, name: `Cardano ${id}`, chain: Blockchain.CARDANO, network: 'Mainnet', type: WalletType.Normal, publicKey: XPUB, ...over,
});

function paired(over: Partial<RemoteSigningSettings> = {}): RemoteSigningSettings {
  return {
    ...defaultRemoteSigningSettings(),
    enabled: true,
    trustedDevices: {
      phone: { deviceId: 'phone', pubKey: 'pk1', label: 'Adam’s iPhone', platform: 'ios', trustedAt: 1 },
      tablet: { deviceId: 'tablet', pubKey: 'pk2', label: '', platform: 'android', trustedAt: 2, serveProofs: true },
    },
    ...over,
  };
}

function harness(start: {
  open?: { network: string; cardanoXpub?: string } | null;
  wallets?: Record<number, unknown>;
  stored?: Record<number, RemoteSigningSettings | null>;
} = {}) {
  const stored: Record<number, RemoteSigningSettings | null> = { 7: paired(), ...start.stored };
  const deps: PhoneProvingDeps = {
    openMidnight: vi.fn(async () => (start.open === undefined ? { network: 'Mainnet', cardanoXpub: XPUB } : start.open)),
    wallets: vi.fn(async () => (start.wallets ?? { 7: cardano(7), 9: { id: 9, name: 'Night', chain: Blockchain.MIDNIGHT, network: 'Mainnet' } }) as never),
    read: vi.fn(async (id: number) => (id in stored ? stored[id] : defaultRemoteSigningSettings())),
    save: vi.fn(async (id: number, settings: RemoteSigningSettings) => { stored[id] = settings; }),
  };
  return { deps, stored, proving: createPhoneProving(deps) };
}

describe('the Cardano wallet a Midnight wallet proves through', () => {
  it('is the software Cardano wallet with the same account key on the matching network', () => {
    const wallets = { 1: cardano(1, { publicKey: OTHER }), 2: cardano(2, { network: 'Preprod' }), 3: cardano(3) };
    expect(findCardanoTwin(wallets as never, XPUB, 'Mainnet')?.id).toBe(3);
    expect(findCardanoTwin(wallets as never, XPUB, 'Preprod')?.id).toBe(2);
    expect(findCardanoTwin(wallets as never, XPUB, 'Preview')).toBeNull();
  });

  it('is never a hardware or watched wallet with that key, nor a wallet of another chain', () => {
    const wallets = {
      1: cardano(1, { type: WalletType.Ledger }),
      2: cardano(2, { chain: Blockchain.BITCOIN }),
      3: { id: 3, name: 'Night', chain: Blockchain.MIDNIGHT, network: 'Mainnet', publicKey: XPUB },
    };
    expect(findCardanoTwin(wallets as never, XPUB, 'Mainnet')).toBeNull();
  });

  it('is nobody when the Midnight record names no Cardano key, or the list is missing', () => {
    expect(findCardanoTwin({ 1: cardano(1) } as never, undefined, 'Mainnet')).toBeNull();
    expect(findCardanoTwin({ 1: cardano(1) } as never, '', 'Mainnet')).toBeNull();
    expect(findCardanoTwin(null, XPUB, 'Mainnet')).toBeNull();
    expect(findCardanoTwin({ 1: null, 2: undefined } as never, XPUB, 'Mainnet')).toBeNull();
  });
});

describe('what a Midnight wallet is shown', () => {
  it('the Cardano wallet by name, its switch, and each paired device with its own', async () => {
    const { proving } = harness();
    expect(await proving.get()).toEqual({
      wallet: { id: 7, name: 'Cardano 7' },
      remoteSigning: true,
      serveProofs: false,
      devices: [
        { deviceId: 'phone', label: 'Adam’s iPhone', platform: 'ios', serveProofs: false },
        { deviceId: 'tablet', label: '', platform: 'android', serveProofs: true },
      ],
    });
  });

  it('never a device key: only what the page draws', async () => {
    const { proving } = harness();
    expect(JSON.stringify(await proving.get())).not.toMatch(/pk1|pk2|pubKey/);
  });

  it('no wallet when this Gero holds no Cardano wallet of that phrase', async () => {
    const { proving, deps } = harness({ wallets: { 1: cardano(1, { publicKey: OTHER }) } });
    expect(await proving.get()).toEqual({ wallet: null, remoteSigning: false, serveProofs: false, devices: [] });
    expect(deps.read).not.toHaveBeenCalled();
  });

  it('nothing at all while the open wallet is not a Midnight one', async () => {
    const { proving, deps } = harness({ open: null });
    expect(await proving.get()).toBeNull();
    expect(deps.wallets).not.toHaveBeenCalled();
  });

  it('a wallet with Remote signing off and nothing paired, as it is', async () => {
    const { proving } = harness({ stored: { 7: defaultRemoteSigningSettings() } });
    expect(await proving.get()).toEqual({ wallet: { id: 7, name: 'Cardano 7' }, remoteSigning: false, serveProofs: false, devices: [] });
  });

  it('says so when the Cardano wallet’s settings cannot be read, and never shows defaults in their place', async () => {
    const { proving } = harness({ stored: { 7: null } });
    await expect(proving.get()).rejects.toThrow('unreadable');
  });
});

describe('changing it from the Midnight wallet', () => {
  it('turns the Cardano wallet’s switch on and off, and keeps everything else it stores', async () => {
    const { proving, stored } = harness({ stored: { 7: paired({ policy: 'require_remote' }) } });
    expect((await proving.set({ enabled: true }))?.serveProofs).toBe(true);
    expect(stored[7]).toEqual(paired({ policy: 'require_remote', serveProofs: true }));
    expect((await proving.set({ enabled: false }))?.serveProofs).toBe(false);
    expect(stored[7]).toEqual(paired({ policy: 'require_remote' }));
  });

  it('turns one device on or off and leaves the others', async () => {
    const { proving, stored } = harness();
    const view = await proving.set({ deviceId: 'phone', enabled: true });
    expect(view?.devices.map(device => device.serveProofs)).toEqual([true, true]);
    await proving.set({ deviceId: 'tablet', enabled: false });
    expect(stored[7]?.trustedDevices['phone']?.serveProofs).toBe(true);
    expect(stored[7]?.trustedDevices['tablet']?.serveProofs).toBe(false);
    expect(stored[7]?.serveProofs).toBe(false);
  });

  it('writes nothing for a device that is not paired', async () => {
    const { proving, deps } = harness();
    await proving.set({ deviceId: 'stranger', enabled: true });
    expect(deps.save).not.toHaveBeenCalled();
  });

  it('writes nothing when the stored settings cannot be read: defaults must never replace a pairing', async () => {
    const { proving, deps } = harness({ stored: { 7: null } });
    await expect(proving.set({ enabled: true })).rejects.toThrow('unreadable');
    expect(deps.save).not.toHaveBeenCalled();
  });

  it('writes nothing with no Cardano wallet to write to, or with another chain open', async () => {
    const none = harness({ wallets: {} });
    expect(await none.proving.set({ enabled: true })).toEqual({ wallet: null, remoteSigning: false, serveProofs: false, devices: [] });
    expect(none.deps.save).not.toHaveBeenCalled();
    const cardanoOpen = harness({ open: null });
    expect(await cardanoOpen.proving.set({ enabled: true })).toBeNull();
    expect(cardanoOpen.deps.save).not.toHaveBeenCalled();
  });

  it('takes two quick changes one after the other, so neither is lost', async () => {
    const { proving, stored, deps } = harness();
    // A slow store: the second change must wait for the first to be written.
    const save = deps.save as ReturnType<typeof vi.fn>;
    const write = save.getMockImplementation() as (id: number, settings: RemoteSigningSettings) => Promise<void>;
    save.mockImplementation(async (id: number, settings: RemoteSigningSettings) => {
      await new Promise(resolve => setTimeout(resolve, 5));
      await write(id, settings);
    });
    await Promise.all([proving.set({ enabled: true }), proving.set({ deviceId: 'phone', enabled: true })]);
    expect(stored[7]?.serveProofs).toBe(true);
    expect(stored[7]?.trustedDevices['phone']?.serveProofs).toBe(true);
  });

  it('a change that failed does not hold up the next one', async () => {
    const { proving, deps, stored } = harness();
    (deps.save as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('disk'));
    await expect(proving.set({ enabled: true })).rejects.toThrow('disk');
    expect((await proving.set({ enabled: true }))?.serveProofs).toBe(true);
    expect(stored[7]?.serveProofs).toBe(true);
  });
});

// The feature's own flag (`isPhoneProvingEnabled`): while it is off the card is hidden, so a switch
// someone turned on earlier must not keep this computer advertised or serving behind their back.
describe('what the worker does with the stored switches', () => {
  const serving = () => paired({ serveProofs: true });

  it('with the feature released, follows them: advertised with a device on, serving that device only', () => {
    const gates = provingGates(() => true, serving);
    expect(gates.isAdvertised()).toBe(true);
    expect(gates.isServingEnabled('tablet')).toBe(true);
    expect(gates.isServingEnabled('phone')).toBe(false);
    expect(gates.isServingEnabled('stranger')).toBe(false);
  });

  it('with the feature released and the switch off, or no device on, advertises nothing', () => {
    expect(provingGates(() => true, () => paired()).isAdvertised()).toBe(false);
    const none = paired({ serveProofs: true });
    none.trustedDevices['tablet'] = { ...none.trustedDevices['tablet'], serveProofs: false };
    expect(provingGates(() => true, () => none).isAdvertised()).toBe(false);
  });

  it('with the feature held back, advertises nothing and serves nobody, whatever is stored', () => {
    const gates = provingGates(() => false, serving);
    expect(gates.isAdvertised()).toBe(false);
    expect(gates.isServingEnabled('tablet')).toBe(false);
  });

  it('reads both live: a flag or a switch that changes is followed at the next ask', () => {
    let offered = false;
    let settings = serving();
    const gates = provingGates(() => offered, () => settings);
    expect(gates.isServingEnabled('tablet')).toBe(false);
    offered = true;
    expect(gates.isServingEnabled('tablet')).toBe(true);
    settings = paired();
    expect(gates.isServingEnabled('tablet')).toBe(false);
  });
});
