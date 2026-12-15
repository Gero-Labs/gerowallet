import { Blockchain, Network, WalletType } from '@/models/types';
import { WALLET_BACKUP_LIMIT, type Entry } from '@/shared/utils/walletArchive';
import { importAccountName, importWalletName } from '@/shared/utils/importWalletName';
import { inspectEnvelope, previewInventory, type PublicInventory } from './inventory';
import { withinV2 } from './envelope';

const networks = new Map([
  ['mainnet', Network.MAINNET],
  ['preprod', Network.PREPROD],
  ['preview', Network.PREVIEW],
]);
const devices = new Map([
  ['ledger', WalletType.Ledger],
  ['trezor', WalletType.Trezor],
  ['keystone', WalletType.Keystone],
]);

export function hardwareInventory(bytes: Uint8Array): Entry[] {
  const doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  const network = networks.get(doc?.network);
  if (
    doc?.version !== 'v2.3.5' ||
    !network ||
    !Array.isArray(doc.wallets) ||
    !doc.wallets.length ||
    doc.wallets.length > 100
  )
    throw new Error('Unsupported backup');
  let id = 0;
  return doc.wallets.map((item: unknown, pos: number): Entry => {
    // Treat both account lists as untrusted. The public inventory validator
    // cross-checks the two paths, indices, network, signer and xpub.
    const source = item as {
      wallet?: { signType: string; networkId: string; accountList: PublicInventory['accounts'] };
      settings?: { name?: string; networkId?: string; temporaryWallet?: { isTemporary?: boolean } };
      accountList?: (PublicInventory['details'][number] & { settings: { name?: string } })[];
    } | null;
    const w = source?.wallet;
    const type = devices.get(w?.signType ?? '');
    const chain = Blockchain.CARDANO;
    const name = importWalletName(source?.settings?.name) ?? (type ?? 'Eternl') + ' ' + (pos + 1);
    const skip = (issue: Entry['issue'], publicKey?: string): Entry => ({
      rows: [{ name, id: ++id, chain, network, ...(publicKey ? { publicKey } : {}) }],
      issue,
    });
    if (!w || source?.settings?.temporaryWallet?.isTemporary) return skip('unsupported');
    if (!type && w.signType !== 'mnemonic') return skip(w.signType === 'readonly' ? 'watch' : 'unsupported');
    const invalid = type ? 'unsupported' : 'softwareOnly';
    try {
      const details = source?.accountList;
      if (
        !Array.isArray(details) ||
        !Array.isArray(w.accountList) ||
        w.accountList.length > 101 ||
        source.settings?.networkId !== doc.network
      )
        return skip(invalid);
      const checked = previewInventory(
        { signType: w.signType, networkId: w.networkId, accounts: w.accountList, details },
        doc.network
      );
      // Software wallets stay disabled. Only the validated public key of
      // account zero is needed to identify an existing wallet in this profile.
      if (!type) return skip('softwareOnly', checked.accounts.find(a => a.index === 0)?.publicKey);
      if (
        checked.route !== 'pair-device' ||
        checked.skipped.length ||
        checked.needsAccountZero ||
        !checked.accounts.length
      )
        return skip('unsupported');
      const names = new Map(details.map(a => [a.account.path[2], importWalletName(a.settings.name)]));
      const rows = checked.accounts
        .sort((a, b) => a.index! - b.index!)
        .map(a => ({
          id: ++id,
          chain,
          network,
          type,
          publicKey: a.publicKey,
          accountIndex: a.index!,
          addressType: 'shelley',
          name: a.index ? (names.get(a.index) ?? importAccountName(name, a.index)) : name,
        }));
      return { rows, issue: 'hardware' };
    } catch {
      return skip(invalid);
    }
  });
}

export async function openHardwareInventory(text: string, password: string): Promise<Entry[]> {
  if (text.length > WALLET_BACKUP_LIMIT || !inspectEnvelope(text)) throw new Error('Unsupported backup');
  return withinV2(text.slice(10), { value: password }, hardwareInventory);
}
