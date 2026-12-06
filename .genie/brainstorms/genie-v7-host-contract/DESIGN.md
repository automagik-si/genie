# Design: Genie v7 host contract — one versioned JSON contract a host reads and writes for projects, tasks, runs and the board

| Field | Value |
|-------|-------|
| **Slug** | `genie-v7-host-contract` |
| **Date** | 2026-12-06 |
| **WRS** | 80/100 (the design author's estimate: the resources and verbs are settled against the code, and Q-B1, Q-B2 and Q-E1 are decided; the Desktop distribution half is an Automagik contract) |
| **Size** | G · one wish, three groups: (1) `genie-host/v1` on the read verbs plus `host`, `project` and `init`, (2) `v7_runs`, the run verbs and the import, (3) copy mode in `genie-rs start` and genie-dsh switching to it; plus one Automagik item, the pinned `genie-rs` payload (Assumed by the design author) |
| **Phase** | 2 of the Automagik-host program, after `genie-v7-copy-isolation` |

<!-- Source: a backticked path in this repository at origin/dev 96ed73b (2026-11-21), a path prefixed `automagik@bde6fed:` for the Automagik repository, an incident id I-a..I-f (recorded in `.genie/brainstorms/genie-v7-copy-isolation/DESIGN.md`), "owner 2026-12-06" for the owner's direction, "owner Q-B1/Q-B2/Q-E1" for the decisions of 2026-12-06 recorded below, "review B" for the FIX-FIRST design review of 576f9dc, "council 2026-12-06" for the Q-E1 council recorded in `genie-v7-genie-role`, or a carried decision of a linked design (v7-tasks D1..D10, R1-n); other words in the cell are prose. -->

## Problem

The owner decided on 2026-12-06 that Automagik consumes the Genie v7 engine as a first-class interface, with board, state and runs shown natively, instead of TS glue that dies in v7. No such interface exists: every host reads Genie through a different, mostly unversioned shape, and the Desktop's own Genie path never reaches the engine at all.

- **genie-dsh keeps a second state.** Wishes live in `<team home>/genie.json` (`plugins/genie-dsh/src/host/genie.js:206`), written by the plugin (`genie.js:541-620`), with no task id, no `genie.db` row and no engine call (imports at `genie.js:13-40`).
- **dsh-genie-board reads TS cards.** It shells to `genie board … --json` and `genie task …` (`plugins/dsh-genie-board/src/service.ts:35-50`, `:140-159`), whose aggregate is `schemaVersion: 1` (`src/term-commands/v5-board.ts:489`), found as a `genie` binary on a directory list (`plugins/dsh-genie-board/src/process.ts:59`). It sees neither v7 tasks nor wishes.
- **genie-herdr reads v7 tasks unversioned.** `genie-rs list --json` (`crates/genie-rs/src/lib.rs:176-200`) carries no schema id, and genie-herdr fills missing fields with nulls (`plugins/genie-herdr/data.js:316-332`); a renamed field breaks a mod silently.
- **The only versioned payload is `genie context`** (`{"version":1,…}`, `src/term-commands/context.ts:13-16`, `:74`), and it is TS, which v7 replaces.
- **No trusted binary on a Bot host.** `genie` is not guaranteed on PATH there (`.genie/brainstorms/genie-v7-foundations/DESIGN.md:52`); `genie-rs` is found by `GENIE_RS_BIN`, then `<GENIE_HOME>/plugins/genie-rs/bin/genie-rs`, then a checkout's `target/release` build (`src/term-commands/v5-task.ts:820-835`), none of which a Desktop install provides, and the last of which would let a project's own build stand in for the engine.
- **Rust cannot start a project's state.** Rust never creates `genie.db` and refuses one at `user_version = 0` (v7-tasks D4, `.genie/brainstorms/genie-v7-tasks/DESIGN.md:93`; `crates/genie-tasks/src/store.rs:485-486`), so a host project that never ran `genie task list` can hold no task, and a Bot host has no `genie` to run it.
- **Host and plugin drift unchecked.** Automagik pins genie-dsh 0.1.4 (`automagik@bde6fed:apps/welcome-dsh/package.json:79-83`) while its profile runs 0.2.3; nothing tells either side which contract, or which capability, the other speaks.

## Scope

### IN

| # | Deliverable | Files changed | Source |
|---|-------------|---------------|--------|
| 1 | **`genie-host/v1`, the contract id.** Every JSON object a host-facing verb prints carries `"schema": "genie-host/v1"` and `"kind"` (`host`, `project`, `task`, `run`, `event`), modelled on `genie-part`'s `SCHEMA = "rth-part/v1"` (`crates/genie-part/src/lib.rs:14`). Additive changes keep v1; a removed or retyped field is v2, and a binary prints every major it can still emit. Golden files pin each kind, plus three consumer fixtures: an old consumer (genie-herdr's `list --json` parse, `plugins/genie-herdr/data.js:316-332`, as released before this wish) reading new Rust output unchanged; an empty project (`db: "missing"`, `[]` for lists, never an error that looks like "no tasks"); and an incompatible version (a payload of major v2), refused by name. | `crates/genie-rs/src/lib.rs`, `crates/genie-rs/src/host.rs` (new), `crates/genie-rs/tests/fixtures/host-v1/*.json` (new), `crates/genie-rs/tests/host_v1.rs` (new) | owner 2026-12-06, R1-24, review B |
| 2 | **`genie-rs host --json`, the handshake, by capability.** `{schema, kind:"host", version, platform, contracts:["genie-host/v1"], capabilities:[…], lanes:["Working","Review","Merged","Closed"], run_kinds:[…], run_outcomes:[…], modes:["worktree","copy"]}`. `capabilities` names each verb feature a host may depend on (`project`, `init`, `start.copy`, `run.open`, `run.end.generation`, `run.import`, `run.event`, `designs`). A host calls `host` once per load and checks every capability it uses, not only the name `v1`: a missing one disables that feature with one line naming the fix, and the rest keeps working. | `crates/genie-rs/src/host.rs` (new) | `crates/genie-tasks/src/state.rs`, review B |
| 3 | **`genie-rs project --project <p> --json`.** `{schema, kind:"project", path (realpath), remote, remote_display, repo_slug, base, base_source: "dev"\|"origin-head"\|"local", db: "ready"\|"missing"\|"incompatible"}`. `remote` is typed as an alias: the remote's name (`origin`), never its URL; the raw URL is not exported by any verb. `remote_display` is the redacted form genie-dsh already writes (`plugins/genie-dsh/src/host/binding.js:14-20`: http(s) userinfo dropped). The branch policy moves here from `binding.js:149-200` (itself a copy of `genie context`); a parity test pins it to `genie context`'s wishless payload on the same fixtures. | `crates/genie-tasks/src/project.rs` (new), `crates/genie-rs/src/host.rs` (new) | `src/lib/v5/base-state.ts`, foundations row 1, review B |
| 4 | **`task`, the existing read verbs, versioned and mode-neutral.** `list --json` and `status <id> --json` add `schema`, `kind:"task"`, `mode` (`worktree`, `copy` or null) and `runs` (run ids, newest first). Every current field stays (`lib.rs:176-200`), so genie-herdr keeps working. Task start, lead time and cost mean the same in both modes: a task starts at its `opened` event (the worktree added or the copy made, whichever mode), lead time runs from that event to `merged`, and cost is joined by task and run, never by mode (council 2026-12-06). | `crates/genie-rs/src/lib.rs` | `.genie/brainstorms/genie-v7-board/DESIGN.md` row 1, council 2026-12-06 |
| 5 | **Copy mode in `genie-rs start`, one `isolate` routine.** `genie-rs start (<id> \| --title <t>) --lead <bot> --copy <dir> --store <dir> [--given <branch>…]` runs one `isolate` routine in `genie-tasks` for both modes: the base fetch into a private ref of the target git dir (main checkout for worktree mode, store for copy mode; remote passed through `GIT_CONFIG_*`, never argv), only the named branches, the push lockout (`crates/genie-tasks/src/start.rs:30-31`), bring-back verification and reaping; the modes differ only in the final step (`worktree add` or an alternates copy) and the target dir. It is `genie-v7-copy-isolation`'s sequence, and that design's engine-common cases C1–C14 (`tests/copy-isolation/cases.tsv` and its fixtures) run against it unchanged, once per mode, from one parameterized suite; its race case C15 and adapter cases C16–C20 stay with genie-dsh. Output adds `mode`, `copy`, `run`. | `crates/genie-tasks/src/start.rs`, `crates/genie-tasks/src/isolate.rs` (new), `crates/genie-tasks/tests/isolate.rs` (new) | `start.rs:227-266`, I-a, I-b, I-c, owner Q-E1, council 2026-12-06 |
| 6 | **Runs: `v7_run_events` and `v7_runs`, one executor and one writer per run.** A run is one agent session working on a task (a wish, a review, a council, a repair). Append-only `v7_run_events` (`opened`, `ended`, `imported`, `messaged`, `resumed`) and derived `v7_runs` `{run, task_key, host ("dsh", "herdr", "cli"), mode, session, run_kind, generation, origin, started_at, ended_at, outcome, error, branch, base_sha, head_sha, ahead, copy, worktree, result}`, one `BEGIN IMMEDIATE` per event, as `v7_task_events` (v7-tasks row 3). `host` is the run's one executor; the Rust engine is its one writer from `run open` on. Two hosts overwriting each other's `genie.json` records (`genie-v7-copy-isolation` C20) land here if phase A does not fix them. `result` is a small JSON object (`verdict`, `artifact`, `digest`, `summary`) that `genie-v7-host-surfaces` renders. Outcomes are the genie-dsh words: `working`, `local-only`, `no-change`, `copy-only`, `stopped`, `failed`, `lost`. | `crates/genie-tasks/src/schema.sql`, `crates/genie-tasks/src/runs.rs` (new), `crates/genie-tasks/src/store.rs` | `plugins/genie-dsh/src/host/wishes.js:21`, v7-tasks D4, owner Q-E1 |
| 7 | **Run verbs; `run end` carries a turn generation.** `genie-rs run open <task> --host <h> --session <id> --kind <k>`; `genie-rs run end <run> --turn <done\|stopped\|failed\|lost> --generation <n>`, which does the counting, the verified bring-back and the outcome in Rust (the port of `classify`, `genie.js:646-695`, with `genie-v7-copy-isolation` deliverables 5–7) and prints the run; `genie-rs run list --project <p> [--task <id>] --json`. Every git command runs before or after the write transaction, never inside it (v7-tasks Approach, `.genie/brainstorms/genie-v7-tasks/DESIGN.md:53`; `start.rs:9-14`). `ended` events are unique per `(run, generation)`: a repeated `run end` with the same generation re-verifies and returns the recorded run without a second event; a lower generation never replaces a higher one. This is the turn generation `genie-v7-copy-isolation` Risk 5 asks for, so its C18 can become an engine-common row in a later revision of that case table. Exit 0/1/2 and stderr as every verb (v7-tasks row 6). | `crates/genie-rs/src/lib.rs`, `crates/genie-tasks/src/runs.rs` (new) | `genie.js:646-695`, review B |
| 8 | **`genie-rs init --project <p>`, explicit, from one shared schema file.** The TS DDL (`src/lib/v5/genie-db.ts:719-830` and its additive backfills) moves verbatim into `schema/genie-db.sql`, read by TS as a text import and by Rust with `include_str!`; `init` creates `genie.db` exactly as TS would, at the same `user_version`. `init` is its own verb, run only when a host or user asks for it: no read verb (`list`, `run list`, `designs`, the board) ever creates or migrates the file; they report `db: "missing"`. On an existing file `init` changes nothing that TS made (an earlier TS database keeps every row), and a file at a newer `user_version` or `v7_schema` is refused untouched (`store.rs:56`, `:108-109`). This retires v7-tasks D4's "Rust never creates `genie.db`" by removing its cause (two DDL copies), and is the first slice of the deferred card migration (`.genie/brainstorms/genie-v7-tasks/DESIGN.md:39`). | `schema/genie-db.sql` (new), `src/lib/v5/genie-db.ts`, `crates/genie-tasks/src/store.rs`, `crates/genie-rs/src/lib.rs` | v7-tasks D4, owner Q-B2 |
| 9 | **genie-dsh speaks the contract, with the trusted binary only.** It uses the `genie-rs` the Desktop installs and pins (Automagik item B-A1): the Desktop passes its path and expected version; genie-dsh checks `host --json` reports that version and platform. A project-local binary (a checkout's `target/release`, a `GENIE_RS_BIN` the Desktop did not set) never silently replaces it: genie-dsh uses one only when the user set it, and says once in Genie's chat which binary it uses. With the engine at v1 and the needed capabilities, it grants through `start --copy`, ends through `run end --generation`, and lists through `run list`. A run opened through the engine is written only by the engine: if the engine is missing or fails for such a run, the run reads `unavailable` with the fix, and nothing writes it through JS. Phase 1's JS path stays only for grants made while no engine is installed, gets no new features, and is removed at the first genie-dsh release after B-A1 ships, and no later than 2027-03-31 (proposed, pending owner), after which a grant without the engine is refused with the fix. | `plugins/genie-dsh/src/host/engine.js` (new), `plugins/genie-dsh/src/host/genie.js`, `plugins/genie-dsh/README.md` (host contract table), `plugins/genie-dsh/test/engine.test.js` (new) | owner Q-B1, foundations `:52`, `src/term-commands/v5-task.ts:820-835`, review B, council 2026-12-06 |
| 10 | **Historical import, without git, distinct from `run end`.** `genie-rs run import --project <p> --origin <key> --outcome <o> [--branch … --head-sha … --ahead … --session … --at …]` records one `imported` event and its run exactly as genie-dsh reported it: it runs no git, reads no copy and re-classifies nothing, so an import works with the copy already removed. `<key>` is a stable origin key, `genie-dsh:<team-home hash>:<slug>:<sessionId>`, unique in `v7_runs.origin`: importing the same key again is a no-op that prints the existing run. genie-dsh imports every `genie.json` v2 entry one key at a time and only then rewrites `genie.json` to `{run, sessionId}` pointers, so an interrupted load resumes where it stopped and never duplicates; the v2 file is first copied to `genie.json.v2.bak` and kept until a rollback window closes (30 days after the import, or the next genie-dsh major, whichever is later; proposed, pending owner). | `crates/genie-tasks/src/runs.rs` (new), `crates/genie-rs/src/lib.rs`, `plugins/genie-dsh/src/host/engine.js` (new) | review B, council 2026-12-06 |

### IN — Automagik item (the automagik repository's RFC)

| # | Deliverable | Files changed | Source |
|---|-------------|---------------|--------|
| B-A1 | **The Desktop distributes `genie-rs`.** The Desktop downloads the genie payload the way it already downloads Herdr, with the sha256 checked before anything in it runs (`automagik@bde6fed:apps/desktop/src/herdr-update.js:124-146`), but pinned to one version per platform in its own manifest instead of Herdr's "always latest" feed (`herdr-update.js:1-9`), keeps the previous payload for rollback (a failed handshake after an update switches back and says so), and hands genie-dsh the payload's path and version. | `automagik:apps/desktop/src/dsh.js` | owner Q-B1 |

### OUT

- **An MCP server, an HTTP or IPC endpoint, or a daemon, or a persisted board beside `genie.db`.** Rejected by v7-tasks (`.genie/brainstorms/genie-v7-tasks/DESIGN.md:63-64`); the CLI JSON is the contract and `genie-part`'s `Part::call` is the later in-process embedding of the same documents (Source: R1-24, v7-tasks D6, review B).
- **An event stream verb** (`events --since <seq>`). Hosts re-read `list`/`run list` on their own events. Trigger: a `list --json` over 200 ms on a host's largest project (Source: v7-tasks Simplicity Case).
- **Porting the TS card verbs** (`genie task create|move|comment…`) beyond the shared DDL. Trigger: this wish merged (Source: `.genie/brainstorms/genie-v7-tasks/DESIGN.md:39`).
- **Messaging and resuming runs:** `genie-v7-run-messages` writes `messaged`/`resumed` events through this contract (Source: I-d).
- **Rendering:** `genie-v7-host-surfaces` (Source: owner 2026-12-06).
- **A JS writer for engine runs.** No fallback writes an engine-opened run through JS (Source: review B).

## Approach

The v7 decisions already fix the shape: the CLI stays the state core and plugin code lives in this repository (R1, `.genie/INDEX.md:20`); Genie owns the task record, branch, worktree and lead (v7-tasks D1); every crate is a library first; no daemon, no MCP-as-part (`.genie/brainstorms/genie-v7-tasks/DESIGN.md:63-64`). So the host contract is the JSON `genie-rs` already prints, given an id, a version and a capability list, completed with the two resources a host needs and the engine lacks: the project binding and the run. Rust is the state source, the CLI JSON is the contract, and Automagik is the host.

A run is the missing noun. The engine records tasks (created → opened → merged/closed), but a Desktop shows sessions: a wish thread, a review, a repair, each with an outcome. Making the run an engine record, keyed to the host's session id, is what lets the sidebar, the board and Genie's own tools read one source. Since the owner decided that both DSH and Herdr may run code (Q-E1 (a)), each run names its one executor (`host`) and has one writer (the engine), so two hosts never write one record.

Alternatives considered:
- **Version the TS `genie … --json` payloads instead.** Lost: TS is what v7 replaces; versioning it is the glue the owner asked not to grow.
- **Keep runs in genie-dsh's `genie.json`.** Lost: a second state per host, invisible to Herdr and to `genie-rs list`.
- **Runs as new `TaskEvent` kinds.** Lost: a task has many runs, and the task state machine (`crates/genie-tasks/src/state.rs`) would gain states that are not lifecycle states.
- **Import history through `run end`.** Lost: `run end` verifies against git, which fails or lies once the copy is gone; an import records what was reported.
- **A long-lived engine process the host talks to.** Lost: zero-daemon (v7-tasks `:63`).
- **genie-dsh links the crate through N-API.** Deferred: the Part embedding is the path the owner chose for Unfold; a native addon is a second one. Trigger: process spawn cost measured over 50 ms per call on the Desktop.
- **genie-dsh downloads the binary itself, or per-platform npm packages** (the other Q-B1 options). Lost: owner Q-B1 chose the Desktop, which already runs a sha256-verified download for Herdr.

**TS→Rust compatibility.** Builds on existing Rust (`genie-tasks`, `genie-rs`, `genie-part`'s schema idea) and advances v7: the binding policy, the copy routine, the classification, the import and the DDL move into Rust. The only JS kept is the genie-dsh adapter (deliverable 9), which v7 keeps as the DSH composition layer (R1: composition lives in Automagik plugins). The phase-1 JS copy path is deleted by deliverable 9's dated trigger.

## Simplicity Case

- **Simplest complete design:** one id and one capability list on existing JSON, four new verbs (`host`, `project`, `init`, `run`), two new tables, one shared DDL file.
- **Added machinery:** `v7_runs` (the host's sessions need a record that is not a task); `host` (version drift is demonstrated: 0.1.4 pinned, 0.2.3 running); `init` (a Bot host cannot run TS to create the file); `run import` (history must survive without its copies); a generation per `run end` (duplicate and stale turn ends exist, C18).
- **Deferred until measured:** an event stream, an N-API binding, a run snapshot table (triggers above; snapshots at 1M run events per repository).
- **Complexity removed:** `genie.json` as a state store, `FETCH_HEAD` parsing in JS, two copies of the branch policy, two copies of the DDL, two git sequences for two modes.

## Decisions

| # | Decision | Rationale | Source |
|---|----------|-----------|--------|
| 1 | The host contract is `genie-rs … --json` carrying `schema: "genie-host/v1"`, checked by capability | CLI stays the state core; no daemon, no MCP; a name alone cannot tell a host which feature exists | R1, v7-tasks `:63-64`, review B |
| 2 | The run is an engine record keyed by the host's session id, with one executor (`host`) and one writer (the engine) | One source for sidebar, board and Genie's tools; two hosts may code (Q-E1 (a)) | owner 2026-12-06, owner Q-E1 |
| 3 | Copy mode and worktree mode share one `isolate` routine; they differ only in target dir and final step | The incidents came from two divergent git sequences | I-a, I-b, `start.rs:227-266`, council 2026-12-06 |
| 4 | Branch policy lives in Rust, pinned to `genie context` by a parity test | Three copies today (TS, JS, none in Rust) | `binding.js:1-7` |
| 5 | Q-B1, decided by the owner, 2026-12-06: the Desktop distributes `genie-rs`, pinned by version and platform, with rollback; a project-local binary never silently replaces the trusted one | The Desktop already runs a verified download; a project must not choose the engine that writes its state | owner Q-B1 |
| 6 | Q-B2, decided by the owner, 2026-12-06: Rust creates `genie.db` only through an explicit `init`, from a DDL file shared with TS, never as a side effect of listing the board | Removes D4's cause instead of working around it, without surprising writes | owner Q-B2, v7-tasks D4 |
| 7 | Import is its own operation: no git, the reported result kept as reported, keyed by a stable origin, resumable | A removed copy cannot be re-verified; an interrupted load must not duplicate | review B |

## Owner questions

- **Q-B1 — how `genie-rs` reaches a Desktop.** Answered (a), decided by the owner, 2026-12-06: the Desktop distributes it with a pinned version and platform and a rollback (B-A1, deliverable 9).
- **Q-B2 — may Rust create `genie.db`?** Answered yes, decided by the owner, 2026-12-06: through an explicit `init` only (deliverable 8).

## Risks & Assumptions

| # | Risk | Severity | Mitigation |
|---|------|----------|------------|
| 1 | B-A1 slips, so Desktops run without the engine | High | Phase 1's JS path covers grants until the dated removal; engine-opened runs read `unavailable`, never written by JS |
| 2 | The shared DDL file changes the TS init path | Medium | Text import of the same bytes; existing TS init, import `--replace` and doctor tests run unchanged (v7-tasks T9 pattern) |
| 3 | A host on v1 meets a binary that only prints v2, or lacks a capability | Low | `host` lists every major and capability; the host disables only that feature and names the fix |
| 4 | Process spawn per call on a busy Desktop | Low | Reads are one short process; trigger for N-API in Approach |
| 5 | The two modes start needing mode-specific logic | Medium | The council's exit trigger (`genie-v7-genie-role` Q-E1): reopen toward Q-E1 (b) |

## Success Criteria

Each criterion fails on dev 96ed73b and passes after this wish.

- [ ] **T1 schema id and consumers:** every object printed by `host`, `project`, `list`, `status`, `run list` carries `schema: "genie-host/v1"` and its `kind`; renaming any golden field fails the test; genie-herdr's released parser reads the new output unchanged; an empty project gives `db: "missing"` and empty lists; a v2 payload is refused by name; no payload carries a remote URL. **Proof:** `crates/genie-rs/tests/host_v1.rs`, `plugins/genie-herdr/data.test.ts`.
- [ ] **T2 handshake and trusted binary:** genie-dsh with a fake binary whose `host` prints only `genie-host/v2` refuses it and names the fix; one that lacks `run.import` disables only the import; a binary whose version differs from the Desktop's pin, or a project's `target/release/genie-rs`, is not used unless the user set it; with no binary it uses the JS path and says so once. **Proof:** `plugins/genie-dsh/test/engine.test.js`.
- [ ] **T3 project parity:** on three fixtures (local `dev`; no `dev` with `origin/HEAD`; no remote) `genie-rs project --json` gives the same branch as `genie context`'s wishless payload, `remote` is the remote's name, and `remote_display` drops `user:token@`. **Proof:** `crates/genie-tasks/tests/project.rs`, `src/term-commands/context.test.ts`.
- [ ] **T4 copy mode, both modes:** one parameterized suite runs `genie-v7-copy-isolation` engine-common cases C1–C14 against `genie-rs start` in worktree mode and in copy mode; each start records one `created` task event and one `opened` run with its `mode`; a plain `git push` fails in both modes; a DSH copy start and a Herdr worktree start on the same project and `genie.db`, at once, both succeed with distinct tasks and runs and no lost event. **Proof:** `crates/genie-tasks/tests/isolate.rs`.
- [ ] **T5 runs:** `run open` then `run end --turn done --generation 1` on a copy with 2 commits yields `outcome: local-only`, `ahead: 2`, the project's branch at the copy's head; the same `run end` repeated adds no event; a crash injected after the bring-back fetch and before the `ended` transaction, then the same `run end` again, gives exactly one `ended` event and the same result; a probe holding a second connection shows no git process runs while the write lock is held; 32 parallel `run end` on distinct runs lose nothing. **Proof:** `crates/genie-tasks/tests/runs.rs`.
- [ ] **T6 explicit init, both orders:** Rust `init` then every TS task/board/doctor test, and TS init then every Rust verb, both pass; `roadmap.json` gains no `v7_` row; `list`, `run list` and `designs` on a project with no `genie.db` leave it absent; `init` on an earlier TS database with tasks keeps every row; two `init` and one TS open at once leave one valid file; a file at a newer version is refused byte-identical. **Proof:** `crates/genie-tasks/tests/init.rs`, `src/term-commands/v5-task.test.ts`.
- [ ] **T7 import without git:** a `genie.json` with three v2 wishes, their copies already removed, is imported into three runs with the reported outcomes and origin keys; the load is interrupted after the first import and resumed, ending with three runs, not four; a second load imports nothing; `genie.json.v2.bak` exists; the project's and the store's `for-each-ref` output is byte-identical before and after, and no git process ran. **Proof:** `plugins/genie-dsh/test/engine.test.js`, `crates/genie-tasks/tests/runs.rs`.

## Review deltas

The FIX-FIRST design review of 576f9dc asked for these changes; each replaced the earlier text where it stood.

- **Import without git** (stable origin, result as reported, resumable; distinct from `run end`): deliverable 10, Decision 7, Approach alternatives; T7.
- **One writer per run, no JS fallback writer:** deliverables 6 and 9, Decision 2, OUT; T2.
- **Retry, crash between git and SQLite, git outside the transaction:** deliverable 7; T5.
- **Contract:** `remote` as an alias, no URL exported (deliverable 3); consumer, empty-project and incompatible-version fixtures (deliverable 1); capabilities, not only the name (deliverable 2, Decision 1); T1–T3.
- **Turn generation for C18:** deliverable 7.
- **Q-B1 and Q-B2 as decided:** deliverables 8–9, B-A1, Decisions 5–6, Owner questions; T2, T6 (earlier TS database, concurrent open, future version untouched).
- **Q-E1 (a) and its council conditions** (one routine, both modes in one suite, concurrent start, push lockout in both modes, mode-neutral definitions, `mode` exposed, dated JS removal and `genie.json` v2 kept until rollback closes, both dates proposed, pending owner): deliverables 4–6, 9–10; T4.

## Next Step

After an independent design review returns SHIP, persist the evidence below and verify its content digest before running `wish`. B-A1 needs its own design review in the automagik repository before deliverable 9 depends on it.

<!-- genie-design-review:start -->
## Design Review Evidence

- **Status:** awaiting independent design review (revised after review of 576f9dc)
- **Verdict:** PENDING
- **Reviewed content SHA-256:** PENDING
- **Reviewer:** PENDING
- **Reviewed at:** PENDING
<!-- genie-design-review:end -->
