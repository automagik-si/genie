---
paths:
  - "src/term-commands/**"
  - "src/genie-commands/**"
  - "src/genie.ts"
  - "src/lib/codex-*.ts"
---

# CLI commands

`--help` lists every command and flag. This is what a change must keep.

- `doctor` repairs only what a flag names. `--fix-global-db` backs up `<GENIE_HOME>/genie.db` and drops only the per-repository tables that do not belong in it.
- `init` retires only what is proven ours: the marked route in `.codex/config.toml`, and in `.mcp.json` a `genie` server whose command is a genie binary with exactly the arguments `["mcp"]`. Backup first, every other byte kept, symlinks skipped. A file that held nothing else is removed, not left empty.
- `setup` asks nothing.
- `desktop` checks the download against `SHA256SUMS` and shares its cache with `omni desktop`, in `$AUTOMAGIK_HOME/app/<tag>`.
- `uninstall` removes what the record names and the older skill directories that `legacy-skills.ts` proves. Plugin-era files in `~/.claude/plugins/` and `~/.codex/agents/` are the user's to remove (UPGRADING.md).
- `update` never installs a newer major version, whatever the flags.
- `upgrade` has no supported way back, so it asks, with "no" as the default. Without a terminal it needs a typed `-y`; `GENIE_UPDATE_YES` does not count. It leaves `updateChannel` alone.
- `wish lint` writes nothing and works in any repository: 0 clean, 1 findings. `wish report` exits 2 for an unknown run, a missing field or a duplicate; `--append` adds a row to `<GENIE_HOME>/metrics/wish-runs.jsonl`.

## Tasks

- `task assign` and `task create --agent` need `--agent` and `--why` together. They only declare who works a card; they do not limit who can check it out.
- `task report` is the worker's one handoff message per claim. `task comment` is for the orchestrator, at most 4000 bytes. `task done` is for the orchestrator, after review.
- `task sync` runs in the git hooks. When both sides changed only card timelines, it joins the events. On any other conflict it touches nothing, and a person chooses: `task export --write` keeps the local board, `task import --replace` takes the snapshot.
- `task start`, `push`, `forge-sync`, `v7-list` and `v7-status` pass through to genie-rs: `GENIE_RS_BIN`, then the installed binary, then `target/release`. `task push` pushes only a task's own recorded branch and answers 2 for any other.

## Retired

- **The product MCP server, the UI bridge and their stubs are gone.** So are `genie orca`, `genie omni serve` and `setup --orchestration-mode`: Commander answers "unknown". Do not add stubs back.
- The code that cleans old hosts stays, although its feature is gone: `codex-project-mcp.ts`, the Omni entries in `legacy-v4.ts` and the legacy skills catalog, and `migrateDeadGenieOtel` in `codex-config.ts`.
- That OTel migration removes only Genie's own dead exporter (`127.0.0.1:14318`), backup first. Keep the user's other OTel settings and `disable_paste_burst`.
- `scripts/build-binary.sh` makes an empty `plugins/genie/` in every release, because older versions refuse an update without it.
