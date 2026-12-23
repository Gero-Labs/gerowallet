import { bech32 } from 'bech32';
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

/** The root key record of an Eternl software wallet, shape-checked; its keys are checked when opened. */
function rootRecord(rootKey: unknown) {
  const root = rootKey as { v?: unknown; pub?: unknown; prv?: unknown } | null;
  if (
    root?.v !== '2' ||
    typeof root.prv !== 'string' ||
    root.prv.length > 1024 ||
    !/^[a-f0-9]+$/i.test(root.prv) ||
    typeof root.pub !== 'string'
  )
    throw new Error('Unsupported root key');
  const { prefix, words } = bech32.decode(root.pub, 128);
  if (prefix !== 'xpub' || bech32.fromWords(words).length !== 64) throw new Error('Unsupported root key');
  return { rootPublic: root.pub, protectedRoot: root.prv };
}

// Hardware wallets come back as public accounts to check against the device. Software
// wallets come back with their root key still under the Eternl spending password: it is
// opened only in the page, per wallet, when the user enters that password (softwareSeal.ts).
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
      wallet?: { signType: string; networkId: string; accountList: PublicInventory['accounts']; rootKey?: unknown };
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
    // A device wallet whose accounts cannot be checked from the file keeps its device type and
    // nothing else, so the list can name the device and send the user to pair it directly.
    const refuse = (): Entry =>
      type ? { rows: [{ name, id: ++id, chain, network, type }], issue: 'hardware' } : skip('unsupported');
    try {
      const details = source?.accountList;
      if (
        !Array.isArray(details) ||
        !Array.isArray(w.accountList) ||
        w.accountList.length > 101 ||
        source.settings?.networkId !== doc.network
      )
        return refuse();
      const checked = previewInventory(
        { signType: w.signType, networkId: w.networkId, accounts: w.accountList, details },
        doc.network
      );
      const names = new Map(details.map(a => [a.account.path[2], importWalletName(a.settings.name)]));
      const rowsOf = (walletType: string, root?: { recoverySource: 'eternl' }) =>
        checked.accounts
          .sort((a, b) => a.index! - b.index!)
          .map(a => ({
            id: ++id,
            chain,
            network,
            type: walletType,
            publicKey: a.publicKey,
            accountIndex: a.index!,
            addressType: 'shelley',
            name: a.index ? (names.get(a.index) ?? importAccountName(name, a.index)) : name,
            // Every account of a software wallet is marked: none has a recovery phrase in Gero.
            ...(root ?? {}),
          }));
      if (!type) {
        // A software wallet: its CIP-1852 accounts (a 1854 multisig account is left out) and
        // its protected root key. Anything else in it means it is not imported.
        if (
          checked.route !== 'restore-software' ||
          checked.needsAccountZero ||
          !checked.accounts.length ||
          !checked.skipped.every(reason => reason === 'multisig')
        )
          return skip('unsupported');
        const eternl = rootRecord(w.rootKey);
        const rows = rowsOf(WalletType.Normal, { recoverySource: 'eternl' });
        if (rows[0].accountIndex !== 0) return skip('unsupported');
        return { rows, eternl };
      }
      // A device wallet: its CIP-1852 accounts, each checked against the device before saving.
      // As for a software wallet, a 1854 multisig account is left out and anything else refuses it.
      if (
        checked.route !== 'pair-device' ||
        !checked.skipped.every(reason => reason === 'multisig') ||
        checked.needsAccountZero ||
        !checked.accounts.length
      )
        return refuse();
      return { rows: rowsOf(type), issue: 'hardware' };
    } catch {
      return refuse();
    }
  });
}

export async function openHardwareInventory(text: string, password: string): Promise<Entry[]> {
  if (text.length > WALLET_BACKUP_LIMIT || !inspectEnvelope(text)) throw new Error('Unsupported backup');
  return withinV2(text.slice(10), { value: password }, hardwareInventory);
}
