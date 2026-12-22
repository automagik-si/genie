# Genie's plugin lanes

genie-dsh and the Genie board are published without a Genie CLI release or an Automagik one.
The shape is Automagik's lane, schemaVersion 1 (automagik-si/automagik
`plugin-lane/README.md`), with `publisher: "genie"`. Each plugin has its own lane, a signed pair
of files that names that plugin and nothing else:

| Plugin | Manifest and signature, under https://raw.githubusercontent.com/automagik-si/genie/lane/ |
|---|---|
| `@automagik/genie-dsh` | `lane.json`, `lane.json.sig` |
| `@automagik/genie-dsh-board` | `board.json`, `board.json.sig` |

`lane.json` is genie-dsh's alone because released Automagik welcomes refuse any other list of
plugins there and install an older pinned version instead.

- The `lane` branch holds those files only, a new commit on every publish, and publishing one
  lane leaves the other's pair as it is. Unlike Automagik's, Genie's lane is not a rolling
  release: this repository's releases are immutable, so a published release takes no new files.
  The signature is what a consumer trusts, wherever the bytes come from.
- Each tarball stays on its own immutable release: `genie-dsh-v<version>` for genie-dsh,
  `genie-dsh-board-v<version>` for the board.
- A `.sig` is ed25519 over the exact bytes of its manifest, detached, base64. `keys.json` here
  lists the public keys, `{ keys: [{ keyId, publicKey }] }`, PEM (SPKI). Both lanes use it.
- A lane's `version` is its plugin's version, and `sequence` is that M.m.p as
  M·10⁸ + m·10⁴ + p. A prerelease is not published.
- A lane never takes a consumer back. Against the published manifest, publishing is refused when
  the version is older, or the same version has other bytes or another DSH range.
- A lane that cannot be read fails its publish. `lane.json` may be missing only when there is no
  `lane` branch at all. The board's pair may also be missing from an existing branch, both files
  together: that is its first publish.
- `base` is genie-dsh's `@automagik/bots-dsh` peer floor: the oldest Bot team release it runs
  on. The board declares no Bot team peer, so its `base` is `0.0.0`, which every app is at or
  past. It is not left out: Automagik's desktop reader refuses a lane whose `base` it cannot
  compare.
- The board's `package.json` version is its own line (0.1.0, bumped by the change that moves
  the board), independent of Genie's release version; the release payload's copy keeps the
  Genie release version `scripts/build-binary.sh` stamps on it. genie-dsh keeps its own versions.

`.github/workflows/plugin-lane.yml` publishes them when a change to either package lands on dev,
and from dev only: `scripts/plugin-lane.ts` packs, writes, signs and verifies. Each plugin is
packed and published on its own, so one that fails does not hold the other back. A released
version's tarball is reused and its lane signed again. For the board that happens only while
`plugins/dsh-genie-board` is unchanged since the release's target commit, so a board change
without a version bump fails instead of being signed silently; genie-dsh has no such check. The
signing key is the `PLUGIN_LANE_KEY` Actions secret and exists only there.
