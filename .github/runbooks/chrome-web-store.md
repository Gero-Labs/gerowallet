# Chrome Web Store release runbook

This runbook covers sending a tested release to the Chrome Web Store. One run of the workflow builds the package, tests it and uploads it, and the store only ever receives the exact package that run built and tested.

Workflow: [`chrome-web-store.yml`](../workflows/chrome-web-store.yml) (Actions → "Chrome Web Store release"). Script: [`scripts/chrome-web-store.mjs`](../../scripts/chrome-web-store.mjs). The script uses the Chrome Web Store API **v2**; Google stopped supporting v1.1 on October 15, 2026.

## 1. How a version reaches users

1. Commit the reviewed version to `package.json` and `package-lock.json`.
2. Run **Chrome Web Store release** with that version and `dry_run=true`. Its first job is **Chrome Extension CI/CD** (`ci-cd.yml`), which builds the commit, runs the unit suite and archives the package with its checksums. The run then re-checks that package and runs the e2e suites against it. Nothing is tagged, and nothing is sent to the store.
3. Run it again with `dry_run=false`. Everything in step 2 runs again, on a fresh build. The upload job then waits until an environment reviewer approves it. After submitting, the run reads the store's status again and fails unless the revision in review is this version. After approval it tags the commit `v<version>`, and the tag message names the run. Before the upload it attests the ZIP's build provenance; after it, it publishes the ZIP and its SHA-256 on the GitHub release `v<version>` (see [Release integrity](#release-integrity)).
4. Google reviews the submission. With `submission=publish` (the default), it goes live as soon as it is approved. With `staged`, publish it from the Developer Dashboard once it is approved. This holds for both channels. With `publish`, approving the upload job is approving the release itself: the only way to stop it afterwards is to cancel the review in the Developer Dashboard before Google approves it. Choose `staged` when the version must not go live before something else is ready (a backend deploy, a feature flag, an announcement).
5. **Required once the store version is live:** publish the GitHub release `v<version>` the run created as a draft (its notes start with the SHA-256; add the release notes). Until it is published, the ZIP and its SHA-256 are not public, and the release-integrity promise (see [Release integrity](#release-integrity)) is not met. The build provenance attestation is public from the run itself.

A listing opted in to [Verified CRX uploads](#4-verified-crx-uploads) changes steps 3 and 4: the job checks the store and uploads nothing, and the key holder signs the same ZIP on their own machine and uploads the CRX in the Developer Dashboard, where the submission is chosen.

The upload job uses the package built at the start of the same run, so approve it before that package expires (see [Artifact retention](#artifact-retention)). Running **Chrome Extension CI/CD** on its own still builds, tests and archives a package, but it no longer tags or releases anything.

### What is checked before anything is uploaded

| Check | Fails when |
|---|---|
| Build | **Chrome Extension CI/CD** fails: the version differs from `package.json` or `package-lock.json`, `MANIFEST_KEY` or `CHROME_EXTENSION_ID` is missing, a unit test fails, or the built package fails the release gate |
| Release tag | `v<version>` already marks another commit (a dry run only warns) |
| Build report | The report is not passing; or its identity, version, channel, commit or `package-lock.json` hash differs from this commit and the inputs |
| Files | The extension directory or the extracted ZIP fails the release gate (`check-release-artifact.mjs`), or differs by even one file hash from what was tested |
| ZIP | Its SHA-256 differs from `SHA256SUMS`, or from the hash the verify job recorded |
| E2E suites | Any test in the full isolated suites of [gerowallet-e2e-tests](https://github.com/Gero-Labs/gerowallet-e2e-tests) fails, times out or passes only on retry, or a suite runs no tests. They are post-v2.7 in three shards, plus legacy, run against the extracted ZIP (see below) |
| Upgrade rehearsal | A profile of the release users have now does not survive the in-place update to this ZIP and then to its forward recovery package, for a password or a PassKey wallet; anything in the rehearsal is skipped or passes only on retry; or its evidence names another commit, version or extension ID (see below) |
| Rebuild | The public recipe, run on the candidate ZIP alone in the pinned image, does not make the same ZIP byte for byte (see [The independent rebuild](#the-independent-rebuild)) |
| Releaser | The person who started or re-ran the run is not in the environment's `CWS_RELEASERS` |
| Store credentials | "Get a store access token" cannot get a token from Google, or the store refuses the token at its first status read |
| Store item | `CWS_ITEM_ID` is not the package's extension ID, or the item's public key belongs to another extension |
| Store state | The item is taken down; another version is in review or approved and waiting; or the published version is not lower than this one |
| Upload | The store reads a different version from the ZIP, or does not accept the upload |
| Provenance | GitHub cannot sign or store the build provenance attestation of the ZIP: nothing is uploaded |
| Signed upload (opted-in listing, on the key holder's machine) | The checkout is not the recorded signer commit, or not clean; the ZIP's SHA-256 is not the published one; `gh attestation verify` does not accept those exact bytes; the ZIP is built for another extension or version; the key file is not encrypted as strongly as `keygen` writes it, the key is not RSA of 2048 bits or more, or not the one whose fingerprint is recorded below; `--gh` is not an absolute path to `gh.exe` outside any git repository; an option is unknown or a required one is missing; or the CRX's archive is not the ZIP byte for byte, or `compare-release.mjs` finds a difference (see [Verified CRX uploads](#4-verified-crx-uploads)) |

### Release integrity

Every release publishes, for the exact ZIP the store receives (decided 26 Nov 2026, GeroVault #1731):

- a signed [SLSA build provenance](https://slsa.dev/spec/v1.0/provenance) attestation naming this repository, the workflow run and the commit. It is made before the upload, so no uploaded package lacks one, and it is public at once;
- `Gero-v<version>.zip` and `Gero-v<version>.zip.sha256` on the GitHub release `v<version>`. A release that does not exist yet is created as a **draft** whose notes start with the SHA-256: write the release notes there and publish it when the store version goes live. A `Gero-v<version>.zip` already on the release that is not this package is never replaced (the step fails).

Anyone can check a copy of the package:

```
gh attestation verify Gero-v<version>.zip --repo Gero-Labs/gerowallet --signer-workflow Gero-Labs/gerowallet/.github/workflows/chrome-web-store.yml --source-ref refs/heads/development
sha256sum -c Gero-v<version>.zip.sha256
```

`--signer-workflow` and `--source-ref` matter: with `--repo` alone, an attestation made by any workflow on any branch of this repository would pass. Releases run from `development`; a release run from another branch is checked with that branch in `--source-ref`.

The run's summary lists the SHA-256 and the attestation's link.

## 2. One-time setup

### Google

1. The store listings must already exist. The API cannot create items, so the first package of a listing is uploaded by hand. Note each listing's **item ID** (production and beta), and your **publisher ID** from the Developer Dashboard.
2. In a Google Cloud project, enable the **Chrome Web Store API**.
3. Set up credentials. Workload Identity Federation is recommended; the other two are alternatives.
4. The API publishes with the listing's current visibility. If you change visibility in the Dashboard, publish once by hand before using the API again.

#### Workload Identity Federation (recommended)

There is no key to store or rotate. The upload job sends GitHub's OIDC token to Google, and Google answers with an access token for a service account that lasts one hour. Google only accepts jobs of `Gero-Labs/gerowallet` that run in the `chrome-web-store-production` environment, and only that job runs there.

1. Create a service account. It needs no Cloud IAM roles: its store access comes from the publisher. Production uses `gero-cws-release@emerald-result-490621-p2.iam.gserviceaccount.com` in the project `emerald-result-490621-p2`.
2. Add the service account's email address to the publisher's API access in the Developer Dashboard.
3. In Cloud Shell, create the pool and provider and let this repository use the service account:

   ```bash
   PROJECT_ID=emerald-result-490621-p2
   PROJECT_NUMBER=$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')
   SA=gero-cws-release@$PROJECT_ID.iam.gserviceaccount.com
   gcloud config set project "$PROJECT_ID"

   gcloud services enable iamcredentials.googleapis.com sts.googleapis.com

   gcloud iam workload-identity-pools create github \
     --location=global --display-name="GitHub Actions"

   gcloud iam workload-identity-pools providers create-oidc gerowallet \
     --location=global --workload-identity-pool=github \
     --display-name="Gero-Labs/gerowallet" \
     --issuer-uri="https://token.actions.githubusercontent.com" \
     --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.environment=assertion.environment" \
     --attribute-condition="assertion.repository == 'Gero-Labs/gerowallet' && assertion.environment == 'chrome-web-store-production'"

   gcloud iam service-accounts add-iam-policy-binding "$SA" \
     --role=roles/iam.workloadIdentityUser \
     --member="principalSet://iam.googleapis.com/projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/github/attribute.repository/Gero-Labs/gerowallet"

   echo "CWS_WIF_PROVIDER=projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/github/providers/gerowallet"
   echo "CWS_WIF_SERVICE_ACCOUNT=$SA"
   ```

4. The last two lines print the values of two environment variables, `CWS_WIF_PROVIDER` and `CWS_WIF_SERVICE_ACCOUNT` (see [GitHub](#github)). The provider path holds the project **number**, not the project ID.

GitHub adds the `environment` claim to the OIDC token only for a job that names an environment, so the condition admits the upload job and nothing else in this repository. Keep the `github` pool for this provider alone, and don't put the binding on a pool other workflows share. The binding covers every provider in its pool, so a pool that also holds a looser provider (one that admits every Gero-Labs repository, for example) would let any job of this repository use the service account without approval. For the beta listing, add `chrome-web-store-beta` to the condition, for example `assertion.environment in ['chrome-web-store-production', 'chrome-web-store-beta']`, with `gcloud iam workload-identity-pools providers update-oidc`.

#### Alternatives

- **Service account JSON key:** create a JSON key for the service account above and store it as the `CWS_SERVICE_ACCOUNT_JSON` secret. Organizations with the policy `constraints/iam.disableServiceAccountKeyCreation` (such as `adlabs.dev`) block key creation, which is why federation is the default here.
- **OAuth refresh token:** create an OAuth client and get a refresh token for the scope `https://www.googleapis.com/auth/chromewebstore`, from a Google account with access to the publisher. If the OAuth consent screen is still in *Testing*, Google expires the refresh token after 7 days, and the next release fails with `invalid_grant`.

When `CWS_WIF_PROVIDER` is set, the workflow uses federation and ignores the secrets. Without it, the script uses `CWS_SERVICE_ACCOUNT_JSON` if set, else the refresh token.

### GitHub

Create two environments in Settings → Environments: `chrome-web-store-production` and `chrome-web-store-beta`. For each one:

- **Required reviewers:** the release owner(s). Turn on "Prevent self-review" when someone other than the person who starts a run can approve it. With a single release owner, leave it off: GitHub does not let the person who started a run approve it when it is on. This approval is the release authorization.
- **Admin bypass:** turn off "Allow administrators to bypass configured protection rules", so an administrator's run waits for approval too.
- **Deployment branches:** only `development` and `main`. The workflow runs from the branch it was started on. Without this restriction, a changed copy of the workflow on another branch could get the store credentials.
- **Variables:** `CWS_PUBLISHER_ID`, and `CWS_ITEM_ID` (that channel's listing, which must equal the repository variable `CHROME_EXTENSION_ID` the package is built for). With federation, also `CWS_WIF_PROVIDER` and `CWS_WIF_SERVICE_ACCOUNT`. `CWS_RELEASERS` lists the GitHub logins allowed to start a release, separated by spaces or commas. The upload job refuses a run anyone else started or re-ran, even once it is approved, and refuses every run while the list is empty. Only repository administrators can change environment variables. For production these are the reviewers, `edridudi` and `adamcazes`.
- **Secrets:** none with federation. Otherwise `CWS_SERVICE_ACCOUNT_JSON`, or all of `CWS_CLIENT_ID`, `CWS_CLIENT_SECRET` and `CWS_REFRESH_TOKEN` (see [Alternatives](#alternatives)).

The e2e repository is private, and a workflow's own token can read only this repository. Add one **repository** secret (Settings → Secrets and variables → Actions), `E2E_HARNESS_TOKEN`: a fine-grained personal access token whose repository access is only `Gero-Labs/gerowallet-e2e-tests`, with **Contents: Read-only** and nothing else. The organization may have to approve it. Fine-grained tokens expire, so note the date: when it passes, the e2e jobs fail at "Checkout the e2e harness" until the secret holds a new one. The checkout does not keep the token, so the harness code never sees it.

### Artifact retention

The workflows ask GitHub to keep their artifacts for 90 days, but GitHub never keeps one longer than the repository's retention setting (Settings → Actions → General → "Artifact and log retention"). On 2026-10-26 that setting was 2 days, so a run's package expired 2 days after the run started. The upload job must be approved within that time. Raise the setting if you need longer. Each artifact's expiry date is shown on its run's page.

### Release channel

The channel is fixed when the package is built. `ci-cd.yml` builds for the listing that its `MANIFEST_KEY`, `CHROME_EXTENSION_ID` and `VITE_IS_BETA` repository settings describe, and records that channel. A beta package therefore needs those settings pointed at the beta listing before the release run. The store job refuses a package built for another channel, or for an ID other than its environment's `CWS_ITEM_ID`.

## 3. Running it

| Input | Meaning |
|---|---|
| `version` | The tagged version, for example `2.8.0` |
| `channel` | `production` or `beta`. This picks the environment, and so the listing and credentials |
| `submission` | `publish` (default): goes live as soon as approved. `staged`: submit for review, then publish by hand once approved. `upload-only`: replace the draft, submit nothing |
| `deploy_percentage` | Optional, 1 to 100. Rolls out to that share of users. The store accepts it only for items above 10,000 weekly users. Empty means everyone |
| `dry_run` | `true` (default) builds, tests and e2e-tests the package, then stops. `false` also tags and uploads it after approval |

On a listing opted in to [Verified CRX uploads](#4-verified-crx-uploads), `submission` and `deploy_percentage` are not used: the key holder chooses them in the Developer Dashboard when submitting the signed CRX.

### The e2e gate

The `e2e` job runs the same harness commands and settings as the e2e repository's own `post-v27-e2e.yml`. Only the wallet under test differs: it is the release ZIP, extracted after its SHA-256 check, not a fresh test build. The suites therefore test the exact bytes the store will receive, with the production extension key and configuration.

The harness is always the e2e repository's `development` branch; `e2e-run.json` records the exact commit. There is deliberately no input to pick another ref. This workflow runs with the default branch's cache scope, so running unreviewed harness code there could poison caches that other workflows restore. For the same reason the job checks out no wallet source. The tested commit and the ZIP's SHA-256 are written into each suite's `qualification.json`, and the gate refuses a report for anything else.

The gate does not block on:

- **Skips:** each one carries a reason and a category (device needed, live chain needed, coverage gap and so on) in the job summary. Review them before you approve.
- **The live suites:** the funded-wallet, real-transaction ones (`@transaction`, `@live`). They need real testnet funds and are not part of the isolated suites.

Each shard keeps its `qualification.json` and an `e2e-run.json` naming the harness commit, as the artifact `e2e-<channel>-<version>-<suite>-<shard>-<run>`. Screenshots, videos and traces are never kept: this repository is public, and they can show the disposable recovery phrases the tests create. Inside `qualification.json`, `harnessSha` holds the wallet repository's commit; the harness commit is in `e2e-run.json`.

### The upgrade rehearsal

Users update in place: Chrome installs the new version over the old one and keeps the profile. The `upgrade-rehearsal` job proves that on one disposable profile, never uninstalling, with the e2e repository's `tests/release/upgrade-recovery.spec.ts` (`npm run test:release`):

1. **The release users have now**, named by `OLD_RELEASE_VERSION`, `OLD_RELEASE_SHA` and `OLD_RELEASE_NODE` at the top of the workflow (today 2.8.4). Its own UI creates a Midnight wallet (once with a password, once with a PassKey on a virtual authenticator) and two Cardano wallets from a public test vector.
2. **This release**, the extracted ZIP the e2e suites tested, with the gpw2 secret migration switched on.
3. **The forward recovery package**: this commit rebuilt at the next version (`chrome-web-store.mjs recovery-version`, 2.8.5 → 2.8.6), with the migration switched off. It is what would replace this release in place if it had to be pulled, since Chrome never installs a lower version. It must still read every secret the release wrote.

After each update and again after a browser restart, the rehearsal checks the wallet records, the address, the recovery phrase, the signing key of a public probe message and the backup reminder. It is offline: every request is answered locally, so no network, funds or credentials are involved. Every package is under `MANIFEST_KEY`'s extension ID; an update keeps a profile only under the same ID.

`upgrade-fixtures` makes packages 1 and 3 once `build` has passed, beside the e2e suites. For package 1 it prefers the **store's own bytes**: when `OLD_RELEASE_ZIP_SHA256` is set, it downloads `Gero-v<version>.zip` from release `v<version>` and refuses it unless it has that SHA-256. Otherwise it rebuilds the old release from its commit with today's repository settings. That is close to what users have but not the same bytes, so the run warns and the kept evidence says `rebuilt`. A release made by this workflow already has it: the run attaches the ZIP it uploads to the store as `Gero-v<version>.zip`, so pin the SHA-256 the release shows (2.8.2 was pinned this way). For a release uploaded by hand: download the published package from the Chrome Web Store developer dashboard (Package → the published version), attach it to the GitHub release as `Gero-v<version>.zip`, and put `sha256sum` of it in `OLD_RELEASE_ZIP_SHA256` (2.8.4 is pinned to the ZIP that was uploaded by hand and then attached to its release). A store package built without `MANIFEST_KEY` (2.7.2 was) has no `key` in its manifest; the job adds the store key to that one file, since an unpacked package without it loads under another ID, and the evidence says so.

The gate (`chrome-web-store.mjs upgrade-gate`) needs:
- both security methods to pass, with nothing skipped or retried;
- the old release from `OLD_RELEASE_SHA` (the record kept beside the old package), this release from this commit, and the recovery from this commit at the next version;
- all three under `CHROME_EXTENSION_ID`.

It runs after a failed rehearsal too, and writes the evidence the run keeps as `upgrade-rehearsal-<channel>-<version>-<run>`: each test's outcome and stages, the gate's problems, and how the old package was made. The Playwright traces are never kept (they show the test vector's phrase). The two packages are kept for 30 days as `upgrade-old-<run>` and `upgrade-recovery-<run>`. The recovery package is a rehearsal package: to actually ship a recovery, release that version through this workflow like any other.

When a newer version reaches users, move the four `OLD_RELEASE_*` values together, and the harness spec's expected old version with them (it names it in `upgrade-recovery.spec.ts`, and receives `RELEASE_OLD_VERSION`). The spec lists the old releases it knows in `OLD_RELEASES`, each with what that release leaves behind (2.7.2 marked a new Midnight wallet backed up, 2.8.1, 2.8.2 and 2.8.4 do not): add the new one there before a release run uses it, since the harness is taken from its `development` branch.

### The independent rebuild

The `rebuild` job runs the public recipe ([REPRODUCIBLE_BUILD.md](../../REPRODUCIBLE_BUILD.md), `scripts/reproduce-release.mjs`) on the verified candidate ZIP, and the upload needs it. It gets no variable or secret: it reads the commit and the inputs from the package's `build-inputs.json`, the manifest key from `manifest.json` and the MoonPay key from the code by its SHA-256, exports the commit with `git archive`, builds it in the Node image pinned by digest (Debian, `npm ci --ignore-scripts`) and packs the deterministic ZIP. It must give the candidate's SHA-256; otherwise it lists the files that differ in its summary and the release stops.

`Reproducible build` (`reproducible-build.yml`) runs the same pair, a release-style build and the recipe, with placeholder values on pull requests that touch the build and weekly on `development`, so a change that breaks it is found before a release.

To move Node, update `BUILD_IMAGE` in `scripts/reproduce-release.mjs` (a `node:<version>-bookworm-slim` image by its digest) together with `node-version` in `ci-cd.yml`; `reproduce-release.spec.mjs` fails if they differ.

Each run writes a summary. The upload job keeps the store's answer as the artifact `chrome-web-store-<channel>-<version>-<run>`. That answer holds states and versions only, never a token or credential.

## 4. Verified CRX uploads

A publisher can opt a listing in to **Verified CRX uploads** ([announcement](https://developer.chrome.com/blog/verified-uploads-cws), [docs](https://developer.chrome.com/docs/webstore/update)). After that the store takes only a CRX signed with the publisher's own RSA key and refuses any other upload. It checks that signature, then repackages the package with the listing's own key before publication, so the extension ID does not change.

Decided 6 Dec 2026 (GV-157, #1958): opt in, and keep the signing key off GitHub. A stolen dashboard login, a stolen API token or a compromised CI then cannot ship an update alone: each also needs the key. A key stored in CI beside the store credentials would not protect against a compromised CI.

### Status

| | |
|---|---|
| Beta listing | Not opted in yet |
| Production listing | Not opted in yet |
| Key holder | Named at opt-in |
| Backup holder | Named at opt-in |
| Public key fingerprint (SHA-256 of the DER public key) | Recorded at opt-in |
| CRX key ID of the signing key | Recorded at opt-in |
| Signer commit (full SHA of the `development` commit the signing scripts run from) | Recorded at opt-in |

Change this table in the same pull request as any change of key, holder or signer commit. The fingerprint, the key ID and the commit are public values. Both holders also keep their own copy of the fingerprint and the signer commit, outside this repository, and check this table against it before using either: a change they did not make here is a reason to stop.

### Who holds the key

- One **key holder** signs every release, on their own Windows machine. They are a production release owner: in `CWS_RELEASERS` and a required reviewer of `chrome-web-store-production`.
- One **backup holder**, the other release owner, keeps the sealed offline backup and uses it only when the key holder cannot sign.
- The key exists only on the key holder's encrypted drive or removable medium, and in the offline backups. Never in this repository, a CI secret, a cloud drive, a chat or a Google account (Google's docs warn against the last).
- The key file is encrypted with a passphrase of at least 16 characters, for example five random words (`keygen` does this). The passphrase lives in the team password manager, never on the same medium as a key file.

The key does not stop a key holder whose machine and dashboard login are both compromised. That is why `sign` signs only a ZIP whose SHA-256 is the published one and whose build provenance names this workflow on `development`. The signing key is not the extension's identity: a CRX signed with it carries the signing key's own CRX ID, not the extension ID, and the store repackages it with the listing's key.

### The signing script

[`scripts/sign-release-crx.mjs`](../../scripts/sign-release-crx.mjs) runs on the key holder's machine. It needs Git, Node 24 and the GitHub CLI (`gh`), signed in with an account that can read the draft release. It loads only Node's built-ins and its two sibling scripts (`release-zip.mjs`, `compare-release.mjs`), so no `npm install` is needed and no dependency code runs beside the key. It refuses an option it does not know, so a misspelt option never skips a check.

- `keygen` makes an RSA key, 3072 bits by default (`--bits`, at least 2048), as encrypted PKCS#8 PEM: PBKDF2-HMAC-SHA256 with 1,000,000 iterations and AES-256-CBC, so a copied file is expensive to attack. `--out` must end in `.pem`; the public key is written beside it as `<name>.pub.pem`. It never writes inside a git work tree (links resolved) or over an existing file.
- `sign` needs `--version`, `--key-fingerprint` and `--gh`, the absolute path of the installed GitHub CLI (never one inside a git repository; it prints the path it runs). It checks the ZIP's SHA-256 against the published one and its extension ID and version, and runs `gh attestation verify` as in [Release integrity](#release-integrity) on a private copy of exactly the bytes it signs. It takes only a key file that is one `ENCRYPTED PRIVATE KEY` block and nothing else, encrypted as `keygen` encrypts one (PBKDF2-HMAC-SHA256 with at least 1,000,000 iterations, AES-256-CBC), checked before it asks for the passphrase and then decrypted from exactly the bytes it checked, then only a passphrase of at least 16 characters, and only the key with the recorded fingerprint. It then wraps those bytes in a CRX3 signed by the key: nothing is unpacked or re-zipped. It writes only a new `.crx` file, never over an existing file, the ZIP or a key. Finally it reads the CRX back and runs the checks of `check`; if they fail, it deletes the CRX it wrote.
- `check` needs `--key-fingerprint`. It checks a CRX against the ZIP: the signature by its own key, that key's fingerprint, the archive inside (the ZIP byte for byte) and `compare-release.mjs`'s file comparison.
- `fingerprint` prints the fingerprint and CRX key ID of a public or private key file. `public-key` prints only the public key (PEM), whatever the file is called.
- A private key file is never read from inside a git work tree.

### The signer commit

The key holder runs the signing scripts from one reviewed commit, the **signer commit** under [Status](#status), never from whatever `development` holds that day. A change to `sign-release-crx.mjs`, `release-zip.mjs` or `compare-release.mjs` could otherwise send the key away or sign other bytes, the moment one commit reached `development`. To move the signer commit (when one of those scripts changes), the key holder reads the diff of the three scripts between the two commits, line by line, before recording the new one:

```powershell
$env:GERO_NEW_SIGNER_COMMIT = "<the development commit to sign from next>"
```

```powershell
Set-Location $env:GERO_REPO; git fetch origin; git diff $env:GERO_SIGNER_COMMIT $env:GERO_NEW_SIGNER_COMMIT -- scripts/sign-release-crx.mjs scripts/release-zip.mjs scripts/compare-release.mjs
```

Then they record it under [Status](#status) in a pull request and in their own copy.

The CRX has the layout Chrome's own packer writes. Re-signing the archive of a CRX made by `chrome --pack-extension` with the same key gives that CRX byte for byte (checked on 7 Dec 2026 with a throwaway key).

The commands below are for Windows PowerShell 5.1, one step per block. A value in angle brackets is a placeholder: replace it, on its own line. A passphrase is typed when asked, and nothing is shown while you type it.

### Once: make the key and opt in

Opt the **beta** listing in first, and ship one beta through the signed path before production. That first signed release answers the open questions below without a production release at stake. Both listings can then use the same key.

1. Choose the first signer commit: a `development` commit whose three signing scripts the key holder has read in full. Use a clean checkout of this repository, used for nothing else, at that commit, and check it (step 3 of [Each release](#each-release) does the same every time):

   ```powershell
   $env:GERO_REPO = "<folder of a clean checkout of Gero-Labs/gerowallet>"
   ```

   ```powershell
   $env:GERO_SIGNER_COMMIT = "<the full 40-character SHA of that commit>"
   ```

   ```powershell
   Set-Location $env:GERO_REPO; git fetch origin; git checkout --detach $env:GERO_SIGNER_COMMIT
   ```

   ```powershell
   git merge-base --is-ancestor $env:GERO_SIGNER_COMMIT origin/development; $onDevelopment = $LASTEXITCODE; $head = git rev-parse HEAD; $headExit = $LASTEXITCODE; $changes = git status --porcelain; $statusExit = $LASTEXITCODE; if ($onDevelopment -ne 0) { "STOP: git did not confirm that the signer commit is on development" } elseif ($headExit -ne 0 -or $head -ne $env:GERO_SIGNER_COMMIT) { "STOP: git did not confirm that this checkout is at the signer commit" } elseif ($statusExit -ne 0) { "STOP: git status failed, so the checkout may be damaged" } elseif ($changes) { "STOP: the checkout has changes or extra files" } else { "OK: clean checkout at the signer commit" }
   ```

2. Rehearse with a throwaway key, then delete it:

   ```powershell
   node scripts\sign-release-crx.mjs keygen --out "$env:TEMP\gero-crx-throwaway\throwaway.pem" --bits 2048
   ```

   ```powershell
   node scripts\sign-release-crx.mjs fingerprint "$env:TEMP\gero-crx-throwaway\throwaway.pub.pem"
   ```

   ```powershell
   Remove-Item -Recurse "$env:TEMP\gero-crx-throwaway"
   ```

3. Make the real key on the encrypted drive or removable medium that will hold it, as a `.pem` file. `keygen` asks for the passphrase twice (at least 16 characters), then prints the fingerprint and the CRX key ID:

   ```powershell
   $env:GERO_CRX_KEY = "<path of the key file on that drive, for example E:\gero-crx-signing\gero-crx-signing.pem>"
   ```

   ```powershell
   node scripts\sign-release-crx.mjs keygen --out $env:GERO_CRX_KEY
   ```

4. Back it up offline: copy the key file to a second medium for the backup holder, and store the passphrase in the team password manager. Check the copy. It must print the same fingerprint, and asking for the passphrase proves that the passphrase works too:

   ```powershell
   $env:GERO_CRX_KEY_BACKUP = "<path of the key file on the backup medium>"
   ```

   ```powershell
   node scripts\sign-release-crx.mjs fingerprint $env:GERO_CRX_KEY_BACKUP
   ```

5. Opt in: in the Developer Dashboard, open the listing, then **Package** → **Verified CRX Uploads** → **Opt in**, and paste the public key when asked. This copies only the public key to the clipboard (it asks for the passphrase):

   ```powershell
   node scripts\sign-release-crx.mjs public-key $env:GERO_CRX_KEY | Set-Clipboard
   ```

   Google's docs require an RSA key and show 2048 bits. If the dashboard refuses the 3072-bit key, make a new key with `--bits 2048` and opt in with that one: until you opt in, nothing depends on the first key.

6. Straight away, a repository administrator sets the variable `CWS_VERIFIED_UPLOADS` to `true` in that listing's environment (`chrome-web-store-beta` or `chrome-web-store-production`). The upload job then checks the store without uploading:

   ```powershell
   gh variable set CWS_VERIFIED_UPLOADS --env chrome-web-store-beta --body true --repo Gero-Labs/gerowallet
   ```

7. Record the fingerprint, the CRX key ID, the signer commit, both holders and the opt-in date under [Status](#status), in a pull request, and in each holder's own copy. While on the Package tab, also note whether it offers to change the key or to opt out (see below).

### Each release

1. Run the release as in [How a version reaches users](#1-how-a-version-reaches-users), with `dry_run=false`, and approve the upload job. On an opted-in listing, the job tags the commit, attests the ZIP and checks the store (the same checks as an upload, through a status read only). It then publishes `Gero-v<version>.zip` and its SHA-256 on the draft release `v<version>`, and its summary says the package is ready for its signed upload. Keep the run summary open: its "Release integrity" table has the SHA-256.
2. On the key holder's machine, set this release's values:

   ```powershell
   $env:GERO_VERSION = "<version, for example 2.9.0>"
   ```

   ```powershell
   $env:GERO_ZIP_SHA256 = "<SHA-256 of Gero-v<version>.zip from the run summary>"
   ```

   ```powershell
   $env:GERO_EXTENSION_ID = "<the listing's extension ID: bgpipimickeadkjlklgciifhnalhdjhe for production, the beta environment's CWS_ITEM_ID for beta>"
   ```

   ```powershell
   $env:GERO_CRX_KEY_FINGERPRINT = "<public key fingerprint from Status>"
   ```

   ```powershell
   $env:GERO_CRX_KEY_ID = "<CRX key ID of the signing key from Status>"
   ```

   ```powershell
   $env:GERO_SIGNER_COMMIT = "<signer commit from Status, checked against your own copy>"
   ```

   ```powershell
   $env:GERO_RELEASE_DIR = "$env:TEMP\gero-release-$env:GERO_VERSION"
   ```

   `$env:GERO_REPO` and `$env:GERO_CRX_KEY` are set as in the one-time steps.

3. Check out the signer commit, and check the checkout. Sign only after `OK`:

   ```powershell
   Set-Location $env:GERO_REPO; git fetch origin; git checkout --detach $env:GERO_SIGNER_COMMIT
   ```

   ```powershell
   git merge-base --is-ancestor $env:GERO_SIGNER_COMMIT origin/development; $onDevelopment = $LASTEXITCODE; $head = git rev-parse HEAD; $headExit = $LASTEXITCODE; $changes = git status --porcelain; $statusExit = $LASTEXITCODE; if ($onDevelopment -ne 0) { "STOP: git did not confirm that the signer commit is on development" } elseif ($headExit -ne 0 -or $head -ne $env:GERO_SIGNER_COMMIT) { "STOP: git did not confirm that this checkout is at the signer commit" } elseif ($statusExit -ne 0) { "STOP: git status failed, so the checkout may be damaged" } elseif ($changes) { "STOP: the checkout has changes or extra files" } else { "OK: clean checkout at the signer commit" }
   ```

4. Find the installed GitHub CLI. `sign` runs it only by this absolute path and refuses one inside any git repository: started by its bare name from the checkout, Node on Windows would run a `gh.exe` placed in the checkout instead. PowerShell never runs a program from the current folder by its bare name, so this finds the installed one. It must print the GitHub CLI's install folder (by default `C:\Program Files\GitHub CLI\gh.exe`):

   ```powershell
   $env:GERO_GH = (Get-Command gh -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source; $env:GERO_GH
   ```

5. Download the ZIP from the draft release:

   ```powershell
   & $env:GERO_GH release download "v$env:GERO_VERSION" --repo Gero-Labs/gerowallet --pattern "Gero-v$env:GERO_VERSION.zip" --dir $env:GERO_RELEASE_DIR
   ```

6. Sign it. `sign` asks for the key's passphrase and writes `Gero-v<version>.crx` beside the ZIP (it refuses if that file already exists). It prints the GitHub CLI it runs. If any check fails it signs nothing: do not work around a failed check, find out why first.

   ```powershell
   node scripts\sign-release-crx.mjs sign "$env:GERO_RELEASE_DIR\Gero-v$env:GERO_VERSION.zip" --sha256 $env:GERO_ZIP_SHA256 --expected-id $env:GERO_EXTENSION_ID --version $env:GERO_VERSION --key $env:GERO_CRX_KEY --key-fingerprint $env:GERO_CRX_KEY_FINGERPRINT --gh $env:GERO_GH
   ```

7. Compare the CRX with the ZIP using the repository's comparison. It must exit with 0 and print `identical`. Here `--expected-id` is the signing key's CRX key ID, because the upload is signed with that key and not the extension's:

   ```powershell
   node scripts\compare-release.mjs "$env:GERO_RELEASE_DIR\Gero-v$env:GERO_VERSION.zip" "$env:GERO_RELEASE_DIR\Gero-v$env:GERO_VERSION.crx" --expected-id $env:GERO_CRX_KEY_ID
   ```

8. Upload it: in the Developer Dashboard, open the listing, then **Package** → **Upload new package**, and choose `Gero-v<version>.crx`. Then **Submit for review**. To publish as soon as Google approves (as `submission=publish`, #1801), leave deferred publishing unticked. To publish by hand later (as `staged`), tick it; an approved item then has 30 days to be published. A rollout percentage is set in the dashboard too. Upload nothing but the CRX that `sign` wrote.
9. Once the version is live, compare the CRX the store serves with the ZIP, as [REPRODUCIBLE_BUILD.md](../../REPRODUCIBLE_BUILD.md) does. It must print `identical (apart from the store's _metadata/ and manifest update_url)`. A `manifest.json` difference that names an older version means the update server does not serve the new version yet: try again later.

   ```powershell
   $ProgressPreference = 'SilentlyContinue'; Invoke-WebRequest -UseBasicParsing -Uri "https://clients2.google.com/service/update2/crx?response=redirect&prodversion=142.0&acceptformat=crx3&x=id%3D$env:GERO_EXTENSION_ID%26uc" -OutFile "$env:GERO_RELEASE_DIR\store.crx"
   ```

   ```powershell
   node scripts\compare-release.mjs "$env:GERO_RELEASE_DIR\Gero-v$env:GERO_VERSION.zip" "$env:GERO_RELEASE_DIR\store.crx" --expected-id $env:GERO_EXTENSION_ID
   ```

10. Publish the GitHub release `v<version>`, as in step 5 of [How a version reaches users](#1-how-a-version-reaches-users).

### A lost key, or one someone else may have

- **Lost** (every copy, or the passphrase): nothing can be uploaded until the store replaces the key. Google's docs say to contact Chrome Web Store support, and that replacement "can take up to one week". Urgent fixes wait too, which is why the offline backup exists. Make a new key with `keygen`, ask support to replace the public key with it, and record the new fingerprint under [Status](#status).
- **Possibly copied** (a lost laptop, a file sent by mistake): the key alone ships nothing, since it also needs a dashboard login or the API credentials. Replace it the same way at once, and review who has dashboard access and the store API credentials. Google's docs describe no separate path for a compromised key.
- Whether a publisher can change the key or opt out without support is not documented. Check the Package tab at opt-in and write the answer here.

### A new key holder

- **Between the two release owners**, with nobody leaving: the backup holder can take over. The new holder checks the fingerprint of their copy with `fingerprint`, the previous holder deletes their working copy, and [Status](#status) is updated.
- **When the holder leaves the team**, or a copy cannot be accounted for, treat the key as possibly copied and replace it through support, as above. Do it between releases, since it can take up to a week.

### Settled by the first signed release

Public sources answer the questions below only in part. Write each answer here after the first signed release (beta first):

| Question | What public sources say |
|---|---|
| Must the first signed CRX be uploaded through the dashboard? | The docs do not say. A community answer in [this thread](https://groups.google.com/a/chromium.org/g/chromium-extensions/c/SybCdMk2LIE), not from Google, says so. This runbook uploads through the dashboard every time, so it does not depend on the answer. |
| Does an API upload need a `.crx` file name? | Yes: [Update your item](https://developer.chrome.com/docs/webstore/update) sends `X-Goog-Upload-File-Name: <name>.crx` with `X-Goog-Upload-Protocol: raw`, and a Google reply in the thread above says the API picks the file type by its name. It matters only if uploads move to the API (below). |
| Is the ZIP refused afterwards? | The docs say every update must then be a CRX signed with the key. The thread reports `PKG_MUST_UPDATE_AS_CRX` from the API. Hence `CWS_VERIFIED_UPLOADS` (step 6 of the one-time steps). |
| Does publishing on approval (#1801) still work? | Nothing in the docs says publishing changes with CRX uploads. Check that the dashboard's submit dialog still offers to publish on approval after a CRX upload. |
| Does the store change anything else? | The store repackages the upload with the listing's key. Check that `_metadata/` and the `update_url` line remain the only differences (step 9 of [Each release](#each-release)). |
| Is a 3072-bit key accepted? | The docs require RSA and show 2048 bits. See step 5 above. |
| Changing the key, opting out | Lost key: support, up to one week (docs). Changing the key otherwise, opting out and compromise are not documented. |

### Uploading through the API instead

The store API could take the signed CRX from the key holder's machine, but that would put store credentials on the same machine as the key. The dashboard upload asks nothing the workflow has not already checked. So it is not built: the dashboard is the only path for an opted-in listing.

## 5. When something goes wrong

| Message or situation | What to do |
|---|---|
| The **Chrome Extension CI/CD** job fails | It is the same build as a standalone `ci-cd.yml` run. Fix the cause on the branch, then run the release again. |
| `v<version> already marks <commit>` | That version was already released from another commit. Bump the version and release again. |
| `The E2E_HARNESS_TOKEN secret is not set`, or `repository 'https://github.com/Gero-Labs/gerowallet-e2e-tests/' not found` | The harness token is missing, expired or lacks read access to that repository (see [GitHub](#github) setup). Replace the secret, then run again. |
| An e2e shard fails | Open that shard's job summary and log. A wallet bug means fixing it and releasing a new version. A harness problem means fixing it on the e2e repository's `development` branch, then rerunning. Don't release around a red gate. |
| The upgrade rehearsal fails | Open its job log and the `upgrade-rehearsal-…` summary: it names the stage (the old release, this version or the recovery) and the check. A failure after the update is a migration bug in this release: fix it and release a new version. A failure in the old release's stage is the harness (its selectors drive the old UI): fix it on the e2e repository's `development` branch. |
| `passed only on retry` | The legacy suite retries a failed test once on CI. A flaky release test still needs a look. Rerun the workflow; if the same test keeps flaking, fix the test or the wallet first. |
| The package can no longer be downloaded | It expired before the upload was approved (see [Artifact retention](#artifact-retention)). Nothing was tagged or uploaded, so run the release again; it builds a fresh package. |
| `Another version is already in review` / `waiting to be published` | Publish or cancel that submission in the Developer Dashboard, then run again. The workflow never cancels a submission itself. |
| `The store already serves X; Y must be higher` | Bump the version and release again. |
| The upload failed | The commit is already tagged. The tag stays on that commit, so once the cause is fixed in the store or its settings, run the release again on the same commit. |
| "Attest the package's build provenance" fails | Nothing was uploaded, and the commit is tagged. A `not allowed` message means the repository's allowed actions do not include `actions/attest` (allow it, pinned by SHA as the workflow does); otherwise it is usually GitHub's side (Sigstore or the attestations API). Run the release again on the same commit. |
| "Publish the package and its SHA-256 on the GitHub release" fails | The store already has the package; don't run the workflow again. With `not this package`, someone attached another file under that name: find out why before anything else. Otherwise attach `Gero-v<version>.zip` (from the run's `gero-extension-<commit>` artifact, `release-evidence/`) and a `.sha256` file with the SHA-256 from the run summary to release `v<version>` by hand. |
| The upload succeeded but the submission failed | The listing's draft now holds the new package, and the commit is tagged; its provenance is attested, but "Publish the package and its SHA-256 on the GitHub release" did not run. Submit that draft from the Developer Dashboard; don't run the workflow again. Then attach `Gero-v<version>.zip` and its `.sha256` to release `v<version>` by hand, as in the row above. |
| `The store put X in review, not Y` | The store submitted the draft it held before this upload was read, so Y is **not** in review (the 2.8.2 run of 8 Dec 2026 reported success this way, before the run checked for it: the store had refused the package, and 2.8.1 went to review). The commit is tagged, and the run's `chrome-web-store-…` artifact keeps the store's answers from before and after. Cancel that review in the Developer Dashboard first. Then look at the listing's draft: if it shows Y, submit it from the dashboard; if it still shows X, upload `Gero-v<version>.zip` there by hand (from the run's `gero-extension-<commit>` artifact, `release-evidence/`; check its SHA-256 against the run summary) and submit it. Either way attach the ZIP and its `.sha256` to release `v<version>` by hand, as the row for a failed "Publish the package and its SHA-256 on the GitHub release" says. Don't run the workflow again while a review is open. |
| `The store shows no submission of Y` | Publish was accepted, but within a minute the store listed no revision of Y in review or published. Nothing is known about the submission: open the Developer Dashboard and act on what it shows: a review of another version as in the row above, a draft of Y with no review as in "The upload succeeded but the submission failed". |
| `The store lists Y as REJECTED` / `as CANCELLED` | The store lists a revision of Y, but not as a submission: it rejected Y, or Y's review was cancelled. That entry can be left from an earlier try of the same version, with the new submission not shown within a minute. Open the Developer Dashboard. If Y is in review there after all, the store is fine: attach the ZIP and its `.sha256` to release `v<version>` by hand, as the row for a failed "Publish the package and its SHA-256 on the GitHub release" says. A cancelled Y whose draft shows Y can be submitted from the dashboard. A rejected Y needs what the store named fixed first, and a changed package is a new version. |
| `The store reported the upload as FAILED after it had looked finished` | Only for an `upload-only` release. The upload's result had stood unchanged for two minutes and was taken for this upload's; then the store reported the upload as failed, so the earlier result was the one from before it. Nothing was submitted, and the listing's draft is what it was. The Developer Dashboard's Items list shows the store's reason. Fix it, then release again: on the same commit if the cause was in the store or its settings, as a new version if the package has to change. |
| "Get a store access token" fails with `Permission 'iam.serviceAccounts.getAccessToken' denied`, "permission denied on resource (or it may not exist)" or `unauthorized_client` | Google refused this job. Check that `CWS_WIF_PROVIDER` is the exact provider path (project number, pool `github`, provider `gerowallet`), that the provider's attribute condition names this repository and `chrome-web-store-production`, that the run used that environment, and that the service account has the `roles/iam.workloadIdentityUser` binding for `attribute.repository/Gero-Labs/gerowallet`. The commit is already tagged; once fixed, run the release again on the same commit. |
| `The action google-github-actions/auth … is not allowed` | The repository's or organization's allowed actions (Settings → Actions → General) do not include it. Allow `google-github-actions/auth`. Actions must be pinned to a full commit SHA, as the workflow does. |
| `… is not in this environment's CWS_RELEASERS and may not release` | Someone outside the list started or re-ran the release. Nothing was tagged or uploaded. One of the listed releasers starts it again. To change who may release, an administrator edits `CWS_RELEASERS` and the required reviewers together. |
| `No store credentials` | Neither federation nor a secret is set in this environment. Set `CWS_WIF_PROVIDER` and `CWS_WIF_SERVICE_ACCOUNT` (see [Google](#google)). |
| `invalid_grant` | The refresh token was revoked or expired (see the *Testing* note above). Create a new one, or switch to federation. |
| HTTP 403 from the store API | The service account's email is not on the publisher's API access in the Developer Dashboard, or `CWS_PUBLISHER_ID` or `CWS_ITEM_ID` is wrong. With federation, the token came from Google, so this is the store's side. |
| Google rejects the submission | Fix the cause, bump the version and release again. |
| A published version must be withdrawn | The store cannot go back to an older version. Ship a higher-version forward recovery package (see [RELEASE-READINESS.md](../../spikes/vue3-migration/RELEASE-READINESS.md#forward-recovery-package)). For a staged rollout, keeping its percentage low limits who receives it in the meantime. |
| The independent rebuild is `NOT REPRODUCED` | Something made the package that is not in the commit, or the build stopped being deterministic. Don't release. The job summary lists the differing files; rebuild the same ZIP locally with `node scripts/reproduce-release.mjs` (REPRODUCIBLE_BUILD.md) and compare the two trees. A file that differs between two clean builds of one commit is a new source of nondeterminism to fix in the build; a file that differs only from the release build points at that runner or a build input outside the repository. |
| "Upload and submit" fails with `PKG_MUST_UPDATE_AS_CRX` or "You must update your item with a crx package" | The listing is opted in to [Verified CRX uploads](#4-verified-crx-uploads), but its environment does not have `CWS_VERIFIED_UPLOADS` set to `true`. Set it, then run the release again on the same commit (the tag is kept). |
| `sign` says the ZIP `is not the package the workflow verified`, or `gh attestation verify did not accept the ZIP` | Nothing was signed. Check that `$env:GERO_ZIP_SHA256` is the run summary's value and that the ZIP came from release `v<version>`. If it still fails, stop: the release may hold another file. Find out why before anything else. |
| `sign` says the key is `not the recorded` one | The key file is not the opted-in key, or `$env:GERO_CRX_KEY_FINGERPRINT` is wrong. Compare with [Status](#status) using `fingerprint`. |
| `sign` says the key file is `not encrypted`, `too weak, or not keygen's scheme` or must hold `exactly one ENCRYPTED PRIVATE KEY block and nothing else`, or that the passphrase `needs at least 16 characters` | The key was not made with `keygen` (OpenSSL and Node encrypt with 2048 PBKDF2 iterations by default), its passphrase was changed with another tool, or something else was added to its file. Before opting in, make a new key with `keygen`. A key the store already holds must not stay in a weakly encrypted file: replace it as in [A lost key, or one someone else may have](#a-lost-key-or-one-someone-else-may-have). |
| `sign` says the CRX `failed its final check and was deleted` | The CRX read back from disk was not the one signed, or the ZIP on disk no longer matches it. Upload nothing from that run. Download the ZIP again (step 5) into an empty folder and sign again; if it fails again, stop and find out what is changing files on that machine. |
| `sign` says `--gh` is `inside a git repository`, `must be the absolute path` or `must name gh.exe` | Set `$env:GERO_GH` with step 4 of [Each release](#each-release) and pass it. It must be the installed GitHub CLI; a `gh.exe` in a checkout is never run. If `Get-Command` itself prints a path inside a repository, stop: something put that folder on `PATH`. |
| `sign` says the `.crx` `already exists` | An earlier attempt wrote it. Delete that file (never upload it unchecked), then sign again. |
| The signer commit check prints `STOP` | Do not sign. Find out why the checkout differs, or why the signer commit is not on `development`. If the scripts changed, see [The signer commit](#the-signer-commit). |
| The run summary says `NOT ready for its signed upload` | The store checks passed but release `v<version>` does not hold the ZIP and its SHA-256. Follow the "Publish the package and its SHA-256 on the GitHub release" row above; sign only once the release holds the package. |
| The dashboard refuses the CRX | Check it with `node scripts\sign-release-crx.mjs check <crx> <zip> --key-fingerprint <fingerprint from Status>`. A CRX signed with another key, or a ZIP, is refused by design. |
| The signing key or its passphrase is lost, or may have been copied | See [A lost key, or one someone else may have](#a-lost-key-or-one-someone-else-may-have). |
