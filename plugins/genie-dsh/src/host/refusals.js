// The fixed sentences a refused grant or an unreturned wish answers with (deliverables 2, 4,
// 6). Git's own text never goes into one: only names Genie chose (the project, the remote's
// name, the base, a branch), an exit code and hex object ids. tests/copy-isolation/sentences.tsv
// holds each one with the case labels in place of the values.

const short = (sha) => (typeof sha === 'string' && sha !== '' ? sha.slice(0, 12) : 'unknown');

export const localShallowOrPartial = (project) =>
  `The project ${project} is a shallow (or partial) clone with no remote, so Genie cannot copy its history. Run git fetch --unshallow (or git fetch --refetch) there, or add its remote, then ask again.`;

export const baseIncomplete = (base, sha, remote) =>
  `The base ${base} (${short(sha)}) came without its full history, so Genie did not start the wish: ${remote} is itself shallow or partial. Give it the full history, or bind the project to a complete remote, then ask again.`;

export const storeMissingObject = (project, oid) =>
  `Genie's object store for ${project} is missing ${oid}, so Genie did not start the wish. Ask again; if it repeats, report it.`;

export const remoteLacksObject = (base, remote, oid) =>
  `Genie could not copy refs/heads/${base} from ${remote}: the remote's ${base} does not hold ${oid}, so Genie did not start the wish. Repair ${base} on ${remote}, or bind the project to a complete remote, then ask again.`;

export const givenMissingObject = (project, branch, oid) =>
  `The project's branch ${branch} is missing ${oid}, so Genie did not start the wish. Run git -C ${project} fsck --connectivity-only refs/heads/${branch} to see what is broken, repair it, then ask again.`;

export const fetchOther = (base, remote, code, project) =>
  `Genie could not fetch refs/heads/${base} from ${remote} (git exited ${code}), so Genie did not start the wish. Run git fetch ${remote} ${base} in ${project} to see git's own message, then ask again.`;

export const missingUnknown = (base, remote, oid, project) =>
  `The base ${base} came with ${oid ?? 'an object'} missing, and Genie could not tell whether ${remote} or its own object store lacks it, so Genie did not start the wish. Run git fetch ${remote} ${base} in ${project} to see git's own message, then ask again.`;

export const localCopyFailed = (project, code) =>
  `Genie could not copy the HEAD of ${project} into its object store (git exited ${code}), so Genie did not start the wish. Run git -C ${project} fsck --connectivity-only to see what is broken, then ask again.`;

// A path as one POSIX shell word: the copy folder is shown (its recovery needs it) and its
// command has to work as copied, spaces and all.
const shellWord = (text) => `'${String(text).replaceAll("'", "'\\''")}'`;

const bringBy = (folder, branch) =>
  `Bring it back with git -C <a checkout that has the history> fetch ${shellWord(folder)} ${branch}:${branch}.`;

/**
 * Why a wish branch stayed in its copy (deliverable 6): the branch, the copy, the reason, the
 * safe command. For a root the project lacks: with no remote (`noRemote`) the sentence says
 * so; with a remote, it says the remote did not serve that history only on the probe's proof
 * (`proven`: the remote refused that very object, which shows it was not served, not that it is
 * absent); otherwise it says only that Genie could not fetch that history.
 */
export function notBroughtBack({ branch, folder, reason, root, proven = true, noRemote = false, sha, code }) {
  const why =
    reason === 'root'
      ? noRemote
        ? `it is built on ${root}, which the project does not have, and the project has no remote to fetch it from`
        : proven
          ? `it is built on ${root}, which the project does not have, and its remote did not serve that history`
          : `it is built on ${root}, and Genie could not fetch that history into the project`
      : reason === 'moved'
        ? `the project's ${branch} moved to ${sha}`
        : `git exited ${code ?? 'without a code'} and the project's ${branch} is not the copy's`;
  return `${branch} is in its copy ${folder}, not brought back: ${why}. ${bringBy(folder, branch)}`;
}

/** genie.json is being written by another live writer on this host and stayed locked. */
export const historyLocked = () =>
  "Genie's wish history for this team is locked by another writer, so Genie did not change it. Ask again; if it repeats, close the other app using this team.";

/**
 * genie.json's lock names a writer Genie cannot check (another host, container or PID
 * namespace, another lock format, an older Genie); approved (owner and reviewer, round 3).
 */
export const historyLockUnproven = () =>
  "Genie's wish history for this team is locked by a writer Genie cannot check (on another computer, in another container, or an older Genie), so Genie did not change it. The lock is the file genie.json.lock beside this team's genie.json. Only after you have stopped all Genie writers for this team on every computer and confirmed none can restart, remove the stale lock. If you cannot confirm this, leave it in place.";

/** genie.json.lock.takeover was left by a taker that died, or one Genie cannot check; the owner's text (round 3). */
export const historyTakeoverOrphaned = () =>
  "Genie could not safely recover the takeover lock for this team's wish history, so it did not change the history. The lock is genie.json.lock.takeover, beside this team's genie.json. Only after you have stopped all Genie writers for this team on every computer and in every container, and confirmed none can restart, remove that file. If you cannot confirm this, leave it in place.";
