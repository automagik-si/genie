# Genie CLI

@AGENTS.md

The canonical shared repository contract in `AGENTS.md` is loaded above. This file adds the commands and the index of the rule files.

## CLI Commands

Fifteen top-level commands; `genie <command> --help` has the detail.

| Command | Purpose |
|---------|---------|
| `board` | Kanban view |
| `idea` | Capture an idea on the board |
| `doctor` | Diagnose; repairs only what a `--fix` flag names |
| `init` | Set up a repository |
| `install` | Finish an installation |
| `config` | Read the config, such as the repair budget `budgets.maxEscalationsPerGroup` |
| `desktop` | Open the Automagik app with Genie |
| `context` | Resolve a wish branch and its base SHA |
| `setup` | Save the global config |
| `task` | Task state |
| `uninstall` | Remove the CLI and what it recorded |
| `update` | Update within this major version |
| `upgrade` | Move to the next major version |
| `wish` | Lint and report on wishes |
| `help` | Show help |

### Task subcommands

```bash
genie task move <id> --to <lane>      # not --lane
genie task heartbeat <id>             # takes no worker
genie task done <id>                  # orchestrator only, after review
```

## State

- **One `genie.db`, and a machine-scope path that must stay empty**: Genie writes only `<repo>/.genie/genie.db` (`bun:sqlite`), shared by all worktrees, never `~/.genie/genie.db`.
- **Wish state is persisted by the orchestrator, never the reviewer**: a reviewer returns SHIP, FIX-FIRST or BLOCKED with evidence; the orchestrator records it and sets the wish status.

## Rule files

Each loads when you read a file that matches its paths. If you only searched, open it before you change one.

- `.claude/rules/skills-installer.md` (paths: `src/lib/skills-installer*.ts`, `src/lib/skills-agents*.ts`, `src/lib/legacy-skills*.ts`, `scripts/legacy-skills-catalog*.ts`) — how skills reach agent homes without losing a user's files.
- `.claude/rules/installer.md` (paths: `install.sh`) — a change to the installer is live at its merge.
- `.claude/rules/workflows-channel.md` (paths: `src/lib/workflows-installer*.ts`, `.claude/workflows/**`, `scripts/workflow-front-door-parity*.ts`, `skills/**`) — delivery of the workflows.
- `.claude/rules/dsh-skills-source.md` (paths: `plugins/dsh-genie-board/**`) — where DSH gets its skills.
- `.claude/rules/release-pipeline.md` (paths: `src/genie-commands/update*.ts`, `src/lib/delivery-evidence-verify*.ts`, `.github/workflows/version.yml`, `.github/workflows/release.yml`, `.github/workflows/release-publish.yml`, `.github/workflows/sign-attest.yml`, `scripts/reconcile-channel-manifests.sh`) — releases, their verification and the frozen files.
- `.claude/rules/cli-commands.md` (paths: `src/term-commands/**`, `src/genie-commands/**`, `src/genie.ts`, `src/lib/codex-*.ts`) — promises the commands keep, and what is retired.
- `.claude/rules/state-engine.md` (paths: `src/lib/v5/**`, `src/lib/genie-config*.ts`, `src/types/genie-config.ts`, `src/lib/genie-home*.ts`, `src/genie-commands/doctor*.ts`, `src/term-commands/v5-*.ts`) — state files, the board, budgets and doctor.
