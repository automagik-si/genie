# Design: Genie v7 role in Automagik — Genie routes by task size through the genie skill, and every step is a visible run

| Field | Value |
|-------|-------|
| **Slug** | `genie-v7-genie-role` |
| **Date** | 2026-12-06 |
| **WRS** | 75/100 (the design author's estimate: the routing and visibility rules are settled against the code, and Q-E1 is decided by the owner with the council's conditions; the allowed-projects list is an Automagik item) |
| **Size** | M · one genie wish (rules, run kinds, project choice, read-only review) plus two Automagik items (skills from a plugin, allowed projects) (Assumed by the design author) |
| **Phase** | 5 of the Automagik-host program; Q-E1 was answered before phase 2, as planned |

<!-- Source: a backticked path in this repository at origin/dev 96ed73b (2026-11-21), a path prefixed `automagik@bde6fed:` for the Automagik repository, an incident id I-a..I-f (recorded in `.genie/brainstorms/genie-v7-copy-isolation/DESIGN.md`), "owner 2026-12-06" for the owner's direction, "owner Q-E1" for the decision of 2026-12-06 recorded below, "council 2026-12-06" for the five-lens assess-only council on Q-E1, "review E" for the design review of 576f9dc, or a carried decision of a linked design; other words in the cell are prose. -->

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
| 3 | **Every step is a run, with one executor and one writer.** One Genie tool, `start_run { kind, title, brief, project? }`, with `kind` in `wish`, `brainstorm`, `report`, `review`, `council`, `verify`, `work`, `fix`. Each is a Tasks session (`rt.startTask`) recorded with `genie-rs run open` (`genie-v7-host-contract` deliverable 7) and ended with `run end`, so it is a row, a card and a board entry (`genie-v7-host-surfaces`). Coding kinds (`wish`, `work`, `fix`) started from the Desktop run in a DSH copy (`genie-rs start --copy`); a Herdr worker started from Herdr runs in a worktree (`genie-rs start`); both are v7 tasks and runs on one record, each run with exactly one executor (`host`) and one writer (the engine) (Q-E1 (a)). `grant_wish` stays as the `wish` kind's name. | `plugins/genie-dsh/src/host/runs.js`, `plugins/genie-dsh/src/host/genie.js` | owner Q-E1, I-e |
| 4 | **Review and verify runs are truly read-only.** The source under review is pinned at one SHA, recorded on the run: the run gets a detached checkout of that SHA with no branch of its own, no push route, its tree made non-writable, and nothing brought back; tests and builds run in a separate scratch folder beside it, discarded at the end. The verdict in `v7_runs.result` names that SHA. The reviewer is distinct from the author by verified identity: the review run's session and Bot, as the host bound them (`genie-v7-run-messages` A1), differ from every session and Bot of the runs that produced the reviewed SHA, read from `v7_runs`; a name in a brief does not count. Otherwise `start_run` refuses, as `skills/review/SKILL.md:10` requires ("different from the author and remains read-only"). | `plugins/genie-dsh/src/host/runs.js`, `crates/genie-tasks/src/isolate.rs` (a `review` final step) | `skills/review/SKILL.md:10`, review E |
| 5 | **The project is chosen per run, from the projects allowed to this team and Bot.** `start_run` and `grant_wish` take an optional `project` (a path the user named, or one of the Genie's known projects). The path is resolved canonically (real path, symlinks followed, then `genie-rs project` for its git top level) and must equal or lie inside a project allowed to both the team and the calling Bot (Automagik item E-A2), compared by real path as `inProjects` does (`automagik@bde6fed:apps/bots-dsh/src/host/code-env.js:80-81`). Without E-A2 only the Bot's own work folder and the team folder are allowed. An unauthorized or unresolved target is refused before any session, copy or store is created. A request about a repository that is not the chosen project is answered with the choice, never granted in a stub: "This Genie works in <p>, which is not <repo>. Name a checkout of <repo> as the project, or bind a Genie to it." The stub `genie` folder stays for chat-only use and refuses wishes that name another repository. | `plugins/genie-dsh/src/host/genie.js` (`repositoryFor` `:347-366`) | I-c, review E |
| 6 | **No hidden work.** The rules say: work that changes a repository runs as a run, never as a subagent of Genie's chat; council and verify run as runs, so the owner sees them. | `plugins/genie-dsh/src/host/genie.js` | I-e |
| 7 | **Acceptance cases.** Routing cases as data: ten requests (from `skills/genie/SKILL.md`'s worked examples and the incidents), each with the expected first `kind`, checked against the instructions by a scripted fake model that follows the route table, plus the tool-level cases T3–T7, and the recorded Desktop smoke (T8) as a delivery gate. | `plugins/genie-dsh/test/role.test.js` (new) | `skills/genie/SKILL.md`, review E |

### IN — Automagik items (the automagik repository's RFC)

| # | Deliverable | Files changed | Source |
|---|-------------|---------------|--------|
| E-A1 | **Skills from a plugin.** A plugin can contribute a folder of skills to the team's skill library, versioned with the plugin, visible to the Bots the plugin names and to their task sessions. | `automagik:apps/bots-dsh/src/host/skill-library.js` | `automagik@bde6fed:apps/bots-dsh/src/host/skill-library.js` |
| E-A2 | **Allowed projects for a Bot.** `rt.projectsOf({ botId })` returns the real paths this team and Bot may work in: the Bot's work folder (`automagik@bde6fed:apps/bots-dsh/src/host/folders.js:71-77`), the team folder, and the registry's project groups that list the Bot (`automagik@bde6fed:apps/bots-dsh/src/host/code-start.js:279`). | `automagik:apps/bots-dsh/src/host/folders.js`, `automagik:apps/bots-dsh/src/host/extend.js` | review E |

### OUT

- **The saved-workflow path** (`.claude/workflows/*.js` via `plugins/dsh-workflow-loader`). Runs here are team sessions so they are rows; a workflow run is one invisible session per stage. Trigger: the loader gains per-stage Tasks rows (Source: `.genie/INDEX.md:37`, `plugins/dsh-workflow-loader/README.md`).
- **Per-role models for runs.** `genie-v7-brainstorm-team`'s crew settings own that (Source: `.genie/brainstorms/genie-v7-brainstorm-team/DESIGN.md`).
- **Publishing (push, PR, merge).** Program wish 2 (delivery) is still simmering; runs end at a local branch or a scoped follow-up as today (Source: `.genie/INDEX.md:19`).
- **Dispatching Herdr workers from the Desktop.** Under Q-E1 (a) each host starts its own coding runs; a cross-host dispatch is not needed (Source: owner Q-E1).

## Approach

Make the Desktop's Genie the same Genie the skills describe. The route table already exists and is tested; the Bot host lacks only the rules that point to it, the skills themselves, and a tool per step. Making each step a run (an engine record and a Tasks row) is what turns "visible in the sidebar" from a hope into a property, and gives council, review and verify the same treatment as code.

**Q-E1 — where coding runs. Decided: (a).** Recorded old → new, decided by the owner, 2026-12-06:
- **Old (2026-11-02):** "coding moves to Herdr, DSH is for work … the genie-dsh clone path is dropped" (`.genie/brainstorms/genie-v7-foundations/DESIGN.md:3`).
- **New (2026-12-06):** DSH and Herdr may both run code, with one common record: DSH copies (`genie-rs start --copy`) and Herdr worktrees (`genie-rs start`) both create v7 tasks and runs, and the Desktop shows both. Each run has exactly one executor and one writer. This replaces the 2026-11-02 decision; the genie-dsh copy path is kept and moves onto the engine (`genie-v7-host-contract`). The options not taken were (b) DSH plans and reviews while Herdr codes (a Desktop-only user could not code) and (c) the status quo (the JS glue the owner asked to stop growing).

**Council 2026-12-06 (five lenses, assess-only): proceed with conditions.** Summarized, with where each lands:
- One isolate routine covers base fetch, named branches only, push lockout, bring-back verification and reaping; the modes differ only in the final step; one parameterized suite runs over both modes (`genie-v7-host-contract` deliverable 5, T4).
- An acceptance case starts a DSH copy and a Herdr worktree at once on the same project and `genie.db`, and the push lockout is proven in both modes (`genie-v7-host-contract` T4).
- Task start, lead time and cost are defined mode-neutrally, and `mode` is exposed on task, run and board (`genie-v7-host-contract` deliverables 4 and 6, `genie-v7-host-surfaces` deliverables 4–5).
- The JS fallback gets a dated removal trigger (2027-03-31 at the latest, proposed, pending owner) and no new features (`genie-v7-host-contract` deliverable 9).
- `genie.json` v2 is kept backed up until a rollback window closes (30 days, proposed, pending owner; `genie-v7-host-contract` deliverable 10).
- Exit trigger: if the modes need mode-specific logic beyond the target dir and the final step, Q-E1 is reopened toward (b) (Risk 1).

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
| 4 | Q-E1 (a), decided by the owner, 2026-12-06, replacing the 2026-11-02 decision: DSH and Herdr may both run code on one common record; each run has exactly one executor and one writer | The Desktop is a first-class host; one record keeps two hosts honest | owner Q-E1, council 2026-12-06 |
| 5 | Review and verify read a source pinned at a SHA, cannot write it, test in a separate scratch, and are run by a verified identity distinct from the author's | Independence the review skill requires, provable from records | `skills/review/SKILL.md:10`, review E |

## Owner questions

- **Q-E1 — where does coding run?** Answered (a), decided by the owner, 2026-12-06: both hosts, one record, one executor and one writer per run; replaces the 2026-11-02 decision (old → new in Approach). Council 2026-12-06: proceed with conditions (Approach).

## Risks & Assumptions

| # | Risk | Severity | Mitigation |
|---|------|----------|------------|
| 1 | The two modes drift: one needs logic beyond its target dir and final step | Medium | The council's exit trigger: reopen Q-E1 toward (b); the one parameterized suite over both modes is where drift shows first |
| 2 | A full loop costs far more than a direct wish (brainstorm rounds averaged 498k tokens, `.genie/brainstorms/genie-v7-brainstorm-team/DESIGN.md`) | Medium | Size gate first: the direct route is the default for one decided task, as the route table says |
| 3 | E-A1 or E-A2 slips | Low | Briefs carry the skill text from the plugin's bundled copy; without E-A2 only the Bot's work folder and the team folder are allowed |
| 4 | The routing test checks instructions, not a real model's choices | Medium | A recorded live smoke on the Desktop is a delivery gate (T8), as `genie-v7-brainstorm-team` did for its integration |

## Success Criteria

Each criterion fails on dev 96ed73b (one route, no tool, stub grants) and passes after.

- [ ] **T1 rules point to the route table:** `GENIE_RULES` name `skills/genie/SKILL.md` and the full loop's seven steps, and no longer contain "then call grant_wish" as the only route. **Proof:** `plugins/genie-dsh/test/role.test.js`.
- [ ] **T2 routing cases:** for the ten scripted requests, the fake model following the instructions starts the expected first `kind` (direct `wish` for "add a --json flag to genie-rs status", `brainstorm` for "rethink how Genie publishes", `report` route for "deploys keep failing"). **Proof:** `plugins/genie-dsh/test/role.test.js`.
- [ ] **T3 every step is a row:** `start_run kind: review` creates a Tasks session and a `v7_runs` row with its `mode` and one `host`; at its end `result.verdict` is recorded. **Proof:** `plugins/genie-dsh/test/role.test.js`.
- [ ] **T4 read-only review:** the review run's checkout is detached at the recorded SHA, has no branch of its own and no push route, a write into its tree fails, its tests write only into the scratch folder, nothing it commits is brought back, and the verdict names the SHA. **Proof:** `plugins/genie-dsh/test/role.test.js`.
- [ ] **T5 reviewer identity:** a review whose host-bound session or Bot is one of the author runs' is refused before any session starts. **Proof:** `plugins/genie-dsh/test/role.test.js`.
- [ ] **T6 no stub grants, no unauthorized target:** a Genie bound to the stub `genie` folder, asked for a wish naming `automagik-si/automagik`, answers with the project choice and creates no copy; `start_run { project }` naming a repository outside the allowed projects, once directly and once through a symlink inside an allowed folder, is refused, and no Tasks session, copy or store is created. **Proof:** `plugins/genie-dsh/test/role.test.js`.
- [ ] **T7 project per run:** `grant_wish { project: <fixture repo inside an allowed project> }` from that Genie copies the fixture, not the stub. **Proof:** `plugins/genie-dsh/test/role.test.js`.
- [ ] **T8 Desktop smoke (delivery gate):** a recorded live session on the Desktop in which a real model routes one direct wish and one full-loop request through the rules, and each step appears as a row. **Proof:** the recording and its transcript, linked from the wish.

## Review deltas

The design review of 576f9dc returned BLOCKED on Q-E1; with Q-E1 decided, these changes replaced the earlier text where it stood.

- **Q-E1 (a), one executor and one writer per run:** Problem, deliverable 3, Approach (old → new, council conditions), Decision 4, Owner questions, Risk 1.
- **Truly read-only review** (SHA pin, no write, separate scratch, reviewer distinct by verified identity): deliverable 4, Decision 5; T4, T5.
- **User-named path resolved canonically and validated against the team's and Bot's allowed projects:** deliverable 5, E-A2, Decision 3; T6 (unauthorized target, no session or copy).
- **Desktop smoke kept as a gate:** deliverable 7, Risk 4; T8.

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
