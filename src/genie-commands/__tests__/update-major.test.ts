/**
 * `genie update` stays on its own major; `genie upgrade` is the one way to the
 * next one. Every command run happens in a child with a disposable HOME and
 * GENIE_HOME.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decideDowngrade, fetchUpgradeSource } from '../update.js';

const ROOT = join(import.meta.dir, '..', '..', '..');
const RUNNER = join(ROOT, 'tests', 'support', 'upgrade-command-runner.ts');
const INSTALLED = '6.261101.1';
const NEXT = '7.261222.1';
const RAW_URL = 'https://raw.githubusercontent.com/automagik-si/genie/main/.well-known/genie-7/latest.json';
const API_URL = 'https://api.github.com/repositories/1030039430/contents/.well-known/genie-7/latest.json?ref=main';
/** Deliberately not the shape genie writes: any rewrite changes these bytes. */
const CONFIG = '{"updateChannel":"dev",   "someoneElses": true}\n';

let root: string;
let genieHome: string;
let events: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'genie-major-'));
  genieHome = join(root, 'genie-home');
  events = join(root, 'events');
  mkdirSync(genieHome, { recursive: true });
  writeFileSync(join(genieHome, 'config.json'), CONFIG);
  writeFileSync(
    join(genieHome, '.integration-consent.json'),
    `${JSON.stringify({ schemaVersion: 3, selection: 'none', state: 'committed', revision: 1 })}\n`,
  );
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function run(scenario: Record<string, unknown>, env: Record<string, string> = {}, args: string[] = []) {
  const proc = Bun.spawnSync([process.execPath, RUNNER, ...args], {
    cwd: ROOT,
    env: {
      PATH: process.env.PATH ?? '',
      HOME: join(root, 'user-home'),
      GENIE_HOME: genieHome,
      NO_COLOR: '1',
      GENIE_TEST_SCENARIO: JSON.stringify({ installed: INSTALLED, options: {}, events, ...scenario }),
      ...env,
    },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const seen = existsSync(events) ? readFileSync(events, 'utf8').split('\n').filter(Boolean) : [];
  return { code: proc.exitCode, output: `${proc.stdout.toString()}${proc.stderr.toString()}`, events: seen };
}

const delivered = (seen: string[]) => seen.filter((event) => event.startsWith('delivery'));

describe('decideDowngrade across majors', () => {
  test.each([true, false])('a newer major is held, explicit channel flag or not (%p)', (explicitChannel) => {
    expect(decideDowngrade({ installedVersion: INSTALLED, latestVersion: NEXT, explicitChannel })).toEqual({
      kind: 'hold-major',
      installed: INSTALLED,
      latest: NEXT,
    });
  });

  test('an install older than this binary’s major catches up to it, and no further', () => {
    const decide = (latestVersion: string) =>
      decideDowngrade({ installedVersion: '5.260915.5', latestVersion, explicitChannel: false, ownVersion: INSTALLED })
        .kind;
    expect(decide('6.261222.1')).toBe('upgrade');
    expect(decide(NEXT)).toBe('hold-major');
  });

  test('a malformed installed version repairs within this binary’s major and never outside it', () => {
    const decide = (latestVersion: string) =>
      decideDowngrade({ installedVersion: 'broken', latestVersion, explicitChannel: false, ownVersion: INSTALLED })
        .kind;
    expect(decide('6.261222.1')).toBe('invalid-version');
    expect(decide(NEXT)).toBe('hold-major');
  });
});

describe('genie update never crosses a major', () => {
  test.each([
    ['plain', {}, {}],
    ['-y', { options: { yes: true } }, {}],
    ['GENIE_UPDATE_YES', {}, { GENIE_UPDATE_YES: '1' }],
    ['a terminal', { terminal: true }, {}],
    ['--stable', { options: { stable: true } }, {}],
    ['--dev', { options: { dev: true } }, {}],
  ] as Array<[string, Record<string, unknown>, Record<string, string>]>)(
    '6 -> 7 is held with %s',
    (_name, scenario, env) => {
      const result = run({ verb: 'update', latest: NEXT, ...scenario }, env);

      expect(result.code).toBe(0);
      expect(delivered(result.events)).toEqual([]);
      expect(result.events).not.toContain('finalize');
      expect(result.output).toContain('Genie 7 is a new major version');
      expect(result.output).toContain(`stays on v${INSTALLED}`);
      expect(result.output).toContain('`genie upgrade`');
      expect(result.output).not.toContain('[Y/n]');
      expect(result.output).not.toContain('Update available');
    },
  );

  test.each([{}, { stable: true }, { dev: true }])(
    'a host upgraded to 7 while this update waited is left alone, flags %j',
    (options) => {
      // With a consent and nothing on PATH, a 6 convergence over 7's skills would report its failure here.
      writeFileSync(
        join(genieHome, '.integration-consent.json'),
        `${JSON.stringify({ schemaVersion: 3, selection: 'codex', state: 'committed', revision: 1 })}\n`,
      );
      const result = run(
        { verb: 'update', latest: '6.261222.1', options: { yes: true, ...options }, installedUnderLease: NEXT },
        { PATH: join(root, 'empty') },
      );

      expect(result.code).toBe(0);
      expect(result.output).toContain('Nothing was changed');
      expect(result.output).not.toContain('DOWNGRADE');
      expect(result.output).not.toMatch(/skills|workflows/i);
      expect(delivered(result.events)).toEqual([]);
      expect(readFileSync(join(genieHome, 'config.json'), 'utf8')).toBe(CONFIG);
    },
  );

  test('a stale 6 binary beside an installed 7 stops before it asks', () => {
    const result = run({ verb: 'update', latest: '6.261222.1', options: { stable: true }, installed: NEXT });

    expect(result.code).toBe(0);
    expect(result.output).toContain('Nothing was changed');
    expect(result.events).not.toContain('recovery');
  });

  test('6 -> 6 proceeds', () => {
    const result = run({ verb: 'update', latest: '6.261222.1' });

    expect(result.code).toBe(0);
    expect(delivered(result.events)).toEqual(['delivery 6.261222.1']);
  });
});

function manifest(version: string): string {
  return `${JSON.stringify({
    schema_version: 1,
    channel: 'stable',
    version,
    released_at: '2026-12-22T00:00:00Z',
    tarball_base: `https://github.com/automagik-si/genie/releases/download/v${version}`,
    platforms: ['linux-x64-glibc'],
  })}\n`;
}

const found = (version = NEXT) => ({ status: 200, body: manifest(version) });
const missing = { status: 404, body: '404: Not Found' };

function upgrade(scenario: Record<string, unknown> = {}, env: Record<string, string> = {}, args: string[] = []) {
  const result = run({ verb: 'upgrade', raw: found(), api: found(), ...scenario }, env, args);
  expect(readFileSync(join(genieHome, 'config.json'), 'utf8')).toBe(CONFIG);
  return result;
}

describe('genie upgrade', () => {
  test.each(['y', 'yes', 'Y'])('asks at a terminal and upgrades on %p', (answer) => {
    const result = upgrade({ terminal: true, answer });

    expect(result.code).toBe(0);
    expect(result.events).toContain(`ask Upgrade v${INSTALLED} → v${NEXT}? [y/N]`);
    expect(result.events).toContain(`fetch ${RAW_URL}`);
    expect(result.events).toContain(`fetch ${API_URL}`);
    expect(delivered(result.events)).toEqual([`delivery ${NEXT}`]);
    expect(result.events).toContain('finalize');
    expect(result.output).toContain('no supported way back');
  });

  test.each([
    ['CI', { CI: '1' }, []],
    ['--no-interactive', {}, ['--no-interactive']],
  ] as Array<[string, Record<string, string>, string[]]>)('refuses at a terminal under %s', (_name, env, args) => {
    const result = upgrade({ tty: true }, env, args);

    expect(result.code).toBe(1);
    expect(result.output).toContain('No terminal to confirm at');
    expect(delivered(result.events)).toEqual([]);
  });

  test('a host another process upgraded meanwhile is not delivered to again', () => {
    const result = upgrade({ options: { yes: true }, installedUnderLease: NEXT });

    expect(result.code).toBe(0);
    expect(result.output).toContain('already on Genie 7');
    expect(delivered(result.events)).toEqual([]);
  });

  test.each(['', 'n', 'nope'])('declines on %p, which is the default', (answer) => {
    const result = upgrade({ terminal: true, answer });

    expect(result.code).toBe(0);
    expect(result.output).toContain('Upgrade declined');
    expect(delivered(result.events)).toEqual([]);
    expect(result.events).not.toContain('recovery');
  });

  test.each([
    ['nothing', {}],
    ['GENIE_UPDATE_YES', { GENIE_UPDATE_YES: '1' }],
  ] as Array<[string, Record<string, string>]>)('without a terminal, %s does not authorize it', (_name, env) => {
    const result = upgrade({}, env);

    expect(result.code).toBe(1);
    expect(result.output).toContain('genie upgrade --yes');
    expect(delivered(result.events)).toEqual([]);
  });

  test('-y proceeds without a terminal', () => {
    const result = upgrade({ options: { yes: true } });

    expect(result.code).toBe(0);
    expect(delivered(result.events)).toEqual([`delivery ${NEXT}`]);
  });

  test.each([
    ['both sources answer 404', missing, missing],
    ['one answers 404 and the other is unreachable', null, missing],
  ])('says Genie 7 is not released when %s', (_name, raw, api) => {
    const result = upgrade({ options: { yes: true }, raw, api });

    expect(result.code).toBe(0);
    expect(result.output).toContain('Genie 7 is not released yet');
    expect(result.output).toContain('`genie update`');
    expect(delivered(result.events)).toEqual([]);
  });

  test.each([
    ['no source is reachable', null, null],
    ['the sources answer errors', { status: 403, body: 'rate limit' }, { status: 500, body: '' }],
  ])('never calls it unreleased when %s', (_name, raw, api) => {
    const result = upgrade({ options: { yes: true }, raw, api });

    expect(result.code).toBe(1);
    expect(result.output).toContain('Could not reach');
    expect(result.output).not.toContain('not released');
    expect(delivered(result.events)).toEqual([]);
  });

  test.each([
    ['is not JSON', { status: 200, body: '<html>' }],
    ['names the dev channel', { status: 200, body: manifest(NEXT).replace('"stable"', '"dev"') }],
  ])('refuses a manifest that %s', (_name, answer) => {
    const result = upgrade({ options: { yes: true }, raw: answer, api: missing });

    expect(result.code).toBe(1);
    expect(result.output).toContain('not a valid Genie 7 manifest');
    expect(result.output).not.toContain('not released');
    expect(delivered(result.events)).toEqual([]);
  });

  test.each(['6.261222.1', '8.270101.1'])('refuses a manifest naming %s before any download', (version) => {
    const result = upgrade({ options: { yes: true }, raw: found(version), api: found(version) });

    expect(result.code).toBe(1);
    expect(result.output).toContain(`names v${version}`);
    expect(delivered(result.events)).toEqual([]);
    expect(result.events).not.toContain('recovery');
  });

  test.each([NEXT, '8.270101.1'])('a host already on %s is pointed at genie update', (installed) => {
    const result = upgrade({ installed, options: { yes: true } });

    expect(result.code).toBe(0);
    expect(result.output).toContain('`genie update`');
    expect(result.events).toEqual([]);
  });

  test('a failed delivery exits 1 and runs no finalizer', () => {
    const result = upgrade({ options: { yes: true }, deliveryError: 'signature verification failed' });

    expect(result.code).toBe(1);
    expect(result.output).toContain('Upgrade failed: signature verification failed');
    expect(result.events).not.toContain('finalize');
  });
});

describe('the upgrade manifest fetch', () => {
  test('keeps the status apart from the exact body bytes, and tells 404 from unreachable', async () => {
    const body = manifest(NEXT);
    const server = Bun.serve({
      port: 0,
      fetch: (request) =>
        request.url.endsWith('/latest.json') ? new Response(body) : new Response('gone', { status: 404 }),
    });
    const base = `http://localhost:${server.port}`;
    try {
      expect(await fetchUpgradeSource(`${base}/latest.json`)).toEqual({ status: 200, body });
      expect(await fetchUpgradeSource(`${base}/absent`)).toEqual({ status: 404, body: 'gone' });
    } finally {
      await server.stop(true);
    }
    expect(await fetchUpgradeSource(`${base}/latest.json`)).toBeNull();
  });
});

describe('genie upgrade registration', () => {
  test('help says what it does and offers only --yes', () => {
    const proc = Bun.spawnSync([process.execPath, join(ROOT, 'src', 'genie.ts'), 'upgrade', '--help'], {
      cwd: ROOT,
      env: { PATH: process.env.PATH ?? '', HOME: join(root, 'user-home'), GENIE_HOME: genieHome },
    });
    const help = proc.stdout.toString();

    expect(proc.exitCode).toBe(0);
    expect(help).toContain('Genie 7');
    expect(help).toContain('-y, --yes');
    expect(help).not.toContain('--dev');
  });
});
