# Design: Genie v7 run messages — Bots message, list and resume runs with true provenance

| Field | Value |
|-------|-------|
| **Slug** | `genie-v7-run-messages` |
| **Date** | 2026-12-06 |
| **WRS** | 70/100 (the design author's estimate: the genie half is settled; the Automagik half is a contract here and its own RFC in the automagik repository, with Q-C1 and Q-C2 open) |
| **Size** | M · one genie wish (genie-dsh tools and run events) plus three Automagik deliverables with a contract, built in the automagik repository first (Assumed by the design author) |
| **Phase** | 3 of the Automagik-host program, after `genie-v7-host-contract` |

<!-- Source: a backticked path in this repository at origin/dev 96ed73b (2026-11-21), a path prefixed `automagik@bde6fed:` for the Automagik repository, an incident id I-a..I-f (recorded in `.genie/brainstorms/genie-v7-copy-isolation/DESIGN.md`), "owner 2026-12-06" for the owner's direction, or a carried decision of a linked design; other words in the cell are prose. -->

## Problem

Once a wish runs, no Bot can talk to it: only the human can, by typing in its thread, and the host records every input to a task as the user's. On 2026-12-05 a peer Bot that needed to steer a wish typed into the app through desktop control as if it were the human (I-d), and the Automagik project's Genie, unable to follow up on its own runs, replaced wishes with isolated clones and subagents the sidebar never shows (I-e). Without true provenance, the transcript cannot say who asked for what, and the owner's "runs visible in the sidebar" direction (owner 2026-12-06) has nothing to steer them with.

**Evidence.**
- **Every task input is "user".** `startTask` creates the brief with `source: { kind: 'user' }`, commented "the instructions arrive as the user's" (`automagik@bde6fed:apps/bots-dsh/src/host/agents.js:1197-1199`); a Bot session's first message is posted the same way (`agents.js:1447`), and so is a resume continuation (`automagik@bde6fed:apps/bots-dsh/src/host/resume.js:1333-1334`). A human's typed message carries `kind: 'user'` plus an `rpcId` (`automagik@bde6fed:apps/bots-dsh/src/host/agent-access.js:571-576`).
- **No Bot route into a task.** `message_bot` takes a Bot id or name (`automagik@bde6fed:apps/bots-dsh/src/host/tools.js:299-303`); DSH's `send_message` reaches only the caller's own subagent tree; `grant_wish` always opens a new copy and thread (`plugins/genie-dsh/src/host/genie.js:801-841`), including a follow-up scoped by `branches`.
- **One report, then silence.** A task's last words go to the Bot that asked once, at its first turn end (`agents.js:1350`); genie-dsh classifies once (`genie.js:716-726`, `plugins/genie-dsh/src/host/wishes.js:48-51`).
- **Nothing to list or resume.** The plugin's host contract has no member that appends to a session (`plugins/genie-dsh/README.md:176-198`), and Genie has no tool that lists its runs (phase 1 adds `list_wishes`, `genie-v7-copy-isolation` deliverable 8).
- **Resumption after a reload** has already failed once: a reload left the ACP bridge bound to the old Session and every tool call answered `BRIDGE_NO_STEP` (I-f, fixed in Automagik on a local branch).

## Scope

### IN — Automagik deliverables (the automagik repository's RFC; recorded here as the contract)

| # | Deliverable | Files changed | Source |
|---|-------------|---------------|--------|
| A1 | **`rt.messageTask({ sessionId, text, from })`.** Appends one message to an existing task Session with `source: { kind: 'bot', botId, via }` (`via` the plugin id, e.g. `genie-dsh`), never `kind: 'user'`, and never an `rpcId`. A working task reads it at its next step; an idle or ended one starts a new turn (the cold resume a typed message gets today). Refused, with a reason the tool can repeat, when `from.botId` is not the Bot that started the task (`task.from`) or the task's Session is gone. Returns `{ delivered: true, turn: 'running' \| 'started' }`. Plugins feature-detect it. | `automagik:apps/bots-dsh/src/host/agents.js`, `automagik:apps/bots-dsh/src/host/extend.js` | I-d, `automagik@bde6fed:apps/bots-dsh/src/host/agents.js:1350` |
| A2 | **A report per message.** A turn started or steered by A1 reports its last words to `from.botId` when it ends, as the first turn does today, not only once per task. | `automagik:apps/bots-dsh/src/host/agents.js` | `agents.js:1350` |
| A3 | **Provenance shown and audited.** The transcript draws a `kind: 'bot'` message with the sender's name and color, never as the user's bubble; `agent-audit.jsonl` records `{ sessionId, from, via, at }`. Desktop control typing into a Bot's own task thread is out of policy for Bots and the audit names it when it is seen. | `automagik:apps/bots-dsh/src/client/*`, `automagik:apps/bots-dsh/src/host/agent-access.js` | I-d |

### IN — genie deliverables (this repository)

| # | Deliverable | Files changed | Source |
|---|-------------|---------------|--------|
| 1 | **`list_runs` (Genie only).** Replaces phase 1's `list_wishes`: this Genie's runs from `genie-rs run list --project <p> --json` (`genie-v7-host-contract` deliverable 7), newest first, each `{run, task, kind, title, state, words, error, branch, copy, sessionId, startedAt, endedAt}`. With no engine binary it reads `genie.json` as phase 1 does. | `plugins/genie-dsh/src/host/runs.js` (new), `plugins/genie-dsh/src/host/genie.js` | I-e |
| 2 | **`message_run { run, text }`.** Calls A1 with `from = { botId: <calling Genie>, via: 'genie-dsh' }`, then records a `messaged` run event (`genie-rs run event <run> messaged`). Without A1 it refuses: "This Automagik cannot pass a message to a running wish yet. Ask the user to type it in the wish's thread, and say it comes from you." It never falls back to anything that writes as the user. | `plugins/genie-dsh/src/host/runs.js` (new) | I-d |
| 3 | **`resume_run { run, text }`.** An ended run continues in the same Session and the same copy: A1 starts the turn, the run returns to `working` with a `resumed` event, and its next end runs the full bring-back again (`genie-rs run end`). A copy the reaper already removed is re-made from the brought-back branch through `genie-rs start --copy … --given <branch>`, and the run says so. The reaper keeps a copy while its run is resumable: until its branch merges or closes, or for 7 days after its last end, whichever is first. | `plugins/genie-dsh/src/host/runs.js` (new), `plugins/genie-dsh/src/host/reap.js`, `plugins/genie-dsh/src/host/reap-gates.js` | `plugins/genie-dsh/src/host/reap.js:9`, `:276-281` |
| 4 | **Every turn end of a run is an end.** The live listener settles a run on each `turn/end` of its Session, not only while `awaitsEnd` holds, so messages and resumes are brought back (extends `genie-v7-copy-isolation` deliverable 7 to runs). | `plugins/genie-dsh/src/host/genie.js`, `plugins/genie-dsh/src/host/wishes.js` | `genie.js:716-726` |
| 5 | **Rules.** Genie's instructions gain: follow up on a running or ended wish with `message_run` or `resume_run`, never a new wish for the same work; never type into the app or use desktop control to speak for the user. The brief tells a run that a `bot` message comes from Genie, not from the user. | `plugins/genie-dsh/src/host/genie.js` (`GENIE_RULES` `:49-57`, `wishBrief` `:167`) | I-d, I-e |
| 6 | **Run events in the engine.** `genie-rs run event <run> messaged\|resumed --from <bot>` appends to `v7_run_events` (`genie-v7-host-contract` deliverable 6); `run list` shows the count and the last sender. No message text is stored in the engine; the Session holds it. | `crates/genie-tasks/src/runs.rs`, `crates/genie-rs/src/lib.rs` | v7-tasks D4 |

### OUT

- **Messaging runs of another Genie or another Bot's tasks.** A1 refuses them; widening is an Automagik permission question (Q-C2) (Source: `automagik@bde6fed:apps/bots-dsh/src/host/agents.js`).
- **Changing `startTask`'s own brief to `kind: 'bot'`.** DSH's turn loop reads every input's source (`agents.js:1197`), so this needs a DSH compatibility answer first: Q-C1, owned by the Automagik RFC (Source: `agents.js:1197-1199`).
- **A Live seat for runs:** `genie-v7-brainstorm-team` A2 and `genie-v7-host-surfaces` (Source: `.genie/brainstorms/genie-v7-brainstorm-team/DESIGN.md`).
- **Herdr workers.** A Herdr run is messaged through Herdr's own panes; `run event` records it the same way. Trigger: Q-E1 picks option (b) in `genie-v7-genie-role` (Source: `.genie/brainstorms/genie-v7-board/DESIGN.md`).

## Approach

Split by ownership. Delivering a message into a Session, its provenance and its report are host facts, so they belong to Automagik: one primitive, `rt.messageTask`, feature-detected the way genie-dsh already guards optional members (`plugins/genie-dsh/README.md:168-198`). Which runs exist, their outcome and their history are engine facts, so they belong to `v7_runs`. The genie-dsh tools are the thin adapter between them, which R1 keeps in this repository (`.genie/INDEX.md:20`).

Alternatives considered:
- **Use `message_bot` with a run as target.** Lost: a run is not a Bot; overloading `to` hides the provenance difference and the permission rule.
- **A `grant_wish` follow-up for every message.** Lost: a new copy and thread per message, and no shared context; that is today's behaviour and the cause of I-e.
- **Write the message as the user, with a prefix.** Lost: false provenance is the incident (I-d), whatever the prefix says.
- **Desktop control as a stopgap.** Lost for the same reason, and A3 audits it.

**TS→Rust compatibility.** The engine half (deliverable 6) builds on the run tables of `genie-v7-host-contract`. The genie-dsh tools are host-adapter JS that v7 keeps (composition lives in Automagik plugins, R1); none of it is glue that a Rust piece replaces. The Automagik half is not Genie code.

## Simplicity Case

- **Simplest complete design:** one host primitive, three tools, two event kinds.
- **Added machinery:** the resumable-copy hold in the reaper (resume needs the copy; I-e shows that losing context is what pushed Genie to clones); per-message reports (A2), without which a resumed run is silent again.
- **Deferred until measured:** cross-Bot messaging (Q-C2), message text in the engine (trigger: a host that cannot read its Sessions).
- **Complexity removed:** desktop-control impersonation, new copies for follow-ups, `list_wishes` as a separate tool.

## Decisions

| # | Decision | Rationale | Source |
|---|----------|-----------|--------|
| 1 | A Bot's message to a run is `kind: 'bot'` with the sender's id; never `user` | Provenance is the defect | I-d |
| 2 | Only the Bot that started a task may message or resume it | Smallest rule that covers Genie and its runs | `agents.js:1350` (`task.from`) |
| 3 | No fallback that writes as the user | A refusal the user can act on beats a false record | I-d |
| 4 | Resume keeps the same Session and copy when they exist | Context and work stay in one place | I-e |

## Risks & Assumptions

| # | Risk | Severity | Mitigation |
|---|------|----------|------------|
| 1 | The Automagik half slips, leaving the genie tools refusing | Medium | `list_runs` and the refusals ship anyway and are useful; A1 is small and feature-detected |
| 2 | Resume after a host reload hits a stale bridge (I-f class) | Medium | T5 runs resume across a simulated reload; the Automagik RFC carries the bridge rebind test |
| 3 | Q-C1 open: should the brief itself move off `kind: 'user'`? | Medium | Out of this wish; recorded for the Automagik RFC |
| 4 | Held copies count against the 8-copy limit (`reap.js:9`) | Low | The hold ends at merge, close or 7 days; the refusal names held copies separately |

## Success Criteria

Each criterion fails on dev 96ed73b (no tool, or a `user` record) and passes after.

- [ ] **T1 provenance:** with a fake team that implements A1, `message_run` adds one Session message whose `source` is `{ kind: 'bot', botId: <genie>, via: 'genie-dsh' }`, and no message with `kind: 'user'` is added. **Proof:** `plugins/genie-dsh/test/runs.test.js` (new).
- [ ] **T2 no impersonation fallback:** without A1, `message_run` returns the refusal sentence and the fake team records no message at all. **Proof:** `plugins/genie-dsh/test/runs.test.js`.
- [ ] **T3 permission:** a second Genie messaging the first Genie's run is refused by A1 and nothing is recorded. **Proof:** `plugins/genie-dsh/test/runs.test.js`; the Automagik side in its RFC.
- [ ] **T4 resume brings work back:** an ended run with outcome `no-change` is resumed; its new turn commits; at its end the run is `local-only` and the project's branch equals the copy's head; the Session id is unchanged. **Proof:** `plugins/genie-dsh/test/runs.test.js`.
- [ ] **T5 resume across reload:** the same as T4 with the plugin unloaded and reloaded between the end and the resume. **Proof:** `plugins/genie-dsh/test/runs.test.js`.
- [ ] **T6 list:** `list_runs` returns the runs of T4 with `messaged`/`resumed` counts from `genie-rs run list`. **Proof:** `plugins/genie-dsh/test/runs.test.js`, `crates/genie-tasks/tests/runs.rs`.
- [ ] **T7 Automagik:** A1–A3 tests named in the automagik RFC (a `bot` message renders with the sender's name; the audit row exists; a report reaches the sender per message). **Proof:** the automagik repository's RFC.

## Next Step

After an independent design review returns SHIP, persist the evidence below and verify its content digest before running `wish`. The Automagik half needs its own design review in the automagik repository before genie deliverables 2 and 3 are built against it.

<!-- genie-design-review:start -->
## Design Review Evidence

- **Verdict:** PENDING
- **Reviewed content SHA-256:** PENDING
- **Reviewer:** PENDING
- **Reviewed at:** PENDING
<!-- genie-design-review:end -->
