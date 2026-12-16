# Eternl import into GeroWalletDatabase

This opt-in build opens the real onboarding component in a separate
Chrome for Testing profile. It uses the local Gero Dashboard development
extension and its normal GeroWalletDatabase. The ordinary development
server still has a sample walkthrough. Production builds omit both.

## Run locally

From the extension checkout on Windows, use the installed dependencies
and the local Chromium build configured in the launcher.

```powershell
node spikes/eternl-prf/stage-storage.cjs --build
```

Use the fresh directory printed by the build as `$stage`. Run the public
fixture before trying the interactive flow.

```powershell
node spikes/eternl-prf/storage-synthetic.cjs $stage
node spikes/eternl-prf/storage-synthetic.cjs $stage usb
node spikes/eternl-prf/storage-synthetic.cjs $stage no-prf
node spikes/eternl-prf/storage-synthetic.cjs $stage single
node spikes/eternl-prf/storage-synthetic.cjs $stage retry
```

The runner pins a public Preview fixture with two distinct software
wallets, a duplicate and a read-only entry. The fixture generator uses
public all-zero test vectors only. The first two runs exercise a virtual
platform authenticator and a non-resident USB credential respectively.
The third checks the path for an authenticator that cannot provide PRF.
The fourth imports only the second wallet through the platform option.
The fifth simulates one unavailable lookup on a public test profile and
checks that the original passkey can be used through browser routing.
Each run uses a fresh profile. Reloading after import must still show **Ready to
restart**. After a process restart a different virtual authenticator
must fail. A positive hardware test requires the original provider and
the user's local approval.

## Hardware reconnect simulation

The packaged extension includes guided hardware recovery for Gero backups and
supported Eternl hardware accounts. The opt-in build described above adds
experimental Eternl software import. Use a fresh staging directory for tests.

```powershell
node spikes/eternl-prf/storage-synthetic.cjs $stage hardware --screens --layouts
```

This offline scenario opens a Gero file and an Eternl file containing the
same synthetic public Ledger account. It defers pairing, restarts Chromium,
opens the saved reminder without the file and removes it. The compact layout
checks cover German, Spanish and Japanese. No device request is made.

For matching, cancellation and mixed selections, run the simulated pairing
and storage tests from the checkout.

```powershell
npx vitest run src/modules/welcome/backup
```

## Virtual lookup comparison

With a packaged Gero build in `extension/`, run the following command.

```powershell
node spikes/eternl-prf/lookup.cjs
```

This runner takes no arguments. It copies the extension into a new offline
test profile, installs a virtual platform authenticator in the test tab
and then opens the comparison. It never reads a backup or opens a wallet.
One virtual registration must report the internal transport. Four requests
use that one credential with the same PRF input and a fresh challenge each
time. The test varies only whether the explicit extension RP ID and the
reported transport are included. Each lookup checks user verification,
credential identity, origin and PRF output length. Only outcomes and counts
are printed. A pass here cannot establish how Windows Hello handles the
same options.

## Settings, Gero JSON and browser restart

These checks use the two pinned public Preview wallets. They use the app's
Settings and wallet database in isolated offline browser profiles. An empty
testnet sync record lets the dashboard load without a chain service.

```powershell
node spikes/eternl-prf/storage-synthetic.cjs $stage roundtrip --screens
node spikes/eternl-prf/storage-synthetic.cjs $stage restore --screens
```

The first run selects all wallets from Settings, compares the encrypted
download, then opens the same bytes through Settings → Security → Import
wallets. The virtual passkey is scoped to the browser instance. The runner
keeps that instance alive and replaces only the two pinned sample rows in
the temporary catalog with a separate public profile before import. It
retains their settings to test occupied IDs, forces a failed second insert
and retries. It checks both signatures after reloading the page. It then
closes the browser, reopens the profile and checks that a new virtual
authenticator cannot unlock either wallet. The second run exercises
mixed-network password wallets and duplicate handling.

For clean-profile and compact layout coverage, run both additional checks.

```powershell
node spikes/eternl-prf/storage-synthetic.cjs $stage roundtrip --mixed --screens --keyboard
node spikes/eternl-prf/storage-synthetic.cjs $stage layouts --screens --zoom
```

The mixed run adds a Preprod password wallet to the two Preview passkey
wallets. With `--keyboard` the test uses Tab, Space and Enter from the
backup button in Settings through file comparison. The runner supplies
the file to the picker. It exports all three and checks the digest of the
download before importing. An empty destination profile opens Import from
Welcome, lists all three as eligible and restores the password wallet. The
runner closes and relaunches that browser to check persistence. Separately,
it keeps the original virtual authenticator in its tab and restores all three
from the same download into an empty IndexedDB bucket. It verifies both
original passkey wallet IDs, counts one assertion per wallet during restore
and checks both offline signatures after a page reload.

The layouts run exercises the light theme in German, Spanish and Japanese
at 1400 × 880 and 700 × 440. With `--zoom`, it also applies 200% browser
zoom in the test tab and verifies the new viewport width. It checks
keyboard navigation, checkbox labels in the accessibility tree and the
position of the action buttons. The runner supplies the file directly to
the input. A manual screen reader check and
the native file picker are outside that run.

For the positive restart test, run the next command while a person is
available to approve system prompts. It creates a new test passkey and
uses separate temporary source and destination profiles on the same PC.

```powershell
node spikes/eternl-prf/storage-synthetic.cjs $stage roundtrip --mixed --device --screens
```

The device run restores all three entries from the same file in the
empty destination profile and verifies both passkey wallets after restart.
It uses Gero's real extension ID, so the system provider can list existing
Gero passkeys even though the profiles are separate. Approve only this
run's new Gero batch test passkey. Cancel a prompt to
replace any existing passkey. Each wallet needs its own confirmation.
The browser closes twice, first to switch profiles and then to check
signing after a full process restart. After opening the test route the
runner reloads the page to initialize the checkpoint before closing the
process. It checks the six fields in the receipt and prints the location
of `device-result.json` only after the original passkey works across the
restart. No transaction is generated. The passkey can remain in your provider.

## Separate interactive Eternl import

Use a disposable export and keep the original recovery material.
Set `$disposableExport` to its local path. Never put a password in the
command or supply it to a browser automation tool.

```powershell
& ./spikes/eternl-prf/launch-storage.ps1 -Folder $stage -TestExport $disposableExport
```

1. Check for **Passkey first · Batch test** and the Gero extension ID
   configured in `src/config/storeLinks.ts`. Select **This device**,
   **Choose in browser** or **External security key**. Create the one new
   passkey with the displayed test name. Cancel any replacement prompt.
2. Choose **Check passkey**. A verified PRF result is required before
   file selection. If Chrome reports **No passkeys available**, close
   that dialog and select **Retry through browser**. **This device** uses
   browser defaults from the first lookup. The other choices can omit
   transport hints and use Chromium’s default extension RP on retry. The
   credential allow-list still contains only the original credential.
   Both attempts check the RP hash and user verification flags. A provider
   requiring network access may be unavailable in this offline profile.
3. Choose the approved file. The build compares the file digest with the
   pinned value. Enter the backup password locally and compare the network
   and first receive addresses. All eligible wallets start selected.
   Review or edit each wallet's Gero name. The initial suggestion comes
   from `wallets[].settings.name` in the authenticated export, falling
   back to a numbered Eternl label when there is no usable name. Each
   selected wallet needs a distinct name of 3–40 characters.
4. Pick **Confirm passkey** for each wallet. Each successful assertion
   opens the corresponding spending password field. A failed password
   check clears the current entry and keeps previously protected wallets
   in memory. Switching providers starts verification over.
5. Review the whole selection. You can edit names here again without
   repeating a spending check. Choose **Import**. Approve the same
   passkey once per wallet. Gero checks every account before saving the
   batch. At **Ready to restart** close the test browser. The launcher
   waits for exit and opens the same profile again. If the launcher was
   interrupted after exit, use `-Folder $stage -Resume`.
6. Select **Verify signatures**. Gero checks each saved wallet and signs
   an offline test message for each listed account. The original must
   verify and an altered message must fail. The results folder gets a JSON
   receipt of booleans only after every check passes. No transaction is
   created or sent.

## Prompt count and names

For N wallets, this test requests one passkey creation, one initial PRF
check, then N assertions to protect the wallets, N to confirm the protected
records reopen, and N to verify signing after restart. Two wallets request
eight interactions plus any retries. The provider controls the actual
prompts. The last N assertions are specific to the offline signing test.

The two pinned Eternl 2.3.5 test exports contain the same wallet label
in both app and single-wallet exports. The import ignores group names
and account labels. Name edits affect only Gero's display metadata.
The address, account index and internal Gero ID control identity and
key handling. The receipt and integrity checkpoint omit display names.

## Storage and limits

- [Import operation](../../src/db/importCardanoWallet.ts) writes all wallet
  rows in one Dexie transaction. Each parent has a distinct database ID,
  PRF input and encryption key under one shared credential. Losing that
  passkey affects every wallet in the batch. Secondary accounts reference
  the parent and preserve their original indices and account xpubs. Separate account databases receive
  default settings after the transaction commits. The background worker
  retries pending setup at startup. Listing wallets never runs setup.
- [Storage check](../../src/modules/welcome/eternl/storageCheck.ts) reads
  back through Gero's database and account resolution functions. A
  session marker distinguishes a reload from a fresh process. A separate
  local checkpoint holds parent IDs and a batch identity digest. No backup,
  original passwords, PRF result, signature or plaintext root is exported.
- The test profile must start empty. The launcher pins one protected
  Eternl 2.3.5 export with up to 100 wallet entries. Eligible wallets are
  standard, non-temporary Cardano software wallets with account 0. The
  profile's multiple-account flag controls secondary accounts independently
  of the number of wallets. Disabled profiles include account 0 per wallet.
  The live QA controls are in English. This build blocks network access.
- The encrypted wallet stays in the isolated profile and the test passkey
  stays in the selected provider. Keep both for repeat checks. A passkey
  alone cannot restore the original wallet. The regular user profile and
  original Eternl extension are outside this test.
- A successful result covers the Gero database, native PRF unlock proof
  and offline Cardano message signing. It does not exercise a payment,
  dApp, sync, the normal dashboard login, or importing into a populated
  user profile. Complete lifecycle checks and review recovery UI before
  enabling this in a release.
