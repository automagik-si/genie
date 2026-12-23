# @automagik/genie-dsh

Genie for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH), on the
Automagik Bot team ([`@automagik/bots-dsh`](https://github.com/automagik-si/automagik/tree/dev/apps/bots-dsh)).
It adds **Genies**, Bots that grant wishes in a project: each wish runs as its own thread, in its
own copy of the project on a `wish/<name>` branch, and reports back to that Genie's chat. A team
can have many Genies, one per repository, each in its own color.

## What it does

- **Genie**: the first time the plugin loads with the Bot team, it makes one Bot of kind `genie`
  (drawn as the clay Genie). Its project is a new folder in the team workspace
  (`<team workspace>/genie`), started as a git repository on `dev` the first time Genie needs it.
  To work in your own repository, pick it as Genie's **Working folder** in its settings. A Genie
  you delete is not made again.
- **More Genies**: the `genie-create` endpoint of the Bot team (`POST /api/omni-ui`,
  `{ endpoint: 'genie-create', payload: { folder } }`) adds a Genie for the git repository
  `folder` is in, named `Genie` while that is free, else `Genie <repository>`. A repository that
  already has a Genie answers that Genie instead (`existed: true`). Each Genie takes the first
  color no other Genie wears (`GENIE_COLORS`, twelve); with all twelve worn, a new one is
  refused. The team view's `genie.colors` and `genie.taken` say which are free.
- **Granting a wish**: Genie's `grant_wish` tool (Genie only) first binds the wish to its
  repository, fresh each time: the base branch is `genie context`'s (a local `dev`, else the
  remote's default branch, `<remote>/HEAD`), and the remote is `branch.<base>.remote`, else
  `origin`, else the only one. The host fetches that branch in your repository, with your own
  git configuration and credentials (`git fetch --no-tags --recurse-submodules=no <remote>
  refs/heads/<base>`), and takes the commit from that fetch's `FETCH_HEAD`, never from a
  remote-tracking ref. A failed fetch refuses the wish with git's error and its fix; it never
  falls back to your local HEAD. A repository with no remote runs from local HEAD (`local` mode).
  Then it creates a Git copy in `<team workspace>/wishes/<project>/<name>`, on a new branch
  `wish/<name>` from that commit, and hands the wish to a Tasks session there (the Bot team's
  `startTask`). The thread plans, makes the change, runs the project's own checks, commits on its
  branch and ends with a short report. It reports a step refused for a permission at once, and
  again in that report. A plain wish's copy has no push route: its `origin` (your
  checkout) has a push URL that goes nowhere and its credential helper is empty, and there is no
  `publish` remote. The real boundary against a URL an agent spells by hand is DSH's sandbox.
- **When the wish does not start**: a clone or branch set-up that fails removes its own partial
  clone, as it always did. After a failed `startTask` the clone is removed only for one failure:
  the team's refusal of a start whose permission level did not hold (an error whose own
  `levelNotSet` is exactly `true`), which the team throws before the first turn. After any other
  failed start the clone is kept, since a turn may have run there, and Genie's answer says so.
  The flag is taken on trust: nothing checks who set it. A removal is tried only on the folder
  the grant made, recognised by the device, inode and real path it had when it was made; a file
  system with no usable inode gets no removal at all. That narrows the chance of removing
  something else and does not exclude it: another local process writing in the wishes folder at
  the wrong instant (between the folder's creation and its first look, or after the last check)
  or a reused inode can still mislead it, and only an OS-level handle on the folder would close
  that, which Node does not offer here.
  A start refused with `The wish did not start: …` (for example, a permission level the team
  could not set) is also drawn as a line in Genie's chat, through the Bot team's tool-card
  registry, not only in Genie's reply.
- **A follow-up wish, scoped to branches**: a wish that must repair or publish branches an
  earlier wish made passes their names in `grant_wish`'s optional `branches` list. Those existing
  branches are created as local branches in the wish's copy, and the project's real remote becomes
  its `publish` remote. The brief then lets that wish commit on exactly those branches, push them
  to `publish` and open or update their pull requests — never force-push, merge or deploy, and
  never touch a branch the wish was not given. The branch the project is on (the integration
  branch) and `main`/`master` are never grantable, so a wish cannot bypass review. With no
  remote, a scoped wish commits its repairs and reports that it could not publish. A remote whose
  `http(s)` URL has a user name or password written into it refuses a scoped wish, so no secret is
  copied into its copy, and the branch wishes start from is never grantable either.
- **When it ends**: the team brings the thread's report to Genie's chat. This plugin counts what
  moved in the wish's copy (the wish branch against its base, each given branch against the
  commit it was given on), fetches the given branches back on every end, and the wish branch
  whenever it is ahead. The outcome is one of **Local branch** (`local-only`: a branch moved; it
  is in your repository as a local branch, not published), **No change** (no branch moved),
  **Stopped**, **Failed** or **Lost** (the team no longer has the task's record). If the Bot team
  saw a step of the wish stop on a permission (its permission stops, kept in memory for up to
  six hours), the row keeps its outcome and its tooltip adds *a step stopped on a permission*.
  A stop does not say why the wish ended. Nothing is
  called done or delivered. A wish that ended while DSH was closed is settled at the next start,
  from the team's task record, once the team's resume pass is over.
- **In the sidebar**: a running wish shows as a thread under Genie (the team's task threads); the
  last ended ones stay listed under Genie with their outcome, and open their thread.
- **No git**: on a Mac without the Command Line Tools, Genie says so with the one-line fix
  (`xcode-select --install`) instead of starting git, which would open Apple's install dialog.

### Wish copies and disk use

Each wish has its own `.git`, index, refs and new objects, so DSH can confine writes to that
folder. Existing objects are borrowed read-only from a bare store at
`<team home>/genie-objects/<project hash>.git`. The host refreshes the store from the project
before each grant, including the exact base commit when it exists only in `FETCH_HEAD`.
Branches and tags mirror the project's current refs, and normal Git GC retains objects from
earlier grants. The store is independent of the project, so rewriting or deleting the project
leaves its borrowers readable. Keep the store while copies borrow from it, and avoid manual
`git prune` or `git repack -a -d` there.

Genie refuses a grant if the real store path is in `/tmp`, the system temp directory, or the
wishes root or copy. DSH can mask temp paths or allow writes under the wish folder. Additional
writable roots in DSH policy are outside Genie's visibility. Keep the team home out of those
roots so sessions can read the store without changing it.

Genie checks its recorded copies after settling a wish, at startup, before a grant, and at the
next idle deadline. It removes a copy only when:

- The copy is an owned, standalone checkout in the wishes root, and the local Git config
  passes a key and value allowlist. Linked worktrees, submodules and an operation stopped
  half way (a rebase, `am`, merge, cherry-pick, revert or bisect) keep the copy. So does any
  other Git checkout inside it, tracked or ignored, because its commits are not the copy's; any
  file in a folder the copy records as another repository, because Git never saves it; and any
  Git LFS object in the copy's `.git/lfs/objects` that the project's store lacks. A stray
  `remote.<url>.promisor` or `.partialclonefilter` key, left by a `blob:none` fetch from a URL
  that is not a remote of the copy, is tolerated only when no object of the wish's own commits
  (its tips since its base) is missing from the copy, read with lazy fetch off.
- No running session works in the copy or a folder inside it, no approval is pending, DSH
  reports nothing still running for its session (a job, a subagent or a schedule), there are no
  Git locks, and the whole tree, including ignored output and `.git`, has been quiet for at
  least 30 minutes. The tree is read once more right before removal: any write since the last
  check keeps the copy.
- Git reports a clean tree with no untracked files or hidden index entries. The host uses an
  isolated Git environment, so a global excludes file can cause extra files to be reported.
- The project's local branches, tags or `refs/genie/archive/` refs retain every local tip and
  its objects. An unchanged wish base also qualifies, including when the base came from
  `FETCH_HEAD`. Stash entries keep the copy. Remote-tracking refs alone cannot retain wish work.
  A tag the copy borrowed from the project at the grant does not count as wish work, even after
  the project drops it.
- A branch or detached HEAD of the copy that the project does not retain yet is first fetched
  into the project as `refs/genie/archive/<slug>/<branch>` (or `<slug>/HEAD`), never under
  `refs/heads/` and never pushed anywhere. The wish's base must already be in the project, an
  archive ref is never rewound (a different one there keeps the copy as `unarchived:<ref>`),
  and each tip must be reachable from its archive ref afterwards. To bring that work back:
  `git branch <name> refs/genie/archive/<slug>/<branch>` in the project.
- Every object the wish's commits added since its base is read in the project with
  `--missing=print` and lazy fetch off. A `blob:none` partial-clone project qualifies when none
  is missing; one missing object keeps the copy as `unverifiable`.

**Ignored files are deleted with the copy and are not saved anywhere**: build output, but also a
`.env`, a report or a bare repository in an ignored folder. A file hidden by the copy's own
`.git/info/exclude` counts as ignored too. Files a wish
writes inside the copy's own `.git`, such as a hook, go with it too. Not covered: commits
reachable only from the copy's reflog or its remote-tracking refs are not wish work, and a process started outside DSH's jobs that still runs in the copy
does not keep it. A wish whose task could
not be started after its record was written keeps its copy (and a slot) until it is deleted
by hand, because the task may have run. Grants and the cleanup need git 2.31 or later.

`genie-copies-kept.json` lists the current copies and their reasons for staying. The matching
intent and outcome lines in `genie-copies-removed.jsonl` record attempts and the copy's summed
file sizes. An interrupted or partial removal that leaves a folder requires inspection. It stays
excluded from automatic removal while the same folder remains on disk. A turn submitted
after a recorded copy has been removed finds its working folder missing.

The wishes root admits up to eight recognized copies across projects. When it is full, the
refusal lists every kept copy with its folder, its reason and what a person can do about it. Legacy copies without
a record in this home are reported as `no-record` and require manual cleanup. Unrelated
folders are listed separately and do not use a slot. Multiple homes can resolve to the same
root. Each home removes only its recorded copies, and concurrent grants from different homes
can exceed eight because admission is serialized within each host.

## Install

- In the Automagik desktop app: the welcome's Genie card installs it.
- In your own DSH, next to `@automagik/bots-dsh`: add it from a git source pinned to a commit,
  `git+https://github.com/automagik-si/genie.git#<commit>&path:/plugins/genie-dsh`.

The team home (`~/.omni/ui`) holds the wish history in `genie.json`, beside the object stores
and copy reports. Genie keeps a wish record while its folder is present, plus up to 30 records
whose folders are gone. The team view projects the newest 30 records. A wish record (v2) keeps its binding (the remote only in the form
above: an `http(s)` URL without its user name or password), its base commit, its outcome, and
the evidence: every git command the host ran for it as `{ step, argv, code, ms }` (the newest 40),
with the base, head and ahead counts, and git's own message for a refused fetch-back (`fetchError`). Records written before v2 load and show as they did.

## Host requirements

DSH `>=0.3.0-rc.1 <0.4.0-0` (`engines.dsh` in `package.json`), with the Bot team
(`@automagik/bots-dsh` >=3.3.0) mounted beside it. On DSH 0.2.x, use 0.2.3, the last version for it.

Verified Host: `@deepseek-ai/dsh@0.3.0-rc.2`, on 2026-12-14. `npm test` passed (154 tests, Node 24)
with this plugin's `@deepseek-ai` peers resolved from that install (see *Develop*). That run did not
boot a `dsh web` Host; the last boot recorded here was 0.2.2-rc.2, with version 0.2.2.

DSH enforces the range. From dsh-app-boot 0.2.1-alpha.4 (dsh 0.2.1-alpha.4), an unmet
`engines.dsh` skips the plugin's bundle at profile load and disables its row in preflight,
evaluated with prereleases included (`semver.satisfies(runtime, range, { includePrerelease:
true })`), and a present `engines.dsh` decides alone, so the `@deepseek-ai` peers do not take
part. The one bypass is an exact-version grant, `dsh plugin allow-version`.
`@deepseek-ai/dsh-package-manifest`'s README still says loaders do not enforce `engines.dsh`,
through 0.2.2-rc.2; the code is what runs. Under that rule a ceiling of `<0.4.0` would admit every
0.4.0 prerelease, so it is spelled `<0.4.0-0` (`plugins/dsh-engines.test.ts`).

The Bot team it runs inside declares its own range, which DSH enforces on that plugin too.

## Host contract

Every member of the Bot team's runtime (`rt`) and of DSH's context (`ctx`) this plugin uses, with
what provides it (bots-dsh files are under `apps/bots-dsh` in automagik-si/automagik). The test
fake fails on any member that is not in this table, so a new use has to be added here first.

| Member | Provided by | Used for |
|--------|-------------|----------|
| `rt.home` | `index.js` | where `genie.json` lives |
| `rt.state.bots` | `src/host/store.js` | the Genie Bots, and the instructions of one still on a default text once the interface language is known |
| `rt.state.tasks` | `src/host/agents.js` | a wish's task status, at startup and right after the grant (not a documented API) |
| `rt.load` | `src/host/store.js` | waiting for the team's state |
| `rt.save` | `src/host/store.js` | saving the team after a grant, or after a Genie was told the interface language |
| `rt.readOnly` | `src/host/store.js` | no writes while another dsh holds the team |
| `rt.findBot` | `src/host/store.js` | a free Genie name |
| `rt.selfOf` | `src/host/store.js` | who called `grant_wish` |
| `rt.botOf` | `src/host/store.js` | the caller's Bot |
| `rt.createBot` | `src/host/roster.js` | making a Genie |
| `rt.uiLanguage` | `src/host/channel.js` | the app's interface language, for the language a Genie's instructions name |
| `rt.ensureWorkspace` | `src/host/roster.js` | the team workspace for Genie's first project |
| `rt.teamFolder` | `src/host/folders.js` | where wish copies live |
| `rt.workDirOf` | `src/host/folders.js` | a Genie's project folder |
| `rt.defaultModel` | `src/host/models.js` | whether a new Genie waits for a model |
| `rt.startTask` | `src/host/agents.js` | the wish's Tasks session |
| `rt.cutByRestart` | `src/host/resume.js` | a turn a restart cut is no end |
| `rt.resumesDone` | `src/host/resume.js` | the startup pass waits for the team's resume pass |
| `rt.waitsForApproval` | `src/host/approvals.js` | pending team approval for a session, when available |
| `rt.warn` | `src/host/diagnostics.js` | warnings |
| `rt.hooks.view` | `src/host/extend.js` | the wishes in the team view |
| `rt.hooks.live` | `src/host/extend.js` | each browser state answer, the first moment the team knows the interface language |
| `rt.hooks.endpoint` | `src/host/extend.js` | `genie-create` |
| `ctx.agents` | DSH (`@deepseek-ai/dsh-agent`, injected) | live session activity for wish cleanup |
| `ctx.agents.list` | DSH (`dsh-agent/lib/types/index.d.ts:371`, `AgentRegistry.list`) | live agent ID, status and `session.meta.cwd`. DSH's `archive-admission.ts:16` treats a running turn as active while awaiting approval |
| `ctx.waterfall` | DSH (cordis `Context`) | `workspace/session-activity`, what DSH asks before it archives a session: jobs, subagents and schedules still running |
| `ctx.on` | DSH (cordis `Context`) | `session/event`, for `turn/start`, `turn/end`, `approval/asked` and `approval/decided` |
| `ctx.effect` | DSH (cordis `Context`) | plugin-scoped registrations and timer disposal, following bots-dsh's `src/host/groups.js:947` |
| `ctx.tools.register` | DSH (`@deepseek-ai/dsh-tools`, the `tools` service) | `grant_wish` |

## Develop

Node runs the tests, as it runs DSH; they need the Bot team's DSH harness (`bun run harness` in
automagik's `apps/bots-dsh`, found beside this repository, or `BOTS_DSH` / `DSH_HARNESS`).

```sh
bun install                         # esbuild, for the client build
node scripts/build-client.mjs       # src/client → client.js (committed; --check verifies it)
npm test                            # node --test with the harness resolver
```

To run the tests against one exact DSH release, install it into a throwaway prefix with its
install scripts off and point `DSH_HARNESS` at it:

```sh
npm install --prefix /tmp/dsh-0.3.0-rc.2 --ignore-scripts @deepseek-ai/dsh@0.3.0-rc.2
DSH_HARNESS=/tmp/dsh-0.3.0-rc.2 npm test
```

`client.js` is committed so git installs need no build. This package has its own gate, like
`mikro/`: the repository's `bun test` and Biome skip it where noted in `bunfig.toml` and
`biome.json`. CI runs it in its own `genie-dsh` job on Linux, against the DSH release `ci.yml` pins,
and the Quality Gate requires it.

## License

Apache-2.0, as the genie repository ([LICENSE](LICENSE)). Releases before this change were MIT; the LICENSE keeps that notice.
