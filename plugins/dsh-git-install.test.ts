import { expect, test } from 'bun:test';
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

/**
 * #3270: a git install builds a DSH plugin from a clone of the repository that has no root
 * `node_modules`, only what the plugin's own manifest declares. The plugins' `build.test.ts`
 * run inside the checkout, where an import that resolves only from the repository root
 * passes, so this file runs the real prepare in a copy shaped like the installer's.
 */
const REPO = resolve(import.meta.dir, '..');

const PLUGINS = [
  { dir: 'dsh-genie-board', bundles: ['board.js', 'client.js', 'index.js', 'workflows.js'] },
  { dir: 'dsh-workflow-loader', bundles: ['index.js'] },
] as const;

type Manifest = {
  scripts: { prepare: string };
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

async function manifestOf(dir: string): Promise<Manifest> {
  return JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as Manifest;
}

async function run(argv: string[], cwd: string) {
  const proc = Bun.spawn(argv, { cwd, stdout: 'pipe', stderr: 'pipe' });
  const [code, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { code, stdout, stderr };
}

/** The tracked files as they are in this working tree: no `node_modules`, no `dist/`. */
async function copyTracked(clone: string): Promise<void> {
  const listed = await run(['git', 'ls-files', '-z'], REPO);
  expect(listed.code, listed.stderr).toBe(0);
  for (const file of listed.stdout.split('\0').filter(Boolean)) {
    const source = join(REPO, file);
    // Symlinks and the docs submodule are no build input.
    if (!(await lstat(source)).isFile()) continue;
    await mkdir(dirname(join(clone, file)), { recursive: true });
    await cp(source, join(clone, file));
  }
}

for (const plugin of PLUGINS) {
  test(`${plugin.dir}: prepare builds in a copy holding only the plugin's own dependencies`, async () => {
    const clone = await mkdtemp(join(tmpdir(), 'genie-git-install-'));
    try {
      await copyTracked(clone);
      const root = join(clone, 'plugins', plugin.dir);
      const pkg = await manifestOf(root);
      // What the installer would fetch, taken from the checkout so this stays network-free.
      for (const name of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })) {
        const link = join(root, 'node_modules', name);
        await mkdir(dirname(link), { recursive: true });
        await symlink(await realpath(join(REPO, 'node_modules', name)), link, 'dir');
      }

      const prepare = await run(['/bin/sh', '-c', pkg.scripts.prepare], root);

      expect(prepare.code, prepare.stderr).toBe(0);
      expect((await readdir(join(root, 'dist'))).sort()).toEqual([...plugin.bundles]);
    } finally {
      await rm(clone, { recursive: true, force: true });
    }
  }, 60_000);
}

// A plugin's manifest is all a git install reads, so each one repeats a version the root
// also states. These keep the copies from drifting apart.
test('the plugins pin esbuild to exactly the version the root lockfile resolves', async () => {
  const lock = await readFile(join(REPO, 'bun.lock'), 'utf8');
  const locked = /^ {4}"esbuild": \["esbuild@([^"]+)"/m.exec(lock)?.[1];
  expect(locked).toBeString();
  for (const plugin of PLUGINS) {
    const pkg = await manifestOf(join(REPO, 'plugins', plugin.dir));
    expect(pkg.devDependencies?.esbuild, plugin.dir).toBe(locked as string);
  }
});

test('the board pins the same zod as the root', async () => {
  const board = await manifestOf(join(REPO, 'plugins', 'dsh-genie-board'));
  const root = await manifestOf(REPO);
  expect(board.devDependencies?.zod).toBeString();
  expect(board.devDependencies?.zod).toBe(root.dependencies?.zod as string);
});
