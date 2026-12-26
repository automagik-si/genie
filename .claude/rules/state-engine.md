---
paths:
  - "src/lib/v5/**"
  - "src/lib/genie-config*.ts"
  - "src/types/genie-config.ts"
  - "src/lib/genie-home*.ts"
  - "src/genie-commands/doctor*.ts"
  - "src/term-commands/v5-*.ts"
---

# State, board and doctor

| State | Where | Kept in git |
|-------|-------|-------------|
| Tasks, board, claims | `<repo>/.genie/genie.db` (SQLite, WAL) | no |
| Board snapshot, the canonical roadmap | `<repo>/.genie/roadmap.json` | yes |
| Wishes, reviewed designs, index | `<repo>/.genie/wishes`, `brainstorms/*/DESIGN.md`, `INDEX.md` | yes |

- **One database.** All worktrees share the main checkout's `genie.db`, found through `git rev-parse --git-common-dir`. The opener refuses `~/.genie/genie.db` (`GlobalDbPathError`), because an older host still has a different database there and the two must not mix. `genie doctor --fix-global-db` repairs a host where the two were mixed.
- **A new schema version needs its migration in the same commit**, or every database on disk is refused.
- `genie.db` is built from `roadmap.json` by a three-way `task sync` in the git hooks; the base is in `.genie/roadmap-sync`, not in git.
- **Genie's own board is the only lifecycle authority.** An old config that still has `orchestration.mode` must parse, keep its other keys and lose that one at the next write. No config value may gate a lifecycle command.
- `GENIE_AGENT_NAME`, then `GENIE_AGENT_ID`, names the worker of a claim; without them it is `cli`. `GENIE_WORKTREES_DIR` replaces `<GENIE_HOME>/worktrees`.

## Card identity

**`tasks.wish` is a lifecycle slug.** A card has the same slug from the creation of `.genie/brainstorms/<slug>/` to Done, so a slug does not prove that a wish exists.

Doctor compares `INDEX.md`, which people write, with the card's lane. It only warns. `broken` (the link has no target) comes before `drift` (wrong section), and `unlinked` is not drift. A link that leads outside `.genie/` is `broken` without a look at the disk, so that `../` cannot be used to test which files exist. `evaluateIndexLaneDrift` stays pure: the caller passes in both lookups.

## Budgets

`budgets.*` are read from the config, never repeated as a number in a skill or a document. The schema's `.max()` is a ceiling: configuration can only tighten a gate. A value above it fails the whole parse, so every key goes back to its default and `config get` says `source: default`.

## Doctor output

- `mode drift` is one line with at most five names, in the order `refused`, `mixed`, `wider`, `stricter`; the full list is in `--json`. One line per file once hid the `refused` ones, which `--fix` cannot repair.
- `--fix` only tightens permissions. A file that lost its `+x` is named first among `stricter`, with the `chmod` for the user to run.
- The `budgets:` and `context budget:` lines only inform, and doctor writes no config file.
