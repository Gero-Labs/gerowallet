# Inspect a Cardano transaction in Gero Wallet

Unlock a Cardano account and open **Tools & Support → Developer tools**. You can also search for **CBOR** or choose **Import CBOR** in an empty Quick Send form.

The tools are switched on from Gero's side (`isDeveloperToolsEnabled`). If you do not see them, they are not on for your version yet.

## Decode a transaction

1. Choose **Transaction**. Select **Try an example** to explore the tools without signing, or paste a full transaction as CBOR hex. You can also drop a binary CBOR file, a text file with hex, or a JSON file with a `cborHex` field.
2. Select **Decode CBOR** or press **Ctrl+Enter** (**⌘+Enter** on Mac). **Paste and decode** reads the clipboard and decodes in one step.
3. Check the ID, fee in lovelace, byte count and input, output and signature counts. **Expand** opens a searchable JSON view. Use **Enter** and **Shift+Enter** to move between matches.

![Transaction CBOR beside decoded JSON and the transaction ID, using synthetic data](cardano-developer-tools.png)

**Copy JSON** and **Download JSON** give you the decoded data for debugging. Use **Copy transaction CBOR** when a tool needs the serialized transaction. Decoding runs locally. The transaction's `isValid` flag does not establish that the network will accept it.

## Compare dApp inputs and results

| Data | Tool |
| --- | --- |
| Full transaction passed to `signTx()` | Transaction |
| Witness set returned by `signTx()` | Witness set |
| One item from `getUtxos()` | UTxO, with a copyable `txId#index` reference |
| Payment or stake address | Address, for Bech32 and raw hex |
| UTF-8 text, hex, lovelace or a Value from `getBalance()` | Converters |

Each tool keeps its input in memory while you switch tabs. **Clear all tools**, leaving the page, switching accounts or locking the wallet clears the drafts. Never paste a recovery phrase or private key.

## Review, sign or submit

**Review transaction** can look up wallet inputs. Check the network, recipients, amounts, fees and other effects before approving anything. Watch-only accounts can inspect transactions.

**Sign without sending** adds your signature and preserves existing signatures. You can copy the new witnesses, copy the updated transaction or download its CBOR for another signer. Other signatures may still be needed. Anyone with a fully signed transaction can submit it.

To broadcast a signed transaction, select **Review submission** and confirm with **Slide to send**. Imported transactions always require this separate step, even when automatic submission is enabled.
