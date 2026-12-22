import { afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DeliveryEvidencePlatformId } from '../../lib/delivery-evidence-verify.js';
import { buildTestDeliveryEvidencePack } from '../../lib/delivery-evidence-verify.test-support.js';
import { scanPhysicalTree } from '../../lib/release-payload-proof.js';
import { VERSION } from '../../lib/version.js';

const RUNNER = join(import.meta.dir, '..', '..', '..', 'tests', 'support', 'update-publication-failure-runner.ts');
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot(label: string): string {
  const root = mkdtempSync(join(tmpdir(), `genie-${label}-`));
  roots.push(root);
  return root;
}

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function writeExecutable(path: string, source: string): void {
  writeFileSync(path, source);
  chmodSync(path, 0o755);
}

function platformId(): DeliveryEvidencePlatformId {
  if (process.platform === 'darwin') return 'darwin-arm64';
  if (process.arch === 'arm64') return 'linux-arm64';
  return 'linux-x64-glibc';
}

function buildReleasePayload(
  root: string,
  version: string,
): {
  tarball: string;
  binarySha256: string;
  payloadSha256: string;
} {
  const payload = join(root, 'payload');
  for (const directory of ['.agents', '.claude-plugin', 'plugins/genie', 'skills/review', 'templates']) {
    mkdirSync(join(payload, directory), { recursive: true, mode: 0o755 });
  }
  writeFileSync(join(payload, 'LICENSE'), 'test fixture\n', { mode: 0o644 });
  writeFileSync(join(payload, 'VERSION'), `${version}\n`, { mode: 0o644 });
  writeFileSync(join(payload, 'plugins', 'genie', 'plugin.txt'), 'authenticated plugin payload\n', { mode: 0o644 });
  writeFileSync(join(payload, 'skills', 'review', 'SKILL.md'), '# Review\n', { mode: 0o644 });
  writeFileSync(join(payload, 'templates', 'template.txt'), 'template\n', { mode: 0o644 });
  writeExecutable(
    join(payload, 'genie'),
    `#!/bin/sh\nif [ "\${1:-}" = "--version" ]; then printf 'genie ${version}\\n'; exit 0; fi\nexit 0\n`,
  );
  const tree = scanPhysicalTree(join(payload, 'plugins', 'genie'));
  if (tree.status !== 'ok' || tree.digest === undefined) throw new Error(`fixture tree is ${tree.status}`);
  const tarball = join(root, `genie-${version}-${platformId()}.tar.gz`);
  const archived = Bun.spawnSync(['tar', '-czf', tarball, '-C', payload, '.'], {
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (archived.exitCode !== 0) throw new Error(archived.stderr.toString());
  return { tarball, binarySha256: sha256(join(payload, 'genie')), payloadSha256: tree.digest };
}

describe('updateCommand publication boundary', () => {
  // Measured timeout (#3271): 0.25 s quiet; 0.66 s under the busy-CPU proof; 7.7 s on the loaded
  // gate host. 3x the slowest run, rounded up to 5 s. The cost is I/O, not CPU: 144 fsyncs on the
  // temp filesystem, one bun runner, tar and the post-update diagnostics' probes.
  function publish(oldVersion: string, version: string, verb: 'update' | 'upgrade', sourceBranch: string) {
    const root = tempRoot('update-command-publication');
    const genieHome = join(root, 'genie-home');
    const bin = join(genieHome, 'bin');
    const fakeBin = join(root, 'fake-bin');
    const fixture = join(root, 'fixture');
    mkdirSync(bin, { recursive: true, mode: 0o755 });
    mkdirSync(fakeBin);
    mkdirSync(fixture);

    writeExecutable(
      join(bin, 'genie'),
      `#!/bin/sh\nif [ "\${1:-}" = "--version" ]; then printf 'genie ${oldVersion}\\n'; exit 0; fi\nexit 0\n`,
    );
    writeExecutable(
      join(fakeBin, 'codex'),
      '#!/bin/sh\nif [ "$1" = "plugin" ] && [ "$2" = "list" ]; then printf \'{"installed":[]}\\n\'; exit 0; fi\nexit 1\n',
    );
    writeFileSync(
      join(genieHome, '.integration-consent.json'),
      `${JSON.stringify({
        schemaVersion: 3,
        selection: 'codex',
        state: 'committed',
        revision: 1,
        updatedAt: '2026-07-23T00:00:00.000Z',
      })}\n`,
    );
    const marker = join(genieHome, '.install-version');
    writeFileSync(marker, `${oldVersion}\n`);
    const release = buildReleasePayload(fixture, version);
    const pack = buildTestDeliveryEvidencePack({
      descriptor: {
        version,
        sourceBranch,
        channel: 'stable',
        platformId: platformId(),
        platformTriple: `${process.platform}-${process.arch}`,
        releaseTag: `v${version}`,
        releaseName: `genie-${version}-${platformId()}.tar.gz`,
        artifactSha256: sha256(release.tarball),
        installedBinarySha256: release.binarySha256,
        canonicalPayloadSha256: release.payloadSha256,
      },
    });
    const manifestPath = join(fixture, 'manifest.json');
    const descriptorPath = join(fixture, 'descriptor.json');
    const bundlePath = join(fixture, 'bundle.json');
    writeFileSync(manifestPath, pack.manifestBytes);
    writeFileSync(descriptorPath, pack.descriptorBytes);
    writeFileSync(bundlePath, pack.bundleBytes);
    // The update stages under os.tmpdir() and refuses a temp parent that group or other can
    // write (assertTrustedUpdateTempParent). Inherited, a host TMPDIR of mode 775 made the
    // runner refuse before promoting, so `--version` still printed the old 1.1.1 (#3271).
    // The runner gets a TMPDIR this test owns: a mode-0700 directory inside its own root.
    const runnerTmp = join(root, 'tmp');
    mkdirSync(runnerTmp, { mode: 0o700 });

    const env = { ...process.env };
    env.GENIE_BUNDLE_ROOT = undefined;
    env.GENIE_LIFECYCLE_LEASE_PATH = undefined;
    env.GENIE_LIFECYCLE_LEASE_OWNER = undefined;
    env.GENIE_UPDATE_ROLLBACK = undefined;
    env.GENIE_UPDATE_SYNC_ONLY = undefined;
    Object.assign(env, {
      HOME: join(root, 'user-home'),
      CODEX_HOME: join(root, 'codex-home'),
      GENIE_HOME: genieHome,
      GENIE_CHANNEL: 'stable',
      GENIE_TEST_TARBALL: release.tarball,
      GENIE_TEST_MANIFEST: manifestPath,
      GENIE_TEST_DESCRIPTOR: descriptorPath,
      GENIE_TEST_BUNDLE: bundlePath,
      NO_COLOR: '1',
      PATH: `${bin}:${fakeBin}:${process.env.PATH ?? ''}`,
      TMPDIR: runnerTmp,
      GENIE_TEST_VERB: verb,
      GENIE_UPDATE_NO_VERIFY: '1',
    });

    const result = Bun.spawnSync(['bun', RUNNER], { env, stdout: 'pipe', stderr: 'pipe' });
    const installed = Bun.spawnSync([join(bin, 'genie'), '--version'], { stdout: 'pipe', stderr: 'pipe' });
    expect(installed.exitCode).toBe(0);
    return {
      code: result.exitCode,
      output: `${result.stdout.toString()}\n${result.stderr.toString()}`,
      installed: installed.stdout.toString(),
    };
  }

  test('a verified candidate is promoted and its binding is proven against the delivered payload', () => {
    const { output, installed } = publish('1.1.1', VERSION, 'update', 'main');
    // The durable delivery record left with the Codex activation store; what the
    // promotion boundary still owns is the evidence→binary binding, so a
    // verified candidate promotes cleanly and nothing reports an incomplete
    // binding.
    expect(output).not.toContain('delivery binding incomplete');
    expect(output).not.toContain('"deliveryComplete":false');
    expect(installed).toContain(VERSION);
  }, 25_000);

  test('genie upgrade delivers a v7-labelled 7.x stable through the same boundary', () => {
    const { code, output, installed } = publish('6.261101.1', '7.261222.1', 'upgrade', 'v7');
    expect(output).not.toContain('delivery binding incomplete');
    expect(code).toBe(0);
    expect(installed).toContain('7.261222.1');
  }, 25_000);

  test('genie update from a 6 binary leaves an installed 7 alone', () => {
    const { code, output, installed } = publish('7.1.1', '7.261222.1', 'update', 'v7');
    expect(code).toBe(0);
    expect(output).toContain('Nothing was changed');
    expect(installed).toContain('7.1.1');
  }, 25_000);

  test('genie upgrade installs nothing when the evidence names another branch', () => {
    const { code, output, installed } = publish('6.261101.1', '7.261222.1', 'upgrade', 'v8');
    expect(code).toBe(1);
    expect(output).toContain('delivery evidence sourceBranch is invalid');
    expect(installed).toContain('6.261101.1');
  }, 25_000);
});
