# Release the Cardano ownership proof beta

The standard wallet build omits the ownership proof controls and runtimes.
For a browser beta, set `VITE_OWNERSHIP_ENABLED=true` before building. Each
wallet starts with the feature off. Users can turn it on under **Settings →
Security** after setup. Wallet creation, recovery phrase backup and restore
never require a proof or a download.

## Where the proof comes from

GeroWallet uses the destination-v3 circuit and browser runtime from
[Midgard Labs' proof-tool release](https://github.com/Anastasia-Labs/proof-tool/tree/b73a225fa0e1f717182709be02c7573edd87bcfa).
The [upstream credits](https://github.com/Anastasia-Labs/proof-tool/blob/b73a225fa0e1f717182709be02c7573edd87bcfa/docs/README.md#credit)
recognize Charles Hoskinson and the contributors to
[proof-zk-recovery](https://github.com/CharlesHoskinson/proof-zk-recovery)
for the earlier proof and Cardano recovery work. GeroWallet uses a fresh
local challenge so the check cannot authorize a recovery payment.

Keep the original license and notice files with the pinned release.
When updating the proof engine, update the source revision and release in
`src/chains/cardano/ownership/THIRD-PARTY-NOTICES.txt` as well.

## Choose a build

Set the same environment variables for the build and the release artifact
check. Use an explicit shell or CI environment so the manifest, Vite and the
standalone checker see the same settings. A stored preference cannot enable a
method excluded at build time.

| Build | Environment | Extra packaged WebAssembly |
| --- | --- | --- |
| Standard | Leave all ownership flags unset | None |
| Browser beta | `VITE_OWNERSHIP_ENABLED=true` | About 34.2 MB |
| Native development | Browser beta plus `VITE_OWNERSHIP_NATIVE=true` | About 40.5 MB total |

The browser downloads about 1.2 GB of signed public proof data only after the
user agrees. It checks the files before requesting a password or PassKey.
The user can remove the data in the wallet. Browser is the initial method
each time the dialog opens.

Only enable `VITE_OWNERSHIP_PARALLEL=1` in a browser beta after checking
cross-origin isolation across the entire extension. This option changes page
and embedding policies for all features.

## Windows desktop beta

The [official Gero Prover release on GitHub](https://github.com/Gero-Labs/gero-prover-releases/releases/tag/v0.1.0-beta.1)
offers a free, unsigned Windows x64 installer. **Use an empty test wallet
only.** The installer registers the Chrome Web Store extension ID
(`bgpipimickeadkjlklgciifhnalhdjhe`) in Chrome and Chromium. It cannot
pair with an unpacked build that has a different ID. The wallet checks
its runtime ID before offering the download. A mismatched build can still
pair with a developer host registered specifically for it.

For an installer test, build with the repository's public `MANIFEST_KEY`
and check the output with `--expected-id bgpipimickeadkjlklgciifhnalhdjhe`.
Load it only in an isolated Chrome for Testing profile. Never replace a
user's store extension, reuse their regular profile, or change the host's
allowed origins to accommodate a test.

For CPU only, choose **Install**. For NVIDIA, select **Include NVIDIA GPU
support** and review the GPU runtime terms. If you agree, choose **Accept
and install**.

Publishing the installer doesn't enable native proving in the wallet.
Keep native proving disabled in public wallet builds pending an independent
security review. In a native-enabled build, choose **Advanced** and select
**CPU** or **NVIDIA GPU** to see the release link before pairing. Opening the
link doesn't start a download. **Use browser** returns to the default method.

When you approve a proof, the paired app receives your decrypted 96-byte
master private key. A process running as the same Windows user could replace
the registered host and read its pairing key. An attacker could keep the key
and return a valid proof. The wallet can verify the proof but can't detect
key theft. Browser permission alone never authorizes a proof.

## Verify a candidate

1. Build with `npm run build`. Run `node scripts/check-release-artifact.mjs
   extension --expected-version <candidate-version>` with the same flags.
   Include the expected extension ID when checking the release identity.
2. Run `node scripts/ownership-creation-smoke.mjs` to check offline onboarding.
   For a beta, run `node scripts/ownership-prf-smoke.mjs` for offline PassKey
   setup and the failed-download check. Add `--full --method=browser` to
   download the public parameters, cancel a prompt, verify the cached files
   offline and check the resulting payment credential.
3. For the Windows native development build, set `GERO_TEST_HOST` to a
   disposable directory containing the built helper and verified parameters.
   Include the matching GPU library for NVIDIA. Run
   `node scripts/ownership-prf-smoke.mjs --full --method=native --headed`.
   Confirm Chrome requests permission only on **Pair app**. Choose **Allow**
   and verify that pairing completes in the same wallet without a restart
   or a second code entry. Each proof requires fresh consent and authentication.
   The test uses a temporary profile and preserves existing host registrations.

   Chrome can grant permission while the open wallet or service worker
   still lacks `connectNative`. In that case the wallet opens a hidden,
   script-free extension page to connect to Gero Prover. The service worker
   authenticates the helper and encrypts the request. The page closes after
   the exchange or when you cancel.

   For a headless regression test, replace `--headed` with
   `--stale-grant-test-only`. The fixture starts with an existing grant,
   keeps the wallet's optional permission manifest and hides `connectNative`
   in both open contexts. It checks pairing, CPU and NVIDIA proofs, local
   verification and permission removal. Use `--pregrant-test-only` to
   test the direct connection. Both headless tests skip Chrome's prompt.
4. Test a low-powered device before broad rollout. Record the processor,
   memory, browser isolation setting and proof duration separately from the
   download. The proof and local verification share a 30-minute deadline.

## Publish the guide

Ship the browser beta before publishing setup instructions on the website.
After the release is available in the store, enable
`WALLET_RELEASE_HAS_OWNERSHIP_PROOF=true` on the website and redeploy it.
Check that the Security page links to the guide and the guide loads at
`https://gerowallet.io/security/wallet-ownership-proof/`. Then set
`VITE_OWNERSHIP_GUIDE_PUBLISHED=true` for a subsequent wallet build. The
in-wallet guide remains available offline throughout the rollout.
