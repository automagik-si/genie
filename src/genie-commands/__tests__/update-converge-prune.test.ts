/**
 * `update --post-delivery-converge` is the newly installed binary, so it is the only step of the
 * update that INTO a release which runs that release's code. Each case builds a real install
 * history in a disposable home and runs the real CLI against it.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  INSTALL_PAYLOAD_MEMBERS,
  InstallPromotionInterruptedError,
  promoteStagedInstall,
} from '../../lib/install-promotion.js';

const IDS = [
  '99999999-9999-4999-8999-999999999999',
  '77777777-7777-4777-8777-777777777777',
  '55555555-5555-4555-8555-555555555555',
  '33333333-3333-4333-8333-333333333333',
] as const;
const backup = (step: number) => `genie-prior-${IDS[step]}`;
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    spawnSync('chmod', ['-R', 'u+w', root]);
    rmSync(root, { recursive: true, force: true });
  }
});

function writePayload(directory: string, version: string): void {
  for (const name of INSTALL_PAYLOAD_MEMBERS) {
    if (name !== 'genie' && name !== 'VERSION' && name !== 'LICENSE') {
      mkdirSync(join(directory, name), { mode: 0o755 });
    }
  }
  writeFileSync(join(directory, 'LICENSE'), 'license\n', { mode: 0o644 });
  writeFileSync(join(directory, 'VERSION'), `${version}\n`, { mode: 0o644 });
  writeFileSync(join(directory, 'genie'), `#!/bin/sh\necho genie ${version}\n`);
  chmodSync(join(directory, 'genie'), 0o755);
}

function makeHost() {
  const root = mkdtempSync(join(tmpdir(), 'genie-converge-prune-'));
  roots.push(root);
  const home = join(root, 'home');
  const bin = join(home, 'bin');
  const previous = join(bin, '.previous');
  mkdirSync(bin, { recursive: true, mode: 0o700 });
  // Consent `none`: convergence touches no client, so the case needs no network.
  writeFileSync(
    join(home, '.integration-consent.json'),
    '{"schemaVersion":3,"selection":"none","state":"committed","revision":0}\n',
    { mode: 0o600 },
  );
  writePayload(bin, '1.0.0');

  /** One promotion as an earlier binary did it: journalled, and nothing pruned. */
  const install = (step: number, interrupt = false) => {
    const version = `${step + 2}.0.0`;
    const staging = join(bin, `.install-staging-${step}`);
    mkdirSync(staging, { mode: 0o700 });
    writePayload(staging, version);
    // The members the promotion publishes must replace real ones, as on an installed host.
    promoteStagedInstall({
      genieHome: home,
      stagingRoot: staging,
      expectedVersion: version,
      verifyVersion: () => undefined,
      dependencies: {
        randomId: () => IDS[step] as string,
        interruptAfterRename: (event) => interrupt && event.operation === 'publish-prior-binary',
      },
    });
  };
  const converge = () => {
    const child = spawnSync(
      process.execPath,
      [join(import.meta.dir, '..', '..', 'genie.ts'), 'update', '--post-delivery-converge'],
      { cwd: root, env: { ...process.env, HOME: root, GENIE_HOME: home }, encoding: 'utf8', timeout: 60_000 },
    );
    return { status: child.status, stdout: child.stdout, stderr: child.stderr };
  };
  const listed = () => readdirSync(previous).sort();
  return { root, home, bin, previous, install, converge, listed };
}

function pile() {
  const host = makeHost();
  for (let step = 0; step < 4; step++) host.install(step);
  return host;
}

/** A reboot can renumber the volume: each journal then records another `device`, and so another digest. */
function renumberVolume(home: string, id: string, boot: number): void {
  const path = join(home, '.install-history', `${id}.committed`, 'journal.json');
  const journal = JSON.parse(readFileSync(path, 'utf8'));
  for (const member of journal.members) {
    for (const identity of [member.incoming, member.prior]) {
      if (identity) Object.assign(identity, { device: String(1000 + boot), digest: String(boot).repeat(64) });
    }
  }
  writeFileSync(path, `${JSON.stringify(journal)}\n`);
}

describe('post-delivery convergence prunes prior binary backups', () => {
  test('cuts the pile to two, and a second run changes and says nothing more', () => {
    const host = pile();

    const first = host.converge();
    expect(first.status).toBe(0);
    expect(first.stderr).toBe('');
    expect(host.listed()).toEqual([backup(3), backup(2)].sort());

    const second = host.converge();
    expect(second).toEqual(first);
    expect(host.listed()).toEqual([backup(3), backup(2)].sort());
  }, 90_000);

  test('still finds the live binary after the volume was renumbered', () => {
    const host = pile();
    for (let step = 0; step < 4; step++) renumberVolume(host.home, IDS[step] as string, step + 1);

    expect(host.converge().status).toBe(0);
    expect(host.listed()).toEqual([backup(3), backup(2)].sort());
  }, 90_000);

  test('a removal failure is one stderr warning, with the same exit code and stdout', () => {
    const reference = pile();
    const clean = reference.converge();
    const host = pile();
    chmodSync(host.previous, 0o500);

    const failed = host.converge();

    expect(failed.status).toBe(clean.status);
    expect(failed.stdout.replaceAll(host.root, '')).toBe(clean.stdout.replaceAll(reference.root, ''));
    expect(failed.stderr.trim().split('\n')).toHaveLength(1);
    expect(failed.stderr).toContain('could not remove the old binary backup');
    expect(host.listed()).toHaveLength(4);
  }, 90_000);

  test.each<[string, (host: ReturnType<typeof makeHost>) => void]>([
    [
      'no journal published the live binary',
      (host) => {
        const live = join(host.bin, 'genie');
        copyFileSync(live, `${live}.copy`);
        renameSync(`${live}.copy`, live);
      },
    ],
    // Anchoring on the older journal would delete backups newer than the live binary.
    [
      'an older binary was moved back by hand',
      (host) => renameSync(join(host.previous, backup(2)), join(host.bin, 'genie')),
    ],
    ['there is no install history', (host) => rmSync(join(host.home, '.install-history'), { recursive: true })],
  ])(
    'removes nothing, silently, when %s',
    (_case, arrange) => {
      const host = pile();
      arrange(host);
      const before = host.listed();

      const result = host.converge();

      expect(result.status).toBe(0);
      expect(result.stderr).toBe('');
      expect(host.listed()).toEqual(before);
    },
    90_000,
  );

  test('removes nothing while a transaction is pending', () => {
    const host = makeHost();
    for (let step = 0; step < 3; step++) host.install(step);
    expect(() => host.install(3, true)).toThrow(InstallPromotionInterruptedError);
    const before = host.listed();
    expect(before).toHaveLength(4);

    expect(host.converge().status).toBe(0);
    expect(host.listed()).toEqual(before);
  }, 90_000);
});
