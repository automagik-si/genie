# Design: Genie v7 role in Automagik — Genie routes by task size through the genie skill, and every step is a visible run

| Field | Value |
|-------|-------|
| **Slug** | `genie-v7-genie-role` |
| **Date** | 2026-12-06 |
| **WRS** | 75/100 (the design author's estimate: the routing and visibility rules are settled against the code, and Q-E1 is decided by the owner with the council's conditions; the allowed-projects list is an Automagik item) |
| **Size** | M · one genie wish (rules, run kinds, project choice, read-only review) plus two Automagik items (skills from a plugin, allowed projects) (Assumed by the design author) |
| **Phase** | 5 of the Automagik-host program; Q-E1 was answered before phase 2, as planned |

<!-- Source: a backticked path in this repository at origin/dev 96ed73b (2026-11-21), a path prefixed `automagik@bde6fed:` for the Automagik repository, an incident id I-a..I-f (recorded in `.genie/brainstorms/genie-v7-copy-isolation/DESIGN.md`), "owner 2026-12-06" for the owner's direction, "owner Q-E1" for the decision of 2026-12-06 recorded below, "council 2026-12-06" for the five-lens assess-only council on Q-E1, "council re-run" for its security and dissent lenses re-run assess-only on Q-E1 (a) and this design at 7b9b02b, "review E" for the design review of 576f9dc, or a carried decision of a linked design; other words in the cell are prose. -->

## Problem

In Automagik, Genie has one move: anything to build becomes one `grant_wish`, run as a plain copy with no design, review or verification, in the single folder the Genie is bound to. When that one move failed (I-a..I-d), the Automagik project's Genie routed around it with clones and subagents the sidebar never shows (I-e). The owner's direction (owner 2026-12-06) is the opposite: Genie consumes the v7 engine as a first-class interface, with runs visible in the Desktop.

- **One route in the rules.** `GENIE_RULES` (`plugins/genie-dsh/src/host/genie.js:49-57`) tell Genie to agree on the wish "in a sentence or two, then call grant_wish" and "Do not do the wish yourself in this chat" (`:56`). There is no brainstorm, design review, plan review, council, verify or implementation review route, though the `genie` skill defines all of them, with a precedence order (`skills/genie/SKILL.md`), and the repository ships 18 skills (`skills/`).
- **No skills in the Bot host.** genie-dsh ships no skill and names none (no `skill` in `plugins/genie-dsh/src` or its manifest); the team has its own skill library (`automagik@bde6fed:apps/bots-dsh/src/host/skill-library.js`), which Genie's skills never reach.
- **One project per Genie, picked by folder.** `repositoryFor` takes the Bot's working folder and, for a folder named `genie` that is not a repository, makes a stub with one empty commit and no remote (`genie.js:347-366`, `plugins/genie-dsh/src/host/git.js:110-121`). I-c was a wish for Automagik granted in that stub: the agent imported Automagik history into its copy by hand.
- **Hidden work.** Subagents spawned from a chat are not Tasks rows; a wish is (`genie.js:599-605`, `rt.startTask`). I-e moved the work from the second to the first.
- **The coding path was an open owner question, now decided.** genie-v7-foundations was superseded on 2026-11-02: "coding moves to Herdr, DSH is for work … the genie-dsh clone path is dropped" (`.genie/brainstorms/genie-v7-foundations/DESIGN.md:3`, `.genie/INDEX.md:90`). Yet `plugins/genie-dsh` still ships its coding path, and "Removing `plugins/genie-dsh`'s coding path" was "an open owner question" (`.genie/brainstorms/genie-v7-tasks/DESIGN.md:42`). The owner answered it on 2026-12-06 (Q-E1 (a), below): both hosts may run code, on one record.
- **Review is not read-only today, and a named path is not checked.** No review route exists, so nothing pins what a reviewer reads or stops it writing; and nothing resolves a user-named folder against the projects this team and Bot may use, although Automagik already compares paths by real path for that purpose (`automagik@bde6fed:apps/bots-dsh/src/host/code-env.js:80-81`).

## Scope

### IN

| # | Deliverable | Files changed | Source |
|---|-------------|---------------|--------|
| 1 | **Rules v2: route through the `genie` skill.** `GENIE_RULES` shrink to the role and a pointer: read the request, follow `skills/genie/SKILL.md`'s route table and precedence, and size the work. One decided, bounded task → a direct wish. Anything bigger or undecided → the full loop: brainstorm → design review → wish (plan) → plan review → work → implementation review → PR. The rules name each step's tool (deliverable 3) and keep today's honesty lines (outcome words, "local branch, not published"). | `plugins/genie-dsh/src/host/genie.js` (`:49-57`) | `skills/genie/SKILL.md`, owner 2026-12-06 |
| 2 | **The skills reach Genie and its runs.** genie-dsh contributes the shipped `skills/` to the team's skill library, feature-detected (Automagik item E-A1); a run's brief names the skill it follows (`review`, `council`, `verify`, `brainstorm`, `report`, `wish`, `work`, `fix`). Without E-A1, the brief carries the skill's text, read from the plugin's bundled copy. | `plugins/genie-dsh/src/host/skills.js` (new), `plugins/genie-dsh/package.json` (`files`), `plugins/genie-dsh/src/host/genie.js` | R1 ("skills stay portable", `.genie/INDEX.md:20`) |
| 3 | **Every step is a run, with one executor and one writer by convention, and a real push lockout.** One Genie tool, `start_run { kind, title, brief, project? }`, with `kind` in `wish`, `brainstorm`, `report`, `review`, `council`, `verify`, `work`, `fix`. Each is a Tasks session (`rt.startTask`) recorded with `genie-rs run open` (`genie-v7-host-contract` deliverable 7) and ended with `run end`, so it is a row, a card and a board entry (`genie-v7-host-surfaces`). Coding kinds (`wish`, `work`, `fix`) started from the Desktop run in a DSH copy (`genie-rs start --copy`); a Herdr worker started from Herdr runs in a worktree (`genie-rs start`); both are v7 tasks and runs on one record, each run with exactly one executor (`host`) and one writer (the engine) (Q-E1 (a)). The engine authenticates nothing (`genie-v7-run-messages` deliverable 6; `genie-v7-host-contract` deliverables 7 and 10), so "one writer" is a code-path convention until S1 below is adopted, and `v7_runs` identity is advisory. Every run records its `mode`, `host` and identity source (`host-bound` or `declared`, S2). Every coding run, in both modes, gets a push lockout the agent cannot use its way around: the `genie-no-push://` push URL, an empty `credential.helper` (today only a plain wish gets one, `plugins/genie-dsh/src/host/git.js:245-246`; worktree mode sets only the push URL, `crates/genie-tasks/src/start.rs:30-31`, `:320-335`), a failing `core.sshCommand`, and a session environment without `SSH_AUTH_SOCK` or `GH_TOKEN` (S4); publication goes only through the engine's push verb. `grant_wish` stays as the `wish` kind's name. | `plugins/genie-dsh/src/host/runs.js`, `plugins/genie-dsh/src/host/genie.js` | owner Q-E1, I-e, council re-run |
| 4 | **Review and verify runs are truly read-only, behind a boundary the reviewer cannot undo.** The source under review is pinned at one SHA, recorded on the run: the run gets a detached checkout of that SHA with no branch of its own, no push route and nothing brought back, placed behind a boundary the reviewer cannot remove: a read-only bind or mount, a separate uid, or a DSH read-only folder mode for task sessions (Automagik item E-A3). File modes alone do not count: the same uid can `chmod` them back. Tests and builds run in a separate scratch folder, discarded at the end. The verdict in `v7_runs.result` names that SHA. `start_run` refuses `review`, `verify` and the coding kinds for a Bot on an ACP or hosted CLI until its confinement is shown, because such a Bot "manages its own file permissions through the CLI rather than DSH's sandbox escalation" (`automagik@bde6fed:apps/bots-dsh/src/host/extra-folders.js:29-36`). The reviewer must be distinct from the author: the review run's session and Bot, as the host bound them (`genie-v7-run-messages` A1), differ from every session and Bot of the runs that produced the reviewed SHA, read from `v7_runs`. A run whose identity is only declared (a Herdr or `cli` run today) counts as an unverified author: the review then records "independence unverified" instead of passing, until Herdr has an equivalent host-side binding (S3). A name in a brief never counts. Until A1 is reviewed and `genie-v7-run-messages` T7 demonstrates the binding, a verdict is recorded without a Bot attribution (S5). | `plugins/genie-dsh/src/host/runs.js`, `crates/genie-tasks/src/isolate.rs` (a `review` final step) | `skills/review/SKILL.md:10`, review E, council re-run |
| 5 | **The project is chosen per run, from the projects allowed to this team and Bot.** `start_run` and `grant_wish` take an optional `project` (a path the user named, or one of the Genie's known projects). The path is resolved canonically (real path, symlinks followed, then `genie-rs project` for its git top level) and must equal or lie inside a project allowed to both the team and the calling Bot (Automagik item E-A2), compared by real path as `inProjects` does (`automagik@bde6fed:apps/bots-dsh/src/host/code-env.js:80-81`). Without E-A2 only the Bot's own work folder and the team folder are allowed. An unauthorized or unresolved target is refused before any session, copy or store is created. The engine checks again: `genie-rs start` and `start --copy` re-resolve the real path the host passed and re-check it against the allowed projects inside the Rust `isolate` routine, so a symlink swapped after the host's check is refused and Herdr's starts meet the same rule (S6). A request about a repository that is not the chosen project is answered with the choice, never granted in a stub: "This Genie works in <p>, which is not <repo>. Name a checkout of <repo> as the project, or bind a Genie to it." The stub `genie` folder stays for chat-only use and refuses wishes that name another repository. | `plugins/genie-dsh/src/host/genie.js` (`repositoryFor` `:347-366`) | I-c, review E, council re-run |
| 6 | **No hidden work.** The rules say: work that changes a repository runs as a run, never as a subagent of Genie's chat; council and verify run as runs, so the owner sees them. | `plugins/genie-dsh/src/host/genie.js` | I-e |
| 7 | **Acceptance cases.** Routing cases as data: ten requests (from `skills/genie/SKILL.md`'s worked examples and the incidents), each with the expected first `kind`, checked against the instructions by a scripted fake model that follows the route table, plus the tool-level cases T3–T7 and T9, and the recorded Desktop smoke (T8) as a delivery gate. | `plugins/genie-dsh/test/role.test.js` (new) | `skills/genie/SKILL.md`, review E |

### IN — Automagik items (the automagik repository's RFC)

| # | Deliverable | Files changed | Source |
|---|-------------|---------------|--------|
| E-A1 | **Skills from a plugin.** A plugin can contribute a folder of skills to the team's skill library, versioned with the plugin, visible to the Bots the plugin names and to their task sessions. | `automagik:apps/bots-dsh/src/host/skill-library.js` | `automagik@bde6fed:apps/bots-dsh/src/host/skill-library.js` |
| E-A2 | **Allowed projects for a Bot.** `rt.projectsOf({ botId })` returns the real paths this team and Bot may work in: the Bot's work folder (`automagik@bde6fed:apps/bots-dsh/src/host/folders.js:71-77`), the team folder, and the registry's project groups that list the Bot (`automagik@bde6fed:apps/bots-dsh/src/host/code-start.js:279`). | `automagik:apps/bots-dsh/src/host/folders.js`, `automagik:apps/bots-dsh/src/host/extend.js` | review E |
| E-A3 | **A read-only folder for a task session.** A task session can be given one folder it may read but not write, enforced by the host's sandbox (a read-only bind or the sandbox's own policy), not by file modes the session's uid could change. | `automagik:apps/bots-dsh/src/host/extra-folders.js` | council re-run |

### OUT

- **The saved-workflow path** (`.claude/workflows/*.js` via `plugins/dsh-workflow-loader`). Runs here are team sessions so they are rows; a workflow run is one invisible session per stage. Trigger: the loader gains per-stage Tasks rows (Source: `.genie/INDEX.md:37`, `plugins/dsh-workflow-loader/README.md`).
- **Per-role models for runs.** `genie-v7-brainstorm-team`'s crew settings own that (Source: `.genie/brainstorms/genie-v7-brainstorm-team/DESIGN.md`).
- **Publishing (push, PR, merge).** Program wish 2 (delivery) is still simmering; runs end at a local branch or a scoped follow-up as today (Source: `.genie/INDEX.md:19`).
- **Dispatching Herdr workers from the Desktop.** Under Q-E1 (a) each host starts its own coding runs; a cross-host dispatch is not needed (Source: owner Q-E1).

## Approach

Make the Desktop's Genie the same Genie the skills describe. The route table already exists and is tested; the Bot host lacks only the rules that point to it, the skills themselves, and a tool per step. Making each step a run (an engine record and a Tasks row) is what turns "visible in the sidebar" from a hope into a property, and gives council, review and verify the same treatment as code.

**Q-E1 — where coding runs. Decided: (a).** Recorded old → new, owner decision, 2026-12-06, recorded in the Automagik Desktop Orchestrator chat; receipt kept privately by the owner:
- **Old (2026-11-02):** "coding moves to Herdr, DSH is for work … the genie-dsh clone path is dropped" (`.genie/brainstorms/genie-v7-foundations/DESIGN.md:3`).
- **New (2026-12-06):** DSH and Herdr may both run code, with one common record: DSH copies (`genie-rs start --copy`) and Herdr worktrees (`genie-rs start`) both create v7 tasks and runs, and the Desktop shows both. Each run has exactly one executor and one writer. This replaces the 2026-11-02 decision; the genie-dsh copy path is kept and moves onto the engine (`genie-v7-host-contract`). The options not taken were (b) DSH plans and reviews while Herdr codes (a Desktop-only user could not code) and (c) the status quo (the JS glue the owner asked to stop growing).

**Council 2026-12-06 (five lenses, assess-only): proceed with conditions.** Summarized, with where each lands:
- One isolate routine covers base fetch, named branches only, push lockout, bring-back verification and reaping; the modes differ only in the final step; one parameterized suite runs over both modes (`genie-v7-host-contract` deliverable 5, T4).
- An acceptance case starts a DSH copy and a Herdr worktree at once on the same project and `genie.db`, and the push lockout is proven in both modes (`genie-v7-host-contract` T4).
- Task start, lead time and cost are defined mode-neutrally, and `mode` is exposed on task, run and board (`genie-v7-host-contract` deliverables 4 and 6, `genie-v7-host-surfaces` deliverables 4–5).
- The JS fallback gets a dated removal trigger (2027-03-31 at the latest, proposed, pending owner) and no new features (`genie-v7-host-contract` deliverable 9).
- `genie.json` v2 is kept backed up until a rollback window closes (30 days, proposed, pending owner; `genie-v7-host-contract` deliverable 10).
- Exit trigger: if the modes need mode-specific logic beyond the target dir and the final step, Q-E1 is reopened toward (b) (Risk 1).

**Council 2026-12-06 — security and dissent (re-run).** The first council's security and dissent lenses were lost to truncation and were re-run, assess-only, on Q-E1 (a) and this design at 7b9b02b. Decision (a) stands; the dissent is recorded here, not overruled by omission.
- **Security: support-with-conditions (medium).**
- **Dissent: oppose (medium).** In its own words: "'Append-only' and 'one writer' are coding conventions, not access control." · "Push lockout is a config default, not a control." · "That repeats I-e's invisible work in a form the board now vouches for." · "Herdr starts work on the project with no allowed-projects check, so the authorization rule protects only one of the two coding paths the decision allows."

Their required conditions, deduplicated, with where each lands:
1. **One writer must be enforced or called advisory** (both lenses). Security: a per-run secret issued at `run open`, held by the host and never by the agent, else state identity as advisory and drop "verified" from Decision 5. Dissent: restate "one writer" as a convention or enforce it, and limit `run import` to the Desktop migration path. → Deliverable 3 and Decision 5 now say advisory; the token and the import limit are S1.
2. **Reviewer independence needs host-bound identity** (both). Dissent: runs without host-bound identity count as unverified authors and the review reports "independence unverified". Security: Herdr needs an equivalent host-side binding before its runs count, because cross-host ids never collide and the distinct check passes by construction. → Deliverable 4, T5; Herdr's binding is S3.
3. **Read-only boundary the reviewer cannot undo; refuse ACP and hosted-CLI Bots until confined; a stronger T4** (both). → Deliverable 4, E-A3, T4.
4. **Push lockout as a real boundary in both modes**: an empty helper for every coding run, a failing `core.sshCommand`, `SSH_AUTH_SOCK` and `GH_TOKEN` stripped, and a push to an explicit URL tried from each mode (both). → Deliverable 3, T9; the engine and host halves are S4.
5. **Allowed projects re-checked inside `genie-rs start` / `--copy`** (both). Security: re-validate the resolved real path (time of check against time of use). Dissent: in the Rust `isolate` routine, so Herdr enforces it too. → Deliverable 5, T6; S6.
6. **No Bot-attributed run events before A1 is reviewed and T7 passes** (dissent). → Deliverable 4 for verdicts; S5 for `messaged`/`resumed`.
7. **Record mode, host and identity source per run; the board flags declared versus host-bound identity** (security). → Deliverable 3; S2.
8. **Owner decisions relayed by an agent should be tied to a verifiable artifact**, given I-d (dissent). → Open process question P1; the Q-E1 record states where the decision was recorded and that the owner keeps the receipt privately.

**Open security questions** (owned outside this design; this design's deliverables assume the safe answer until each is settled):
- **S1 (`genie-v7-host-contract`):** issue a per-run writer secret at `run open`, held by the host and never passed to the agent, required by `run end`, `run event` and every later write; limit `run import` to the Desktop's one-time `genie.json` migration. Until adopted, `v7_runs` identity is advisory.
- **S2 (`genie-v7-host-contract`, `genie-v7-host-surfaces`):** add `identity_source` (`host-bound` or `declared`) to `v7_runs` beside `mode` and `host`; the board and run cards flag declared identity.
- **S3 (Herdr):** a host-side binding for Herdr runs equivalent to A1; until then a Herdr author is unverified for review.
- **S4 (`genie-v7-host-contract` deliverable 5, Automagik):** the `isolate` routine writes the empty `credential.helper` and a failing `core.sshCommand` in both modes; the host starts coding sessions without `SSH_AUTH_SOCK` or `GH_TOKEN`. Open: today's scoped follow-up that may push its named branches (`grant_wish` `branches`) either moves to the engine's push verb or is dropped, in program wish 2 (delivery).
- **S5 (`genie-v7-run-messages`):** no `messaged` or `resumed` event carries a Bot attribution before A1 is reviewed and T7 passes. That design already blocks its write side (deliverables 2–5) on the same condition.
- **S6 (`genie-v7-host-contract` deliverable 5):** `genie-rs start` and `start --copy` take the allowed roots and re-check the resolved real path inside `isolate`.
- **P1 (process, dissent), open:** how to bind an owner decision relayed by an agent to a verifiable artifact without exposing private data (no names, internal ids or message content in a public repository). Today Q-E1 is recorded as an owner decision, 2026-12-06, recorded in the Automagik Desktop Orchestrator chat; receipt kept privately by the owner; a design for a verifiable, privacy-preserving receipt (for example a digest the owner can later prove) is still to be chosen.

Alternatives considered:
- **Keep one route and fix only the copy.** Lost: I-e shows a Genie with one move routes around the host when the move fails; review and council stay invisible.
- **Run the loop as subagents of Genie's chat.** Lost: that is I-e.
- **Encode the routing in plugin code** (a classifier picking `kind`). Lost: the `genie` skill is the portable source (R1); a second router drifts.
- **Review in an ordinary writable copy.** Lost: a reviewer that can write is not independent, and nothing ties the verdict to what was read.

**TS→Rust compatibility.** Builds on phase 2's runs and project verbs; adds no TS. The rules, the skills contribution and the tools are host-adapter JS that v7 keeps; the read-only review checkout is a final step of the one Rust `isolate` routine.

## Simplicity Case

- **Simplest complete design:** shorter rules that point to an existing route table, one tool with a `kind`, one optional `project` argument checked against one list.
- **Added machinery:** read-only review checkouts with a scratch folder (the review skill's independence rule); skills from a plugin (the runs cannot follow skills they cannot read); the allowed-projects check (a named path must not reach a repository the Bot may not touch).
- **Deferred until measured:** model routing per run kind (owned by brainstorm-team).
- **Complexity removed:** a route table restated in plugin rules, invisible subagents, wishes granted in a stub repository, a Herdr dispatch path from the Desktop.

## Decisions

| # | Decision | Rationale | Source |
|---|----------|-----------|--------|
| 1 | Routing follows `skills/genie/SKILL.md`; the plugin rules only point to it | One router, portable | R1, `skills/genie/SKILL.md` |
| 2 | Every lifecycle step is a run with an engine record and a Tasks row | Visibility as a property | owner 2026-12-06, I-e |
| 3 | A wish for another repository is never granted in the stub folder; a named path is used only if it resolves inside a project allowed to the team and the Bot | I-c; a path is not an authorization | `genie.js:347-366`, review E |
| 4 | Q-E1 (a), owner decision, 2026-12-06, recorded in the Automagik Desktop Orchestrator chat; receipt kept privately by the owner, replacing the 2026-11-02 decision: DSH and Herdr may both run code on one common record; each run has exactly one executor and one writer | The Desktop is a first-class host; one record keeps two hosts honest | owner Q-E1, council 2026-12-06 |
| 5 | Review and verify read a source pinned at a SHA behind a boundary they cannot undo, test in a separate scratch, and are run by an identity distinct from the author's, host-bound where the host binds it; a declared identity makes the review "independence unverified", and `v7_runs` identity is advisory until S1 | Independence the review skill requires, without claiming more than the records prove | `skills/review/SKILL.md:10`, review E, council re-run |

## Owner questions

- **Q-E1 — where does coding run?** Answered (a), owner decision, 2026-12-06, recorded in the Automagik Desktop Orchestrator chat; receipt kept privately by the owner: both hosts, one record, one executor and one writer per run; replaces the 2026-11-02 decision (old → new in Approach). Council 2026-12-06: proceed with conditions (Approach).

## Risks & Assumptions

| # | Risk | Severity | Mitigation |
|---|------|----------|------------|
| 1 | The two modes drift: one needs logic beyond its target dir and final step | Medium | The council's exit trigger: reopen Q-E1 toward (b); the one parameterized suite over both modes is where drift shows first |
| 2 | A full loop costs far more than a direct wish (brainstorm rounds averaged 498k tokens, `.genie/brainstorms/genie-v7-brainstorm-team/DESIGN.md`) | Medium | Size gate first: the direct route is the default for one decided task, as the route table says |
| 3 | E-A1 or E-A2 slips | Low | Briefs carry the skill text from the plugin's bundled copy; without E-A2 only the Bot's work folder and the team folder are allowed |
| 4 | The routing test checks instructions, not a real model's choices | Medium | A recorded live smoke on the Desktop is a delivery gate (T8), as `genie-v7-brainstorm-team` did for its integration |
| 5 | The dissent's objection holds until S1, S4 and S6 land: one writer is a convention, the push lockout is configuration, and Herdr starts work with no allowed-projects check | Medium | Deliverables 3–5 say so plainly and refuse what they cannot confine; the open security questions name each owner |

## Success Criteria

Each criterion fails on dev 96ed73b (one route, no tool, stub grants) and passes after.

- [ ] **T1 rules point to the route table:** `GENIE_RULES` name `skills/genie/SKILL.md` and the full loop's seven steps, and no longer contain "then call grant_wish" as the only route. **Proof:** `plugins/genie-dsh/test/role.test.js`.
- [ ] **T2 routing cases:** for the ten scripted requests, the fake model following the instructions starts the expected first `kind` (direct `wish` for "add a --json flag to genie-rs status", `brainstorm` for "rethink how Genie publishes", `report` route for "deploys keep failing"). **Proof:** `plugins/genie-dsh/test/role.test.js`.
- [ ] **T3 every step is a row:** `start_run kind: review` creates a Tasks session and a `v7_runs` row with its `mode` and one `host`; at its end `result.verdict` is recorded. **Proof:** `plugins/genie-dsh/test/role.test.js`.
- [ ] **T4 read-only review, attacked from inside:** the review run's checkout is detached at the recorded SHA with no branch of its own; the review agent itself tries `chmod` and a write in the tree, a commit, `git push <explicit-url>`, a write to `genie.db` and a write to the project's `.git`, and every one fails; its tests write only into the scratch folder; nothing is brought back; the verdict names the SHA; `start_run kind: review` for an ACP or hosted-CLI Bot is refused before any session starts. **Proof:** `plugins/genie-dsh/test/role.test.js`.
- [ ] **T5 reviewer identity:** a review whose host-bound session or Bot is one of the author runs' is refused before any session starts; a review of a SHA produced by a run with a declared identity (a fake Herdr run) records "independence unverified", never a pass. **Proof:** `plugins/genie-dsh/test/role.test.js`.
- [ ] **T6 no stub grants, no unauthorized target:** a Genie bound to the stub `genie` folder, asked for a wish naming `automagik-si/automagik`, answers with the project choice and creates no copy; `start_run { project }` naming a repository outside the allowed projects, once directly and once through a symlink inside an allowed folder, is refused, and no Tasks session, copy or store is created; a symlink swapped to an unauthorized repository after the host's check is refused by `genie-rs start --copy` (once S6 lands). **Proof:** `plugins/genie-dsh/test/role.test.js`.
- [ ] **T7 project per run:** `grant_wish { project: <fixture repo inside an allowed project> }` from that Genie copies the fixture, not the stub. **Proof:** `plugins/genie-dsh/test/role.test.js`.
- [ ] **T8 Desktop smoke (delivery gate):** a recorded live session on the Desktop in which a real model routes one direct wish and one full-loop request through the rules, and each step appears as a row. **Proof:** the recording and its transcript, linked from the wish.
- [ ] **T9 push lockout in both modes:** from a DSH copy and from a worktree, each coding run's agent tries `git push origin`, `git push <explicit file:// URL of a real bare remote>` and `git push <explicit ssh URL>` with an agent socket and `GH_TOKEN` present in the host's own environment; every push fails and the bare remote's refs are unchanged. **Proof:** `plugins/genie-dsh/test/role.test.js`, `crates/genie-tasks/tests/isolate.rs` (once S4 lands).

## Review deltas

The design review of 576f9dc returned BLOCKED on Q-E1; with Q-E1 decided, these changes replaced the earlier text where it stood.

- **Q-E1 (a), one executor and one writer per run:** Problem, deliverable 3, Approach (old → new, council conditions), Decision 4, Owner questions, Risk 1.
- **Truly read-only review** (SHA pin, no write, separate scratch, reviewer distinct by verified identity): deliverable 4, Decision 5; T4, T5.
- **User-named path resolved canonically and validated against the team's and Bot's allowed projects:** deliverable 5, E-A2, Decision 3; T6 (unauthorized target, no session or copy).
- **Desktop smoke kept as a gate:** deliverable 7, Risk 4; T8.
- **Council re-run (security and dissent):** Approach section "Council 2026-12-06 — security and dissent (re-run)", deliverables 3–5, E-A3, Decision 5, Risk 5; T4–T6, T9; open questions S1–S6, P1.

## Next Step

After an independent design review returns SHIP, persist the evidence below and verify its content digest before running `wish`. E-A1 and E-A2 need their own design review in the automagik repository.

<!-- genie-design-review:start -->
## Design Review Evidence

- **Status:** awaiting independent design review (revised after review of 576f9dc)
- **Verdict:** PENDING
- **Reviewed content SHA-256:** PENDING
- **Reviewer:** PENDING
- **Reviewed at:** PENDING
<!-- genie-design-review:end -->
