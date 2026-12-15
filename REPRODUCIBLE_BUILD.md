# Reproducible build

Anyone can rebuild a Gero Wallet release from its source and check that it is the package Gero shipped. The rebuild needs only the package itself (the release ZIP, or the CRX the Chrome Web Store serves), a clone of this repository, git, Docker and Node 24. It needs no access to Gero's repository settings.

A reproducible build is one of three release checks (GeroVault threat model, #1731):

| Check | What it proves | How |
|---|---|---|
| Build provenance | Which workflow run and commit produced the ZIP | `gh attestation verify` (runbook: Release integrity, added with PR #1859) |
| **Rebuild** | The commit's source, and nothing else, makes these exact files: no compromised runner, no build input outside the repository | This page |
| Store package | The store serves those same files | `compare-release.mjs` (below) |

## Rebuild a release

```
git clone https://github.com/Gero-Labs/gerowallet.git
cd gerowallet
git checkout v<version>
node scripts/reproduce-release.mjs Gero-v<version>.zip
```

`Gero-v<version>.zip` is the package attached to the GitHub release `v<version>` (published there by the release workflow once release integrity, PR #1859, is in place). A CRX downloaded from the store works too (see below): add `--expected-id bgpipimickeadkjlklgciifhnalhdjhe`, the Gero Wallet extension ID, so a CRX of another extension is refused.

Checking out the release tag runs that release's own copy of the script, which reads its package whatever has changed since. The script prints the rebuilt ZIP's SHA-256 and ends with `REPRODUCED` when the rebuild is the same package: for a ZIP, the same SHA-256, byte for byte; for a CRX, the same files. Otherwise it lists every file that differs and exits with 1. It takes about as long as a build. The build gives Node a heap of up to 6 GB and used about 5.8 GB of memory when measured in December 2026, so give Docker 8 GB or more. A release tagged before that (2.8.2) rebuilds with its own script and a 4 GB heap: if it stops with `JavaScript heap out of memory`, run it again.

It also prints `Source:`, where the commit sits in your clone: `tag v<version>`, a branch of origin, or a warning. A package can name any commit, a fork's included, and its rebuild would match too: a match proves the package was built from that commit, and the tag says that commit is a Gero release. Take the package from the GitHub release or the store, and expect `tag v<version>`.

### What it does

1. Reads `build-inputs.json` and `manifest.json` from the package. Every release ships `build-inputs.json`: the commit it was built from, the values of the repository variables the build read, and the SHA-256 of the one secret. The variables are inlined in the shipped code, so publishing them discloses nothing new.
2. Finds the secret, the MoonPay publishable key, in the package's own code by that SHA-256: it is shipped in the buy and sell URLs. You can give it in the environment variable `VITE_MOONPAY_API_KEY` instead; it is used only if it has that hash.
3. Exports the commit with `git archive` (line ends as committed, whatever your `core.autocrlf`) and builds it in `node:24.19.0-bookworm-slim`, pinned by digest in [`scripts/reproduce-release.mjs`](scripts/reproduce-release.mjs) (`BUILD_IMAGE`): `npm ci --ignore-scripts` from the lockfile, `write-production-env.mjs` with the recorded values, `npm run build` with the manifest key read from the package, `build-inputs.json`, then the deterministic ZIP with `SOURCE_DATE_EPOCH` set to the commit time.
4. Compares the result with the package.

The scripts that run inside the container are the release commit's own, so a release is rebuilt with its own recipe. Building runs that commit's code and its dependencies' build code, inside the container, with network access and the work directory mounted.

### Every input of a release build

| Input | Where it comes from in a rebuild |
|---|---|
| Source | `git archive` of the commit named in `build-inputs.json` |
| Dependencies | `package-lock.json` at that commit: every package from the npm registry with its integrity hash. Install scripts are not run (the release build runs them; its rebuild must still match, so they cannot change the package unnoticed) |
| Node and npm | `BUILD_IMAGE`, pinned by digest: Node 24.19.0 (the release's) and the npm it ships. The release build itself uses npm 11.1.0 on GitHub's runner image; the release's rebuild job proves both give the same package |
| Repository variables | `build-inputs.json` → `env` |
| `VITE_MOONPAY_API_KEY` (secret) | Found in the package by the SHA-256 in `build-inputs.json` → `secrets` |
| `MANIFEST_KEY` | `manifest.json` → `key` |
| Derived values (`VITE_NEXUS_URL`, `VITE_FLAGS_BASE_URL`) and `VITE_DEBUG_STORES=false` | Written again by `write-production-env.mjs` from the values above |
| ZIP timestamps | `SOURCE_DATE_EPOCH`: the commit time |

Nothing else is read: the build downloads nothing beyond the npm packages, and the multi-threaded Midnight prover (`src/assets/midnight-zkir-mt/`, not committed) is not part of a release.

## Check what the store serves

The store signs and repackages every upload, so its CRX is never the same bytes as the release ZIP. It must hold the same files, apart from two changes the store makes to every package (both seen in the store's 2.8.1): it adds `_metadata/verified_contents.json`, its own list of signed file hashes, and it inserts the line `"update_url": "https://clients2.google.com/service/update2/crx",` and a blank line after the opening brace of `manifest.json`.

Download the CRX the store serves (the Chrome version only has to be recent):

```
curl -L -o gero.crx "https://clients2.google.com/service/update2/crx?response=redirect&prodversion=142.0&acceptformat=crx3&x=id%3Dbgpipimickeadkjlklgciifhnalhdjhe%26uc"
```

Then compare it with the release ZIP, or rebuild from it directly:

```
node scripts/compare-release.mjs Gero-v<version>.zip gero.crx --expected-id bgpipimickeadkjlklgciifhnalhdjhe
node scripts/reproduce-release.mjs gero.crx --expected-id bgpipimickeadkjlklgciifhnalhdjhe
```

`compare-release.mjs` checks that the CRX is signed by the key of the extension ID it claims, leaves out its `_metadata/` directory and removes that exact `update_url` insertion; a `manifest.json` changed in any other way still differs. It prints `identical (apart from the store's _metadata/ and manifest update_url)` and exits with 0, or lists every file that differs, is missing or is extra and exits with 1. Either side can also be a directory, such as an unpacked extension.

## How the build was made reproducible

Measured on 3 December 2026 by building one commit (`22f5628c`) twice from clean sources in the pinned image and comparing every file:

| Found | Cause | Fix |
|---|---|---|
| 201 of 984 files differed: 100 flag SVG pairs swapped names (`assets/ag.svg` ↔ `assets/ag2.svg`) and `assets/style.css`, which refers to them | Assets are named `assets/[name][extname]`, without a hash. flag-icons ships every flag twice (`flags/1x1/ag.svg`, `flags/4x3/ag.svg`), and Rollup numbers the second file of a name in the order the parallel CSS pass finishes, which changes between builds | Flags keep their variant folder (`assets/flags/1x1/ag.svg`). A build guard refuses any other asset Rollup renumbers ([`scripts/asset-names.mjs`](scripts/asset-names.mjs)) |
| The release ZIP | `zip -qr` records each file's modification time and takes entries in directory order | [`scripts/release-zip.mjs`](scripts/release-zip.mjs): sorted entries, `SOURCE_DATE_EPOCH` as every timestamp, fixed permissions (0644, directories 0755), no extra fields |
| Compression | Node's zlib is Chromium's fork, which chooses code paths by CPU feature, so its output is not promised to be the same on another machine | DEFLATE level 9 from fflate, plain JavaScript pinned by the lockfile |
| Line ends | A Windows clone with `core.autocrlf=true` checks out CRLF; copied text files would differ | The recipe exports the commit with `git -c core.autocrlf=false archive` |
| Build inputs outside the repository | `.env.production` is written from repository variables and a secret; the manifest key is a variable | `build-inputs.json` in the package; the secret by its hash; the key from `manifest.json` |

Every JavaScript, WASM, HTML and JSON file was already identical between the two builds, and none carries a build time or a random value. The Windows build below, made in another folder on another system, rules out paths of the build machine too.

After the fixes (commit `8c3bf1ac`), a build on a Windows 11 developer machine (Node 24.19.0, npm 11.1.0, Windows binaries of esbuild, Rollup and Sass) and the recipe's rebuild of the same commit from that build's ZIP in the Linux image gave the same ZIP, SHA-256 `fe1b4a81…c15e4`, all 985 files. The rebuild took 6 minutes.

### What is still not proven

- **Other CPU architectures.** The image is multi-architecture, but esbuild, Rollup and Sass run native binaries that differ per architecture. Rebuilds are proven on x86-64 only; one on arm64 (such as an Apple silicon Mac) is expected to match and is not yet checked.
- **Releases made before this recipe** (2.8.1 and earlier) cannot be rebuilt by the script: their inputs were not recorded and their ZIPs were not deterministic. Their files can still be compared with `compare-release.mjs`.
- **Building outside the image.** A build on a developer machine runs with that machine's Node, npm and platform binaries. One Windows build matched (above), but only the image is the recipe.
