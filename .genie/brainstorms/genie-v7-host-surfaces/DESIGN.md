# Design: Genie v7 host surfaces — the Desktop draws the board, runs and design cards from engine state, with no second state

| Field | Value |
|-------|-------|
| **Slug** | `genie-v7-host-surfaces` |
| **Date** | 2026-12-06 |
| **WRS** | 65/100 (the design author's estimate: sources and render paths are settled against the code; the board's home in the Desktop, Q-D1, waits for an Automagik answer) |
| **Size** | M · one genie wish, two groups: (1) `genie-rs designs` and card documents, (2) genie-dsh rows, cards and board; plus one optional Automagik slot (Assumed by the design author) |
| **Phase** | 4 of the Automagik-host program, after `genie-v7-run-messages` |

<!-- Source: a backticked path in this repository at origin/dev 96ed73b (2026-11-21), a path prefixed `automagik@bde6fed:` for the Automagik repository, an incident id I-a..I-f (recorded in `.genie/brainstorms/genie-v7-copy-isolation/DESIGN.md`), "owner 2026-12-06" for the owner's direction, or a carried decision of a linked design; other words in the cell are prose. -->

## Problem

The owner wants board, state and runs shown natively in the Desktop (owner 2026-12-06), but every Genie surface there today draws from a copy that the plugin or the team keeps beside the engine, and the design lifecycle (brainstorm, design review, council) has no state a host can read at all.

- **Wish rows come from `genie.json`.** The plugin publishes its own wish list through `rt.hooks.view` (`plugins/genie-dsh/src/host/genie.js:777-799`), and the client shows at most 3 ended wishes under Genie (`plugins/genie-dsh/src/client/wishes.js:4-18`, `plugins/genie-dsh/src/client/index.js:51-52`).
- **Tasks rows come from `state.json`.** The sidebar's Tasks are the team's task records (`automagik@bde6fed:apps/bots-dsh/src/host/channel.js:295-299`); a group goal is `room.goal` in the same file (`automagik@bde6fed:apps/bots-dsh/src/host/goals.js:1-4`). Neither knows a Genie task, run or outcome.
- **The DSH board reads TS cards.** `plugins/dsh-genie-board` serves `/api/genie-board/*` by shelling to `genie board --json` and `genie task …` (`plugins/dsh-genie-board/src/service.ts:35-50`, `:140-159`; aggregate `schemaVersion: 1`, `src/term-commands/v5-board.ts:489`). It needs `genie` on the host (`plugins/dsh-genie-board/src/process.ts:59`) and never sees v7 tasks or wishes.
- **Design state is unreadable by a host.** A design's status is a header table and a review evidence block in `DESIGN.md` (`skills/brainstorm/references/design-template.md`), its lane a line in `.genie/INDEX.md`; council and review notes are machine-local (`.gitignore:92-97`). Only the TS doctor and the stamp script read them.
- **The render paths are inline-only.** `show_view` takes an inline view object and `show_canvas` an inline program (Main Bot only) (`automagik@bde6fed:apps/bots-dsh/src/host/tools.js:1089-1110`); neither reads a file. Plugins extend the team through `rt.hooks.view`/`endpoint`/`live` (`automagik@bde6fed:apps/bots-dsh/src/host/extend.js:232-247`) and the client registries `botChildren`, `chatSuggestions` and `toolCards` (`plugins/genie-dsh/src/client/core.js`, used at `index.js:9`).

## Scope

### IN

| # | Deliverable | Files changed | Source |
|---|-------------|---------------|--------|
| 1 | **`genie-rs designs --project <p> --json`: design cards as engine documents.** One `{schema:"genie-host/v1", kind:"card", card:"design", slug, title, date, wrs, size, phase, lane, review:{verdict, digest, reviewer, at}}` per `.genie/brainstorms/*/DESIGN.md`: the header table's fields, the evidence block between its markers, and the slug's `.genie/INDEX.md` section (Raw, Simmering, Ready, Poured, Shipped, Superseded). Read-only; unknown header fields are ignored; a malformed evidence block is `review: null` with `review_error`. The parse rules are the ones `skills/brainstorm/references/design-review-evidence.mjs` already applies, ported, and a parity test runs both on every tracked design. | `crates/genie-tasks/src/designs.rs` (new), `crates/genie-rs/src/lib.rs`, `crates/genie-tasks/tests/designs.rs` (new) | `skills/brainstorm/references/design-review-evidence.mjs` |
| 2 | **Run cards.** A review, council, verify or brainstorm run writes its result into `v7_runs.result` at `run end` (`genie-v7-host-contract` deliverable 6): `{verdict: SHIP\|FIX-FIRST\|BLOCKED\|null, summary, artifact (repo-relative path), digest}`. `run list --json` carries it, so a card is a run with a result. No council or review text is stored beyond `summary` (one line, 300 characters). | `crates/genie-tasks/src/runs.rs`, `crates/genie-rs/src/lib.rs` | `skills/review/SKILL.md` (verdicts) |
| 3 | **One render function per card kind, in the client.** `cardView(doc)` is pure and maps a `genie-host/v1` document to the client's elements: a design card (title, lane chip, WRS, size, phase, review verdict with reviewer and time), a run card (kind, state words, verdict, summary, branch, artifact link). A `show_card { slug \| run }` Genie tool fetches the document from `genie-rs` and returns it; the client draws it through the `toolCards` registry, as the grant refusal card already is (`plugins/genie-dsh/src/client/grant-card.js`). | `plugins/genie-dsh/src/client/cards.js` (new), `plugins/genie-dsh/src/client/index.js`, `plugins/genie-dsh/src/host/cards.js` (new), `plugins/genie-dsh/client.js` (rebuilt) | `plugins/genie-dsh/src/client/index.js:54` |
| 4 | **Runs as rows, from the engine.** The view hook publishes `{runs: [...]}` from `genie-rs run list` per Genie project, keyed by `sessionId`, instead of `genie.json`'s wishes. Under Genie the row lists the latest runs of every kind (not only wishes, not only 3 ended ones) with their words and error; a running run is still the team's own task thread, so the plugin adds only its run words to it. | `plugins/genie-dsh/src/host/genie.js`, `plugins/genie-dsh/src/client/wishes.js`, `plugins/genie-dsh/src/client/index.js` | `genie.js:777-799` |
| 5 | **The board.** A `show_board` Genie tool and a board card render `genie-rs list --json` (tasks by `lane`: Working, Review, Merged, Closed, the order `host --json` gives) with each task's runs beneath it and design cards in a Designs column. Where Automagik offers a plugin panel slot (Q-D1, feature-detected), the same component mounts there and refreshes on the plugin's own `session/event` turn ends, never on a timer. | `plugins/genie-dsh/src/client/board.js` (new), `plugins/genie-dsh/src/host/cards.js` (new) | `.genie/brainstorms/genie-v7-board/DESIGN.md` row 6 |
| 6 | **No second state, enforced.** `genie.json` keeps only `{run, sessionId}` pointers (`genie-v7-host-contract` deliverable 9); nothing Genie-specific is written to the team's `state.json`. A test deletes every pointer's derived field and the rows, cards and board are unchanged; a change in `genie.db` changes them. | `plugins/genie-dsh/test/surfaces.test.js` (new) | owner 2026-12-06 |

### OUT

- **dsh-genie-board's TS-card board.** It keeps serving TS cards for hosts with the CLI installed. Trigger to re-point it at `genie-host/v1` or retire it: the TS card migration (Q-B2 in `genie-v7-host-contract`) (Source: `plugins/dsh-genie-board/src/service.ts`).
- **The brainstorm's live activity** (phases and agents of a running team). It is session state the client reads from the Lead's `agentTeam` projection, as `genie-v7-brainstorm-team` rows 4–5 design it; it is not a second store (Source: `.genie/brainstorms/genie-v7-brainstorm-team/DESIGN.md`).
- **Cost and time on cards.** usagemeter owns them; `genie-rs list` already joins its numbers (Source: `crates/genie-rs/src/lib.rs:204-223`).
- **Editing from the Desktop** (move a card, stamp a review). Read-only, as the Herdr board (Source: `.genie/brainstorms/genie-v7-board/DESIGN.md`).
- **Writing Genie data into `room.goal`.** A group goal stays the team's (Source: `automagik@bde6fed:apps/bots-dsh/src/host/goals.js:1-4`).

## Approach

The engine already holds tasks and, after phase 2, runs; design status already lives in tracked files. So the host needs read verbs that turn both into typed documents, and render functions that draw them. Every surface is then a projection: rows, cards and board all come from `genie-rs` documents fetched at render time, and the plugin stores nothing but pointers from a host session to a run.

Render where the Desktop already lets a plugin draw: `botChildren` for rows, `toolCards` for cards in a chat, and a panel slot only if Automagik offers one. `show_view` and `show_canvas` are left alone: they take inline objects built by a model, which would make a model the copier of engine state.

Alternatives considered:
- **Re-point dsh-genie-board as the Desktop board.** Lost for now: it needs the `genie` CLI on the host, the Desktop does not install it, and its UI is built around TS cards and claims.
- **Mirror runs into the team's `tasks` in `state.json`.** Lost: a second state with its own trimming (the team keeps 60 task records, foundations risk 5).
- **Have Genie build `show_view` objects from the JSON.** Lost: a model re-typing engine state is a copy that can drift in every message.
- **Parse `DESIGN.md` in the plugin.** Lost: JS glue that dies in v7; Rust owns the parse once, beside the stamp's own rules.

**TS→Rust compatibility.** Advances v7: design and run documents move into Rust (`designs`, `run list`), and the TS-card board is explicitly not extended. The genie-dsh render code is host-adapter code that v7 keeps.

## Simplicity Case

- **Simplest complete design:** one new read verb, one result field, three pure render functions, no stored state.
- **Added machinery:** the parity test with the stamp script (two parsers of one format must agree); the optional panel slot (the owner asked for a native board, and a chat card alone is not a board).
- **Deferred until measured:** caching documents in the client (trigger: `designs --json` over 200 ms on this repository's 29 tracked designs (34 with this program's five)); a design-lane writer (trigger: an owner request to move designs from the Desktop).
- **Complexity removed:** `genie.json`'s wish list, the 3-row limit, model-built views of engine state.

## Decisions

| # | Decision | Rationale | Source |
|---|----------|-----------|--------|
| 1 | The single source of truth is `genie.db` (`v7_` tables) plus tracked design files, read through `genie-rs` | No second state | owner 2026-12-06 |
| 2 | Cards are typed `genie-host/v1` documents drawn by pure client functions | One mapping, testable without a model | `plugins/genie-dsh/src/client/grant-card.js` |
| 3 | The plugin stores only session → run pointers | Rows and board survive deleting any derived copy | `genie.js:777-799` |
| 4 | Refresh on turn ends the plugin already hears, never on a timer | Zero-daemon spirit inside the host | v7-tasks `:63` |

## Risks & Assumptions

| # | Risk | Severity | Mitigation |
|---|------|----------|------------|
| 1 | Q-D1: no plugin panel slot in Automagik, so the board is only a chat card | Medium | Ask in the Automagik RFC of `genie-v7-run-messages`; the card works without it |
| 2 | Design headers vary across older designs | Low | Unknown fields ignored; missing ones null; the parity test runs on every tracked design |
| 3 | A project with no `genie.db` shows no tasks | Low | `genie-rs init` (`genie-v7-host-contract` deliverable 8); the board says "no Genie state yet" with the fix |

## Success Criteria

Each criterion fails on dev 96ed73b (no verb, no card, or rows from `genie.json`) and passes after.

- [ ] **T1 design cards:** `genie-rs designs --project . --json` on this repository returns one card per tracked `DESIGN.md`, and for each the verdict and digest equal what `design-review-evidence.mjs verify` reads. **Proof:** `crates/genie-tasks/tests/designs.rs`.
- [ ] **T2 run cards:** a review run ended with `verdict: FIX-FIRST` appears in `run list --json` with that verdict and its summary capped at 300 characters. **Proof:** `crates/genie-tasks/tests/runs.rs`.
- [ ] **T3 pure render:** `cardView` on the golden documents of `genie-host/v1` yields the expected element trees; a missing optional field renders "–". **Proof:** `plugins/genie-dsh/test/cards.test.js` (new).
- [ ] **T4 no second state:** with runs only in `genie.db`, deleting `genie.json` except its pointers leaves rows and board unchanged; adding a run event changes them; `state.json` gains no Genie key. **Proof:** `plugins/genie-dsh/test/surfaces.test.js`.
- [ ] **T5 every run kind:** a review run and a wish run of one Genie both show under it, beyond the old limit of 3. **Proof:** `plugins/genie-dsh/test/surfaces.test.js`.

## Next Step

After an independent design review returns SHIP, persist the evidence below and verify its content digest before running `wish`.

<!-- genie-design-review:start -->
## Design Review Evidence

- **Verdict:** PENDING
- **Reviewed content SHA-256:** PENDING
- **Reviewer:** PENDING
- **Reviewed at:** PENDING
<!-- genie-design-review:end -->
