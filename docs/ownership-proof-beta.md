# Test the Cardano ownership proof beta

Use **Settings → Security → Wallet ownership proof** on a Cardano software
account to check whether its master key can derive the payment key for the
account's first receiving address. Each account starts with the feature off.
Wallet creation, recovery phrase backup, and restore never require a proof
or a download.

The first screen offers **Explain like I'm five**: a drawer beside the dialog
that walks through the check in eight pictures, one sentence each, stepped
with Back and Next. It reads nothing from the wallet and loads no proof data.

Select **Check ownership**, then **Continue**. Choose **Download public
data** on first use or **Verify saved data** on subsequent checks. After
the files pass verification, select **Generate proof** and complete the
wallet's authentication steps.

The extension generates and verifies the proof on your CPU. On supported
devices, several CPU cores work in parallel. You don't need Gero Prover,
a pairing code, a command, or a native messaging permission. Midnight
has its own separate desktop helper.

An extension update removes the old Cardano pairing record. If you used
the previous desktop beta, you can remove that app by reopening its
original Windows setup and selecting **Remove**. Updating the wallet does
not uninstall the app or undo earlier access to a master key. Never fund
a test wallet used with the unsigned helper.

The browser downloads about 1.2 GB of public proof parameters on first use.
GeroWallet checks the files against signed manifests before requesting a
password or PassKey. You can remove the saved files in the wallet. The file
server can see your IP address and which files you download.

After a successful check, close the dialog. The wallet remembers when this
account last passed. You don't need to save or submit the displayed payment
key hash. The check doesn't move funds, enroll a recovery method, prove you
were the first owner, or protect the wallet against quantum computers.
Keep your recovery phrase backed up.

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

## How the browser handles private data

GeroWallet passes the master key to a temporary extension worker for one
authorized check. Polynomial transforms and multi-scalar multiplications
(MSMs) run on the CPU in WebAssembly. The ownership workers make no
WebGPU requests, and they could not: the guard removes `navigator.gpu`
from the prover, shard and probe workers before any proof code loads, and
refuses to load if it cannot. The pinned runtime has no GPU engine, so this
only matters when the runtime is upgraded. The extension still relies on a
trustworthy browser, operating system, and device.

Before sending the key, the extension checks the digests of the worker
guard and the pinned upstream runtime. The guard routes nested tasks
directly to the CPU worker. The prover reads cached public data,
authenticates proving key chunks, and verifies the final proof locally.
The wallet also checks the circuit, verification key, payment credential,
challenge, and public input digest.

On devices reporting at least eight logical processors and 8 GB of memory,
the wallet checks shared memory support. The parallel prover then runs
eight MSM workers and three dedicated transform workers. Eight is
proof-tool's own default: every worker is a full WebAssembly instance, and
the browser reports at most 8 GB of memory, so the wallet cannot tell an
8 GB laptop from a larger machine. Raise the pool (proof-tool allows 16)
only after measuring memory on a device that reports eight processors and
8 GB. Each available MSM worker takes the next batch.

One run each on a 16-thread desktop in Chromium 151, authorization to
verified result, with memory summed over all browser processes about every
two seconds: 14 MSM workers took 51 s and peaked at 6.6 GB, eight took 56 s
and peaked at 6.2 GB. The pool size is a small part of that peak, so the
check needs several GB free whichever pool runs. The pinned runtime uses an isolation flag
to detect shared memory. The guard adapts this read inside the proof
worker after a successful shared-memory check, leaving browser isolation
policies unchanged.

If the pool is unavailable, the prover can run on a single CPU worker.
The wallet can retry a failed pool once with a fresh worker and the same
challenge. The wallet rejects malformed or unverified proof results.
Proving and verification share a 30-minute deadline.

## Build and test

Standard builds include about 34 MB of WebAssembly for ownership proofs.
Set `VITE_OWNERSHIP_ENABLED=false` to exclude this feature. The retired
native flag has no effect. The Gero Sync flag `isGeroProverEnabled`
controls Midnight only. Keep `VITE_OWNERSHIP_PARALLEL` at its default of
`0`. It controls extension-wide isolation policies. CPU workers can still
run in parallel after the shared-memory check.

When changing the guard, review its imports, worker routing, and data
access. Update its SHA-256 pins in `scripts/ownership-build.mjs` and
`src/chains/cardano/ownership/runtimeIntegrity.ts` together. When upgrading
proof-tool, review the engine selector, capability probe, and Go bridge.
The current runtime's `force_cpu` option disables the parallel CPU pool.

Use synthetic keys and disposable test profiles only. Run these checks
before release.

1. Test the ownership modules and pinned CPU kernels with small synthetic
   inputs. The tests trap attempts to use a device or retired bridge.
   `ownership-go-bridge.spec.mjs` boots the pinned prover behind the guard
   and fails if it stops selecting the worker pool, which would otherwise
   only make every check slower.

   ```sh
   npx vitest run --maxWorkers=1 src/chains/cardano/ownership/ \
     scripts/ownership-cpu-worker.spec.mjs scripts/ownership-go-bridge.spec.mjs \
     scripts/ownership-build.spec.mjs \
     scripts/check-release-artifact.spec.mjs scripts/chrome-web-store.spec.mjs
   ```

2. Run `npm run build`. Check both the extension directory and an extracted
   copy of its ZIP with `node scripts/check-release-artifact.mjs <directory>
   --expected-version <candidate-version>`. Include `--expected-id` for
   the release identity check. Compare the file checksums for both trees.
3. Run `node scripts/ownership-creation-smoke.mjs` and
   `node scripts/ownership-prf-smoke.mjs` for offline onboarding, opt-in,
   and blocked authorization when public data is missing.
4. Set `GERO_TEST_ASSETS` to the directory containing the public
   `ownership-destination.ccs` and `ownership.pk` files. Run
   `node scripts/ownership-prf-smoke.mjs --full`. To download the public
   files from the pinned server instead, unset that variable and add
   `--online`. Set `EXPECTED_EXTENSION_ID` to check the loaded extension.

The full PassKey test creates a disposable Preprod wallet with a virtual
WebAuthn authenticator. It cancels a prompt, rechecks cached data, runs
the proof offline, and compares the verified credential with the first
address. It also checks the saved status and opt-out. Measure authorization
through verification separately from public file preparation. Check CPU
and memory use on supported hardware before broader rollout.

## Publish the guide

Update the website's ownership guide for the browser-only flow before
linking to it. After the wallet beta is available in the store, set
`WALLET_RELEASE_HAS_OWNERSHIP_PROOF=true` for the website build and runtime.
Check that the Security page links to the
[ownership guide](https://gerowallet.io/security/wallet-ownership-proof/).
Then set the GitHub Actions variable `VITE_OWNERSHIP_GUIDE_PUBLISHED` to
`true` for a subsequent wallet build. The in-wallet guide works offline throughout the rollout.
