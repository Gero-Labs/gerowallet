---
paths:
  - "src/shared/utils/cip20*.ts"
  - "src/modules/gerovault/**"
  - "src/modules/transactions/**"
  - "src/modules/tax/**"
  - "src/**/*Send*"
---

## CIP-20 public payment messages

- Sends, vault deposits and payment requests can carry a public, permanent message under label 674. `src/shared/utils/cip20.ts` splits text into `msg` items of at most 64 UTF-8 bytes. Max accounts for the extra fee. A sweep puts the message on the final payment only. A batch payout repeats it on each payment transaction.
- The vault decoder accepts body key 7 only for canonical CIP-20-only auxiliary data whose hash matches the body. Keep `auxiliaryDataCbor` intact through export, offline review and assembly. Older vault clients reject bundles with this field. Upgrade all cosigners before attaching a message, or leave the field empty.
- Treat incoming messages as untrusted plain text. Keep private owner notes, references and tags out of the on-chain message. Public messages from loaded transactions appear in history and exports independently of the private export option.
- Use `publicMessageText` for dashboard, vault and tax CSV fields, including Koinly descriptions. It follows the same paragraph rules as the confirmation screen. Keep the original `msg` items in vault JSON and signing files.
