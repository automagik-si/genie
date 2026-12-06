# Design: Genie v7 run messages — Bots message, list and resume runs with true provenance

| Field | Value |
|-------|-------|
| **Slug** | `genie-v7-run-messages` |
| **Date** | 2026-12-06 |
| **WRS** | 75/100 (the design author's estimate: the genie half is settled and Q-C1/Q-C2 are decided; delivery waits on the Automagik host RFC, which owns the identity binding) |
| **Size** | M · one genie wish (genie-dsh tools and run events) plus four Automagik deliverables with a contract, built in the automagik repository first (Assumed by the design author) |
| **Phase** | 3 of the Automagik-host program, after `genie-v7-host-contract` |
| **Delivery** | **BLOCKED for delivery; listing may advance.** Deliverable 1 (`list_runs`) and the read side of deliverable 6 may be built once `genie-v7-host-contract` lands; deliverables 2–5 wait until the Automagik host RFC (A1–A4) is design-reviewed and its contract is demonstrated in a real Automagik test (T7) |

<!-- Source: a backticked path in this repository at origin/dev 96ed73b (2026-11-21), a path prefixed `automagik@bde6fed:` for the Automagik repository, an incident id I-a..I-f (recorded in `.genie/brainstorms/genie-v7-copy-isolation/DESIGN.md`), "owner 2026-12-06" for the owner's direction, "owner Q-C1/Q-C2" for the decisions of 2026-12-06 recorded below, "review C" for the design review of 576f9dc, or a carried decision of a linked design; other words in the cell are prose. -->

## Problem

Once a wish runs, no Bot can talk to it: only the human can, by typing in its thread, and the host records every input to a task as the user's. On 2026-12-05 a peer Bot that needed to steer a wish typed into the app through desktop control as if it were the human (I-d), and the Automagik project's Genie, unable to follow up on its own runs, replaced wishes with isolated clones and subagents the sidebar never shows (I-e). Without true provenance, the transcript cannot say who asked for what, and the owner's "runs visible in the sidebar" direction (owner 2026-12-06) has nothing to steer them with.

**Evidence.**
- **Every task input is "user".** `startTask` creates the brief with `source: { kind: 'user' }`, commented "the instructions arrive as the user's" (`automagik@bde6fed:apps/bots-dsh/src/host/agents.js:1197-1199`); a Bot session's first message is posted the same way (`agents.js:1447`), and so is a resume continuation (`automagik@bde6fed:apps/bots-dsh/src/host/resume.js:1333-1334`). A human's typed message carries `kind: 'user'` plus an `rpcId` (`automagik@bde6fed:apps/bots-dsh/src/host/agent-access.js:571-576`).
- **Who is calling is the host's to know.** `startTask` already captures the executor's session and Bot before any await and checks its launch holds against them; its comment says the API's `from` "is for attribution and cannot stand in for the actual caller" (`automagik@bde6fed:apps/bots-dsh/src/host/agents.js:925-939`). genie-dsh passes `from: bot.id` from `rt.selfOf(exec.agent?.id)` (`plugins/genie-dsh/src/host/genie.js:599-605`, `:824-825`).
- **No Bot route into a task.** `message_bot` takes a Bot id or name (`automagik@bde6fed:apps/bots-dsh/src/host/tools.js:299-303`); DSH's `send_message` reaches only the caller's own subagent tree; `grant_wish` always opens a new copy and thread (`plugins/genie-dsh/src/host/genie.js:801-841`), including a follow-up scoped by `branches`.
- **One report, then silence.** A task's last words go to the Bot that asked once, at its first turn end (`agents.js:1350`); genie-dsh classifies once (`genie.js:716-726`, `plugins/genie-dsh/src/host/wishes.js:48-51`).
- **Nothing to list or resume.** The plugin's host contract has no member that appends to a session (`plugins/genie-dsh/README.md:176-198`), and Genie has no tool that lists its runs (phase 1 adds `list_wishes`, `genie-v7-copy-isolation` deliverable 8).
- **Resumption after a reload** has already failed once: a reload left the ACP bridge bound to the old Session and every tool call answered `BRIDGE_NO_STEP` (I-f, fixed in Automagik on a local branch).

## Scope

### IN — Automagik deliverables (the automagik repository's RFC; recorded here as the contract)

| # | Deliverable | Files changed | Source |
|---|-------------|---------------|--------|
| A1 | **`rt.messageTask({ sessionId, text })`, the author from the host.** Appends one message to an existing task Session with `source: { kind: 'bot', botId, via }`, never `kind: 'user'` and never an `rpcId`. The host binds every identity field itself, from the session that is executing the plugin's tool, as `taskLaunch` does (`agents.js:925-939`): `botId` is the authenticated calling Bot, `via` the plugin that registered the tool, plus the team, the project the run belongs to and the target session. There is no caller-supplied `from`: a plugin cannot name the sender, and an argument that tries is refused. A working task reads the message at its next step; an idle or ended one starts a new turn (the cold resume a typed message gets today). Refused, with a reason the tool can repeat and nothing delivered, when the calling Bot is not the Bot that started the task (`task.from`), the target is outside the caller's team or project, or the Session is gone. Returns `{ delivered: true, messageId, turn: 'running' \| 'started' }`; `messageId` is the receipt. Plugins feature-detect it. | `automagik:apps/bots-dsh/src/host/agents.js`, `automagik:apps/bots-dsh/src/host/extend.js` | I-d, `agents.js:925-939`, review C |
| A2 | **A report per message.** A turn started or steered by A1 reports its last words to the authenticated sender when it ends, as the first turn does today (`agents.js:1350`), not only once per task. | `automagik:apps/bots-dsh/src/host/agents.js` | `agents.js:1350` |
| A3 | **Provenance shown, persisted and audited.** The transcript draws a `kind: 'bot'` message with the sender's name and color, never as the user's bubble, and still does after a reload; `agent-audit.jsonl` records `{ sessionId, messageId, from, via, at }`. Desktop control typing into a Bot's own task thread is out of policy for Bots and the audit names it when it is seen. | `automagik:apps/bots-dsh/src/client/*`, `automagik:apps/bots-dsh/src/host/agent-access.js` | I-d, review C |
| A4 | **Bot-initiated inputs are `kind: 'bot'` from the start (Q-C1).** The initial brief of a Bot-started task (`agents.js:1197-1199`), a Bot session's first message (`agents.js:1447`) and a resume continuation (`automagik@bde6fed:apps/bots-dsh/src/host/resume.js:1333-1334`) carry the host-bound `kind: 'bot'` source when a Bot started them. Where DSH's turn loop cannot take that source yet, the host refuses the start with a reason; it never falls back to the composer, a textual prefix or a human `rpcId`. | `automagik:apps/bots-dsh/src/host/agents.js`, `automagik:apps/bots-dsh/src/host/resume.js` | owner Q-C1, review C |

### IN — genie deliverables (this repository)

| # | Deliverable | Files changed | Source |
|---|-------------|---------------|--------|
| 1 | **`list_runs` (Genie only; may advance).** Replaces phase 1's `list_wishes`: the runs this Genie initiated, from `genie-rs run list --project <p> --json` (`genie-v7-host-contract` deliverable 7), newest first, each `{run, task, kind, mode, title, state, words, error, branch, copy, sessionId, startedAt, endedAt}`. Runs another Bot initiated are not listed (Q-C2). An engine-opened run whose engine is unavailable reads `unavailable`, never an empty list. With no engine at all it reads `genie.json` as phase 1 does. | `plugins/genie-dsh/src/host/runs.js` (new), `plugins/genie-dsh/src/host/genie.js` | I-e, owner Q-C2 |
| 2 | **`message_run { run, text }`.** Calls A1 (the host binds the author), then records a `messaged` run event keyed by A1's `messageId` (`genie-rs run event <run> messaged --message <id> --from <bot>`). Without A1 it refuses: "This Automagik cannot pass a message to a running wish yet. Ask the user to type it in the wish's thread, and say it comes from you." It never falls back to anything that writes as the user. If A1 delivered but the event was not written (a crash, the engine unavailable), the next load reconciles by `messageId` from the Session's `kind: 'bot'` messages: it writes the missing event and never sends the message again. | `plugins/genie-dsh/src/host/runs.js` (new) | I-d, review C |
| 3 | **`resume_run { run, text }`.** An ended run continues in the same Session and the same copy: A1 starts the turn, the run returns to `working` with a `resumed` event (reconciled by `messageId` as in deliverable 2), and its next end runs the full bring-back again (`genie-rs run end --generation`). A copy the reaper already removed is re-made from the brought-back branch through `genie-rs start --copy … --given <branch>`, and the run says so. The reaper keeps a copy while its run is resumable: until its branch merges or closes, or for 7 days after its last end, whichever is first. The age limit never applies to a `copy-only` copy, which may be the only copy of the work: it stays until its branch is in the project, as `genie-v7-copy-isolation` deliverable 6 and C16 require. | `plugins/genie-dsh/src/host/runs.js` (new), `plugins/genie-dsh/src/host/reap.js`, `plugins/genie-dsh/src/host/reap-gates.js` | `plugins/genie-dsh/src/host/reap.js:9`, `:274-282`, review C |
| 4 | **Every turn end of a run is an end.** The live listener settles a run on each `turn/end` of its Session, not only while `awaitsEnd` holds, each with the next generation, so messages and resumes are brought back (extends `genie-v7-copy-isolation` deliverable 7 to runs; `genie-v7-host-contract` deliverable 7). | `plugins/genie-dsh/src/host/genie.js`, `plugins/genie-dsh/src/host/wishes.js` | `genie.js:716-726` |
| 5 | **Rules.** Genie's instructions gain: follow up on a running or ended wish with `message_run` or `resume_run`, never a new wish for the same work; never type into the app or use desktop control to speak for the user. The brief tells a run that a `bot` message comes from the named Bot, not from the user. | `plugins/genie-dsh/src/host/genie.js` (`GENIE_RULES` `:49-57`, `wishBrief` `:167`) | I-d, I-e |
| 6 | **Run events in the engine.** `genie-rs run event <run> messaged\|resumed --message <id> --from <bot>` appends to `v7_run_events` (`genie-v7-host-contract` deliverable 6), unique per `(run, message)`; `run list` shows the count and the last sender. `--from` only records the host's declaration of who sent it; the engine authenticates nothing, and the host's binding (A1) is the authority. No message text is stored in the engine; the Session holds it. | `crates/genie-tasks/src/runs.rs`, `crates/genie-rs/src/lib.rs` | v7-tasks D4, review C |

### OUT

- **Messaging, listing or resuming runs of another Genie or another Bot's tasks.** Only the initiating Bot by default, with the same scope for list, message and resume (owner Q-C2); widening is an Automagik permission change with its own RFC (Source: owner Q-C2).
- **A Live seat for runs:** `genie-v7-brainstorm-team` A2 and `genie-v7-host-surfaces` (Source: `.genie/brainstorms/genie-v7-brainstorm-team/DESIGN.md`).
- **Herdr workers.** Under Q-E1 (a) a Herdr run is a run like any other, with Herdr as its one executor; it is messaged through Herdr's own panes, and `run event` records it the same way. A Herdr message route is that host's design (Source: `genie-v7-genie-role` Q-E1).

## Approach

Split by ownership. Delivering a message into a Session, its author, its provenance and its report are host facts, so they belong to Automagik: one primitive, `rt.messageTask`, whose sender is bound by the host from the authenticated calling session, feature-detected the way genie-dsh already guards optional members (`plugins/genie-dsh/README.md:168-198`). Which runs exist, their outcome and their history are engine facts, so they belong to `v7_runs`; the engine records the host's declaration and the receipt, never decides identity. The genie-dsh tools are the thin adapter between them, which R1 keeps in this repository (`.genie/INDEX.md:20`).

Alternatives considered:
- **Use `message_bot` with a run as target.** Lost: a run is not a Bot; overloading `to` hides the provenance difference and the permission rule.
- **A `grant_wish` follow-up for every message.** Lost: a new copy and thread per message, and no shared context; that is today's behaviour and the cause of I-e.
- **Let the plugin pass `from.botId`.** Lost: a caller could claim any Bot; `taskLaunch` already refuses to trust `from` (`agents.js:926-927`).
- **Write the message as the user, with a prefix.** Lost: false provenance is the incident (I-d), whatever the prefix says.
- **Desktop control as a stopgap.** Lost for the same reason, and A3 audits it.

**TS→Rust compatibility.** The engine half (deliverable 6) builds on the run tables of `genie-v7-host-contract`. The genie-dsh tools are host-adapter JS that v7 keeps (composition lives in Automagik plugins, R1); none of it is glue that a Rust piece replaces. The Automagik half is not Genie code.

## Simplicity Case

- **Simplest complete design:** one host primitive with host-bound identity, three tools, two event kinds.
- **Added machinery:** the resumable-copy hold in the reaper (resume needs the copy; I-e shows that losing context is what pushed Genie to clones); per-message reports (A2), without which a resumed run is silent again; reconciliation by `messageId` (a crash between delivery and the event must not resend).
- **Deferred until measured:** cross-Bot messaging (Q-C2 keeps it off), message text in the engine (trigger: a host that cannot read its Sessions).
- **Complexity removed:** desktop-control impersonation, new copies for follow-ups, `list_wishes` as a separate tool, caller-declared senders.

## Decisions

| # | Decision | Rationale | Source |
|---|----------|-----------|--------|
| 1 | A Bot's message to a run is `kind: 'bot'` with the sender the host authenticated; never `user`, never a caller's `from` | Provenance is the defect; a declared sender is not provenance | I-d, `agents.js:925-939`, review C |
| 2 | Q-C2, decided by the owner, 2026-12-06: only the initiating Bot may list, message or resume a run, by default | Smallest rule that covers Genie and its runs, one scope for all three | owner Q-C2, `agents.js:1350` (`task.from`) |
| 3 | No fallback that writes as the user | A refusal the user can act on beats a false record | I-d |
| 4 | Resume keeps the same Session and copy when they exist; a `copy-only` copy is never expired by age | Context and work stay in one place; it may be the only copy | I-e, review C |
| 5 | Q-C1, decided by the owner, 2026-12-06: yes, the brief, the first message and the resume continuation of Bot-started work move to `kind: 'bot'`; without support the host refuses | The same provenance rule for every input a Bot causes | owner Q-C1 |

## Owner questions

- **Q-C1 — should Bot-started inputs leave `kind: 'user'`?** Answered yes, decided by the owner, 2026-12-06: initial brief, first message and resume continuation (A4); refuse where unsupported, never composer, textual prefix or human `rpcId`.
- **Q-C2 — who may reach a run?** Answered, decided by the owner, 2026-12-06: only the initiating Bot by default, with the same scope for list, message and resume.

## Risks & Assumptions

| # | Risk | Severity | Mitigation |
|---|------|----------|------------|
| 1 | The Automagik half slips, leaving the genie tools refusing | Medium | `list_runs` and the refusals ship anyway (listing may advance); A1 is small and feature-detected |
| 2 | Resume after a host reload hits a stale bridge (I-f class) | Medium | T5 runs resume across a simulated reload; the Automagik RFC carries the bridge rebind test |
| 3 | A4 needs a DSH turn-loop change before Bot-started tasks can start at all | Medium | The host refuses with a reason until it lands; no fallback to `user` |
| 4 | Held copies count against the 8-copy limit (`reap.js:9`) | Low | The hold ends at merge, close or 7 days (never by age for `copy-only`); the refusal names held copies separately |

## Success Criteria

Each criterion fails on dev 96ed73b (no tool, or a `user` record) and passes after.

- [ ] **T1 provenance from the host:** with a fake team that implements A1, `message_run` adds one Session message whose `source` is `{ kind: 'bot', botId: <the calling Genie as the host bound it>, via: 'genie-dsh' }`; a call that passes another `from` is refused and adds nothing; no message with `kind: 'user'` is added. **Proof:** `plugins/genie-dsh/test/runs.test.js` (new).
- [ ] **T2 no impersonation fallback:** without A1, `message_run` returns the refusal sentence and the fake team records no message at all. **Proof:** `plugins/genie-dsh/test/runs.test.js`.
- [ ] **T3 permission, one scope:** a second Genie messaging, resuming or listing the first Genie's run is refused (or sees nothing), no message is delivered and no event is recorded. **Proof:** `plugins/genie-dsh/test/runs.test.js`; the Automagik side in T7.
- [ ] **T4 resume brings work back:** an ended run with outcome `no-change` is resumed; its new turn commits; at its end the run is `local-only` and the project's branch equals the copy's head; the Session id is unchanged. **Proof:** `plugins/genie-dsh/test/runs.test.js`.
- [ ] **T5 resume across reload:** the same as T4 with the plugin unloaded and reloaded between the end and the resume. **Proof:** `plugins/genie-dsh/test/runs.test.js`.
- [ ] **T6 list and reconcile:** `list_runs` returns the runs of T4 with `messaged`/`resumed` counts from `genie-rs run list`; a message delivered by A1 with its `run event` failing is reconciled at the next load by `messageId` into one event, and the fake team records one message, not two; a `copy-only` copy 30 days after its last end survives a sweep. **Proof:** `plugins/genie-dsh/test/runs.test.js`, `crates/genie-tasks/tests/runs.rs`.
- [ ] **T7 Automagik, real host:** a test in the automagik repository with two Bot identities: Bot X messages its own task and the message is `kind: 'bot'` with X's id, persisted and rendered with X's name after a reload; Bot Y targeting X's task is refused with nothing delivered and an audit row; a Bot-started brief, first message and resume continuation carry `kind: 'bot'` (A4); a report reaches the sender per message. **Proof:** the automagik repository's RFC.

## Review deltas

The design review of 576f9dc returned BLOCKED for delivery, with listing allowed to advance; each point replaced the earlier text where it stood.

- **Author from the authenticated session, not `from.botId`:** A1 (host binds bot, plugin, team, project, target session; no `from`), Problem, Approach, Decision 1; deliverable 6 (`--from` records a declaration only); T1.
- **Q-C1 yes:** A4, Decision 5, Owner questions; T7.
- **Q-C2 initiator only, one scope:** deliverable 1, OUT, Decision 2; T3.
- **Real Automagik test, origin persisted after reload, negative case:** A3, T7.
- **Delivered but no Rust event:** reconciliation by `messageId` in deliverables 2, 3 and 6; T6.
- **Never age out the only `copy-only` copy:** deliverable 3, Decision 4; T6.
- **Unblock condition and listing:** header **Delivery** row, Next Step.

## Next Step

Listing (deliverable 1, and the read side of deliverable 6) may go to `wish` after an independent design review returns SHIP. Deliverables 2–5 stay blocked until the Automagik host RFC (A1–A4) has its own design review in the automagik repository and T7 demonstrates the contract. Persist the evidence below and verify its content digest before running `wish`.

<!-- genie-design-review:start -->
## Design Review Evidence

- **Status:** awaiting independent design review (revised after review of 576f9dc) · BLOCKED for delivery; listing may advance
- **Verdict:** PENDING
- **Reviewed content SHA-256:** PENDING
- **Reviewer:** PENDING
- **Reviewed at:** PENDING
<!-- genie-design-review:end -->
