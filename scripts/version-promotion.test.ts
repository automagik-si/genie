import { afterEach, describe, expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * A squashed dev→main promotion (#3303) got no stable tag: its message lists every squashed
 * commit, `[auto-version]` bumps included, and the job refused any message containing that marker.
 */
const read = (name: string) => readFileSync(join(import.meta.dir, '..', '.github', 'workflows', name), 'utf8');
const workflow = read('version.yml');
const jobIf = workflow.split('    if: >-\n')[1]?.split('    # ')[0] ?? '';

/** The message conditions of the job's `if`, evaluated as GitHub does (both functions ignore case). */
function admits(message: string): boolean {
  const rule = /!(contains|startsWith)\(github\.event\.workflow_run\.head_commit\.message, '([^']+)'\)/g;
  const rules = [...jobIf.matchAll(rule)];
  expect(rules.length).toBe(2);
  const text = message.toLowerCase();
  return rules.every(([, fn, needle]) =>
    fn === 'contains' ? !text.includes(needle.toLowerCase()) : !text.startsWith(needle.toLowerCase()),
  );
}

describe('version.yml job condition', () => {
  test('a squashed promotion that lists version and manifest commits is admitted', () => {
    const message = [
      'chore: rolling promotion dev -> main (#3303)',
      '',
      '* chore(version): bump to 6.261115.1 [auto-version]',
      '* chore(release): advance eligible manifests (dev) → v6.261115.1 [release-manifest]',
    ].join('\n');
    expect(admits(message)).toBe(true);
  });

  test('its own version and manifest commits never trigger it, by the text the workflows write', () => {
    const written = [workflow, read('release-publish.yml')].map(
      (source) => /git commit [^"\n]*-m "(chore\([^"]+)"/.exec(source)?.[1] ?? '',
    );
    expect(written[0]).toContain('[auto-version]');
    expect(written[1]).toContain('[release-manifest]');
    for (const message of written) expect(admits(message)).toBe(false);
  });
});

describe('version.yml promotion check', () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  const step =
    workflow.split('      - name: Verify dev promotion (main no-bump path)\n')[1]?.split('\n      - ')[0] ?? '';
  const script = (step.split('        run: |\n')[1] ?? '').replace(/^ {10}/gm, '');

  const config = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'gc.auto=0'];
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', [...config, ...args], { cwd, encoding: 'utf8' }).trim();

  /**
   * Squashes `head` onto main as PR #7, as GitHub does: one commit, one parent, and the PR's
   * head kept at refs/pull/7/head. `devMovesOn` adds a dev commit before the check runs.
   */
  function promoted(options: { head: 'dev' | 'docs'; devMovesOn?: boolean; subject?: string }): string {
    const root = mkdtempSync(join(tmpdir(), 'genie-promotion-'));
    roots.push(root);
    const origin = join(root, 'origin');
    const repo = join(root, 'repo');
    mkdirSync(origin);
    const commit = (file: string, message: string) => {
      writeFileSync(join(origin, file), `${message}\n`);
      git(origin, 'add', '-A');
      git(origin, 'commit', '-q', '-m', message);
    };
    git(origin, 'init', '-q', '-b', 'main');
    commit('base.txt', 'base');
    git(origin, 'switch', '-q', '-c', 'dev');
    commit('dev.txt', 'dev work');
    git(origin, 'switch', '-q', '-c', 'docs', 'main');
    commit('docs.txt', 'docs work');
    git(origin, 'update-ref', 'refs/pull/7/head', options.head);
    git(origin, 'switch', '-q', 'main');
    git(origin, 'merge', '-q', '--squash', options.head);
    git(origin, 'commit', '-q', '-m', options.subject ?? 'chore: rolling promotion dev -> main (#7)');
    if (options.devMovesOn) {
      git(origin, 'switch', '-q', 'dev');
      commit('later.txt', 'dev moves on');
      git(origin, 'switch', '-q', 'main');
    }
    git(root, 'clone', '-q', origin, repo);
    const output = join(root, 'output');
    writeFileSync(output, '');
    const run = spawnSync('bash', ['-e', '-c', script], {
      cwd: repo,
      encoding: 'utf8',
      env: { ...process.env, GITHUB_OUTPUT: output },
    });
    expect(run.status).toBe(0);
    return readFileSync(output, 'utf8').trim();
  }

  test('a squashed dev is a promotion, also after dev moved on', () => {
    expect(promoted({ head: 'dev' })).toBe('promoted=true');
    expect(promoted({ head: 'dev', devMovesOn: true })).toBe('promoted=true');
  });

  test('another branch squashed onto main is not, whatever its title says', () => {
    expect(promoted({ head: 'docs' })).toBe('promoted=false');
    expect(promoted({ head: 'docs', subject: 'docs: links (#7)' })).toBe('promoted=false');
  });

  test('a subject with no PR number, or one GitHub does not have, falls back to the files', () => {
    for (const subject of ['promote dev', 'promote dev (#8)']) {
      expect(promoted({ head: 'dev', subject })).toBe('promoted=true');
      expect(promoted({ head: 'dev', devMovesOn: true, subject })).toBe('promoted=false');
    }
  });
});
