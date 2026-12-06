# Design: Genie v7 host contract — one versioned JSON contract a host reads and writes for projects, tasks, runs and the board

| Field | Value |
|-------|-------|
| **Slug** | `genie-v7-host-contract` |
| **Date** | 2026-12-06 |
| **WRS** | 70/100 (the design author's estimate: the resources and verbs are settled against the code; Q-B1 binary delivery and Q-B2 `init` are open owner questions) |
| **Size** | G · one wish, three groups: (1) `genie-host/v1` on the read verbs plus `host` and `project`, (2) `v7_runs` and the run verbs, (3) copy mode in `genie-rs start` and genie-dsh switching to it (Assumed by the design author) |
| **Phase** | 2 of the Automagik-host program, after `genie-v7-copy-isolation` |

<!-- Source: a backticked path in this repository at origin/dev 96ed73b (2026-11-21), a path prefixed `automagik@bde6fed:` for the Automagik repository, an incident id I-a..I-f (recorded in `.genie/brainstorms/genie-v7-copy-isolation/DESIGN.md`), "owner 2026-12-06" for the owner's direction, or a carried decision of a linked design (v7-tasks D1..D10, R1-n); other words in the cell are prose. -->

## Problem

The owner decided on 2026-12-06 that Automagik consumes the Genie v7 engine as a first-class interface, with board, state and runs shown natively, instead of TS glue that dies in v7. No such interface exists: every host reads Genie through a different, mostly unversioned shape, and the Desktop's own Genie path never reaches the engine at all.

- **genie-dsh keeps a second state.** Wishes live in `<team home>/genie.json`, written by the plugin (`plugins/genie-dsh/src/host/genie.js:541-620`), with no task id, no `genie.db` row and no engine call (imports at `genie.js:13-40`).
- **dsh-genie-board reads TS cards.** It shells to `genie board … --json` and `genie task …` (`plugins/dsh-genie-board/src/service.ts:35-50`, `:140-159`), whose aggregate is `schemaVersion: 1` (`src/term-commands/v5-board.ts:489`), found as a `genie` binary on a directory list (`plugins/dsh-genie-board/src/process.ts:59`). It sees neither v7 tasks nor wishes.
- **genie-herdr reads v7 tasks unversioned.** `genie-rs list --json` (`crates/genie-rs/src/lib.rs:176-200`) carries no schema id; a renamed field breaks a mod silently.
- **The only versioned payload is `genie context`** (`{"version":1,…}`, `src/term-commands/context.ts:13-16`, `:74`), and it is TS, which v7 replaces.
- **No binary on a Bot host.** `genie` is not guaranteed on PATH there (`.genie/brainstorms/genie-v7-foundations/DESIGN.md:52`); `genie-rs` is found by `GENIE_RS_BIN`, then `<GENIE_HOME>/plugins/genie-rs/bin/genie-rs`, then a checkout build (`src/term-commands/v5-task.ts:820-835`), none of which a Desktop install provides.
- **Rust cannot start a project's state.** Rust never creates `genie.db` and refuses one at `user_version = 0` (v7-tasks D4, `.genie/brainstorms/genie-v7-tasks/DESIGN.md:26`), so a host project that never ran `genie task list` can hold no task, and a Bot host has no `genie` to run it.
- **Host and plugin drift unchecked.** Automagik pins genie-dsh 0.1.4 (`automagik@bde6fed:apps/welcome-dsh/package.json:79-83`) while its profile runs 0.2.3; nothing tells either side which contract the other speaks.

## Scope

### IN

| # | Deliverable | Files changed | Source |
|---|-------------|---------------|--------|
| 1 | **`genie-host/v1`, the contract id.** Every JSON object a host-facing verb prints carries `"schema": "genie-host/v1"` and `"kind"` (`host`, `project`, `task`, `run`, `event`), modelled on `genie-part`'s `SCHEMA = "rth-part/v1"` (`crates/genie-part/src/lib.rs:14`). Additive changes keep v1; a removed or retyped field is v2, and a binary prints every major it can still emit. Golden files pin each kind. | `crates/genie-rs/src/lib.rs`, `crates/genie-rs/src/host.rs` (new), `crates/genie-rs/tests/fixtures/host-v1/*.json` (new), `crates/genie-rs/tests/host_v1.rs` (new) | owner 2026-12-06, R1-24 |
| 2 | **`genie-rs host --json`, the handshake.** `{schema, kind:"host", version, contracts:["genie-host/v1"], verbs:[…], lanes:["Working","Review","Merged","Closed"], run_kinds:[…], run_outcomes:[…]}`. A host calls it once per load and refuses, with one line naming the fix, a binary that lacks its major. | `crates/genie-rs/src/host.rs` (new) | `crates/genie-tasks/src/state.rs` |
| 3 | **`genie-rs project --project <p> --json`.** `{schema, kind:"project", path (realpath), remote, remote_display, repo_slug, base, base_source: "dev"\|"origin-head"\|"local", db: "ready"\|"missing"}`. The branch policy moves here from `plugins/genie-dsh/src/host/binding.js:149-200` (itself a copy of `genie context`); a parity test pins it to `genie context`'s wishless payload on the same fixtures. `remote_display` drops http(s) userinfo as `binding.js:18` does. | `crates/genie-tasks/src/project.rs` (new), `crates/genie-rs/src/host.rs` (new) | `src/lib/v5/base-state.ts`, foundations row 1 |
| 4 | **`task`, the existing read verbs, versioned.** `list --json` and `status <id> --json` add `schema`, `kind:"task"`, `mode` (`worktree`, `copy` or null) and `runs` (run ids, newest first). Every current field stays (`lib.rs:176-200`), so genie-herdr keeps working. | `crates/genie-rs/src/lib.rs` | `.genie/brainstorms/genie-v7-board/DESIGN.md` row 1 |
| 5 | **Copy mode in `genie-rs start`.** `genie-rs start (<id> \| --title <t>) --lead <bot> --copy <dir> --store <dir> [--given <branch>…]` runs one `isolate` routine in `genie-tasks`: the base fetch into a private ref of the target git dir (main checkout for worktree mode, store for copy mode; remote passed through `GIT_CONFIG_*`, never argv), only the named branches, then `worktree add` or an alternates copy with the push lockout. It is `genie-v7-copy-isolation`'s sequence, and that design's engine-common cases C1–C14 (`tests/copy-isolation/cases.tsv` and its fixtures) run against it unchanged; its race case C15 and adapter cases C16–C19 stay with genie-dsh. Output adds `mode`, `copy`, `run`. | `crates/genie-tasks/src/start.rs`, `crates/genie-tasks/src/isolate.rs` (new), `crates/genie-tasks/tests/isolate.rs` (new) | `crates/genie-tasks/src/start.rs:227-266`, I-a, I-b, I-c |
| 6 | **Runs: `v7_run_events` and `v7_runs`.** A run is one agent session working on a task (a wish, a review, a council, a repair). Append-only `v7_run_events` (`opened`, `ended`, `messaged`, `resumed`) and derived `v7_runs` `{run, task_key, host ("dsh", "herdr", "cli"), session, run_kind, started_at, ended_at, outcome, error, branch, base_sha, head_sha, ahead, copy, worktree, result}`, one `BEGIN IMMEDIATE` per event, as `v7_task_events` (v7-tasks row 3). `result` is a small JSON object (`verdict`, `artifact`, `digest`, `summary`) that `genie-v7-host-surfaces` renders. Outcomes are the genie-dsh words: `working`, `local-only`, `no-change`, `copy-only`, `stopped`, `failed`, `lost`. | `crates/genie-tasks/src/schema.sql`, `crates/genie-tasks/src/runs.rs` (new), `crates/genie-tasks/src/store.rs` | `plugins/genie-dsh/src/host/wishes.js:21`, v7-tasks D4 |
| 7 | **Run verbs.** `genie-rs run open <task> --host <h> --session <id> --kind <k>`; `genie-rs run end <run> --turn <done\|stopped\|failed\|lost>`, which does the counting, the verified bring-back and the outcome in Rust (the port of `classify`, `genie.js:646-695`, with `genie-v7-copy-isolation` deliverables 5–7) and prints the run; `genie-rs run list --project <p> [--task <id>] --json`. Exit 0/1/2 and stderr as every verb (v7-tasks row 6). | `crates/genie-rs/src/lib.rs`, `crates/genie-tasks/src/runs.rs` (new) | `genie.js:646-695` |
| 8 | **`genie-rs init --project <p>`, from one shared schema file.** The TS DDL (`src/lib/v5/genie-db.ts:719-830` and its additive backfills) moves verbatim into `schema/genie-db.sql`, read by TS as a text import and by Rust with `include_str!`; `init` creates `genie.db` exactly as TS would, at the same `user_version`. A T9-style test opens a Rust-made file with every TS verb and a TS-made one with every Rust verb. This retires v7-tasks D4's "Rust never creates `genie.db`" by removing its cause (two DDL copies), and is the first slice of the deferred card migration (`.genie/brainstorms/genie-v7-tasks/DESIGN.md:39`). Owner question Q-B2. | `schema/genie-db.sql` (new), `src/lib/v5/genie-db.ts`, `crates/genie-tasks/src/store.rs`, `crates/genie-rs/src/lib.rs` | v7-tasks D4, `src/lib/v5/genie-db.ts` |
| 9 | **genie-dsh speaks the contract.** It resolves `genie-rs` as the TS front door does, `GENIE_RS_BIN` then `<GENIE_HOME>/plugins/genie-rs/bin/genie-rs`, plus the delivery chosen in Q-B1; calls `host` once per load; and, when the binary answers v1, grants through `start --copy`, ends through `run end`, and lists through `run list`. With no binary it keeps phase 1's JS path and says so once in Genie's chat; that fallback is removed when Q-B1's channel ships. `genie.json` v2 entries are imported once into `v7_runs` (`run open` + `run end` with the recorded outcome), then `genie.json` keeps only `{run, sessionId}` pointers. | `plugins/genie-dsh/src/host/engine.js` (new), `plugins/genie-dsh/src/host/genie.js`, `plugins/genie-dsh/README.md` (host contract table), `plugins/genie-dsh/test/engine.test.js` (new) | foundations `:52`, `src/term-commands/v5-task.ts:820-835` |

### OUT

- **An MCP server, an HTTP or IPC endpoint, or a daemon.** Rejected by v7-tasks (`.genie/brainstorms/genie-v7-tasks/DESIGN.md:63-64`); the CLI JSON is the contract and `genie-part`'s `Part::call` is the later in-process embedding of the same documents (Source: R1-24, v7-tasks D6).
- **An event stream verb** (`events --since <seq>`). Hosts re-read `list`/`run list` on their own turn-end events. Trigger: a `list --json` over 200 ms on a host's largest project (Source: v7-tasks Simplicity Case).
- **Porting the TS card verbs** (`genie task create|move|comment…`) beyond the shared DDL. Trigger: Q-B2 answered and this wish merged (Source: `.genie/brainstorms/genie-v7-tasks/DESIGN.md:39`).
- **Messaging and resuming runs:** `genie-v7-run-messages` writes `messaged`/`resumed` events through this contract (Source: I-d).
- **Rendering:** `genie-v7-host-surfaces` (Source: owner 2026-12-06).

## Approach

The v7 decisions already fix the shape: the CLI stays the state core and plugin code lives in this repository (R1, `.genie/INDEX.md:20`); Genie owns the task record, branch, worktree and lead (v7-tasks D1, `:90`); every crate is a library first (`:55`); no daemon, no MCP-as-part (`:63-64`). So the host contract is the JSON `genie-rs` already prints, given an id and a version, completed with the two resources a host needs and the engine lacks: the project binding and the run.

A run is the missing noun. The engine records tasks (created → opened → merged/closed), but a Desktop shows sessions: a wish thread, a review, a repair, each with an outcome. Making the run an engine record, keyed to the host's session id, is what lets the sidebar, the board and Genie's own tools read one source.

Alternatives considered:
- **Version the TS `genie … --json` payloads instead.** Lost: TS is what v7 replaces; versioning it is the glue the owner asked not to grow.
- **Keep runs in genie-dsh's `genie.json`.** Lost: a second state per host, invisible to Herdr and to `genie-rs list`.
- **Runs as new `TaskEvent` kinds.** Lost: a task has many runs, and the task state machine (`crates/genie-tasks/src/state.rs`) would gain states that are not lifecycle states.
- **A long-lived engine process the host talks to.** Lost: zero-daemon (v7-tasks `:63`).
- **genie-dsh links the crate through N-API.** Deferred: the Part embedding is the path the owner chose for Unfold; a native addon is a second one. Trigger: process spawn cost measured over 50 ms per call on the Desktop.

**TS→Rust compatibility.** Builds on existing Rust (`genie-tasks`, `genie-rs`, `genie-part`'s schema idea) and advances v7: the binding policy, the copy routine, the classification and the DDL move into Rust. The only JS kept is the genie-dsh adapter (deliverable 9), which v7 keeps as the DSH composition layer (R1: composition lives in Automagik plugins). The phase-1 JS copy path is deleted by deliverable 9 once Q-B1 ships.

## Simplicity Case

- **Simplest complete design:** one id on existing JSON, three new verbs (`host`, `project`, `run`), two new tables, one shared DDL file.
- **Added machinery:** `v7_runs` (the host's sessions need a record that is not a task); `host` (version drift is demonstrated: 0.1.4 pinned, 0.2.3 running); `init` (a Bot host cannot run TS to create the file).
- **Deferred until measured:** an event stream, an N-API binding, a run snapshot table (triggers above; snapshots at 1M run events per repository).
- **Complexity removed:** `genie.json` as a state store, `FETCH_HEAD` parsing in JS, two copies of the branch policy, two copies of the DDL.

## Decisions

| # | Decision | Rationale | Source |
|---|----------|-----------|--------|
| 1 | The host contract is `genie-rs … --json` carrying `schema: "genie-host/v1"` | CLI stays the state core; no daemon, no MCP | R1, v7-tasks `:63-64` |
| 2 | The run is an engine record keyed by the host's session id | One source for sidebar, board and Genie's tools | owner 2026-12-06 |
| 3 | Copy mode and worktree mode share one `isolate` routine | The incidents came from two divergent git sequences | I-a, I-b, `start.rs:227-266` |
| 4 | Branch policy lives in Rust, pinned to `genie context` by a parity test | Three copies today (TS, JS, none in Rust) | `binding.js:1-7` |
| 5 | Q-B2 (pending): Rust may create `genie.db` from a DDL file shared with TS | Removes D4's cause instead of working around it | v7-tasks D4 |

## Risks & Assumptions

| # | Risk | Severity | Mitigation |
|---|------|----------|------------|
| 1 | Q-B1 open: how `genie-rs` reaches a Desktop install. Options: (a) the Desktop downloads and verifies the genie payload as it already downloads builds for `genie desktop` (`automagik@bde6fed:apps/desktop/src/dsh.js:6`, `:617-621`) and sets `GENIE_RS_BIN`; (b) per-platform optional npm packages beside genie-dsh; (c) genie-dsh downloads the signed release tarball on first use. Author's recommendation: (a), the one channel that already verifies signatures | High | Until answered, genie-dsh keeps phase 1's JS path (deliverable 9) |
| 2 | The shared DDL file changes the TS init path | Medium | Text import of the same bytes; existing TS init, import `--replace` and doctor tests run unchanged (v7-tasks T9 pattern) |
| 3 | A host on v1 meets a binary that only prints v2 | Low | `host` lists every major it emits; the host's refusal names the fix |
| 4 | Process spawn per call on a busy Desktop | Low | Reads are one short process; trigger for N-API in Approach |

## Success Criteria

Each criterion fails on dev 96ed73b and passes after this wish.

- [ ] **T1 schema id:** every object printed by `host`, `project`, `list`, `status`, `run list` carries `schema: "genie-host/v1"` and its `kind`; renaming any golden field fails the test. **Proof:** `crates/genie-rs/tests/host_v1.rs`.
- [ ] **T2 handshake:** genie-dsh with a fake binary whose `host` prints only `genie-host/v2` refuses to use it and names the fix; with no binary it uses the JS path and says so once. **Proof:** `plugins/genie-dsh/test/engine.test.js`.
- [ ] **T3 project parity:** on three fixtures (local `dev`; no `dev` with `origin/HEAD`; no remote) `genie-rs project --json` gives the same branch as `genie context`'s wishless payload, and `remote_display` drops `user:token@`. **Proof:** `crates/genie-tasks/tests/project.rs`, `src/term-commands/context.test.ts`.
- [ ] **T4 copy mode:** `genie-rs start --title t --lead b --copy <dir> --store <dir>` passes `genie-v7-copy-isolation` engine-common cases C1–C14 and records one `created` task event and one `opened` run. **Proof:** `crates/genie-tasks/tests/isolate.rs`.
- [ ] **T5 runs:** `run open` then `run end --turn done` on a copy with 2 commits yields `outcome: local-only`, `ahead: 2`, the project's branch at the copy's head; 32 parallel `run end` on distinct runs lose nothing. **Proof:** `crates/genie-tasks/tests/runs.rs`.
- [ ] **T6 init both orders:** Rust `init` then every TS task/board/doctor test, and TS init then every Rust verb, both pass; `roadmap.json` gains no `v7_` row. **Proof:** `crates/genie-tasks/tests/init.rs`, `src/term-commands/v5-task.test.ts`.
- [ ] **T7 import:** a `genie.json` with three v2 wishes is imported once into three runs with the same outcomes; a second load imports nothing. **Proof:** `plugins/genie-dsh/test/engine.test.js`.

## Next Step

After an independent design review returns SHIP, persist the evidence below and verify its content digest before running `wish`.

<!-- genie-design-review:start -->
## Design Review Evidence

- **Verdict:** PENDING
- **Reviewed content SHA-256:** PENDING
- **Reviewer:** PENDING
- **Reviewed at:** PENDING
<!-- genie-design-review:end -->
