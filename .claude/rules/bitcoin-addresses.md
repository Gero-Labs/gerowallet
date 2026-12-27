---
paths:
  - "src/chains/bitcoin/**"
  - "src/chrome/walletBg.ts"
  - "src/chrome/background.ts"
  - "src/shared/composables/useBitcoinAddressUse.ts"
  - "src/modules/dashboard/dialogs/ReceiveDialog.vue"
  - "src/sidepanel/components/flows/ReceiveSheet.vue"
---

# Bitcoin addresses (BIP-44 change and receive)

- **Change goes to a new address on the change chain with every send.** The worker picks it (`WalletBg.nextBitcoinChange()`), never a page: after the highest index used by history, coins, send records or the saved floor (config row `bitcoinNextChange`). Asking uses nothing up, so a send rejected on a device wastes no address; `noteBitcoinChange()` in `broadcastBitcoinTx` does. Every new broadcast path must go through `broadcastBitcoinTx`.
- **Never use or show an address outside the watched set.** The server reports only watched addresses, so money sent past them would not show. `nextUnusedBitcoinIndex()` stays on the last watched address at the end of the set (500 per chain). A page cannot know the worker's exact depth, so it offers only `watched` (`surelyWatchedDepth()`), never `depth`.
- **The change output names its key path** (`changeOutput()`). That is how a Trezor knows it as change instead of a second payment, and how Speed up finds it. **The copy sent to a Ledger must not name it** (`withoutOutputPaths()`): hw-app-btc then asks the device two things at once and the send fails. The Ledger finds change by its script in the known addresses. Sends made before fresh addresses brought change to 0/0 with no path: `readOriginal()` still accepts that address.
- **Speed up keeps the original's change address.** A fresh one is used only when the original had no change.
- **Derive as deep as the coins and paths reach, never the first 20 only**: `psbtDerivationDepth()` for devices, `coinDerivationDepth()` for reviews, `findBitcoinDerivation()` for one address, `bitcoinAddressUse()` for the account.
- **Without Gero Sync, history is read before coins**: history says how deep the used addresses reach. An address emptied by a send is not a gap.
- **Pages read `useBitcoinAddressUse()`.** Receive (dashboard and side panel) and the balance card show the same address: the first after the last used one.
- **`baseAddress` (0/0) stays the wallet's fixed address** for dApps, WalletConnect and Buy/Sell. It is not where change or new receipts go, so its balance is not the wallet's.
