import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquireLifecycleLease, lifecycleLockPath } from '../lib/lifecycle-lease.js';
import { setupCommand } from './setup.js';

/**
 * `setup --codex` and the whole Codex activation path left with the Codex
 * plugin subsystem. What remains under test here is the surviving surface:
 * the read-only `--show` and the
 * lifecycle-lease contract every setup mutation still runs under.
 */
describe('genie setup', () => {
  let root: string;
  let priorGenieHome: string | undefined;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'genie-setup-'));
    priorGenieHome = process.env.GENIE_HOME;
    process.env.GENIE_HOME = join(root, 'genie-home');
    mkdirSync(join(root, 'repo'), { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: join(root, 'repo') });
    process.exitCode = 0;
  });

  afterEach(() => {
    if (priorGenieHome === undefined) Reflect.deleteProperty(process.env, 'GENIE_HOME');
    else process.env.GENIE_HOME = priorGenieHome;
    process.exitCode = 0;
    rmSync(root, { recursive: true, force: true });
  });

  function capture(): { restore: () => { out: string; err: string; exitCode: number } } {
    const out: string[] = [];
    const err: string[] = [];
    // The command writes through the one colour-gated sink (src/lib/term-output.ts),
    // so the capture has to sit on the streams, not on console.
    const originalOut = process.stdout.write;
    const originalErr = process.stderr.write;
    process.stdout.write = ((chunk: unknown) => {
      out.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    process.stderr.write = ((chunk: unknown) => {
      err.push(String(chunk));
      return true;
    }) as typeof process.stderr.write;
    return {
      restore: () => {
        process.stdout.write = originalOut;
        process.stderr.write = originalErr;
        return {
          out: out.join(''),
          err: err.join(''),
          exitCode: typeof process.exitCode === 'number' ? process.exitCode : 0,
        };
      },
    };
  }

  function cli(...args: string[]): { stdout: string; stderr: string; exitCode: number } {
    const result = Bun.spawnSync(['bun', join(import.meta.dir, '..', 'genie.ts'), ...args], {
      env: { ...process.env, NO_COLOR: '1' },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    return { stdout: result.stdout.toString(), stderr: result.stderr.toString(), exitCode: result.exitCode ?? -1 };
  }

  test('the CLI surface offers only --quick, --reset and --show', () => {
    const help = cli('setup', '--help');
    const text = `${help.stdout}${help.stderr}`;
    expect(help.exitCode).toBe(0);
    expect([...(text.split('Global Options:')[0] ?? '').matchAll(/^ {2}--([a-z-]+)/gm)].map((m) => m[1])).toEqual([
      'quick',
      'reset',
      'show',
    ]);
  });

  test('--show is read-only and prints the resolved configuration', async () => {
    const cap = capture();
    await setupCommand({ show: true });
    const { out, exitCode } = cap.restore();
    expect(exitCode).toBe(0);
    expect(out).toContain('Current Genie Configuration');
  });

  test('setup performs zero writes while another process owns the GENIE_HOME lease', () => {
    const genieHome = process.env.GENIE_HOME as string;
    const lease = acquireLifecycleLease(genieHome);
    expect('skipped' in lease).toBe(false);
    if ('skipped' in lease) throw new Error(lease.skipped);
    const lockPath = lifecycleLockPath(genieHome);
    const ownerRecord = readFileSync(lockPath, 'utf8');
    const runnerPath = join(root, 'setup-contender.ts');
    writeFileSync(
      runnerPath,
      [
        `import { setupCommand } from ${JSON.stringify(join(import.meta.dir, 'setup.ts'))};`,
        'await setupCommand({ reset: true });',
      ].join('\n'),
    );
    try {
      const child = Bun.spawnSync(['bun', runnerPath], {
        env: { ...process.env, GENIE_HOME: genieHome },
        stdout: 'pipe',
        stderr: 'pipe',
      });
      expect(child.exitCode).toBe(1);
      expect(child.stderr.toString()).toContain('holds the lock');
      expect(existsSync(genieHome)).toBe(false);
      expect(readFileSync(lockPath, 'utf8')).toBe(ownerRecord);
    } finally {
      lease.release();
    }
    expect(existsSync(lockPath)).toBe(false);
  });
});

/** Setup has no question left to ask, so every form of it is scriptable and none can hang on a closed stdin. */
describe('genie setup: asks nothing and keeps your settings', () => {
  const CLI_PATH = join(import.meta.dir, '..', 'genie.ts');
  const OLD_CONFIG = {
    session: { name: 'kept-session', defaultWindow: 'kept-window', autoCreate: false },
    terminal: { execTimeout: 1234, readLines: 56, worktreeBase: 'kept-base' },
    promptMode: 'system',
  };
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'genie-setup-sections-'));
    mkdirSync(join(home, '.genie'), { recursive: true });
    writeFileSync(configPath(), JSON.stringify({ ...OLD_CONFIG, shortcuts: { tmuxInstalled: true } }));
  });

  afterEach(() => rmSync(home, { recursive: true, force: true }));

  const configPath = (): string => join(home, '.genie', 'config.json');

  function genie(...args: string[]): { code: number | null; stdout: string; stderr: string } {
    const res = Bun.spawnSync([process.execPath, CLI_PATH, ...args], {
      cwd: home,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 15_000,
      env: { ...process.env, HOME: home, GENIE_HOME: join(home, '.genie'), NO_COLOR: '1' },
    });
    return { code: res.exitCode, stdout: res.stdout.toString(), stderr: res.stderr.toString() };
  }

  for (const args of [['setup'], ['setup', '--quick'], ['--no-interactive', 'setup']]) {
    test(`\`genie ${args.join(' ')}\` saves the config with a closed stdin and draws no question`, () => {
      const res = genie(...args);
      expect(res.code).toBe(0);
      expect(res.stderr).toBe('');
      expect(res.stdout).not.toMatch(/\?|hortcut/);
      expect(res.stdout).toContain('Configuration saved!');
      expect(res.stdout).toContain('genie doctor');
      const saved = JSON.parse(readFileSync(configPath(), 'utf8'));
      expect(saved).toMatchObject(OLD_CONFIG);
      expect(saved.setupComplete).toBe(true);
      expect(saved.shortcuts).toBeUndefined();
    });
  }

  for (const flag of ['--shortcuts', '--session', '--terminal']) {
    test(`\`setup ${flag}\` is refused and changes nothing`, () => {
      const before = readFileSync(configPath(), 'utf8');
      const res = genie('setup', flag);
      expect(res.code).toBe(1);
      expect(res.stderr).toContain(`unknown option '${flag}'`);
      expect(readFileSync(configPath(), 'utf8')).toBe(before);
    });
  }

  for (const [what, content] of [
    ['is not JSON', '{ "skills": '],
    ['holds a refused value', '{ "budgets": { "maxEscalationsPerGroup": 99 } }'],
  ]) {
    test(`a config that ${what} is left alone; only --reset replaces it`, () => {
      for (const args of [['setup'], ['setup', '--quick']]) {
        writeFileSync(configPath(), content);
        const res = genie(...args);
        expect(res.code).toBe(1);
        expect(res.stdout).not.toContain('Configuration saved!');
        expect(res.stderr).toContain('genie setup --reset');
        expect(readFileSync(configPath(), 'utf8')).toBe(content);
      }
      expect(genie('setup', '--reset').code).toBe(0);
      expect(JSON.parse(readFileSync(configPath(), 'utf8')).session.name).toBe('genie');
    });
  }

  test('--show changes nothing and --reset restores the defaults', () => {
    const before = readFileSync(configPath(), 'utf8');
    expect(genie('setup', '--show').code).toBe(0);
    expect(readFileSync(configPath(), 'utf8')).toBe(before);
    expect(genie('setup', '--reset').code).toBe(0);
    expect(JSON.parse(readFileSync(configPath(), 'utf8')).session.name).toBe('genie');
  });
});
