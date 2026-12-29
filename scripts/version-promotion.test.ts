import { afterEach, describe, expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * A squashed pull request (#3303) got no version: its message lists every squashed commit,
 * `[auto-version]` bumps included, and the job refused any message containing that marker.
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
  test('a squashed pull request that lists version and manifest commits is admitted', () => {
    const message = [
      'chore: bring the hotfix branch back (#3303)',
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
      ['release-version.tag-collision', "remote: error: cannot lock ref 'refs/tags/v6.261225.9': reference exists\n"],
      ['release-version.push_refused', "error: cannot lock ref 'refs/heads/dev': Unable to create 'dev.lock'\n"],
    ];
    for (const [code, refusal] of refusals) {
      const run = push(refusal);
      expect(run.code, refusal).toBe(1);
      expect(run.out).toContain(`::error ::${code}`);
      expect(run.output).toBe('');
    }
  });
});

const config = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'gc.auto=0'];
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', [...config, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function put(repo: string, file: string, text: string, message: string): string {
  mkdirSync(dirname(join(repo, file)), { recursive: true });
  writeFileSync(join(repo, file), text);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', message);
  return git(repo, 'rev-parse', 'HEAD');
}

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A bare origin whose dev holds one commit of work, and a clone to write to it. */
function repository(): { root: string; origin: string; writer: string; work: string } {
  const root = mkdtempSync(join(tmpdir(), 'genie-one-branch-'));
  roots.push(root);
  const origin = join(root, 'origin.git');
  const writer = join(root, 'writer');
  git(root, 'init', '-q', '--bare', '-b', 'dev', origin);
  git(root, 'clone', '-q', origin, writer);
  git(writer, 'switch', '-q', '-C', 'dev');
  put(writer, '.well-known/v2/latest.json', '{"version":"6.261227.1"}\n', 'chore: channel files');
  const work = put(writer, 'package.json', '{\n  "version": "6.261229.1"\n}\n', 'feat: work');
  git(writer, 'push', '-q', 'origin', 'dev');
  return { root, origin, writer, work };
}

/** The `run` of the step called `name`, with a `gh` on PATH that prints what `gh` maps its URL to. */
function runStep(
  source: string,
  name: string,
  cwd: string,
  env: Record<string, string>,
  gh: Record<string, string> = {},
) {
  const parsed = Bun.YAML.parse(source) as { jobs: Record<string, { steps?: Array<{ name?: string; run?: string }> }> };
  const step = Object.values(parsed.jobs)
    .flatMap((job) => job.steps ?? [])
    .find((entry) => entry.name === name);
  if (step?.run === undefined) throw new Error(`no step ${name}`);
  const bin = mkdtempSync(join(tmpdir(), 'genie-one-branch-bin-'));
  roots.push(bin);
  const cases = Object.entries(gh).map(([url, answer]) => `*'${url}'*) echo '${answer}' ;;`);
  writeFileSync(
    join(bin, 'gh'),
    `#!/bin/sh\n[ "$1" = auth ] && exit 0\ncase "$*" in\n${cases.join('\n')}\n*releases*) exit 1 ;;\nesac\n`,
    { mode: 0o755 },
  );
  const output = join(bin, 'output');
  writeFileSync(output, '');
  const identity = {
    GIT_AUTHOR_NAME: 't',
    GIT_AUTHOR_EMAIL: 't@t',
    GIT_COMMITTER_NAME: 't',
    GIT_COMMITTER_EMAIL: 't@t',
  };
  const run = spawnSync('bash', ['-e', '-c', step.run], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      ...identity,
      PATH: `${bin}:${process.env.PATH}`,
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: output,
      ...env,
    },
  });
  return { code: run.status, out: run.stdout, err: run.stderr, output: readFileSync(output, 'utf8') };
}

describe('version.yml when dev moved on after the CI run', () => {
  const VERSION = '6.261229.9';

  /** Makes the version child of `work` in a fresh clone, lets `land` change dev, then runs the push step. */
  function release(land: (writer: string) => void, hook?: string) {
    const { root, origin, writer, work } = repository();
    const runner = join(root, 'runner');
    git(root, 'clone', '-q', origin, runner);
    git(runner, 'checkout', '-q', '--detach', work);
    const child = put(
      runner,
      'package.json',
      `{\n  "version": "${VERSION}"\n}\n`,
      `chore(version): bump to ${VERSION} [auto-version]`,
    );
    git(runner, 'tag', `v${VERSION}`);
    land(writer);
    const landed = git(writer, 'rev-parse', 'HEAD');
    if (landed !== work) git(writer, 'push', '-q', 'origin', 'dev');
    if (hook !== undefined) writeFileSync(join(origin, 'hooks', 'pre-receive'), hook, { mode: 0o755 });
    const run = runStep(workflow, 'Atomically push the CI-bound dev release identity', runner, {
      VERSION,
      SOURCE_SHA: child,
      SOURCE_CI_RUN_ID: '1',
      TRIGGER_SHA: work,
    });
    return { ...run, origin, child, landed, tags: git(origin, 'tag', '--list'), work };
  }
  const channelFiles = (writer: string) =>
    put(
      writer,
      '.well-known/v2/dev.json',
      '{"version":"6.261229.8"}\n',
      'chore(release): advance eligible manifests (dev) → v6.261229.8 [release-manifest]',
    );

  test('nothing landed: the version commit is the new dev', () => {
    const run = release(() => {});
    expect(run.code).toBe(0);
    expect(git(run.origin, 'rev-parse', 'dev')).toBe(run.child);
  });

  test('only channel files landed: the release goes out, and dev holds both', () => {
    const run = release(channelFiles);
    expect(run.code, run.err).toBe(0);
    expect(run.output).toContain('release_ready=true');
    expect(run.output).toContain(`source_sha=${run.child}`);
    // The tag is still the version-only child of the commit that passed CI.
    expect(git(run.origin, 'rev-parse', `v${VERSION}`)).toBe(run.child);
    expect(git(run.origin, 'rev-parse', `v${VERSION}^`)).toBe(run.work);
    expect(git(run.origin, 'rev-parse', 'dev^1', 'dev^2').split('\n')).toEqual([run.landed, run.child]);
    expect(git(run.origin, 'show', 'dev:package.json')).toContain(VERSION);
    expect(git(run.origin, 'show', 'dev:.well-known/v2/dev.json')).toContain('6.261229.8');
    // CI of this commit must not start another release.
    const message = git(run.origin, 'show', '-s', '--format=%B', 'dev');
    expect(admits(message)).toBe(false);
    expect(message.split('\n')[0].length).toBeLessThanOrEqual(100);
  });

  test('an empty commit landed: it brings no CI run, so the release goes out', () => {
    const run = release((writer) => git(writer, 'commit', '-q', '--allow-empty', '-m', 'chore: again'));
    expect(run.code, run.err).toBe(0);
    expect(run.output).toContain('release_ready=true');
    expect(git(run.origin, 'rev-parse', `v${VERSION}`)).toBe(run.child);
    expect(git(run.origin, 'rev-parse', 'dev^1', 'dev^2').split('\n')).toEqual([run.landed, run.child]);
  });

  test('dev moves while the server takes the push: a race, not a used number', () => {
    // The hook runs after the server has told the pusher where dev is.
    const hook = `#!/bin/sh
unset GIT_QUARANTINE_PATH GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES
[ -e moved ] && exit 0
touch moved
new=$(git -c user.name=t -c user.email=t@t commit-tree 'dev^{tree}' -p dev -m 'chore: again')
git update-ref refs/heads/dev "$new"
`;
    const run = release(() => {}, hook);
    expect(run.code, run.out + run.err).toBe(0);
    expect(run.err).toContain("cannot lock ref 'refs/heads/dev'");
    expect(run.output).toContain('release_ready=true');
    expect(git(run.origin, 'rev-parse', 'dev^2')).toBe(run.child);
  });

  test('other work landed, alone or with channel files: its own CI run releases, this one gives up', () => {
    const work = (writer: string) => put(writer, 'src/a.ts', 'export {};\n', 'feat: more work');
    const mixed = (writer: string) => {
      channelFiles(writer);
      return work(writer);
    };
    const merged = (writer: string) => {
      git(writer, 'switch', '-q', '-c', 'side');
      work(writer);
      git(writer, 'switch', '-q', 'dev');
      channelFiles(writer);
      git(writer, 'merge', '-q', '--no-ff', '-m', 'Merge side', 'side');
    };
    const besideThem = (writer: string) => put(writer, '.well-known/v2/dev.json.bak', 'x\n', 'chore: other file');
    // More names than a pipe holds: grep -q must not cut the list off and call it empty.
    const huge = (writer: string) => {
      mkdirSync(join(writer, 'many'));
      for (let i = 0; i < 4000; i++) writeFileSync(join(writer, 'many', `${i}-${'x'.repeat(40)}.txt`), '');
      return work(writer);
    };
    for (const land of [work, mixed, merged, besideThem, huge]) {
      const run = release(land);
      expect(run.code, run.err).toBe(0);
      expect(run.out).toContain('release-race.next-tag-pin-skipped.detected');
      expect(run.output).toBe('');
      expect(run.tags).toBe('');
      expect(git(run.origin, 'rev-parse', 'dev')).toBe(run.landed);
    }
  });

  test('a push of only the channel files starts no CI run, so it cancels none', () => {
    const on = (Bun.YAML.parse(read('ci.yml')) as { on: { push: Record<string, string[]> } }).on;
    expect(on.push).toEqual({
      branches: ['dev'],
      'paths-ignore': ['.well-known/v2/latest.json', '.well-known/v2/dev.json'],
    });
  });
});

describe('stable-tag.yml', () => {
  const stable = read('stable-tag.yml');
  const today = () => new Date().toISOString().slice(2, 10).replaceAll('-', '');
  const release = (version: string) => `releases/tags/v${version} `;

  function channels(repo: string, latest: string, dev: string) {
    writeFileSync(join(repo, '.well-known/v2/latest.json'), `{"version":"${latest}"}\n`);
    put(repo, '.well-known/v2/dev.json', `{"version":"${dev}"}\n`, 'chore(release): advance eligible manifests');
  }

  /** A dev release v6.261229.2: a version commit on `work`, tagged and on dev. */
  function published() {
    const repo = repository();
    const child = put(
      repo.writer,
      'package.json',
      '{\n  "version": "6.261229.2"\n}\n',
      'chore(version): bump to 6.261229.2 [auto-version]',
    );
    git(repo.writer, 'tag', 'v6.261229.2');
    // The stable release of before the switch: its commit is on main, not on dev.
    const main = git(repo.writer, 'commit-tree', `${repo.work}^{tree}`, '-m', 'chore: promotion');
    git(repo.writer, 'tag', 'v6.261227.1', main);
    channels(repo.writer, '6.261227.1', '6.261229.2');
    git(repo.writer, 'push', '-q', 'origin', 'dev', '--tags');
    return { ...repo, child, head: git(repo.writer, 'rev-parse', 'HEAD') };
  }
  const run = (cwd: string, version: string, gh: Record<string, string>) =>
    runStep(
      stable,
      'Tag the commit of a published dev release with a fresh version',
      cwd,
      {
        REPO: 'o/r',
        DEV_VERSION: version,
      },
      gh,
    );

  test('tags the commit of the dev release with the next number and prints the exact command', () => {
    const { origin, writer, child, head } = published();
    const before = today();
    git(writer, 'tag', `v6.${before}.9`);
    git(writer, 'tag', `v6.${before}.10`);
    const made = run(writer, '6.261229.2', {
      [release('6.261229.2')]: 'false true',
      [`head_sha=${child}&event=push&branch=dev&status=success`]: '77',
    });
    expect(made.code, made.out + made.err).toBe(0);
    // Skipped over midnight UTC, when the number starts again.
    if (today() !== before) return;
    const version = `6.${before}.11`;
    expect(git(origin, 'rev-parse', `v${version}`)).toBe(child);
    expect(made.output).toContain(
      `gh workflow run release.yml --repo o/r --ref dev -f version=${version} -f channel=stable -f source_sha=${child} -f source_branch=dev -f source_ci_run_id=77\n`,
    );
    expect(git(origin, 'rev-parse', 'dev')).toBe(head);
  });

  test('a version commit whose own CI run was cancelled uses the run of the commit under it', () => {
    const { writer, work } = published();
    const made = run(writer, '6.261229.2', {
      [release('6.261229.2')]: 'false true',
      [`head_sha=${work}&`]: '78',
    });
    expect(made.code, made.out + made.err).toBe(0);
    expect(made.output).toContain('source_ci_run_id=78');
  });

  test('refuses everything else before any tag exists', () => {
    const { origin, writer, work } = published();
    git(writer, 'tag', 'v6.261226.1', work);
    git(writer, 'switch', '-q', '-c', 'side');
    put(writer, 'side.txt', 'x', 'feat: side');
    git(writer, 'tag', 'v6.261229.3');
    git(writer, 'switch', '-q', 'dev');
    const out = (version: string) => ({ [release(version)]: 'false true' });
    const cases: Array<[string, string, Record<string, string>]> = [
      ['version_invalid', '6.261229.2; true', out('6.261229.2')],
      ['version_invalid', 'v6.261229.2', out('6.261229.2')],
      ['not_published', '6.261229.2', {}],
      ['not_a_dev_release', '6.261229.2', { [release('6.261229.2')]: 'false false' }],
      ['not_a_dev_release', '6.261229.2', { [release('6.261229.2')]: 'true true' }],
      ['tag_missing', '6.261229.7', out('6.261229.7')],
      ['not_on_dev', '6.261229.3', out('6.261229.3')],
      ['not_newest', '6.261226.1', out('6.261226.1')],
      ['ci_missing', '6.261229.2', out('6.261229.2')],
    ];
    for (const [code, version, gh] of cases) {
      const refused = run(writer, version, gh);
      expect([code, refused.code], refused.out + refused.err).toEqual([code, 1]);
      expect(refused.out).toContain(`::error ::release-stable.${code} `);
      expect(refused.output).toBe('');
    }
    expect(git(origin, 'tag', '--list').split('\n')).toEqual(['v6.261227.1', 'v6.261229.2']);
  });

  test('compares commits, not numbers, with what the channels have', () => {
    const { writer, child } = published();
    const next = put(writer, 'package.json', '{\n  "version": "6.261229.3"\n}\n', 'chore(version): bump to 6.261229.3');
    git(writer, 'tag', 'v6.261229.3');
    const gh = (version: string, sha: string) => ({ [release(version)]: 'false true', [`head_sha=${sha}&`]: '79' });
    // .2 became the stable .4, a higher number than .3, which has more work.
    git(writer, 'tag', 'v6.261229.4', child);
    channels(writer, '6.261229.4', '6.261229.4');
    expect(run(writer, '6.261229.2', gh('6.261229.2', child)).out).toContain(
      '::error ::release-stable.already_stable ',
    );
    const made = run(writer, '6.261229.3', gh('6.261229.3', next));
    expect(made.code, made.out + made.err).toBe(0);
    expect(made.output).toContain(`source_sha=${next} `);
    // With .3 on the dev channel, .2 would take its work away there.
    channels(writer, '6.261227.1', '6.261229.3');
    expect(run(writer, '6.261229.2', gh('6.261229.2', child)).out).toContain('::error ::release-stable.not_newest ');
    channels(writer, '6.261227.1', '6.261229.8');
    expect(run(writer, '6.261229.3', gh('6.261229.3', next)).out).toContain(
      '::error ::release-stable.channel_unknown ',
    );
  });

  test('a dev release that only main names still counts, and a missing main does not matter', () => {
    const { origin, writer, child } = published();
    const next = put(writer, 'package.json', '{\n  "version": "6.261229.3"\n}\n', 'chore(version): bump to 6.261229.3');
    git(writer, 'tag', 'v6.261229.3');
    git(writer, 'push', '-q', 'origin', 'dev');
    git(writer, 'switch', '-q', '-c', 'main', child);
    channels(writer, '6.261227.1', '6.261229.3');
    git(writer, 'push', '-q', 'origin', 'main');
    git(writer, 'switch', '-q', 'dev');
    const ask = (version: string, sha: string) =>
      run(writer, version, { [release(version)]: 'false true', [`head_sha=${sha}&`]: '80' });
    expect(ask('6.261229.2', child).out).toContain('::error ::release-stable.not_newest ');
    const made = ask('6.261229.3', next);
    expect(made.code, made.out + made.err).toBe(0);
    git(origin, 'branch', '-q', '-D', 'main');
    git(writer, 'fetch', '-q', '--prune', 'origin');
    expect(ask('6.261229.2', child).code).toBe(0);
  });

  test('reads dev as it is when the run starts, not when it was asked for', () => {
    const { jobs } = Bun.YAML.parse(stable) as { jobs: Record<string, { steps: Array<{ with?: { ref?: string } }> }> };
    expect(jobs['stable-tag'].steps[0].with?.ref).toBe('dev');
  });

  test('it runs on dev only, by hand only, and may not start a release', () => {
    const parsed = Bun.YAML.parse(stable) as {
      on: Record<string, unknown>;
      jobs: Record<string, { if: string; permissions: Record<string, string> }>;
    };
    expect(Object.keys(parsed.on)).toEqual(['workflow_dispatch']);
    expect(Object.keys(parsed.jobs)).toEqual(['stable-tag']);
    expect(parsed.jobs['stable-tag'].if).toBe("github.ref == 'refs/heads/dev'");
    expect(parsed.jobs['stable-tag'].permissions).toEqual({ contents: 'write', actions: 'read' });
  });
});

describe('release-publish.yml when the push of the channel files is refused', () => {
  const lines = read('release-publish.yml').split('\n');
  const from = lines.findIndex((line) => line.includes('if ! grep -qE "cannot lock ref'));
  const condition = lines
    .slice(from, from + 2)
    .join('\n')
    .replace(/^\s*if /, '')
    .replace(/; then$/, '');
  const forbidden = (message: string) =>
    spawnSync('bash', ['-c', condition], { env: { ...process.env, push_output: message } }).status === 0;

  test('dev moving during the push is tried again, a missing permission is not', () => {
    expect(from).toBeGreaterThan(0);
    const race = `remote: error: cannot lock ref 'refs/heads/dev': is at ${'a'.repeat(40)} but expected ${'b'.repeat(40)}`;
    expect(forbidden(`${race}\n ! [remote rejected] HEAD -> dev (failed to update ref)`)).toBe(false);
    expect(forbidden(' ! [rejected] HEAD -> dev (fetch first)')).toBe(false);
    expect(forbidden(' ! [remote rejected] HEAD -> dev (push declined due to repository rule violations)')).toBe(true);
    expect(forbidden('remote: Permission to o/r.git denied to app[bot].')).toBe(true);
  });
});
