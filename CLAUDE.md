# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

# Gero Wallet - Development Guide

Detailed rules live in `.claude/rules/` and load when you read or edit a matching file. Read the one that
covers your task before you plan it, even if no matching file is open yet: `state-storage`, `utxo-proofs`,
`i18n`, `cip113`, `dapp-staked`, `nft-market`, `cip20`, `gerovault-signing`, `gerovault-proposals`,
`multi-account`, `submit-api`, `bitcoin-speed-up`, `bitcoin-walletconnect`, `midnight`, `tax-view`, `agent-connector`, `announcements`, `usage-counters`,
`feature-flags` (read it before adding or reading a flag), `build-and-store`, `design-system`.

<!-- Maintainers: this file loads in every session, so keep it under 200 lines. Put a new rule in the
     .claude/rules/ file that covers its code, and add that code's paths to the file's `paths:` list. -->

## Overview
Cardano blockchain wallet Chrome extension (Manifest V3). Multi-chain light wallet with portfolio, staking, governance, DeFi, multi-sig, and SPO dashboard.

## Tech Stack
- **Frontend**: Vue.js 3.5 + TypeScript + Vuetify 4.2
- **Build**: Vite 7.3 (4 configs: main, background, content, inject)
- **State**: Custom Vue reactive stores (not Vuex)
- **DB**: Dexie (version in package-lock.json) (IndexedDB) with versioned schemas
- **Cardano**: `@cardano-sdk/core` (version in package-lock.json) (preferred for new features)
- **Hardware Wallets**: Ledger, Trezor, Keystone
- **Real-time**: Gero Sync — push-based WebSocket sync (`VITE_SYNC_WS_URL`)
- **Crypto**: Local chain SDK WASM, versioned password-secret encryption, and a separate PRF path

## Project Structure
```
src/
  chrome/          # Extension: background.ts, walletBg.ts, messaging.ts, cardanoJsSdkCbor.ts
  modules/         # Feature modules (Vue components): dashboard, staking, governance, swap, pool-operator, etc.
  stores/          # Vue reactive stores: walletStore, geroStore, networkStore, poolOperatorStore, etc.
  services/        # Business logic: sync, websocket (Gero Sync), walletManager, storeMessaging
  db/              # Database: gero-db.ts (app-level), wallet-db.ts (per-wallet)
  api/             # Data clients: Gero/Nexus plus direct Esplora, Koios and Midnight providers
  shared/          # Reusable: utils/, composables/, components/
  options/         # Extension options page entry
  popup/           # Active approval views rendered by the options router
  sidepanel/       # Extension side panel entry
```

## Critical Patterns

### Chrome Messaging
- **All wallet UI surfaces**: `Messaging.sendToBackgroundFromOptions()` for `MessageTypes.*`
- **dApp-facing registry**: `Messaging.sendToBackground()`; selection is by registry, not window type
- **Response format**: `{ data: { success, error?, result? }, target, sender }`
- **Background handler**: register with `app.addToOptions()`. The messaging listener keeps the channel open; call `sendResponse` exactly once on every path, including errors. The registered handler return value is ignored.

### State Management
- Stores use `broadcastFromBackground()` to sync across contexts
- **ALWAYS use in-memory state** as base for Chrome storage updates (prevents race conditions)
- **Never put a secret, a secret-derived hash, a key or a credential in `chrome.storage.local`**, and never let the worker trust a security-relevant value read back from it: every content script (and the Bring SDK inside ours) can read and rewrite it. Use `privateStore.ts` (extension-origin IndexedDB) or the wallet DBs; stores persisted through `StorePersister` take secrets out with `redact` and keep the authoritative copy of a field the worker relies on in `trustedFields`. The secret field lists are in `storageRedaction.ts`
- **A wallet's account key (`publicKey`, and a hardware record's `keys`: public key plus chain code) stays out of `chrome.storage.local` too** (`WALLET_RECORD_KEY_FIELDS`): it derives every address of the account, and no content script needs it. Pages get it from the extension's private copies until the port delivers: `walletStore.loggedWallet` is a trusted field, and `geroStore` keeps its wallet list under `store:geroStore.wallets` (`hydrateGeroStore()`, awaited by both page entry points). `midnightStore.addresses` is stored without `cardanoXpub` and `publicKeyHex` for the same reason; the worker reads those from the wallet record (`walletBg.getMidnightWalletKeys`). Never read a wallet's `publicKey` from a `chrome.storage.local` record
- **Never put multi-MB values in `chrome.storage.local`.** Each changed value is copied old+new, on Chrome's browser UI thread, into every `storage.onChanged` listener: the worker, every dashboard, and the Bring SDK in the content script of every frame of every tab. Whole-store rewrites froze all Chrome windows, other profiles included. `walletStore`/`networkStore`/`midnightStore` persist through `StorePersister` (`src/utils/storePersistence.ts`): a small record in `chrome.storage.local` plus bulk fields (transactions, UTxOs, tokens, collections, assets, …) in the `gero-store-cache` IndexedDB, written only when that field changed

### Database
- **App-level** (`gero-db.ts`): `GeroWalletDatabase` — wallets list, config, provider
- **Per-wallet** (`wallet-db.ts`): `wallet-{id}` — transactions, addresses, config, etc.
- **Always apply schema on EVERY open**, not just creation (prevents "No Table" errors)

### Cardano SDK
```typescript
import { Cardano, Serialization } from '@cardano-sdk/core';
// Use modern SDK for new features. Conversion: cardanoJsSdkCbor.ts
```

### Transaction Fee Calculation (Conway Era)
- `cardanoJsSdkCbor.ts`: `BrowserTxConstruction.minFee()` sizes unsigned transactions with unique dummy witnesses via the SDK, then adds `80 * minFeeCoefficient`. Already witnessed transactions use the SDK calculation directly
- `builder.ts`: Always create change output for certificate/withdrawal-only transactions
- `resolver.ts`: Recognizes Conway certificate types (Unregistration, Registration, StakeRegistrationDelegation)

## Commands
```bash
npm run dev              # Dev (all contexts)
npm run build            # Production build
npm run typecheck        # TypeScript check
npm run lint             # ESLint
npm test -- --maxWorkers=2 # Full unit suite
npm run design:check      # Design and contrast gates
```

While you work, run only the specs that cover your change (`npx vitest run <paths>`). Run the full unit suite
once, before the PR, and don't re-run what already passed unless the code changed since.

See [MAINTENANCE.md](MAINTENANCE.md) for diagnostic baselines and the
[release runbook](spikes/vue3-migration/RELEASE-READINESS.md) for qualified
packaging. Legacy `pack:*` utilities do not perform release qualification.
Releases run through `.github/workflows/chrome-web-store.yml`: its first job calls
`ci-cd.yml` to build and test the commit, the full gerowallet-e2e-tests isolated suites
run against that ZIP, and once the environment approves it tags `v<version>` and uploads
that exact ZIP (`.github/runbooks/chrome-web-store.md`). `ci-cd.yml` alone never tags.

## Key Rules

### ESLint
- **Fix ESLint issues in every file you touch** — resolve any existing or newly introduced ESLint errors/warnings before moving on

### i18n
- **Always use `$t()` for user-facing text** — never hardcode strings
- Translation files: `src/plugins/i18n/us.ts` (English), `de.ts` (German), `es.ts` (Spanish: neutral Latin American, tú, Lace terminology), `jp.ts` (Japanese: です・ます, never あなた, full-width punctuation, no space between Japanese and Latin text or a placeholder; the terms are in `.claude/skills/gerowallet-dev/references/i18n.md`)
- **When adding keys to `us.ts`, always add the corresponding German in `de.ts`, Spanish in `es.ts` and Japanese in `jp.ts`**. `src/plugins/i18n.parity.spec.ts` fails on any missing key, placeholder or plural drift
- **Before creating a new i18n key, search for an existing key with the same text** (e.g., `errors.insufficientBalance` already exists — reuse it instead of creating `perpetuals.insufficientBalance`)
- **One sentence is one message.** Never join translated fragments or append punctuation to one in a template or script (`{{ $t('a') }}: {{ value }}`), and never change a translation's case in code: use placeholders, `<i18n-t>` slots for a link or bold words, and `common.labelColon` / `common.labelValue` for "label: value". `src/plugins/i18n.joins.spec.ts` fails on a colon appended to a translation

### Vuetify
- `v-select`, `v-autocomplete`, `v-combobox`: **Always use `attach` prop** (prevents dropdown positioning issues on scroll)

### Vue Event Handlers
- **CRITICAL**: `@click="handler"` passes Event as first arg, overriding defaults. Use `@click="handler()"` when function has default params.
- **Enter handlers need no input-method check.** `installImeEnterGuard()` (`src/shared/utils/imeEnterGuard.ts`, called by both page entries before the app mounts) stops the Enter that confirms a Japanese, Chinese or Korean conversion, its `keydown` and its `keyup`, before any `@keyup.enter` / `@keydown.enter` sees it, and cancels the `keydown` so the browser does not submit the field's `<form>` either. A new page entry must install it too

### Security
- Write stored password secrets through `sealTextSecret` / `sealKeySecret` in
  `secretWriters.ts`: always purpose-bound `gpw2`. Existing secrets move to it on
  unlock (`secretMigration.ts`). Preserve legacy readers; PRF encryption is separate.
- Background script isolation for sensitive operations
- Never log sensitive data
- Use `debugLog()` for dev logging

### Scripted browser runs
- **A browser you drive by script must look automated.** The wallet marks every usage count from an automated browser (`navigator.webdriver`) as a test run, and the backend keeps marked counts out of the product figures (`.claude/rules/usage-counters.md`). A browser launched by Playwright or Puppeteer is marked by itself. A Chrome you start yourself and drive over `--remote-debugging-port` is NOT, headless or windowed, until you also pass `--enable-automation`: without it every fresh profile is counted as a new customer install. Never pass `--disable-blink-features=AutomationControlled`, drop `--enable-automation` through `ignoreDefaultArgs`, or redefine `navigator.webdriver` in a page. `src/services/usageCounters/testHarnesses.spec.ts` checks the scripts in this repo; a one-off driver in a scratch folder is on you.

### Extension Context Detection
- Use `typeof chrome !== 'undefined' && !!chrome.runtime?.id`
- Do NOT use `import.meta.env.DEV` for URL selection (baked in at build time)

## Gero Sync Real-time Service
- Push-based WebSocket sync (replaced Ably): `src/services/websocket.service.ts` + `src/services/sync.service.ts`
- Connect via `VITE_SYNC_WS_URL`; the server pushes tip/updates (no client polling)
- **Reconnect + re-subscribe on wallet switch** (subscribe to the new wallet's addresses / stake key)
- **Non-blocking connection** — don't block wallet login waiting for sync
- Use async-mutex for sync/tip processing
- Message contract invariants: `SYNC_CHECK_OK` / `CATCH_UP_COMPLETE`
- **Credential range is per wallet, not per worker.** A SUBSCRIBE answer naming a key address past the range grows it in one step (`expandCredentialsIfNeeded`) and it is stored (`cardanoCredentialRange` config row, `loadCredentialRange()` at login). When the SUBSCRIBE set changed, the wallet re-subscribes from its cursor and owes the added addresses' history (`cardanoHistoryBackfill`): one replay from block 0 (`websocket.service.backfillHistory()`) held in memory and applied on its answer, the cursor kept at the tip meanwhile, cleared only once stored, retried with back-off (15 min doubling to 24 h). Up to 2.8.4 the range lived in worker memory: every worker start grew it again and re-subscribed from block 0 (gero-sync OOM, 2026-12-20)

## PRF (PassKey) Wallets
- Core encryption via WebAuthn PRF extension (hardware-backed)
- Credential stored in wallet record (`wallet.webAuthnCredentialId`), NOT config table
- Pure PRF: no spending password, PassKey for all operations
- Side panel: use popup window for WebAuthn (`?mode=privateKey#/passkey-auth`)
- **Never deregister PassKey from PRF wallet** (permanent lockout)
- Always backup mnemonic for PRF wallets

## Background Polling
- **Sync (Gero Sync tip push)**: Event-driven in `walletManager.service.ts`. The two-minute value is a mutex acquisition timeout, not a locked-state polling throttle.
- **Risk scores**: Every 12 hours (via Nexus)
- **Fiat rates (per USD: EUR, JPY, CAD, AUD)**: Fetched on demand by `useCurrencyConverter.ts` via `/api/price/fiatRates`. No background polling.
- **Price data**: Provided by the market data API (`market-api.ts`, via backend), NOT by background alarms. No third-party price/mcap polling in the background.

## Performance
- Keep login independent of sync connection establishment. Record measured timings and the tested scenario before making latency claims.
- Use `Promise.all()` for parallel async, `setTimeout` for non-critical deferrals
- Use existing module-specific `debugLog()` calls with synthetic data; no universal timing-prefix convention is established.

## Common Issues
- **WASM loading**: Dependencies supply WASM; Vite plugins emit local assets and adapt worker loading. Check emitted paths and CSP.
- **Chrome messaging timeout**: The listener keeps registered channels open; ensure every handler calls `sendResponse` exactly once on all paths.
- **"No Table" error**: Apply schema on every DB open
- **Store race conditions**: Always use in-memory state, not `chrome.storage.local.get()`
- **Login freezing**: Make messaging init non-blocking
- **Connection state stuck**: Use immediate `chrome.storage.local.set()` for critical states
- **Sync WS drop**: reconnect in `websocket.service.ts`; re-subscribe to addresses/stake key on wallet switch

## External Integrations
Data layer: **Nexus** (via gero-backend) for primary Cardano data and routing.
Bitcoin also uses Esplora, and SPO uses Koios directly. Midnight data uses
Nexus/Gero Sync; proof generation can use direct Foundation/Arkhia services,
with public indexer endpoints available for development fallback. Public client
configuration varies by integration. Real-time: **Gero Sync** (WebSocket push).
Fiat on-ramp: MoonPay (Guardarian removed 2026-09). Other: ADA Handle, Bring
Cashback. Hardware: Ledger, Trezor, Keystone.

## Relevant Skills
Use these slash commands when working on this project:
- `/cardano` — Cardano transactions, staking, native tokens, UTxO model
- `/bitcoin` — Bitcoin transactions, wallets, Lightning (multi-chain support)
- `/solana-dev` — Solana keys, transactions, RPC, tokens, wallets, security (vendored from the Solana Foundation, `.claude/skills/solana-dev/VENDORED.md`). Its API examples assume `@solana/kit`; this repo has no `@solana/*` dependency, so `src/chains/solana` code follows its own modules, not those examples
- `/blockchain-expert` — DeFi, smart contracts, Web3 patterns
- `/browser-extension-builder` — Chrome extension architecture, Manifest V3, content scripts, messaging
- `/i18n` — Sync and translate `us.ts`/`de.ts`/`es.ts`/`jp.ts` language files
- `/content-design` — UI copy: button labels, error messages, tooltips, empty states
- `/frontend-design` — Production-grade Vue/Vuetify UI components
- `/senior-security` — Crypto implementation, security architecture, wallet security audits
- `/simplify` — Review changed code for quality and efficiency

---
**Last Updated**: 2026-12-06
