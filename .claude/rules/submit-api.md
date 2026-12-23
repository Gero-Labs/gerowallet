---
paths:
  - "src/chrome/submit*.ts"
  - "src/**/walletLoader*.ts"
  - "src/**/*SubmitApi*"
  - "scripts/manifest*.ts"
---

## Submit API (per-wallet custom Cardano submit endpoint)
- Settings → Advanced lets a Cardano wallet send its signed transactions to a user-chosen endpoint (POST `application/cbor`, 30 s timeout, `redirect: 'error'`); rows `submitApi` (public) and `submitApiAuth` (header value) live in the per-wallet `config` table, no schema bump.
- `src/chrome/submitRouter.ts` is the single choke point (`submitCardanoTx`): every Cardano submit goes through it, each caller passing its own 2.7.2 call as `defaultSubmit`. The router re-validates the stored row on every submit and checks the returned hash against the local tx id.
- The secret row `submitApiAuth` is filtered by `PRIVATE_CONFIG_KEYS` (`walletLoader.ts`), so it never reaches `walletStore`, broadcasts or `chrome.storage.local`. Only the background reads it (`submitApiStore.ts`).
- Fail closed: an invalid, null or unreadable setting never falls back to Gero's path. Fallback happens only when the user opted in and the endpoint itself failed (never on a 400).
- The extension CSP is static and also governs the MV3 worker, so a user-chosen endpoint needs `https:` and `http:` in `connect-src` (`scripts/manifest.ts`). The router is the only code that sends to a user-chosen URL.
- Spec: `docs/superpowers/specs/2026-10-08-submit-api-design.md` (docs/ is gitignored).
