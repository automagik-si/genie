import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FailurePoint } from './update-temp-root.child.js';

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const CASES: Array<[FailurePoint, string]> = [
  ['download', 'injected download failure'],
  ['extraction', 'tar -xzpf'],
  ['verification', 'exact descriptor bytes'],
  ['admission', 'staged Genie binary version does not match'],
  ['promotion', 'the exact prior generation was restored'],
];

function disposableHost() {
  const root = mkdtempSync(join(tmpdir(), 'genie-temp-root-case-'));
  roots.push(root);
  const temp = join(root, 'tmp');
  const genieHome = join(root, 'home');
  for (const directory of [temp, genieHome, join(genieHome, 'bin')]) {
    mkdirSync(directory, { mode: 0o700 });
    chmodSync(directory, 0o700);
  }
  const update = (point: FailurePoint) => {
    const child = spawnSync(process.execPath, [join(import.meta.dir, 'update-temp-root.child.ts'), point], {
      env: { ...process.env, HOME: root, GENIE_HOME: genieHome, TMPDIR: temp },
      encoding: 'utf8',
      timeout: 60_000,
    });
    const { status, stdout, stderr } = child;
    return { status, stdout, stderr, output: `${stdout}\n${stderr}` };
  };
  const leftovers = () => readdirSync(temp).filter((name) => name.startsWith('genie-update-'));
  return { genieHome, update, leftovers };
}

describe('a failed update removes its private temp folder', () => {
  test.each(CASES)(
    'after a %s failure, keeping the original error',
    (point, message) => {
      const host = disposableHost();

      const { status, output } = host.update(point);

      expect(output).toContain('Update failed:');
      expect(output).toContain(message);
      expect(status).toBe(1);
      expect(host.leftovers()).toEqual([]);
    },
    90_000,
  );
});

describe('a successful update', () => {
  test('prints a backup cleanup warning on stderr, not stdout', () => {
    const host = disposableHost();
    const previous = join(host.genieHome, 'bin', '.previous');
    mkdirSync(previous, { mode: 0o700 });
    // Three backups no journal explains: the prune keeps them all and says so.
    for (const digit of ['1', '2', '3']) {
      writeFileSync(join(previous, `genie-prior-${digit.repeat(8)}-1111-4111-8111-111111111111`), 'old');
    }

    const { status, stdout, stderr } = host.update('none');

    expect(status).toBe(0);
    expect(stderr).toContain('kept every prior binary backup');
    expect(stdout).not.toContain('kept every prior binary backup');
  }, 90_000);

  test('keeps only the two newest prior binaries and no temp folder', () => {
    const host = disposableHost();

    for (let run = 0; run < 4; run++) expect(host.update('none').status).toBe(0);

    expect(readdirSync(join(host.genieHome, 'bin', '.previous'))).toHaveLength(2);
    expect(host.leftovers()).toEqual([]);
  }, 180_000);
});
