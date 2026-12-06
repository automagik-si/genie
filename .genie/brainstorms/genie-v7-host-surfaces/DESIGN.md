# Design: Genie v7 host surfaces — the Desktop draws the board, runs and design cards from engine state, with no second state

| Field | Value |
|-------|-------|
| **Slug** | `genie-v7-host-surfaces` |
| **Date** | 2026-12-06 |
| **WRS** | 75/100 (the design author's estimate: sources and render paths are settled against the code, and Q-D1 is decided; the panel slot is optional and Automagik's) |
| **Size** | M · one genie wish, two groups: (1) `genie-rs designs` and card documents, (2) genie-dsh rows, cards and board; plus one optional Automagik slot (Assumed by the design author) |
| **Phase** | 4 of the Automagik-host program, after `genie-v7-run-messages` |

<!-- Source: a backticked path in this repository at origin/dev 96ed73b (2026-11-21), a path prefixed `automagik@bde6fed:` for the Automagik repository, an incident id I-a..I-f (recorded in `.genie/brainstorms/genie-v7-copy-isolation/DESIGN.md`), "owner 2026-12-06" for the owner's direction, "owner Q-D1" for the decision of 2026-12-06 recorded below, "review D" for the FIX-FIRST design review of 576f9dc, or a carried decision of a linked design; other words in the cell are prose. -->

## Problem

The owner wants board, state and runs shown natively in the Desktop (owner 2026-12-06), but every Genie surface there today draws from a copy that the plugin or the team keeps beside the engine, and the design lifecycle (brainstorm, design review, council) has no state a host can read at all.

- **Wish rows come from `genie.json`.** The plugin publishes its own wish list through `rt.hooks.view` (`plugins/genie-dsh/src/host/genie.js:777-799`), and the client shows at most 3 ended wishes under Genie (`plugins/genie-dsh/src/client/wishes.js:4-18`, `plugins/genie-dsh/src/client/index.js:51-52`).
- **Tasks rows come from `state.json`.** The sidebar's Tasks are the team's task records (`automagik@bde6fed:apps/bots-dsh/src/host/channel.js:295-299`); a group goal is `room.goal` in the same file (`automagik@bde6fed:apps/bots-dsh/src/host/goals.js:1-4`). Neither knows a Genie task, run or outcome.
- **The DSH board reads TS cards.** `plugins/dsh-genie-board` serves `/api/genie-board/*` by shelling to `genie board --json` and `genie task …` (`plugins/dsh-genie-board/src/service.ts:35-50`, `:140-159`; aggregate `schemaVersion: 1`, `src/term-commands/v5-board.ts:489`). It needs `genie` on the host (`plugins/dsh-genie-board/src/process.ts:59`) and never sees v7 tasks or wishes.
- **Design state is unreadable by a host.** A design's status is a header table and a review evidence block in `DESIGN.md` (`skills/brainstorm/references/design-template.md`), its lane a line in `.genie/INDEX.md`; council and review notes are machine-local (`.gitignore:92-97`). Only the TS doctor and the stamp script read them, and only the script's `verify` decides whether a SHIP is valid: the verdict must be SHIP and the recorded digest must equal the digest of the current text, with a reviewer and a UTC time (`skills/brainstorm/references/design-review-evidence.mjs:124-150`). A verdict that merely reads SHIP is not an approval.
- **The render paths are inline-only.** `show_view` takes an inline view object and `show_canvas` an inline program (Main Bot only) (`automagik@bde6fed:apps/bots-dsh/src/host/tools.js:1089-1110`); neither reads a file. Plugins extend the team through `rt.hooks.view`/`endpoint`/`live` (`automagik@bde6fed:apps/bots-dsh/src/host/extend.js:232-247`) and the client registries `botChildren`, `chatSuggestions` and `toolCards` (`plugins/genie-dsh/src/client/core.js`, used at `index.js:9`).

## Scope

### IN

| # | Deliverable | Files changed | Source |
|---|-------------|---------------|--------|
| 1 | **`genie-rs designs --project <p> --json`: design cards as engine documents, with the approval verified in Rust.** One `{schema:"genie-host/v1", kind:"card", card:"design", slug, title, date, wrs, size, phase, lane, review:{verdict, digest, reviewer, at, valid, violations}}` per `.genie/brainstorms/*/DESIGN.md`: the header table's fields, the evidence block between its markers, and the slug's `.genie/INDEX.md` section (Raw, Simmering, Ready, Poured, Shipped, Superseded). `valid` is true only when Rust's port of `designReviewViolations` (`design-review-evidence.mjs:124-150`) finds none on the file as it is now: verdict SHIP, digest equal to the recomputed digest of the reviewable text, reviewer present, UTC time. A design changed after its stamp is `valid: false` with "design changed after review". A malformed evidence block is `review: null` with `review_error`, never `valid`. Read-only; unknown header fields are ignored. Every path is resolved canonically inside the project root: a design or artifact path that leaves it, directly or through a symlink, is not read and is reported as `path_error`. A parity test runs both parsers on every tracked design and on the fixtures of T6. | `crates/genie-tasks/src/designs.rs` (new), `crates/genie-rs/src/lib.rs`, `crates/genie-tasks/tests/designs.rs` (new) | `design-review-evidence.mjs:83-150`, review D |
| 2 | **Run cards.** A review, council, verify or brainstorm run writes its result into `v7_runs.result` at `run end` (`genie-v7-host-contract` deliverable 6): `{verdict: SHIP\|FIX-FIRST\|BLOCKED\|null, summary, artifact (repo-relative path), digest}`. Rust resolves `artifact` canonically against the project root at write and at read; one outside it (including through a symlink) is stored and printed as `artifact: null, artifact_error`. `run list --json` carries it, so a card is a run with a result. No council or review text is stored beyond `summary` (one line, 300 characters). | `crates/genie-tasks/src/runs.rs`, `crates/genie-rs/src/lib.rs` | `skills/review/SKILL.md` (verdicts), review D |
| 3 | **One render function per card kind, in the client; documents render as inert text.** `cardView(doc)` is pure and maps a `genie-host/v1` document to the client's elements: a design card (title, lane chip, WRS, size, phase, and "Approved" only when `review.valid` is true, else "No valid approval" with the first violation), a run card (kind, mode, state words, verdict, summary, branch, artifact). Every string from a document is drawn as plain text: no markup, no link is built from it, and the artifact opens only through the engine's checked path, never from a `null` or errored one. The client never decides validity: it renders what Rust verified. A `show_card { slug \| run }` Genie tool fetches the document from `genie-rs` and returns it; the client draws it through the `toolCards` registry, as the grant refusal card already is (`plugins/genie-dsh/src/client/grant-card.js`). | `plugins/genie-dsh/src/client/cards.js` (new), `plugins/genie-dsh/src/client/index.js`, `plugins/genie-dsh/src/host/cards.js` (new), `plugins/genie-dsh/client.js` (rebuilt) | `plugins/genie-dsh/src/client/index.js:54`, review D |
| 4 | **Runs as rows, from the engine.** The view hook publishes `{runs: [...]}` from `genie-rs run list` per Genie project, keyed by `sessionId`, instead of `genie.json`'s wishes. Under Genie the row lists the latest runs of every kind (not only wishes, not only 3 ended ones) with their words, mode and error; a running run is still the team's own task thread, so the plugin adds only its run words to it. | `plugins/genie-dsh/src/host/genie.js`, `plugins/genie-dsh/src/client/wishes.js`, `plugins/genie-dsh/src/client/index.js` | `genie.js:777-799` |
| 5 | **The board: a card first.** A `show_board` Genie tool returns a board card that renders `genie-rs list --json` (tasks by `lane`: Working, Review, Merged, Closed, the order `host --json` gives, with `mode`) with each task's runs beneath it and design cards in a Designs column. Where Automagik offers a supported plugin panel slot (feature-detected), the same component mounts there; without one, the card is the board. The board reads the engine when it opens, when focus returns to it, on an explicit refresh action, and on the plugin's own `session/event` turn ends; never on a timer, never by polling. If `genie-rs` is missing, refuses, or fails, the board says "Genie engine unavailable" with the fix, never an empty board; a project with no `genie.db` says "no Genie state yet" with the `init` fix. | `plugins/genie-dsh/src/client/board.js` (new), `plugins/genie-dsh/src/host/cards.js` (new) | `.genie/brainstorms/genie-v7-board/DESIGN.md` row 6, owner Q-D1, review D |
| 6 | **No second state, enforced.** `genie.json` keeps only `{run, sessionId}` pointers (`genie-v7-host-contract` deliverable 10); nothing Genie-specific is written to the team's `state.json`, and no board is persisted beside `genie.db`. A test deletes every pointer's derived field and the rows, cards and board are unchanged; a change in `genie.db` changes them. | `plugins/genie-dsh/test/surfaces.test.js` (new) | owner 2026-12-06 |

### OUT

- **dsh-genie-board's TS-card board.** It keeps serving TS cards for hosts with the CLI installed. Trigger to re-point it at `genie-host/v1` or retire it: the TS card migration after `genie-v7-host-contract` merges (Source: `plugins/dsh-genie-board/src/service.ts`).
- **The brainstorm's live activity** (phases and agents of a running team). It is session state the client reads from the Lead's `agentTeam` projection, as `genie-v7-brainstorm-team` rows 4–5 design it; it is not a second store (Source: `.genie/brainstorms/genie-v7-brainstorm-team/DESIGN.md`).
- **Cost and time on cards.** usagemeter owns them; `genie-rs list` already joins its numbers, mode-neutral (Source: `crates/genie-rs/src/lib.rs:204-223`, `genie-v7-host-contract` deliverable 4).
- **Editing from the Desktop** (move a card, stamp a review). Read-only, as the Herdr board (Source: `.genie/brainstorms/genie-v7-board/DESIGN.md`).
- **Writing Genie data into `room.goal`.** A group goal stays the team's (Source: `automagik@bde6fed:apps/bots-dsh/src/host/goals.js:1-4`).
- **A native panel without a supported slot.** Owner Q-D1: card first (Source: owner Q-D1).

## Approach

The engine already holds tasks and, after phase 2, runs; design status already lives in tracked files. So the host needs read verbs that turn both into typed, verified documents, and render functions that draw them. Every surface is then a projection: rows, cards and board all come from `genie-rs` documents fetched at render time, and the plugin stores nothing but pointers from a host session to a run. Rust decides whether an approval is valid and whether a path is inside the project; the client only draws.

Render where the Desktop already lets a plugin draw: `botChildren` for rows, `toolCards` for cards in a chat (the board first among them), and a panel slot only if Automagik offers a supported one, with the same component. `show_view` and `show_canvas` are left alone: they take inline objects built by a model, which would make a model the copier of engine state.

Alternatives considered:
- **Re-point dsh-genie-board as the Desktop board.** Lost for now: it needs the `genie` CLI on the host, the Desktop does not install it, and its UI is built around TS cards and claims.
- **Mirror runs into the team's `tasks` in `state.json`.** Lost: a second state with its own trimming (the team keeps 60 task records, foundations risk 5).
- **Have Genie build `show_view` objects from the JSON.** Lost: a model re-typing engine state is a copy that can drift in every message.
- **Parse `DESIGN.md` or check digests in the plugin.** Lost: JS glue that dies in v7, and a second verifier; Rust owns the parse and the check once, beside the stamp's own rules.
- **Refresh on a timer.** Lost: polling; open, focus, explicit refresh and turn ends cover a change made elsewhere.

**TS→Rust compatibility.** Advances v7: design and run documents move into Rust (`designs`, `run list`), and the TS-card board is explicitly not extended. The genie-dsh render code is host-adapter code that v7 keeps.

## Simplicity Case

- **Simplest complete design:** one new read verb, one result field, three pure render functions, no stored state.
- **Added machinery:** the parity test with the stamp script (two parsers of one format must agree, including on validity); canonical path checks (an artifact link must not leave the project); the optional panel slot (the owner asked for a native board; Q-D1 makes the card first).
- **Deferred until measured:** caching documents in the client (trigger: `designs --json` over 200 ms on this repository's 34 tracked designs); a design-lane writer (trigger: an owner request to move designs from the Desktop).
- **Complexity removed:** `genie.json`'s wish list, the 3-row limit, model-built views of engine state, a client-side notion of approval.

## Decisions

| # | Decision | Rationale | Source |
|---|----------|-----------|--------|
| 1 | The single source of truth is `genie.db` (`v7_` tables) plus tracked design files, read through `genie-rs` | No second state | owner 2026-12-06 |
| 2 | Cards are typed `genie-host/v1` documents drawn by pure client functions as inert text | One mapping, testable without a model; no document string becomes markup or a link | `plugins/genie-dsh/src/client/grant-card.js`, review D |
| 3 | The plugin stores only session → run pointers | Rows and board survive deleting any derived copy | `genie.js:777-799` |
| 4 | Refresh on open, focus return, explicit action and turn ends; never on a timer | Zero-daemon spirit inside the host, and an external change still shows | v7-tasks `:63`, review D |
| 5 | A readable SHIP is not a valid SHIP: Rust verifies the digest; the client shows approval only when Rust says valid | A design edited after its stamp must not look approved | `design-review-evidence.mjs:124-150`, review D |
| 6 | Q-D1, decided by the owner, 2026-12-06: card first (`show_board` as a card); a native panel only with a supported slot, same component | Works on today's Desktop; no host change required | owner Q-D1 |

## Owner questions

- **Q-D1 — where does the board live in the Desktop?** Answered, decided by the owner, 2026-12-06: card first (`show_board` as a card); a native panel only where Automagik offers a supported slot, with the same component.

## Risks & Assumptions

| # | Risk | Severity | Mitigation |
|---|------|----------|------------|
| 1 | No supported panel slot in Automagik, so the board is only a chat card | Low | Decided as acceptable (Q-D1); the slot is feature-detected when it appears |
| 2 | Design headers vary across older designs | Low | Unknown fields ignored; missing ones null; the parity test runs on every tracked design |
| 3 | A project with no `genie.db` shows no tasks | Low | The board says "no Genie state yet" with the explicit `genie-rs init` fix (`genie-v7-host-contract` deliverable 8); unavailable and empty are distinct states |
| 4 | Older stamped designs fail Rust's check because their text changed after review (e.g. `genie-v7-foundations`, whose status note was added later) | Low | That is the truth the card must show: "No valid approval", with the violation |

## Success Criteria

Each criterion fails on dev 96ed73b (no verb, no card, or rows from `genie.json`) and passes after.

- [ ] **T1 design cards:** `genie-rs designs --project . --json` on this repository returns one card per tracked `DESIGN.md`, and for each, `valid` and the violations equal what `design-review-evidence.mjs verify` decides. **Proof:** `crates/genie-tasks/tests/designs.rs`.
- [ ] **T2 run cards:** a review run ended with `verdict: FIX-FIRST` appears in `run list --json` with that verdict and its summary capped at 300 characters. **Proof:** `crates/genie-tasks/tests/runs.rs`.
- [ ] **T3 pure render:** `cardView` on the golden documents of `genie-host/v1` yields the expected element trees; a missing optional field renders "–"; a summary holding markup or a URL renders as the same plain text. **Proof:** `plugins/genie-dsh/test/cards.test.js` (new).
- [ ] **T4 no second state, external change, unavailable:** with runs only in `genie.db`, deleting `genie.json` except its pointers leaves rows and board unchanged; a run event written by another process changes the board on focus return and on explicit refresh, with no timer running; after a plugin reload the board is unchanged; with `genie-rs` removed the board says "Genie engine unavailable" and shows no empty lanes; `state.json` gains no Genie key. **Proof:** `plugins/genie-dsh/test/surfaces.test.js`.
- [ ] **T5 every run kind:** a review run and a wish run of one Genie both show under it, beyond the old limit of 3. **Proof:** `plugins/genie-dsh/test/surfaces.test.js`.
- [ ] **T6 invalid approvals and paths:** three fixtures: (i) a design stamped SHIP whose text then changed, (ii) a design with a malformed evidence block (two start markers), (iii) a run whose `artifact` points outside the project, once as `../x` and once through a symlink inside the project. In (i) and (ii) `designs --json` gives no valid approval and the card shows "No valid approval"; in (iii) `run list --json` gives `artifact: null` with `artifact_error`, and the card shows inert text and offers nothing to open. **Proof:** `crates/genie-tasks/tests/designs.rs`, `plugins/genie-dsh/test/cards.test.js`.

## Review deltas

The FIX-FIRST design review of 576f9dc asked for these changes; each replaced the earlier text where it stood.

- **A readable SHIP is not a valid SHIP:** Problem, deliverable 1 (`valid` from Rust's port of the stamp rules), deliverable 3 (approval only when valid), Decision 5; T1, T6 (i)–(ii).
- **Artifact outside the project, including via symlink; Rust verifies, client renders inert text:** deliverables 1–3, Decision 2; T3, T6 (iii).
- **Q-D1 card first:** deliverable 5, OUT, Decision 6, Owner questions.
- **Refresh beyond turn end, no polling:** deliverable 5, Decision 4, Approach alternatives; T4.
- **T4 with an external change, reload and engine unavailable (unavailable is not empty):** deliverable 5, Risk 3; T4.

## Next Step

After an independent design review returns SHIP, persist the evidence below and verify its content digest before running `wish`.

<!-- genie-design-review:start -->
## Design Review Evidence

- **Status:** awaiting independent design review (revised after review of 576f9dc)
- **Verdict:** PENDING
- **Reviewed content SHA-256:** PENDING
- **Reviewer:** PENDING
- **Reviewed at:** PENDING
<!-- genie-design-review:end -->
