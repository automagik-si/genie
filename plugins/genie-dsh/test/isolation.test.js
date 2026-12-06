// The copy-isolation case set (genie-v7-copy-isolation, deliverable 10): one test per row of
// tests/copy-isolation/cases.tsv, by id. The repositories come from the POSIX-sh builders in
// tests/copy-isolation/fixtures (real git, file:// remotes, no network). This file is the
// genie-dsh adapter: it runs each case's steps through the plugin's own seams (grant_wish, the
// session's turn/end, genieSweep, list_wishes), reads fresh state into named observations,
// prints them normalized, and diffs them against tests/copy-isolation/expected.tsv. It holds
// no expected value of its own; the catalog self-check at the end proves the diff bites.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { format } from 'node:util';
import { gitIn, grant, savedWishes } from './team.js';
import { commit, host, scratch } from './wish-fixture.js';

const CASES = join(import.meta.dirname, '..', '..', '..', 'tests', 'copy-isolation');
const FIXTURES = join(CASES, 'fixtures');
const EXPECTED = join(CASES, 'expected.tsv');
const IDLE = 30 * 60_000;
const PIN = /^refs\/genie\/grants\/[^/]+\/base$/;
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

let dir;
let hosts;
const restores = [];
// The hooks run for subtests too (the variants of C12, C13, C14, C15, C19): only the outermost
// test of a case gets and cleans the scratch directory, so its variants share it.
let depth = 0;
beforeEach(() => {
  if (depth++ > 0) return;
  dir = scratch('genie-dsh-isolation-');
  hosts = [];
});
afterEach(async () => {
  if (--depth > 0) return;
  for (const h of hosts) h.dispose?.();
  for (const h of hosts) await h.rt.genieReconciled;
  for (const restore of restores.splice(0).reverse()) restore();
  mock.restoreAll();
  Reflect.deleteProperty(process.env, 'GENIE_WISHES_DIR');
  rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------------------
// The catalog: cases.tsv (steps), expected.tsv (observations), sentences.tsv (fixed answers).

function readTable(file, header) {
  const [head, ...rows] = readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line !== '' && !line.startsWith('#'))
    .map((line) => line.split('\t'));
  assert.deepEqual(head, header, `${file}: header`);
  return rows.map((cells) => {
    assert.equal(cells.length, header.length, `${file}: ${cells.join(' | ')}`);
    return Object.fromEntries(header.map((key, i) => [key, cells[i]]));
  });
}
const catalog = (file = EXPECTED) => readTable(file, ['id', 'observation', 'op', 'value']);
const SENTENCES = readTable(join(CASES, 'sentences.tsv'), ['id', 'source', 'sentence']);

const show = (value) => {
  const text = JSON.stringify(value);
  return text.length > 400 ? `${text.slice(0, 400)}…` : text;
};

/** The catalog rows of `id` that `seen` (observation → normalized value) does not meet. */
function verdict(id, seen, rows, stopped) {
  const mine = rows.filter((row) => row.id === id);
  if (mine.length === 0) return [`expected.tsv has no rows for ${id}`];
  const failed = [];
  for (const { observation, op, value } of mine) {
    if (!seen.has(observation)) {
      failed.push(`${observation} ${op} ${show(value)}: not observed${stopped ? ` (stopped: ${stopped})` : ''}`);
      continue;
    }
    const got = seen.get(observation);
    const ok =
      op === '=' ? got === value : op === '~' ? got.includes(value) : op === '!~' ? !got.includes(value) : false;
    if (!ok) failed.push(`${observation} ${op} ${show(value)}: got ${show(got)}`);
  }
  return failed;
}

class Stop extends Error {}

/**
 * One case's observations. Values printed by the builders or the steps become labels: a SHA
 * `@NAME` (its first 12 hex `@NAME.12`), any other string of 8 or more characters `<NAME>`;
 * the first name given to a value keeps it. A grant id in a ref reads `refs/genie/grants/<id>/`.
 */
function observer(id) {
  const labels = new Map();
  const seen = new Map();
  const o = {
    id,
    seen,
    stopped: undefined,
    label(name, value) {
      if (typeof value !== 'string' || value.length < 8 || labels.has(value)) return;
      if (SHA.test(value)) {
        labels.set(value, `@${name}`);
        if (!labels.has(value.slice(0, 12))) labels.set(value.slice(0, 12), `@${name}.12`);
      } else labels.set(value, `<${name}>`);
    },
    fx(name, ...args) {
      const values = fixture(name, ...args);
      for (const [key, value] of Object.entries(values)) o.label(key, value);
      return values;
    },
    norm(value) {
      if (value === undefined || value === null) return '<none>';
      if (typeof value === 'boolean') return value ? 'yes' : 'no';
      if (typeof value === 'number') return String(value);
      if (Array.isArray(value)) return value.length === 0 ? '<none>' : value.map((item) => o.norm(item)).join(' ');
      let text = String(value);
      if (text === '') return '<none>';
      text = text.replace(/refs\/genie\/grants\/[^/\s]+\//g, 'refs/genie/grants/<id>/');
      const longestFirst = [...labels].sort((a, b) => b[0].length - a[0].length);
      for (const [raw, label] of longestFirst) text = text.split(raw).join(label);
      return text;
    },
    set(name, value) {
      seen.set(name, o.norm(value));
    },
    /** A value that is already normalized (a sentence id, a list of sentinel kinds). */
    raw(name, value) {
      seen.set(name, value);
    },
    stop(reason) {
      o.stopped = reason;
      throw new Stop(reason);
    },
  };
  return o;
}

const OBSERVED = new Map();

/** Runs one case's steps, prints what it observed and diffs it against the catalog. */
async function runCase(t, id, body) {
  const o = observer(id);
  try {
    await body(o);
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
  }
  OBSERVED.set(id, { seen: new Map(o.seen), stopped: o.stopped });
  const lines = [...o.seen].map(([name, value]) => `${id}\t${name}\t${value.replaceAll('\n', '\\n')}`);
  t.diagnostic(`observed (normalized):\n${lines.join('\n')}`);
  const failed = verdict(id, o.seen, catalog(), o.stopped);
  if (failed.length > 0)
    throw new assert.AssertionError({
      message: `${id}: ${failed.length} expectation(s) of expected.tsv not met\n  - ${failed.join('\n  - ')}`,
    });
}

/** The sentences.tsv id the answer is, alone or after "The wish did not start: ", else <other>. */
function sentenceOf(o, answer) {
  const text = o.norm(answer);
  const hit = SENTENCES.find(({ sentence }) => text === sentence || text === `The wish did not start: ${sentence}`);
  return hit?.id ?? '<other>';
}

/** Which sentinels (by kind, the word after SENTINEL-) occur in the texts. */
function sentinelKinds(sentinels, ...texts) {
  const all = texts.join('\n');
  const kinds = new Set(sentinels.filter((s) => all.includes(s)).map((s) => s.split('-')[1]));
  return [...kinds].sort().join(' ') || '<none>';
}

/** Runs one builder; its KEY=VALUE lines as an object. */
function fixture(name, ...args) {
  const out = execFileSync('sh', [join(FIXTURES, name), ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const values = {};
  for (const line of out.split('\n')) {
    const at = line.indexOf('=');
    if (at > 0) values[line.slice(0, at)] = line.slice(at + 1);
  }
  return values;
}

// ---------------------------------------------------------------------------------------
// Fresh-state readers.

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const digest = (path) => (existsSync(path) ? sha256(readFileSync(path)) : 'absent');
const presence = (path) => (existsSync(path) ? 'present' : 'absent');
const same = (before, after) => (before === after ? 'unchanged' : 'changed');
const tryGit = (cwd, ...args) => {
  try {
    return gitIn(cwd, ...args);
  } catch {
    return null;
  }
};
const refsOf = (repo, ...patterns) =>
  existsSync(repo)
    ? gitIn(repo, 'for-each-ref', '--format=%(refname)', ...patterns)
        .split('\n')
        .filter(Boolean)
    : ['<no repository>'];
const refAt = (repo, ref) => tryGit(repo, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`);
const readable = (repo, oid) => tryGit(repo, 'cat-file', '-e', oid) !== null;
const gitDirOf = (repo) => gitIn(repo, 'rev-parse', '--absolute-git-dir');
const shallowFile = (repo) => join(gitDirOf(repo), 'shallow');
const alternatesOf = (folder) => readFileSync(join(folder, '.git', 'objects', 'info', 'alternates'), 'utf8');
/** The store a copy borrows from: the directory its alternates line names, less `/objects`. */
const storeOf = (folder) => dirname(alternatesOf(folder).trim());
const objectsOf = (repo) =>
  sha256(gitIn(repo, 'cat-file', '--batch-all-objects', '--batch-check=%(objectname)').split('\n').sort().join('\n'));
/** The pin's commit in the store, or a word that says why there is none. */
const pinAt = (store, pin) => (typeof pin === 'string' ? (refAt(store, pin) ?? '<none>') : 'no pin recorded');

function projectState(repo) {
  const gitDir = gitDirOf(repo);
  return {
    refs: gitIn(repo, 'for-each-ref', '--format=%(refname) %(objectname) %(symref)'),
    HEAD: digest(join(gitDir, 'HEAD')),
    FETCH_HEAD: digest(join(gitDir, 'FETCH_HEAD')),
    'packed-refs': digest(join(gitDir, 'packed-refs')),
    config: digest(join(gitDir, 'config')),
    shallow: digest(join(gitDir, 'shallow')),
  };
}
const wholeProject = (before, after) => same(JSON.stringify(before), JSON.stringify(after));

function missingObjects(folder, base) {
  const listed = tryGit(folder, 'rev-list', '--objects', '--missing=print', base);
  return listed === null ? 'unwalkable' : listed.split('\n').filter((line) => line.startsWith('?')).length;
}

function fsckOf(repo) {
  try {
    const out = execFileSync('git', ['-C', repo, 'fsck', '--connectivity-only', '--no-dangling'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return /missing/.test(out) ? 'missing' : 'clean';
  } catch (error) {
    const text = `${error.stdout ?? ''}${error.stderr ?? ''}`;
    return `missing ${text.split('\n').filter((line) => /missing|broken/.test(line)).length}`;
  }
}

/** Whether the copy holds the base's whole history (deliverable 2's gate), in one word, or why not. */
function historyOf(folder, base, count) {
  const commits = tryGit(folder, 'rev-list', '--count', base);
  const missing = missingObjects(folder, base);
  const shallow = tryGit(folder, 'rev-parse', '--is-shallow-repository');
  const fsck = fsckOf(folder);
  if (commits === count && missing === 0 && shallow === 'false' && fsck === 'clean') return 'complete';
  return (
    `incomplete: ${commits ?? 'unwalkable'} of ${count} commits, ${missing} missing objects, ` +
    `shallow ${shallow}, fsck ${fsck}`
  );
}

/** Inspects the copy the moment rt.startTask is called (fakeTeam's onTask). */
function startWatch(base, count) {
  const watch = { h: undefined, history: 'no task started' };
  watch.onTask = () => {
    watch.history = historyOf(watch.h.team.record.tasks.at(-1).cwd, base, count);
  };
  return watch;
}

function filesIdentical(folder, seed, base) {
  for (const path of gitIn(seed, 'ls-tree', '-r', '--name-only', base).split('\n')) {
    const want = sha256(execFileSync('git', ['-C', seed, 'cat-file', 'blob', `${base}:${path}`]));
    if (!existsSync(join(folder, path)) || sha256(readFileSync(join(folder, path))) !== want) return false;
    try {
      const blob = execFileSync('git', ['-C', folder, 'cat-file', 'blob', `${base}:${path}`], { stdio: 'pipe' });
      if (sha256(blob) !== want) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/** Every file under `root`, as text (binary bytes as latin1 so a substring search sees them). */
function textUnder(root) {
  if (!existsSync(root)) return '';
  const texts = [];
  for (const name of readdirSync(root, { recursive: true })) {
    const path = join(root, name);
    if (lstatSync(path).isFile()) texts.push(readFileSync(path).toString('latin1'));
  }
  return texts.join('\n');
}
/** Whether the fake transport ran and wrote its stderr sentinel (its own marker file says so). */
const emitted = (f) =>
  readdirSync(f.SSH_LOG).some((n) => n.startsWith('failed.') && textOf(join(f.SSH_LOG, n)).includes(f.STDERR_SENTINEL));
const textOf = (path) => (existsSync(path) ? readFileSync(path, 'latin1') : '');

// ---------------------------------------------------------------------------------------
// Driving the plugin.

/**
 * One host. Every git command the plugin runs through its injectable runner (the plugin
 * config's `git`) is counted in `h.seam.calls`; a case may set `h.seam.hook(call, next)` to
 * hold or fail one.
 */
function open(repo, options, context, root = dir) {
  const seam = { calls: [], hook: undefined };
  const git = (call, next) => {
    seam.calls.push(call.step);
    return seam.hook ? seam.hook(call, next) : next();
  };
  const h = host(root, repo, options, { ...context, config: { git, ...context?.config } });
  h.seam = seam;
  h.warnings = [];
  h.team.warn = (...args) => h.warnings.push(format(...args));
  hosts.push(h);
  return h;
}

// C20: other processes on the same team home (test/c20-child.mjs).
const CHILD = join(import.meta.dirname, 'c20-child.mjs');
const RESOLVE = join(import.meta.dirname, 'harness-resolve.mjs');
const C20_TURNS = 20;

/**
 * A child process: `next()` resolves with its next stdout line (null once it exited),
 * `ask(command)` sends one JSON line and parses the answer, `end()` asks it to exit; `exited`
 * resolves with its exit code. Its stderr goes to the test's own.
 */
function child(...args) {
  const proc = spawn(process.execPath, ['--import', RESOLVE, CHILD, ...args], { stdio: ['pipe', 'pipe', 'inherit'] });
  const queued = [];
  const waiting = [];
  let closed = false;
  createInterface({ input: proc.stdout })
    .on('line', (line) => (waiting.length > 0 ? waiting.shift()(line) : queued.push(line)))
    .on('close', () => {
      closed = true;
      for (const resolve of waiting.splice(0)) resolve(null);
    });
  const exited = new Promise((resolve) => proc.on('exit', (code) => resolve(code)));
  const next = () =>
    queued.length > 0
      ? Promise.resolve(queued.shift())
      : closed
        ? Promise.resolve(null)
        : new Promise((resolve) => waiting.push(resolve));
  return {
    next,
    exited,
    async ask(command) {
      proc.stdin.write(`${JSON.stringify(command)}\n`);
      const line = await next();
      if (line === null) throw new Error(`the child exited before answering ${command.op}`);
      return JSON.parse(line);
    },
    end() {
      if (proc.stdin.writable) proc.stdin.end(`${JSON.stringify({ op: 'exit' })}\n`);
      return exited;
    },
  };
}

/** Whether a process with `pid` exists here (a pid of another user's process counts). */
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== 'ESRCH';
  }
}

/** A JSON file, parsed; undefined when it is missing or does not parse. */
function parsedJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
}

/** Waits until every turn end and sweep already queued has run: two passes through the queue. */
async function quiesce(h) {
  await h.rt.genieSweep();
  await h.rt.genieSweep();
}

const recordOf = (h, slug) => savedWishes(h.team).find((wish) => wish.slug === slug);
const historyFile = (h) => join(h.team.home, 'genie.json');

async function grantWish(h, title, branches) {
  const answer = await grant(h.tools, 'g', { title, wish: 'Implement the wish.', ...(branches ? { branches } : {}) });
  const granted = /granted as a thread/.test(answer);
  const slug = /on branch wish\/(\S+?)\./.exec(answer)?.[1];
  const entry =
    granted && slug ? (h.rt.genieWishes().find((wish) => wish.slug === slug) ?? recordOf(h, slug)) : undefined;
  return { answer, granted, slug, entry };
}

/**
 * A grant the case needs to go on: observes `<prefix>.granted` and stops the case when it is
 * refused. Its folder, branch, session and store become labels (named after `name`).
 */
async function grantStep(o, h, title, { branches, prefix = 'grant', name = '' } = {}) {
  const result = await grantWish(h, title, branches);
  o.set(`${prefix}.granted`, result.granted);
  if (!result.granted) o.stop(`grant "${title}" refused: ${o.norm(result.answer)}`);
  const { entry } = result;
  o.label(`${name}FOLDER`, entry.folder);
  o.label(`${name}BRANCH`, entry.branch);
  o.label(`${name}SESSION`, entry.sessionId);
  if (existsSync(join(entry.folder, '.git', 'objects', 'info', 'alternates')))
    o.label(`${name}STORE`, storeOf(entry.folder));
  return result;
}

async function turnEnd(h, entry) {
  h.turnEnd(entry.sessionId);
  await quiesce(h);
  return recordOf(h, entry.slug);
}

function age(folder) {
  const past = new Date(Date.now() - IDLE - 1000);
  for (const path of [folder, ...readdirSync(folder, { recursive: true }).map((name) => join(folder, name))]) {
    utimesSync(path, past, past);
  }
}

async function sweep(h) {
  await h.rt.genieSweep();
  return h.rt.genieSweep({ now: Date.now() + IDLE + 1000 });
}

const keptReasons = (h, folder) => {
  const file = join(h.team.home, 'genie-copies-kept.json');
  if (!existsSync(file)) return undefined;
  return JSON.parse(readFileSync(file, 'utf8')).kept.find((item) => item.folder === folder)?.reasons;
};

function rewriteRecord(h, slug, change) {
  const data = JSON.parse(readFileSync(historyFile(h), 'utf8'));
  change(data.wishes.find((wish) => wish.slug === slug));
  writeFileSync(historyFile(h), JSON.stringify(data));
}

/** A v2 record for the legacy fixture's copy, as 0.2.3 writes one. */
function legacyRecord(f, state, sessionId = 'session-legacy') {
  return {
    v: 2,
    slug: basename(f.COPY),
    title: 'Legacy',
    branch: f.BRANCH,
    branches: [],
    starts: {},
    folder: f.COPY,
    repo: f.PROJECT,
    binding: {
      repo: f.PROJECT,
      remote: 'origin',
      remoteDisplay: f.UPSTREAM_URL,
      repoSlug: null,
      base: 'dev',
      baseSource: 'dev',
    },
    baseSha: f.BASE,
    sessionId,
    botId: 'g',
    at: Date.now() - IDLE,
    state,
    evidence: { commands: [], dropped: 0, baseSha: f.BASE, headSha: null, ahead: null },
  };
}

function setEnv(values) {
  const prior = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  restores.push(() => {
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

/** A variant's own team home and wishes root, under the case's scratch directory. */
function variantRoot(name) {
  const root = join(dir, name);
  setEnv({ GENIE_WISHES_DIR: join(root, 'wishes') });
  return root;
}

const RAW_GIT = /(^|\s)(fatal|error|warning|hint):\s/i;
const checkpointOf = (record) =>
  record?.ended === undefined ? undefined : `turn=${record.ended?.turn} seq=${record.ended?.seq}`;

/** The list_wishes tool's answer, parsed, and its text; undefined when no such tool. */
async function listWishes(h) {
  const tool = h.tools.get('list_wishes');
  if (!tool) return undefined;
  const raw = await tool.execute({}, { agent: { id: 'g' } });
  const text = typeof raw === 'string' ? raw : JSON.stringify(raw);
  return { text, list: typeof raw === 'string' ? JSON.parse(raw) : raw };
}
const viewOf = (h) => h.team.record.views.map((fn) => fn()).find((view) => view?.genie)?.genie;

// The prefix each surface may put before a fixed sentence: a refused grant's answer may lead
// with "The wish did not start: ", a warning names its wish ("genie: wish <branch>: "), and a
// view row, a list item and a saved record show the sentence alone.
const PREFIXES = {
  answer: /^(?:The wish did not start: )?/,
  warning: /^genie: wish \S+: /,
  view: /^/,
  list: /^/,
  record: /^/,
};

/** The sentences.tsv id `text` is on `surface`: its allowed prefix, then exactly one sentence; else <other>. */
function surfaceSentence(o, surface, text) {
  const said = o.norm(text);
  const lead = PREFIXES[surface].exec(said);
  if (lead === null) return '<other>';
  const rest = said.slice(lead[0].length);
  return SENTENCES.find(({ sentence }) => rest === sentence)?.id ?? '<other>';
}

/** Whether `text` is one fixed sentence of sentences.tsv on `surface`, after only that surface's prefix. */
const fixedSentence = (o, surface, text) => surfaceSentence(o, surface, text) !== '<other>';

/**
 * Every error text a surface shows: a refused grant's answer, each warning, each view row's
 * and list item's error, each saved record's error. Observes `errors.unfixed`, the surfaces
 * whose text is not a fixed sentence, and `errors.surfaces`, every `surface:sentence-id` shown:
 * the catalog names the surfaces that must show a sentence, so one that shows nothing, or an
 * extra one, fails the case.
 */
async function errorSurfaces(o, h, answer) {
  const shown = [];
  if (answer !== undefined) shown.push(['answer', answer]);
  for (const warning of h.warnings) shown.push(['warning', warning]);
  for (const row of viewOf(h)?.wishes ?? []) if (row.error) shown.push(['view', row.error]);
  const listed = await listWishes(h);
  for (const item of Array.isArray(listed?.list) ? listed.list : []) if (item.error) shown.push(['list', item.error]);
  const records = existsSync(historyFile(h)) ? savedWishes(h.team) : [];
  for (const wish of records) if (wish.error) shown.push(['record', wish.error]);
  o.set('errors.unfixed', shown.filter(([where, text]) => !fixedSentence(o, where, text)).map(([where]) => where));
  const surfaces = shown.map(([where, text]) => `${where}:${surfaceSentence(o, where, text)}`).sort();
  o.raw('errors.surfaces', surfaces.join(' ') || '<none>');
}

/** The sentence ids of the warnings a wish left ("genie: wish <branch>: <sentence>"), or <none>. */
function warningSentences(o, h) {
  const ids = h.warnings.filter((w) => w.startsWith('genie: wish ')).map((w) => surfaceSentence(o, 'warning', w));
  return ids.join(' ') || '<none>';
}

// ---------------------------------------------------------------------------------------
// The cases: steps only. Every observation is diffed against expected.tsv by runCase.

const CASE = {
  C1: (t) =>
    runCase(t, 'C1', async (o) => {
      const f = o.fx('partial-project.sh', join(dir, 'fx'));
      const watch = startWatch(f.BASE, gitIn(f.SEED, 'rev-list', '--count', f.BASE));
      const h = open(f.PROJECT, { onTask: watch.onTask });
      watch.h = h;
      const { entry } = await grantStep(o, h, 'Partial');
      o.set('at-start.history', watch.history);
      o.set('copy.ref.wish', refAt(entry.folder, `refs/heads/${entry.branch}`));
      o.set('record.baseSha', entry.baseSha);
      o.set('copy.files-identical', filesIdentical(entry.folder, f.SEED, f.BASE));
      o.set('copy.missing-objects', missingObjects(entry.folder, f.BASE));
    }),

  C2: (t) =>
    runCase(t, 'C2', async (o) => {
      const f = o.fx('bad-branch.sh', join(dir, 'fx'));
      assert.equal(f.LOCAL_BRANCHES, '50', 'fixture: 50 local branches');
      assert.equal(readable(f.PROJECT, f.MISSING_TREE), false, 'fixture: the tree is gone');
      const { entry } = await grantStep(o, open(f.PROJECT), 'Bad branch');
      o.set('copy.HEAD', refAt(entry.folder, 'HEAD'));
      o.set('store.refs', refsOf(storeOf(entry.folder)));
    }),

  C3: (t) =>
    runCase(t, 'C3', async (o) => {
      const f = o.fx('remote-project.sh', join(dir, 'fx'));
      o.fx('advance.sh', join(dir, 'fx'));
      const before = projectState(f.PROJECT);
      const { entry } = await grantStep(o, open(f.PROJECT), 'Untouched');
      const after = projectState(f.PROJECT);
      o.set('record.baseSha', entry.baseSha);
      for (const key of Object.keys(before)) o.set(`project.${key}`, same(before[key], after[key]));
    }),

  C4: (t) =>
    runCase(t, 'C4', async (o) => {
      const f = o.fx('scoped-project.sh', join(dir, 'fx'));
      const { entry } = await grantStep(o, open(f.PROJECT), 'Scoped', { branches: ['wish/a'] });
      o.set('copy.refs', refsOf(entry.folder));
      o.set('copy.ref.origin/dev', refAt(entry.folder, 'refs/remotes/origin/dev'));
      o.set('copy.ref.wish/a', refAt(entry.folder, 'refs/heads/wish/a'));
      o.set('copy.ref.origin/wish/a', refAt(entry.folder, 'refs/remotes/origin/wish/a'));
      o.set('copy.reads.B_SHA', readable(entry.folder, f.B_SHA));
    }),

  C5: (t) =>
    runCase(t, 'C5', async (o) => {
      const f = o.fx('remote-project.sh', join(dir, 'fx'));
      const h = open(f.PROJECT);
      const { entry: a } = await grantStep(o, h, 'Alpha', { prefix: 'A', name: 'A_' });
      o.fx('advance.sh', join(dir, 'fx'));
      const { entry: b } = await grantStep(o, h, 'Beta', { prefix: 'B', name: 'B_' });
      const store = storeOf(a.folder);
      o.set('A.baseSha', a.baseSha);
      o.set('A.origin/dev', refAt(a.folder, 'refs/remotes/origin/dev'));
      o.set('B.baseSha', b.baseSha);
      o.set('B.origin/dev', refAt(b.folder, 'refs/remotes/origin/dev'));
      o.set('A.pin', a.pin);
      o.set('B.pin', b.pin);
      o.set('pins.distinct', typeof a.pin === 'string' && typeof b.pin === 'string' && a.pin !== b.pin);
      o.set('store.A.pin', pinAt(store, a.pin));
      o.set('store.B.pin', pinAt(store, b.pin));
      await turnEnd(h, a);
      age(a.folder);
      await sweep(h);
      o.set('A.copy-after-sweep', presence(a.folder));
      o.set('store.A.pin-after-sweep', pinAt(store, a.pin));
      o.set('store.B.pin-after-sweep', pinAt(store, b.pin));
    }),

  C6: (t) =>
    runCase(t, 'C6', async (o) => {
      const home = join(dir, 'home');
      const f = o.fx('legacy-store.sh', join(dir, 'fx'), home, process.env.GENIE_WISHES_DIR, 'legacy');
      o.label('HOME', realpathSync(home));
      writeFileSync(
        join(home, 'genie.json'),
        JSON.stringify({ genieCreated: true, wishes: [legacyRecord(f, 'working')] }),
      );
      const legacyRefs = gitIn(f.LEGACY_STORE, 'for-each-ref');
      const legacyObjects = objectsOf(f.LEGACY_STORE);
      const h = open(f.PROJECT);
      // The new wish is granted while the legacy one is still open; only then does that one end.
      const fresh = await grantWish(h, 'Fresh');
      o.set('fresh.granted', fresh.granted);
      if (fresh.granted) {
        o.set('fresh.alternates', alternatesOf(fresh.entry.folder).trim());
        o.set('fresh.store.refs', refsOf(storeOf(fresh.entry.folder)));
      }
      o.label('LEGACY_HEAD', commit(f.COPY, 'legacy work', 'legacy.txt'));
      h.turnEnd('session-legacy');
      await quiesce(h);
      o.set('legacy.project.ref', refAt(f.PROJECT, `refs/heads/${f.BRANCH}`));
      o.set('legacy.state', recordOf(h, 'legacy')?.state);
      o.set('legacy.store.refs', same(legacyRefs, gitIn(f.LEGACY_STORE, 'for-each-ref')));
      o.set('legacy.store.objects', same(legacyObjects, objectsOf(f.LEGACY_STORE)));
    }),

  C7: (t) =>
    runCase(t, 'C7', async (o) => {
      const f = o.fx('local-foreign.sh', join(dir, 'fx'));
      const h = open(f.PROJECT);
      const { entry } = await grantStep(o, h, 'Foreign');
      o.set('project.shallow-before', presence(shallowFile(f.PROJECT)));
      o.fx('agent-merge-foreign.sh', entry.folder, f.FOREIGN_URL);
      assert.equal(gitIn(entry.folder, 'rev-parse', '--is-shallow-repository'), 'true', 'fixture: the copy is shallow');
      const ended = await turnEnd(h, entry);
      o.set('project.ref.wish', refAt(f.PROJECT, `refs/heads/${entry.branch}`));
      o.set('record.state', ended.state);
      o.set('record.error', ended.error);
      o.set('project.shallow-after', presence(shallowFile(f.PROJECT)));
    }),

  C8: (t) =>
    runCase(t, 'C8', async (o) => {
      const f = o.fx('remote-project.sh', join(dir, 'fx'));
      const h = open(f.PROJECT);
      const { entry } = await grantStep(o, h, 'Own remote');
      fixture('advance.sh', join(dir, 'fx'));
      fixture('advance.sh', join(dir, 'fx'));
      const agent = o.fx('agent-own-shallow.sh', entry.folder, f.UPSTREAM_URL);
      assert.equal(gitIn(entry.folder, 'rev-parse', '--is-shallow-repository'), 'true', 'fixture: the copy is shallow');
      assert.equal(readable(f.PROJECT, agent.ROOT), false, 'fixture: the project lacks the root');
      const ended = await turnEnd(h, entry);
      o.set('project.ref.wish', refAt(f.PROJECT, `refs/heads/${entry.branch}`));
      o.set('project.roots-refs', refsOf(f.PROJECT, 'refs/genie/roots/'));
      o.set('project.shallow', presence(shallowFile(f.PROJECT)));
      o.set('record.state', ended.state);
      o.set('record.error', ended.error);
    }),

  async C9(t) {
    await t.test('project: a shallow project with a complete remote', (st) =>
      runCase(st, 'C9.project', async (o) => {
        const root = variantRoot('project');
        const f = o.fx('shallow-project.sh', join(root, 'fx'));
        o.label('SECOND', gitIn(f.SEED, 'rev-parse', `${f.BASE}~1`));
        o.label('ROOT', gitIn(f.SEED, 'rev-list', '--max-parents=0', f.BASE));
        const shallowBefore = digest(shallowFile(f.PROJECT));
        const before = projectState(f.PROJECT);
        const watch = startWatch(f.BASE, gitIn(f.SEED, 'rev-list', '--count', f.BASE));
        const h = open(f.PROJECT, { onTask: watch.onTask }, undefined, root);
        watch.h = h;
        const result = await grantWish(h, 'Shallow project');
        o.set('grant.granted', result.granted);
        o.set('grant.project', wholeProject(before, projectState(f.PROJECT)));
        o.set('tasks', h.team.record.tasks.length);
        if (!result.granted) o.stop(`grant refused: ${o.norm(result.answer)}`);
        const { entry } = result;
        o.label('FOLDER', entry.folder);
        o.label('BRANCH', entry.branch);
        o.set('at-start.history', watch.history);
        o.set('record.baseSha', entry.baseSha);
        o.set('store.is-shallow', tryGit(storeOf(entry.folder), 'rev-parse', '--is-shallow-repository'));
        o.set('copy.is-shallow', tryGit(entry.folder, 'rev-parse', '--is-shallow-repository'));
        o.set('copy.shallow-file', presence(join(entry.folder, '.git', 'shallow')));
        o.set('copy.rev-list-count', tryGit(entry.folder, 'rev-list', '--count', f.BASE));
        const first = gitIn(f.SEED, 'rev-list', '--max-parents=0', f.BASE);
        o.set('copy.merge-base-root', tryGit(entry.folder, 'merge-base', first, f.BASE));
        o.set('copy.log', tryGit(entry.folder, 'log', '--format=%H', f.BASE)?.split('\n'));
        o.set('copy.fsck', fsckOf(entry.folder));
        commit(entry.folder, 'one', 'w1.txt');
        o.label('HEAD', commit(entry.folder, 'two', 'w2.txt'));
        const ended = await turnEnd(h, entry);
        o.set('project.ref.wish', refAt(f.PROJECT, `refs/heads/${entry.branch}`));
        o.set('project.shallow', same(shallowBefore, digest(shallowFile(f.PROJECT))));
        o.set('record.state', ended.state);
      }),
    );
    await t.test('upstream: the remote itself is shallow', (st) =>
      runCase(st, 'C9.upstream', async (o) => {
        const root = variantRoot('upstream');
        const f = o.fx('shallow-upstream.sh', join(root, 'fx'));
        const before = projectState(f.PROJECT);
        const h = open(f.PROJECT, undefined, undefined, root);
        const result = await grantWish(h, 'Shallow upstream');
        o.set('grant.granted', result.granted);
        o.set('tasks', h.team.record.tasks.length);
        o.raw('answer.sentence', sentenceOf(o, result.answer));
        o.set('grant.project', wholeProject(before, projectState(f.PROJECT)));
        const copies = join(process.env.GENIE_WISHES_DIR, basename(f.PROJECT));
        o.set('copy-folders', existsSync(copies) ? readdirSync(copies) : []);
      }),
    );
  },

  C10: (t) =>
    runCase(t, 'C10', async (o) => {
      const f = o.fx('local-project.sh', join(dir, 'fx'));
      const h = open(f.PROJECT);
      // Plain: the project's wish/<slug> appears at a commit the copy lacks.
      const { entry: plain } = await grantStep(o, h, 'Diverge', { prefix: 'plain' });
      commit(plain.folder, 'wish work', 'work.txt');
      o.label('MOVED', fixture('move-branch.sh', f.PROJECT, plain.branch).MOVED);
      const one = await turnEnd(h, plain);
      o.set('plain.project.ref.wish', refAt(f.PROJECT, `refs/heads/${plain.branch}`));
      o.set('plain.record.state', one.state);
      o.set('plain.record.error', one.error);
      o.raw('plain.record.error.sentence', sentenceOf(o, one.error));
      // Scoped: a given branch moved in the project meanwhile.
      const { entry: scoped } = await grantStep(o, h, 'Repair', {
        branches: ['feature'],
        prefix: 'scoped',
        name: 'SCOPED_',
      });
      gitIn(scoped.folder, 'switch', '-q', 'feature');
      commit(scoped.folder, 'repair', 'repair.txt');
      gitIn(scoped.folder, 'switch', '-q', scoped.branch);
      o.label('MOVED_FEATURE', fixture('move-branch.sh', f.PROJECT, 'feature').MOVED);
      const two = await turnEnd(h, scoped);
      o.set('scoped.project.ref.feature', refAt(f.PROJECT, 'refs/heads/feature'));
      o.set('scoped.record.state', two.state);
      o.set('scoped.record.error', two.error);
    }),

  C11: (t) =>
    runCase(t, 'C11', async (o) => {
      const f = o.fx('local-project.sh', join(dir, 'fx'));
      const h = open(f.PROJECT);
      const { entry } = await grantStep(o, h, 'Two turns');
      o.label('C1', commit(entry.folder, 'turn one', 't1.txt'));
      await turnEnd(h, entry);
      o.set('end1.project.ref.wish', refAt(f.PROJECT, `refs/heads/${entry.branch}`));
      o.label('C2', commit(entry.folder, 'turn two', 't2.txt'));
      const ended = await turnEnd(h, entry);
      o.set('end2.project.ref.wish', refAt(f.PROJECT, `refs/heads/${entry.branch}`));
      o.set('end2.record.state', ended.state);
      o.set('end2.evidence.headSha', ended.evidence?.headSha);
    }),

  async C12(t) {
    setEnv({ GIT_SSH_COMMAND: undefined, GIT_SSH: undefined, GIT_SSH_VARIANT: undefined });
    await t.test('ok: the store fetch gets exactly the allowlisted config', (st) =>
      runCase(st, 'C12.ok', async (o) => {
        const root = variantRoot('ok');
        const f = o.fx('ssh-project.sh', join(root, 'fx'));
        const [helper1, helper2] = f.HELPERS.split(',');
        o.label('HELPER1', helper1);
        o.label('HELPER2', helper2);
        const other = f.OTHER.split(',');
        const sentinels = [...f.CARRIED.split(','), ...other];
        const h = open(f.PROJECT, undefined, undefined, root);
        const { entry } = await grantStep(o, h, 'Allowlist');
        const logs = readdirSync(f.SSH_LOG)
          .filter((name) => name.startsWith('env.'))
          .map((name) => readFileSync(join(f.SSH_LOG, name), 'utf8'));
        o.set('ssh.served', logs.length > 0);
        const configs = logs.map((log) => {
          const env = Object.fromEntries(
            log
              .split('\n')
              .filter((line) => line.startsWith('GIT_CONFIG_'))
              .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
          );
          return Object.keys(env)
            .filter((key) => key.startsWith('GIT_CONFIG_KEY_'))
            .map((key) => Number(key.slice('GIT_CONFIG_KEY_'.length)))
            .sort((x, y) => x - y)
            .map((i) => [env[`GIT_CONFIG_KEY_${i}`].toLowerCase(), env[`GIT_CONFIG_VALUE_${i}`]]);
        });
        const keyLists = new Set(configs.map((pairs) => pairs.map(([key]) => key).sort().join(' ')));
        o.set('ssh.env.keys', [...keyLists].join(' | '));
        const first = configs[0] ?? [];
        for (const key of [
          'remote.genie-base.url',
          'credential.helper',
          'credential.usehttppath',
          'credential.username',
          'core.sshcommand',
        ])
          o.set(`ssh.env.${key}`, first.filter(([k]) => k === key).map(([, value]) => value));
        o.raw('ssh.env.sentinels-other', sentinelKinds(other, ...logs));
        o.raw('sentinels.copy', sentinelKinds(sentinels, textUnder(entry.folder)));
        o.raw('sentinels.store-config', sentinelKinds(sentinels, textOf(join(storeOf(entry.folder), 'config'))));
        o.raw('sentinels.genie-json', sentinelKinds(sentinels, textOf(historyFile(h))));
      }),
    );
    await t.test('fail: a transport failure answers only the fixed sentence', (st) =>
      runCase(st, 'C12.fail', async (o) => {
        const root = variantRoot('fail');
        const f = o.fx('ssh-project.sh', join(root, 'fx'));
        const sentinels = [f.STDERR_SENTINEL, ...f.CARRIED.split(','), ...f.OTHER.split(',')];
        writeFileSync(f.SSH_MODE, 'fail\n');
        const h = open(f.PROJECT, undefined, undefined, root);
        const result = await grantWish(h, 'Transport');
        o.set('transport.emitted', emitted(f));
        o.set('grant.granted', result.granted);
        o.set('tasks', h.team.record.tasks.length);
        o.raw('answer.sentence', sentenceOf(o, result.answer));
        o.raw('sentinels.answer', sentinelKinds(sentinels, result.answer));
        o.raw('sentinels.genie-json', sentinelKinds(sentinels, textOf(historyFile(h))));
        await errorSurfaces(o, h, result.answer);
      }),
    );
  },

  async C13(t) {
    await t.test('i: a given branch missing a blob in the project', (st) =>
      runCase(st, 'C13.i', async (o) => {
        const root = variantRoot('i');
        const f = o.fx('given-missing.sh', join(root, 'fx'));
        const h = open(f.PROJECT, undefined, undefined, root);
        const before = projectState(f.PROJECT);
        const result = await grantWish(h, 'Given', [f.GIVEN]);
        o.set('grant.granted', result.granted);
        o.set('tasks', h.team.record.tasks.length);
        o.set('grant.project', wholeProject(before, projectState(f.PROJECT)));
        o.set('answer', result.answer);
        o.raw('answer.sentence', sentenceOf(o, result.answer));
        o.set('answer.raw-git', RAW_GIT.test(result.answer));
      }),
    );
    await t.test('ii: a store object deleted while the upstream is complete', (st) =>
      runCase(st, 'C13.ii', async (o) => {
        const root = variantRoot('ii');
        const f = o.fx('remote-project.sh', join(root, 'fx'));
        const h = open(f.PROJECT, undefined, undefined, root);
        const { entry } = await grantStep(o, h, 'First', { prefix: 'first' });
        const oid = gitIn(f.SEED, 'rev-parse', `${f.BASE}:keep.txt`);
        o.label('OID', oid);
        fixture('drop-object.sh', storeOf(entry.folder), oid);
        o.fx('advance.sh', join(root, 'fx'));
        const before = projectState(f.PROJECT);
        const result = await grantWish(h, 'Second');
        o.set('grant.granted', result.granted);
        o.set('tasks', h.team.record.tasks.length);
        o.set('second.record', h.rt.genieWishes().find((wish) => wish.title === 'Second')?.slug);
        o.set('grant.project', wholeProject(before, projectState(f.PROJECT)));
        o.raw('answer.sentence', sentenceOf(o, result.answer));
        o.set('answer', result.answer);
      }),
    );
    await t.test('iii: an object deleted in the upstream', (st) =>
      runCase(st, 'C13.iii', async (o) => {
        const root = variantRoot('iii');
        const f = o.fx('upstream-missing.sh', join(root, 'fx'));
        const h = open(f.PROJECT, undefined, undefined, root);
        const before = projectState(f.PROJECT);
        const result = await grantWish(h, 'Upstream hole');
        o.set('grant.granted', result.granted);
        o.set('tasks', h.team.record.tasks.length);
        o.set('grant.project', wholeProject(before, projectState(f.PROJECT)));
        o.set('answer', result.answer);
        o.raw('answer.sentence', sentenceOf(o, result.answer));
        o.set('answer.raw-git', RAW_GIT.test(result.answer));
      }),
    );
  },

  async C14(t) {
    for (const [variant, builder] of [
      ['shallow', 'local-shallow.sh'],
      ['partial', 'local-partial.sh'],
    ]) {
      await t.test(variant, (st) =>
        runCase(st, `C14.${variant}`, async (o) => {
          const root = variantRoot(variant);
          const f = o.fx(builder, join(root, 'fx'));
          const shallowBefore = digest(shallowFile(f.PROJECT));
          const h = open(f.PROJECT, undefined, undefined, root);
          const result = await grantWish(h, `Local ${variant}`);
          o.raw('answer.sentence', sentenceOf(o, result.answer));
          o.set('answer', result.answer);
          o.set('tasks', h.team.record.tasks.length);
          const copies = join(process.env.GENIE_WISHES_DIR, basename(f.PROJECT));
          o.set('copy-folders', existsSync(copies) ? readdirSync(copies) : []);
          o.set('project.shallow', same(shallowBefore, digest(shallowFile(f.PROJECT))));
        }),
      );
    }
  },

  async C15(t) {
    // Two hosts in the same process: two plugin instances sharing one team home and project,
    // each with its own grant queue. The interleaving goes through the injectable git runner.
    const variant = (name) => {
      const root = variantRoot(name);
      const f = fixture('remote-project.sh', join(root, 'fx'));
      const two = [open(f.PROJECT, undefined, undefined, root), open(f.PROJECT, undefined, undefined, root)];
      const folder = (slug) => join(process.env.GENIE_WISHES_DIR, basename(f.PROJECT), slug);
      return { root, f, two, folder };
    };
    // Holds the first git call of `h` that `match` accepts until released.
    const gate = (h, match) => {
      let release;
      const held = new Promise((resolve) => {
        release = resolve;
      });
      let reached;
      const arrived = new Promise((resolve) => {
        reached = resolve;
      });
      let used = false;
      h.seam.hook = async (call, next) => {
        if (!used && match(call)) {
          used = true;
          reached(true);
          await held;
        }
        return next();
      };
      restores.push(() => release());
      return { arrived, release };
    };
    const gated = async (o, held, first, second) => {
      const a = first();
      o.set('gate.reached', await Promise.race([held.arrived, a.then(() => false)]));
      try {
        const b = await second();
        held.release();
        return [await a, b];
      } finally {
        held.release();
      }
    };

    await t.test('a: a grant lands between another grant’s store fetch and copy fetch', (st) =>
      runCase(st, 'C15.a', async (o) => {
        const v = variant('race-a');
        for (const [key, value] of Object.entries(v.f)) o.label(key, value);
        const held = gate(v.two[0], (call) => call.step === 'copy-fetch');
        const [a, b] = await gated(
          o,
          held,
          () => grantWish(v.two[0], 'alpha'),
          async () => {
            o.label('TIP', fixture('advance.sh', join(v.root, 'fx')).TIP);
            return grantWish(v.two[1], 'beta');
          },
        );
        o.set('alpha.granted', a.granted);
        o.set('beta.granted', b.granted);
        o.set('alpha.origin/dev', refAt(v.folder('alpha'), 'refs/remotes/origin/dev'));
        o.set('alpha.wish', refAt(v.folder('alpha'), 'refs/heads/wish/alpha'));
        o.set('beta.origin/dev', refAt(v.folder('beta'), 'refs/remotes/origin/dev'));
        o.set('beta.wish', refAt(v.folder('beta'), 'refs/heads/wish/beta'));
      }),
    );

    await t.test('b: both grants create the absent store; the rename loser adopts the winner', (st) =>
      runCase(st, 'C15.b', async (o) => {
        const v = variant('race-b');
        for (const [key, value] of Object.entries(v.f)) o.label(key, value);
        // Held in its temp directory, after init: the other grant makes and fills the store.
        const held = gate(v.two[0], (call) => call.step === 'store-config');
        const [a, b] = await gated(
          o,
          held,
          () => grantWish(v.two[0], 'alpha'),
          () => grantWish(v.two[1], 'beta'),
        );
        o.set('alpha.granted', a.granted);
        o.set('beta.granted', b.granted);
        const lender = (slug) =>
          existsSync(join(v.folder(slug), '.git', 'objects', 'info', 'alternates')) ? storeOf(v.folder(slug)) : null;
        o.set('stores.same', lender('alpha') !== null && lender('alpha') === lender('beta'));
        o.set('alpha.wish', refAt(v.folder('alpha'), 'refs/heads/wish/alpha'));
        o.set('beta.wish', refAt(v.folder('beta'), 'refs/heads/wish/beta'));
      }),
    );

    await t.test('c: two hosts in the same process grant 8 valid requests', (st) =>
      runCase(st, 'C15.c', async (o) => {
        const v = variant('race-c');
        const results = await Promise.all(Array.from({ length: 8 }, (_, i) => grantWish(v.two[i % 2], `many ${i}`)));
        st.diagnostic(`C15 c answers: ${results.map((r) => r.answer.slice(0, 120)).join(' | ')}`);
        const granted = results.map((r, i) => ({ ...r, h: v.two[i % 2] })).filter((r) => r.granted);
        o.set('granted', granted.length);
        const projectDir = join(process.env.GENIE_WISHES_DIR, basename(v.f.PROJECT));
        const folders = existsSync(projectDir) ? readdirSync(projectDir) : [];
        o.set('copies', folders.length);
        let matching = 0;
        let store;
        const pins = [];
        for (const { slug, h } of granted) {
          const record = h.rt.genieWishes().find((wish) => wish.slug === slug);
          if (!record) continue;
          store ??= storeOf(record.folder);
          if (typeof record.pin === 'string') pins.push(record.pin);
          const pinned = typeof record.pin === 'string' ? refAt(storeOf(record.folder), record.pin) : null;
          const origin = refAt(record.folder, 'refs/remotes/origin/dev');
          if (pinned !== null && pinned === record.baseSha && origin === pinned) matching++;
        }
        o.set('pins.match', matching);
        const refs = store ? refsOf(store) : [];
        const pinRefs = refs.filter((ref) => PIN.test(ref));
        o.set('store.pins', pinRefs.length);
        o.set('store.other-refs', refs.filter((ref) => !PIN.test(ref)));
        // One-to-one: the eight records' pins are exactly the eight pin refs of the store.
        const recorded = new Set(pins);
        o.set(
          'pins.one-to-one',
          pins.length === 8 &&
            recorded.size === 8 &&
            pinRefs.length === 8 &&
            pinRefs.every((ref) => recorded.has(ref)) &&
            [...recorded].every((pin) => pinRefs.includes(pin)),
        );
      }),
    );

    await t.test('d: an induced copy-fetch failure leaves no pin', (st) =>
      runCase(st, 'C15.d', async (o) => {
        const v = variant('race-d');
        const h = v.two[0];
        const { entry } = await grantStep(o, h, 'first', { prefix: 'first' });
        let induced = false;
        h.seam.hook = (call, next) => {
          if (call.step !== 'copy-fetch' || !String(call.cwd).endsWith('/failing')) return next();
          induced = true;
          return { ok: false, code: 1, stdout: '', stderr: '' };
        };
        const failing = await grantWish(h, 'failing');
        o.set('induced.failed', induced);
        o.set('failing.granted', failing.granted);
        o.set('failing.record', h.rt.genieWishes().find((wish) => wish.title === 'failing')?.slug);
        const projectDir = join(process.env.GENIE_WISHES_DIR, basename(v.f.PROJECT));
        o.set('copies', existsSync(projectDir) ? readdirSync(projectDir).length : 0);
        const store = storeOf(entry.folder);
        o.set('store.refs', refsOf(store));
        const record = h.rt.genieWishes().find((wish) => wish.slug === entry.slug);
        const pinned = typeof record?.pin === 'string' ? refAt(store, record.pin) : null;
        o.set('pins.match', pinned !== null && pinned === record.baseSha ? 1 : 0);
      }),
    );
  },

  C16: (t) =>
    runCase(t, 'C16', async (o) => {
      const f = o.fx('local-project.sh', join(dir, 'fx'));
      let h = open(f.PROJECT);
      const { entry } = await grantStep(o, h, 'Unreturned');
      const head = commit(entry.folder, 'wish work', 'work.txt');
      o.label('HEAD', head);
      fixture('move-branch.sh', f.PROJECT, entry.branch);
      gitIn(f.PROJECT, 'fetch', '-q', entry.folder, `refs/heads/${entry.branch}:refs/heads/elsewhere`);
      const ended = await turnEnd(h, entry);
      const store = storeOf(entry.folder);
      o.set('record.state-after-turn', ended.state);
      if (ended.state !== 'copy-only') {
        // The reaper rule is tested alone: the record says copy-only, as classify will write it.
        h.dispose();
        await h.rt.genieReconciled;
        rewriteRecord(h, entry.slug, (wish) => {
          wish.state = 'copy-only';
          wish.error = `${entry.branch}: the project's ${entry.branch} moved`;
        });
        h = open(f.PROJECT);
      }
      age(entry.folder);
      await sweep(h);
      o.set('first-sweep.copy', presence(entry.folder));
      o.set('first-sweep.reasons', keptReasons(h, entry.folder));
      // Right after the first sweep, while the copy still depends on it.
      const pin = recordOf(h, entry.slug)?.pin;
      o.set('first-sweep.pin', pinAt(store, pin));
      if (existsSync(entry.folder)) {
        gitIn(f.PROJECT, 'update-ref', `refs/heads/${entry.branch}`, head);
        age(entry.folder);
        await sweep(h);
      }
      o.set('second-sweep.copy', presence(entry.folder));
      o.set('second-sweep.pin', pinAt(store, pin));
    }),

  C17: (t) =>
    runCase(t, 'C17', async (o) => {
      const home = join(dir, 'home');
      const f = o.fx('legacy-store.sh', join(dir, 'fx'), home, process.env.GENIE_WISHES_DIR, 'legacy');
      gitIn(f.COPY, 'switch', '-q', '-c', 'extra');
      commit(f.COPY, 'unreturned', 'extra.txt');
      gitIn(f.COPY, 'switch', '-q', f.BRANCH);
      writeFileSync(
        join(home, 'genie.json'),
        JSON.stringify({ genieCreated: true, wishes: [legacyRecord(f, 'no-change')] }),
      );
      const legacyRefs = gitIn(f.LEGACY_STORE, 'for-each-ref');
      const h = open(f.PROJECT);
      age(f.COPY);
      await sweep(h);
      o.set('first-sweep.copy', presence(f.COPY));
      o.set('first-sweep.reasons', keptReasons(h, f.COPY));
      gitIn(f.PROJECT, 'fetch', '-q', f.COPY, 'refs/heads/extra:refs/heads/extra');
      age(f.COPY);
      await sweep(h);
      o.set('second-sweep.copy', presence(f.COPY));
      o.set('legacy.store', presence(f.LEGACY_STORE));
      const refsNow = existsSync(f.LEGACY_STORE) ? gitIn(f.LEGACY_STORE, 'for-each-ref') : 'absent';
      o.set('legacy.store.refs', same(legacyRefs, refsNow));
    }),

  C18: (t) =>
    runCase(t, 'C18', async (o) => {
      const f = o.fx('local-project.sh', join(dir, 'fx'));
      const h = open(f.PROJECT);
      // An end lacking one of the host's identity fields is not classified, runs no git and
      // warns: each field is tested alone (seq missing; data.turn missing).
      const bare = [];
      for (const [prefix, extra, data] of [
        ['noseq', {}, { turn: 1, reason: { kind: 'completed' } }],
        ['noturn', { seq: 1 }, { reason: { kind: 'completed' } }],
      ]) {
        const { entry } = await grantStep(o, h, `Unnumbered ${prefix}`, { prefix, name: `${prefix.toUpperCase()}_` });
        bare.push(entry);
        commit(entry.folder, `${prefix} work`, `${prefix}.txt`);
        await quiesce(h);
        const calls = h.seam.calls.length;
        const warned = h.warnings.length;
        h.emit(entry.sessionId, { type: 'turn/end', ...extra, time: Date.now(), data });
        await quiesce(h);
        o.set(`${prefix}.state`, recordOf(h, entry.slug)?.state);
        o.set(`${prefix}.git-calls`, h.seam.calls.length - calls);
        o.set(`${prefix}.warned`, h.warnings.length > warned);
      }
      // Turn ends 1, 2, then 2 and 1 again with their original identity (data.turn, seq).
      const { entry } = await grantStep(o, h, 'Ordering');
      o.label('C1', commit(entry.folder, 'one', 'o1.txt'));
      const end1 = h.turnEnd(entry.sessionId);
      await quiesce(h);
      o.label('C2', commit(entry.folder, 'two', 'o2.txt'));
      const beforeEnd2 = h.seam.calls.length;
      const end2 = h.turnEnd(entry.sessionId);
      await quiesce(h);
      // The runner is the one the plugin uses: end 2 ran git through it.
      o.set('end2.git-calls-seen', h.seam.calls.length > beforeEnd2);
      const afterEnd2 = recordOf(h, entry.slug);
      o.set('end2.checkpoint', checkpointOf(afterEnd2));
      o.set('end2.project.ref.wish', refAt(f.PROJECT, `refs/heads/${entry.branch}`));
      const beforeReplay = h.seam.calls.length;
      h.emit(entry.sessionId, end2);
      h.emit(entry.sessionId, end1);
      await quiesce(h);
      o.set('replay.git-calls', h.seam.calls.length - beforeReplay);
      const afterReplay = recordOf(h, entry.slug);
      o.set('replay.checkpoint', checkpointOf(afterReplay));
      o.set('replay.evidence', same(JSON.stringify(afterEnd2.evidence), JSON.stringify(afterReplay.evidence)));
      // Restart from genie.json: the startup pass with the task done, then the same ends again.
      h.dispose();
      await h.rt.genieReconciled;
      const working = Object.fromEntries(bare.map((wish) => [wish.sessionId, { status: 'working' }]));
      const restarted = open(f.PROJECT, {
        tasks: { ...working, [entry.sessionId]: { status: 'done' } },
        resumesDone: Promise.resolve({}),
      });
      await restarted.rt.genieReconciled;
      restarted.emit(entry.sessionId, end2);
      restarted.emit(entry.sessionId, end1);
      await quiesce(restarted);
      o.set('restart.git-calls', restarted.seam.calls.length);
      const final = recordOf(restarted, entry.slug);
      o.set('restart.checkpoint', checkpointOf(final));
      o.set('restart.evidence', same(JSON.stringify(afterEnd2.evidence), JSON.stringify(final.evidence)));
      o.set('final.project.ref.wish', refAt(f.PROJECT, `refs/heads/${entry.branch}`));
      o.set('final.record.state', final.state);
      o.set('final.evidence.headSha', final.evidence?.headSha);
      o.set('final.evidence.ahead', final.evidence?.ahead);
      o.set('final.record.error', final.error);
    }),

  async C19(t) {
    await t.test('a: after C7, list_wishes and the view carry copy-only and the error', (st) =>
      runCase(st, 'C19.a', async (o) => {
        const root = variantRoot('a');
        const f = o.fx('local-foreign.sh', join(root, 'fx'));
        const s = fixture('sentinels.sh', f.PROJECT, join(root, 'fx'));
        const sentinels = [...s.CARRIED.split(','), ...s.OTHER.split(',')];
        const h = open(f.PROJECT, undefined, undefined, root);
        const { entry } = await grantStep(o, h, 'Outcome');
        o.fx('agent-merge-foreign.sh', entry.folder, f.FOREIGN_URL);
        const ended = await turnEnd(h, entry);
        o.set('record.state', ended.state);
        const listed = await listWishes(h);
        o.set('list.registered', listed !== undefined);
        const item = Array.isArray(listed?.list) ? listed.list.find((wish) => wish.slug === entry.slug) : undefined;
        if (item) {
          const fields = ['slug', 'title', 'branch', 'state', 'words', 'error', 'copy', 'sessionId', 'endedAt'];
          o.set('list.state', item.state);
          o.set('list.words', item.words);
          o.set('list.error-is-record', typeof item.error === 'string' && item.error === ended.error);
          o.set('list.copy', item.copy);
          o.set('list.sessionId', item.sessionId);
          o.set('list.extra-fields', Object.keys(item).filter((key) => !fields.includes(key)));
          o.raw('list.error.sentence', sentenceOf(o, item.error));
        }
        const view = viewOf(h);
        const row = view?.wishes?.find((wish) => wish.slug === entry.slug);
        o.set('view.error-present', typeof row?.error === 'string' && row.error !== '');
        o.set('view.error-is-record', typeof row?.error === 'string' && row.error === ended.error);
        o.raw('sentinels.list', sentinelKinds(sentinels, listed?.text ?? ''));
        o.raw('sentinels.view', sentinelKinds(sentinels, JSON.stringify(view ?? {})));
        o.raw('sentinels.warnings', sentinelKinds(sentinels, h.warnings.join('\n')));
        await errorSurfaces(o, h);
      }),
    );
    await t.test('b: after C12’s failure run, only the fixed sentence anywhere', (st) =>
      runCase(st, 'C19.b', async (o) => {
        setEnv({ GIT_SSH_COMMAND: undefined, GIT_SSH: undefined, GIT_SSH_VARIANT: undefined });
        const root = variantRoot('b');
        const f = o.fx('ssh-project.sh', join(root, 'fx'));
        const sentinels = [f.STDERR_SENTINEL, ...f.CARRIED.split(','), ...f.OTHER.split(',')];
        writeFileSync(f.SSH_MODE, 'fail\n');
        const h = open(f.PROJECT, undefined, undefined, root);
        const result = await grantWish(h, 'Transport');
        o.set('transport.emitted', emitted(f));
        o.set('grant.granted', result.granted);
        o.raw('answer.sentence', sentenceOf(o, result.answer));
        const listed = await listWishes(h);
        o.set('list.registered', listed !== undefined);
        o.raw('sentinels.answer', sentinelKinds(sentinels, result.answer));
        o.raw('sentinels.genie-json', sentinelKinds(sentinels, textOf(historyFile(h))));
        o.raw('sentinels.warnings', sentinelKinds(sentinels, h.warnings.join('\n')));
        o.raw('sentinels.view', sentinelKinds(sentinels, JSON.stringify(viewOf(h) ?? {})));
        o.raw('sentinels.list', sentinelKinds(sentinels, listed?.text ?? ''));
        await errorSurfaces(o, h, result.answer);
      }),
    );
  },

  async C20(t) {
    await t.test('two hosts in one process', (st) =>
      runCase(st, 'C20', async (o) => {
        const f = o.fx('local-project.sh', join(dir, 'fx'));
        const a = open(f.PROJECT);
        const b = open(f.PROJECT);
        // Distinct session ids, as two real hosts give.
        const start = b.team.startTask;
        b.team.startTask = async (task) => `b-${await start(task)}`;
        a.rt.genieWishes();
        b.rt.genieWishes();
        const { entry: alpha } = await grantStep(o, a, 'Alpha', { prefix: 'A', name: 'A_' });
        const { entry: beta } = await grantStep(o, b, 'Beta', { prefix: 'B', name: 'B_' });
        o.label('A_HEAD', commit(alpha.folder, 'alpha work', 'alpha.txt'));
        commit(beta.folder, 'beta work', 'beta.txt');
        fixture('move-branch.sh', f.PROJECT, beta.branch);
        a.turnEnd(alpha.sessionId);
        await quiesce(a);
        b.turnEnd(beta.sessionId);
        await quiesce(b);
        const disk = savedWishes(a.team);
        const onDisk = (slug) => disk.find((wish) => wish.slug === slug);
        o.set('records.on-disk', [alpha.slug, beta.slug].filter(onDisk).length);
        o.set('A.state', onDisk(alpha.slug)?.state);
        o.set('A.project.ref.wish', refAt(f.PROJECT, `refs/heads/${alpha.branch}`));
        o.set('B.state', onDisk(beta.slug)?.state);
        o.set('B.error-present', typeof onDisk(beta.slug)?.error === 'string');
      }),
    );
    await t.test('a: two processes save many times at once; no update is lost', (st) =>
      runCase(st, 'C20.a', async (o) => {
        const root = variantRoot('a');
        const f = o.fx('local-project.sh', join(root, 'fx'));
        const x = child('host', root, f.PROJECT, 'x');
        const y = child('host', root, f.PROJECT, 'y');
        let codes;
        let gx;
        let gy;
        try {
          [gx, gy] = await Promise.all([x.ask({ op: 'grant', title: 'Ex' }), y.ask({ op: 'grant', title: 'Why' })]);
          o.set('X.granted', typeof gx?.sessionId === 'string');
          o.set('Y.granted', typeof gy?.sessionId === 'string');
          if (!gx?.sessionId || !gy?.sessionId) o.stop(`a child did not grant: ${gx?.answer} | ${gy?.answer}`);
          const ends = (h, session, turns) => h.ask({ op: 'ends', session, turns });
          // Turn 1: each ends its own wish, so each holds both records.
          await Promise.all([ends(x, gx.sessionId, [1]), ends(y, gy.sessionId, [1])]);
          // Turn 2: each ends the other's wish once.
          await Promise.all([ends(x, gy.sessionId, [2]), ends(y, gx.sessionId, [2])]);
          // Turns 3..C20_TURNS: each its own, both at once.
          const turns = Array.from({ length: C20_TURNS - 2 }, (_, i) => i + 3);
          await Promise.all([ends(x, gx.sessionId, turns), ends(y, gy.sessionId, turns)]);
        } finally {
          codes = await Promise.all([x.end(), y.end()]);
        }
        o.set('children.exit', codes);
        const history = join(root, 'home', 'genie.json');
        const parsed = parsedJson(history);
        o.set('file.parses', parsed !== undefined);
        const record = (slug) => parsed?.wishes?.find((wish) => wish.slug === slug);
        o.set('records.on-disk', [gx.slug, gy.slug].filter(record).length);
        o.set('X.turn', record(gx.slug)?.ended?.turn);
        o.set('Y.turn', record(gy.slug)?.ended?.turn);
        o.set('X.state', record(gx.slug)?.state);
        o.set('Y.state', record(gy.slug)?.state);
        o.set('lock.after', presence(`${history}.lock`));
      }),
    );
    await t.test('b: a slow live writer past any age keeps its lock; the other waits and refuses', (st) =>
      runCase(st, 'C20.b', async (o) => {
        const root = variantRoot('b');
        const f = o.fx('local-project.sh', join(root, 'fx'));
        const h = open(f.PROJECT, undefined, { config: { lockWaitMs: 300 } }, root);
        const { entry } = await grantStep(o, h, 'Slow');
        const history = historyFile(h);
        const lock = `${history}.lock`;
        const holder = child('hold', lock, '4000', history);
        o.set('holder.held', (await holder.next()) === 'held');
        const held = textOf(lock);
        // Older than any stale limit: only the holder's death may free it.
        const past = new Date(Date.now() - 120_000);
        utimesSync(lock, past, past);
        await turnEnd(h, entry);
        o.set('lock.kept', textOf(lock) === held);
        o.set('other.record.state', recordOf(h, entry.slug)?.state);
        o.raw('other.refusal', warningSentences(o, h));
        o.set('holder.exit', await holder.exited);
        const after = parsedJson(history);
        o.set('file.parses', after !== undefined);
        o.set('holder.write', after?.holder !== undefined && after.holder === JSON.parse(held).token);
        o.set('lock.after', presence(lock));
      }),
    );
    await t.test('c: a dead writer’s lock on this host is taken over; another host’s or an older Genie’s is not', (st) =>
      runCase(st, 'C20.c', async (o) => {
        const root = variantRoot('c');
        const f = o.fx('local-project.sh', join(root, 'fx'));
        const h = open(f.PROJECT, undefined, { config: { lockWaitMs: 300 } }, root);
        const { entry } = await grantStep(o, h, 'Crash');
        const history = historyFile(h);
        const lock = `${history}.lock`;
        // i: a writer on this host that crashed holding the lock (its process has exited).
        const dead = execFileSync(process.execPath, ['--import', RESOLVE, CHILD, 'lockinfo'], { encoding: 'utf8' }).trim();
        const { pid } = JSON.parse(dead);
        o.set('dead.pid-alive', alive(pid));
        writeFileSync(lock, dead);
        commit(entry.folder, 'one', 'one.txt');
        const one = await turnEnd(h, entry);
        o.set('dead.record.state', one?.state);
        o.set('dead.record.checkpoint', checkpointOf(one));
        o.set('dead.lock.after', presence(lock));
        o.set('dead.file.parses', parsedJson(history) !== undefined);
        o.raw('dead.refusal', warningSentences(o, h));
        // ii: another host's lock, older than any age rule, naming a pid that is dead here.
        const foreign = JSON.stringify({
          ...JSON.parse(dead),
          host: { boot: '00000000-0000-0000-0000-000000000000', name: 'elsewhere' },
          token: 'foreign',
        });
        writeFileSync(lock, foreign);
        const past = new Date(Date.now() - 120_000);
        utimesSync(lock, past, past);
        const before = digest(history);
        commit(entry.folder, 'two', 'two.txt');
        h.warnings.length = 0;
        await turnEnd(h, entry);
        o.set('foreign.lock.kept', textOf(lock) === foreign);
        o.set('foreign.history', same(before, digest(history)));
        o.raw('foreign.refusal', warningSentences(o, h));
        // iii: an older Genie's lock ("<pid> <uuid>", no host named), its pid dead here.
        const old = `${pid} ${randomUUID()}\n`;
        writeFileSync(lock, old);
        commit(entry.folder, 'three', 'three.txt');
        h.warnings.length = 0;
        await turnEnd(h, entry);
        o.set('old.lock.kept', textOf(lock) === old);
        o.set('old.history', same(before, digest(history)));
        o.raw('old.refusal', warningSentences(o, h));
        // iv: this host's lock naming a live pid with another start time: the pid was reused.
        writeFileSync(lock, JSON.stringify({ ...JSON.parse(dead), pid: process.pid, start: '1', token: 'reused' }));
        commit(entry.folder, 'four', 'four.txt');
        h.warnings.length = 0;
        const four = await turnEnd(h, entry);
        o.set('reused.record.checkpoint', checkpointOf(four));
        o.set('reused.lock.after', presence(lock));
        o.raw('reused.refusal', warningSentences(o, h));
        rmSync(lock, { force: true });
      }),
    );
    await t.test('d: A writes, B changes the record, A writes again: B’s change survives', (st) =>
      runCase(st, 'C20.d', async (o) => {
        const root = variantRoot('d');
        const f = o.fx('local-project.sh', join(root, 'fx'));
        const a = open(f.PROJECT, undefined, undefined, root);
        const b = open(f.PROJECT, undefined, undefined, root);
        const start = b.team.startTask;
        b.team.startTask = async (task) => `b-${await start(task)}`;
        a.rt.genieWishes();
        b.rt.genieWishes();
        const { entry: shared } = await grantStep(o, a, 'Shared', { prefix: 'R', name: 'R_' });
        // B's own grant reads the file again, so B holds A's record too.
        await grantStep(o, b, 'Other', { prefix: 'S', name: 'S_' });
        await turnEnd(b, shared);
        o.set('after-B.state', recordOf(a, shared.slug)?.state);
        o.set('after-B.checkpoint', checkpointOf(recordOf(a, shared.slug)));
        // A saves again for something unrelated.
        await grantStep(o, a, 'Unrelated', { prefix: 'T', name: 'T_' });
        o.set('after-A.state', recordOf(a, shared.slug)?.state);
        o.set('after-A.checkpoint', checkpointOf(recordOf(a, shared.slug)));
        o.set('records.on-disk', savedWishes(a.team).length);
      }),
    );
    await t.test('e: a takeover a dead taker left is never recovered: the writer refuses and removes nothing', (st) =>
      runCase(st, 'C20.e', async (o) => {
        const root = variantRoot('e');
        const f = o.fx('local-project.sh', join(root, 'fx'));
        const h = open(f.PROJECT, undefined, { config: { lockWaitMs: 300 } }, root);
        const { entry } = await grantStep(o, h, 'Orphan');
        const history = historyFile(h);
        const lock = `${history}.lock`;
        const takeover = `${lock}.takeover`;
        // Two writers on this host crashed: one holding the lock, one while taking it over.
        const holder = execFileSync(process.execPath, ['--import', RESOLVE, CHILD, 'lockinfo'], { encoding: 'utf8' }).trim();
        const taker = execFileSync(process.execPath, ['--import', RESOLVE, CHILD, 'lockinfo'], { encoding: 'utf8' }).trim();
        o.set('pids-alive', [alive(JSON.parse(holder).pid), alive(JSON.parse(taker).pid)]);
        writeFileSync(lock, holder);
        writeFileSync(takeover, taker);
        const lockFiles = () => readdirSync(h.team.home).filter((name) => name.startsWith('genie.json.lock'));
        const before = { lock: digest(lock), takeover: digest(takeover), history: digest(history), files: lockFiles() };
        commit(entry.folder, 'one', 'one.txt');
        const after = await turnEnd(h, entry);
        o.set('lock.bytes', same(before.lock, digest(lock)));
        o.set('takeover.bytes', same(before.takeover, digest(takeover)));
        o.set('history', same(before.history, digest(history)));
        o.set('lock-files', same(before.files.join(' '), lockFiles().join(' ')));
        o.set('record.state', after?.state);
        o.raw('refusal', warningSentences(o, h));
        rmSync(lock, { force: true });
        rmSync(takeover, { force: true });
      }),
    );
    await t.test('f: a lock from another PID namespace, with this boot id and host name, is never taken', (st) =>
      runCase(st, 'C20.f', async (o) => {
        const root = variantRoot('f');
        const f = o.fx('local-project.sh', join(root, 'fx'));
        const h = open(f.PROJECT, undefined, { config: { lockWaitMs: 300 } }, root);
        const { entry } = await grantStep(o, h, 'Namespace');
        const history = historyFile(h);
        const lock = `${history}.lock`;
        const dead = JSON.parse(
          execFileSync(process.execPath, ['--import', RESOLVE, CHILD, 'lockinfo'], { encoding: 'utf8' }).trim(),
        );
        // A container with this host's boot id and name: its pid numbers are not this host's.
        const other = JSON.stringify({ ...dead, host: { ...dead.host, pidns: 'pid:[1]' }, token: 'other-namespace' });
        o.set('pid-alive-here', alive(dead.pid));
        writeFileSync(lock, other);
        const before = digest(history);
        commit(entry.folder, 'one', 'one.txt');
        await turnEnd(h, entry);
        o.set('lock.kept', textOf(lock) === other);
        o.set('history', same(before, digest(history)));
        o.raw('refusal', warningSentences(o, h));
        rmSync(lock, { force: true });
      }),
    );
    await t.test('g: a turn end whose save was refused is saved when the same end comes again', (st) =>
      runCase(st, 'C20.g', async (o) => {
        const root = variantRoot('g');
        const f = o.fx('local-project.sh', join(root, 'fx'));
        const h = open(f.PROJECT, undefined, { config: { lockWaitMs: 300 } }, root);
        const { entry } = await grantStep(o, h, 'Replay');
        commit(entry.folder, 'work', 'work.txt');
        o.label('HEAD', refAt(entry.folder, `refs/heads/${entry.branch}`));
        const history = historyFile(h);
        const lock = `${history}.lock`;
        // Another live process holds the lock past this host's wait.
        const holder = child('hold', lock, '2000', history);
        o.set('holder.held', (await holder.next()) === 'held');
        const end = h.turnEnd(entry.sessionId);
        await quiesce(h);
        o.raw('first.refusal', warningSentences(o, h));
        o.set('first.disk.state', recordOf(h, entry.slug)?.state);
        o.set('first.disk.checkpoint', checkpointOf(recordOf(h, entry.slug)));
        o.set('holder.exit', await holder.exited);
        o.set('lock.released', presence(lock));
        // The same end again, in the same process: no restart, no later grant.
        h.warnings.length = 0;
        const mark = h.seam.calls.length;
        h.emit(entry.sessionId, end);
        await quiesce(h);
        const disk = recordOf(h, entry.slug);
        o.set('replay.disk.state', disk?.state);
        o.set('replay.disk.checkpoint', checkpointOf(disk));
        o.set('replay.disk.checkpoint-is-the-end', disk?.ended?.turn === end.data.turn && disk?.ended?.seq === end.seq);
        o.set('replay.disk.evidence.head', disk?.evidence?.headSha);
        o.set('replay.disk.error', disk?.error);
        o.raw('replay.refusal', warningSentences(o, h));
        // The checkpoint stayed behind, so the replay classifies again: its git commands.
        const classified = h.seam.calls.slice(mark).filter((step) => /^(?:wish-|given-|back-|fetch-back)/.test(step));
        o.set('replay.classify-git-calls', classified.length);
      }),
    );
    await t.test('h: a v1 scoped wish (no starts) whose save was refused keeps its first “before” for the replay', (st) =>
      runCase(st, 'C20.h', async (o) => {
        const root = variantRoot('h');
        const f = o.fx('local-project.sh', join(root, 'fx'));
        const base = gitIn(f.PROJECT, 'rev-parse', 'HEAD');
        o.label('BASE', base);
        // A copy as a v1 grant made it: given branch feature, no starts, no state, no evidence.
        const folder = join(root, 'wishes', basename(f.PROJECT), 'old');
        mkdirSync(dirname(folder), { recursive: true });
        gitIn(root, 'clone', '-q', '--local', f.PROJECT, folder);
        gitIn(folder, 'switch', '-q', '-c', 'wish/old');
        gitIn(folder, 'branch', 'feature', 'origin/feature');
        gitIn(folder, 'switch', '-q', 'feature');
        commit(folder, 'feature work', 'feat.txt');
        gitIn(folder, 'switch', '-q', 'wish/old');
        const tip = refAt(folder, 'refs/heads/feature');
        o.label('TIP', tip);
        o.set('project.feature-before', refAt(f.PROJECT, 'refs/heads/feature'));
        const v1 = {
          slug: 'old',
          title: 'Old',
          branch: 'wish/old',
          branches: ['feature'],
          folder,
          repo: f.PROJECT,
          base,
          sessionId: 'session-old',
          botId: 'g',
          at: 1,
        };
        const home = join(root, 'home');
        mkdirSync(home, { recursive: true });
        writeFileSync(join(home, 'genie.json'), JSON.stringify({ genieCreated: true, wishes: [v1] }));
        const h = open(f.PROJECT, undefined, { config: { lockWaitMs: 300 } }, root);
        await h.rt.genieReady;
        const history = historyFile(h);
        const lock = `${history}.lock`;
        // Another live process holds the lock past this host's wait.
        const holder = child('hold', lock, '2000', history);
        o.set('holder.held', (await holder.next()) === 'held');
        const end = h.turnEnd(v1.sessionId);
        await quiesce(h);
        o.raw('first.refusal', warningSentences(o, h));
        // The first classification brought feature back before its save was refused.
        o.set('first.project.feature', refAt(f.PROJECT, 'refs/heads/feature'));
        o.set('first.disk.state', recordOf(h, 'old')?.state);
        o.set('holder.exit', await holder.exited);
        // The same end again, in the same process: no restart, no later grant.
        h.warnings.length = 0;
        h.emit(v1.sessionId, end);
        await quiesce(h);
        const disk = recordOf(h, 'old');
        const given = disk?.evidence?.given?.feature;
        o.set('replay.disk.state', disk?.state);
        o.set('replay.disk.checkpoint', checkpointOf(disk));
        o.set('replay.disk.given.feature.start', given?.start);
        o.set('replay.disk.given.feature.head', given?.head);
        o.set('replay.disk.given.feature.moved', given?.moved);
        o.set('replay.disk.given.feature.returned', given?.returned);
        o.set('replay.disk.error', disk?.error);
        o.set('replay.project.feature', refAt(f.PROJECT, 'refs/heads/feature'));
        o.raw('replay.refusal', warningSentences(o, h));
      }),
    );
    await t.test('i: a v1 scoped wish whose save was refused keeps its first “before” until a save writes, even for a later turn end', (st) =>
      runCase(st, 'C20.i', async (o) => {
        const root = variantRoot('i');
        const f = o.fx('local-project.sh', join(root, 'fx'));
        const base = gitIn(f.PROJECT, 'rev-parse', 'HEAD');
        o.label('BASE', base);
        // A copy as a v1 grant made it: given branch feature, no starts, no state, no evidence.
        const folder = join(root, 'wishes', basename(f.PROJECT), 'old');
        mkdirSync(dirname(folder), { recursive: true });
        gitIn(root, 'clone', '-q', '--local', f.PROJECT, folder);
        gitIn(folder, 'switch', '-q', '-c', 'wish/old');
        gitIn(folder, 'branch', 'feature', 'origin/feature');
        gitIn(folder, 'switch', '-q', 'feature');
        commit(folder, 'feature work', 'feat.txt');
        gitIn(folder, 'switch', '-q', 'wish/old');
        const tip = refAt(folder, 'refs/heads/feature');
        o.label('TIP', tip);
        o.set('project.feature-before', refAt(f.PROJECT, 'refs/heads/feature'));
        const v1 = {
          slug: 'old',
          title: 'Old',
          branch: 'wish/old',
          branches: ['feature'],
          folder,
          repo: f.PROJECT,
          base,
          sessionId: 'session-old',
          botId: 'g',
          at: 1,
        };
        const home = join(root, 'home');
        mkdirSync(home, { recursive: true });
        writeFileSync(join(home, 'genie.json'), JSON.stringify({ genieCreated: true, wishes: [v1] }));
        const h = open(f.PROJECT, undefined, { config: { lockWaitMs: 300 } }, root);
        await h.rt.genieReady;
        const history = historyFile(h);
        const lock = `${history}.lock`;
        // Another live process holds the lock past this host's wait.
        const holder = child('hold', lock, '2000', history);
        o.set('holder.held', (await holder.next()) === 'held');
        const end = h.turnEnd(v1.sessionId);
        await quiesce(h);
        o.raw('first.refusal', warningSentences(o, h));
        // The first classification brought feature back before its save was refused.
        o.set('first.project.feature', refAt(f.PROJECT, 'refs/heads/feature'));
        o.set('first.disk.state', recordOf(h, 'old')?.state);
        o.set('holder.exit', await holder.exited);
        // A later turn end (turn 2, seq 2), not the refused one, in the same process.
        h.warnings.length = 0;
        o.set('first.end', `turn=${end.data.turn} seq=${end.seq}`);
        h.turnEnd(v1.sessionId);
        await quiesce(h);
        const disk = recordOf(h, 'old');
        const given = disk?.evidence?.given?.feature;
        o.set('replay.disk.state', disk?.state);
        o.set('replay.disk.checkpoint', checkpointOf(disk));
        o.set('replay.disk.given.feature.start', given?.start);
        o.set('replay.disk.given.feature.head', given?.head);
        o.set('replay.disk.given.feature.moved', given?.moved);
        o.set('replay.disk.given.feature.returned', given?.returned);
        o.set('replay.disk.error', disk?.error);
        o.set('replay.project.feature', refAt(f.PROJECT, 'refs/heads/feature'));
        o.raw('replay.refusal', warningSentences(o, h));
      }),
    );
  },
};

// ---------------------------------------------------------------------------------------

const rows = readTable(join(CASES, 'cases.tsv'), ['id', 'name', 'engine', 'fixture', 'steps', 'expect']);

test('catalog: cases C1–C20, each run here; every expected row belongs to a case', () => {
  const ids = rows.map((row) => row.id);
  assert.deepEqual(
    ids,
    Array.from({ length: 20 }, (_, i) => `C${i + 1}`),
  );
  assert.deepEqual(Object.keys(CASE).sort(), [...ids].sort());
  for (const row of rows) assert.ok(['common', 'race', 'adapter'].includes(row.engine), row.id);
  for (const name of new Set(rows.flatMap((row) => row.fixture.match(/[\w-]+\.sh/g) ?? [])))
    assert.ok(existsSync(join(FIXTURES, name)), `${name} exists`);
  const expected = catalog();
  for (const row of expected) {
    assert.ok(ids.includes(row.id.split('.')[0]), `${row.id} is a case`);
    assert.ok(['=', '~', '!~'].includes(row.op), `${row.id} ${row.observation}: op ${row.op}`);
    if (row.observation === 'answer.sentence')
      assert.ok(SENTENCES.some((s) => s.id === row.value), `${row.value} is in sentences.tsv`);
  }
  for (const id of ids) assert.ok(expected.some((row) => row.id.split('.')[0] === id), `${id} has expectations`);
});

for (const row of rows) {
  test(`${row.id} ${row.name} [${row.engine}]`, (t) => CASE[row.id](t, row));
}

test('catalog self-check: one mutated expected value makes the runner fail', () => {
  const met = catalog().find(
    (row) => row.op === '=' && OBSERVED.get(row.id)?.seen.get(row.observation) === row.value,
  );
  assert.ok(met, 'at least one expectation was met in this run');
  const line = [met.id, met.observation, met.op, met.value].join('\t');
  const text = readFileSync(EXPECTED, 'utf8');
  assert.ok(text.includes(`\n${line}\n`), 'the row is one line of expected.tsv');
  const temp = mkdtempSync(join(process.env.TMPDIR || '/var/tmp', 'genie-dsh-catalog-'));
  try {
    const mutated = join(temp, 'expected.tsv');
    writeFileSync(mutated, text.replace(`\n${line}\n`, `\n${line}-mutated\n`));
    const { seen, stopped } = OBSERVED.get(met.id);
    const about = (failures) => failures.some((failure) => failure.startsWith(`${met.observation} `));
    assert.equal(about(verdict(met.id, seen, catalog(), stopped)), false, `${met.id} ${met.observation} met`);
    const failing = about(verdict(met.id, seen, catalog(mutated), stopped));
    assert.equal(failing, true, `${met.id} ${met.observation} fails once mutated`);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------
// Review regressions (phase A, FIX-FIRST): each holds a defect 03ad576 had, or the sentence a
// real failure gives, linked from sentences.tsv by its test name.

const refusedStart = () =>
  Object.assign(new Error('The permission level could not be set'), { code: 'bot/refused', levelNotSet: true });

test('B1: a start the team refuses (levelNotSet) leaves no folder and no ref of its grant; an open grant keeps its own', async () => {
  const f = fixture('local-project.sh', join(dir, 'fx'));
  const h = open(f.PROJECT);
  const first = await grantWish(h, 'Open');
  assert.ok(first.granted, first.answer);
  const store = storeOf(first.entry.folder);
  const before = refsOf(store, 'refs/genie/grants/');
  assert.ok(before.some((ref) => PIN.test(ref)), 'the open grant has its pin');
  h.team.startTask = async () => {
    throw refusedStart();
  };
  // The start's own error comes back (thrown, or as the tool's answer); nothing is granted.
  const refused = await grantWish(h, 'Refused').catch((error) => ({ granted: false, answer: error.message }));
  assert.equal(refused.granted, false, refused.answer);
  assert.equal(existsSync(join(dirname(first.entry.folder), 'refused')), false, 'the refused copy is gone');
  assert.deepEqual(refsOf(store, 'refs/genie/grants/'), before, "only the open grant's refs are left");
  assert.equal(existsSync(first.entry.folder), true);
  assert.equal(refAt(store, first.entry.pin), first.entry.baseSha);
  assert.equal(
    savedWishes(h.team).some((wish) => wish.title === 'Refused'),
    false,
  );
});

/** A scoped wish that committed on its own branch and on feature; `moved` moved in the project first. */
async function scopedCopyOnly(moved) {
  const f = fixture('local-project.sh', join(dir, 'fx'));
  const h = open(f.PROJECT);
  const { entry, answer } = await grantWish(h, 'Both', ['feature']);
  assert.ok(entry, answer);
  commit(entry.folder, 'wish work', 'work.txt');
  gitIn(entry.folder, 'switch', '-q', 'feature');
  commit(entry.folder, 'feature work', 'feat.txt');
  gitIn(entry.folder, 'switch', '-q', entry.branch);
  fixture('move-branch.sh', f.PROJECT, moved === 'wish' ? entry.branch : 'feature');
  const ended = await turnEnd(h, entry);
  assert.equal(ended.state, 'copy-only');
  return { f, h, entry };
}

test('B2a: the wish branch came back, feature did not: the copy stays until the project’s feature is the copy’s', async () => {
  const { f, h, entry } = await scopedCopyOnly('feature');
  const wishHead = refAt(entry.folder, `refs/heads/${entry.branch}`);
  assert.equal(refAt(f.PROJECT, `refs/heads/${entry.branch}`), wishHead, 'the wish branch came back');
  const tip = refAt(entry.folder, 'refs/heads/feature');
  // The project reaches the feature commit, by another ref only.
  gitIn(f.PROJECT, 'fetch', '-q', entry.folder, 'refs/heads/feature:refs/tags/elsewhere');
  age(entry.folder);
  await sweep(h);
  assert.equal(existsSync(entry.folder), true, 'another ref holding the commit is not a return');
  assert.deepEqual(keptReasons(h, entry.folder), ['copy-only']);
  gitIn(f.PROJECT, 'update-ref', 'refs/heads/feature', tip);
  age(entry.folder);
  await sweep(h);
  assert.equal(existsSync(entry.folder), false, 'released once refs/heads/feature is the copy’s');
});

test('B2b: only feature moved, the wish branch never left its base: kept until the project’s feature is the copy’s, then released', async () => {
  const f = fixture('local-project.sh', join(dir, 'fx'));
  const h = open(f.PROJECT);
  const { entry, answer } = await grantWish(h, 'Feature only', ['feature']);
  assert.ok(entry, answer);
  // wish/<slug> has no commit past its base, and the project has no such ref.
  assert.equal(refAt(entry.folder, `refs/heads/${entry.branch}`), entry.baseSha);
  assert.equal(refAt(f.PROJECT, `refs/heads/${entry.branch}`), null, 'the project has no wish branch');
  gitIn(entry.folder, 'switch', '-q', 'feature');
  commit(entry.folder, 'feature work', 'feat.txt');
  gitIn(entry.folder, 'switch', '-q', entry.branch);
  const tip = refAt(entry.folder, 'refs/heads/feature');
  // The project's feature diverged: the fetch-back is refused.
  fixture('move-branch.sh', f.PROJECT, 'feature');
  const ended = await turnEnd(h, entry);
  assert.equal(ended.state, 'copy-only');
  age(entry.folder);
  await sweep(h);
  assert.equal(existsSync(entry.folder), true, 'kept while the project’s feature is not the copy’s');
  assert.deepEqual(keptReasons(h, entry.folder), ['copy-only']);
  gitIn(f.PROJECT, 'update-ref', 'refs/heads/feature', tip);
  assert.equal(refAt(f.PROJECT, `refs/heads/${entry.branch}`), null, 'the wish branch is still absent');
  age(entry.folder);
  await sweep(h);
  assert.equal(existsSync(entry.folder), false, 'released once refs/heads/feature is the copy’s');
});

test('sentence copy-only-other: a fetch-back git refuses, with the project branch untouched', async () => {
  const o = observer('sentence.copy-only-other');
  const f = o.fx('local-project.sh', join(dir, 'fx'));
  const h = open(f.PROJECT);
  const { entry } = await grantStep(o, h, 'Locked ref');
  commit(entry.folder, 'wish work', 'work.txt');
  // A ref lock another git left: the fetch-back cannot update the branch.
  const refLock = join(f.PROJECT, '.git', 'refs', 'heads', `${entry.branch}.lock`);
  mkdirSync(dirname(refLock), { recursive: true });
  writeFileSync(refLock, '');
  const ended = await turnEnd(h, entry);
  rmSync(refLock);
  assert.equal(ended.state, 'copy-only');
  assert.equal(sentenceOf(o, ended.error), 'copy-only-other', o.norm(ended.error));
});

test('sentence copy-only-root-unfetched: the root could not be fetched, so its absence is not claimed', async () => {
  const o = observer('sentence.copy-only-root-unfetched');
  const f = o.fx('remote-project.sh', join(dir, 'fx'));
  const h = open(f.PROJECT);
  const { entry } = await grantStep(o, h, 'Own remote');
  fixture('advance.sh', join(dir, 'fx'));
  fixture('advance.sh', join(dir, 'fx'));
  o.fx('agent-own-shallow.sh', entry.folder, f.UPSTREAM_URL);
  // The project's remote is gone at the turn end: the root fetch fails, proving nothing.
  const upstream = fileURLToPath(f.UPSTREAM_URL);
  execFileSync('mv', [upstream, `${upstream}.gone`]);
  const ended = await turnEnd(h, entry);
  assert.equal(ended.state, 'copy-only');
  assert.equal(sentenceOf(o, ended.error), 'copy-only-root-unfetched', o.norm(ended.error));
});

test('sentence copy-only-root-unfetched: an ambiguous stderr ("unable to read …") proves no root missing', async () => {
  const o = observer('sentence.copy-only-root-ambiguous');
  const f = o.fx('remote-project.sh', join(dir, 'fx'));
  const h = open(f.PROJECT);
  const { entry } = await grantStep(o, h, 'Ambiguous');
  fixture('advance.sh', join(dir, 'fx'));
  fixture('advance.sh', join(dir, 'fx'));
  const { ROOT } = o.fx('agent-own-shallow.sh', entry.folder, f.UPSTREAM_URL);
  // The root fetch, and any empty-repository probe of it, fail with a read error that names
  // the root but does not say the remote lacks it.
  const ambiguous = { ok: false, code: 128, stdout: '', stderr: `error: unable to read ${ROOT}\nfatal: bad object ${ROOT}` };
  h.seam.hook = (call, next) => (/^back-(?:fetch-root|probe-)/.test(call.step) ? ambiguous : next());
  const ended = await turnEnd(h, entry);
  h.seam.hook = undefined;
  assert.ok(h.seam.calls.includes('back-fetch-root'), 'the root fetch ran');
  assert.equal(ended.state, 'copy-only');
  assert.equal(sentenceOf(o, ended.error), 'copy-only-root-unfetched', o.norm(ended.error));
});

test('sentence copy-only-root: the remote’s own refusal of the root, seen by the empty-repository probe, is the proof', async () => {
  const o = observer('sentence.copy-only-root-remote');
  const f = o.fx('remote-project.sh', join(dir, 'fx'));
  const h = open(f.PROJECT);
  const { entry } = await grantStep(o, h, 'Remote lacks');
  fixture('advance.sh', join(dir, 'fx'));
  fixture('advance.sh', join(dir, 'fx'));
  o.fx('agent-own-shallow.sh', entry.folder, f.UPSTREAM_URL);
  // The remote's dev goes back to the base and the newer commits are pruned: it no longer has the root.
  gitIn(f.UPSTREAM, 'update-ref', 'refs/heads/dev', f.BASE);
  gitIn(f.UPSTREAM, 'reflog', 'expire', '--expire=now', '--all');
  gitIn(f.UPSTREAM, 'gc', '-q', '--prune=now');
  const ended = await turnEnd(h, entry);
  assert.ok(h.seam.calls.includes('back-probe-fetch'), 'the probe ran');
  assert.equal(ended.state, 'copy-only');
  assert.equal(sentenceOf(o, ended.error), 'copy-only-root', o.norm(ended.error));
});

test('the probe folder is removed best effort: one that cannot be leaves a local warning, and the outcome is the same', async () => {
  const o = observer('sentence.copy-only-root-probe-left');
  const f = o.fx('remote-project.sh', join(dir, 'fx'));
  const h = open(f.PROJECT);
  const { entry } = await grantStep(o, h, 'Probe left');
  fixture('advance.sh', join(dir, 'fx'));
  fixture('advance.sh', join(dir, 'fx'));
  o.fx('agent-own-shallow.sh', entry.folder, f.UPSTREAM_URL);
  gitIn(f.UPSTREAM, 'update-ref', 'refs/heads/dev', f.BASE);
  gitIn(f.UPSTREAM, 'reflog', 'expire', '--expire=now', '--all');
  gitIn(f.UPSTREAM, 'gc', '-q', '--prune=now');
  // Once the probe has fetched, its folder can no longer be emptied: its removal fails.
  const probes = [];
  h.seam.hook = async (call, next) => {
    const result = await next();
    if (call.step === 'back-probe-fetch') {
      chmodSync(call.cwd, 0o500);
      probes.push(call.cwd);
    }
    return result;
  };
  const ended = await turnEnd(h, entry);
  h.seam.hook = undefined;
  for (const probe of probes) chmodSync(probe, 0o700);
  assert.equal(probes.length, 1, 'the probe ran');
  assert.equal(existsSync(probes[0]), true, 'its folder was left');
  assert.equal(ended.state, 'copy-only');
  assert.equal(sentenceOf(o, ended.error), 'copy-only-root', o.norm(ended.error));
  const warned = h.warnings.filter((w) => w.includes(probes[0]));
  assert.equal(warned.length, 1, h.warnings.join('\n'));
  assert.match(warned[0], /^genie: a probe folder was not removed: /);
  rmSync(probes[0], { recursive: true, force: true });
});

test('lock format 2: the 089672f reader, and this one for format 1, cannot check a lock of the other format', async (t) => {
  const OLD = '089672f';
  const top = gitIn(import.meta.dirname, 'rev-parse', '--show-toplevel');
  if (tryGit(top, 'cat-file', '-e', `${OLD}^{commit}`) === null) {
    t.skip(`${OLD} is not in this clone`);
    return;
  }
  // 089672f's reader, as that build ran it (history-lock.js imports only refusals.js).
  const old = join(dir, `reader-${OLD}`);
  mkdirSync(old, { recursive: true });
  writeFileSync(join(old, 'package.json'), '{"type":"module"}\n');
  for (const name of ['history-lock.js', 'refusals.js'])
    writeFileSync(join(old, name), gitIn(top, 'show', `${OLD}:plugins/genie-dsh/src/host/${name}`));
  const oldReader = await import(pathToFileURL(join(old, 'history-lock.js')).href);
  const { lockOf, writerOf } = await import('../src/host/history-lock.js');
  // The lock this build writes, naming a pid that is dead here.
  const dead = JSON.parse(execFileSync(process.execPath, ['--import', RESOLVE, CHILD, 'lockinfo'], { encoding: 'utf8' }));
  assert.equal(alive(dead.pid), false);
  const written = { ...lockOf('new-format'), pid: dead.pid };
  const asFormat1 = JSON.stringify({ ...written, v: 1 });
  assert.equal(oldReader.writerOf(asFormat1), 'dead', 'control: the old reader proves this pid dead in a format-1 lock');
  assert.equal(oldReader.writerOf(JSON.stringify(written)), 'unknown', 'the old reader cannot check a lock this build writes');
  assert.equal(writerOf(JSON.stringify(written)), 'dead', 'this build proves its own format dead');
  assert.equal(writerOf(asFormat1), 'unknown', 'this build never takes a format-1 lock, which names no namespace it trusts');
});

test('sentence missing-object-side-unknown: a missing object the probe cannot attribute', async () => {
  const o = observer('sentence.missing-object-side-unknown');
  const f = o.fx('remote-project.sh', join(dir, 'fx'));
  const h = open(f.PROJECT);
  const { entry } = await grantStep(o, h, 'First', { prefix: 'first' });
  const oid = gitIn(f.SEED, 'rev-parse', `${f.BASE}:keep.txt`);
  o.label('OID', oid);
  fixture('drop-object.sh', storeOf(entry.folder), oid);
  o.fx('advance.sh', join(dir, 'fx'));
  // The empty probe repository cannot be made, so neither side is proven.
  h.seam.hook = (call, next) =>
    call.step === 'probe-init' ? { ok: false, code: 1, stdout: '', stderr: '' } : next();
  const result = await grantWish(h, 'Second');
  assert.equal(result.granted, false);
  assert.equal(sentenceOf(o, result.answer), 'missing-object-side-unknown', o.norm(result.answer));
});

test('the grant probe folder is removed best effort: one that cannot be leaves a local warning, and the grant answers the same', async () => {
  const o = observer('sentence.store-missing-object-probe-left');
  const f = o.fx('remote-project.sh', join(dir, 'fx'));
  const h = open(f.PROJECT);
  const { entry } = await grantStep(o, h, 'First', { prefix: 'first' });
  const oid = gitIn(f.SEED, 'rev-parse', `${f.BASE}:keep.txt`);
  o.label('OID', oid);
  fixture('drop-object.sh', storeOf(entry.folder), oid);
  o.fx('advance.sh', join(dir, 'fx'));
  // Once the grant's probe has fetched, its folder can no longer be emptied: its removal fails.
  const probes = [];
  h.seam.hook = async (call, next) => {
    const result = await next();
    if (call.step === 'probe-fetch') {
      chmodSync(call.cwd, 0o500);
      probes.push(call.cwd);
    }
    return result;
  };
  let result;
  try {
    result = await grantWish(h, 'Second');
  } finally {
    h.seam.hook = undefined;
    for (const probe of probes) chmodSync(probe, 0o700);
  }
  assert.equal(probes.length, 1, 'the probe ran');
  assert.equal(existsSync(probes[0]), true, 'its folder was left');
  assert.equal(result.granted, false);
  // The remote serves the object, so the store is the side that lacks it: the answer a clean probe gives.
  assert.equal(sentenceOf(o, result.answer), 'store-missing-object', o.norm(result.answer));
  const warned = h.warnings.filter((w) => w.includes(probes[0]));
  assert.equal(warned.length, 1, h.warnings.join('\n'));
  assert.match(warned[0], /^genie: a probe folder was not removed: /);
  rmSync(probes[0], { recursive: true, force: true });
});

test('sentence local-copy-failed: the copy of a local project’s HEAD into the store fails', async () => {
  const o = observer('sentence.local-copy-failed');
  const f = o.fx('local-project.sh', join(dir, 'fx'));
  const h = open(f.PROJECT);
  h.seam.hook = (call, next) =>
    call.step === 'store-fetch' ? { ok: false, code: 128, stdout: '', stderr: '' } : next();
  const result = await grantWish(h, 'Local');
  assert.equal(result.granted, false);
  assert.equal(sentenceOf(o, result.answer), 'local-copy-failed', o.norm(result.answer));
});

test('a copy folder with a space: the command its sentence gives works as copied', async () => {
  setEnv({ GENIE_WISHES_DIR: join(dir, 'wishes with space') });
  const o = observer('sentence.space');
  const f = o.fx('local-project.sh', join(dir, 'fx'));
  const h = open(f.PROJECT);
  const { entry } = await grantStep(o, h, 'Spaced');
  assert.match(entry.folder, / /);
  commit(entry.folder, 'wish work', 'work.txt');
  o.label('MOVED', fixture('move-branch.sh', f.PROJECT, entry.branch).MOVED);
  const ended = await turnEnd(h, entry);
  assert.equal(ended.state, 'copy-only');
  const command = /Bring it back with (git -C <a checkout that has the history> fetch .+)\.$/.exec(ended.error)?.[1];
  assert.ok(command, ended.error);
  const checkout = join(dir, 'a checkout');
  gitIn(dir, 'clone', '-q', f.PROJECT, checkout);
  execFileSync('sh', ['-c', command.replace('<a checkout that has the history>', `'${checkout}'`)], {
    stdio: 'pipe',
  });
  assert.equal(refAt(checkout, `refs/heads/${entry.branch}`), refAt(entry.folder, `refs/heads/${entry.branch}`));
  assert.equal(sentenceOf(o, ended.error), 'copy-only-moved', o.norm(ended.error));
});

test('C20 found: two writers of one JSON file each write their own temp file, never the other’s', async () => {
  const { writeJson } = await import('../src/host/copy-state.js');
  const file = join(dir, 'genie-copies-kept.json');
  // Another host is between writing its temp file and renaming it into place.
  const theirs = `${file}.tmp`;
  writeFileSync(theirs, '{"theirs":true}\n');
  writeJson(file, { mine: true });
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { mine: true });
  assert.equal(textOf(theirs), '{"theirs":true}\n', 'the other writer’s temp file is untouched');
  assert.deepEqual(
    readdirSync(dir).filter((name) => name.startsWith('genie-copies-kept.json.')),
    ['genie-copies-kept.json.tmp'],
    'no temp file of this writer is left',
  );
});
