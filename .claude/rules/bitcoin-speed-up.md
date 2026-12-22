---
paths:
  - "src/chains/bitcoin/**"
  - "src/chrome/bitcoinSpeedUp.ts"
  - "src/modules/transactions/dialogs/BitcoinSpeedUpDialog.vue"
  - "src/modules/transactions/composables/useBitcoinDeviceSign.ts"
---

# Bitcoin Speed up (BIP-125)

- **What**: replaces a pending Bitcoin send with the same payment at a higher fee. Only sends made in Gero since this shipped: the worker records each one (`sendRecords.ts`: signed transaction plus the unsigned PSBT it came from) in the private store under `btcSendRecords:<walletId>`, never in `chrome.storage.local`. No Cancel and no child-pays-for-parent (user decisions).
- **Every new broadcast path must record** (`rememberBitcoinSend` in `background.ts`), or its sends cannot be sped up.
- **The page names only the send, a rate and the fee it showed.** The worker rebuilds from its record (`replacementTx.ts`) and refuses any other fee (`FEE_CHANGED`). Never take inputs, outputs or amounts from the page or a server.
- **What may change**: only the change output, or one confirmed coin added when change cannot pay. A silent payment never gets another input: its output is derived from them, so the recipient would lose the money. What is paid stays byte for byte; change is the last output and only when there are two or more.
- **Refused** when the original confirmed, someone spends one of its outputs, its coins went into another send, or the network could not be asked (`CHECK_FAILED`). A hardware replacement is checked again after the device signed.
- **Errors** are codes (`SPEED_UP_ERROR_CODES`) with fixed texts; device, library and server words are never shown.
