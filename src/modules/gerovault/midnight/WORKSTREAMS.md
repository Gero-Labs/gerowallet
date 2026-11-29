# GeroVault on Midnight: workstreams

What remains to make a Midnight contract vault work end to end on preprod (open or import a vault,
read its public state, build requests, collect owner approvals, prove, submit, and the screens),
behind `isGeroVaultMidnightEnabled` and `GEROVAULT_MIDNIGHT_NETWORKS` (preprod only). Mainnet stays
closed by design until the audit and the other gates (#1747, #1748).

Every piece codes against `contracts.ts` and touches only its own folder. Each pushes its own
branch `feat/gerovault-midnight-w<n>` and is merged into `feat/gerovault-midnight` (#1769).

"Local" means it can be built and unit-tested on a developer machine with no preprod node, no
proof server and no funds. "Live" means it needs at least one of them.

Written 2026-11-29, after the scaffolding, w1 and w5.

## Done

| | Piece | Where | State |
|---|---|---|---|
| scaffold | Pinned contract builds, contracts, flag, routes with placeholders, message types, copy modules | `src/chains/midnight/vault/build/`, `contracts.ts`, `routes.ts`, `src/plugins/i18n/gerovaultMidnight/` | merged |
| w1 | Keys and signing: path, derivation, Jubjub Schnorr, upgrade keys, guardian salt and commitment, key cards, verification set, request code, index counter | `src/shared/gerovault/midnight/keys/` | merged |
| w5 | The store: `midnightVaults` and `midnightVaultIndexes` tables (wallet DB version 13), every record check | `src/db/midnightVaultStore.ts` | pushed; it failed against the integration branch (a stale import), fixed in #1783, not merged yet |

w2, w9 and w10 have been merged since this was written; their sections below describe what they
are now, with the follow-ups of 2026-11-29 (a pending recovery blocks deposits, re-verification,
the own-address warning, typed addresses, no maintenance update bytes in files).

## Remaining

### w2: requests, approvals and the review model (local)
- **Where:** `src/shared/gerovault/midnight/requests/`, implementing `MidnightVaultRequests`.
- **Does:** parses request and approval files strictly, recomputes every statement digest with the
  pinned build's `pureCircuits`, and judges the content as the contract would. It covers the
  owner set, policy, narrowing, guardian set and recovery settings rules of the compiled contract,
  nonces, expiry and the pending state. It turns a request into the refusal-coded review, checks
  approval files (signature, signer, duplicates), and creates requests that pass its own review.
  It adds copy for every refusal code and warning.
- **Depends on:** the build, w1. It uses the store's types only.
- **Own-address warning** (decided 2026-11-29): `RECIPIENT_IS_OWNER` could never fire, because the
  record keeps owner keys and no owner addresses. It is replaced by `RECIPIENT_IS_OWN_ADDRESS`: a
  payout to one of THIS wallet's own Midnight unshielded addresses, which the caller passes per
  review in `MidnightReviewContext.ownAddresses`. Nothing is stored.
- **Addresses** (`address.ts`, decided 2026-11-29): files stay strict, an upper-case address inside
  a request, approval or vault file is refused. What a person types, pastes or scans goes through
  `normalizeUserAddressInput(input, network)`: an all-upper-case bech32m address is lowercased, a
  mixed-case one is refused (BIP-350). `createRequest` applies it to a payout's recipient and to
  the whitelist of a policy proposal. **w8:** run every recipient field through it and show its
  `EMPTY`, `MIXED_CASE` or `INVALID` answer at the field.
- **Seam:** a request file carries no maintenance update bytes (decided 2026-11-29). It carries
  what the update does: the body, the contract and the committee counter (a `maintenance` request
  signs the counter as its nonce; a `propose-owners` request names it in `maintenance.counter`).
  Every signer rebuilds the update from them (`midnightRequestMaintenanceSpec`) through an injected
  `MidnightMaintenanceRebuilder`, and w2 checks that what comes back is exactly the update the file
  describes. w9 supplies the ledger-backed rebuilder. A `maintenance` request's digest is the
  SHA-256 of the rebuilt update's `dataToSign`. The earlier decoder seam is gone: w2 reads no
  update bytes any more.
- **State:** this branch.

### w9: maintenance updates (local)
- **Where:** `src/chains/midnight/vault/maintenance/`.
- **Does:**
  - builds and decodes ledger `MaintenanceUpdate`s: the committee handover that rides with
    `applyOwners`, the completion update (insert the deferred verifier keys, hand the committee to
    the owners), and a maintenance request's insert, remove and authority changes;
  - exposes their `dataToSign`;
  - implements w2's `MidnightMaintenanceRebuilder` (`midnightLedgerMaintenanceRebuilder`), and
    `buildMidnightRequestMaintenance(spec)` for whoever signs or submits: the update a request
    stands for, rebuilt from the pinned build, refused when it is not exactly the one the request
    describes.
- **No update bytes in files** (decided 2026-11-29, after #1788): two builds of one update have
  different carrier bytes (fresh binding randomness) and the same decoded body and `dataToSign`,
  so every signer signs the same bytes without ever exchanging the update. `rebuilder.spec.ts`
  proves it on the merged code. A full rekey of all 18 verifier keys is now a request of about
  3 KB; with its carrier as hex it was about 61.5 KB of the 64 KiB a request file may be. The
  carrier and its reader (`decodeMidnightMaintenanceUpdate`) stay inside w9: the builder reads
  back what it builds, and a submitter reads its own carrier before it attaches the signatures.
- **Depends on:** the build (pinned verifier keys) and `@midnightntwrk/ledger-v9` (WASM, runs in
  vitest).
- **Checked** (ledger-v9 1.0.2): `new MaintenanceUpdate(address, updates, counter)` does carry the
  contract address and the counter it is valid against, so the decoder interface holds. The class
  has no serialization of its own: the wire form is an unproven ledger 9 transaction of the vault's
  network carrying only the update. A committee it installs must carry the update's counter plus
  one; applying any update raises the chain's counter by one.
- **State:** branch `feat/gerovault-midnight-w9`, stacked on w2.

### w3a: contract client, the local half
- **Where:** `src/chains/midnight/vault/client/`.
- **Does:**
  - decodes contract state with the build's `ledger()` into `MidnightVaultLedgerView`;
  - runs the import checks (`MidnightOperationCheck` from the on-chain verifier key hashes against
    both pins, `MidnightCommitteeCheck` against the owners' upgrade keys);
  - implements `dryRun`: the circuit run locally against a state, with assertion messages mapped to
    `MidnightContractRefusalCode`;
  - builds unproven calls from `MidnightVaultCall` (approvals in slot order, `notBefore` and `at`
    by `MIDNIGHT_VAULT_TIMING`).
- **Depends on:** the build, w1, w2 (requests and approvals to calls), w9 (`applyOwners` with its
  committee update, completion).
- **Testing:** an in-memory contract state made with the compiled contract's `initialState` and a
  local `QueryContext` covers all of it.
- **Maintenance updates:** rebuild every update with `buildMidnightRequestMaintenance(
  midnightRequestMaintenanceSpec(request))`; no request carries one.

### w3b: contract client, the live half (preprod node, indexer, DUST)
- **Where:** `src/chains/midnight/vault/client/`.
- **Does:**
  - `readState` and `history` through `MidnightApi.graphql` (`contractAction`), from an indexer
    the wallet chooses (#1740);
  - `feeCapacity` and DUST payment with at least two DUST spends, through the wallet's DUST light
    sync;
  - `prepareDeploy`, `prepareCompletion`, `prepareCall`, then `prove`, bind and `submit` with
    lost-reply recovery.
- **Depends on:** w3a, w4.
- **Needs:** the preprod indexer for reads, and tNIGHT plus registered DUST for anything that
  pays. Request and response parsing can be unit-tested with recorded fixtures.

### w4: vault prover (local proof server)
- **Where:** `src/chains/midnight/vault/prover/`.
- **Does:**
  - fetches each circuit's prover key, verifier key and ZKIR (about 190 MB per build) and checks
    them against the manifest pins before any preimage leaves the background;
  - caches them;
  - returns a ledger `ProvingProvider` that sends vault circuits to the local proof server and
    DUST spends down the wallet's existing path.
- **Testing:** pin checks and caching with small fixtures, locally. A real proof needs the local
  proof server (Docker) and the downloaded keys.
- **Open:** where the key files are hosted and how the download is pinned.

### w6: recovery payload (local)
- **Where:** `src/shared/gerovault/midnight/recovery/`, implementing
  `MidnightVaultRecoveryPayload`.
- **Does:** the canonical CBOR of payload kind 2 over the existing envelope
  (`src/shared/gerovault/recoveryPayload.ts`), `encode(record, highestIndex)` and `decode`
  returning a candidate.
- **Depends on:** the store types, w1.
- **Testing:** test vectors.

### w7: background handlers
- **Where:** `src/chrome/gerovaultMidnightHandlers.ts`, `src/modules/gerovault/midnight/bg/`,
  registered in `background.ts` the way the `GEROVAULT_*` handlers are.
- **Does:**
  - answers `MidnightVaultMessages` with `MidnightVaultBgReply`;
  - refuses outside the network list or with the flag off;
  - takes one busy lock per wallet, logs no credential;
  - wires the store's `checkCard` and `keyProblem` from w1.
- **Local:** `GEROVAULT_MIDNIGHT_DERIVE_CARD` (unlock, index allocation, card), `PROGRESS`, and
  `SIGN_REQUEST` with an injected state read (w2 review, key at the record's index, owner,
  guardian or committee signature).
- **Live:** `FIND_ROLES` and `CHECK_NOW` (state reads), `DEPLOY`, `COMPLETE_DEPLOY` and `SUBMIT`
  (w3b, w4, DUST).
- **Depends on:** w1, w2, w5 (merged first), w3, w4.

### w10: the vault read model and funding gates (local)
- **Where:** `src/modules/gerovault/midnight/vault/` (model files beside the screens).
- **Does:** turns a record and a `MidnightVaultChainState` into what the vault screen shows:
  - balance, owners with their local labels and verifications;
  - pending owner, policy and guardian changes with their times, and the pending recovery and its
    alert;
  - the committee state and the lifecycle badge;
  - the `MidnightFundingBlock` that stops a deposit from this wallet (not accepted, not ready,
    temporary, upgrade keys out of step, not verified here, recovery pending, first payout pending
    above `MIDNIGHT_FIRST_PAYOUT_DRILL_LIMIT`, unknown build).
- **A pending recovery blocks deposits** (`RECOVERY_PENDING`, decided 2026-11-29). The compiled
  contract's `deposit` does not check for a pending recovery, and `applyRecovery` can be called by
  anyone between its two times with no further approval; it replaces the owners, and the vault is
  then temporary (#1748), which the gate refuses to fund anyway. The gate is closed from the
  proposal until it is cancelled, withdrawn or can no longer apply. Payouts are not affected:
  owners can still pay out during a pending recovery.
- **Re-verification after an applied change** (`vaultReverify.ts`, `MidnightReverifyPanel.vue`,
  decided 2026-11-29). An applied owner, policy or guardian change makes the chain differ from the
  record's `agreedConfig`, and the gate stays closed (`CONFIG_CHANGED`). That rule stands. What
  reopens it:
  - `midnightReverifyModel` lists exactly what differs between the verified configuration and the
    chain, in the user's terms: owners added and removed, the approval threshold, the waiting time,
    the allowed-recipients list, guardians (counts only) and the recovery settings;
  - an owner the change added is never taken on the chain's word: the user gives that owner's key
    card (`checkNewOwnerCard`: the keys library's `readKeyCard`, then the card's keys against the
    chain's, compared as points) and compares the new verification number with them, as in the
    vault's first ceremony;
  - `applyMidnightReverification` makes every check again from the stored record and writes
    through the store's `reverify` (w5): the new agreed configuration, the participants as the
    chain lists them, and a verification record for each new owner.
  - The store's `reverify` is narrow on purpose: an accepted vault, the configuration the user
    compared with (compare and swap on its digest), and a card and a record for every owner the
    record did not hold.
  - The keys library gained `readVerificationSet`, the strict reader of a pinned set.
  - **w8:** host `MidnightReverifyPanel` on the vault screen with the record and the screen's
    state read (`:record`, `:state`), and take the record it emits (`reverified`). It is mounted in
    the Overview placeholder today, where no state read exists yet, so it shows nothing there.
    It keeps one size across its steps, scrolls only its body, and keeps Back and Continue in its
    footer.
- **Depends on:** contracts, the keys library (the verification set and key cards), and the store's
  `reverify`.
- **Testing:** pure functions over state fixtures; the panel against a stand-in store.

### w8: the screens
- **Where:** `create/`, `vault/`, `approve/`, `recovery/` and `guardian/` beside `contracts.ts`,
  the components `MIDNIGHT_VAULT_HOSTED` names, and copy in `src/plugins/i18n/gerovaultMidnight/`.
- **Does:**
  - create: the ceremony (cards, verification number or QR, settings, deploy, completion);
  - import by vault file or by address;
  - the vault tabs;
  - new request, review sheet (w2), sign, collect approvals, submit with progress;
  - recovery panel, alert, cancel, and the guided move to a new vault (#1748);
  - guardian enrolment and signing (#1749).
- **Depends on:** w2, w7, w10.
- **Testing:** component specs run locally against mocked background replies. The end-to-end
  flows need w11.

### w11: preprod drill (live: node, local proof server, tNIGHT and DUST)
- **Does:** on preprod with the test build:
  - deploy and complete, check every import check;
  - deposit at most 10 NIGHT, then a threshold payout;
  - a delegate payout;
  - an owner change with its committee handover;
  - a recovery with an empty-wallet guardian, the alert from chain state alone, the same request
    code on both devices, the apply, and the move to a new vault with nothing left behind.
- **Depends on:** everything above.
- **Closes:** the acceptance criteria of #1747, #1748 and #1749.

## Order

1. w5 (#1783), w2, w9, w6 and w10 are local and independent of each other: they can run in
   parallel.
2. w3a after w2 and w9.
3. w4 is independent; its live proof check needs Docker.
4. w7 after w2, w5 and w3a; its live handlers after w3b and w4.
5. w8 after w7 and w10.
6. w11 last.

## Open questions

- **Prover key hosting** (w4): the URL, how the download is pinned, and where the cache lives.
- **Indexer choice** for state reads (#1740): Nexus or a public indexer, and the fallback.
- **Maintenance request scope** (w2, w9): w2 accepts a committee-signed `maintenance` request only
  when it inserts verifier keys pinned by the vault's own build, removes known circuits, and either
  keeps the committee or installs exactly the current owners' upgrade keys at the owner threshold.
  Anything else is refused as `MAINTENANCE_COMMITTEE_MISMATCH`, so the committee never drifts
  through a request.
