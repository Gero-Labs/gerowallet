# Chrome Web Store release runbook

This runbook covers sending a tested release to the Chrome Web Store. One run of the workflow builds the package, tests it and uploads it, and the store only ever receives the exact package that run built and tested.

Workflow: [`chrome-web-store.yml`](../workflows/chrome-web-store.yml) (Actions → "Chrome Web Store release"). Script: [`scripts/chrome-web-store.mjs`](../../scripts/chrome-web-store.mjs). The script uses the Chrome Web Store API **v2**; Google stopped supporting v1.1 on October 15, 2026.

## 1. How a version reaches users

1. Commit the reviewed version to `package.json` and `package-lock.json`.
2. Run **Chrome Web Store release** with that version and `dry_run=true`. Its first job is **Chrome Extension CI/CD** (`ci-cd.yml`), which builds the commit, runs the unit suite and archives the package with its checksums. The run then re-checks that package and runs the e2e suites against it. Nothing is tagged, and nothing is sent to the store.
3. Run it again with `dry_run=false`. Everything in step 2 runs again, on a fresh build. The upload job then waits until an environment reviewer approves it. After approval it tags the commit `v<version>`, and the tag message names the run. Before the upload it attests the ZIP's build provenance; after it, it publishes the ZIP and its SHA-256 on the GitHub release `v<version>` (see [Release integrity](#release-integrity)).
4. Google reviews the submission. With `submission=publish` (the default), it goes live as soon as it is approved. With `staged`, publish it from the Developer Dashboard once it is approved. This holds for both channels. With `publish`, approving the upload job is approving the release itself: the only way to stop it afterwards is to cancel the review in the Developer Dashboard before Google approves it. Choose `staged` when the version must not go live before something else is ready (a backend deploy, a feature flag, an announcement).
5. **Required once the store version is live:** publish the GitHub release `v<version>` the run created as a draft (its notes start with the SHA-256; add the release notes). Until it is published, the ZIP and its SHA-256 are not public, and the release-integrity promise (see [Release integrity](#release-integrity)) is not met. The build provenance attestation is public from the run itself.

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

### The e2e gate

The `e2e` job runs the same harness commands and settings as the e2e repository's own `post-v27-e2e.yml`. Only the wallet under test differs: it is the release ZIP, extracted after its SHA-256 check, not a fresh test build. The suites therefore test the exact bytes the store will receive, with the production extension key and configuration.

The harness is always the e2e repository's `development` branch; `e2e-run.json` records the exact commit. There is deliberately no input to pick another ref. This workflow runs with the default branch's cache scope, so running unreviewed harness code there could poison caches that other workflows restore. For the same reason the job checks out no wallet source. The tested commit and the ZIP's SHA-256 are written into each suite's `qualification.json`, and the gate refuses a report for anything else.

The gate does not block on:

- **Skips:** each one carries a reason and a category (device needed, live chain needed, coverage gap and so on) in the job summary. Review them before you approve.
- **The live suites:** the funded-wallet, real-transaction ones (`@transaction`, `@live`). They need real testnet funds and are not part of the isolated suites.

Each shard keeps its `qualification.json` and an `e2e-run.json` naming the harness commit, as the artifact `e2e-<channel>-<version>-<suite>-<shard>-<run>`. Screenshots, videos and traces are never kept: this repository is public, and they can show the disposable recovery phrases the tests create. Inside `qualification.json`, `harnessSha` holds the wallet repository's commit; the harness commit is in `e2e-run.json`.

### The upgrade rehearsal

Users update in place: Chrome installs the new version over the old one and keeps the profile. The `upgrade-rehearsal` job proves that on one disposable profile, never uninstalling, with the e2e repository's `tests/release/upgrade-recovery.spec.ts` (`npm run test:release`):

1. **The release users have now**, named by `OLD_RELEASE_VERSION`, `OLD_RELEASE_SHA` and `OLD_RELEASE_NODE` at the top of the workflow (today 2.7.2). Its own UI creates a Midnight wallet (once with a password, once with a PassKey on a virtual authenticator) and two Cardano wallets from a public test vector.
2. **This release**, the extracted ZIP the e2e suites tested, with the gpw2 secret migration switched on.
3. **The forward recovery package**: this commit rebuilt at the next version (`chrome-web-store.mjs recovery-version`, 2.8.0 → 2.8.1), with the migration switched off. It is what would replace this release in place if it had to be pulled, since Chrome never installs a lower version. It must still read every secret the release wrote.

After each update and again after a browser restart, the rehearsal checks the wallet records, the address, the recovery phrase, the signing key of a public probe message and the backup reminder. It is offline: every request is answered locally, so no network, funds or credentials are involved. Every package is under `MANIFEST_KEY`'s extension ID; an update keeps a profile only under the same ID.

`upgrade-fixtures` makes packages 1 and 3 once `build` has passed, beside the e2e suites. For package 1 it prefers the **store's own bytes**: when `OLD_RELEASE_ZIP_SHA256` is set, it downloads `Gero-v<version>.zip` from release `v<version>` and refuses it unless it has that SHA-256. Otherwise it rebuilds the old release from its commit with today's repository settings. That is close to what users have but not the same bytes, so the run warns and the kept evidence says `rebuilt`. To retain the store package once: download the published package from the Chrome Web Store developer dashboard (Package → the published version), attach it to the GitHub release as `Gero-v<version>.zip`, and put `sha256sum` of it in `OLD_RELEASE_ZIP_SHA256`. A store package built without `MANIFEST_KEY` (2.7.2 was) has no `key` in its manifest; the job adds the store key to that one file, since an unpacked package without it loads under another ID, and the evidence says so.

The gate (`chrome-web-store.mjs upgrade-gate`) needs:
- both security methods to pass, with nothing skipped or retried;
- the old release from `OLD_RELEASE_SHA` (the record kept beside the old package), this release from this commit, and the recovery from this commit at the next version;
- all three under `CHROME_EXTENSION_ID`.

It runs after a failed rehearsal too, and writes the evidence the run keeps as `upgrade-rehearsal-<channel>-<version>-<run>`: each test's outcome and stages, the gate's problems, and how the old package was made. The Playwright traces are never kept (they show the test vector's phrase). The two packages are kept for 30 days as `upgrade-old-<run>` and `upgrade-recovery-<run>`. The recovery package is a rehearsal package: to actually ship a recovery, release that version through this workflow like any other.

When a newer version reaches users, move the four `OLD_RELEASE_*` values together, and the harness spec's expected old version with them (it names it in `upgrade-recovery.spec.ts`, and receives `RELEASE_OLD_VERSION`).

### The independent rebuild

The `rebuild` job runs the public recipe ([REPRODUCIBLE_BUILD.md](../../REPRODUCIBLE_BUILD.md), `scripts/reproduce-release.mjs`) on the verified candidate ZIP, and the upload needs it. It gets no variable or secret: it reads the commit and the inputs from the package's `build-inputs.json`, the manifest key from `manifest.json` and the MoonPay key from the code by its SHA-256, exports the commit with `git archive`, builds it in the Node image pinned by digest (Debian, `npm ci --ignore-scripts`) and packs the deterministic ZIP. It must give the candidate's SHA-256; otherwise it lists the files that differ in its summary and the release stops.

`Reproducible build` (`reproducible-build.yml`) runs the same pair, a release-style build and the recipe, with placeholder values on pull requests that touch the build and weekly on `development`, so a change that breaks it is found before a release.

To move Node, update `BUILD_IMAGE` in `scripts/reproduce-release.mjs` (a `node:<version>-bookworm-slim` image by its digest) together with `node-version` in `ci-cd.yml`; `reproduce-release.spec.mjs` fails if they differ.

Each run writes a summary. The upload job keeps the store's answer as the artifact `chrome-web-store-<channel>-<version>-<run>`. That answer holds states and versions only, never a token or credential.

## 4. When something goes wrong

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
| The upload succeeded but the submission failed | The listing's draft now holds the new package, and the commit is tagged; its provenance is attested, but "Publish the package and its SHA-256 on the GitHub release" did not run. Submit that draft from the Developer Dashboard; don't run the workflow again. Then attach `Gero-v<version>.zip` and its `.sha256` to release `v<version>` by hand, as in the row below. |
| "Get a store access token" fails with `Permission 'iam.serviceAccounts.getAccessToken' denied`, "permission denied on resource (or it may not exist)" or `unauthorized_client` | Google refused this job. Check that `CWS_WIF_PROVIDER` is the exact provider path (project number, pool `github`, provider `gerowallet`), that the provider's attribute condition names this repository and `chrome-web-store-production`, that the run used that environment, and that the service account has the `roles/iam.workloadIdentityUser` binding for `attribute.repository/Gero-Labs/gerowallet`. The commit is already tagged; once fixed, run the release again on the same commit. |
| `The action google-github-actions/auth … is not allowed` | The repository's or organization's allowed actions (Settings → Actions → General) do not include it. Allow `google-github-actions/auth`. Actions must be pinned to a full commit SHA, as the workflow does. |
| `… is not in this environment's CWS_RELEASERS and may not release` | Someone outside the list started or re-ran the release. Nothing was tagged or uploaded. One of the listed releasers starts it again. To change who may release, an administrator edits `CWS_RELEASERS` and the required reviewers together. |
| `No store credentials` | Neither federation nor a secret is set in this environment. Set `CWS_WIF_PROVIDER` and `CWS_WIF_SERVICE_ACCOUNT` (see [Google](#google)). |
| `invalid_grant` | The refresh token was revoked or expired (see the *Testing* note above). Create a new one, or switch to federation. |
| HTTP 403 from the store API | The service account's email is not on the publisher's API access in the Developer Dashboard, or `CWS_PUBLISHER_ID` or `CWS_ITEM_ID` is wrong. With federation, the token came from Google, so this is the store's side. |
| Google rejects the submission | Fix the cause, bump the version and release again. |
| A published version must be withdrawn | The store cannot go back to an older version. Ship a higher-version forward recovery package (see [RELEASE-READINESS.md](../../spikes/vue3-migration/RELEASE-READINESS.md#forward-recovery-package)). For a staged rollout, keeping its percentage low limits who receives it in the meantime. |
| The independent rebuild is `NOT REPRODUCED` | Something made the package that is not in the commit, or the build stopped being deterministic. Don't release. The job summary lists the differing files; rebuild the same ZIP locally with `node scripts/reproduce-release.mjs` (REPRODUCIBLE_BUILD.md) and compare the two trees. A file that differs between two clean builds of one commit is a new source of nondeterminism to fix in the build; a file that differs only from the release build points at that runner or a build input outside the repository. |
