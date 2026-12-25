---
paths:
  - src/genie-commands/update*.ts
  - src/lib/delivery-evidence-verify*.ts
  - .github/workflows/version.yml
  - .github/workflows/release.yml
  - .github/workflows/release-publish.yml
  - .github/workflows/sign-attest.yml
  - scripts/reconcile-channel-manifests.sh
---

# Release pipeline

## What a merge or a run publishes

- **A merge into `dev`** publishes a dev release once CI is green. `version.yml` makes the version commit, pushes it with its tag, and calls `release.yml`: build, sign and attest, publish.
- **A promotion to `main`** only tags a stable version. Someone then starts Release by hand; there is no approval step, no guard and no smoke test after that (owner decision). What protects a release is the signing, the signed delivery evidence, and the job that checks every package with the shipped verifier.
- `version.yml` runs from its copy on `main`, so a change to it works only after it reaches `main`.
- **A dev release that failed after its tag was pushed cannot be run again.** A new Version run makes a sibling commit and skips the release. Merge any commit into `dev`, and the next run ships the same tree under a new number. Re-running failed jobs inside the same attempt is fine; a version that was published is refused.
- A merge or a tag does not prove delivery. Check that the channel manifest and its signed descriptor name the version you expect.
- Keep the `release-manifests` environment: it holds the key that writes the manifests.

## How `genie update` verifies

- **It verifies a public release with NO GitHub credential**, no `gh` and no `cosign`: `verifyDeliveryEvidenceArtifact` checks the signed descriptor against the embedded Sigstore root before anything is extracted. Missing or altered evidence stops the update.
- **The certificate must carry repository id `1030039430` and owner id `245047546`.** The name may be `automagik-si/genie` or the older `automagik-dev/genie`, and never counts without both ids. The signer is `release-publish.yml@refs/heads/main`.
- **`gh attestation verify` is an extra check.** `gh` missing, too old, logged out or offline: one line, and the update goes on. `gh` ran and says the file does not verify: stop. The download splits the same way: only when `gh` is unavailable does it fetch the assets over https, from the pinned owner and repository, never from `tarball_base`.
- `isGhUnavailable` matches text, and the words for a missing program depend on the runtime: Node says `spawn gh ENOENT`, Bun (which the binary runs on) says `Executable not found in $PATH`. Test both.
- **The new binary converges through the argument `update --post-delivery-converge`.** Never signal it with only an environment variable: an old binary ignores that and runs a second full update, which has already downgraded a host. The parent keeps the lifecycle lease.
- **Only `genie upgrade` crosses a major version.** It reads `.well-known/genie-7/latest.json` on `main` and passes `majorUpgrade: true`, which lets the verifier accept source branch `v7` for a stable 7.x. No other command, setting or environment variable may set that.

## The frozen manifests

- **`.well-known/latest.json` and `.well-known/dev.json` stay on `v6.261108.1` and `v6.261109.9` for ever.** Binaries from before the repository rename read them and cannot verify a newer release; frozen, they answer `Already up to date`. Do not add a second writer, a backfill or a branch for the old name. `scripts/frozen-channel-manifests.test.ts` checks the bytes and every reader and writer.
- Everything else reads and writes `.well-known/v2/`. Readers ask the CDN by name and the API by repository id. When the API does not answer, the CDN copy is used, about five minutes behind at worst; `genie update` says so in one line.
- Never re-serialize a published manifest: the signed descriptors bind its exact bytes (`releaseManifestSha256`).
