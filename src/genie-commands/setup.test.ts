import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquireLifecycleLease, lifecycleLockPath } from '../lib/lifecycle-lease.js';
import { SETUP_NON_INTERACTIVE_MESSAGE, SETUP_RETIRED_SECTION_NOTICE, setupCommand } from './setup.js';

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

  test('the CLI surface no longer offers --codex or --orchestration-mode', () => {
    const help = cli('setup', '--help');
    const text = `${help.stdout}${help.stderr}`;
    expect(help.exitCode).toBe(0);
    expect(text).not.toContain('--codex');
    expect(text).not.toContain('--orchestration-mode');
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

/**
 * Dogfood B1, same defect family as `genie uninstall`: every prompting section
 * of the wizard used to render an @inquirer question against a closed stdin and
 * then hang forever. `--quick` and `--show` answer from defaults and must stay
 * scriptable; everything else refuses on one line with exit 2.
 */
describe('genie setup — non-interactive contract', () => {
  const CLI_PATH = join(import.meta.dir, '..', 'genie.ts');
  const spawnRoots: string[] = [];

  afterEach(() => {
    for (const dir of spawnRoots.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function runSetup(args: string[]): { code: number | null; stdout: string; stderr: string } {
    const dir = mkdtempSync(join(tmpdir(), 'genie-setup-noninteractive-'));
    spawnRoots.push(dir);
    const res = Bun.spawnSync([process.execPath, CLI_PATH, '--no-interactive', 'setup', ...args], {
      cwd: dir,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 15_000,
      env: { ...process.env, HOME: dir, GENIE_HOME: join(dir, '.genie'), NO_COLOR: '1' },
    });
    return { code: res.exitCode, stdout: res.stdout.toString(), stderr: res.stderr.toString() };
  }

  for (const section of [[], ['--shortcuts']]) {
    test(`\`setup ${section.join(' ') || '(wizard)'}\` exits 2 instead of hanging on a prompt`, () => {
      const res = runSetup(section);
      expect(res.code).toBe(2);
      expect(res.stderr).toContain(SETUP_NON_INTERACTIVE_MESSAGE);
      // No question was drawn, so no half-rendered prompt is left on the terminal.
      expect(res.stdout).not.toContain('(y/N)');
    });
  }

  test('--quick stays the scripted route: it answers from defaults and exits 0', () => {
    const res = runSetup(['--quick']);
    expect(res.code).toBe(0);
    expect(res.stderr).not.toContain(SETUP_NON_INTERACTIVE_MESSAGE);
  });

  test('--show is read-only and never gated', () => {
    expect(runSetup(['--show']).code).toBe(0);
  });
});

/**
 * The wizard used to ask for session, terminal, debug and prompt settings that
 * no code reads. Only the shortcuts step is left. The schema keys stay, so an
 * old config.json keeps its values.
 */
describe('genie setup — settings nothing reads are no longer asked for', () => {
  const CLI_PATH = join(import.meta.dir, '..', 'genie.ts');
  const OLD_CONFIG = `${JSON.stringify({
    session: { name: 'kept-session', defaultWindow: 'kept-window', autoCreate: false },
    terminal: { execTimeout: 1234, readLines: 56, worktreeBase: 'kept-base' },
    logging: { tmuxDebug: true, verbose: true },
    promptMode: 'system',
  })}\n`;
  const DEAD_PROMPTS = /Session|Terminal|Exec timeout|Read lines|Worktree|Debug|verbose|Prompt [Mm]ode/;
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'genie-setup-sections-'));
  });

  afterEach(() => rmSync(home, { recursive: true, force: true }));

  const configPath = (): string => join(home, '.genie', 'config.json');

  function writeOldConfig(): void {
    mkdirSync(join(home, '.genie'), { recursive: true });
    writeFileSync(configPath(), OLD_CONFIG);
  }

  function spawn(args: string[]): { code: number | null; stdout: string; stderr: string } {
    const res = Bun.spawnSync([process.execPath, ...args], {
      cwd: home,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 15_000,
      env: { ...process.env, HOME: home, GENIE_HOME: join(home, '.genie'), NO_COLOR: '1' },
    });
    return { code: res.exitCode, stdout: res.stdout.toString(), stderr: res.stderr.toString() };
  }

  const genie = (...args: string[]) => spawn([CLI_PATH, ...args]);

  for (const flags of [['--session'], ['--terminal'], ['--session', '--terminal'], ['--terminal', '--quick']]) {
    test(`\`setup ${flags.join(' ')}\` prints one notice, exits 0 and writes nothing`, () => {
      writeOldConfig();
      const res = genie('--no-interactive', 'setup', ...flags);
      expect(res).toEqual({ code: 0, stdout: '', stderr: `${SETUP_RETIRED_SECTION_NOTICE}\n` });
      expect(SETUP_RETIRED_SECTION_NOTICE).not.toContain('\n');
      expect(readFileSync(configPath(), 'utf8')).toBe(OLD_CONFIG);
    });
  }

  test('a retired flag does not swallow `--shortcuts`', () => {
    const res = genie('--no-interactive', 'setup', '--terminal', '--shortcuts');
    expect(res.code).toBe(2);
    expect(res.stderr).toBe(`${SETUP_RETIRED_SECTION_NOTICE}\n${SETUP_NON_INTERACTIVE_MESSAGE}\n`);
  });

  test('--quick asks and reports nothing about unread settings, and keeps their values', () => {
    writeOldConfig();
    const res = genie('--no-interactive', 'setup', '--quick');
    expect(res.code).toBe(0);
    expect(res.stdout).not.toMatch(DEAD_PROMPTS);
    expect(res.stdout).toContain('Keyboard Shortcuts');
    const saved = JSON.parse(readFileSync(configPath(), 'utf8'));
    expect(saved).toMatchObject(JSON.parse(OLD_CONFIG));
    expect(saved.setupComplete).toBe(true);
    expect(genie('config', 'get', 'session.name').stdout).toContain('kept-session');
  });

  test('the interactive wizard asks nothing once the shortcuts are installed', () => {
    writeFileSync(join(home, '.tmux.conf'), '# generated by genie-cli\n');
    const runner = join(home, 'wizard.ts');
    writeFileSync(
      runner,
      [
        `import { setupCommand } from ${JSON.stringify(join(import.meta.dir, 'setup.ts'))};`,
        'await setupCommand({}, { canPrompt: () => true });',
      ].join('\n'),
    );
    const res = spawn([runner]);
    expect(res.stdout).not.toMatch(DEAD_PROMPTS);
    expect(res.stdout).toContain('Configuration saved!');
    expect(res.code).toBe(0);
  });

  test('Next Steps names no session, because nothing in genie creates one', () => {
    const res = genie('setup', '--quick');
    const next = res.stdout.slice(res.stdout.indexOf('Next Steps:'));
    expect(next).toContain('genie doctor');
    expect(next).not.toMatch(/tmux attach|Start a session/);
  });

  test('--reset still restores the defaults', () => {
    writeOldConfig();
    expect(genie('setup', '--reset').code).toBe(0);
    expect(JSON.parse(readFileSync(configPath(), 'utf8')).session.name).toBe('genie');
  });

  test('--help marks the two flags as configuring nothing', () => {
    const res = genie('setup', '--help');
    expect(res.code).toBe(0);
    expect(res.stdout).not.toMatch(/session settings|terminal defaults/);
  });
});
