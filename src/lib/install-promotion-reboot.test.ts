/**
 * A pending install transaction must still be recoverable after a reboot renumbered the volume.
 * The journal records each object's `device`, and `digest` hashes it for every node.
 *
 * A test cannot renumber a volume, so `reboot` does the equivalent: it rewrites the journal to what
 * an earlier boot, on another device number, would have recorded for the same objects. The digest is
 * computed here, not by the code under test.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import {
  INSTALL_PAYLOAD_MEMBERS,
  InstallPromotionInterruptedError,
  type InstallPromotionRenameEvent,
  promoteStagedInstall,
  recoverPendingInstallPromotions,
} from './install-promotion.js';
import { inspectPhysicalPath } from './install-transaction.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function writePayload(directory: string, version: string): void {
  for (const name of INSTALL_PAYLOAD_MEMBERS) {
    if (name !== 'genie' && name !== 'VERSION' && name !== 'LICENSE') mkdirSync(join(directory, name), { mode: 0o755 });
  }
  writeFileSync(join(directory, 'plugins', 'generation.txt'), `${version}\n`, { mode: 0o644 });
  writeFileSync(join(directory, 'LICENSE'), `license ${version}\n`, { mode: 0o644 });
  writeFileSync(join(directory, 'VERSION'), `${version}\n`, { mode: 0o644 });
  writeFileSync(join(directory, 'genie'), `#!/bin/sh\necho genie ${version}\n`);
  chmodSync(join(directory, 'genie'), 0o755);
}

function makeHost() {
  const home = mkdtempSync(join(tmpdir(), 'genie-reboot-'));
  roots.push(home);
  const bin = join(home, 'bin');
  mkdirSync(bin, { mode: 0o700 });
  writePayload(bin, '1.0.0');
  const stage = (name: string, version: string) => {
    const staging = join(bin, `.install-staging-${name}`);
    mkdirSync(staging, { mode: 0o700 });
    writePayload(staging, version);
    return staging;
  };
  return { home, bin, stage };
}

type Host = ReturnType<typeof makeHost>;
type Stop = (event: InstallPromotionRenameEvent) => boolean;

const promote = (host: Host, name: string, version: string, stop?: Stop) =>
  promoteStagedInstall({
    genieHome: host.home,
    stagingRoot: host.stage(name, version),
    expectedVersion: version,
    verifyVersion: () => undefined,
    dependencies: { interruptAfterRename: stop },
  });

const recover = (host: Host, stop?: Stop) =>
  recoverPendingInstallPromotions({ genieHome: host.home, dependencies: { interruptAfterRename: stop } });

const pending = (host: Host) => readdirSync(host.home).filter((name) => /^\.install-transaction-[0-9a-f]/.test(name));

/** Run `action` interrupted after its n-th rename (from 1); false when it has fewer renames. */
function interrupted(n: number, action: (stop: Stop) => unknown, seen: string[] = []): boolean {
  let count = 0;
  try {
    action((event) => {
      if (++count !== n) return false;
      seen.push(`${event.operation}${event.member === null ? '' : ` ${event.member}`}`);
      return true;
    });
    return false;
  } catch (error) {
    if (!(error instanceof InstallPromotionInterruptedError)) throw error;
    return true;
  }
}

const at = (operation: string, member: string) => (event: InstallPromotionRenameEvent) =>
  event.operation === operation && event.member === member;

function stopAt(host: Host, operation: string, member: string): void {
  expect(() => promote(host, 'first', '2.0.0', at(operation, member))).toThrow(InstallPromotionInterruptedError);
}

function digestAs(path: string, device: string): string {
  const hash = createHash('sha256');
  const visit = (node: string, name: string): void => {
    const stat = lstatSync(node, { bigint: true });
    const kind = stat.isFile() ? 'file' : stat.isDirectory() ? 'directory' : 'symlink';
    hash.update(`${name}\0${kind}\0`);
    hash.update(
      `${device}\0${stat.ino}\0${stat.mode}\0${stat.uid}\0${stat.gid}\0${stat.nlink}\0${stat.size}\0${stat.mtimeNs}\0`,
    );
    if (kind === 'file') {
      hash.update(`${name}\0bytes\0`);
      hash.update(readFileSync(node));
    } else if (kind === 'symlink') hash.update(`${name}\0target\0${readlinkSync(node)}\0`);
    else {
      for (const child of readdirSync(node).sort((a, b) => a.localeCompare(b))) {
        visit(join(node, child), `${name}/${child}`);
      }
    }
  };
  visit(path, '.');
  return hash.digest('hex');
}

const journalPath = (host: Host) => join(host.home, pending(host)[0] as string, 'journal.json');

/** Rewrite the pending journal as the boot that numbered the volume `current + boot` wrote it. */
function reboot(host: Host, boot = 1): void {
  const path = journalPath(host);
  const transaction = join(path, '..');
  const journal = JSON.parse(readFileSync(path, 'utf8'));
  const device = String(lstatSync(transaction, { bigint: true }).dev + BigInt(boot));
  const previous = join(journal.liveRoot, '.previous', `genie-prior-${journal.transactionId}`);
  for (const member of journal.members) {
    const places = [
      join(journal.stagingRoot, member.name),
      join(journal.liveRoot, member.name),
      join(transaction, 'prior', member.name),
      ...(member.name === 'genie' ? [previous] : []),
    ];
    for (const identity of [member.incoming, member.prior]) {
      if (!identity) continue;
      const object = places.find(
        (place) => existsSync(place) && String(lstatSync(place, { bigint: true }).ino) === identity.inode,
      );
      if (object === undefined) throw new Error(`no object for ${member.name}`);
      Object.assign(identity, { device, digest: digestAs(object, device) });
    }
  }
  writeFileSync(path, `${JSON.stringify(journal)}\n`);
}

/**
 * Every object under the host with its inode: what a refusal must leave as it found it. The receipt
 * log is not an object; a refusal on an unrenumbered journal appends to it, as before.
 */
function tree(host: Host): string[] {
  const found: string[] = [];
  const visit = (node: string): void => {
    const stat = lstatSync(node);
    if (!node.includes('/receipts/')) found.push(`${relative(host.home, node)}:${stat.ino}`);
    if (stat.isDirectory()) for (const child of readdirSync(node).sort()) visit(join(node, child));
  };
  visit(host.home);
  return found;
}

function expectRefusal(host: Host): void {
  const before = tree(host);
  const [transaction] = pending(host);
  expect(() => recover(host)).toThrow(wayOutOf(host, transaction as string));
  expect(tree(host)).toEqual(before);
}

const wayOutOf = (host: Host, transaction: string) =>
  `${join(host.home, transaction)}. Move that folder out of ${host.home} (do not delete it: it holds what remains of the previous install), then rerun install.sh.`;

/** Every point of `interrupt` that leaves a journal pending, each followed by a reboot. */
function sweep(interrupt: (host: Host, n: number, seen: string[]) => boolean) {
  const failed: string[] = [];
  let points = 0;
  for (let n = 1; ; n++) {
    const host = makeHost();
    const seen: string[] = [];
    if (!interrupt(host, n, seen)) return { points, failed };
    if (pending(host).length === 0) continue;
    points++;
    reboot(host);
    try {
      recover(host);
      expect(readFileSync(join(host.bin, 'VERSION'), 'utf8')).toBe('1.0.0\n');
      promote(host, 'next', '3.0.0');
    } catch (error) {
      failed.push(`${n}. after ${seen.at(-1)}: ${(error as Error).message}`);
    }
  }
}

/** A promotion stopped right after `genie` went live, so a recovery has the whole way back to do. */
const stopAfterPublishingGenie = (host: Host) => stopAt(host, 'publish-incoming', 'genie');

describe('recovery after a reboot renumbered the volume', () => {
  test('every point of an interrupted promotion recovers', () => {
    const { points, failed } = sweep((host, n, seen) =>
      interrupted(n, (stop) => promote(host, 'first', '2.0.0', stop), seen),
    );
    expect(failed).toEqual([]);
    expect(points).toBe(37);
  }, 120_000);

  test('every point of an interrupted recovery recovers', () => {
    const { points, failed } = sweep((host, n, seen) => {
      stopAfterPublishingGenie(host);
      return interrupted(n, (stop) => recover(host, stop), seen);
    });
    expect(failed).toEqual([]);
    expect(points).toBe(34);
  }, 120_000);

  test('a recovery interrupted after one reboot finishes after another, leaving the journal as written', () => {
    let points = 0;
    for (let n = 1; ; n++) {
      const host = makeHost();
      stopAfterPublishingGenie(host);
      reboot(host, 1);
      if (!interrupted(n, (stop) => recover(host, stop))) break;
      if (pending(host).length === 0) continue;
      points++;
      // The recovery that ran wrote nothing into the journal, so one boot's numbers are all it holds.
      const journal = JSON.parse(readFileSync(journalPath(host), 'utf8'));
      const devices = journal.members.flatMap((member: { incoming: { device: string }; prior: { device: string } }) => [
        member.incoming.device,
        member.prior.device,
      ]);
      expect(new Set(devices).size).toBe(1);
      reboot(host, 2);
      const bytes = readFileSync(journalPath(host));
      const [transaction] = pending(host);
      recover(host);
      expect(
        readFileSync(join(host.home, '.install-history', `${transaction?.slice(21)}.rolledback`, 'journal.json')),
      ).toEqual(bytes);
      expect(readFileSync(join(host.bin, 'VERSION'), 'utf8')).toBe('1.0.0\n');
    }
    expect(points).toBeGreaterThan(30);
  }, 120_000);
});

describe('what a renumbered recovery still refuses, moving nothing', () => {
  /** Flip one byte in place: same inode, size and mtime. */
  function flip(path: string): void {
    const stat = lstatSync(path);
    const bytes = readFileSync(path);
    bytes[0] = (bytes[0] as number) ^ 1;
    writeFileSync(path, bytes);
    utimesSync(path, stat.atime, stat.mtime);
  }
  /** The same bytes, mode and mtime under a new inode. */
  function replace(path: string): void {
    const stat = lstatSync(path);
    copyFileSync(path, `${path}.copy`);
    chmodSync(`${path}.copy`, stat.mode & 0o777);
    utimesSync(`${path}.copy`, stat.atime, stat.mtime);
    renameSync(`${path}.copy`, path);
  }
  const transactionOf = (host: Host) => join(host.home, pending(host)[0] as string);

  test.each<[string, (host: Host) => void]>([
    ['a changed byte in a published member', (host) => flip(join(host.bin, 'LICENSE'))],
    ['a changed byte in a captured prior member', (host) => flip(join(transactionOf(host), 'prior', 'LICENSE'))],
    ['a changed byte deep inside a member directory', (host) => flip(join(host.bin, 'plugins', 'generation.txt'))],
    ['a replaced inode', (host) => replace(join(host.bin, 'genie'))],
    ['a foreign file in a member directory', (host) => writeFileSync(join(host.bin, 'skills', 'foreign'), 'x')],
    [
      'mixed recorded devices',
      (host) => {
        const journal = JSON.parse(readFileSync(journalPath(host), 'utf8'));
        journal.members[0].incoming.device = `${journal.members[0].incoming.device}0`;
        writeFileSync(journalPath(host), `${JSON.stringify(journal)}\n`);
      },
    ],
  ])('%s', (_case, tamper) => {
    const host = makeHost();
    stopAfterPublishingGenie(host);
    reboot(host);
    tamper(host);
    expectRefusal(host);
  });

  test('a foreign file where a captured member belongs', () => {
    const host = makeHost();
    stopAt(host, 'capture-prior', 'genie');
    reboot(host);
    writeFileSync(join(host.bin, 'genie'), 'foreign');
    expectRefusal(host);
    expect(readFileSync(join(host.bin, 'genie'), 'utf8')).toBe('foreign');
  });

  test.each<[string, (host: Host) => string]>([
    [
      'an unreadable journal',
      (host) => {
        writeFileSync(journalPath(host), 'not json');
        return pending(host)[0] as string;
      },
    ],
    [
      'a malformed transaction name',
      (host) => {
        renameSync(join(host.home, pending(host)[0] as string), join(host.home, '.install-transaction-damaged'));
        return '.install-transaction-damaged';
      },
    ],
  ])('%s is refused with the same way out', (_case, damage) => {
    const host = makeHost();
    stopAfterPublishingGenie(host);
    const transaction = damage(host);
    expect(() => recover(host)).toThrow(wayOutOf(host, transaction));
  });

  test('a node on another volume than the transaction folder', () => {
    const host = makeHost();
    const current = lstatSync(host.home, { bigint: true }).dev;
    expect(() => inspectPhysicalPath(join(host.bin, 'genie'), { recorded: '1', current: current + 1n })).toThrow(
      'another volume',
    );
    expect(inspectPhysicalPath(join(host.bin, 'genie'), { recorded: '1', current })?.device).toBe('1');
  });
});
