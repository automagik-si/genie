import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The condition with which release-publish.yml calls a refused push of the channel files forbidden. */
const lines = readFileSync(join(import.meta.dir, '../.github/workflows/release-publish.yml'), 'utf8').split('\n');
const from = lines.findIndex((line) => line.includes('if ! grep -qE "cannot lock ref'));
const condition = lines
  .slice(from, from + 2)
  .join('\n')
  .replace(/^\s*if /, '')
  .replace(/; then$/, '');
const forbidden = (message: string) =>
  spawnSync('bash', ['-c', condition], { env: { ...process.env, push_output: message } }).status === 0;

test('the branch moving during the push is tried again, a missing permission is not', () => {
  expect(from).toBeGreaterThan(0);
  const race = `remote: error: cannot lock ref 'refs/heads/dev': is at ${'a'.repeat(40)} but expected ${'b'.repeat(40)}`;
  expect(forbidden(`${race}\n ! [remote rejected] HEAD -> dev (failed to update ref)`)).toBe(false);
  expect(forbidden(' ! [remote rejected] HEAD -> dev (incorrect old value provided)')).toBe(false);
  expect(forbidden(' ! [rejected] HEAD -> dev (fetch first)')).toBe(false);
  expect(forbidden(' ! [remote rejected] HEAD -> dev (push declined due to repository rule violations)')).toBe(true);
  expect(forbidden("cannot lock ref 'refs/heads/dev': Unable to create 'dev.lock' [remote rejected]")).toBe(true);
  expect(forbidden('remote: Permission to o/r.git denied to app[bot].')).toBe(true);
});
