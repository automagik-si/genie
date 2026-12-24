import { afterAll, describe, expect, test } from 'bun:test';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..');
const scratch: string[] = [];
const tmp = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  scratch.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

describe('the test preload makes the suite hermetic to inherited colour policy', () => {
  test('a runner started with FORCE_COLOR=3 hands its tests an environment without it', () => {
    // A child `bun test` inherits the harness value; the preload must strip it before any test runs.
    const probe = spawnSync(
      process.execPath,
      ['test', './scripts/test-preload.test.ts', '-t', 'probe: FORCE_COLOR is absent'],
      // A synchronous spawn cannot be interrupted by the test timer, so it carries its own bound.
      { cwd: ROOT, env: { ...process.env, FORCE_COLOR: '3' }, encoding: 'utf8', timeout: 60_000 },
    );
    expect(`${probe.stdout}${probe.stderr}`).toContain('1 pass');
    expect(probe.status).toBe(0);
  });

  test('probe: FORCE_COLOR is absent', () => {
    expect(process.env.FORCE_COLOR).toBeUndefined();
  });
});

// The regression this owns: a child spawned with no explicit `env` got the runner's STARTING
// environment rather than the one the preload had edited.
describe('the test preload reaches children spawned without an explicit env', () => {
  test('a runner started inside an agent harness hands its children the edited environment', () => {
    const env = { ...process.env, CLAUDECODE: '1', FORCE_COLOR: '3' };
    const probe = spawnSync(
      process.execPath,
      ['test', './scripts/test-preload.test.ts', '-t', 'probe: no-env children'],
      { cwd: ROOT, env, encoding: 'utf8', timeout: 60_000 },
    );
    expect(`${probe.stdout}${probe.stderr}`).toContain('1 pass');
    expect(probe.status).toBe(0);
  }, 90_000);

  test('probe: no-env children see the preload’s environment', async () => {
    const dir = tmp('genie-preload-probe-');
    const workerPath = join(dir, 'worker.ts');
    // It prints what it saw so the assertion names the variable that leaked.
    writeFileSync(
      workerPath,
      "process.stdout.write(['CLAUDECODE', 'FORCE_COLOR'].map((k) => k + '=' + (process.env[k] ?? '')).join(' '));\n",
    );
    const bun = process.execPath;

    const viaBunSpawn = Bun.spawn([bun, workerPath], { stdout: 'pipe', stderr: 'pipe' });
    const viaBunSpawnObject = Bun.spawn({ cmd: [bun, workerPath], stdout: 'pipe', stderr: 'pipe' });
    const viaNodeSpawn = spawn(bun, [workerPath]);
    let nodeSpawnOut = '';
    viaNodeSpawn.stdout.on('data', (chunk) => {
      nodeSpawnOut += String(chunk);
    });
    const nodeSpawnClosed = new Promise((resolve) => viaNodeSpawn.on('close', resolve));

    const seen: Record<string, string> = {
      'Bun.spawn': await new Response(viaBunSpawn.stdout).text(),
      'Bun.spawn({cmd})': await new Response(viaBunSpawnObject.stdout).text(),
      'Bun.spawnSync': Bun.spawnSync([bun, workerPath]).stdout.toString(),
      'child_process.spawnSync': spawnSync(bun, [workerPath], { encoding: 'utf8' }).stdout,
      'child_process.execFileSync': execFileSync(bun, [workerPath], { encoding: 'utf8' }),
    };
    await nodeSpawnClosed;
    seen['child_process.spawn'] = nodeSpawnOut;

    const hermetic = 'CLAUDECODE= FORCE_COLOR=';
    expect(seen).toEqual(Object.fromEntries(Object.keys(seen).map((api) => [api, hermetic])));

    // Control: an explicit env still reaches the worker, so the empty values above are the preload's doing.
    const control = spawnSync(bun, [workerPath], {
      env: { ...process.env, CLAUDECODE: '1', FORCE_COLOR: '3' },
      encoding: 'utf8',
    });
    expect(control.stdout).toBe('CLAUDECODE=1 FORCE_COLOR=3');
  }, 60_000);
});
