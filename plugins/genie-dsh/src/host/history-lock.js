// genie.json's lock (C20): one writer at a time among every host on one team home. A lock is
// created whole (written and fsynced under a temporary name, then hard-linked to
// `<file>.lock`; EEXIST means another writer holds it), and names its writer: this host's
// identity (boot id, host name and PID namespace, the link /proc/self/ns/pid names), the pid,
// the process start time (/proc/<pid>/stat field 22) and a token. A lock is taken over only
// from a writer proven dead: same host identity, and the pid gone, a zombie, or alive with
// another start time (a reused pid). Age proves nothing: a slow live writer keeps its lock
// however old it is, and another host's lock, another PID namespace's (a container sharing
// this boot id and host name: its pids are not this namespace's), one of another format (an
// earlier build's format 1, which named no namespace), an older Genie's (`<pid> <uuid>`, no
// host named) or an unreadable one is never taken; the writer waits up to its limit, then
// refuses with a fixed sentence.
//
// Takeover is serialized by `<file>.lock.takeover`, made the same way: only a taker holding it
// removes a lock that is not its own, so under it the lock read again is still the one judged
// dead when it is removed (a dead writer releases nothing, and no writer makes a lock while one
// is there). A takeover file is never recovered automatically (owner, 2026-12-06): one whose
// taker is proven dead refuses at once, one whose taker cannot be checked refuses after the
// wait, each with the fixed sentence that names that file, and nothing is removed.
import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, linkSync, openSync, readFileSync, readlinkSync, unlinkSync, writeSync } from 'node:fs';
import { hostname } from 'node:os';
import { historyLockUnproven, historyLocked, historyTakeoverOrphaned } from './refusals.js';

export const LOCK_WAIT_MS = 5_000;
// The lock's format. 2 names the PID namespace; a reader of format 1 (089672f's, c6337ba's)
// reads any other `v` as a writer it cannot check (089672f history-lock.js line 100), so it
// never takes this build's lock, and this build never takes a format-1 lock.
const LOCK_FORMAT = 2;
const POLL_MS = 20;
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// A file system that has no hard links: the lock is made in place (O_EXCL), so a crash may
// leave it partial, which then reads as a writer that cannot be checked.
const NO_LINKS = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS']);

function readText(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function unlinkQuiet(path) {
  try {
    unlinkSync(path);
  } catch {}
}

function writeWhole(path, text) {
  const fd = openSync(path, 'wx', 0o600);
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * This host: its boot id, name and PID namespace, or null where the boot id or the namespace
 * cannot be read (not Linux, no /proc): then no lock is ever proven dead here.
 */
function thisHost() {
  try {
    const boot = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
    const pidns = readlinkSync('/proc/self/ns/pid');
    return boot === '' || pidns === '' ? null : { boot, name: hostname(), pidns };
  } catch {
    return null;
  }
}

/** A process's state letter and start time (/proc/<pid>/stat fields 3 and 22), or null. */
function processStat(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return { state: rest[0], start: rest[19] };
  } catch {
    return null;
  }
}

/** The lock this process writes. */
export function lockOf(token) {
  return { v: LOCK_FORMAT, host: thisHost(), pid: process.pid, start: processStat(process.pid)?.start ?? null, token };
}

const gone = (pid) => {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return error.code === 'ESRCH';
  }
};

/**
 * Whether the writer a lock's text names is `dead` (proven), `alive` (on this host and
 * running), or `unknown` (another host or PID namespace, an older Genie's format, an
 * unreadable lock, or no host identity here).
 */
export function writerOf(text, here = thisHost()) {
  let lock;
  try {
    lock = JSON.parse(text);
  } catch {
    return 'unknown';
  }
  if (lock === null || typeof lock !== 'object' || lock.v !== LOCK_FORMAT) return 'unknown';
  if (!Number.isSafeInteger(lock.pid) || lock.pid <= 0 || typeof lock.token !== 'string') return 'unknown';
  const host = lock.host;
  if (here === null || host?.boot !== here.boot || host?.name !== here.name || host?.pidns !== here.pidns)
    return 'unknown';
  if (gone(lock.pid)) return 'dead';
  const stat = processStat(lock.pid);
  if (stat === null) return gone(lock.pid) ? 'dead' : 'alive';
  if (stat.state === 'Z' || stat.state === 'X') return 'dead';
  if (typeof lock.start === 'string' && stat.start !== lock.start) return 'dead';
  return 'alive';
}

/** Creates `path` whole with `text`, if nothing is there: true when this call made it. */
function create(path, text, token) {
  const temp = `${path}.${token}`;
  try {
    writeWhole(temp, text);
  } catch (error) {
    if (!NO_LINKS.has(error.code)) throw error;
  }
  try {
    linkSync(temp, path);
    return true;
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    if (!NO_LINKS.has(error.code)) throw error;
    try {
      writeWhole(path, text);
      return true;
    } catch (inPlace) {
      if (inPlace.code === 'EEXIST') return false;
      throw inPlace;
    }
  } finally {
    unlinkQuiet(temp);
  }
}

/** Releases `path` if it is still `mine`. */
function release(path, mine) {
  if (readText(path) === mine) unlinkQuiet(path);
}

/**
 * Removes the lock `seen`, judged dead, holding the takeover file: `taken`; `again` when it
 * changed meanwhile or a live taker holds the takeover file; `orphaned` when the takeover
 * file's taker is proven dead; `unchecked` when that taker cannot be checked.
 */
function takeOver(lock, seen, token) {
  const takeover = `${lock}.takeover`;
  const mine = JSON.stringify(lockOf(token));
  if (!create(takeover, mine, `${token}.t`)) {
    const held = readText(takeover);
    if (held === null) return 'again';
    const taker = writerOf(held);
    return taker === 'alive' ? 'again' : taker === 'dead' ? 'orphaned' : 'unchecked';
  }
  try {
    if (readText(lock) !== seen) return 'again';
    try {
      unlinkSync(lock);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    return 'taken';
  } finally {
    release(takeover, mine);
  }
}

/**
 * Runs `work` (synchronous) holding `<file>.lock`. Waits up to `waitMs` for a live or
 * uncheckable writer (or taker), then throws the fixed sentence that fits it; a takeover file
 * whose taker is proven dead throws at once.
 */
export function withHistoryLock(file, work, { waitMs = LOCK_WAIT_MS } = {}) {
  const lock = `${file}.lock`;
  const token = randomUUID();
  const mine = JSON.stringify(lockOf(token));
  const until = Date.now() + waitMs;
  for (;;) {
    if (create(lock, mine, token)) break;
    const seen = readText(lock);
    if (seen === null) continue;
    const writer = writerOf(seen);
    let refusal = writer === 'unknown' ? historyLockUnproven : historyLocked;
    if (writer === 'dead') {
      const taken = takeOver(lock, seen, token);
      if (taken === 'taken') continue;
      if (taken === 'orphaned') throw new Error(historyTakeoverOrphaned());
      if (taken === 'unchecked') refusal = historyTakeoverOrphaned;
    }
    if (Date.now() >= until) throw new Error(refusal());
    pause(POLL_MS);
  }
  try {
    return work();
  } finally {
    release(lock, mine);
  }
}
