# Test the Cardano ownership proof beta

Use **Settings → Security → Wallet ownership proof** on a Cardano software
account to check whether the wallet can prove control of the first receiving
address. Each account starts with this feature off. Wallet creation, recovery
phrase backup, and restore never require a proof or a download.

Choose **Automatic** to let the browser use WebGPU when available. Choose
**CPU only** to leave the graphics card free. Both options run in the
extension. Neither needs Gero Prover, a pairing code, a command, or a native
messaging permission. Midnight has its own separate desktop helper.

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
authorized check. It never sends the key or the PassKey output to a desktop
helper, a server, or a shader. **Automatic requires a trusted browser,
operating system, GPU, and graphics driver.** The GPU can see sensitive
intermediate values. In particular, bucket assignments can reconstruct
the witness scalars assigned to them. They aren't encrypted or blinded.
Choose **CPU only** to keep proof calculations off the GPU.

The extension uses the pinned proof-tool worker protocol and authenticates
proving key chunks before using them. Its WebGPU code handles the seven
polynomial transforms in Groth16's `computeH` and multi-scalar multiplication
(MSM) in both BLS12-381 groups. It sorts scalar digits on the CPU and checks
point encodings and curve membership on the GPU. The worker combines the
results and returns the original proof-tool format. The signed runtime
checks the partial results and verifies the final proof on CPU. GeroWallet
also checks the circuit, verification key, payment credential, challenge,
and public input digest.

The pinned circuit places the master bytes at the start of the secret
witness. Keep the first partition of A, B, G2B, K, Basis, and BasisExpSigma
on CPU. The Z section contains the derived quotient polynomial, so it can
use the GPU for every partition. Recheck these assumptions before changing
the circuit, wire order, filtering, or partitioning. This separation doesn't
protect against a hostile GPU or driver.

On devices reporting at least eight logical processors and 8 GB of memory,
the wallet probes shared memory between extension workers. The parallel
pool uses 8 to 16 workers and assigns each batch to the next available
worker. The proof-tool runtime uses an isolation flag to detect shared
memory. The wallet adapts this read inside the proof worker only after a
successful shared-memory test. It leaves the extension's isolation policies
unchanged. Review this adapter against `probeCapabilities` and the Go
bridge when upgrading proof-tool.

The GPU compiles shaders while the CPU prepares the proof. Each group and
all three transform types must pass public test vectors before processing
private inputs. When a GPU operation fails, workers can use the original
inputs to finish on CPU. A failed proof can trigger one fresh CPU attempt
for the same challenge. The wallet records success only after verification.
The entire operation shares a 30-minute deadline.

## Build and test

The standard build includes both browser modes and about 34 MB of WebAssembly
for ownership proofs. Set `VITE_OWNERSHIP_ENABLED=false` for a custom build
without this feature. The old native flag has no effect. The Gero Sync
flag `isGeroProverEnabled` controls Midnight only. Leave
`VITE_OWNERSHIP_PARALLEL` at its default of `0`. Setting it to `1` changes
page and embedding policies for the entire extension.

For development, run `npm run dev` and reload the unpacked extension in a
separate Chrome profile. Restart the dev server and reload the extension
after changing proof workers or build flags. Use an empty test wallet.

1. Run `npm run build` followed by `node scripts/check-release-artifact.mjs
   extension --expected-version <candidate-version>`. Use the same flags
   and include `--expected-id` when testing the release identity.
2. Run `node scripts/ownership-creation-smoke.mjs` and
   `node scripts/ownership-prf-smoke.mjs` for offline onboarding, opt-in,
   and the blocked authorization check when public files are missing.
3. Set `CHROMIUM_PATH` to a WebGPU-capable Chromium executable. Run
   `node scripts/ownership-webgpu-smoke.mjs` for an independent arithmetic
   comparison and a full-size round trip. Run
   `node scripts/ownership-msm-curve-smoke.mjs` and
   `node scripts/ownership-msm-smoke.mjs --large` for G1 and G2 arithmetic,
   invalid encodings, and large shards. These tests use public vectors.
4. Set `GERO_TEST_ASSETS` to the directory containing the public
   `ownership-destination.ccs` and `ownership.pk` files. Run each command
   below separately. To download the files from the pinned server instead,
   unset that variable and add `--online` to each full run.

```sh
node scripts/ownership-prf-smoke.mjs --full --method=browser --expect-webgpu
node scripts/ownership-prf-smoke.mjs --full --method=browser-cpu
node scripts/ownership-prf-smoke.mjs --full --method=browser --disable-webgpu
node scripts/ownership-prf-smoke.mjs --full --method=browser --simulate-device-loss
```

The headless tests create disposable Preprod wallets with virtual WebAuthn
PRF credentials. They cancel a prompt, recheck cached data, authorize a
fresh proof offline, compare the verified credential to the first address,
and check the saved status and opt-out. The strict GPU run requires seven
completed GPU transforms and every eligible G1 and G2 partition. The
CPU-only and unavailable-adapter runs require zero GPU transforms. The
device-loss test closes its own WebGPU device after one real transform
in a temporary copy of the extension. It requires the CPU to finish without
restarting the proof or asking for another PassKey. Set
`EXPECTED_EXTENSION_ID` to assert the identity of the loaded extension.
Measure authorization through verification separately from file preparation.

Before a broader rollout, repeat on a low-powered device, check memory use,
and review the GPU arithmetic and worker bridge independently. Midnight
proofs wait while the shared offscreen document is busy.

## Local benchmark on December 7, 2026

These sample runs used headless Chromium 151.0.7922.34 on Windows,
an AMD Ryzen 7 9800X3D, 64 GB RAM, and an NVIDIA GeForce RTX 5090 with
driver 621.40. Each run used a fresh, empty Preprod wallet with a virtual
WebAuthn PRF authenticator in a disposable profile. The reference samples
used an unpacked build with a temporary ID. Times start at authorization and
include proof generation and verification. The wallet spent about 1.9
seconds verifying cached public data before authorization.

| Mode | GPU transforms completed | Time | Result |
| --- | ---: | ---: | --- |
| Automatic with WebGPU | 7 | 20.964 s | Verified |
| CPU only | 0 | 59.772 s | Verified |
| Simulated device loss after one transform | 1 | 65.239 s | Verified on CPU |

The picker rounds one run per mode to 21 seconds and 1 minute. Both used
14 CPU workers. WebGPU processed 79 G1 and 13 G2 partitions, covering
9,188,721 of 9,734,224 points. The remaining six partitions ran on CPU.
Shader compilation overlapped with preparation. Results vary with hardware,
driver caches, and other workloads. The failure test ran during a build
and checks recovery only. It required one preflight and one successful
PassKey assertion. These tests don't measure physical PassKey prompt latency.

For a second check, the release checker verified the production manifest
key and Chromium confirmed the loaded extension ID in fresh test profiles.
Automatic verified in 21.510 seconds with all 92 eligible MSM partitions
and seven transforms on the GPU. CPU only verified in 59.302 seconds.
With WebGPU disabled, Automatic selected CPU and verified in 62.967
seconds. These tests did not use a store installation or a real account.

## Publish the guide

Update the website's ownership guide for the browser-only flow before
linking to it. After the wallet beta is available in the store, set
`WALLET_RELEASE_HAS_OWNERSHIP_PROOF=true` for the website build and runtime.
Check that the Security page links to the
[ownership guide](https://gerowallet.io/security/wallet-ownership-proof/).
Then set the GitHub Actions variable `VITE_OWNERSHIP_GUIDE_PUBLISHED` to
`true` for a subsequent wallet build. The in-wallet guide works offline throughout the rollout.
