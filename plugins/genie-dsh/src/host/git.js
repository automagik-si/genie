// The git a wish needs, run as argv (never through a shell) with no prompt: is git here,
// is the folder a repository with a commit, and a clone on a new branch for the wish.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import { dirname, join } from 'node:path';
import { redact } from './binding.js';
import { canonicalPath, within } from './paths.js';

const TIMEOUT_MS = 30_000;
const STORE_TIMEOUT_MS = 10 * 60_000;

/**
 * One git (or other) command; never throws, so callers decide what a failure means. `env`
 * adds to the environment (binding.js hostGitEnv); GIT_TERMINAL_PROMPT=0 always holds.
 */
export function run(
  command,
  args,
  { cwd, env, timeout = TIMEOUT_MS, replaceEnv = false, maxBuffer = 4 * 1024 * 1024 } = {},
) {
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      {
        cwd,
        timeout,
        env: { ...(replaceEnv ? {} : process.env), ...env, GIT_TERMINAL_PROMPT: '0' },
        maxBuffer,
      },
      (error, stdout, stderr) => {
        resolve({
          ok: !error,
          code: error ? (error.code ?? 1) : 0,
          stdout: String(stdout ?? '').trim(),
          stderr: String(stderr || error?.message || '').trim(),
        });
      },
    );
  });
}

export const MISSING_TOOLS_MAC =
  'Genie needs git, and this Mac does not have it yet. Open Terminal and run this one line: xcode-select --install — then accept the install, and ask Genie again.';
export const MISSING_GIT =
  'Genie needs git, which is not installed on this computer. Install it (on Ubuntu or Debian: sudo apt install git), then ask Genie again.';

/**
 * Why git cannot run here, or null when it can. On a Mac without the Command Line Tools,
 * /usr/bin/git opens Apple's install dialog instead of failing, so xcode-select is asked
 * first and git is never started there.
 */
export async function gitProblem({ platform = process.platform, exec = run } = {}) {
  if (platform === 'darwin') {
    const tools = await exec('xcode-select', ['-p']);
    if (!tools.ok) return MISSING_TOOLS_MAC;
  }
  const git = await exec('git', ['--version']);
  if (!git.ok) return platform === 'darwin' ? MISSING_TOOLS_MAC : MISSING_GIT;
  // Wish copies use `init --object-format` (2.29) and the cleanup `rev-parse --path-format` (2.31).
  const [, major, minor] = /git version (\d+)\.(\d+)/.exec(git.stdout ?? '') ?? [];
  if (major !== undefined && Number(major) * 1000 + Number(minor) < 2031) {
    return `Genie needs git 2.31 or later, and this computer has ${major}.${minor}. Update git, then ask Genie again.`;
  }
  return null;
}

export const git = (args, cwd) => run('git', args, { cwd });

/**
 * A wish's git: `g(step, args, cwd, timeout, env)` runs one command with `options.env` (read
 * at each call, so the binding can set it once it is known) plus that call's own `env`, and,
 * when `options.note` is given, hands it `{ step, argv, code, ms }` with every http(s) URL in
 * argv written without its userinfo. `options.wrap` is the injectable runner (the plugin
 * config's `git`): `wrap({ step, args, cwd }, next)` may observe, delay or fail a call.
 */
export function gitRunner(options = {}) {
  return async (step, args, cwd, timeout, env) => {
    const started = Date.now();
    const next = () => run('git', args, { cwd, env: { ...options.env, ...env }, timeout });
    const result = await (typeof options.wrap === 'function' ? options.wrap({ step, args, cwd }, next) : next());
    options.note?.({ step, argv: ['git', ...args].map(redact), code: result.code, ms: Date.now() - started });
    return result;
  };
}
const plainGit = gitRunner();

// A push URL no transport accepts: a wish's origin is the user's own checkout, which no wish
// pushes into, so `git push origin` fails in every wish's copy.
export const NO_PUSH_URL = '/dev/null/genie-wish-copies-push-nowhere';

/** The repository's top folder, or null when `dir` is not inside one. */
export async function topLevel(dir) {
  const result = await git(['rev-parse', '--show-toplevel'], dir);
  return result.ok && result.stdout !== '' ? result.stdout : null;
}

export async function currentBranch(dir, g = plainGit) {
  const result = await g('current-branch', ['rev-parse', '--abbrev-ref', 'HEAD'], dir);
  return result.ok ? result.stdout : null;
}

export async function branchExists(dir, branch, g = plainGit) {
  return (await g('branch-exists', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], dir)).ok;
}

/**
 * A new repository on `dev` with one empty commit, so a wish has something to branch from.
 * With no git identity on the machine, the repository gets Genie's own, locally.
 */
export async function initRepo(dir) {
  const init = await git(['init', '-b', 'dev'], dir);
  if (!init.ok) return { ok: false, error: init.stderr || 'git init failed' };
  const email = await git(['config', 'user.email'], dir);
  if (!email.ok || email.stdout === '') {
    await git(['config', 'user.name', 'Genie'], dir);
    await git(['config', 'user.email', 'genie@localhost'], dir);
  }
  const commit = await git(['commit', '--allow-empty', '-m', 'Genie starts here'], dir);
  if (!commit.ok) return { ok: false, error: commit.stderr || 'the first commit failed' };
  return { ok: true };
}

/** The store new grants use (deliverable 3): one bare repository per project in the team home. */
export function storeFor(home, repo) {
  return join(canonicalPath(home), 'genie-stores', `${storeKey(repo)}.git`);
}

/** The store 0.2.3 filled with every head and tag: kept for the copies that borrow it, never fetched into. */
export function legacyStoreFor(home, repo) {
  return join(canonicalPath(home), 'genie-objects', `${storeKey(repo)}.git`);
}

const storeKey = (repo) => createHash('sha256').update(realpathSync(repo)).digest('hex').slice(0, 16);

export function storeProblem(store, wishesRoot, folder) {
  const path = canonicalPath(store);
  const tempRoots = ['/tmp', os.tmpdir()].map(canonicalPath);
  if (tempRoots.some((root) => within(root, path))) return `the object store ${path} is in a masked temp directory`;
  if (within(canonicalPath(wishesRoot), path) || within(canonicalPath(folder), path)) {
    return `the object store ${path} is inside the writable wishes root`;
  }
  return null;
}

// New copies borrow no tag; this prefix stays readable for copies made by 0.2.3 (reap-gates.js).
export const BORROWED_TAGS = 'refs/genie-borrowed/tags/';
const fetchFlags = ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules'];
const storeFetch = ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', ...fetchFlags, '--refmap='];
const failed = (error) => ({ ok: false, error });
const OID = /\b(?:[0-9a-f]{64}|[0-9a-f]{40})\b/g;
/** The object ids git named in its text (hex only; the text itself is never kept). */
export const oidsIn = (text) => [...new Set(String(text ?? '').match(OID) ?? [])];
const MISSING_TEXT = /\bmissing\b|did not send all necessary objects|unable to read|bad object|not our ref/i;
export const looksMissing = (text) => MISSING_TEXT.test(String(text ?? ''));

function checkStore(store) {
  if (!lstatSync(store).isDirectory() || realpathSync(store) !== store) {
    return `the object store ${store} is not a standalone directory`;
  }
  try {
    lstatSync(join(store, 'objects', 'info', 'alternates'));
    return `the object store ${store} depends on another repository`;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

/**
 * The store, made when absent: init and configure in a temp directory, then renameSync. A
 * creator that finds the store already there (EEXIST/ENOTEMPTY) drops its temp and uses the
 * winner's. Nothing is fetched here: every fetch runs in the final store.
 */
export async function ensureStore(repo, store, g = plainGit) {
  let temp;
  try {
    try {
      const problem = checkStore(store);
      return problem === null ? { ok: true } : failed(problem);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const format = await g('store-format', ['rev-parse', '--show-object-format'], repo);
    if (!format.ok) return failed(`git could not read the object format of ${repo} (git exited ${format.code})`);
    mkdirSync(dirname(store), { recursive: true });
    temp = mkdtempSync(join(dirname(store), '.initializing-'));
    const init = await g(
      'store-init',
      ['init', '--bare', '--quiet', '--template=', `--object-format=${format.stdout}`],
      temp,
    );
    if (!init.ok) return failed(`git could not initialize the object store (git exited ${init.code})`);
    for (const [key, value] of [
      ['gc.pruneExpire', 'never'],
      ['gc.auto', '0'],
      ['maintenance.auto', 'false'],
    ]) {
      const config = await g('store-config', ['config', key, value], temp);
      if (!config.ok) return failed(`git could not set ${key} in the object store (git exited ${config.code})`);
    }
    try {
      renameSync(temp, store);
      temp = undefined;
    } catch (error) {
      if (error.code !== 'EEXIST' && error.code !== 'ENOTEMPTY') throw error;
    }
    const problem = checkStore(store);
    return problem === null ? { ok: true } : failed(problem);
  } catch (error) {
    return failed(redact(error.message));
  } finally {
    if (temp !== undefined) rmSync(temp, { recursive: true, force: true });
  }
}

const CARRIED = new Set(['credential.helper', 'credential.usehttppath', 'credential.username', 'core.sshcommand']);

/**
 * The environment of the store fetch and the probe only (deliverable 4): GIT_CONFIG_* with
 * remote.genie-base.url = the remote's URL as git resolves it, then, from the project's own
 * --local config, exactly credential.helper (every value, in order), credential.useHttpPath,
 * credential.username and core.sshCommand. Never in argv, a config file, a record or a log.
 */
export async function carriedConfig(repo, url, g = plainGit) {
  const pairs = [['remote.genie-base.url', url]];
  const wanted = '^(credential|core)\\.';
  const local = await g('carried-config', ['config', '--local', '--null', '--get-regexp', wanted], repo);
  if (local.ok) {
    for (const item of local.stdout.split('\0').filter(Boolean)) {
      const at = item.indexOf('\n');
      const key = at === -1 ? item : item.slice(0, at);
      if (CARRIED.has(key.toLowerCase())) pairs.push([key, at === -1 ? '' : item.slice(at + 1)]);
    }
  }
  // Configuration the process itself was given through GIT_CONFIG_* (as global config is)
  // still applies: the carried pairs follow it instead of replacing it.
  const given = /^\d{1,4}$/.test(process.env.GIT_CONFIG_COUNT ?? '') ? Number(process.env.GIT_CONFIG_COUNT) : 0;
  const env = { GIT_CONFIG_COUNT: String(given + pairs.length) };
  pairs.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${given + i}`] = key;
    env[`GIT_CONFIG_VALUE_${given + i}`] = value;
  });
  return env;
}

/**
 * The grant's pin (deliverable 1): its base fetched into `pin` in the store, from the remote
 * (`carried` set, as genie-base) or, in local mode, from the project's HEAD. `{ ok, sha }`, or
 * `{ ok: false, code, stderr, incomplete }` for the caller to put in a fixed sentence:
 * `incomplete` when git exited 0 and stored no pin (a shallow remote's refs are refused).
 */
export async function pinBase({ store, pin, base, repo, carried, g = plainGit }) {
  const source = carried ? ['genie-base', `+refs/heads/${base}:${pin}`] : ['--', repo, `+HEAD:${pin}`];
  const fetched = await g('store-fetch', [...storeFetch, ...source], store, STORE_TIMEOUT_MS, carried);
  if (!fetched.ok) return { ok: false, code: fetched.code, stderr: fetched.stderr };
  const sha = await commitOf(store, pin, g, 'store-pin');
  return sha === null ? { ok: false, code: 0, stderr: '', incomplete: true } : { ok: true, sha };
}

/** A scoped wish's named branches, from the project into refs/genie/grants/<id>/given/<b>. */
export async function pinGiven({ store, grant, repo, branches, g = plainGit }) {
  for (const branch of branches) {
    const ref = `${grant}given/${branch}`;
    const fetched = await g('store-given', [...storeFetch, '--', repo, `+refs/heads/${branch}:${ref}`], store);
    if (!fetched.ok || (await commitOf(store, ref, g, 'store-given-pin')) === null)
      return { ok: false, branch, code: fetched.code, stderr: fetched.stderr };
  }
  return { ok: true };
}

/** Deletes every ref of one grant (`refs/genie/grants/<id>/`) from the store; true when none is left. */
export async function dropGrant(store, grant, g = plainGit) {
  if (typeof grant !== 'string' || !/^refs\/genie\/grants\/[^/]+\/$/.test(grant)) return false;
  const refs = await g('drop-grant-refs', ['for-each-ref', '--format=%(refname)', grant], store);
  if (!refs.ok) return false;
  for (const ref of refs.stdout.split('\n').filter(Boolean)) await g('drop-grant', ['update-ref', '-d', ref], store);
  const left = await g('drop-grant-refs', ['for-each-ref', '--format=%(refname)', grant], store);
  return left.ok && left.stdout === '';
}

/** The grant prefix `refs/genie/grants/<id>/` of a pin, or null. */
export const grantOf = (pin) => (/^(refs\/genie\/grants\/[^/]+\/)base$/.exec(String(pin ?? '')) ?? [])[1] ?? null;

/**
 * The wish owns its Git directory, index, refs and new objects so DSH can confine writes to
 * the wish folder. It borrows the store's objects through an alternate in the team home and
 * fetches from it only the grant's pin, as origin/<base>, and its given branches: no other
 * head, no tag (deliverable 2).
 *
 * Its origin is the project folder, which no wish pushes into, so origin's push URL goes
 * nowhere. A plain wish (`plain`) also gets an empty credential helper: nothing the host
 * does in its copy needs credentials, so the default routes to a push are gone in code, not
 * only in the brief's words. A scoped follow-up keeps the user's helper for its `publish`.
 */
export async function cloneForWish(repo, dir, branch, options) {
  const { g = plainGit, plain = true, store, grant, base, baseSha, given = [] } = options;
  const format = await g('copy-format', ['rev-parse', '--show-object-format'], store);
  if (!format.ok) return failed(`git could not read the object store format (git exited ${format.code})`);
  const init = await g('copy-init', ['init', '--quiet', '--template=', `--object-format=${format.stdout}`, dir]);
  if (!init.ok) return failed(`git could not initialize the wish copy (git exited ${init.code})`);
  writeFileSync(join(dir, '.git', 'objects', 'info', 'alternates'), `${join(store, 'objects')}\n`, { flag: 'wx' });
  const origin = await g('copy-origin', ['remote', 'add', 'origin', repo], dir);
  if (!origin.ok) return failed(`git could not set the wish origin (git exited ${origin.code})`);
  const refspecs = [`+${grant}base:refs/remotes/origin/${base}`];
  for (const name of given) refspecs.push(`+${grant}given/${name}:refs/remotes/origin/${name}`);
  const refs = await g('copy-fetch', [...fetchFlags, '--refmap=', '--', store, ...refspecs], dir);
  if (!refs.ok) return failed(`git could not load the base from the object store (git exited ${refs.code})`);
  if ((await commitOf(dir, `refs/remotes/origin/${base}`, g, 'copy-base')) !== baseSha)
    return failed(`the copy's origin/${base} is not the pinned base ${baseSha.slice(0, 12)}`);
  const checkout = await g('checkout', ['checkout', '--quiet', '-b', branch, baseSha], dir);
  if (!checkout.ok) return { ...failed(`git checkout exited ${checkout.code}`), checkout: true };
  for (const [key, fallback] of [
    ['user.name', 'Genie'],
    ['user.email', 'genie@localhost'],
  ]) {
    // The project's own setting, else the machine's (a clone keeps neither of the project's).
    const own = await g('identity', ['config', key], repo);
    if (own.ok && own.stdout !== '') await g('identity', ['config', key, own.stdout], dir);
    else if (!(await g('identity', ['config', key], dir)).ok) await g('identity', ['config', key, fallback], dir);
  }
  const lockout = [['config', 'remote.origin.pushurl', NO_PUSH_URL]];
  if (plain) lockout.push(['config', 'credential.helper', '']);
  for (const args of lockout) {
    const set = await g('no-push', args, dir);
    if (!set.ok) return failed(`git ${args.join(' ')} exited ${set.code}`);
  }
  return { ok: true };
}

/**
 * Deliverable 2's gate, before any task starts: the store and the copy are not shallow, the
 * base walks to its roots, and fsck --connectivity-only in the copy finds nothing missing.
 * null when complete, else `{ shallow }` or `{ missing: <oid or null> }`.
 */
export async function incompleteCopy(store, dir, baseSha, g = plainGit) {
  for (const where of [store, dir]) {
    const shallow = await g('gate-shallow', ['rev-parse', '--is-shallow-repository'], where);
    if (!shallow.ok || shallow.stdout !== 'false') return { shallow: true };
  }
  const walk = await g('gate-walk', ['rev-list', '--quiet', baseSha], dir);
  const fsck = await g('gate-fsck', ['fsck', '--connectivity-only', '--no-dangling', '--no-progress'], dir);
  const text = `${fsck.stdout}\n${fsck.stderr}\n${walk.stderr}`;
  if (walk.ok && fsck.ok && !/missing|broken/i.test(fsck.stdout)) return null;
  const named = text.split('\n').filter((line) => /missing|broken|bad|unable/i.test(line));
  return { missing: oidsIn(named.join('\n'))[0] ?? null };
}

/**
 * Who lacks `oid` when the base came incomplete: the same fetch into an empty temporary bare
 * repository (no haves). `remote` when the probe fails on that object too, `store` when the
 * probe gets it (Genie's store is damaged), else `unknown`.
 */
export async function probeBase({ store, base, carried, oid, g = plainGit, warn }) {
  let temp;
  try {
    temp = mkdtempSync(join(dirname(store), '.probe-'));
    const format = await g('probe-format', ['rev-parse', '--show-object-format'], store);
    const objectFormat = `--object-format=${format.stdout}`;
    const init = await g('probe-init', ['init', '--bare', '--quiet', '--template=', objectFormat], temp);
    if (!init.ok) return 'unknown';
    const fetched = await g(
      'probe-fetch',
      [...storeFetch, 'genie-base', `+refs/heads/${base}:refs/genie/probe`],
      temp,
      STORE_TIMEOUT_MS,
      carried,
    );
    if (fetched.ok) {
      if (oid === null) return 'store';
      return (await g('probe-has', ['cat-file', '-e', oid], temp)).ok ? 'store' : 'unknown';
    }
    if (oid !== null ? oidsIn(fetched.stderr).includes(oid) : looksMissing(fetched.stderr)) return 'remote';
    return 'unknown';
  } catch {
    return 'unknown';
  } finally {
    // Best effort, as remoteLacks: a folder that cannot be removed is a local warning and
    // never changes the answer.
    if (temp !== undefined) {
      try {
        rmSync(temp, { recursive: true, force: true });
      } catch (error) {
        warn?.('genie: a probe folder was not removed: %s (%s); remove it by hand', temp, error?.code ?? error?.message);
      }
    }
  }
}

// The remote's own refusal of one object id, as git prints it for a fetch by id ("not our ref",
// "unadvertised object", "couldn't find remote ref"); a read error or a broken pack proves nothing.
const REMOTE_REFUSED = /not our ref|unadvertised object|couldn't find remote ref/i;

/**
 * Whether `remote` (a remote of `repo`) is proven not to have `oid`, by deliverable 4's probe:
 * the fetch of that object alone into an empty temporary repository (made in `near`) fails, and
 * a line of git's stderr names that very object with the remote's refusal. A probe that cannot
 * run, that gets the object, or that fails otherwise proves nothing. Removing the probe's folder
 * is best effort: one that stays is named in a local warning (`warn`), and the answer stands.
 */
async function remoteLacks({ repo, near, remote, oid, g, warn }) {
  let temp;
  try {
    const url = await g('back-probe-url', ['remote', 'get-url', remote], repo);
    if (!url.ok || url.stdout === '') return false;
    const format = await g('back-probe-format', ['rev-parse', '--show-object-format'], repo);
    if (!format.ok) return false;
    temp = mkdtempSync(join(near, '.probe-'));
    const init = await g('back-probe-init', ['init', '--bare', '--quiet', '--template=', `--object-format=${format.stdout}`], temp);
    if (!init.ok) return false;
    const carried = await carriedConfig(repo, url.stdout, g);
    const got = await g(
      'back-probe-fetch',
      [...storeFetch, 'genie-base', `${oid}:refs/genie/probe`],
      temp,
      STORE_TIMEOUT_MS,
      carried,
    );
    if (got.ok) return false;
    return String(got.stderr ?? '')
      .split('\n')
      .some((line) => line.includes(oid) && REMOTE_REFUSED.test(line));
  } catch {
    return false;
  } finally {
    if (temp !== undefined) {
      try {
        rmSync(temp, { recursive: true, force: true });
      } catch (error) {
        warn?.('genie: a probe folder was not removed: %s (%s); remove it by hand', temp, error?.code ?? error?.message);
      }
    }
  }
}

const readBytes = (path) => {
  try {
    return readFileSync(path);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
};
const sameBytes = (a, b) => (a === null || b === null ? a === b : a.equals(b));

/**
 * Brings `branch` back from the copy into the project (deliverable 5), and says whether it
 * really came: after the fetch the project's refs/heads/<branch> must be the copy's head and
 * the project's shallow file byte-identical, whatever git's exit code. Never `+`, never
 * --update-shallow. A shallow copy's roots the project lacks are fetched first from the
 * project's own remote into refs/genie/roots/<nonce> (deleted after), then one retry.
 * `{ ok: true, code }` or `{ ok: false, code, reason: 'root' | 'moved' | 'other', root, proven, noRemote, sha }`.
 */
export async function bringBack({ repo, dir, branch, remote = null, g = plainGit, warn }) {
  const head = await commitOf(dir, `refs/heads/${branch}`, g, 'back-head');
  const gitDir = await g('back-git-dir', ['rev-parse', '--absolute-git-dir'], repo);
  if (head === null || !gitDir.ok) return { ok: false, code: null, reason: 'other' };
  const shallowFile = join(gitDir.stdout, 'shallow');
  const before = readBytes(shallowFile);
  const roots = String(readBytes(join(dir, '.git', 'shallow')) ?? '')
    .split('\n')
    .filter((line) => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(line));
  const lacking = async () => {
    const out = [];
    for (const root of roots) {
      if (!(await g('back-root', ['cat-file', '-e', `${root}^{commit}`], repo)).ok) out.push(root);
    }
    return out;
  };
  // Read before any fetch-back: a refused fetch still stores the objects it received.
  const fetched = [];
  // A root is called missing from the remote too only with proof (or with no remote): the
  // empty-repository probe saw the remote refuse that root. Any other failure of the root
  // fetch, whatever its text ("unable to read", "missing"), proves nothing.
  let proven = true;
  let missing = await lacking();
  if (missing.length > 0 && typeof remote === 'string') {
    const nonce = `${Date.now()}-${process.pid}-${Math.random().toString(16).slice(2, 10)}`;
    for (const [i, root] of missing.entries()) {
      const ref = `refs/genie/roots/${nonce}-${i}`;
      const got = await g('back-fetch-root', [...fetchFlags, remote, `${root}:${ref}`], repo, STORE_TIMEOUT_MS);
      if (got.ok) fetched.push(ref);
      else if (!(await remoteLacks({ repo, near: dirname(dir), remote, oid: root, g, warn }))) proven = false;
    }
    if (fetched.length > 0) missing = await lacking();
  }
  try {
    let code = null;
    for (let attempt = 0; attempt < (fetched.length > 0 ? 2 : 1); attempt++) {
      const back = await g('fetch-back', [...fetchFlags, '--', dir, `refs/heads/${branch}:refs/heads/${branch}`], repo);
      code = back.code;
      const after = await commitOf(repo, `refs/heads/${branch}`, g, 'back-verify');
      if (after === head && sameBytes(before, readBytes(shallowFile))) return { ok: true, code };
    }
    if (missing.length > 0)
      return { ok: false, code, reason: 'root', root: missing[0], proven, noRemote: typeof remote !== 'string' };
    const now = await commitOf(repo, `refs/heads/${branch}`, g, 'back-verify');
    if (now !== null && now !== head) return { ok: false, code, reason: 'moved', sha: now };
    return { ok: false, code, reason: 'other' };
  } finally {
    for (const ref of fetched) await g('back-drop-root', ['update-ref', '-d', ref], repo);
  }
}

/** The commit `ref` is on in `dir`, or null. */
export async function commitOf(dir, ref, g = plainGit, step = 'rev-parse') {
  const result = await g(step, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], dir);
  return result.ok && result.stdout !== '' ? result.stdout : null;
}

/** How many commits `dir` has on `tip` that `from` lacks, or null when git cannot say. */
export async function aheadOf(dir, from, tip, g = plainGit, step = 'ahead') {
  const result = await g(step, ['rev-list', '--count', `${from}..${tip}`], dir);
  const count = Number.parseInt(result.stdout, 10);
  return result.ok && Number.isFinite(count) ? count : null;
}

/**
 * Gives a wish's copy the named branches the project already has, as local branches it may
 * change. The clone's remote-tracking refs carry the project's branches already.
 */
export async function grantBranches(dir, branches, g = plainGit) {
  for (const branch of branches) {
    const made = await g('give-branch', ['branch', '--quiet', branch, `origin/${branch}`], dir);
    if (!made.ok) return { ok: false, error: redact(made.stderr) || `git branch ${branch} failed` };
  }
  return { ok: true };
}

/** In a wish's copy, the project's real remote as `publish`, so a scoped wish can push there. */
export async function addPublishRemote(dir, url, g = plainGit) {
  const added = await g('publish-remote', ['remote', 'add', 'publish', url], dir);
  return added.ok ? { ok: true } : { ok: false, error: redact(added.stderr) || 'git remote add failed' };
}
