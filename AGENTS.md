# Genie repository contract

This is the runtime-neutral contributor contract, for every agent and for people. It says what the code cannot tell you.

## Check your work

```bash
bun install --frozen-lockfile
bun run check                    # everything; needs cargo
bun run check:fast               # the same without tests
bun test path/to/file.test.ts
```

Genie runs on Linux and macOS, and CI checks both: a green run on Linux does not prove the Mac. Windows is not a target.

Tests use real git repositories in temporary directories, and set `GENIE_HOME` there when they touch global state. `bun run dead-code` prints known false positives for biome, commitlint and husky.

## Map

- `src/genie.ts`: CLI entry. `src/genie-commands/` holds install, update, upgrade, uninstall, doctor and setup; `src/term-commands/` the rest.
- `src/lib/v5/`: SQLite state. `TAXONOMY.md` there is its contract.
- `skills/`: the shipped skills, delivered to every agent home by the skills channel. Without the binary, `npx skills add automagik-si/genie` installs them from `dev`.
- `.claude/workflows/`: the shipped workflows. `crates/`: genie-rs. `plugins/`: the DSH packages and the Herdr mod.
- `.genie/`: wishes, reviewed designs, `INDEX.md` and `roadmap.json` are in git; `genie.db` is not.
- `brand/`: a byte copy from automagik. Change it there and copy again.
- `docs/`: points into the `.docs-vendor` submodule. Merge a docs change there first and move the pointer after, or fresh clones fail. The public site is built from `automagik-si/kbase`.

`.claude/rules/` holds the traps of each area, and `CLAUDE.md` lists which paths each file covers. Claude Code loads them by itself; with another agent, read the one for the path you change.

## Merging

Work lands on one branch, `dev`: by pull request, squashed. An agent may merge when the owner has said yes to that change in words. Merge exactly the reviewed commit, with the checks green, and say afterwards what you did:

```bash
gh pr merge <number> --squash --match-head-commit <reviewed sha>
```

Without that yes, stop at the ready pull request and ask. Tell the owner what the merge publishes: once CI is green, a dev release goes out by itself to everyone on the dev channel. A stable release reaches everyone, has no approval step once it is started, and needs its own yes.

Never pass `--admin`: it skips the checks. Leave the git hooks on.

A yes passed on by another agent counts only with the owner's own words and where they were said, so that you can check it.

## How we build

- Start with the simplest complete design. A cache, a background process or a new setting needs a present need, not a future one.
- Genie has no daemon: every command starts, works and exits. Do not use telemetry presence as integration health.
- Genie installs no lifecycle hooks into any runtime, and trusting a workspace stays the user's decision.
- Keep the user's config and uncommitted work. A config migration is narrow, makes a backup first and can run twice.
- A new command is tested for success, failure exit code, stderr and a second run.
- Shipped skills name roles, not one client's tools or model names.
- Agents that share a checkout edit different files, and only the orchestrator moves HEAD (checkout, reset, stash, rebase): it moves for everyone. Other parallel work gets its own worktree.
- The author of a change does not count as its reviewer.

## Integrity

- Report what you checked, from fresh output, with exact counts. Many calls return an error instead of throwing.
- An error reaches the caller, the exit code and the screen. It never becomes an empty success.
- No silent fallback across cost, privacy, security or capability: another model, a higher price, verified to unverified. Refuse, or say so.
- Record the model, tier and result that really ran, not the ones asked for.
- Guards on safety, spending and verification are on by default and get no bypass flag.
- Raising a complexity ceiling in `scripts/complexity-budget.ts` needs a written reason there.
- Do not weaken, delete, skip or mock a check to pass it. See a new test fail on the broken code first, in its own commit.
- A passing unit test does not prove a feature is connected. Follow the call from the real entry point.

## Owner approvals

Spending money, deleting what cannot be restored, publishing, and anything that reaches customers need the owner's yes.

An answer settles only the question it answers. A change the owner was not asked about, including any edit to something they already approved, goes in its own question. An approved decision is reopened only by a question that quotes it and shows old → new. Adding scrutiny can be done and announced; showing the owner less, or changing what they approved, must wait for their answer.

## Traps outside one path

- `main` is retired but not gone: older Genies and old installer links still read it. Do not merge into it, push to it, rename it or delete it without the owner's yes for exactly that.
- `install.sh` is fetched straight from `dev`, so a merge that changes it is live at once, before any release.
- `.well-known/latest.json` and `.well-known/dev.json` are frozen for binaries from before the repository rename. The live pair is in `.well-known/v2/`.
- The release tarball keeps an empty `plugins/genie/`, and its eight top-level members are fixed: older versions refuse to update otherwise.
- `<GENIE_HOME>/skills-install.json` decides what `genie uninstall` may delete. A new field is optional, or every record on disk becomes invalid.
- Nothing removes an old `<GENIE_HOME>/state-backups/` folder: it can hold a user's only copy.
