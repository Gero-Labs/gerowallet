# Eternl import and passkey feasibility test

For the subsequent **GeroWalletDatabase** integration, follow the
[packaged storage test](./STORAGE.md). The component test below still
uses its own temporary record.

This local experiment checks whether Gero can preserve the Cardano account
identities from one protected Eternl export and use a passkey to authorize
an offline signature. It does not install or enable an import wizard in
GeroWallet. Do not use it to store funds.

## Run the synthetic tests

From the GeroWallet extension directory, use the checkout's installed
dependencies and Playwright Chromium. Set `CHROMIUM_PATH` if Chromium
is installed elsewhere.

```powershell
node node_modules/vitest/vitest.mjs run spikes/eternl-prf/public-preview.spec.ts
node spikes/eternl-prf/synthetic.cjs
```

The runner accepts only the pinned synthetic files in [fixtures](fixtures).
Each scenario uses a new offline profile. No automated browser connects to
the interactive profile.

- The protected app and single-wallet fixtures share a public Preview
  wallet with CIP-1852 accounts 0 and 7 and a CIP-1854 companion.
  The companion stays out of the signing accounts.
- The settings-only fixture contains no wallet. The inconsistent fixture
  substitutes a different public account 7 in both account lists.
- The initial files came from the Eternl 2.3.5.0 export functions with
  synthetic data and simulated storage and download interfaces. The
  inconsistent case was deliberately modified and protected again.
- The two `ui-protected-*` files came from the actual Eternl 2.3.5.0
  extension in an empty offline Preview profile. Its **Import Backup**
  screen restored the synthetic app file. **Export Data** and protected
  **Export Wallet** then produced these downloads. Both preserved all
  three public account keys and the same protected wallet key. The UI also
  produced `ui-settings-only.v2` with only Application Settings selected.
- The public test passwords are in [synthetic.cjs](synthetic.cjs). Anyone
  can reproduce these test identities. Never send anything to them.

The two automated checks have different limits. Chromium's virtual
authenticator exercises real WebAuthn calls and PRF before exit. The new
authenticator after exit must fail. A separate [public test value][vector]
checks that protected storage survives a full browser restart, signatures
verify and cleanup completes. This second test has no authenticator and
cannot establish that a device passkey works after restart. The build
rejects that test mode for any other file and for interactive use.

## Test the Gero development build

The optional `--gero-dev` mode stages the full local Gero Dashboard
development extension in a new temporary directory. It checks the ID
against [Gero's configuration][store], verifies the manifest byte for byte
and adds a local page at `/eternl-qa/index.html`. The source checkout's
built extension and normal browser profile are left alone. The page has
its own restrictive content security policy. The Gero background worker
still starts. The launcher blocks network access through browser settings.

Run the Windows Hello path with a virtual authenticator first.

```powershell
node spikes/eternl-prf/synthetic.cjs --gero-dev
```

The runner verifies the runtime identity on each launch. It blocks
requests from the regular Gero background worker and fails on requests
from the test page. The public persistence vector cannot be used in this
mode.

## Test with a device

Use a dedicated disposable test wallet and keep its recovery material.
A protected **Export Wallet** minimizes the amount of material the app
has to read. A protected **Export Data** may include multiple wallets,
notes and settings. Verify the intended network and first receive address
before approving the selected wallet.

On this Windows checkout, [prepare.cjs](prepare.cjs) checks the encrypted
file format, binds the test extension to the file digest and creates a
temporary profile. [launch.ps1](launch.ps1) uses the local Chrome for
Testing build installed by Playwright. Run from the extension directory.

```powershell
$setup = node .\spikes\eternl-prf\prepare.cjs $disposableTestExport --gero-dev
$lab = $setup | ConvertFrom-Json
& .\spikes\eternl-prf\launch.ps1 -Folder $lab.base -ExtensionId $lab.id
```

The Gero build must use `bgpipimickeadkjlklgciifhnalhdjhe`. Choose the
Windows device and Windows Hello. Cancel if asked to replace an existing
passkey. This test creates a new random WebAuthn user handle for each
registration so that it never registers a normal Gero wallet's numeric
handle. Calls after registration specify only the newly created credential.

Omit `--gero-dev` for a standalone build with a new random extension ID.
Keep the same build and profile through both launches. Never share the
file password, spending password or PIN in chat or logs.

1. Create a disposable passkey. Check the extension identity and test PRF
   lookup with that same passkey before selecting a file. If lookup fails,
   retry lookup without creating new credentials.
2. Open the exact test export with the backup password. Review the account
   and enter its spending password locally. Verify the passkey prompts.
3. Choose **Close test browser**. The launcher waits for the first process
   to exit and reopens the same profile. A page reload is insufficient.
4. Choose **Verify with passkey**. There should be no Eternl password prompt.
   The test signs a fresh, domain-specific local message for each supported
   account. Web Crypto checks the signatures and rejects changed messages.
   It never constructs or submits a transaction.
5. On success the extension removes its wallet record and downloads a
   receipt containing six booleans. To stop after saving, choose **Remove
   test copy without signing** on the second launch. If needed, use
   `-Resume` with the same launch arguments to reopen the verification page.

The profile and passkey may outlive the experiment. Keep the original
backup. After completing or abandoning the test, remove only the disposable
**Gero offline test only** passkey for this test origin. Deleting the
extension record is logical deletion and does not guarantee forensic erasure.

## Scope and limits

The reader accepts a narrow Eternl V2 software-wallet format. Both password
steps must succeed, and the root and each standard account must match their
public identities. The passkey protects access to the same signing key.
The original backup password and spending password remain useful in Eternl.

The isolated extension uses Gero's PRF encryption, account derivation and
verification helpers. Its device experiment explicitly supplies the same
extension ID for creation and lookup. It checks the authenticator's
relying-party hash and verification flags. The Windows Hello experiment
requires a discoverable credential and requests PRF evaluation during
registration. It then makes a separate request for that exact credential
with user verification required. Windows can report PRF disabled during
registration even when a later assertion returns a PRF result. See
[Chromium issue 572750567][windows]. The file picker stays hidden until
an actual user-verified assertion yields the expected 32-byte result.

The proof uses one temporary parent ID and extension-local storage. It
does not exercise production database writes, the background transaction
signer, account sync, dApp approvals or the normal app lock. The test page
has no network connector, caller-supplied signing input or signature export.
Mutable buffers are cleared where possible. JavaScript strings and
third-party buffer copies have no guaranteed erasure.

Require an independent review of the format and device tests before
rollout. A successful component test alone cannot qualify a release.

[vector]: ./persistence-vector.ts
[store]: ../../src/config/storeLinks.ts
[windows]: https://issues.chromium.org/issues/572750567
