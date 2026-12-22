import { afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Issue #3263: a transient HTTP error while installing cosign failed every Sign
// job after the release tag was already pushed. curl, sleep and uname are
// stubbed on PATH, so no case touches the network or depends on the host.
const SCRIPT = join(import.meta.dir, 'install-cosign.sh');
const ROOT = join(import.meta.dir, '..');
const GOOD = 'the pinned cosign bytes';
const sha256 = (bytes: string) => createHash('sha256').update(bytes).digest('hex');
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A curl that answers an HTTP error (exit 22) for the first `failures` calls
 *  and then writes `body` to its --output path. */
function fixture({ failures = 0, body = GOOD, os = 'Linux', arch = 'x86_64' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'genie-install-cosign-'));
  roots.push(root);
  const stub = join(root, 'stub');
  mkdirSync(stub);
  const calls = join(root, 'curl.log');
  const sleeps = join(root, 'sleep.log');
  writeFileSync(join(root, 'body'), body);
  const stubs = {
    curl: `#!/bin/sh
printf '%s\\n' "$*" >> '${calls}'
out=''
while [ $# -gt 0 ]; do
  if [ "$1" = --output ]; then out=$2; shift; fi
  shift
done
if [ "$(wc -l < '${calls}')" -le ${failures} ]; then
  printf 'partial' > "$out"
  exit 22
fi
cp '${join(root, 'body')}' "$out"
`,
    sleep: `#!/bin/sh\necho "$1" >> '${sleeps}'\n`,
    uname: `#!/bin/sh\n[ "$1" = -s ] && echo '${os}' || echo '${arch}'\n`,
  };
  for (const [name, source] of Object.entries(stubs)) {
    writeFileSync(join(stub, name), source);
    chmodSync(join(stub, name), 0o755);
  }
  const lines = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : []);
  return {
    root,
    env: { PATH: `${stub}:${process.env.PATH}`, HOME: root, GITHUB_PATH: join(root, 'github-path') },
    dest: join(root, 'cosign'),
    calls: () => lines(calls),
    sleeps: () => lines(sleeps),
  };
}

function run(cmd: string[], env: Record<string, string>) {
  const result = Bun.spawnSync(cmd, { env, stdout: 'pipe', stderr: 'pipe' });
  return { code: result.exitCode, err: result.stderr.toString() };
}

const fetchVerified = (f: ReturnType<typeof fixture>) =>
  run(
    [
      'bash',
      '-c',
      'source "$1" && fetch_verified "$2" "$3" "$4"',
      '_',
      SCRIPT,
      'https://x/cosign',
      sha256(GOOD),
      f.dest,
    ],
    f.env,
  );

describe('install-cosign.sh download', () => {
  test('an HTTP error is retried after a backoff and the verified binary is installed', () => {
    const f = fixture({ failures: 1 });
    expect(fetchVerified(f).code).toBe(0);
    expect(f.calls()).toHaveLength(2);
    expect(f.sleeps()).toEqual(['5']);
    expect(readFileSync(f.dest, 'utf8')).toBe(GOOD);
  });

  test('when every attempt fails it exits 1 and installs nothing', () => {
    const f = fixture({ failures: 99 });
    const result = fetchVerified(f);
    expect(result.code).toBe(1);
    expect(result.err).toContain('failed after 5 attempts');
    expect(f.calls()).toHaveLength(5);
    expect(f.sleeps()).toEqual(['5', '10', '20', '40']);
    expect(existsSync(f.dest)).toBe(false);
    expect(existsSync(`${f.dest}.download`)).toBe(false);
  });

  test('wrong bytes are refused at once, never downloaded again', () => {
    const f = fixture({ body: 'something else' });
    const result = fetchVerified(f);
    expect(result.code).toBe(3);
    expect(result.err).toContain('digest mismatch');
    expect(f.calls()).toHaveLength(1);
    expect(existsSync(f.dest)).toBe(false);
    expect(existsSync(`${f.dest}.download`)).toBe(false);
  });
});

describe('install-cosign.sh entry point', () => {
  const PINS = [
    ['Linux', 'x86_64', 'linux-amd64', '8b24b946dd5809c6bd93de08033bcf6bc0ed7d336b7785787c080f574b89249b'],
    ['Linux', 'aarch64', 'linux-arm64', '3b2e2e3854d0356c45fe6607047526ccd04742d20bd44afb5be91fa2a6e7cb4a'],
    ['Darwin', 'x86_64', 'darwin-amd64', '666032ca283da92b6f7953965688fd51200fdc891a86c19e05c98b898ea0af4e'],
    ['Darwin', 'arm64', 'darwin-arm64', '13343856b69f70388c4fe0b986a31dde5958e444b41be22d785d3dc5e1a9cc62'],
  ] as const;

  for (const [os, arch, asset, digest] of PINS) {
    test(`${os} ${arch} fetches cosign v2.4.1 ${asset} and holds it to its pin`, () => {
      const f = fixture({ os, arch });
      const result = run(['bash', SCRIPT], f.env);
      expect(result.code).toBe(3);
      expect(result.err).toContain(digest);
      expect(f.calls()[0]).toEndWith(`https://github.com/sigstore/cosign/releases/download/v2.4.1/cosign-${asset}`);
      expect(existsSync(join(f.root, '.cosign', 'cosign'))).toBe(false);
      expect(existsSync(f.env.GITHUB_PATH)).toBe(false);
    });
  }

  test('a platform without a pinned digest is refused before any download', () => {
    const f = fixture({ os: 'Linux', arch: 'riscv64' });
    expect(run(['bash', SCRIPT], f.env).code).toBe(2);
    expect(f.calls()).toEqual([]);
  });

  test('a verified binary is executable and its directory is added to GITHUB_PATH', () => {
    const f = fixture();
    // Only the pin is rewritten: the fixture cannot have the real release bytes.
    const copy = join(f.root, 'install-cosign.sh');
    writeFileSync(copy, readFileSync(SCRIPT, 'utf8').replace(PINS[0][3], sha256(GOOD)));
    expect(run(['bash', copy], f.env).code).toBe(0);
    expect(statSync(join(f.root, '.cosign', 'cosign')).mode & 0o111).toBe(0o111);
    expect(readFileSync(f.env.GITHUB_PATH, 'utf8')).toBe(`${join(f.root, '.cosign')}\n`);
  });
});

test('every release job installs cosign through the retrying script, after its checkout', () => {
  const expected = { 'sign-attest.yml': 1, 'release-publish.yml': 3 };
  for (const [name, count] of Object.entries(expected)) {
    const workflow = readFileSync(join(ROOT, '.github', 'workflows', name), 'utf8');
    expect(workflow).not.toContain('sigstore/cosign-installer');
    const jobs = workflow.split(/\n(?= {2}[a-z0-9-]+:\n)/).filter((job) => job.includes('scripts/install-cosign.sh'));
    expect(jobs).toHaveLength(count);
    for (const job of jobs) {
      expect(job.indexOf('actions/checkout@')).toBeGreaterThan(-1);
      expect(job.indexOf('actions/checkout@')).toBeLessThan(job.indexOf('bash scripts/install-cosign.sh'));
    }
  }
});
