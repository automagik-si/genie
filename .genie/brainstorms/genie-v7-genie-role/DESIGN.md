# Design: Genie v7 role in Automagik — Genie routes by task size through the genie skill, and every step is a visible run

| Field | Value |
|-------|-------|
| **Slug** | `genie-v7-genie-role` |
| **Date** | 2026-12-06 |
| **WRS** | 55/100 (the design author's estimate: the routing and visibility rules are settled against the code; Q-E1, the DSH coding path versus Herdr, reopens an owner decision of 2026-11-02 and goes to council) |
| **Size** | M · one genie wish (rules, run kinds, project choice) after Q-E1, plus one Automagik item (skills from a plugin) (Assumed by the design author) |
| **Phase** | 5 of the Automagik-host program; Q-E1 is answered before phase 2 starts |

<!-- Source: a backticked path in this repository at origin/dev 96ed73b (2026-11-21), a path prefixed `automagik@bde6fed:` for the Automagik repository, an incident id I-a..I-f (recorded in `.genie/brainstorms/genie-v7-copy-isolation/DESIGN.md`), "owner 2026-12-06" for the owner's direction, or a carried decision of a linked design; other words in the cell are prose. -->

## Problem

In Automagik, Genie has one move: anything to build becomes one `grant_wish`, run as a plain copy with no design, review or verification, in the single folder the Genie is bound to. When that one move failed (I-a..I-d), the Automagik project's Genie routed around it with clones and subagents the sidebar never shows (I-e). The owner's direction (owner 2026-12-06) is the opposite: Genie consumes the v7 engine as a first-class interface, with runs visible in the Desktop.

- **One route in the rules.** `GENIE_RULES` (`plugins/genie-dsh/src/host/genie.js:49-57`) tell Genie to agree on the wish "in a sentence or two, then call grant_wish" and "Do not do the wish yourself in this chat" (`:56`). There is no brainstorm, design review, plan review, council, verify or implementation review route, though the `genie` skill defines all of them, with a precedence order (`skills/genie/SKILL.md`), and the repository ships 18 skills (`skills/`).
- **No skills in the Bot host.** genie-dsh ships no skill and names none (no `skill` in `plugins/genie-dsh/src` or its manifest); the team has its own skill library (`automagik@bde6fed:apps/bots-dsh/src/host/skill-library.js`), which Genie's skills never reach.
- **One project per Genie, picked by folder.** `repositoryFor` takes the Bot's working folder and, for a folder named `genie` that is not a repository, makes a stub with one empty commit and no remote (`genie.js:347-366`, `plugins/genie-dsh/src/host/git.js:110-121`). I-c was a wish for Automagik granted in that stub: the agent imported Automagik history into its copy by hand.
- **Hidden work.** Subagents spawned from a chat are not Tasks rows; a wish is (`genie.js:599-605`, `rt.startTask`). I-e moved the work from the second to the first.
- **The coding path is an open owner question.** genie-v7-foundations was superseded on 2026-11-02: "coding moves to Herdr, DSH is for work … the genie-dsh clone path is dropped" (`.genie/brainstorms/genie-v7-foundations/DESIGN.md:3`, `.genie/INDEX.md:84`). Yet `plugins/genie-dsh` still ships its coding path, and "Removing `plugins/genie-dsh`'s coding path" is "an open owner question" (`.genie/brainstorms/genie-v7-tasks/DESIGN.md:42`). The owner's 2026-12-06 direction makes the Desktop a first-class Genie host, which presses that question.

## Scope

### IN

| # | Deliverable | Files changed | Source |
|---|-------------|---------------|--------|
| 1 | **Rules v2: route through the `genie` skill.** `GENIE_RULES` shrink to the role and a pointer: read the request, follow `skills/genie/SKILL.md`'s route table and precedence, and size the work. One decided, bounded task → a direct wish. Anything bigger or undecided → the full loop: brainstorm → design review → wish (plan) → plan review → work → implementation review → PR. The rules name each step's tool (deliverable 3) and keep today's honesty lines (outcome words, "local branch, not published"). | `plugins/genie-dsh/src/host/genie.js` (`:49-57`) | `skills/genie/SKILL.md`, owner 2026-12-06 |
| 2 | **The skills reach Genie and its runs.** genie-dsh contributes the shipped `skills/` to the team's skill library, feature-detected (Automagik item E-A1); a run's brief names the skill it follows (`review`, `council`, `verify`, `brainstorm`, `report`, `wish`, `work`, `fix`). Without E-A1, the brief carries the skill's text, read from the plugin's bundled copy. | `plugins/genie-dsh/src/host/skills.js` (new), `plugins/genie-dsh/package.json` (`files`), `plugins/genie-dsh/src/host/genie.js` | R1 ("skills stay portable", `.genie/INDEX.md:20`) |
| 3 | **Every step is a run.** One Genie tool, `start_run { kind, title, brief, target? }`, with `kind` in `wish`, `brainstorm`, `report`, `review`, `council`, `verify`, `work`, `fix`. Each is a Tasks session (`rt.startTask`) recorded with `genie-rs run open` (`genie-v7-host-contract` deliverable 7) and ended with `run end`, so it is a row, a card and a board entry (`genie-v7-host-surfaces`). Review and verify runs get a read-only copy of the branch under review (no push route, no write-back) and a reviewer different from the author, as `skills/review/SKILL.md` requires; their verdict goes to `v7_runs.result`. `grant_wish` stays as the `wish` kind's name. | `plugins/genie-dsh/src/host/runs.js`, `plugins/genie-dsh/src/host/genie.js` | `skills/review/SKILL.md`, I-e |
| 4 | **The project is chosen per run, from the team's projects.** `start_run` and `grant_wish` take an optional `project` (a path the user named, or one of the Genie's known projects, each resolved by `genie-rs project`). A request about a repository that is not the bound project is answered with the choice, never granted in a stub: "This Genie works in <p>, which is not <repo>. Name a checkout of <repo> as the project, or bind a Genie to it." The stub `genie` folder stays for chat-only use and refuses wishes that name another repository. | `plugins/genie-dsh/src/host/genie.js` (`repositoryFor` `:347-366`) | I-c |
| 5 | **No hidden work.** The rules say: work that changes a repository runs as a run, never as a subagent of Genie's chat; council and verify run as runs, so the owner sees them. | `plugins/genie-dsh/src/host/genie.js` | I-e |
| 6 | **Acceptance cases.** Routing cases as data: ten requests (from `skills/genie/SKILL.md`'s worked examples and the incidents), each with the expected first `kind`, checked against the instructions by a scripted fake model that follows the route table, plus the tool-level cases T3–T6. | `plugins/genie-dsh/test/role.test.js` (new) | `skills/genie/SKILL.md` |

### IN — Automagik item (the automagik repository's RFC)

| # | Deliverable | Files changed | Source |
|---|-------------|---------------|--------|
| E-A1 | **Skills from a plugin.** A plugin can contribute a folder of skills to the team's skill library, versioned with the plugin, visible to the Bots the plugin names and to their task sessions. | `automagik:apps/bots-dsh/src/host/skill-library.js` | `automagik@bde6fed:apps/bots-dsh/src/host/skill-library.js` |

### OUT

- **The saved-workflow path** (`.claude/workflows/*.js` via `plugins/dsh-workflow-loader`). Runs here are team sessions so they are rows; a workflow run is one invisible session per stage. Trigger: the loader gains per-stage Tasks rows (Source: `.genie/INDEX.md:31`).
- **Per-role models for runs.** `genie-v7-brainstorm-team`'s crew settings own that (Source: `.genie/brainstorms/genie-v7-brainstorm-team/DESIGN.md`).
- **Publishing (push, PR, merge).** Program wish 2 (delivery) is still simmering; runs end at a local branch or a scoped follow-up as today (Source: `.genie/INDEX.md:19`).

## Approach

Make the Desktop's Genie the same Genie the skills describe. The route table already exists and is tested; the Bot host lacks only the rules that point to it, the skills themselves, and a tool per step. Making each step a run (an engine record and a Tasks row) is what turns "visible in the sidebar" from a hope into a property, and gives council, review and verify the same treatment as code.

**Q-E1 — the open decision for council.** Where does coding run when the owner talks to Genie in the Desktop?
- **(a) Both hosts code, one record.** DSH copies (`genie-rs start --copy`) and Herdr worktrees (`genie-rs start`) both create v7 tasks and runs; the Desktop shows both. Reverses "the genie-dsh clone path is dropped" (2026-11-02). Cost: two isolation modes, one routine (`genie-v7-host-contract` deliverable 5).
- **(b) DSH plans and reviews; Herdr codes.** `start_run kind: wish|work|fix` dispatches a Herdr worker through `genie-rs start` (worktree mode) and the Desktop shows its run read-only. Keeps the 2026-11-02 decision. Cost: the Desktop depends on Herdr being installed and running; a Desktop-only user cannot code.
- **(c) Status quo.** genie-dsh keeps its copy path outside the engine. Cost: the TS/JS glue the owner asked to stop investing in.
- **Author's recommendation: (a)**, because the 2026-12-06 direction names the Desktop as a first-class interface and phase 1 already repairs the copy path; but it changes an approved decision, so it must be asked as old → new and answered by the owner, not settled here.

Alternatives considered:
- **Keep one route and fix only the copy.** Lost: I-e shows a Genie with one move routes around the host when the move fails; review and council stay invisible.
- **Run the loop as subagents of Genie's chat.** Lost: that is I-e.
- **Encode the routing in plugin code** (a classifier picking `kind`). Lost: the `genie` skill is the portable source (R1); a second router drifts.

**TS→Rust compatibility.** Builds on phase 2's runs and project verbs; adds no TS. The rules, the skills contribution and the tools are host-adapter JS that v7 keeps. If council picks (b), deliverable 3's coding kinds call `genie-rs start` in worktree mode and the copy path is deleted.

## Simplicity Case

- **Simplest complete design:** shorter rules that point to an existing route table, one tool with a `kind`, one optional `project` argument.
- **Added machinery:** read-only review copies (the review skill's independence rule); skills from a plugin (the runs cannot follow skills they cannot read).
- **Deferred until measured:** model routing per run kind (owned by brainstorm-team); a Herdr dispatch path (only if Q-E1 picks (b)).
- **Complexity removed:** a route table restated in plugin rules, invisible subagents, wishes granted in a stub repository.

## Decisions

| # | Decision | Rationale | Source |
|---|----------|-----------|--------|
| 1 | Routing follows `skills/genie/SKILL.md`; the plugin rules only point to it | One router, portable | R1, `skills/genie/SKILL.md` |
| 2 | Every lifecycle step is a run with an engine record and a Tasks row | Visibility as a property | owner 2026-12-06, I-e |
| 3 | A wish for another repository is never granted in the stub folder | I-c | `genie.js:347-366` |
| 4 | Q-E1 (pending council and owner): the coding host | Reopens 2026-11-02 | `.genie/brainstorms/genie-v7-tasks/DESIGN.md:42` |

## Risks & Assumptions

| # | Risk | Severity | Mitigation |
|---|------|----------|------------|
| 1 | Q-E1 picks (b), and phases 1–2's copy mode becomes temporary | Medium | Phase 1 is needed regardless (the shipped plugin is broken today); phase 2's `isolate` routine serves worktree mode either way |
| 2 | A full loop costs far more than a direct wish (brainstorm rounds averaged 498k tokens, `.genie/brainstorms/genie-v7-brainstorm-team/DESIGN.md`) | Medium | Size gate first: the direct route is the default for one decided task, as the route table says |
| 3 | E-A1 slips | Low | Briefs carry the skill text from the plugin's bundled copy |
| 4 | The routing test checks instructions, not a real model's choices | Medium | A recorded live smoke on the Desktop is a delivery gate, as `genie-v7-brainstorm-team` did for its integration |

## Success Criteria

Each criterion fails on dev 96ed73b (one route, no tool, stub grants) and passes after.

- [ ] **T1 rules point to the route table:** `GENIE_RULES` name `skills/genie/SKILL.md` and the full loop's seven steps, and no longer contain "then call grant_wish" as the only route. **Proof:** `plugins/genie-dsh/test/role.test.js`.
- [ ] **T2 routing cases:** for the ten scripted requests, the fake model following the instructions starts the expected first `kind` (direct `wish` for "add a --json flag to genie-rs status", `brainstorm` for "rethink how Genie publishes", `report` route for "deploys keep failing"). **Proof:** `plugins/genie-dsh/test/role.test.js`.
- [ ] **T3 every step is a row:** `start_run kind: review` creates a Tasks session and a `v7_runs` row; at its end `result.verdict` is recorded. **Proof:** `plugins/genie-dsh/test/role.test.js`.
- [ ] **T4 read-only review:** the review run's copy has no `wish/` branch of its own, no push route, and nothing it commits is brought back. **Proof:** `plugins/genie-dsh/test/role.test.js`.
- [ ] **T5 no stub grants:** a Genie bound to the stub `genie` folder, asked for a wish naming `automagik-si/automagik`, answers with the project choice and creates no copy. **Proof:** `plugins/genie-dsh/test/role.test.js`.
- [ ] **T6 project per run:** `grant_wish { project: <fixture repo> }` from that Genie copies the fixture, not the stub. **Proof:** `plugins/genie-dsh/test/role.test.js`.

## Next Step

Convene council on Q-E1 and record the owner's answer (old → new) before phase 2 starts. Then, after an independent design review returns SHIP, persist the evidence below and verify its content digest before running `wish`.

<!-- genie-design-review:start -->
## Design Review Evidence

- **Verdict:** PENDING
- **Reviewed content SHA-256:** PENDING
- **Reviewer:** PENDING
- **Reviewed at:** PENDING
<!-- genie-design-review:end -->
