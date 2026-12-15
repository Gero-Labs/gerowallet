---
name: gerowallet-dev
description: Use when building a feature, fixing a bug, reviewing code, or getting a PR merged in the Gero Wallet browser extension repo (Gero-Labs/gerowallet) - including Vue/Vuetify UI work, stores and IndexedDB, Chrome messaging and the MV3 background worker, Cardano/Bitcoin/Midnight chain code, transaction signing, i18n, the design ratchet, or a blocked commit or red required check.
---

# Developing on Gero Wallet

A Manifest V3 Chrome extension: Vue 3.5 + Vuetify 4.2 + TypeScript, four independent Vite bundles, multiple chains, with wallet-specific worker, PRF and hardware signing boundaries.

## Start here: three facts that reverse your instincts

**1. Global diagnostics have a tracked baseline; touched code must be clean.**
`npm run typecheck`, `npm run typecheck:vue`, and repo-wide lint still expose historical diagnostics. The Vue 3 toolchain now supports SFC type checking with vue-tsc; compare diagnostics with the baseline and fix new errors rather than relying on an absolute count. Lint every touched file and run the relevant regression tests. Do not suppress diagnostics or repair unrelated files to make a count look smaller.

**2. What actually blocks you is the pre-commit hook and four required checks.**
The hook (simple-git-hooks, from `package.json` `simple-git-hooks`, installed by `npm ci` via `prepare`; not husky) runs on every commit:
`node scripts/precommit-lint.mjs && node scripts/design/audit.mjs && node scripts/design/contrast.mjs`.
Required on `development`: `Production bundle (SFC parse)`, `npm ci (lock in sync)`, `ESLint flat config loads`, `Ledger tests and extension bundles`. Plus 1 approving review, branch up to date, and all review threads resolved.

**3. Required PR checks run selected suites; release packaging runs the full suite.**
`dev-bundle-gate.yml` runs its explicit regression paths and the design/build
checks. `midnight-ledger-verify.yml` runs the Midnight and crossDevice directories
plus named suites, then builds all production entry points. Read those workflows
for the current covered paths; a green PR does not establish full-suite coverage.
`ci-cd.yml` runs `npm test -- --maxWorkers=2` before candidate packaging, but is
triggered on `main` pushes or manual dispatch, not every PR. Record the actual
candidate SHA, counts, failures, and skips. Re-run timing-sensitive failures in
isolation to distinguish load sensitivity from a regression; keep both results.

## Before writing code

- **Search for it first.** Most "add X" tasks are already half-built. Transactions already has a CSV export; `dashboard.hideBalances` already exists; four near-identical `export` i18n keys already exist. Grep the module, the i18n values, and `git log --oneline -- <path>` before designing anything.
- **Verify guidance against source.** Read `package.json` and its lockfile for versions. [MAINTENANCE.md](../../../MAINTENANCE.md) records dated debt and reproduction; `references/doc-drift.md` maps claims to authoritative sources. Fix new drift in the same PR.
- **Ask which chain.** Cardano, Bitcoin and Midnight are three separate code paths on the same screens. A fix verified on one is not a fix. See `references/chains.md`.

## The verification ladder

Run cheap to expensive, and stop lying to yourself about what each one proves.

| Command | Time | What it actually proves |
|---|---|---|
| `npx eslint <files you changed>` | ~2s | Touched files satisfy the lint rule; global debt is tracked separately. |
| `npm run design:check` | ~2s | The design ratchet and 50 WCAG checks pass. Also a required-check step. |
| `npx vitest run <paths>` | seconds | Only what you point it at. Re-run a failing file alone before calling it a regression. |
| `npm run build:web -- --mode production` | ~90s | Every SFC parses and the bundle resolves. This is the real buildability gate, and what CI runs. |
| `npm run dev` + load `extension/` in Chrome | minutes | Interactive runtime checks; real packaged-browser harnesses also provide scoped runtime evidence. |

`npm run build` now builds the four production bundles sequentially. Keep that ordering: running four 6 GB Vite processes together can exhaust memory. For a UI-only change, use `npm run build:web -- --mode production`; release qualification needs all four bundles plus the packaged artifact checks.

## Non-negotiables

- **The design ratchet may not regress.** Read current budgets and run the audit; do not copy old metric counts or assume headroom. Scope matters: **style metrics scan `src/**/*.{vue,scss,css}` only**, so a `#1122`-style PR reference in a comment counts as a hex colour there (write `PR 1122`) but cannot trip it in a `.ts` file. `formatFnForks` scans a different set, `src/**/*.{ts,vue}`, so a TypeScript-only diff can still break the ratchet by forking a formatter. See `references/design-system.md`.
- **Never `git commit --no-verify`.** The single hook entry chains all three gates, so skipping lint silently skips the ratchet and the contrast check too. You will find out in CI instead.
- **Every new i18n key goes in `us.ts`, `de.ts`, `es.ts` and `jp.ts` in the same commit.** `src/plugins/i18n.parity.spec.ts` fails on drift, and the required `Production bundle (SFC parse)` check runs it. At runtime a missing translation silently renders English, and a key missing from `us.ts` renders the raw key text to the user. Warnings are deliberately silenced. See `references/i18n.md`.
- **After touching `src/chrome/`, reload the extension at `chrome://extensions`.** `npm run dev` does rebuild the background bundle on save, but an MV3 service worker keeps running the old one until you reload.
- **Never log key material, mnemonics, addresses or transaction contents.** `debugLog()` compiles to a no-op unless `VITE_DEBUG_STORES=true`; use it, and strip ad-hoc `console.log` before committing.
- **Fix ESLint in every file you touch**, including pre-existing `any` in that file. That is what the staged-blob hook enforces, and it is the house rule.

## Where to go next

| Task | Read |
|---|---|
| Set up, build, run, load the extension | `references/dev-loop.md` |
| Understand contexts, messaging, the background worker | `references/architecture.md` |
| Add or change a screen, route, nav item, feature flag | `references/add-a-feature.md` |
| Stores, `chrome.storage`, Dexie schemas, per-wallet config | `references/state-and-data.md` |
| Vue/Vuetify components, tokens, the ratchet, copy | `references/design-system.md` |
| Cardano vs Bitcoin vs Midnight | `references/chains.md` |
| Transactions, signing, CIP-30, crypto, what reviewers block on | `references/security.md` |
| Wording, keys, translation parity | `references/i18n.md` |
| Tests: what exists, what runs, what is flaky | `references/testing.md` |
| A bug you cannot reproduce or locate | `references/debugging.md` |
| Commit, PR, required checks, review, merge | `references/shipping.md` |
| Documentation source map and drift prevention | `references/doc-drift.md` |

## Red flags

Each of these thoughts has cost someone a day in this repo.

| Thought | Reality |
|---|---|
| "typecheck is red, I broke something" | Compare Vue-aware diagnostics with the same baseline; historical debt does not excuse a new error. |
| "lint is red, I broke something" | Repo-wide lint has historical debt. Lint touched files and fix every error in those files. |
| "CI is green, so it works" | PR checks build all entries and run selected tests; packaging runs the full suite. Neither establishes the complete hardware, profile-upgrade, provider, or production rollout matrix. |
| "I'll `--no-verify` past this hook" | You just skipped the design ratchet and WCAG gate too. CI catches it, later and louder. |
| "The ratchet failed but my diff has no colours" | In a `.vue`/`.scss`/`.css` file, a `#` plus 3-8 hex digits counts, comments included. In a `.ts` file, the only metric that can fire is a forked formatter. |
| "I added the English string, German, Spanish and Japanese can follow" | The parity spec fails the required `Production bundle (SFC parse)` check. Add all four in the same commit. |
| "It works after I reload the page" | Background changes need an extension reload. UI-only changes do not. Know which you made. |
| "It works on my wallet" | Which chain? Cardano, Bitcoin and Midnight take different code paths on the same screen. |
| "The service worker has my state" | MV3 kills it constantly. Derive from `chrome.storage` or IndexedDB, never from background memory. |
| "I'll add a regression test" | Confirm it can fail. Under happy-dom, `getContextType()` returns `'content'`, so store broadcast paths no-op and the test passes on broken code. |
| "This screen is one component" | It probably branches per chain, and the side panel has its own router and its own components. |
