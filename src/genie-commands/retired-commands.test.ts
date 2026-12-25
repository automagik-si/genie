import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CLI = join(import.meta.dir, '..', 'genie.ts');

let home: string;
let cwd: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'genie-retired-home-'));
  cwd = mkdtempSync(join(tmpdir(), 'genie-retired-cwd-'));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(cwd, { recursive: true, force: true });
});

function cli(...args: string[]): { code: number; stdout: string; stderr: string } {
  const env = { ...process.env, HOME: home, GENIE_HOME: join(home, '.genie'), NO_COLOR: '1' };
  const result = Bun.spawnSync([process.execPath, CLI, ...args], { cwd, env, stdout: 'pipe', stderr: 'pipe' });
  return { code: result.exitCode ?? -1, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}

// `orca` and `--orchestration-mode` were one-release retirement stubs of the removed
// Orca integration; `mikro` (the microagent runtime), `metrics` (lifecycle capture and
// its Phoenix export) and `shortcuts` (key bindings in the user's own files) were
// removed with no stub. They
// no longer parse: Commander's own refusal answers, and nothing is written.
describe('retired commands are gone', () => {
  test.each([
    [['orca'], "unknown command 'orca'"],
    [['orca', 'mirror', '--to', 'SHIPPED', '--evidence', 'x'], "unknown command 'orca'"],
    [['mikro'], "unknown command 'mikro'"],
    [['mikro', 'call', 'wish-context', '--prompt', 'x'], "unknown command 'mikro'"],
    [['metrics'], "unknown command 'metrics'"],
    [['metrics', 'export', '--json'], "unknown command 'metrics'"],
    [['shortcuts'], "unknown command 'shortcuts'"],
    [['shortcuts', 'install', '--yes'], "unknown command 'shortcuts'"],
    [['setup', '--orchestration-mode', 'standalone'], "unknown option '--orchestration-mode'"],
    [['setup', '--orchestration-mode', 'orca'], "unknown option '--orchestration-mode'"],
  ])('%p is refused by the parser and writes nothing', (args, refusal) => {
    const result = cli(...args);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain(refusal);
    expect(readdirSync(home).filter((name) => name === '.genie')).toEqual([]);
    expect(readdirSync(cwd)).toEqual([]);
  });

  test('--help lists no orca, mikro, metrics or shortcuts command', () => {
    const result = cli('--help');
    expect(result.code).toBe(0);
    expect(result.stdout).not.toMatch(/^ {2}(orca|mikro|metrics|shortcuts)\b/m);
  });
});
