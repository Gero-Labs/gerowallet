---
paths:
  - "src/chrome/wcBitcoin.ts"
  - "src/services/walletConnect/**"
  - "src/popup/modules/views/BitcoinSignPsbt.vue"
  - "src/popup/modules/views/BitcoinSignMessage.vue"
---

# Bitcoin over WalletConnect (Reown's bip122 methods)

- **The session's account is the first address (0/0)**, `baseAddress`, and never changes. Where the coins are is told apart: `getAccountAddresses`, the session property `bip122_getAccountAddresses`, and the event `bip122_addressesChanged` (sent when the coins change, only to sessions of the open, unlocked wallet).
- **The address list** (`WalletBg.bitcoinAccountAddresses()`): the first address, those holding coins, the next two unused of each chain, never one outside the watched set. Each entry has its own public key. Never send the account key: it derives every address.
- **`planWcBitcoinRequest()` decides everything about a request** before the user is asked: answer, refuse, or ask. `finish` runs after approval and after the session was checked again, so it is the only place that broadcasts.
- **`signPsbt`** gives back signatures only for the inputs asked for (a device signs every own input), and only for the transaction that was asked about. An empty `signInputs` means the same as none. A dApp's own transaction is not recorded for Speed up.
- **`sendTransfer`** is built by the wallet: medium fee, fresh change. The dApp's `changeAddress` is not used. A `memo` is refused, never dropped: a deposit without its memo can be lost.
- **Hardware wallets** sign transactions in the popup, never the side panel, and refuse messages (4200) without asking the user.
- **After approval** (`wcRelease.ts`): nothing is broadcast for a request that expired or was answered, since the dApp would ask again and the user would pay twice. A request that was finished is never answered with an error, whatever happens to the answer.
- **The dApp never gets the wallet's own error text.**
- **Testnet is Testnet4** (`bip122:00000000da84f2bafbbc53dee25a72ae`). Reown AppKit has no Testnet4 network, so testing it needs a dApp of our own.
