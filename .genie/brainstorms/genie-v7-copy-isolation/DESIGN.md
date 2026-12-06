# Design: Genie v7 copy isolation — a wish copy holds only its base, never breaks on the project's other refs, and never lies about bringing work back

| Field | Value |
|-------|-------|
| **Slug** | `genie-v7-copy-isolation` |
| **Date** | 2026-12-06 |
| **WRS** | 80/100 (the design author's estimate: every deliverable rests on a read of the code at the base below and on incident evidence; Q-A1 and Q-A2 are open) |
| **Size** | M · one wish, one package (`plugins/genie-dsh`), plus one Automagik pin bump (Assumed by the design author; the owner has not set a size) |
| **Phase** | 1 of the Automagik-host program (`genie-v7-host-contract`, `genie-v7-run-messages`, `genie-v7-host-surfaces`, `genie-v7-genie-role` follow) |

<!-- Source: a backticked path in this repository at origin/dev 96ed73b (2026-11-21), a path prefixed `automagik@bde6fed:` for the Automagik repository, an incident id I-a..I-f (recorded below), "owner 2026-12-06" for the owner's direction, or a carried decision of a linked design (v7-tasks D4, foundations Decision 3); other words in the cell are prose. -->

## Problem

`grant_wish` makes its copy by fetching every head and tag of the user's project, so a partial clone, or any one bad branch among ~90 worktrees, stops a wish whose base is complete; and when the copy is shallow, bring-back silently stores nothing while the record says "Local branch". Since 2026-12-05 the Automagik project's Genie has stopped granting wishes and works in isolated clones with subagents the sidebar never shows (I-e), so the shipped wish path is not usable on the Desktop's main repository today.

**Where this code lives.** `grant_wish` does not call the Genie engine. It is JavaScript in this repository, `plugins/genie-dsh` (v0.2.3 on dev, `plugins/genie-dsh/package.json:3`). Its host code imports only `node:*`, its own files and `@deepseek-ai/dsh-tools` (`plugins/genie-dsh/src/host/genie.js:13-40`). Its peers are `@automagik/bots-dsh`, `@deepseek-ai/cordis` and `@deepseek-ai/dsh-tools` (`plugins/genie-dsh/package.json:31-35`), and its only process launcher is `run()` (`plugins/genie-dsh/src/host/git.js:18-43`: git, plus `xcode-select` on macOS). No genie CLI, no crate, no `genie.db`. The Desktop runs 0.2.3 from its profile, although `automagik@bde6fed:apps/welcome-dsh/package.json:79-83` still pins 0.1.4 at genie `39402fb` (a `git clone --local` copy, 16 genie-dsh commits behind dev).

**The copy sequence at the base.**
- Base: `fetchBase` (`plugins/genie-dsh/src/host/binding.js:209-243`) runs `git fetch --quiet --no-tags --recurse-submodules=no <remote> refs/heads/<base>` in the user's project and reads the SHA from `FETCH_HEAD`; the branch policy copies `genie context`'s (`binding.js:1-7`, `resolveBinding` `:149-200`).
- Store: `ensureStore` (`git.js:169-208`) keeps a bare store `<team home>/genie-objects/<hash>.git` with `gc.pruneExpire=never`, `gc.auto=0`. `refreshStore` (`git.js:145-153`) runs `git fetch --quiet --no-tags --no-recurse-submodules --no-auto-gc --prune -- <project> +refs/heads/*:refs/heads/* +refs/tags/*:refs/tags/*` (`git.js:138-142`): every head and tag of the project, by transport.
- Copy: `cloneForWish` (`git.js:219-252`) inits, writes `objects/info/alternates` → store, adds `origin` = project, fetches every store head into `refs/remotes/origin/*` and every tag, checks out `wish/<slug>` at the base, sets a dead push URL and, for a plain wish, an empty `credential.helper`. Called from `makeCopy` (`genie.js:519-539`) in `startWish` (`genie.js:541-620`).
- Bring-back: `fetchWishBranch` (`git.js:258-263`) runs `git fetch --quiet <copy> refs/heads/<b>:refs/heads/<b>` in the project (no `+`, no `--update-shallow`), from `classify` (`genie.js:646-695`, calls at `:665`, `:677`). `classify` runs once: the live listener (`genie.js:716-726`) settles only while `awaitsEnd` (`plugins/genie-dsh/src/host/wishes.js:48-51`) holds, so a later turn in the same thread is never brought back.
- Outcome: the state is `endedState(outcome, ahead > 0 …)` (`genie.js:685`, `wishes.js:24-27`) whatever the fetch returned. A fetch error goes into `entry.error` and a warning only; the team view (`genie.js:785-795`) does not carry `error`, and nothing posts the outcome into Genie's chat. The rules still tell Genie that "Local branch" means "its branch was brought back into the project" (`genie.js:52`).
- Cleanup: `verifiableProject` (`plugins/genie-dsh/src/host/reap-gates.js:200-213`) treats a shallow or partial project as unverifiable, so its copies are kept forever (`reap-gates.js:269`), and at 8 copies on disk every new grant is refused (`plugins/genie-dsh/src/host/reap.js:9`, `:276-281`). Creation has no shallow or promisor handling at all.

**Incidents (Automagik Desktop, 2026-12-05/06).**
- **I-a.** The Automagik project checkout was a partial clone (`blob:none`). The store fetch stopped on missing objects: a transport fetch from a partial repository cannot fetch lazily on the client's behalf.
- **I-b.** After a full refetch, `origin/dev` had 0 missing objects, yet the copy still stopped on an object that only a LOCAL branch reached: `refreshStore` copies every ref of a checkout carrying ~90 worktrees of other sessions.
- **I-c.** The Genie of the team-workspace project `genie` (a stub repository made by `initRepo`, `git.js:110-121`, one commit "Genie starts here", no remote, so `local` binding) was asked for Automagik work. The wish's agent imported Automagik history into its copy by itself (no genie code makes these commits; a search of `plugins/genie-dsh` and of the full history finds none): first `chore: import automagik-si/automagik dev @ 1ec7824…` (a snapshot with the stub as only parent), then `Import automagik-si/automagik dev @ f4e8ff6 as wish base` (a merge of the stub's HEAD and a `--depth` fetch of `f4e8ff6`), leaving the copy shallow at `f4e8ff6`. The wish ended with 4 commits. Its evidence records `fetch-back` with exit code 0, yet the project's reflog shows the branch first stored about three hours later (21:36 -0300, against an end at 21:28 UTC), by the hand-run repair; the record says `local-only` with no error. The repair needed `git fetch --update-shallow`, which made the PROJECT shallow (`.git/shallow` = `f4e8ff6`); a plain fetch is refused with "shallow roots are not allowed to be updated".
- **I-d, I-e.** No Bot can message an existing wish thread, so a peer typed into the app through desktop control as if it were the human; the Automagik Genie then replaced wishes with clones and invisible subagents. `genie-v7-run-messages` takes I-d; this design removes the reason for I-e.
- **I-f.** A DSH session reload left the ACP bridge bound to the old Session (`BRIDGE_NO_STEP`); fixed in Automagik, not genie. Relevant only to run resumption (`genie-v7-run-messages`).

## Scope

### IN

| # | Deliverable | Files changed | Source |
|---|-------------|---------------|--------|
| 1 | **The base comes from the remote into the store, by a private ref, never `FETCH_HEAD`.** For a remote-bound project the store runs the start.rs sequence: `git -C <store> -c gc.auto=0 -c maintenance.auto=false fetch --quiet --no-tags --no-write-fetch-head --no-recurse-submodules --refmap= genie-base +refs/heads/<base>:refs/genie/base/<nonce>`, peels the private ref, moves it to `refs/genie/bases/<base>` (so the objects every copy borrows stay reachable) and deletes the nonce ref, retrying a lost `packed-refs.lock` race once. The remote is passed only through the environment: `GIT_CONFIG_COUNT`/`GIT_CONFIG_KEY_n`/`GIT_CONFIG_VALUE_n` carry `remote.genie-base.url` plus the project's repository-local `credential.*`, `core.sshCommand`, `http.*` and `url.*.insteadOf` keys, so the URL is never in argv, never in the store's config, and recorded only as `remoteDisplay`. The project is not touched at grant time: no `FETCH_HEAD`, no `refs/remotes` update. A partial, shallow or many-worktree project is therefore irrelevant to the base. A failed fetch refuses with git's first line and the fix, as today. | `plugins/genie-dsh/src/host/git.js`, `plugins/genie-dsh/src/host/binding.js` | I-a, I-b, `crates/genie-tasks/src/start.rs:227-266`, v7-tasks Alternatives ("FETCH_HEAD for the base") |
| 2 | **Only the base, and only the named branches, ever enter a store or a copy.** `refreshStore`'s `+refs/heads/*` and `+refs/tags/*` go. A scoped follow-up fetches exactly its named branches from the project into `refs/genie/given/<slug>/<b>` in the store. The copy fetches `refs/genie/bases/<base>` → `refs/remotes/origin/<base>` and its given branches, nothing else, and borrows no tags (the cleanup's `BORROWED_TAGS` map, `reap-gates.js:252`, is then empty, so every tag in a copy counts as the wish's own, which only keeps more). | `plugins/genie-dsh/src/host/git.js`, `plugins/genie-dsh/src/host/genie.js` | I-b, `git.js:138-142`, `git.js:228-232` |
| 3 | **A local-mode project (no remote) copies one ref from the project.** The store fetches `HEAD`'s commit from the project into `refs/genie/bases/<base>`. A local-mode project that is shallow or partial is refused before any copy exists: "The project <p> is a shallow (or partial) clone with no remote, so Genie cannot copy its history. Run git fetch --unshallow (or git fetch --refetch) there, or add its remote, then ask again." | `plugins/genie-dsh/src/host/git.js`, `plugins/genie-dsh/src/host/genie.js` | I-c, `reap-gates.js:200-213` |
| 4 | **A missing object names itself, its ref and the fix.** Any store or copy fetch that fails on a missing object answers with the object id (parsed from git's stderr), the one ref being fetched (with deliverable 2 there is exactly one), and the exact command: for the base, "the remote's <base> does not hold <oid>"; for a given branch, `git -C <project> fsck --connectivity-only refs/heads/<b>` and "bring <b> back from its copy again, or drop it from branches". | `plugins/genie-dsh/src/host/git.js` | I-a, I-b |
| 5 | **Bring-back is verified and never makes the project shallow.** After every fetch-back the host reads `refs/heads/<b>` in the project; anything but the copy's head is a failure, whatever git's exit code. If the copy is shallow (`rev-parse --is-shallow-repository`), the host first asks whether the project already holds every shallow root (`cat-file -e <root>^{commit}` per line of the copy's `shallow` file); if it does, the plain fetch-back runs; if a root is missing and the binding has a remote, the project fetches that root from its own remote into a private ref (`refs/genie/roots/<nonce>`, deleted after) and retries once. `--update-shallow` is never passed, and the project's `.git/shallow` is checked unchanged after each bring-back. | `plugins/genie-dsh/src/host/git.js`, `plugins/genie-dsh/src/host/genie.js` | I-c |
| 6 | **A branch that did not come back is its own outcome, shown and returned.** New state `copy-only` (words: "In its copy, not brought back"): the wish committed but its branch is not in the project. Its `error` names the branch, the copy path, the reason (a foreign shallow root: "built on <root>, which the project and its remote do not have") and the safe command: `git -C <a full checkout of the repository that has <root>> fetch <copy> wish/<slug>:wish/<slug>`, never `--update-shallow` into this project. `local-only` is set only when the verified ref equals the copy's head. The team view carries `error` (redacted) and the row's tooltip shows it. | `plugins/genie-dsh/src/host/wishes.js`, `plugins/genie-dsh/src/host/genie.js`, `plugins/genie-dsh/src/client/wishes.js`, `plugins/genie-dsh/client.js` (rebuilt) | I-c, `genie.js:52`, `genie.js:685`, `genie.js:785-795` |
| 7 | **Every turn end brings work back, not only the first.** A wish already classified is classified again on each later `turn/end` of its session (a new evidence generation, the state may move `no-change` → `local-only` → `copy-only`), so a user follow-up typed in the thread is never stranded in the copy. | `plugins/genie-dsh/src/host/genie.js`, `plugins/genie-dsh/src/host/wishes.js` | `genie.js:716-726`, `wishes.js:48-51` |
| 8 | **Genie hears the outcome word.** A read-only Genie tool `list_wishes` returns this Genie's recent wishes: `{slug, title, branch, state, words, error, copy, sessionId, endedAt}`. The rules tell Genie to call it when a wish's report arrives and to repeat the words and the error's fix to the user. This is the smallest honest channel that exists today (the plugin cannot post into Genie's chat); `genie-v7-run-messages` extends this tool into `list_runs`. | `plugins/genie-dsh/src/host/genie.js` | I-c ("the parent got no outcome word"), `genie.js:49-57` |
| 9 | **The brief forbids importing other history.** A plain wish's brief adds: work only on the project's history; do not fetch, deepen or merge another repository into the copy; if the wish needs another repository, stop and say which. | `plugins/genie-dsh/src/host/genie.js` (`wishBrief`, `:167`) | I-c |
| 10 | **Black-box isolation cases, named for reuse.** Cases T1–T9 below, as fixtures with real git and file:// remotes in tmp (a partial clone via `uploadpack.allowFilter`). Each case is data (setup steps, grant, agent steps, expected refs and state) in one module, so `genie-v7-host-contract`'s Rust routine runs the same named cases. Package version bump for the plugin lane; Automagik bumps its pin (an Automagik change, one line). | `plugins/genie-dsh/test/isolation.test.js` (new), `plugins/genie-dsh/test/isolation-cases.mjs` (new), `plugins/genie-dsh/package.json`, `automagik:apps/welcome-dsh/package.json` | v7-tasks Approach ("every crate a library first") |

### OUT

- **The Rust isolate routine** (`genie-rs start --copy`): phase 2, `genie-v7-host-contract` deliverable 5. This wish's JS is the temporary half it replaces (Source: `crates/genie-tasks/src/start.rs`).
- **Choosing the right project for a wish** (I-c's root: a Genie bound to its stub folder taking work for another repository): `genie-v7-genie-role` deliverable 4. Here the brief rule (deliverable 9) and the honest `copy-only` outcome contain it (Source: I-c, `genie.js:347-366`).
- **Messaging, resuming or listing runs beyond `list_wishes`:** `genie-v7-run-messages` (Source: I-d).
- **Removing the JS copy path:** waits for the owner decision Q-E1 in `genie-v7-genie-role` (Source: `.genie/brainstorms/genie-v7-tasks/DESIGN.md:42`).
- **Repairing projects already made shallow by hand** (the team-workspace `genie` stub). The doctor names it; the owner runs `git fetch --unshallow` where a remote exists. Trigger: a second report (Source: I-c).
- **A filtered (`blob:none`) store.** The store holds the base's full history once per project. Trigger: a first copy measured over 5 minutes or a store over 5 GB (Source: I-a).

## Approach

Keep the owner of the copy where it is, `plugins/genie-dsh`, and make the smallest change that removes the three failure classes: fetch only what the wish needs, from where it really lives, and check what came back. The git sequence is the one `genie-tasks` already proved for worktrees (private ref, no `FETCH_HEAD`, no refmap, gc off for the call), aimed at the store instead of the main checkout. That makes phase 2 a port of one routine with one interface, `isolate(target_git_dir, remote, base, given) → base_sha`, used by worktree mode (target = main checkout, then `worktree add`) and copy mode (target = store, then an alternates copy).

Alternatives considered:
- **Hydrate the partial project first** (`fetch --refetch --no-filter`, or `git backfill`). Lost: it rewrites the user's object store on every grant, downloads full history each time the filter applies again, and does nothing for I-b.
- **Keep fetching from the project, but only the base ref.** Fixes I-b, not I-a: upload-pack on a partial repository does not fetch lazily for a transport client.
- **A partial copy whose promisor is the remote.** Lost: it needs the remote URL and credentials inside the agent's writable copy, which foundations Decision 3 rules out.
- **`git worktree add` instead of a copy.** Lost again, as in foundations (`.genie/brainstorms/genie-v7-foundations/DESIGN.md:54`): a task session may write only in the team workspace.
- **Move the routine into Rust now.** Lost for phase 1: `genie` is not guaranteed on a Bot host (foundations `:52`), and no channel ships `genie-rs` to the Desktop yet (`genie-v7-host-contract` Q-B1). The wish path is broken today.
- **`--update-shallow` on bring-back.** Lost: I-c shows it makes the project shallow, which then disables cleanup and, at 8 copies, every grant.

**TS→Rust compatibility.** Temporary JS that v7 replaces: deliverables 1–5 and 7 (the store, copy and bring-back git in `git.js`). Kept by v7 as host-adapter code: deliverables 6 and 8 (the outcome words and the tool, which read engine state once phase 2 lands). Advances v7: deliverable 10's named cases become the Rust routine's acceptance suite. No TS is added.

## Simplicity Case

- **Simplest complete design:** one fetch of one ref into the store, one fetch of one ref into the copy, one verification read after bring-back, one new state.
- **Added machinery:** the shallow-root check and one root fetch (I-c); the environment-carried remote config (keeps credentials out of argv and config, foundations Decision 3); `list_wishes` (the only way Genie can learn the outcome today).
- **Deferred until measured:** a filtered store (trigger in OUT); a cache of the base fetch (trigger: grant latency over 10 s measured on the Automagik repository).
- **Complexity removed:** the all-refs store, borrowed tags, `FETCH_HEAD` parsing and its race refusal, and any write to the user's repository at grant time.

## Decisions

| # | Decision | Rationale | Source |
|---|----------|-----------|--------|
| 1 | The base is fetched from the binding's remote into the store's private ref; the project is untouched at grant | Removes I-a and I-b with one mechanism and matches `start.rs` | I-a, I-b, `crates/genie-tasks/src/start.rs:227-266` |
| 2 | A store or copy never holds a project ref it was not asked for | Breadth is the cause of I-b and of most failure surface | `git.js:138-142` |
| 3 | The project is never made shallow by Genie; a branch that cannot come back cleanly is `copy-only` with the fix | I-c; a shallow project disables cleanup (`reap-gates.js:269`) | I-c |
| 4 | `local-only` requires the project's ref to equal the copy's head | Exit code 0 did not mean stored in I-c | I-c |
| 5 | The JS stays the owner until the Rust routine passes the same named cases | No second implementation without a shared oracle | v7-tasks Approach |

## Risks & Assumptions

| # | Risk | Severity | Mitigation |
|---|------|----------|------------|
| 1 | The first grant per project downloads the base's full history into the store | Medium | Once per project, then incremental; the same objects the all-refs store already copied. Trigger for a filtered store in OUT |
| 2 | A repository-local credential setting the carried keys miss (an `includeIf` file, a helper keyed by a URL rewrite) | Medium | The carried set is listed in the README; a failed fetch names the fix ("run git fetch <remote> <base> in the project; if that works and Genie's does not, report it"). Global config applies to the store unchanged |
| 3 | `GIT_CONFIG_COUNT` needs git ≥ 2.31 | Low | `gitProblem` (`git.js:55`) adds a version check with the install sentence |
| 4 | Re-classifying on later turns changes a row the user already saw | Low | Only forward moves with new evidence; the row shows the newest state |
| 5 | Q-A1: should `copy-only` also offer a one-click "bring back into <other checkout>"? | Low | Out of this wish; the error gives the command |

## Success Criteria

Each criterion fails on dev 96ed73b and passes after this wish.

- [ ] **T1 partial project:** a project cloned `--filter=blob:none` from a file:// upstream gets a copy whose `wish/<slug>` checks out the upstream base with every file readable. Fails today in `store-refs`. **Proof:** `plugins/genie-dsh/test/isolation.test.js` case `partial-project`.
- [ ] **T2 a bad local branch:** the project has 50 local branches, one pointing at a commit whose tree object was deleted; the grant succeeds and `git -C <store> for-each-ref` lists only `refs/genie/bases/*`. **Proof:** case `bad-local-branch`.
- [ ] **T3 project untouched:** the project's refs, `FETCH_HEAD`, config and `shallow` file are byte-identical before and after a grant. **Proof:** case `project-untouched`.
- [ ] **T4 shallow copy, foreign root:** in a local-mode project the agent step merges a `--depth 1` fetch of another repository; at turn end the project is not shallow, the state is `copy-only`, `error` names the root and the safe command, and the view carries `error`. Today: `local-only`, no error, ref absent. **Proof:** case `foreign-shallow-root`.
- [ ] **T5 shallow copy, own remote:** in a remote-bound project the agent step fetches a newer commit of the project's own remote with `--depth 1` and merges it; bring-back fetches the root from the project's remote and stores the branch; the project stays non-shallow. **Proof:** case `own-shallow-root`.
- [ ] **T6 later turns:** a second turn in the same wish adds a commit; after its end the project's branch equals the new head. Today the second commit stays in the copy. **Proof:** case `second-turn`.
- [ ] **T7 scoped breadth:** a follow-up given `wish/a` sees only `origin/<base>`, `wish/a` and its own branch; another project branch `wish/b` is absent from the copy. **Proof:** case `scoped-breadth`.
- [ ] **T8 parallel grants:** 8 grants in parallel on one project all start, with no `FETCH_HEAD` refusal and no leftover `refs/genie/base/*`. **Proof:** case `parallel-grants`.
- [ ] **T9 missing object message:** a given branch whose blob was deleted in the project refuses with the object id, `refs/heads/<b>` and the fsck command. **Proof:** case `missing-object`.
- [ ] **T10 outcome to Genie:** after T4, `list_wishes` returns `state: copy-only` and the error text. **Proof:** `plugins/genie-dsh/test/isolation.test.js`.

## Next Step

After an independent design review returns SHIP, persist the evidence below and verify its content digest before running `wish`.

<!-- genie-design-review:start -->
## Design Review Evidence

- **Verdict:** PENDING
- **Reviewed content SHA-256:** PENDING
- **Reviewer:** PENDING
- **Reviewed at:** PENDING
<!-- genie-design-review:end -->
