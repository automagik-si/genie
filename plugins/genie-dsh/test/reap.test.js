import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs, {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { gitIn, savedWishes } from './team.js';
import { commit, end, host, localRepo, scratch, wish } from './wish-fixture.js';

const IDLE = 30 * 60_000;
let dir;
let repo;
let hosts;
beforeEach(() => {
  dir = scratch('genie-dsh-reap-');
  repo = localRepo(dir);
  hosts = [];
});
afterEach(async () => {
  for (const h of hosts) h.dispose?.();
  for (const h of hosts) await h.rt.genieReconciled;
  mock.restoreAll();
  Reflect.deleteProperty(process.env, 'GENIE_WISHES_DIR');
  rmSync(dir, { recursive: true, force: true });
});

function open(home, options, context) {
  const h = host(home ?? dir, repo, options, context);
  hosts.push(h);
  return h;
}

const root = () => process.env.GENIE_WISHES_DIR;
const history = (h) => join(h.team.home, 'genie.json');
const keptFile = (h) => join(h.team.home, 'genie-copies-kept.json');
const journalFile = (h) => join(h.team.home, 'genie-copies-removed.jsonl');
const journal = (h) =>
  existsSync(journalFile(h)) ? readFileSync(journalFile(h), 'utf8').trim().split('\n').map(JSON.parse) : [];
const kept = (h) => JSON.parse(readFileSync(keptFile(h), 'utf8')).kept;
const reasons = (h, folder) => kept(h).find((item) => item.folder === folder)?.reasons;
const save = (h, records) => writeFileSync(history(h), JSON.stringify({ genieCreated: true, wishes: records }));
async function sweep(h, now = Date.now() + IDLE + 1000) {
  // Drain any settlement- or startup-triggered pass before setting the test clock.
  await h.rt.genieSweep?.();
  return h.rt.genieSweep?.({ now });
}

const ARCHIVE = 'refs/genie/archive';
const archived = (project, slug) => gitIn(project, 'for-each-ref', '--format=%(refname)', `${ARCHIVE}/${slug}/`);
const missing = (cwd, ...args) =>
  execFileSync('git', ['rev-list', '--objects', '--missing=print', ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1' },
  })
    .split('\n')
    .filter((line) => line.startsWith('?'));

/** Deletes one loose object, as a damaged or partial object store would lack it. */
function dropLoose(gitDir, oid) {
  const path = join(gitDir, 'objects', oid.slice(0, 2), oid.slice(2));
  assert.ok(existsSync(path), `${oid} should be a loose object in ${gitDir}`);
  rmSync(path);
}

/**
 * A real blob:none partial clone of an upstream:
 * its local branch is whole, while an upstream branch it only tracks lacks its blob.
 */
function partialProject() {
  const up = localRepo(dir, 'upstream');
  gitIn(up, 'checkout', '-qb', 'other');
  commit(up, 'only upstream holds this blob', 'other.txt');
  gitIn(up, 'checkout', '-q', 'dev');
  gitIn(up, 'config', 'uploadpack.allowFilter', 'true');
  const project = join(dir, 'partial');
  gitIn(dir, 'clone', '-q', '--filter=blob:none', `file://${up}`, project);
  assert.equal(gitIn(project, 'config', 'remote.origin.promisor'), 'true');
  assert.ok(readdirSync(join(project, '.git/objects/pack')).some((name) => name.endsWith('.promisor')));
  assert.equal(missing(project, '--all').length, 1, 'the project really is partial');
  return project;
}

/** An ended wish whose commit never reached the project: the fetch-back met a different branch. */
async function unfetched(h) {
  const entry = await granted(h);
  const sha = commit(entry.folder, 'wish work never fetched back');
  commit(repo, 'project moves on its own');
  gitIn(repo, 'branch', entry.branch);
  await end(h, entry, 'failed');
  assert.notEqual(gitIn(repo, 'rev-parse', entry.branch), sha);
  return { entry, folder: entry.folder, sha };
}

function age(folder) {
  const past = new Date(Date.now() - IDLE - 1000);
  for (const path of [folder, ...readdirSync(folder, { recursive: true }).map((name) => join(folder, name))]) {
    utimesSync(path, past, past);
  }
}

async function granted(h, title = 'Cleanup') {
  const { answer, entry } = await wish(h, title);
  assert.match(answer, /granted as a thread/);
  return entry;
}

async function ended(h = open()) {
  const entry = await granted(h);
  await end(h, entry);
  return { h, entry, folder: entry.folder };
}

function legacy(slug, project = 'app') {
  const folder = join(root(), project, slug);
  mkdirSync(dirname(folder), { recursive: true });
  gitIn(dir, 'clone', '-q', '--local', repo, folder);
  gitIn(folder, 'checkout', '-qb', `wish/${slug}`);
  gitIn(folder, 'config', 'remote.origin.pushurl', '/dev/null/genie-wish-copies-push-nowhere');
  return folder;
}

function fakeCopy(slug, overrides = {}) {
  const folder = join(root(), 'app', slug);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, '.git'), 'interrupted checkout\n');
  return { repo, folder, slug, branch: `wish/${slug}`, sessionId: slug, state: 'working', ...overrides };
}

test('R1: an ended production copy with fetched-back work is removed, with intent and outcome', async () => {
  const h = open();
  const entry = await granted(h);
  const sha = commit(entry.folder, 'work');
  await end(h, entry, 'local-only');
  const sibling = legacy('sibling');
  await sweep(h);
  assert.equal(existsSync(entry.folder), false, 'ended fetched-back copy should be removed');
  const [intent, outcome] = journal(h);
  assert.deepEqual([intent.state, outcome.state, intent.id === outcome.id], ['removing', 'removed', true]);
  assert.equal(intent.slug, entry.slug);
  assert.equal(intent.sha, sha);
  assert.equal(intent.branch, entry.branch);
  assert.ok(intent.bytes > 0);
  assert.match(intent.reason, /local-only/);
  assert.ok(existsSync(sibling));
  assert.equal(readdirSync(join(h.team.home, 'genie-objects')).length, 1);
  assert.equal(gitIn(repo, 'rev-parse', entry.branch), sha);
});

for (const [label, path] of [
  ['tracked', 'f.txt'],
  ['nested untracked', 'nested/new'],
]) {
  test(`R2: a ${label} change keeps the copy dirty`, async () => {
    const { h, folder } = await ended();
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), 'change');
    await sweep(h);
    assert.deepEqual(reasons(h, folder), ['dirty']);
    assert.ok(existsSync(folder));
  });
}

for (const kind of ['branch', 'stash', 'detached HEAD', 'tag', 'failed fetch-back', 'remote-tracking ref']) {
  test(`R3: retention accounts for ${kind}`, async () => {
    const h = open();
    const entry = await granted(h);
    const { folder } = entry;
    let expected;
    // Local-only work the project lacks is kept in the project under refs/genie/archive, then
    // the copy goes: [archived name, commit].
    let archive;
    if (kind === 'stash') {
      writeFileSync(join(folder, 'f.txt'), 'stash me');
      gitIn(folder, 'stash', 'push', '-q');
      expected = 'stash';
    } else if (kind === 'failed fetch-back') {
      archive = [entry.branch, commit(folder, 'wish changes')];
      commit(repo, 'different project head');
      gitIn(repo, 'branch', entry.branch);
    } else {
      gitIn(folder, 'checkout', '-q', '--detach');
      const sha = commit(folder, 'side work');
      if (kind === 'detached HEAD') archive = ['HEAD', sha];
      else {
        if (kind === 'branch') gitIn(folder, 'branch', 'side', sha);
        if (kind === 'tag') gitIn(folder, 'tag', '-am', 'release object', 'side', sha);
        if (kind === 'remote-tracking ref') gitIn(folder, 'update-ref', 'refs/remotes/origin/side', sha);
        gitIn(folder, 'checkout', '-q', entry.branch);
        if (kind === 'branch') archive = ['side', sha];
        if (kind === 'tag') expected = 'unpublished:refs/tags/side';
      }
    }
    const projectBranch = kind === 'failed fetch-back' ? gitIn(repo, 'rev-parse', entry.branch) : undefined;
    await end(h, entry, kind === 'failed fetch-back' ? 'failed' : 'no-change');
    await sweep(h);
    if (expected) assert.deepEqual(reasons(h, folder), [expected]);
    assert.equal(existsSync(folder), expected !== undefined);
    if (archive) {
      assert.equal(gitIn(repo, 'rev-parse', `${ARCHIVE}/${entry.slug}/${archive[0]}`), archive[1]);
    } else {
      assert.equal(archived(repo, entry.slug), '', 'nothing to archive writes no archive ref');
    }
    if (projectBranch) assert.equal(gitIn(repo, 'rev-parse', entry.branch), projectBranch, 'project branch untouched');
  });
}

test('R3b: the exact unchanged FETCH_HEAD base needs no project branch', async () => {
  const up = localRepo(dir, 'upstream');
  commit(up, 'fresh base');
  gitIn(repo, 'remote', 'add', 'origin', up);
  gitIn(repo, 'config', 'remote.origin.fetch', '+refs/heads/other:refs/remotes/origin/other');
  const { h, entry, folder } = await ended();
  assert.equal(gitIn(repo, 'rev-parse', 'FETCH_HEAD'), entry.baseSha);
  assert.equal(gitIn(repo, 'branch', '-a', '--contains', entry.baseSha), '');
  await sweep(h);
  assert.equal(existsSync(folder), false);
});

for (const path of ['index.lock', 'refs/heads/x.lock', 'objects/info/x.lock']) {
  test(`R4: .git/${path} is a lock`, async () => {
    const { h, folder } = await ended();
    writeFileSync(join(folder, '.git', path), '');
    await sweep(h);
    assert.deepEqual(reasons(h, folder), [`locked:${path}`]);
  });
}

test('R5: the full idle walk includes ignored output and cleans up once it ages', async () => {
  const { h, entry, folder } = await ended();
  mkdirSync(join(folder, '.git/info'), { recursive: true });
  appendFileSync(join(folder, '.git/info/exclude'), '\nignored\n');
  const output = join(folder, 'ignored');
  writeFileSync(output, 'output');
  const now = Date.now() + 2 * IDLE;
  utimesSync(output, new Date(now - 1000), new Date(now - 1000));
  await sweep(h, now);
  assert.deepEqual(reasons(h, folder), ['recent']);
  utimesSync(output, new Date(0), new Date(0));
  await sweep(h, now);
  assert.equal(existsSync(entry.folder), false);
});

for (const state of ['working', 'lost', 'v1', 'no session']) {
  test(`R6: ${state} is busy even with an idle copy`, async () => {
    const folder = legacy('unfinished');
    const h = open();
    save(h, [
      {
        v: state === 'v1' ? 1 : 2,
        folder,
        repo,
        slug: 'unfinished',
        branch: 'wish/unfinished',
        baseSha: gitIn(repo, 'rev-parse', 'HEAD'),
        sessionId: state === 'no session' ? undefined : 'unfinished',
        state: state === 'v1' ? undefined : state === 'no session' ? 'no-change' : state,
      },
    ]);
    await sweep(h);
    assert.deepEqual(reasons(h, folder), ['working']);
  });
}

test('R7: fsmonitor config is refused before repository-aware git', async () => {
  const { h, folder } = await ended();
  const marker = join(dir, 'fsmonitor-marker');
  const hook = join(dir, 'monitor');
  writeFileSync(hook, `#!/bin/sh\ntouch "${marker}"\n`, { mode: 0o700 });
  gitIn(folder, 'config', 'core.fsmonitor', hook);
  await sweep(h);
  assert.deepEqual(reasons(h, folder), ['config:core.fsmonitor']);
  assert.equal(existsSync(marker), false);
});

test('R7b: a global clean filter is never invoked, and a local filter config keeps the copy', async () => {
  writeFileSync(join(repo, '.gitattributes'), 'f.txt filter=x\n');
  gitIn(repo, 'add', '.gitattributes');
  gitIn(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'attributes');
  const { h, folder } = await ended();
  const marker = join(dir, 'filter-marker');
  const cfg = join(dir, 'global.conf');
  const prior = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = cfg;
  try {
    gitIn(repo, 'config', '--global', 'filter.x.clean', `touch "${marker}"; cat`);
    gitIn(folder, 'config', 'filter.x.clean', 'cat');
    await sweep(h);
    assert.deepEqual(reasons(h, folder), ['config:filter.x.clean']);
    gitIn(folder, 'config', '--unset', 'filter.x.clean');
    await sweep(h);
    assert.equal(existsSync(folder), false);
    assert.equal(existsSync(marker), false);
  } finally {
    if (prior === undefined) Reflect.deleteProperty(process.env, 'GIT_CONFIG_GLOBAL');
    else process.env.GIT_CONFIG_GLOBAL = prior;
  }
});

test('R8: linked, partial and unrelated folders are retained and the store is outside the scan', async () => {
  const { h, folder } = await ended();
  const link = join(dirname(folder), 'link');
  symlinkSync(repo, link);
  const partial = join(dirname(folder), 'partial');
  mkdirSync(partial);
  writeFileSync(join(partial, '.git'), `gitdir: ${join(repo, '.git')}\n`);
  const plain = join(dirname(folder), 'plain');
  mkdirSync(plain);
  const otherClone = join(dirname(folder), 'ordinary');
  gitIn(dir, 'clone', '-q', repo, otherClone);
  const store = dirname(readFileSync(join(folder, '.git/objects/info/alternates'), 'utf8').trim());
  await sweep(h);
  for (const path of [link, partial, plain, otherClone]) assert.deepEqual(reasons(h, path), ['not-a-copy']);
  assert.equal(reasons(h, store), undefined);
  assert.ok(existsSync(repo));
});

test('R9 orphan: startup keeps a legacy wish with no record as no-record', async () => {
  const folder = legacy('orphan');
  const h = open();
  await h.rt.genieReconciled;
  assert.ok(existsSync(folder));
  assert.ok(existsSync(keptFile(h)), 'a retained legacy copy should appear in the kept report');
  assert.deepEqual(reasons(h, folder), ['no-record']);
});

test('R9: another home using the default root cannot reap a quiet wish from the override home', async () => {
  const second = join(dir, 'other-home');
  process.env.GENIE_WISHES_DIR = join(second, 'team', 'wishes');
  const { h, folder } = await ended();
  h.dispose();
  Reflect.deleteProperty(process.env, 'GENIE_WISHES_DIR');
  const stranger = open(second);
  await sweep(stranger);
  assert.deepEqual(reasons(stranger, folder), ['no-record']);
  assert.ok(existsSync(folder));
});

test('R10: eight dirty copies refuse a ninth before creating a folder or task', async () => {
  const seed = open();
  seed.dispose();
  const entries = Array.from({ length: 8 }, (_, i) => {
    const slug = `dirty-${i}`;
    const folder = legacy(slug);
    writeFileSync(join(folder, 'f.txt'), 'dirty');
    age(folder);
    return {
      slug,
      folder,
      repo,
      branch: `wish/${slug}`,
      baseSha: gitIn(repo, 'rev-parse', 'HEAD'),
      sessionId: slug,
      state: 'no-change',
    };
  });
  save(seed, entries);
  const h = open();
  await sweep(h);
  const { answer } = await wish(h, 'Ninth');
  assert.match(answer, /at most 8 wish copies and 8 are on disk/);
  assert.match(answer, /dirty-.*\(dirty\)/);
  // Every kept copy is named, with its folder and what a person can do about it.
  for (const { slug, folder } of entries) {
    assert.ok(answer.includes(`${slug} (dirty) at ${folder}: commit or discard`), `${slug} listed`);
  }
  assert.ok(answer.includes(keptFile(h)));
  assert.equal(h.team.record.tasks.length, 0);
  assert.equal(existsSync(join(root(), 'app', 'ninth')), false);
});

test('R10: the pre-grant sweep makes room when an eighth recorded copy is eligible', async () => {
  const seed = open();
  seed.dispose();
  const folder = legacy('eligible');
  age(folder);
  save(seed, [
    ...Array.from({ length: 7 }, (_, i) => fakeCopy(`partial-${i}`)),
    {
      folder,
      repo,
      slug: 'eligible',
      branch: 'wish/eligible',
      baseSha: gitIn(repo, 'rev-parse', 'HEAD'),
      sessionId: 'eligible',
      state: 'no-change',
    },
  ]);
  const h = open();
  await granted(h, 'New admission');
  assert.equal(existsSync(folder), false);
  assert.equal(h.team.record.tasks.length, 1);
});

test('admission serializes same-title grants and counts a visible claim only once', async () => {
  const seed = open();
  seed.dispose();
  // An ordinary clone, unrelated directories, and a damaged recorded copy intentionally
  // coexist. Only the six records and the two grants may consume the eight slots.
  save(
    seed,
    Array.from({ length: 6 }, (_, i) => fakeCopy(`partial-${i}`)),
  );
  const unrelated = join(root(), 'app', 'unrelated');
  gitIn(dir, 'clone', '-q', repo, unrelated);
  mkdirSync(join(root(), 'app', 'junk'));
  const h = open();
  const [one, two] = await Promise.all([wish(h, 'Same title'), wish(h, 'Same title')]);
  assert.match(one.answer, /wish\/same-title\./);
  assert.match(two.answer, /wish\/same-title-2\./);
  assert.equal(h.team.record.tasks.length, 2);
  assert.ok(h.team.record.tasks.every((task) => existsSync(task.cwd)));
  assert.match((await wish(h, 'Too many')).answer, /8 are on disk/);
});

test('two grants racing for the eighth slot yield one refusal', async () => {
  const seed = open();
  seed.dispose();
  save(
    seed,
    Array.from({ length: 7 }, (_, i) => fakeCopy(`partial-${i}`)),
  );
  const h = open();
  const results = await Promise.all([wish(h, 'One'), wish(h, 'Two')]);
  assert.equal(results.filter(({ answer }) => answer.includes('granted as a thread')).length, 1);
  assert.equal(results.filter(({ answer }) => answer.includes('8 are on disk')).length, 1);
});

test('R11: startup removes an old eligible copy, but a read-only host leaves it', async () => {
  const { h, folder } = await ended();
  h.dispose();
  age(folder);
  const readonly = open(dir, { readOnly: 'already open', tasks: {}, resumesDone: Promise.resolve({}) });
  await readonly.rt.genieReconciled;
  assert.ok(existsSync(folder));
  assert.equal(journal(readonly).length, 0);
  const normal = open(dir, { tasks: {}, resumesDone: Promise.resolve({}) });
  await normal.rt.genieReconciled;
  assert.equal(existsSync(folder), false);
});

test('R12/R13: kept is current and a second sweep writes no removal records', async () => {
  const { h, folder } = await ended();
  writeFileSync(join(folder, 'new'), 'dirty');
  await sweep(h);
  assert.deepEqual(reasons(h, folder), ['dirty']);
  rmSync(join(folder, 'new'));
  await sweep(h);
  assert.equal(reasons(h, folder), undefined);
  const removal = journal(h);
  assert.equal(removal.length, 2);
  await sweep(h);
  assert.deepEqual(journal(h), removal);
});

test('history retains records for existing folders while projecting only 30 wishes', async () => {
  const seed = open();
  seed.dispose();
  const live = fakeCopy('older-live');
  save(seed, [...Array.from({ length: 35 }, (_, i) => ({ slug: `gone-${i}`, at: i })), live]);
  const h = open();
  await granted(h, 'New');
  const records = savedWishes(h.team);
  assert.equal(records.length, 32);
  assert.ok(records.some(({ slug }) => slug === live.slug));
  assert.equal(h.team.record.views[0]().genie.wishes.length, 30);
});

test('unreadable wish history fails closed even after a successful cached load', async () => {
  const { h, folder } = await ended();
  writeFileSync(history(h), 'broken JSON');
  await sweep(h);
  assert.deepEqual(reasons(h, folder), ['history-unreadable']);
  assert.ok(existsSync(folder));
});

test('a quiet turn in an ended session and recent approval events protect the copy', async () => {
  const { h, entry, folder } = await ended();
  h.event(entry.sessionId, 'turn/start');
  await sweep(h);
  assert.deepEqual(reasons(h, folder), ['working']);
  h.turnEnd(entry.sessionId);
  h.event(entry.sessionId, 'approval/asked', { id: 'ask' });
  await sweep(h);
  assert.deepEqual(reasons(h, folder), ['working']);
  h.event(entry.sessionId, 'approval/decided', { id: 'ask' });
  await sweep(h, Date.now() + IDLE / 2);
  assert.deepEqual(reasons(h, folder), ['recent']);
});

test('a pre-reload turn waiting on approval keeps its quiet copy after minute 31', async () => {
  const { h, folder } = await ended();
  h.dispose();
  const reloaded = open(
    dir,
    {},
    {
      agents: () => [{ id: 'another-session', status: 'running', session: { meta: { cwd: folder } } }],
    },
  );
  await sweep(reloaded);
  assert.deepEqual(reasons(reloaded, folder), ['working']);
});

test('a running session whose working folder is inside the copy keeps it', async () => {
  const { h, folder } = await ended();
  h.dispose();
  const inside = join(folder, 'nested');
  mkdirSync(inside);
  age(folder);
  const reloaded = open(
    dir,
    {},
    { agents: () => [{ id: 'another-session', status: 'running', session: { meta: { cwd: inside } } }] },
  );
  await sweep(reloaded);
  assert.deepEqual(reasons(reloaded, folder), ['working']);
});

test('a project tag deleted after the grant does not pin the copy', async () => {
  gitIn(repo, 'checkout', '-qb', 'side');
  commit(repo, 'side only', 'side.txt');
  gitIn(repo, 'tag', 'v-side');
  gitIn(repo, 'checkout', '-q', 'dev');
  gitIn(repo, 'branch', '-D', 'side');
  const { h, folder } = await ended();
  assert.equal(gitIn(folder, 'tag', '--list', 'v-side'), 'v-side');
  gitIn(repo, 'tag', '-d', 'v-side');
  await sweep(h);
  assert.equal(existsSync(folder), false);
});

test('a tag the wish made on an existing commit, or a borrowed tag it moved, keeps the copy', async () => {
  gitIn(repo, 'tag', 'v-old');
  const { h, folder } = await ended();
  const base = gitIn(folder, 'rev-parse', 'HEAD');
  gitIn(folder, 'tag', 'v-new', base);
  await sweep(h);
  assert.deepEqual(reasons(h, folder), ['unpublished:refs/tags/v-new']);
  gitIn(folder, 'tag', '-d', 'v-new');
  commit(repo, 'project moves on', 'later.txt');
  gitIn(repo, 'branch', 'keep-later');
  gitIn(folder, 'fetch', '-q', repo, 'keep-later');
  gitIn(folder, 'tag', '-f', 'v-old', 'FETCH_HEAD');
  gitIn(repo, 'branch', '-D', 'keep-later');
  gitIn(repo, 'reset', '-q', '--hard', 'HEAD~1');
  await sweep(h);
  assert.deepEqual(reasons(h, folder), ['unpublished:refs/tags/v-old']);
});

for (const [label, setup] of [
  [
    'recorded as a gitlink',
    (folder) => {
      gitIn(folder, 'init', '-q', 'web');
      commit(join(folder, 'web'), 'nested work');
      gitIn(folder, 'add', 'web');
      gitIn(folder, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'add web');
    },
  ],
  [
    'inside a tracked folder',
    (folder) => {
      mkdirSync(join(folder, 'web'));
      commit(folder, 'tracked', 'web/page.txt');
      gitIn(folder, 'init', '-q', 'web');
      commit(join(folder, 'web'), 'nested work', 'page.txt');
      gitIn(folder, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'same content');
    },
  ],
  [
    'inside an ignored folder',
    (folder) => {
      appendFileSync(join(folder, '.git/info/exclude'), '\nweb\n');
      gitIn(folder, 'init', '-q', 'web');
      commit(join(folder, 'web'), 'nested work');
    },
  ],
]) {
  test(`a repository nested in the copy, ${label}, keeps it`, async () => {
    const h = open();
    const entry = await granted(h);
    mkdirSync(join(entry.folder, '.git/info'), { recursive: true });
    setup(entry.folder);
    await end(h, entry, label === 'inside an ignored folder' ? 'no-change' : 'local-only');
    assert.equal(gitIn(entry.folder, 'status', '--porcelain'), '', 'git itself reports a clean copy');
    await sweep(h);
    assert.deepEqual(reasons(h, entry.folder), ['unsupported:nested-repository']);
    assert.ok(existsSync(join(entry.folder, 'web/.git')));
  });
}

test('files left where a nested repository was recorded keep the copy, though git calls it clean', async () => {
  const h = open();
  const entry = await granted(h);
  const { folder } = entry;
  const web = join(folder, 'web');
  const commitAll = (message) => {
    gitIn(folder, 'add', '-A');
    gitIn(folder, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', message);
  };
  gitIn(folder, 'init', '-q', 'web');
  commit(web, 'nested work');
  commitAll('add web');
  // The usual repair of an embedded repository: git still ignores everything under the gitlink.
  rmSync(join(web, '.git'), { recursive: true });
  writeFileSync(join(web, 'page.txt'), 'never committed anywhere');
  gitIn(folder, 'add', '-A');
  await end(h, entry, 'local-only');
  assert.equal(gitIn(folder, 'status', '--porcelain'), '', 'git itself reports a clean copy');
  await sweep(h);
  assert.deepEqual(reasons(h, folder), ['unsupported:gitlink-files']);
  assert.ok(existsSync(join(web, 'page.txt')));
  rmSync(web, { recursive: true });
  mkdirSync(web);
  await sweep(h);
  assert.equal(existsSync(folder), false, 'an empty gitlink folder holds nothing');
});

test('the format version Git LFS writes into the copy does not keep it; another version does', async () => {
  const { h, folder } = await ended();
  gitIn(folder, 'config', 'lfs.repositoryformatversion', '1');
  await sweep(h);
  assert.deepEqual(reasons(h, folder), ['config:lfs.repositoryformatversion']);
  gitIn(folder, 'config', 'lfs.repositoryformatversion', '0');
  await sweep(h);
  assert.equal(existsSync(folder), false);
});

test('a DSH answer that never comes keeps the copy and does not hold the sweep', async () => {
  const h = open(dir, {}, { sessionActivity: () => new Promise(() => {}) });
  const entry = await granted(h);
  await end(h, entry);
  await sweep(h);
  assert.deepEqual(reasons(h, entry.folder), ['activity-unknown']);
});

test('a Git LFS object the project lacks keeps the copy; once the project holds it, the copy goes', async () => {
  const { h, folder } = await ended();
  const oid = 'c880'.padEnd(64, '0');
  const at = (git) => join(git, 'lfs/objects', oid.slice(0, 2), oid.slice(2, 4), oid);
  const store = (git, text) => {
    mkdirSync(dirname(at(git)), { recursive: true });
    writeFileSync(at(git), text);
  };
  store(join(folder, '.git'), 'image bytes');
  await sweep(h);
  assert.deepEqual(reasons(h, folder), ['lfs']);
  store(join(repo, '.git'), 'cut off');
  await sweep(h);
  assert.deepEqual(reasons(h, folder), ['lfs'], 'a file of another size is not the object');
  store(join(repo, '.git'), 'image bytes');
  await sweep(h);
  assert.equal(existsSync(folder), false);
});

test('a file written after the last inspection keeps the copy', async () => {
  let late = false;
  const h = open(
    dir,
    {},
    {
      // Asked once the last full inspection is done.
      sessionActivity: async () => {
        if (late) writeFileSync(join(entry.folder, 'late.txt'), 'late');
        return [];
      },
    },
  );
  const entry = await granted(h);
  await end(h, entry);
  await h.rt.genieSweep();
  late = true;
  await sweep(h);
  assert.deepEqual(reasons(h, entry.folder), ['recent']);
  assert.ok(existsSync(join(entry.folder, 'late.txt')));
  assert.equal(journal(h).length, 0);
});

test('work DSH still reports for the session keeps the copy, and a failed answer keeps it too', async () => {
  const asked = [];
  let answer = async () => [{ kind: 'job', items: [{ id: 'j1', label: 'dev server' }] }];
  const h = open(
    dir,
    {},
    {
      sessionActivity: (request) => {
        asked.push(request.sessionId);
        return answer();
      },
    },
  );
  const entry = await granted(h);
  await end(h, entry);
  await sweep(h);
  assert.deepEqual(reasons(h, entry.folder), ['background']);
  assert.ok(asked.length > 0 && asked.every((id) => id === entry.sessionId));
  for (const broken of [async () => undefined, async () => Promise.reject(new Error('no provider'))]) {
    answer = broken;
    await sweep(h);
    assert.deepEqual(reasons(h, entry.folder), ['activity-unknown']);
  }
  answer = async () => [];
  await sweep(h);
  assert.equal(existsSync(entry.folder), false);
});

test('missing or failed live agent registry keeps activity unknown', async () => {
  const { h, folder } = await ended();
  h.dispose();
  for (const agents of [
    null,
    () => {
      throw new Error('registry unavailable');
    },
  ]) {
    const reloaded = open(dir, {}, { agents });
    await sweep(reloaded);
    assert.deepEqual(reasons(reloaded, folder), ['activity-unknown']);
  }
});

test('a turn admitted between inspection and removal is caught by the final live check', async () => {
  let checks = 0;
  const admitted = [];
  const h = open(
    dir,
    {},
    {
      agents: () => {
        checks += 1;
        return checks >= 3 ? admitted : [];
      },
    },
  );
  const entry = await granted(h);
  await end(h, entry);
  await h.rt.genieSweep?.();
  admitted.push({ id: entry.sessionId, status: 'running' });
  checks = 0;
  await h.rt.genieSweep({ now: Date.now() + IDLE + 1000 });
  assert.deepEqual(reasons(h, entry.folder), ['working']);
  assert.equal(checks, 3);
  assert.ok(existsSync(entry.folder));
});

test('settlement and sweep serialize when a lost wish gets a later live end', async () => {
  const h = open();
  const entry = await granted(h);
  commit(entry.folder, 'work');
  h.dispose();
  const reloaded = open(dir, { tasks: {}, resumesDone: Promise.resolve({}) });
  await reloaded.rt.genieReconciled;
  assert.equal(savedWishes(reloaded.team)[0].state, 'lost');
  reloaded.turnEnd(entry.sessionId);
  await sweep(reloaded, Date.now() + IDLE / 2);
  assert.ok(existsSync(entry.folder));
  assert.equal(savedWishes(reloaded.team)[0].state, 'local-only');
});

test('linked worktrees, assume-unchanged and skip-worktree keep copies', async () => {
  for (const [i, flag] of ['worktrees', 'assume-unchanged', 'skip-worktree'].entries()) {
    const h = open(join(dir, `host-${i}`));
    const entry = await granted(h, flag);
    await end(h, entry);
    if (flag === 'worktrees') gitIn(entry.folder, 'worktree', 'add', '-qb', 'linked', join(dir, 'linked'));
    else gitIn(entry.folder, 'update-index', `--${flag}`, 'f.txt');
    await sweep(h);
    assert.deepEqual(reasons(h, entry.folder), [
      flag === 'worktrees' ? 'unsupported:worktrees' : 'unsupported:index-flags',
    ]);
  }
});

for (const name of ['rebase-apply', 'MERGE_HEAD', 'sequencer']) {
  test(`an operation stopped half way (${name}) keeps the copy`, async () => {
    const { h, folder } = await ended();
    const path = join(folder, '.git', name);
    if (name === 'MERGE_HEAD') writeFileSync(path, `${gitIn(folder, 'rev-parse', 'HEAD')}\n`);
    else mkdirSync(path);
    age(folder);
    await sweep(h);
    assert.deepEqual(reasons(h, folder), ['unsupported:in-progress']);
  });
}

test('foreign folder ownership is kept before Git inspection', async () => {
  const { h, folder } = await ended();
  const original = process.getuid;
  if (!original) return;
  const stub = mock.method(process, 'getuid', () => original() + 1);
  try {
    await sweep(h);
    assert.deepEqual(reasons(h, folder), ['unsupported:owner']);
  } finally {
    stub.mock.restore();
  }
});

test('a remote-tracking ref in the project is insufficient retention: the work is archived first', async () => {
  const { h, entry, folder } = await ended();
  const sha = commit(folder, 'more work');
  gitIn(repo, 'fetch', '-q', folder, `${entry.branch}:refs/remotes/origin/wish`);
  assert.equal(gitIn(repo, 'rev-list', '--objects', sha, '--not', '--remotes'), '');
  await sweep(h);
  assert.equal(gitIn(repo, 'rev-parse', `${ARCHIVE}/${entry.slug}/${entry.branch}`), sha);
  assert.equal(existsSync(folder), false);
});

test('gate 5: a retained project branch and commit with a missing blob do not authorize removal', async () => {
  const h = open();
  const entry = await granted(h);
  commit(entry.folder, 'blob available only in copy');
  await end(h, entry, 'local-only');
  const blob = gitIn(repo, 'rev-parse', `${entry.branch}:f.txt`);
  rmSync(join(repo, '.git/objects', blob.slice(0, 2), blob.slice(2)));
  assert.equal(gitIn(repo, 'rev-list', '--objects', entry.branch, '--not', '--branches', '--tags'), '');
  await sweep(h);
  assert.deepEqual(reasons(h, entry.folder), ['unverifiable']);
  assert.ok(existsSync(entry.folder));
});

// A promisor or partial-clone project is no longer refused outright: see the partial-clone tests.
for (const type of ['shallow', 'alternate']) {
  test(`gate 5: ${type} project retention is unverifiable`, async () => {
    const h = open();
    const entry = await granted(h);
    const head = commit(entry.folder, 'finished work');
    await end(h, entry, 'local-only');
    if (type === 'shallow') writeFileSync(join(repo, '.git/shallow'), `${head}\n`);
    if (type === 'alternate') {
      writeFileSync(join(repo, '.git/objects/info/alternates'), `${join(entry.folder, '.git/objects')}\n`);
    }
    await sweep(h);
    assert.deepEqual(reasons(h, entry.folder), ['unverifiable']);
  });
}

test('partial clone: a blob:none project holding every wish object is verifiable, so the copy goes', async () => {
  repo = partialProject();
  const h = open();
  const entry = await granted(h);
  const sha = commit(entry.folder, 'finished work');
  await end(h, entry, 'local-only');
  assert.equal(gitIn(repo, 'rev-parse', entry.branch), sha);
  assert.deepEqual(missing(repo, sha, '--not', entry.baseSha), []);
  await sweep(h);
  assert.equal(existsSync(entry.folder), false);
  assert.equal(gitIn(repo, 'rev-parse', entry.branch), sha);
});

test('partial clone: one object of the wish missing from the project keeps the copy unverifiable', async () => {
  repo = partialProject();
  const h = open();
  const entry = await granted(h);
  const sha = commit(entry.folder, 'blob only the copy holds');
  await end(h, entry, 'local-only');
  dropLoose(join(repo, '.git'), gitIn(repo, 'rev-parse', `${sha}:f.txt`));
  await sweep(h);
  assert.deepEqual(reasons(h, entry.folder), ['unverifiable']);
  assert.ok(existsSync(entry.folder));
});

test('partial clone: local-only work is archived in the project, verified there, then the copy goes', async () => {
  repo = partialProject();
  const h = open();
  const { entry, folder, sha } = await unfetched(h);
  const projectBranch = gitIn(repo, 'rev-parse', entry.branch);
  await sweep(h);
  const ref = `${ARCHIVE}/${entry.slug}/${entry.branch}`;
  assert.equal(gitIn(repo, 'rev-parse', ref), sha);
  assert.deepEqual(missing(repo, sha, '--not', entry.baseSha), []);
  assert.equal(existsSync(folder), false);
  assert.equal(gitIn(repo, 'rev-parse', entry.branch), projectBranch, 'the project branch is never moved');
  const heads = gitIn(repo, 'for-each-ref', '--format=%(refname)', 'refs/heads/');
  assert.equal(heads, `refs/heads/dev\nrefs/heads/${entry.branch}`, 'no branch was added');
  const [intent] = journal(h);
  assert.equal(intent.sha, sha);
});

test('an archive ref is never rewound: a different one already there keeps the copy', async () => {
  const h = open();
  const { entry, folder, sha } = await unfetched(h);
  const ref = `${ARCHIVE}/${entry.slug}/${entry.branch}`;
  const other = gitIn(repo, 'rev-parse', 'dev');
  gitIn(repo, 'update-ref', ref, other);
  await sweep(h);
  assert.deepEqual(reasons(h, folder), [`unarchived:refs/heads/${entry.branch}`]);
  assert.equal(gitIn(repo, 'rev-parse', ref), other);
  assert.ok(existsSync(folder));
  assert.notEqual(other, sha);
});

test('a base the project no longer has keeps the copy, before anything is archived', async () => {
  const h = open();
  const base = commit(repo, 'base only the project head has');
  const entry = await granted(h);
  assert.equal(entry.baseSha, base);
  commit(entry.folder, 'wish work');
  gitIn(repo, 'reset', '-q', '--hard', 'HEAD~1');
  commit(repo, 'the project went another way');
  gitIn(repo, 'branch', entry.branch);
  await end(h, entry, 'failed');
  gitIn(repo, 'reflog', 'expire', '--expire=now', '--all');
  gitIn(repo, 'gc', '-q', '--prune=now');
  assert.throws(() => gitIn(repo, 'cat-file', '-e', base));
  await sweep(h);
  assert.deepEqual(reasons(h, entry.folder), ['base-not-in-project']);
  assert.equal(archived(repo, entry.slug), '');
  assert.ok(existsSync(entry.folder));
});

const STRAY = 'https://example.invalid/other-project.git';

/** What a blob:none fetch from another project leaves in a copy: a stray promisor and absent history. */
function strayPartialFetch(folder) {
  gitIn(folder, 'config', `remote.${STRAY}.promisor`, 'true');
  gitIn(folder, 'config', `remote.${STRAY}.partialclonefilter`, 'blob:none');
  const branch = gitIn(folder, 'rev-parse', '--abbrev-ref', 'HEAD');
  gitIn(folder, 'checkout', '-q', '--detach');
  const outside = commit(folder, 'other project history', 'other.txt');
  gitIn(folder, 'update-ref', 'refs/remotes/upstream/dev', outside);
  gitIn(folder, 'checkout', '-q', branch);
  dropLoose(join(folder, '.git'), gitIn(folder, 'rev-parse', `${outside}:other.txt`));
  assert.equal(missing(folder, '--all').length, 1);
}

test('a stray promisor naming no remote, with complete own commits, is archived and goes', async () => {
  const h = open();
  const entry = await granted(h);
  const { folder } = entry;
  strayPartialFetch(folder);
  const sha = commit(folder, 'wish work');
  commit(repo, 'project moves on its own');
  gitIn(repo, 'branch', entry.branch);
  await end(h, entry, 'failed');
  assert.deepEqual(missing(folder, sha, '--not', entry.baseSha), []);
  await sweep(h);
  assert.equal(gitIn(repo, 'rev-parse', `${ARCHIVE}/${entry.slug}/${entry.branch}`), sha);
  assert.equal(existsSync(folder), false);
});

test('a stray promisor keeps the copy when an own commit lacks an object, even beside absent history', async () => {
  const h = open();
  const entry = await granted(h);
  const { folder } = entry;
  strayPartialFetch(folder);
  const sha = commit(folder, 'wish work the copy lost a blob of');
  await end(h, entry, 'local-only');
  dropLoose(join(folder, '.git'), gitIn(folder, 'rev-parse', `${sha}:f.txt`));
  assert.equal(missing(folder, '--all').length, 2);
  await sweep(h);
  assert.deepEqual(reasons(h, folder), [`config:remote.${STRAY}.promisor`]);
  assert.ok(existsSync(folder));
});

test('a promisor key on a remote the copy has is still refused', async () => {
  const { h, folder } = await ended();
  gitIn(folder, 'config', 'remote.origin.promisor', 'true');
  await sweep(h);
  assert.deepEqual(reasons(h, folder), ['config:remote.origin.promisor']);
});

test('a running agent in the copy keeps it, and nothing is archived, even when the rest qualifies', async () => {
  repo = partialProject();
  const h = open();
  const { entry, folder } = await unfetched(h);
  h.dispose();
  age(folder);
  const reloaded = open(
    dir,
    {},
    { agents: () => [{ id: 'other-session', status: 'running', session: { meta: { cwd: folder } } }] },
  );
  await sweep(reloaded);
  assert.deepEqual(reasons(reloaded, folder), ['working']);
  assert.equal(archived(repo, entry.slug), '');
  assert.ok(existsSync(folder));
});

test('recent use keeps the copy, and nothing is archived, even when the rest qualifies', async () => {
  repo = partialProject();
  const h = open();
  const { entry, folder } = await unfetched(h);
  await sweep(h, Date.now());
  assert.deepEqual(reasons(h, folder), ['recent']);
  assert.equal(archived(repo, entry.slug), '');
  assert.ok(existsSync(folder));
});

test('external worktrees on a local-only branch in a shallow copy keep it, and nothing is archived', async () => {
  const h = open();
  const { entry, folder } = await unfetched(h);
  const lane = join(dir, 'lane');
  gitIn(folder, 'worktree', 'add', '-qb', 'integrate/lane', lane);
  const laneSha = commit(lane, 'lane work on no remote', 'lane.txt');
  writeFileSync(join(folder, '.git/shallow'), `${entry.baseSha}\n`);
  await sweep(h);
  assert.deepEqual(reasons(h, folder), ['unsupported:worktrees']);
  assert.equal(archived(repo, entry.slug), '');
  assert.equal(gitIn(folder, 'rev-parse', 'integrate/lane'), laneSha);
  assert.ok(existsSync(folder) && existsSync(lane));
});

test('a dirty copy with local-only work is kept dirty, and nothing is archived', async () => {
  const h = open();
  const { entry, folder } = await unfetched(h);
  writeFileSync(join(folder, 'f.txt'), 'uncommitted');
  await sweep(h);
  assert.deepEqual(reasons(h, folder), ['dirty']);
  assert.equal(archived(repo, entry.slug), '');
  assert.equal(readFileSync(join(folder, 'f.txt'), 'utf8'), 'uncommitted');
});

function intent(folder, id) {
  const { dev, ino } = lstatSync(folder);
  return { folder, id, state: 'removing', at: Date.now(), dev, ino };
}

test('startup reconciles interrupted intents, never retries surviving paths or unrelated reaping names', async () => {
  const { h, entry, folder } = await ended();
  h.dispose();
  const absent = legacy('absent');
  const unrelated = legacy('unrelated');
  const renamed = join(dirname(unrelated), '.reaping-unrelated');
  renameSync(unrelated, renamed);
  appendFileSync(journalFile(h), `${[intent(folder, 'one'), intent(absent, 'two')].map(JSON.stringify).join('\n')}\n`);
  rmSync(absent, { recursive: true });
  const reload = open();
  await reload.rt.genieReconciled;
  await sweep(reload);
  assert.deepEqual(
    journal(reload)
      .slice(2)
      .map(({ id, state }) => [id, state]),
    [
      ['one', 'inspection-required'],
      ['two', 'absent-on-recovery'],
    ],
  );
  assert.deepEqual(reasons(reload, folder), ['inspection-required']);
  assert.ok(existsSync(renamed));
  assert.deepEqual(reasons(reload, renamed), ['not-a-copy']);
  reload.dispose();
  const again = open();
  await sweep(again);
  assert.ok(existsSync(folder));
  assert.equal(journal(again).length, 4);
  renameSync(folder, join(dir, 'old-inode'));
  legacy(entry.slug);
  await sweep(again);
  assert.equal(existsSync(folder), false);
});

test('300 past outcomes survive two more removals and a restarted missing-outcome reconciliation', async () => {
  const h = open();
  const a = await granted(h, 'First');
  const b = await granted(h, 'Second');
  await end(h, a);
  await end(h, b);
  const previous = Array.from({ length: 300 }, (_, i) => JSON.stringify({ id: `past-${i}`, state: 'removed' }));
  writeFileSync(journalFile(h), `${previous.join('\n')}\n`);
  await sweep(h);
  assert.equal(journal(h).filter(({ state }) => state === 'removed').length, 302);
  const lines = readFileSync(journalFile(h), 'utf8').trimEnd().split('\n');
  writeFileSync(journalFile(h), `${lines.slice(0, -1).join('\n')}\n`);
  h.dispose();
  const restart = open();
  await restart.rt.genieReconciled;
  assert.equal(journal(restart).at(-1).state, 'absent-on-recovery');
});

test('the coalesced timer removes the last quiet wish at its earliest deadline', async (t) => {
  // Start the mocked clock at the real time: the idle walk compares it with real file mtimes.
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const h = open();
  const entry = await granted(h);
  // Past every mtime the grant wrote (the mocked clock stood still during it).
  t.mock.timers.setTime(Date.now() + 60_000);
  h.turnEnd(entry.sessionId);
  // Drain classification and its settlement-triggered sweep without using a fake poll timer.
  await h.rt.genieSweep();
  assert.ok(existsSync(entry.folder));
  t.mock.timers.tick(IDLE - 1);
  assert.ok(existsSync(entry.folder));
  t.mock.timers.tick(1);
  const until = performance.now() + 4000;
  while (existsSync(entry.folder) && performance.now() < until) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(existsSync(entry.folder), false);
  await h.rt.genieSweep();
});

test('disposal during an awaited inspection prevents deletion and a timer retry', async () => {
  let begin;
  let release;
  let pause = false;
  const started = new Promise((resolve) => {
    begin = resolve;
  });
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  const h = open(
    dir,
    {},
    {
      agents: () => {
        if (!pause) return [];
        begin();
        return pending;
      },
    },
  );
  const entry = await granted(h);
  await end(h, entry);
  await h.rt.genieSweep();
  pause = true;
  const reaping = sweep(h);
  await started;
  h.dispose();
  release([]);
  await reaping;
  assert.ok(existsSync(entry.folder));
  assert.equal(journal(h).length, 0);
});

test('a partial rmSync failure is held across reload even when only ignored output was removed', async (t) => {
  const { h, folder } = await ended();
  mkdirSync(join(folder, '.git/info'), { recursive: true });
  appendFileSync(join(folder, '.git/info/exclude'), '\nignored\n');
  const output = join(folder, 'ignored');
  writeFileSync(output, 'generated');
  const stub = t.mock.method(fs, 'rmSync', (path, options) => {
    if (path !== folder) return rmSync(path, options);
    const before = journal(h);
    assert.equal(before.at(-1).state, 'removing');
    rmSync(output);
    throw new Error('simulated partial removal');
  });
  await sweep(h);
  stub.mock.restore();
  assert.equal(existsSync(output), false);
  assert.equal(existsSync(folder), true);
  assert.deepEqual(reasons(h, folder), ['remove-failed']);
  assert.match(journal(h).at(-1).error, /simulated partial removal/);
  h.dispose();
  const reloaded = open();
  await sweep(reloaded);
  assert.ok(existsSync(folder));
  assert.deepEqual(reasons(reloaded, folder), ['remove-failed']);
});
