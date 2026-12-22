/**
 * `GENIE_VERSION=X.Y.Z bash install.sh` — installing a chosen release, and the
 * `update --rollback` refusal that sends people to it.
 *
 * Every run gets its own HOME and GENIE_HOME, and `curl`, `gh` and `cosign` are
 * stubs on PATH, so nothing here reaches the network.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const REPO_ROOT = resolve(import.meta.dir, '..');
const INSTALL_SH = join(REPO_ROOT, 'install.sh');
const RELEASES = 'https://github.com/automagik-si/genie/releases/download';

let root: string;
let home: string;
let genieHome: string;
let stubs: string;
let curlLog: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'genie-install-version-'));
  home = join(root, 'home');
  genieHome = join(home, '.genie');
  stubs = join(root, 'stubs');
  curlLog = join(root, 'curl.log');
  mkdirSync(home, { recursive: true });
  mkdirSync(stubs, { recursive: true });
  // Logs the URL (last argument) of every call. CURL_MISSING makes release
  // downloads answer like a 404; otherwise `-o <file>` receives fixed bytes.
  stub(
    'curl',
    `out=""; url=""
while [ "$#" -gt 0 ]; do
  case "$1" in -o) out="$2"; shift 2 ;; -*) shift ;; *) url="$1"; shift ;; esac
done
printf '%s\\n' "$url" >> "${curlLog}"
[ -z "\${CURL_MISSING:-}" ] || exit 22
[ -z "$out" ] || printf 'not a release' > "$out"
exit 0`,
  );
  // `gh` supports `attestation --help` and refuses every artifact, as does cosign.
  stub('gh', `[ "$2" = "--help" ] && exit 0\nexit 1`);
  stub('cosign', 'exit 1');
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function stub(name: string, body: string): void {
  const path = join(stubs, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

function env(extra: Record<string, string>): Record<string, string> {
  return {
    PATH: `${stubs}:/usr/bin:/bin`,
    HOME: home,
    GENIE_HOME: genieHome,
    SHELL: '/bin/bash',
    TMPDIR: root,
    ...extra,
  };
}

function install(extra: Record<string, string>) {
  return spawnSync('bash', [INSTALL_SH], { encoding: 'utf8', env: env(extra) });
}

/** Run `main` with the download/promote/finish steps replaced by `overrides`. */
function main(extra: Record<string, string>, overrides = '') {
  const script = `
    source "$1"
    ps() { return 1; }
    download_and_verify() { printf 'download %s %s %s\\n' "$1" "$2" "$3" >&2; printf '%s/release.tar.gz\\n' "$TMP_DIR"; }
    extract_and_link() {
      mkdir -p "$GENIE_HOME/bin" "$LOCAL_BIN"
      cp "$FINISHER" "$GENIE_HOME/bin/genie"
      ln -sf "$GENIE_HOME/bin/genie" "$LOCAL_BIN/genie"
    }
    detect_legacy_install() { :; }
    ensure_path_wired() { :; }
    verify_installation() { :; }
    ${overrides}
    main
  `;
  return spawnSync('bash', ['-c', script, 'bash', INSTALL_SH], {
    encoding: 'utf8',
    env: env({ GENIE_INSTALL_SOURCE_ONLY: '1', FINISHER: finisher('exit 0'), ...extra }),
  });
}

let finishers = 0;

function finisher(body: string): string {
  finishers += 1;
  const path = join(root, `finisher-${finishers}`);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

function requested(): string[] {
  return existsSync(curlLog) ? readFileSync(curlLog, 'utf8').trim().split('\n') : [];
}

describe('install.sh GENIE_VERSION', () => {
  test("requests the chosen release's tarball and bundle and never reads a channel manifest", () => {
    const result = install({ GENIE_VERSION: '5.260901.1', GENIE_CHANNEL: 'dev' });

    expect(result.status).toBe(4);
    const urls = requested();
    expect(urls[0]).toMatch(new RegExp(`^${RELEASES}/v5\\.260901\\.1/genie-5\\.260901\\.1-[a-z0-9-]+\\.tar\\.gz$`));
    expect(urls[1]).toBe(`${urls[0]}.bundle`);
    expect(urls.filter((url) => url.includes('.well-known'))).toEqual([]);
  });

  test('a release that fails signature verification is refused and leaves the host untouched', () => {
    const result = install({ GENIE_VERSION: '6.261108.1' });

    expect(result.status).toBe(4);
    expect(result.stderr).toContain('verification failed for genie-6.261108.1-');
    expect(readdirSync(home)).toEqual([]);
  });

  test('a version with no release says so and leaves the host untouched', () => {
    const result = install({ GENIE_VERSION: '6.999999.9', CURL_MISSING: '1' });

    expect(result.status).toBe(5);
    expect(result.stderr).toContain('check that release v6.999999.9 exists');
    expect(readdirSync(home)).toEqual([]);
  });

  test.each([
    'v6.261108.1',
    '6.261108',
    '6.261108.1.2',
    '6.261108.01',
    '06.261108.1',
    '6.261108.1-rc1',
    '6.261108.1 ',
    '6.261108.1\n',
    '6.261108.1/../../x',
    '$(touch owned)',
    'latest',
    '6.999999999.1',
  ])('refuses the malformed value %j before any request or write', (value) => {
    const result = install({ GENIE_VERSION: value });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('GENIE_VERSION must be');
    expect(requested()).toEqual([]);
    expect(readdirSync(home)).toEqual([]);
  });

  test.each(['5.260830.20', '4.260402.18'])('refuses %s, older than the installer can finish', (value) => {
    const result = install({ GENIE_VERSION: value });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('5.260901.1 or newer');
    expect(requested()).toEqual([]);
    expect(readdirSync(home)).toEqual([]);
  });

  test.each(['7.270101.1', '10.270101.1'])('refuses %s: only genie upgrade goes to the next major', (value) => {
    const result = install({ GENIE_VERSION: value });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('genie upgrade');
    expect(requested()).toEqual([]);
    expect(readdirSync(home)).toEqual([]);
  });

  test('an empty value means unset', () => {
    install({ GENIE_VERSION: '' });

    expect(requested()[0]).toContain('.well-known/v2/latest.json');
  });

  test('installs the chosen version from its own release, holding the lease while it writes', () => {
    const result = main(
      { GENIE_VERSION: '6.261121.3' },
      `handoff_to_subcommand() { test -f "$LIFECYCLE_LOCK" || exit 9; }`,
    );

    expect(result.status).toBe(0);
    expect(result.stderr).toContain('download 6.261121.3');
    expect(result.stderr).toContain(`${RELEASES}/v6.261121.3`);
    expect(result.stderr).toContain('genie v6.261121.3 installed');
    expect(result.stderr).not.toContain('!!');
  });

  test('warns what an old release cannot read, naming only the receipts this host has', () => {
    mkdirSync(genieHome, { recursive: true });
    writeFileSync(join(genieHome, 'skills-install.json'), '{"ref":"v6.261121.3","workflows":{},"herdrMod":{}}');

    const result = main({ GENIE_VERSION: '5.260901.1' });

    expect(result.status).toBe(0);
    expect(result.stderr).toContain('cannot open a task database');
    expect(result.stderr).toContain('without the workflows receipt');
    expect(result.stderr).toContain('without the herdrMod receipt');
    expect(result.stderr).toContain('run this installer again without GENIE_VERSION');
  });

  test.each([
    ['5.260915.8', true],
    ['5.260915.9', false],
  ])('warns for %s about agent folders it creates: %j', (version, warns) => {
    const result = main({ GENIE_VERSION: version });

    expect(result.status).toBe(0);
    expect(result.stderr.includes('every agent it supports')).toBe(warns);
  });

  test.each([
    ['6.261018.1', true],
    ['6.261019.1', false],
  ])('warns for %s about skill folders genie had left alone: %j', (version, warns) => {
    mkdirSync(genieHome, { recursive: true });
    writeFileSync(join(genieHome, 'skills-install.json'), '{"skipped":[{}]}');

    const result = main({ GENIE_VERSION: version });

    expect(result.status).toBe(0);
    expect(result.stderr.includes('had left alone')).toBe(warns);
    expect(result.stderr.includes('does not put your copy back')).toBe(warns);
  });

  test.each([
    ['6.261019.1', '["claude-code"]', true],
    ['6.261019.2', '["claude-code"]', false],
    ['6.261019.1', '[]', false],
  ])('warns for %s about agents excluded as %s: %j', (version, excluded, warns) => {
    mkdirSync(genieHome, { recursive: true });
    const config = JSON.stringify({ skills: { excludeAgents: JSON.parse(excluded) } }, null, 2);
    writeFileSync(join(genieHome, 'config.json'), config);

    const result = main({ GENIE_VERSION: version });

    expect(result.status).toBe(0);
    expect(result.stderr.includes('skills.excludeAgents')).toBe(warns);
  });

  test.each([
    ['5.260919.1', ['task database', 'herdrMod', 'without GENIE_VERSION']],
    ['5.260920.1', ['herdrMod', 'without GENIE_VERSION']],
    ['6.261104.3', ['without GENIE_VERSION']],
    ['6.261111.2', []],
  ])('warns for %s only about %j', (version, expected) => {
    mkdirSync(genieHome, { recursive: true });
    writeFileSync(join(genieHome, 'skills-install.json'), '{"workflows":{},"herdrMod":{}}');

    const result = main({ GENIE_VERSION: version });

    expect(result.status).toBe(0);
    const warnings = result.stderr.split('\n').filter((line) => line.includes('!!'));
    expect(warnings).toHaveLength(expected.length);
    for (const [index, fragment] of expected.entries()) expect(warnings[index]).toContain(fragment);
  });
});

describe('install.sh finisher result', () => {
  const trailer =
    '{"schemaVersion":1,"code":"activation-pending","deliveryComplete":true,"retry":false,"nextAction":"retire tasks → genie setup --codex → /hooks → new task"}';

  test('has no Codex activation outcome left: exit 2 is an incomplete install', () => {
    const result = main({ FINISHER: finisher(`printf '%s\\n' '${trailer}'\nexit 2`) }, stubbedManifest());

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('genie install finishing failed');
    expect(result.stderr).not.toContain('setup --codex');
    expect(readFileSync(INSTALL_SH, 'utf8')).not.toMatch(/setup --codex|activation-pending/);
  });

  test("passes the finisher's stdout through a pipe and keeps its status", () => {
    const ok = main({ FINISHER: finisher('[ -t 1 ] && echo tty || echo pipe') }, stubbedManifest());
    expect(ok.status).toBe(0);
    expect(ok.stdout).toBe('pipe\n');

    const failed = main({ FINISHER: finisher('echo partial\nexit 1') }, stubbedManifest());
    expect(failed.status).toBe(1);
    expect(failed.stdout).toBe('partial\n');
  });
});

function stubbedManifest(): string {
  return `fetch_latest() { printf '{"version":"6.261121.3","tarball_base":"https://example.invalid/r"}\\n'; }`;
}

describe('genie update --rollback', () => {
  test('refuses and names the installer flow that exists', () => {
    const result = spawnSync(process.execPath, [join(REPO_ROOT, 'src/genie.ts'), 'update', '--rollback'], {
      encoding: 'utf8',
      cwd: root,
      env: env({ PATH: '/usr/bin:/bin' }),
    });
    const output = `${result.stdout}${result.stderr}`;

    expect(result.status).toBe(1);
    expect(output).toContain('install.sh | GENIE_VERSION=X.Y.Z bash');
    expect(output).toContain('5.260901.1 or newer');
    expect(output).not.toContain('--version flow');
  });

  test('--help does not claim the flag checks a rollback state', () => {
    const result = spawnSync(process.execPath, [join(REPO_ROOT, 'src/genie.ts'), 'update', '--help'], {
      encoding: 'utf8',
      cwd: root,
      env: env({ PATH: '/usr/bin:/bin' }),
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('--rollback');
    expect(result.stdout).not.toContain('rollback state');
  });
});
