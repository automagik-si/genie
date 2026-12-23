---
paths:
  - "src/term-commands/**"
  - "src/genie-commands/**"
  - "src/genie.ts"
  - "src/lib/codex-*.ts"
---

# CLI commands in detail

The one-line table is in CLAUDE.md; this file holds the behaviour that a change to a command must keep.

- `doctor`: Diagnostic checks on the genie installation; `--fix-global-db` is the one repair verb it owns (backs up `<GENIE_HOME>/genie.db`, drops only the per-repo tables that do not belong in it, leaves everything else in the file byte-for-byte)
- `init`: Scaffold per-repo state and retire proven Genie-owned project MCP registrations: the marker-owned `.codex/config.toml` route, and in `.mcp.json` only a `genie` server whose command is a genie binary with args exactly `["mcp"]` (backed up first; every other server and key preserved byte-for-byte; a symlinked file is skipped)
- `config`: Read the resolved global config: `config get <dotted.key>` prints one schema key's value (`budgets.maxEscalationsPerGroup` is the per-group repair budget the shipped `fix` skill reads); `--json` adds `{key, value, source}`
- `desktop`: Open the Automagik desktop app with Genie preloaded (writes `genie` to the app home's `preload`; the AppImage also gets `--preload=genie`): the build for this machine from automagik-si/automagik's releases (omni-desktop's signed builds until Automagik has one), checked against `SHA256SUMS`, cached with `omni desktop`'s in `$AUTOMAGIK_HOME/app/<tag>` (default `~/.automagik`, also where the `preload` goes)
- `context`: Resolve spawn context: wish/group branch + base SHA, or the integration branch (versioned JSON); `--plan` previews
- `metrics`: Opt-in lifecycle capture, OFF until `metrics enable` writes `<GENIE_HOME>/metrics/capture.on`: each card event then also appends one machine-local metadata line (runtime session id, genie version, event identity) to `<GENIE_HOME>/metrics/events.jsonl`; `metrics disable` removes the switch and keeps the ledger; `metrics status [--json]`; `metrics export [--since 7d] [--window d1|d7|d30|d90] [--json] [--out f]` verifies each line against its `task_events` row on `(db, task, event, kind, at)` and reports wall-clock time per lifecycle transition. Task tokens and USD come from the Rust meter (meter wish D5/D6): per repository the verified ledger names, one `genie-rs usage --project <root> --window <w> --json` call, which runs `usagemeter query --by task` with `--repo-alias` from `KNOWN_PREVIOUS_REPO_SLUGS` in `crates/genie-tasks/src/meter.rs` (the one previous-name authority; no TypeScript copy), lands under `taskUsage`; `--window` defaults to `d30`, is independent of `--since` (which only filters the ledger), and `d90` needs `usagemeter >= 3.129.5`. A meter or `genie-rs` that cannot answer (no binary, an alias on a meter older than 3.129.2 → `needs usagemeter >= 3.129.2`, a non-ok answer, unreadable JSON) is `meter_state: missing` with its reason and `rows: null`, printed `–`, never 0, never retried without the alias, and export still exits 0. Per-transition tokens are not reported until the meter's `--since/--until` query is adopted, and export reads no runtime session log and no price table; history the meter has not ingested is the meter's own `usagemeter sync --backfill [--days N]` / `usagemeter sync --evidence-backfill --days N` (genie adds no wrapper). `--phoenix` projects the intervals into the operator's Phoenix (`--endpoint/--project [--api-key-env VAR] --save` → `<GENIE_HOME>/metrics/export.json`; no default target, exit 2 and nothing sent when unconfigured), posting only span ids not yet stored and exiting 1 unless every one reads back. `metrics prices update [--from <url|file>]` — the only verb that fetches prices, default LiteLLM's `model_prices_and_context_window.json` — stores an optional table at `<GENIE_HOME>/metrics/prices.json` (one atomic rename, header `{source, fetchedAt, sha256, models}` with the source URL stripped of userinfo, query and fragment; exit 2 refused, 1 network or write failure, the old table untouched either way); since the meter cutover nothing prices with it and only `metrics prices status [--json]` reads it, both verbs kept one release until their retirement stubs. `metrics learn` is a hidden seam (exit 2, nothing read or written) until the learning-loop report lands. Capture sends nothing anywhere, and `GENIE_METRICS=off` disables it per process (the env can never enable)
- `setup`: Configure Genie: the wizard offers the tmux keyboard shortcuts and records that setup ran; `--quick`, `--shortcuts`, `--show`, `--reset`. `--session` and `--terminal` are still accepted, print one notice that they no longer configure anything and exit 0
- `uninstall`: Remove the Genie CLI and the recorded skills-channel install (plus the pre-record genie skill dirs `legacy-skills.ts` proves are genie's). It no longer removes plugin-era host assets — the marker-owned retirement module was deleted in v6, so `~/.claude/plugins/`, `~/.codex/agents/genie-*.toml` and the rest are the operator's to remove (UPGRADING.md: *Removing plugin-era leftovers by hand*)
- `update`: Update Genie CLI to the latest GitHub Release of this major; a manifest naming a newer major is reported and not installed, whatever flags say
- `upgrade`: Move this host to the next major (Genie 7), the only verb that does: stable only, from `.well-known/genie-7/latest.json` on `main`, then the same delivery path as `update`. Asks at a terminal (default no; there is no supported way back), needs a typed `-y` without one (`GENIE_UPDATE_YES` does not count), leaves `updateChannel` alone
- `wish`: Wish-document verbs for any repository — `wish lint [--dir <repo>]` runs the structural lint over `<repo>/.genie/wishes` (0 clean / 1 findings), writes nothing, and never trips the workspace gate; `wish report [runId] [--append] [--summary] [--variant <name>] [--record <path>]` prints a workflow run's tokens and time per stage from its saved record plus the outcome the workflow already returned (review verdict, round verdicts, repairs, gate exit, checks; a brainstorm's round and WRS) and a `partial` flag when a stage carries no tokens, `--append` adds one version-4 row to `<GENIE_HOME>/metrics/wish-runs.jsonl` (a runId already there is refused), `--summary` averages that ledger per workflow and variant with SHIP rate, mean repairs and partial count beside it (pre-outcome rows count in n only) (exit 2: unknown runId, missing field, duplicate)

## Task subcommands

```bash
genie task create --title 'x' [--agent <name> --why <reason>]  # Create a task; --agent/--why declare routing (pair required)
genie task list                       # List tasks (with filters)
genie task checkout <id> --worker w   # Atomically claim a ready task for a worker
genie task move <id> --to <lane>      # Move a card to a lane defined by its board (--to, never --lane)
genie task heartbeat <id>             # Record a liveness heartbeat for a claimed card (takes NO --worker)
genie task status <id>                # Task detail, dependencies, stage log (shows the declared assignment)
genie task set-wish <id> --wish w     # Attach/re-point wish identity on an existing card (--clear removes)
genie task assign <id> --agent <name> --why <reason>  # Declare/reassign which roster agent works a card (--clear removes)
genie task adopt <id> --board <ref> --lane <name>  # One-time placement of a laneless (pre-board) card onto a board lane
genie task report <id> --worker <name> -- '<text>'  # Engineer's one handoff message per claim (outcome; what/where; validation)
genie task comment <id> --worker <name> -- '<text>' # Orchestrator gate pointer (review verdict, done, blocked); bounded to 4000 bytes, no control chars
genie task delete <id>                # Hard-delete a card (refused while other cards depend on it)
genie task done <id>                  # Orchestrator only: mark reviewed work done + recompute ready set
genie task export                     # Emit the complete DB state as JSON
genie task export --write             # Write .genie/roadmap.json (diverged-sync resolution: keep local board)
genie task import [--replace]         # Restore genie.db from .genie/roadmap.json (resolution: take snapshot)
genie task sync                       # Three-way reconcile genie.db <-> roadmap.json (run by git hooks on pull/commit); when both sides moved but only card timelines differ, events are unioned by identity and republished (`merged`) — the card conversation is global state
genie task forge-sync                 # genie-rs forge-sync: record opened/merged/closed PRs/MRs via gh/glab, one pass (tail passed through untouched)
genie task v7-status <id>             # genie-rs status: one v7 task, its lane and events (GENIE_RS_BIN → <GENIE_HOME>/plugins/genie-rs/bin → target/release)
genie task v7-list                    # genie-rs list: this repository's v7 tasks with their lanes
genie task start <gh-N|gl-N>          # genie-rs start: a task worktree at <repo>.worktrees/<id>-<slug> from the freshly fetched base, branch <type>/<id>-<slug>, plain `git push` locked out; `--title` mints a gn-<seq> id, `--lead` required; prints {task, branch, worktree, lead, base_sha}; 2 for an opened or merged task, 1 for a failed fetch
genie task push                       # genie-rs push: from a task worktree, HEAD to its recorded branch only (2 for any other branch, dev, main, master or the base)
```

`--agent` names a roster agent (`claude|codex|pi|hermes|prime`) and requires `--why`;
`--why` alone is rejected too. Assignment is declaration-only (no checkout gate)
and serializes on the lane path only — non-lane/laneless readers do not see it,
by design.

## Retired surfaces

- **The product MCP server, the UI bridge, and BOTH their retirement stubs are gone** — v5 kept `genie mcp` and `genie ui-bridge` as stubs that wrote a stable diagnostic to stderr and exited 1; v6 removed the verbs themselves, so neither parses any more and Commander answers `unknown command`. A retired verb that still parses is a promise, and a major is the one release allowed to break it. What stays is the HOST-STATE observation, which was never about the verb: `genie init` still retires proven Genie-owned historical routes (in `.mcp.json` only the dead `genie mcp` entry — a genie binary with args exactly `["mcp"]` — backing the file up first and preserving every other server byte-for-byte; plus the marker-owned `.codex/config.toml` route), and `genie doctor` still warns while such an entry is present — `src/lib/codex-project-mcp.ts` is live code, not a fossil. No plugin ships an MCP declaration or launcher, and the bridge's private transport (`mcp-server.ts`), tool registry (`mcp-tools.ts`), and change watcher (`bridge-watcher.ts`) were deleted earlier.
- **The Orca integration is retired, but the payload keeps an EMPTY `plugins/genie/`** — the plugin, the adapter, the card mirror and their publishing are deleted, and the source tree carries no `plugins/genie`. `scripts/build-binary.sh` still recreates `${STAGE}/plugins/genie` empty beside the `.agents`/`.claude-plugin` compat members: every earlier binary's update path requires that physical directory (`scanPhysicalTree`) and the top-level member set is frozen at the 8 `INSTALL_PAYLOAD_MEMBERS`, so dropping it breaks `genie update` on every older host.
- **Codex integration health is native state, not OTel** — the old Genie exporter at `127.0.0.1:14318` has no relay and is removed by `migrateDeadGenieOtel` in `src/lib/codex-config.ts`: an exact-match, backup-first migration on the `genie update` path. It was deliberately kept out of the plugin-era `legacy-integration-retirement.ts` (deleted in v6, its compat window closed) and is unaffected by that module's removal. Preserve unrelated OTel settings and `disable_paste_burst`.
- **Genie is zero-daemon, with no optional daemon either** — the Omni runner (`genie omni serve`) was the last one and was removed in v6 along with its NATS transport, its approval queue, its config section, its `OMNI_*` env vars and its skill. Every command is fork-and-exit; no resident processes. The legacy-retirement paths that clean omni-era host assets (`config.json.bak-pre-omni` in `legacy-v4.ts`, the omni skill's descriptions in `legacy-skills-catalog.ts`) stay, because that is how an old host gets cleaned.
