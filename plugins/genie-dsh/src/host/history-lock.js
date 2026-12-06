// genie.json's lock (C20): one writer at a time among every host on one team home. A lock is
// created whole (written and fsynced under a temporary name, then hard-linked to
// `<file>.lock`; EEXIST means another writer holds it), and names its writer: this host's
// identity (boot id and host name), the pid, the process start time (/proc/<pid>/stat field 22)
// and a token. A lock is taken over only from a writer proven dead: same host identity, and
// the pid gone, a zombie, or alive with another start time (a reused pid). Age proves
// nothing: a slow live writer keeps its lock however old it is, and another host's lock, an
// older Genie's (`<pid> <uuid>`, no host named) or an unreadable one is never taken; the
// writer waits up to its limit, then refuses with a fixed sentence.
//
// Takeover is serialized by `<file>.lock.takeover`, made the same way: under it a taker reads
// the lock again, renames it to a unique name, checks the renamed file is the one it judged
// (by its whole content, which holds the token), and only then removes it. A takeover lock
// left by a dead taker is removed by the same rename-and-check, and one that turns out not to
// be what was judged is linked back, never removed.
import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, linkSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { hostname } from 'node:os';
import { historyLockUnproven, historyLocked } from './refusals.js';

export const LOCK_WAIT_MS = 5_000;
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

/** This host: its boot id and name, or null where the boot id cannot be read (not Linux). */
function thisHost() {
  try {
    const boot = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
    return boot === '' ? null : { boot, name: hostname() };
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
  return { v: 1, host: thisHost(), pid: process.pid, start: processStat(process.pid)?.start ?? null, token };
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
 * running), or `unknown` (another host, an older Genie's format, an unreadable lock, or no
 * host identity here).
 */
export function writerOf(text, here = thisHost()) {
  let lock;
  try {
    lock = JSON.parse(text);
  } catch {
    return 'unknown';
  }
  if (lock === null || typeof lock !== 'object' || lock.v !== 1) return 'unknown';
  if (!Number.isSafeInteger(lock.pid) || lock.pid <= 0 || typeof lock.token !== 'string') return 'unknown';
  if (here === null || lock.host?.boot !== here.boot || lock.host?.name !== here.name) return 'unknown';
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

/** Removes `path` only if it still holds exactly `seen`: rename aside, check, then unlink or link back. */
function removeJudged(path, seen) {
  const aside = `${path}.dead-${randomUUID()}`;
  try {
    renameSync(path, aside);
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
  if (readText(aside) === seen) {
    unlinkQuiet(aside);
    return true;
  }
  // Not the file that was judged: it goes back where it was, and is never removed here.
  try {
    linkSync(aside, path);
  } catch {}
  unlinkQuiet(aside);
  return false;
}

/** Releases `path` if it is still `mine`. */
function release(path, mine) {
  if (readText(path) === mine) unlinkQuiet(path);
}

/** Removes the lock `seen`, judged dead, under the takeover lock. True when it was removed. */
function takeOver(lock, seen, token) {
  const takeover = `${lock}.takeover`;
  const mine = JSON.stringify(lockOf(token));
  if (!create(takeover, mine, `${token}.t`)) {
    const held = readText(takeover);
    if (held !== null && writerOf(held) === 'dead') removeJudged(takeover, held);
    return false;
  }
  try {
    // Under the takeover lock no other taker removes a lock, and a dead writer releases none.
    return readText(lock) === seen && removeJudged(lock, seen);
  } finally {
    release(takeover, mine);
  }
}

/**
 * Runs `work` (synchronous) holding `<file>.lock`. Waits up to `waitMs` for a live or
 * uncheckable writer, then throws the fixed sentence that fits it.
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
    if (writer === 'dead' && takeOver(lock, seen, token)) continue;
    if (Date.now() >= until) throw new Error(writer === 'unknown' ? historyLockUnproven() : historyLocked());
    pause(POLL_MS);
  }
  try {
    return work();
  } finally {
    release(lock, mine);
  }
}
