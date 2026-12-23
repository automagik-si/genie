# Genie CLI

Claude Code overlay: read and follow the canonical shared repository contract in `AGENTS.md` first. This file adds only what a Claude session needs every time. Details load from `.claude/rules/` when you open the code they are about.

## Commands

```bash
bun run check        # Full gate: typecheck, lint, dead-code, skill and wish lint, complexity, tests, residue, cargo
bun run check:fast   # The same without the tests
bun run build        # Bundle to dist/genie.js
bun test src/lib/v5/task-state.test.ts  # Single file
```

`bun run dead-code` prints known false positives for biome, commitlint and husky.

## Where things are

```
src/genie.ts            CLI entry point (commander)
src/genie-commands/     install, update, upgrade, uninstall, doctor, setup
src/term-commands/      board, context, init, shortcuts, task, wish, ...
src/lib/                skills and workflows installers, config, paths
src/lib/v5/             state engine on bun:sqlite; TAXONOMY.md is its contract
crates/                 genie-rs, the Rust task tools
plugins/                DSH packages
skills/                 the shipped skills
.claude/workflows/      the shipped saved workflows
.genie/                 wishes, reviewed designs, INDEX.md and roadmap.json in git; genie.db is not
```

Stable is declared for Linux and macOS, and CI checks both. Windows is not a target.

## CLI Commands

Seventeen top-level commands (run `genie <command> --help` for detail):

| Command | Purpose |
|---------|---------|
| `board` | Kanban view, derived by query |
| `idea <text...>` | Capture an idea into the roadmap board |
| `doctor` | Diagnostic checks; `--fix-global-db` and `--fix` repair only what they name |
| `init` | Scaffold per-repo state |
| `install` | Post-install finisher |
| `config` | Read the resolved global config; `budgets.maxEscalationsPerGroup` is the repair budget the `fix` skill reads |
| `desktop` | Open the Automagik desktop app with Genie preloaded |
| `context` | Resolve a wish or group branch and its base SHA |
| `metrics` | Opt-in lifecycle capture and export; off by default |
| `setup` | Configure Genie |
| `shortcuts` | Manage tmux keyboard shortcuts |
| `task` | Task state (SQLite, no daemon) |
| `uninstall` | Remove the CLI and the skills it recorded |
| `update` | Update to the latest release of this major version |
| `upgrade` | The only way to the next major version |
| `wish` | `wish lint` and `wish report` |
| `help` | `genie help [command]` |

### Task subcommands

The three that are easy to get wrong; the rest are in `genie task --help`:

```bash
genie task move <id> --to <lane>      # --to, never --lane
genie task heartbeat <id>             # takes no worker
genie task done <id>                  # orchestrator only, after review
```

## Environment

- `GENIE_HOME` moves all global state away from `~/.genie`. Tests set it to a temporary directory.
- `GENIE_AGENT_NAME`, then `GENIE_AGENT_ID`, name the worker for task claims; without them it is `cli`.
- `GENIE_METRICS=off` disables capture for one process.
- `GENIE_WORKTREES_DIR` overrides `<GENIE_HOME>/worktrees`.

## Tests and style

- `bun:test`, colocated `*.test.ts`, temporary directories removed in `afterEach`, real git repositories instead of mocks.
- No `console.log` in source. Conventional commits.
- A function above complexity 25 needs a review, not a helper made to lower the score. Raising a ceiling needs a written reason in `scripts/complexity-budget.ts`.
- Read the code before accepting a bot's review comment: many flag moved code, a path a later fallback handles, or a case that cannot happen.

## Docs

`docs/` points into the `.docs-vendor` submodule (`automagik-si/docs`), the source of the old docs site; CI still lints it. The public site, docs.automagik.si, is built from `automagik-si/kbase`. Change the submodule in its own pull request first and move the pointer here only after that merges, or every fresh clone fails. `git status` showing `.docs-vendor` as modified in between is expected; do not stage it. Pages under `docs/_internal/` are for us, not for the public site.

## Gotchas

A session that only searches loads no rule file, so the rules it must never miss stay here. The rest is in the files below, each loaded when you read a file that matches its paths; open the one that names the path you are about to change. A rule moves from this page into one of them only when a path covers it and the owner agrees.

- `.claude/rules/skills-installer.md` (paths: `src/lib/skills-installer*.ts`, `src/lib/skills-agents*.ts`, `src/lib/legacy-skills*.ts`, `scripts/legacy-skills-catalog*.ts`) — the one skills channel: pinned CLI over the local delivered tree, pre-spawn retirement, legacy leftovers proven by description, collision snapshots, detected agents, the one install record.
- `.claude/rules/workflows-channel.md` (paths: `src/lib/workflows-installer*.ts`, `.claude/workflows/**`, `scripts/workflow-front-door-parity*.ts`, `skills/**`) — the `.claude/workflows` delivery: one optional field on the same record, backup-first replacement, invocation by explicit script path.
- `.claude/rules/dsh-skills-source.md` (paths: `plugins/dsh-genie-board/**`) — `~/.agents/skills` is the DSH body's skill source; never add a `ctx.skills` provider for genie's library.
- `.claude/rules/release-pipeline.md` (paths: `src/genie-commands/update*.ts`, `src/lib/delivery-evidence-verify*.ts`, `.github/workflows/version.yml`, `.github/workflows/release.yml`, `.github/workflows/release-publish.yml`, `.github/workflows/sign-attest.yml`, `scripts/reconcile-channel-manifests.sh`) — offline-first release verification, the orphaned dev tag, the gate-free release chain (no approval, admit, guard, security gate or smokes since 2026-11-05), argv-only post-delivery convergence, the frozen pre-rename manifest pair beside `.well-known/v2/`.
- `.claude/rules/cli-commands.md` (paths: `src/term-commands/**`, `src/genie-commands/**`, `src/genie.ts`, `src/lib/codex-*.ts`) — what each command promises, all task subcommands, and what is retired.
- `.claude/rules/state-engine.md` (paths: `src/lib/v5/**`, `src/lib/genie-config*.ts`, `src/types/genie-config.ts`, `src/lib/genie-home*.ts`, `src/genie-commands/doctor*.ts`, `src/term-commands/v5-*.ts`) — state files, the one database, card identity, budgets and the doctor's output.
- `.claude/rules/metrics.md` (paths: `src/lib/metrics-*.ts`, `src/term-commands/metrics*.ts`) — capture, session matching and export.

- **One `genie.db`, and a machine-scope path that must stay empty** — Genie writes only the per-repo `.genie/genie.db`, shared by all worktrees. Never write `~/.genie/genie.db`.
- **Wish state is persisted by the orchestrator, never the reviewer** — a reviewer returns SHIP, FIX-FIRST or BLOCKED as evidence. The orchestrator appends it and sets the WISH status: `DRAFT`, `FIX-FIRST`, `APPROVED`, `IN_PROGRESS`, `BLOCKED`, `SHIPPED` or `SUPERSEDED`.
- **No daemon** — every command starts, works and exits.
- **The release tarball keeps an empty `plugins/genie/`** — older versions refuse to update without it, and its eight top-level members are fixed.
- **`genie update` never crosses a major version** — only `genie upgrade` does.
- **Lifecycle metrics are opt-in** — no card event is recorded or sent without `genie metrics enable`, and a session id never goes into the published `roadmap.json`.
- **A budget is read from the config** — `genie config get budgets.maxEscalationsPerGroup`, never a number repeated in prose; configuration cannot go past the built-in ceiling.
