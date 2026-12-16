# Wallet backups and hardware reconnection

## Back up selected wallets

Open **Settings → Back up wallets** from Profile or Security. Select the wallets to include, or choose **Select all wallets**. The picker includes testnets and groups linked accounts under their parent.

Review the access requirements before downloading. Choose a new file password of at least 16 characters. Save the encrypted JSON file and keep its password separately. You can select the downloaded file again to check that it matches the export. This check does not verify that you can unlock each wallet.

Keep your original recovery material. The file password opens the archive. The wallet still requires its original access method.

| Wallet | What you need to restore |
| --- | --- |
| Software wallet with a password | The original wallet password |
| Passkey wallet | The same PRF-capable passkey. A local ID conflict can require a second confirmation with that passkey. |
| Ledger, Trezor or Keystone | The matching hardware wallet. The backup contains public account details. |
| Details-only entries | The original recovery or sign-in method. Entries such as watch-only wallets, Google wallets and wallets with an extra spending password cannot be restored from this file. |

## Import a Gero backup

Open **Settings → Import wallets** or use the wallet setup screen. Select **Import Gero backup**, choose the JSON file and enter the file password. The backup supplies each wallet’s network.

Choose the wallet groups to restore. Existing accounts are skipped. Some networks require support to be enabled in Gero. Verify the selected wallets, then review and confirm the list. Gero preserves existing wallets. App locks and preferences are outside the archive.

## Reconnect hardware wallets

Hardware reconnection is in beta in 2.8.3 and is marked **Beta** in the app. If a device does not reconnect, pair it again from the wallet setup screen.

For a Gero file, select the hardware entries in the same import. For an encrypted Eternl 2.3.5 export, select **Eternl hardware wallets** and enter the export password. This route checks standard Cardano hardware accounts and skips software wallets. Cardano hardware pairing currently supports Mainnet.

- **Connect now** follows the pairing instructions for the selected device. For a Ledger Nano S, choose USB and open the relevant app on the device. Gero compares each requested account with its saved public key before adding the group. If an account differs, check the device and wallet selection.
- **Reconnect later** saves a reminder after you confirm the review screen. Gero stores the wallet and account names, network, device type and public account details locally in the current profile. This information can link accounts. The wallet stays outside the active list until verification succeeds.

To continue after a restart, choose **Import wallets → Reconnect hardware wallets** in the same profile. You can resume without the file or remove a reminder. Removing a reminder leaves the hardware wallet and any active wallets unchanged.

Hardware reconnection does not require recovery words or transaction approval. Signing still takes place on the hardware device.
