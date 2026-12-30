# Secret envelope (gpw2): release and rollback runbook

This runbook covers moving every secret a password wallet stores under its spending password to the `gpw2` envelope. The job is to do that without ever locking a user out of their wallet.

Code: `src/shared/utils/secretEnvelope.ts` (format), `crypto.ts` (readers), `secretWriters.ts` (writers), `src/chrome/secretMigration.ts` (on-unlock migration), `passwordRotation.ts` (spending-password change). Contributor rules are in `.claude/skills/gerowallet-dev/references/security.md`.

## 1. What changes for a wallet

From 2.8.5 every stored password secret is written as `gpw2`, and an existing wallet moves to it after its first successful password entry (unlock or sign). There is no feature flag: `isKeyEnvelopeV2Enabled` was removed before it was ever turned on. Releases 2.7.2 to 2.8.4 still read that flag, so leave it off in the flag service.

| Field | Before | From 2.8.5 |
|---|---|---|
| Root key (`wallets.encryptedPrivateKey`) | raw hex PBKDF2-SHA512 c=19162 → ChaCha20-Poly1305, or legacy CryptoJS-wrapped | `gpw2` |
| Mnemonic (`wallets.encryptedMnemonic`) | `gpw1` Argon2id, or legacy CryptoJS (MD5, 1 iteration) | `gpw2` |
| 2FA TOTP secret, backup codes, legacy PIN hash (`wallet-{id}.config`) | `gpw1` or legacy CryptoJS | `gpw2` |
| SPO cold key, password-encrypted (`wallet-{id}.config`) | raw hex PBKDF2 | `gpw2` |
| Strike key (extension IndexedDB, `privateStore.ts`; older releases: `chrome.storage.local`, moved on first read) | raw hex PBKDF2 | `gpw2` when written or when the password changes; not migrated on unlock |
| MPC device share | `gpw1` / legacy | `gpw2` when written, and on Google wallet unlock (`mpcDeviceShareUpgrade.ts`) |

`gpw2` = Argon2id → XChaCha20-Poly1305. The header is authenticated and has a purpose byte, so a blob only opens for the field it was written for.

## 2. Compatibility matrix

| Build | Reads gpw2 | Writes gpw2 | Migrates on unlock |
|---|---|---|---|
| Before 2.7.2 | **no** | no | no |
| 2.7.2 to 2.8.4 | yes | only with the flag, which was never on | no |
| 2.8.5 and later | yes | yes | yes |

**The one way to lock users out:** ship a build from before 2.7.2 to a user whose wallet has already been migrated. Their correct password then fails as "wrong password".

## 3. Release rules

1. **There is no off switch.** A problem in the writer or the migration is fixed with a new release (rule 3).
2. **Every build must pass the reader guard.** `ci-cd.yml` runs `node scripts/check-secret-envelope-readers.mjs` before building. Before cutting a hotfix or rollback from a tag, check that tag too:

   ```bash
   node scripts/check-secret-envelope-readers.mjs v2.7.3
   ```

   A tag that fails must **never** be published once 2.8.5 is out. Workflows run from the ref being built, so an old tag does not carry this step: the manual check above is the control.
3. **Rolling back means a new build.** It is a new version number built from a ref that passes the guard. It never means republishing an old package.
4. **Record each release** in the table in section 8.

## 4. What to watch after the release

Prepare a new release straight away if any of these happen:
- any `equivalence_fail` or `readback_fail` in the counters (section 5) of a staff or user profile;
- any report of a correct spending password being refused, or of changed addresses;
- unlock or sign latency the user can see (Argon2id runs on every password decrypt of a `gpw2` root key).

## 5. Monitoring

Nothing is sent off the device. Each extension keeps local, non-sensitive counts of migration outcomes in `chrome.storage.local.keyEnvelopeMigration`: `migrated`, `decrypt_fail`, `equivalence_fail`, `readback_fail`, `cas_conflict`, `write_error`. Successful no-ops (`already-current`, `not-applicable`) are not counted.

- `cas_conflict`: another write (usually a password change) landed first. Harmless; it retries on the next unlock.
- `write_error`: storage failed, e.g. quota. Harmless; every reader still opens every field, and it retries.
- `decrypt_fail`: should not happen, since migration runs only after a successful decrypt. Investigate.
- `equivalence_fail`: the stored root key does not match the stored mnemonic. Nothing was written. **Stop and investigate.**
- `readback_fail`: storage returned something other than what was written. **Stop and investigate.**

### Inspecting a profile

Run this in the extension's service-worker console (`chrome://extensions` → Gero → *Inspect views: service worker*). It prints **only the format of each field**, never a value:

```js
const cls = v => Array.isArray(v) ? v.map(cls).join(',')
  : typeof v !== 'string' ? String(v)
  : v.startsWith('gpw2.') ? 'gpw2' : v.startsWith('gpw1.') ? 'gpw1'
  : v.startsWith('U2FsdGVk') ? 'legacy-cryptojs' : /^[0-9a-f]+$/i.test(v) ? 'raw-pbkdf2' : 'other';
const names = new Set((await indexedDB.databases()).map(d => d.name));
const open = n => new Promise((ok, err) => { const r = indexedDB.open(n); r.onsuccess = () => ok(r.result); r.onerror = () => err(r.error); });
const all = (db, t) => new Promise(ok => { const q = db.transaction(t).objectStore(t).getAll(); q.onsuccess = () => ok(q.result); });
const rows = [];
for (const w of await all(await open('GeroWalletDatabase'), 'wallets')) {
  const cfg = names.has(`wallet-${w.id}`) ? await all(await open(`wallet-${w.id}`), 'config') : [];
  const pick = k => cls(cfg.find(r => r.key === k)?.value);
  rows.push({ id: w.id, chain: w.chain, rootKey: cls(w.encryptedPrivateKey), mnemonic: cls(w.encryptedMnemonic),
    totp: pick('encryptedTotpSecret'), backupCodes: pick('encryptedBackupCodes'), pinHash: pick('encryptedPinHash'),
    coldKey: pick('spo_encryptedColdKey') });
}
console.table(rows);
console.log((await chrome.storage.local.get('keyEnvelopeMigration')).keyEnvelopeMigration ?? {});
```

## 6. If something goes wrong

1. **Ship a fixed build.** Wallets already on `gpw2` keep working in every build from 2.7.2 on, and are never written back to a weaker format.
2. **Do not publish an older build** (section 3).
3. **If a user reports a correct password being refused:**
   - Ask for their extension version first. A version below 2.7.2 on a migrated wallet is the lockout case: have them update, and the same password works again.
   - Otherwise collect the section 5 output (formats and counters only). **Never** ask for the password, mnemonic or any blob.
   - Recovery of last resort is restoring from the mnemonic, which the user holds.
4. **If a 2FA unlock fails after a password change made on an older build:** before the fix, a password change left the TOTP secret under the old password. Unlock decrypts that secret with the password being entered, so neither the old nor the new password gets through, and the disable-2FA dialog sits behind unlock. The fix does not repair wallets already in this state. Recovery: remove the wallet and restore it from its mnemonic with a new spending password, then set up 2FA again. The funds are unaffected.

## 7. Device test plan

Run this on the 2.8.5 release candidate, and on any later release that changes these files. Use a spare Chrome profile and **synthetic wallets only**.

**Setup for the upgrade path.** Uninstalling wipes IndexedDB, so a store build and an unpacked build cannot be swapped to test a migration. Instead:
1. Build the old version into a fixed folder, pinning the Web Store `key` into the built `extension/manifest.json` so the extension ID is stable.
2. Load that folder unpacked and create the wallets.
3. Build the candidate into the **same** folder (same `key`) and press *Reload* on `chrome://extensions`. This is an in-place update, so IndexedDB is kept.

| # | Case | Expected |
|---|---|---|
| T1 | New wallet made on the candidate | Every secret is `gpw2` from the start (inspector) |
| T2 | Cardano legacy wallet (v2.6.3), unlock with password, sign a tx | Root key, mnemonic and 2FA fields become `gpw2`; counters show `migrated: 1`; receive/stake addresses unchanged; tx signs |
| T3 | Bitcoin wallet, unlock, send on testnet | Fields become `gpw2`; address unchanged; PSBT signs |
| T3b | Bitcoin wallet with a BIP-39 passphrase, holding older formats; unlock, reveal the phrase, sign | Fields become `gpw2`; counters show `migrated: 1` and no `equivalence_fail`; address and passphrase unchanged |
| T4 | Midnight wallet, unlock, shielded and unshielded op on the test network | Fields become `gpw2`; addresses unchanged |
| T5 | wallet with 2FA; migrate, lock, unlock with password + TOTP | TOTP accepted |
| T6 | Change spending password, then lock/unlock with the new password + 2FA | New password works; old refused; 2FA accepted; SPO cold key and Strike key still usable |
| T7 | Change spending password on a Bitcoin and a Midnight wallet | Succeeds (used to fail as "wrong password") |
| T8 | SPO wallet with a password cold key: migrate, then KES rotation | Cold key `gpw2`; rotation signs |
| T9 | PassKey (PRF) wallet | Untouched; unlock and sign work |
| T10 | Wrong password | Refused; no field changes; no counter change |
| T11 | Install the forward recovery package after T2–T8 | Every migrated wallet still unlocks, signs and reveals its phrase |
| T12 | Kill the service worker mid-unlock (`chrome://serviceworker-internals` → Stop), unlock again | Wallet usable; migration completes on a later unlock |
| T13 | Time a sign on a `gpw2` wallet on the lowest supported device | Acceptable; record the number to pin Argon2id write params |

**Record:**

| Date | Candidate version / commit | Tester | Device | T1–T13 result | Notes |
|---|---|---|---|---|---|
| 2026-12-30 | Production build of `development` at `d83ed6ce7` plus the change that added T3b; upgraded in place from a build of tag `v2.8.4` (Bitcoin wallets were made on the candidate with the flag off) | Claude (scripted) | Apple silicon Mac, headless Chrome for Testing | Pass: T1, T3b, T7, T10, T11, T12. Pass in part: T2, T3, T4, T5, T6, T8, T9. Open: T13 | T1: with the flag off, legacy CryptoJS blobs still move to `gpw1` and the PBKDF2 key format, as designed; no `gpw2` is written. T2: a message was signed, not a transaction; the wallet used the frozen synthetic 2.6 blobs, planted in the database. T3: PSBT and message signed, nothing sent. T4: upgrade, phrase and addresses only, no Midnight transaction. T5: codes checked through the worker, because 2FA is switched off in the UI. T6: no Strike key in the test wallet. T8: the cold key opens to the same bytes, no KES rotation. T9: stored secrets unchanged, no PassKey prompt answered after the upgrade. T13: about 110 ms per signature on this Mac, no slow device measured. |
| 2026-12-30 | Production build of the commit that removed the flag, version set to 2.8.5; upgraded in place from a build of tag `v2.8.4`, with the flag service answering `false` for the removed flag | Claude (scripted) | Apple silicon Mac, headless Chrome for Testing | Pass: T1, T7 (Midnight), T10, T12. Pass in part: T2, T4, T5, T6, T8, T9, T11. Not run: T3, T3b. Open: T13 | Same limits as the row above for T2, T4, T5, T6, T8 and T9. T11: gerowallet-e2e-tests' upgrade rehearsal passed with a password and with a PassKey Midnight wallet, using this build at 2.8.6 as the recovery package. T13: about 105 ms per signature on this Mac. |

## 8. Release record

| Version | Date | Commit | Contains | Reader guard | Flag state after release |
|---|---|---|---|---|---|
| 2.7.2 | | | readers + writer behind a flag that was never turned on | | off |
| 2.8.5 | | | always writes `gpw2` and migrates on unlock; flag removed | | none |

## 9. Residual exposure

- **Wallets that never migrate.** A wallet is only upgraded after a password operation on 2.8.5 or later. Clients that stay on older versions, or never unlock or sign with the spending password, keep their existing formats, including legacy CryptoJS mnemonic blobs on old wallets.
- **Copies taken before migration.** A disk image, a copied Chrome profile or a backup keeps the old blobs forever; migration cannot reach them. If such a copy may have leaked:
  1. Change the spending password (all fields are re-encrypted under the new one).
  2. If exposure is likely, move funds to a wallet with a new mnemonic.
- **The lock-screen PIN hash** (`pinHash`) is stored as a hash, not under the spending password, so it is outside this scheme.
