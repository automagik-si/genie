---
paths:
  - src/genie-commands/update*.ts
  - src/lib/delivery-evidence-verify*.ts
  - .github/workflows/version.yml
  - .github/workflows/stable-tag.yml
  - .github/workflows/release.yml
  - .github/workflows/release-publish.yml
  - .github/workflows/sign-attest.yml
  - scripts/reconcile-channel-manifests.sh
---

# Release pipeline

## What a merge or a run publishes

- **A merge into `dev`** publishes a dev release once CI is green. `version.yml` makes the version commit, pushes it with its tag as the release App, and calls `release.yml`: build, sign and attest, publish.
- **A stable release is two steps by hand**, both on `dev`: start Stable Tag with the newest dev release (it refuses an older one, which would take work away from the dev channel, a commit whose CI run failed, and a commit that already has a stable number), then run the command it prints. The first only makes a tag. The second reaches everyone: there is no approval step, no guard and no smoke test after it (owner decision). What protects a release is the signing, the signed delivery evidence, and the job that checks every package with the shipped verifier.
- `version.yml` runs from its copy on the default branch, so a change to it works only once it is there.
- **The release App writes the channel files to `dev` after every release.** `ci.yml` skips a push of only those two files, because its run would cancel the one of work merged just before. When they land between a merge and its version commit, `version.yml` merges the two; any other new work makes it leave the release to the CI run of that work.
- **`version.yml` cannot repeat a dev release that failed after its tag was pushed.** A new Version run makes a sibling commit and skips the release. Merge a commit that changes a file into `dev`, and the next run ships that tree under a new number; an empty commit starts no CI and so no release. Re-running failed jobs inside the same attempt is fine; a version that was published is refused.
- **`release.yml` signs only on `dev`, and only what was built from `dev`.** Started by hand it needs an unused version above the current stable, its tag on the commit, that commit in full, and its CI run. Before it signs, it checks that the version is a 6 of today or earlier, that its tag is on that commit, that `dev` holds the commit and, for a dev release, that the commit carries that number. For stable, this very commit has to be out as a dev release and be no other release already, and `dev` may have no work with a lower number that the commit lacks. It does not check the CI run you name. Take the values Stable Tag prints, and finish one stable release before you start the next: the check for a newer stable reads the state from the start of the run. A Genie older than v6.261226.1 does not accept the result and needs two updates, the first to the last version `main` signed.
- To check the board in a release signed from `main`, run `scripts/verify-dsh-genie-board-release.ts` with `CONTROL_REF=refs/heads/main`; its default is `dev`. This note stays out of `plugins/dsh-genie-board/`: any change there, the README too, needs a new board version, and the plugin lane publishes it.
- A merge or a tag does not prove delivery. Check that the channel manifest and its signed descriptor name the version you expect.
- **Only the release App may push to `dev` directly**; the ruleset there has no other exception. Never add GitHub's own Actions token (`GITHUB_TOKEN`) to it: a workflow on any branch can use that one.
- Keep the `release-manifests` environment, open only to a branch that releases: it holds the App's key, which pushes version commits and writes the manifests.

## How `genie update` verifies

- **It verifies a public release with NO GitHub credential**, no `gh` and no `cosign`: `verifyDeliveryEvidenceArtifact` checks the signed descriptor against the embedded Sigstore root before anything is extracted. Missing or altered evidence stops the update.
- **The certificate must carry repository id `1030039430` and owner id `245047546`.** The name may be `automagik-si/genie` or the older `automagik-dev/genie`, and never counts without both ids.
- **The signer is `release-publish.yml` at `refs/heads/main` or `refs/heads/dev`**, under the old name at `main` only. That names the branch the workflow FILE came from, and any branch can call the file, so the certificate's source repository ref (`1.3.6.1.4.1.57264.1.14`) must name the same branch. `assertSourceBranchOfSigner` ties the signed `sourceBranch` to it: a stable built from `dev` needs the signature of `dev`.
- **`gh attestation verify` is an extra check.** `gh` missing, too old, logged out or offline: one line, and the update goes on. `gh` ran and says the file does not verify: stop. The download splits the same way: only when `gh` is unavailable does it fetch the assets over https, from the pinned owner and repository, never from `tarball_base`.
- `isGhUnavailable` matches text, and the words for a missing program depend on the runtime: Node says `spawn gh ENOENT`, Bun (which the binary runs on) says `Executable not found in $PATH`. Test both.
- **The new binary converges through the argument `update --post-delivery-converge`.** Never signal it with only an environment variable: an old binary ignores that and runs a second full update, which has already downgraded a host. The parent keeps the lifecycle lease.
- **Only `genie upgrade` crosses a major version.** It reads `.well-known/genie-7/latest.json` on `dev` and `main` and passes `majorUpgrade: true`, which lets the verifier accept source branch `v7` for a stable 7.x. No other command, setting or environment variable may set that.

## The frozen manifests

- **`.well-known/latest.json` and `.well-known/dev.json` stay on `v6.261108.1` and `v6.261109.9` for ever.** Binaries from before the repository rename read them and cannot verify a newer release; frozen, they answer `Already up to date`. Do not add a second writer, a backfill or a branch for the old name. `scripts/frozen-channel-manifests.test.ts` checks the bytes and every reader and writer.
- **Every reader asks `dev` and `main`, and the newer version wins.** A branch has answered with a valid manifest or with a 404; if one gives no answer, the update stops, because the other may hold an old copy. The v2 files on either branch must be readable for v6 or absent.
- **`main` is an address, not a branch to work on.** Older Genies and old links read its version files and its `install.sh`, and nothing writes there any more. Installed binaries trust what `main` signs and announces for good: if `main` is ever deleted, a ruleset must keep anyone from creating it again.
- Everything else reads and writes `.well-known/v2/`. Readers ask the CDN by name and the API by repository id. When the API does not answer, the CDN copy is used, about five minutes behind at worst; `genie update` says so in one line.
- Never re-serialize a published manifest: the signed descriptors bind its exact bytes (`releaseManifestSha256`).
