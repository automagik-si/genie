---
paths:
  - src/lib/skills-installer*.ts
  - src/lib/skills-agents*.ts
  - src/lib/legacy-skills*.ts
  - scripts/legacy-skills-catalog*.ts
---

# Skills channel

The doc comments in `src/lib/skills-installer.ts` explain each function. These are the traps.

## Installing

- **skills.sh is the one skills channel.** `genie install` and `genie update` run the pinned CLI (`SKILLS_CLI_VERSION`) over the local delivered tree: `npx -y skills@<pin> add <GENIE_HOME>/skills --skill '*' --agent <detected agents> -y --copy -g`.
- **Never a GitHub ref.** The CLI ignores `@<ref>` and serves the default branch, so the signed tarball's own `skills/` is the only pinned source. `npx skills add automagik-si/genie`, the way without the binary, follows that branch, `dev`.
- **Never `--all`.** It means `--agent '*'`, which creates a home for every agent in the CLI's registry, installed or not. Genie names only detected agents and creates no product home. With no agent detected the channel is skipped, not failed, and Node is checked only after an agent is found.
- `src/lib/skills-agents.ts` copies the CLI's agent registry. When you raise the pin, check on a real host that the registry, `KNOWN_AGENT_SKILL_HOMES` and the discovery scan still match what the CLI writes.
- `KNOWN_AGENT_SKILL_HOMES` leaves out `.codex/skills` and `.cursor/skills` because the CLI creates neither; Codex reads `~/.agents/skills`. Listing them makes doctor warn for ever.
- Consent `none` skips the channel: no record, no retirement. A failed install prints its remedy and sets exit code 1. It never rolls back the binary.
- The transcript prints what the run did first and the `installed <n> skill(s)` summary last.

## The record, `<GENIE_HOME>/skills-install.json`

- It is written only after a zero exit that also left at least one verifiable skill directory.
- Its `agentDirs` decide what `genie uninstall` may remove. They are the discovery scan, plus the known homes, plus every home recorded before. A home that vanished is reported and kept: dropping it erases the only proof that it was ours.
- New fields are optional. A required one invalidates every older record, and uninstall then does nothing.
- The workflows and Herdr channels keep their fields in the same file. Carry fields you do not own forward unchanged.
- An unreadable record fails closed: uninstall refuses everything, the installer refuses to write over it, and doctor names the bad field. Absent and malformed are different answers.
- Doctor only reads here, also under `--fix`.

## Before the CLI runs

`--copy` deletes `<agentDir>/<skill>` before it copies, and a home it rewrites can lose everything else in it. So all protection happens before the spawn, in this order.

1. **Retire what this release dropped.** Move each directory that can be proven ours to `state-backups/skills-retirement-<time>/`. If the rename fails with `EXDEV`, copy, verify the digest at the destination, then delete the original. Any other failure stops the install before the spawn.
2. **Hand back homes the `--all` era created** (`skills-prune-<time>/`), under the limits below.
3. **Skip foreign directories.** A real directory with a skill's name that `isGenieSkillDir` disowns is left alone: that agent gets its own spawn with an explicit `--skill` list, a `skipped` entry in the record and no digest, so the next run still sees it as foreign.
4. **Snapshot what may be replaced** (`skills-collision-<time>/`).

What cannot be moved stays on disk and in the record under `preserved`, with its reason. Doctor lists it, the next update retries it, and uninstall deletes it only when its digest still matches. An absent target is reported too: silence there once hid a real loss.

## Whose directory is it

- **Ownership is identity, not content.** A recorded `agentDir` × `inventory` pair, or a `SKILL.md` byte-equal to the delivered one, is ours. If the user edited it, it is `modified`: backed up, then replaced. Everything else is `foreign`.
- **"Unchanged" needs the digest of the whole directory.** A matching `SKILL.md` alone hides the notes and other files beside it, which `--copy` then deletes without a backup.
- Collisions are looked for everywhere but copied only from homes genie can name before the spawn: known, recorded, selected for this run, or already holding a genie skill. A sweep of `$HOME` would copy the trash and other checkouts. A foreign directory outside those homes that changes is reported, with no copy.
- After the spawn every candidate is digested again. An unchanged one loses its staged copy; a replaced, removed or unreadable one keeps it, also when the spawn died halfway.
- Kept roots add up in `collisionBackups`. Do not rewrite that list from scratch.
- **A `state-backups/` root is an archive.** A run may discard only its own staging, and only while that holds no bytes.

## Handing back a home

- Go up from the recorded skills directory while each parent holds one entry, and stop below `$HOME` and `~/.config`. Everything in the chain must be recorded skills with matching digests.
- Content alone cannot decide: after a good install, a user's own `~/.claude` may hold only `skills/`. So a record without `agentSelection` (the `--all` era) may give back the top of the chain, and one with `agentSelection: 'explicit'` only what lies below the agent's own root.
- Never touch a home that another installed agent reads, such as `~/.agents/skills` while `~/.codex` exists.
- The pass runs on every update. Remove a handed-back home from the record on every exit path, also when no agent is left.

## Leftovers from before the record

- They are proven by a retired description **and** a retired or `genie-` name, never by name alone: Brain now owns `brain`, `brain-init` and `dream`. A retired description under another name may be a user's fork, so it is only reported. A name alone says nothing, in doctor too.
- The pass runs on every update, also without a record (those hosts carry the leftovers), over every registry home on disk and not only the known ones.
- The pass skips every path the record names. Otherwise an edited install would be archived on its own current digest.
- A marker directory (leading dot) never enters the record: one invalid entry makes the whole record unreadable.
- The one `preserved` reason this pass retries itself is `unreadable while proving its contents`, because it has no digest.
- `src/lib/legacy-skills-catalog.ts` is generated. When you retire a skill or rewrite its description, commit that first (the generator reads `HEAD`), then run `bun scripts/legacy-skills-catalog.ts --write` in a full clone, in the same pull request. CI runs `--check`; `bun run check` does not. Only shipped refs and proven Genie archives count: an unmerged branch must not mark a skill as retired.

## `skills.excludeAgents`

- An excluded agent leaves the selection before anything is planned. A home it shares with a selected agent is still written.
- Nothing already delivered there is removed. The record keeps the home with its digests and `skipped` entries, so uninstall can still clean it, and doctor does not call it incomplete.
- Install, update and doctor all decide through `applyAgentExclusion`. An unknown name gets one line and is ignored.
