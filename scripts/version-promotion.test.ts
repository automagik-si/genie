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

describe('version.yml version push', () => {
  const step =
    workflow.split('      - name: Atomically push the CI-bound dev release identity\n')[1]?.split('\n      # ')[0] ??
    '';
  const script = (step.split('        run: |\n')[1] ?? '').replace(/^ {10}/gm, '');

  /** Runs the step with a git whose push prints `refusal` and fails; without one it succeeds. */
  function push(refusal?: string): { code: number | null; out: string; output: string } {
    const root = mkdtempSync(join(tmpdir(), 'genie-version-push-'));
    try {
      const output = join(root, 'output');
      writeFileSync(output, '');
      writeFileSync(join(root, 'refusal'), refusal ?? '');
      writeFileSync(join(root, 'gh'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      const fail = refusal === undefined ? 'exit 0' : `cat '${join(root, 'refusal')}' >&2; exit 1`;
      writeFileSync(join(root, 'git'), `#!/bin/sh\n${fail}\n`, { mode: 0o755 });
      const run = spawnSync('bash', ['-c', script], {
        encoding: 'utf8',
        env: {
          PATH: `${root}:${process.env.PATH}`,
          GITHUB_OUTPUT: output,
          VERSION: '6.261225.9',
          SOURCE_SHA: 'a'.repeat(40),
          SOURCE_CI_RUN_ID: '1',
          TRIGGER_SHA: 'b'.repeat(40),
        },
      });
      return { code: run.status, out: run.stdout, output: readFileSync(output, 'utf8') };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  test('a push that lands starts the release', () => {
    const run = push();
    expect(run.code).toBe(0);
    expect(run.output).toContain('release_ready=true');
  });

  test('dev having moved on is a race: green, no release', () => {
    for (const reason of ['fetch first', 'non-fast-forward']) {
      const run = push(
        ` ! [rejected]        HEAD -> dev (${reason})\n ! [rejected]        v1 -> v1 (atomic push failed)\n`,
      );
      expect(run.code, reason).toBe(0);
      expect(run.out).toContain('release-race.next-tag-pin-skipped.detected');
      expect(run.output).toBe('');
    }
  });

  test('every other refusal is an error, never a quiet race', () => {
    const refusals: Array<[string, string]> = [
      ['release-version.tag-collision', ' ! [rejected]        v1 -> v1 (already exists)\n'],
      ['release-version.push_refused', 'remote: error: GH013: Repository rule violations found for refs/heads/dev.\n'],
      [
        'release-version.push_refused',
        'refusing to allow a GitHub App to create or update workflow without permission\n',
      ],
      ['release-version.push_refused', "fatal: unable to access 'https://github.com/': Could not resolve host\n"],
      ['release-version.push_refused', ''],
    ];
    for (const [code, refusal] of refusals) {
      const run = push(refusal);
      expect(run.code, refusal).toBe(1);
      expect(run.out).toContain(`::error ::${code}`);
      expect(run.output).toBe('');
    }
  });
});
