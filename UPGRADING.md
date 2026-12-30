# Upgrading Genie

Genie ships exactly two surfaces, and nothing else:

1. **The signed binary** — installed and updated by `install.sh` and `genie update`.
2. **The skills, and the saved-workflow catalog beside them** — delivered by the [skills.sh](https://skills.sh) channel. `genie install` and `genie update` run the pinned skills CLI over the tree the signed release put on disk, deliver `.claude/workflows/*.js` into `~/.claude/workflows`, then record what landed in `~/.genie/skills-install.json`. Without the binary, the same skills install with `npx skills add automagik-si/genie` (add `-g` for a machine-wide install; never `--all`, which asks the skills CLI to write a product home for every one of the 77 agents in its registry — 57 of them materialized on the measured dogfood host (2026-08-30, re-confirmed 2026-09-01; only 4 were recorded, leaving 53 unrecorded homes).

There is no Claude marketplace plugin, no Codex plugin, no Orca plugin, no Genie-installed hooks, and no role-agent profiles.

`--integrations auto|codex|claude|all|none` (or `--skip-integrations`) is the consent scope for the skills channel. Any value other than `none` installs to **every** detected agent skill home, because the skills CLI already installs per agent; `none` skips the channel entirely, writes no record, and reports `skills: skipped (consent: none)`. A failed skills install never rolls back the promoted binary — it prints the exact remedy command and sets a non-zero exit code.

Upgrading from a plugin-era release? The one-shot, backup-first retirement `genie update` used to run for that era shipped from `5.260711.6` through the last `5.x` release and **was removed in v6**, three stable releases after its compat window opened. A host that updated through any `5.x` release is already clean and needs nothing. A host coming straight from the plugin era to v6 is not cleaned up by genie at all any more — see [Removing plugin-era leftovers by hand](#removing-plugin-era-leftovers-by-hand). Genie still retires what the **skills** channel itself no longer delivers, backup-first, under `~/.genie/state-backups/skills-retirement-<timestamp>/`.

From inside a trusted initialized repo, run `genie init` to scaffold state and retire proven-owned historical MCP routes. Then run `genie doctor` to confirm the install: it reports one `skills: <agent> <present>/<total> @ <ref>` line per known agent skill home, `not detected` for a home this host does not have, and a warning naming `genie update` when skills are missing or older than the running binary.

## Lifecycle authority

Genie has one lifecycle authority: its own per-repository board — `.genie/genie.db`, reconciled with the tracked
`.genie/roadmap.json`. Orca mode is retired, and `genie setup --orchestration-mode` is gone with it.
A leftover `orchestration.mode` key in `~/.genie/config.json` is harmless — genie ignores it and drops it on the next config write.

### Update, rollback, and uninstall

Run `genie doctor` after installation or update before resuming lifecycle mutations.
`genie update --rollback` changes nothing: automatic rollback is retired, and the command prints the installer line
that installs a release you choose. Run it with the version you want, then run `genie doctor`:

```bash
curl -fsSL https://raw.githubusercontent.com/automagik-si/genie/main/install.sh | GENIE_VERSION=X.Y.Z bash
```

`X.Y.Z` is a release number without the leading `v`, 5.260901.1 or newer and of major 6. It passes the same signature,
provenance and platform checks as the latest one. Nothing is migrated when you go back, and the installer warns about what the
chosen version cannot read or will change:

- below 5.260915.9, it installs skills for every agent it supports, creating their folders and replacing same-named
  skill folders (a later current release removes the folders genie created);
- below 6.261019.1, it replaces skill folders a newer genie had left alone. A later release does not put your copy back:
  find it under `<GENIE_HOME>/state-backups`;
- below 6.261019.2, it ignores `skills.excludeAgents` in `config.json`;
- below 5.260920.1, it cannot open a task database that a newer genie has used;
- below 6.261111.2, `genie update` cannot reach current releases, so run the installer again without `GENIE_VERSION`;
- below 6.261104.3 (Herdr mod) or 5.260919.1 (workflows), installed files stay on disk but `genie uninstall` no longer
  removes them.

A failed update or rollback leaves the prior configuration unchanged.
`genie uninstall` removes only ownership-proven Genie artifacts and registrations.
It keeps a non-empty `~/.genie/worktrees` folder whole, without inspecting it, and names it.
It deletes the rest of `~/.genie`, including `config.json`, the run ledgers under `metrics/` and the task
export (`tasks.jsonl`); `state-backups/` stays. Each repository's `.genie/` folder, with its wishes and task database,
is not touched. A recorded skill, workflow or Herdr mod file that no longer matches is preserved, and `~/.genie` then
stays until you deal with it. Review the command's backup/recovery output before removing any retained files manually.

### Moving to the next major (`genie upgrade`)

`genie update` keeps a host on its own major version. If the channel it reads names a newer major, it says so, installs
nothing and exits 0; no flag or environment variable changes that.

`genie upgrade` is the one way to Genie 7. It takes the current Genie 7 stable release, whatever your update channel is,
and verifies and installs it the way `genie update` does. There is no supported way back to v6, so it asks first and the
default is no. Without a terminal it refuses unless you pass `-y`/`--yes`; `GENIE_UPDATE_YES` does not count. Before
Genie 7 is released it says so and changes nothing.

### An update interrupted before a reboot

If an update or install is interrupted (power loss, a killed process) and the machine then restarts, releases without
this fix refuse every later update. This was reproduced on macOS. They print:

```text
✖ Pending update recovery failed: pending install transaction could not be recovered safely
```

`genie` itself may be missing (`command not found`), and `genie update` cannot get past this. Run the installer, which
recovers with the release it downloads:

```bash
curl -fsSL https://raw.githubusercontent.com/automagik-si/genie/main/install.sh | bash
```

If it still refuses, or installs a release without the fix, move the folder `~/.genie/.install-transaction-<id>` out of
`~/.genie` and run the installer again. Do not delete that folder: it holds what remains of the previous install. With
`GENIE_HOME` set, look there instead of `~/.genie`.

If it says another Genie lifecycle command is active and none is running, the restart left a lock behind. It expires
after 10 minutes. If the message persists, remove `.genie-lifecycle-<id>.lock`, which sits beside `~/.genie`.

On the dev channel, put `GENIE_CHANNEL=dev` before `bash` in the command above, or the installer moves you to stable.

### Repository rename (2026-11)

The repository was renamed from `automagik-dev/genie` to `automagik-si/genie`. GitHub signs each release with a
certificate that names the repository, so releases are now signed under the new name. Every check compared that
name with `automagik-dev/genie`: the release pipeline stopped at its own verification step, and no release was
published under the new name. No published release was changed or withdrawn.

**The fix on the project side.**

- `genie update`, `install.sh` and `scripts/verify-release.sh` accept a release only when its verified signing
  certificate carries GitHub's numeric ids for this repository (`1030039430`) and its owner (`245047546`). A rename
  changes the name on a certificate and neither id, so the name may be either spelling, `automagik-si/genie` or
  `automagik-dev/genie`, with the same workflow file and branch; any other name is refused, and so is a
  certificate without both ids.
- Releases carrying the fix read their channel from `.well-known/v2/latest.json` and `.well-known/v2/dev.json`, and
  new releases are published there only.
- `.well-known/latest.json` and `.well-known/dev.json` are frozen on `v6.261108.1` (stable) and `v6.261109.9` (dev),
  the last releases from before the fix. No release changes them again.

**Who is affected.** Every Genie installed from a release published before the fix: stable up to `6.261108.1`, dev
up to `6.261109.9`. Such a binary reads the two frozen files and accepts only release evidence that names
`automagik-dev/genie`, so it cannot verify a release signed under the new name.

**How a host tells.** `genie --version` prints `6.261108.1` or lower on stable, `6.261109.9` or lower on dev, and
`genie update` reports that the install is up to date while newer releases exist. The output is on stdout and the
exit code is 0:

```text
✔ Already up to date (v6.261108.1, channel stable)
```

An install older than those versions updates to `6.261108.1` (stable) or `6.261109.9` (dev) first, and then reports
the same. An affected host never sees an error from this, and nothing on it is broken; it stays on that version.

**Moving to the releases after the fix.** A host follows the releases published after the fix once it runs a version
that carries the fix.

**What an affected host should do.** Your genie keeps working. To get updates again, install the latest version once from automagik-si/genie.

**Skills installed with `npx skills add automagik-dev/genie`.** They keep updating, because GitHub redirects the old
name. Running `npx skills add automagik-si/genie -g` once replaces a global install, the `-g` form these docs gave, in
place under the new name with no duplicates; for a project install, run the same command without `-g` in that project.

### MCP retirement

The legacy Genie MCP server is retired, and v6 removed the `genie mcp` stub that stood in for it — the verb no longer
parses. Use the standalone `genie task` and `genie board` commands instead. `genie init` removes only marker-owned or
exact Genie-owned historical project registrations and preserves unrelated or unproven user configuration
byte-for-byte. Going back to an older release does not bring the server back: the releases the installer still accepts
have at most the retired stub.

### Orca integration retired

The Orca plugin, its adapter, the one-way card mirror and the `genie orca` command are gone. A script that still calls
`genie orca …` or `genie setup --orchestration-mode` gets an unknown command or unknown option error and exit 1; remove
the call. Release tarballs keep an empty `plugins/genie/` directory only so earlier binaries can still update; nothing
reads it. An Orca install of the plugin keeps running the commit Orca pinned, so uninstall it from Orca yourself.

### `genie mikro` removed

The `genie mikro` commands (`call`, `init`, `fixtures`, `bench`, `coach`) and the copy of the mikro engine in this
repository are gone, with no replacement command. A script that still calls `genie mikro …` gets `unknown command` and
exit 1; remove the call. `genie update` also removes the default agents it had installed under
`~/.genie/templates/mikro/`.

Nothing else on your machine is touched: agents you keep in a repository's `.mikro/` folder, the run logs under
`~/.genie/mikro/` and a separately installed `mikro` stay, and you can delete them when you no longer want them. mikro
itself is retired: its repository, [automagik-si/mikro](https://github.com/automagik-si/mikro), is archived and
read-only, and this repository's newer copy of the engine is in its Git history up to release v6.261223.3.

The `wish` workflow no longer starts a mikro agent. Its own scout and reviewer do that reading now, so `offload` and
`offloadEngine` have no effect, its result has no `scoutMikro` field, and `genie wish report --summary` no longer prints
an offload cost column.

### `genie metrics`, Phoenix and the benchmark scripts removed

`genie metrics` (`enable`, `disable`, `status`, `export`, `prices`, `learn`) is gone, with its Phoenix export and the
`GENIE_METRICS` variable. A script that still calls it gets `unknown command` and exit 1. If you had switched capture
on, it stops; the files it wrote under `~/.genie/metrics/` stay until you delete them or uninstall. The
`observability-review` workflow, which read Phoenix, is no longer delivered, and `genie update` moves the copy it
had installed into `~/.genie/state-backups/`; a copy you edited stays where it is.

One thing has no replacement: the export's clock time for each stage of a card. Costs do not disappear. The Tasks board
still shows each card's tokens and cost from the usage meter, `genie-rs usage --json` still answers per task, and
`genie wish report` still reports the tokens and time of one run.

### Eight skills and six workflows removed

Genie now ships ten skills: `brainstorm`, `council`, `deslop`, `fix`, `genie`, `merge`, `research`, `review`, `verify`
and `wish`.

| Gone | Use instead |
|------|-------------|
| `work` | `wish`: with an approved plan it runs the groups the way `work` did |
| `report` | `fix`: it finds the cause first, and stops there when that is all you asked for |
| `authoring`, `docs`, `genie-hacks`, `refine`, `skill-audit`, `workfly` | nothing; ask your agent directly |

The saved workflows `docs-audit`, `evidence-gate`, `pm-ledger-verify`, `skill-audit-sweep`, `skill-intake` and `workfly`
are no longer delivered either.

`genie update` moves the copies it installed into `~/.genie/state-backups/`; a copy you edited stays where it is. If you
installed the skills by hand with `npx skills add`, delete the eight folders yourself. To keep one for good, copy
its whole folder from the newest `skills-retirement-…` folder in `~/.genie/state-backups/` into your agent's own skills
folder, under a name of your own.

### `genie shortcuts` removed, and `genie setup` asks nothing

`genie shortcuts` wrote key bindings into your own `~/.tmux.conf`, shell file and Termux settings. It is gone, and so are
`genie setup --shortcuts`, `--session` and `--terminal`; the last two already did nothing. Bindings you installed keep
working. To remove them, run `genie shortcuts uninstall` **before** you update, or delete the block marked
`generated by genie-cli` from those files yourself.

`genie setup` now saves the config without a question, so it also works in a script. `--quick`, `--show` and `--reset`
stay. A config file it cannot read is left alone with an error; `genie setup --reset` replaces it.

## Skills

### Where the skills land

`genie install` and `genie update` run the pinned skills.sh CLI over the delivered tree under `~/.genie/skills`,
never over a GitHub ref — the signed tarball's own bytes are the only source genuinely pinned to your binary. The
public `npx skills add automagik-si/genie` command serves the repository's default branch instead, so it can be
ahead of or behind any release.

Retirement runs **before** the install pass, so a home the skills CLI replaces has already been backed up. Removed
skills whose content still matches the previous install record are archived under
`~/.genie/state-backups/skills-retirement-<timestamp>/`, mirroring their path relative to `$HOME`. Modified or
unverified copies remain for manual review; a recorded agent home that no longer exists is reported and kept in the
record. If retirement fails, `genie update` retains the previous record and reports a retry.

#### Restoring from a retirement backup

Restore without asking for the backup's modes (`cp -R`, or `rsync -a --no-perms`). A plain `cp -a` copies the
backup's own directory metadata onto the agent homes that already exist, so a `drwxr-xr-x` `~/.claude` silently
becomes `drwx------`:

```bash
BK=~/.genie/state-backups/skills-retirement-<timestamp>
cp -R "$BK/." "$HOME/"
# or, equivalently:
rsync -a --no-perms "$BK/" "$HOME/"
```

Both forms work with GNU coreutils and with the BSD `cp` macOS ships; GNU's `cp -a --no-preserve=mode` is
equivalent on Linux but is rejected on macOS.

Both forms restore the removed trees and leave the modes of pre-existing directories alone.

Every known agent skill home gets a copy:

| Agent | Skill home |
|-------|------------|
| Claude Code | `~/.claude/skills` |
| Codex (and every other agent reading the shared home) | `~/.agents/skills` |
| Goose | `~/.config/goose/skills` |
| Windsurf | `~/.codeium/windsurf/skills` |

Codex reads the shared `~/.agents/skills` home; the skills CLI creates no `~/.codex/skills`. A skill directory a
different tool already owned is backed up before it is overwritten, and the backup location is reported.

After a zero-exit install, Genie records `~/.genie/skills-install.json` — the release tag, the pinned CLI version,
the skill inventory, every agent directory the install actually wrote (a bounded scan of your home, not a fixed
table), a content digest per directory, and any collisions it backed up. That record is what `genie doctor` reads
for its `skills:` lines and what `genie uninstall` proves against before it deletes anything: a directory whose
digest no longer matches is preserved and reported, never removed.

### Removing plugin-era leftovers by hand

Genie no longer removes these. Through the last `5.x` release `genie update` classified and retired them
automatically; v6 deleted that code, so on a host that never updated inside the window the files below simply stay
where the plugin era left them. None of them is read by v6 — they are inert, not harmful — so removing them is
housekeeping, at your own pace. **Back up anything you are unsure about; genie is no longer taking the backup for
you.** Anything in these paths you created yourself is yours: check before deleting.

| What | Path |
|------|------|
| Claude marketplace registration | `~/.claude/plugins/marketplaces/automagik/` |
| Claude plugin cache | `~/.claude/plugins/cache/automagik/genie/` |
| Codex plugin cache | `~/.codex/plugins/cache/automagik/genie/` |
| Codex role-agent profiles | `~/.codex/agents/genie-*.toml` |
| Codex role-agent inventory | `~/.codex/agents/.genie-role-agents.json` |
| Codex fallback transaction dirs | `~/.codex/agents/.genie-*-retirement/`, `~/.agents/skills/.genie-codex-fallback-retirement/` |
| Codex curated skill lane | `~/.codex/skills/.curated/` |
| Hermes link + marker | `~/.hermes/` genie symlinks, and the genie block in `~/.hermes/config.yaml` |
| pi link + marker | `~/.pi/extensions/` genie symlinks, and the genie block in its config |
| Codex plugin enablement | the `[plugins."genie@automagik"]` table in `~/.codex/config.toml` |
| Claude plugin enablement | the `"genie@automagik"` key under `enabledPlugins` in `~/.claude/settings.json` |
| Stamped workflow sidecar | `~/.claude/workflows/council.js.genie-sync.json` |

Two of these are keys inside files you own, not whole files: remove only the named table/key and leave the rest of
`~/.codex/config.toml` and `~/.claude/settings.json` alone. `genie doctor` does not report any of this — the checks
that observed it left with the code that acted on it.

### Verifying and removing

```bash
genie doctor      # one skills: <agent> <present>/<total> @ <ref> line per known home
genie uninstall   # removes the recorded install, then the binary
```

`genie doctor` never repairs this surface — not even with `--fix`. `genie update` owns every mutation. `genie
uninstall` deletes only the recorded skill directories it can still prove are Genie's, leaves skills you installed
yourself in place, and does not restore a foreign directory a previous install overwrote (the backup it took is
yours to restore).
It applies the same rule to the Herdr mod files the record claims in `mods/genie-herdr` under the Herdr app
home: a matching file is removed, a changed one is preserved and keeps `~/.genie` and the record. Files Herdr
generates there stay, and so does the folder while it holds them.

## MCP retirement

The legacy cross-client MCP server, its write tools, plugin launchers, and Genie-owned registrations are retired.
v6 also removed the `genie mcp` retirement stub itself: the verb no longer parses, so use `genie task` and
`genie board`. Host state is still cleaned up, because that was never about the verb — `genie init` removes only
historical registrations proven to be Genie-owned: in `.mcp.json` a `genie` server whose command is a genie binary
with args exactly `["mcp"]`, plus the marker-owned `.codex/config.toml` route, backing the file up first. Meanwhile
unowned same-name routes and every unrelated config key remain untouched, and `genie doctor` keeps reporting a dead
route it finds.

The UI-owned `genie ui-bridge` went the same way: there is no separate Genie UI any more, and the private stdio transport, tool registry, and change watcher behind the bridge are
deleted along with the verb. `genie task` and `genie board` retain their existing behavior.

## Coming from v4?

v4 is preserved under its tags. The last one with the v4 code is [`v4.260614.2`](https://github.com/automagik-si/genie/tree/v4.260614.2); the `v4.2607…` tags already hold v5. Its final npm release stays published for existing v4 users — nothing you're running today disappears.

v5 was the deliberate cutover to a lightweight body. The v4 harness — a Postgres backend, pane-based process orchestration, executor registries, the telemetry spine, the full-screen console, and the desktop app — is gone. What remains is the part that always did the work: the skills, the documents, and one SQLite file of state.

v6 is where the product and its documentation finally describe the same thing. It discharges the debt a major exists to discharge: the surfaces that had no implementation behind them are removed rather than left as stubs, the docs describe the commands that exist, and the supported platforms are stated rather than assumed. The `.genie/genie.db` schema migrates itself forward on first open under the new binary; a database at an unbridgeable version still refuses rather than guessing. See the [release notes](https://docs.automagik.si/genie/release-notes) for what is gone and what to do instead.

> **Channel migration (2026-07):** the `homolog` channel was retired. Configs pinned to `homolog` are migrated to **stable** automatically on next run; `genie update --homolog` no longer exists — use `--stable` or `--dev`.
