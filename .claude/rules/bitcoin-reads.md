---
paths:
  - "src/api/bitcoin-api*.ts"
  - "src/chains/bitcoin/**"
  - "src/shared/utils/ledger*.ts"
  - "src/modules/transactions/components/BitcoinSendForm.vue"
---

# Bitcoin explorer reads, fees and Ledger inputs

- **Unknown is not empty**: an address read that no provider answered throws (`BitcoinApi.readAddressList`). Never catch it per address: the balance or history would miss what is there. The whole sync fails and the wallet keeps what it has.
- **Stalls move on**: a timeout (15 s), a dropped connection, 429 and 5xx all ask the next provider. Only mainnet has a real backup; the two testnet entries are separate chains.
- **After a send** Gero Sync is asked once (`refreshAfterSend`, `webSocketService.checkNow`). The address-by-address poll runs only with the `isBitcoinGeroSyncEnabled` kill switch off: 80 and more requests a send stalled the status check of a Speed up.
- **The Send screen's fee** comes from `selectCoins` over the same coins, order and change address as `buildSimpleSendPsbt`. Change the worker's strategy and the dialog's together.
- **Ledger** gets the whole previous transaction of every coin except Taproot ones (`withPreviousTransactions`), each checked against its id. If one cannot be read, none is sent and the device shows its own "Unverified inputs" warning. Trezor Connect fetches them itself.
- **One Bitcoin send form**: `BitcoinSendForm.vue`, hosted by the dashboard's `BitcoinSendDialog` and the side panel's `BitcoinSendSheet` (`inPanel`: PassKey in its popup, USB only for Ledger, the panel's Keystone sheet). Never send Bitcoin from the Cardano `SendSheet`.
