import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { createPublicKey, generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import {
  KEY_ID,
  type Lane,
  PLUGIN_DIR,
  type Packed,
  ROOT,
  baseOf,
  describe as describeTarball,
  manifest,
  pack,
  readPreviousLane,
  sequenceOf,
  signLane,
  verifyLane,
} from './plugin-lane';

const PACKED: Packed = {
  name: '@automagik/genie-dsh',
  version: '0.1.2',
  file: 'automagik-genie-dsh-0.1.2.tgz',
  integrity: 'sha512-abc',
  sha256: 'f'.repeat(64),
  size: 10302,
  dsh: '>=0.2.1-rc.2 <0.3.0',
  base: '3.3.0',
};
const COMMIT = 'a'.repeat(40);
const REPOSITORY = 'https://github.com/automagik-si/genie';
const ISSUED_AT = '2026-11-18T00:00:00Z';

/** The board as the lane packs it: its own 0.1.x line and no @automagik/bots-dsh peer. */
const BOARD: Packed = {
  name: '@automagik/genie-dsh-board',
  version: '0.1.0',
  file: 'automagik-genie-dsh-board-0.1.0.tgz',
  integrity: 'sha512-board',
  sha256: 'b'.repeat(64),
  size: 4242,
  dsh: '>=0.1.2-rc.1 <0.3.0-0',
  base: '0.0.0',
};
const BOARD_ENTRY = {
  name: BOARD.name,
  version: BOARD.version,
  url: `${REPOSITORY}/releases/download/genie-dsh-board-v${BOARD.version}/${BOARD.file}`,
  integrity: BOARD.integrity,
  sha256: BOARD.sha256,
  size: BOARD.size,
  engines: { dsh: BOARD.dsh },
};

/** A lane already published on the lane branch: one plugin, on that plugin's version. */
function previousLane(packed: Packed = PACKED): Lane {
  return manifest(packed, { commit: COMMIT, issuedAt: ISSUED_AT });
}

function keyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    keys: [{ keyId: KEY_ID, publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString() }],
  };
}

type YamlRecord = Record<string, unknown>;

function isRecord(value: unknown): value is YamlRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const LANE_WORKFLOW = join(ROOT, '.github/workflows/plugin-lane.yml');

function laneWorkflow(): YamlRecord {
  const parsed = Bun.YAML.parse(readFileSync(LANE_WORKFLOW, 'utf8')) as unknown;
  if (!isRecord(parsed)) throw new Error('plugin-lane.yml did not parse as a YAML mapping');
  return parsed;
}

function laneJob(id: string): YamlRecord {
  const jobs = laneWorkflow().jobs;
  if (!isRecord(jobs)) throw new Error('plugin-lane.yml has no jobs mapping');
  const definition = jobs[id];
  if (!isRecord(definition)) throw new Error(`plugin-lane.yml has no "${id}" job`);
  return definition;
}

function jobRuns(job: YamlRecord): string {
  if (!Array.isArray(job.steps)) return '';
  return job.steps
    .filter(isRecord)
    .map((step) => (typeof step.run === 'string' ? step.run : ''))
    .join('\n');
}

function jobUses(job: YamlRecord): string[] {
  if (!Array.isArray(job.steps)) return [];
  return job.steps.flatMap((step) => (isRecord(step) && typeof step.uses === 'string' ? [step.uses] : []));
}

describe('plugin lane', () => {
  test('sequence grows with every version, so an older lane is refused', () => {
    expect(sequenceOf('0.1.2')).toBe(10_002);
    expect(sequenceOf('0.2.0')).toBeGreaterThan(sequenceOf('0.1.9999'));
    expect(sequenceOf('1.0.0')).toBeGreaterThan(sequenceOf('0.9999.9999'));
    expect(() => sequenceOf('0.1.2-rc.1')).toThrow('not a release version');
  });

  test('base is the floor of the Bot team peer range, and a range without one is refused', () => {
    expect(baseOf('>=3.3.0')).toBe('3.3.0');
    expect(baseOf('>= 3.24.0 <4')).toBe('3.24.0');
    expect(() => baseOf('^3.3.0')).toThrow('no >= floor');
    expect(() => baseOf(undefined)).toThrow('no >= floor');
  });

  test("the manifest is Automagik's schema 1, publisher genie, the tarball on its own versioned release", () => {
    const lane = manifest(PACKED, { commit: COMMIT, issuedAt: '2026-10-26T04:00:00Z' });
    expect(lane).toMatchObject({
      schemaVersion: 1,
      publisher: 'genie',
      keyId: KEY_ID,
      sequence: 10_002,
      version: '0.1.2',
      commit: COMMIT,
      base: '3.3.0',
    });
    expect(lane.plugins).toEqual([
      {
        name: '@automagik/genie-dsh',
        version: '0.1.2',
        url: 'https://github.com/automagik-si/genie/releases/download/genie-dsh-v0.1.2/automagik-genie-dsh-0.1.2.tgz',
        integrity: 'sha512-abc',
        sha256: 'f'.repeat(64),
        size: 10302,
        engines: { dsh: '>=0.2.1-rc.2 <0.3.0' },
      },
    ]);
    expect(() => manifest(PACKED, { commit: 'HEAD', issuedAt: 'x' })).toThrow('not a commit');
  });

  test('a signed lane verifies, and a changed byte, another key or another publisher does not', () => {
    const { privatePem, keys } = keyPair();
    const bytes = Buffer.from(JSON.stringify(manifest(PACKED, { commit: COMMIT, issuedAt: '2026-10-26T04:00:00Z' })));
    const signature = signLane(bytes, privatePem);
    expect(verifyLane(bytes, `${signature}\n`, keys).version).toBe('0.1.2');
    const tampered = Buffer.from(bytes.toString().replace('0.1.2', '0.1.3'));
    expect(() => verifyLane(tampered, signature, keys)).toThrow('signature does not match');
    expect(() => verifyLane(bytes, signature, keyPair().keys)).toThrow('signature does not match');
    expect(() => verifyLane(bytes, signature, [{ ...keys[0], keyId: 'other' }] as typeof keys)).toThrow(
      'no key genie-2026-10',
    );
    const automagik = Buffer.from(bytes.toString().replace('"publisher":"genie"', '"publisher":"automagik"'));
    expect(() => verifyLane(automagik, signLane(automagik, privatePem), keys)).toThrow('publisher automagik');
  });

  test('plugin-lane/keys.json lists the key the lane is signed with, as an ed25519 SPKI PEM', () => {
    const { keys } = JSON.parse(readFileSync(join(ROOT, 'plugin-lane', 'keys.json'), 'utf8'));
    const key = keys.find((entry: { keyId: string }) => entry.keyId === KEY_ID);
    expect(key).toBeDefined();
    expect(createPublicKey(key.publicKey).asymmetricKeyType).toBe('ed25519');
  });

  test('the real genie-dsh packs, and a released tarball is described from its own bytes as npm did', () => {
    const dir = mkdtempSync(join(tmpdir(), 'plugin-lane-'));
    try {
      const packed = pack(dir);
      const version = JSON.parse(readFileSync(join(PLUGIN_DIR, 'package.json'), 'utf8')).version;
      expect(packed).toMatchObject({
        name: '@automagik/genie-dsh',
        version,
        file: `automagik-genie-dsh-${version}.tgz`,
      });
      expect(packed.integrity).toStartWith('sha512-');
      expect(describeTarball(join(dir, packed.file))).toEqual(packed);
      // The workflow passes a folder relative to the checkout root; npm packs from the plugin's.
      rmSync(join(dir, packed.file));
      expect(pack(relative(process.cwd(), dir))).toEqual(packed);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('the real board packs self-contained, with its own version and no Bot team base', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'plugin-lane-board-'));
    try {
      const packed = pack(dir, 'genie-dsh-board');
      const pkg = JSON.parse(readFileSync(join(ROOT, 'plugins/dsh-genie-board/package.json'), 'utf8'));
      expect(packed).toMatchObject({
        name: '@automagik/genie-dsh-board',
        version: pkg.version,
        file: `automagik-genie-dsh-board-${pkg.version}.tgz`,
        dsh: pkg.engines.dsh,
      });
      // The board declares no @automagik/bots-dsh peer: every app is at or past its base.
      expect(packed.base).toBe('0.0.0');
      expect(describeTarball(join(dir, packed.file))).toEqual(packed);

      const tarball = join(dir, packed.file);
      const members = execFileSync('tar', ['-tzf', tarball], { encoding: 'utf8' }).trim().split('\n').sort();
      for (const member of [
        'package/NOTICE',
        'package/README.md',
        'package/agent.cordis.yml',
        'package/cordis.patch.yml',
        'package/dist/board.js',
        'package/dist/client.js',
        'package/dist/index.js',
        'package/dist/workflows.js',
        'package/package.json',
      ])
        expect(members).toContain(member);

      // The welcome installer matches each tarball against the entry: the packed package holds the
      // published version, and the lane entry names the same bytes.
      const manifest = JSON.parse(
        execFileSync('tar', ['-xzOf', tarball, 'package/package.json'], { encoding: 'utf8' }),
      );
      expect(manifest.version).toBe(packed.version);
      expect(manifest.minimumGenieVersion).toBe(pkg.minimumGenieVersion);
      // The floor the packed Host enforces is the floor its manifest declares.
      execFileSync('tar', ['-xzf', tarball, '-C', dir]);
      const host = await import(join(dir, 'package/dist/index.js'));
      expect(host.minimumGenieVersion).toBe(manifest.minimumGenieVersion);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // What origin/dev's script printed for PACKED: released readers hold this shape.
  const DEV_LANE_BYTES = `{
  "schemaVersion": 1,
  "publisher": "genie",
  "keyId": "genie-2026-10",
  "sequence": 10002,
  "issuedAt": "2026-11-18T00:00:00Z",
  "repository": "https://github.com/automagik-si/genie",
  "version": "0.1.2",
  "commit": "${COMMIT}",
  "base": "3.3.0",
  "plugins": [
    {
      "name": "@automagik/genie-dsh",
      "version": "0.1.2",
      "url": "https://github.com/automagik-si/genie/releases/download/genie-dsh-v0.1.2/automagik-genie-dsh-0.1.2.tgz",
      "integrity": "sha512-abc",
      "sha256": "${'f'.repeat(64)}",
      "size": 10302,
      "engines": {
        "dsh": ">=0.2.1-rc.2 <0.3.0"
      }
    }
  ]
}`;

  test("genie-dsh's lane is byte for byte what the lane already published was built with", () => {
    for (const previous of [undefined, previousLane()]) {
      const lane = manifest(PACKED, { commit: COMMIT, issuedAt: ISSUED_AT, previous });
      expect(JSON.stringify(lane, null, 2)).toBe(DEV_LANE_BYTES);
    }
  });

  test("the board has its own lane: the same schema, only the board, on the board's version", () => {
    expect(manifest(BOARD, { commit: COMMIT, issuedAt: ISSUED_AT })).toEqual({
      schemaVersion: 1,
      publisher: 'genie',
      keyId: KEY_ID,
      sequence: sequenceOf('0.1.0'),
      issuedAt: ISSUED_AT,
      repository: REPOSITORY,
      version: '0.1.0',
      commit: COMMIT,
      base: '0.0.0',
      plugins: [BOARD_ENTRY],
    });
  });

  /** The lane of `was` with `change` applied, published over the lane of `was`. */
  const publishOver = (plugin: Packed, was: Partial<Packed>, change: Partial<Packed>) => () =>
    manifest(
      { ...plugin, ...change },
      { commit: COMMIT, issuedAt: ISSUED_AT, previous: previousLane({ ...plugin, ...was }) },
    );

  test('each lane refuses a rollback of its own plugin', () => {
    for (const plugin of [PACKED, BOARD]) {
      for (const [older, newer] of [
        ['0.1.2', '0.1.3'],
        ['0.9.0', '0.10.0'],
      ] as const) {
        expect(publishOver(plugin, { version: newer }, { version: older })).toThrow(
          `${plugin.name} ${older} is older than the published ${newer}`,
        );
        expect(publishOver(plugin, { version: older }, { version: newer, sha256: 'e'.repeat(64) })).not.toThrow();
      }
      expect(publishOver(plugin, {}, { version: '9.0.0-rc.1' })).toThrow('not a release version');
    }
  });

  test('each lane keeps the bytes and the DSH range of a published version', () => {
    for (const plugin of [PACKED, BOARD]) {
      for (const change of [
        { sha256: 'e'.repeat(64) },
        { integrity: 'sha512-other' },
        { size: 1 },
        { dsh: '>=0.1.0' },
      ]) {
        expect(publishOver(plugin, {}, change)).toThrow('is already published with other contents');
      }
      expect(publishOver(plugin, {}, {})).not.toThrow();
    }
  });

  test("one lane never continues another's", () => {
    for (const [plugin, other] of [
      [PACKED, BOARD],
      [BOARD, PACKED],
    ] as const) {
      expect(() => manifest(plugin, { commit: COMMIT, issuedAt: ISSUED_AT, previous: previousLane(other) })).toThrow(
        `this lane drops ${other.name}`,
      );
    }
  });

  test('the workflow starts a first lane only when the remote says it has none', () => {
    const steps = laneJob('publish').steps as YamlRecord[];
    const script = steps.find((step) => step.name === 'Lane branch')?.run as string;
    const dir = mkdtempSync(join(tmpdir(), 'plugin-lane-branch-'));
    try {
      // A git that answers ls-remote with LS_EXIT and records the other commands.
      writeFileSync(
        join(dir, 'git'),
        '#!/bin/sh\nif [ "$1" = ls-remote ]; then exit "$LS_EXIT"; fi\necho "$1" >> calls\n',
        { mode: 0o755 },
      );
      const run = (status: number) => {
        rmSync(join(dir, 'calls'), { force: true });
        writeFileSync(join(dir, 'output'), '');
        const ran = Bun.spawnSync(['bash', '-e', '-c', script], {
          cwd: dir,
          env: {
            PATH: `${dir}:${process.env.PATH}`,
            LS_EXIT: String(status),
            GITHUB_OUTPUT: join(dir, 'output'),
            GITHUB_REPOSITORY: 'o/r',
            GH_TOKEN: 'none',
          },
        });
        const read = (file: string) => (existsSync(join(dir, file)) ? readFileSync(join(dir, file), 'utf8') : '');
        return { ok: ran.exitCode === 0, calls: read('calls'), output: read('output') };
      };
      expect(run(0)).toEqual({ ok: true, calls: 'clone\n', output: 'previous=lane\n' });
      // --exit-code's "no such branch": the first publish.
      expect(run(2)).toEqual({ ok: true, calls: 'init\n', output: '' });
      // Anything else (network, authentication) is a lane that could not be read.
      expect(run(128)).toEqual({ ok: false, calls: '', output: '' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a previous lane is trusted only once its signature verifies against the lane key', () => {
    const { privatePem, keys } = keyPair();
    const dir = mkdtempSync(join(tmpdir(), 'plugin-lane-previous-'));
    try {
      for (const [plugin, file] of [
        [PACKED, 'lane.json'],
        [BOARD, 'board.json'],
      ] as const) {
        const bytes = Buffer.from(JSON.stringify(previousLane(plugin)));
        writeFileSync(join(dir, file), bytes);
        writeFileSync(join(dir, `${file}.sig`), `${signLane(bytes, privatePem)}\n`);
        expect(readPreviousLane(dir, plugin.name, keys)?.version).toBe(plugin.version);

        writeFileSync(join(dir, file), bytes.toString().replace('"size":', '"size":1'));
        expect(() => readPreviousLane(dir, plugin.name, keys)).toThrow('signature does not match');
        // Another key does not stand for this lane either.
        writeFileSync(join(dir, file), bytes);
        expect(() => readPreviousLane(dir, plugin.name, keyPair().keys)).toThrow('signature does not match');
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('only the board may find no pair on the lane branch; half a pair is unreadable', () => {
    const { keys } = keyPair();
    const dir = mkdtempSync(join(tmpdir(), 'plugin-lane-missing-'));
    try {
      expect(() => readPreviousLane(dir, PACKED.name, keys)).toThrow('no readable lane.json');
      expect(readPreviousLane(dir, BOARD.name, keys)).toBeUndefined();
      // A checkout that is not there is not an empty one.
      expect(() => readPreviousLane(join(dir, 'gone'), BOARD.name, keys)).toThrow();

      writeFileSync(join(dir, 'board.json'), JSON.stringify(previousLane(BOARD)));
      expect(() => readPreviousLane(dir, BOARD.name, keys)).toThrow('no readable board.json.sig');
      rmSync(join(dir, 'board.json'));
      writeFileSync(join(dir, 'board.json.sig'), 'x');
      expect(() => readPreviousLane(dir, BOARD.name, keys)).toThrow('no readable board.json in');

      writeFileSync(join(dir, 'lane.json'), JSON.stringify(previousLane()));
      expect(() => readPreviousLane(dir, PACKED.name, keys)).toThrow('no readable lane.json.sig');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('the lane workflow packs without a token and publishes without installing or building', () => {
    const workflow = laneWorkflow();
    const pack = laneJob('pack');
    const publish = laneJob('publish');

    // The workflow grants nothing by default; each job states its own token.
    expect(workflow.permissions).toEqual({});
    expect(pack.permissions).toEqual({ contents: 'read' });
    expect(publish.permissions).toEqual({ contents: 'write' });
    expect(publish.needs).toBe('pack');

    // Packing runs the board's prepare build, so it holds no secret and produces the bytes.
    expect(JSON.stringify(pack)).not.toContain('secrets.');
    expect(jobRuns(pack)).toContain('bun install --frozen-lockfile --ignore-scripts');
    expect(jobRuns(pack)).toContain('plugin-lane.ts pack dist "$PLUGIN"');
    expect(jobUses(pack).some((uses) => uses.startsWith('actions/upload-artifact@'))).toBe(true);

    // Publishing holds the write token and the key: it installs nothing and builds nothing.
    expect(JSON.stringify(publish)).toContain('secrets.PLUGIN_LANE_KEY');
    expect(jobRuns(publish)).not.toContain('bun install');
    expect(jobRuns(publish)).not.toContain('npm ');
    expect(jobRuns(publish)).not.toContain('pack dist');
    expect(jobUses(publish).some((uses) => uses.startsWith('actions/download-artifact@'))).toBe(true);

    // Every action is pinned to a full commit sha.
    for (const uses of [...jobUses(pack), ...jobUses(publish)]) expect(uses).toMatch(/@[0-9a-f]{40}$/);
  });

  test('the workflow packs and publishes each plugin on its own, one push at a time', () => {
    const strategy = (job: string) => laneJob(job).strategy as YamlRecord;
    const plugins = (job: string) =>
      ((strategy(job).matrix as YamlRecord).include as YamlRecord[]).map((leg) => leg.plugin);
    for (const job of ['pack', 'publish']) {
      expect(plugins(job)).toEqual(['genie-dsh', 'genie-dsh-board']);
      expect(strategy(job)['fail-fast']).toBe(false);
    }
    // Both legs push to the one lane branch.
    expect(strategy('publish')['max-parallel']).toBe(1);
    // Each pack leg hands over its own artifact, and a failed one does not skip the other's publish.
    for (const job of ['pack', 'publish']) {
      expect(JSON.stringify(laneJob(job))).toContain('plugin-lane-${{ matrix.plugin }}');
    }
    expect(laneJob('publish').if).toContain('!cancelled()');

    const workflow = readFileSync(LANE_WORKFLOW, 'utf8');
    expect(workflow).toContain("'plugins/dsh-genie-board/**'");
    expect(workflow).toContain("'plugins/genie-dsh/**'");
    expect(workflow).not.toContain('dsh-workflow-loader');
  });

  test('the lane is published from dev and from nowhere else', () => {
    expect(laneJob('publish').if).toBe("${{ !cancelled() && github.ref == 'refs/heads/dev' }}");
  });
});

/**
 * The publish job's own steps, run with bash and git against a local remote. `gh` is a folder of
 * releases, and the checkout is a copy of the script and the plugin manifests with a test key.
 */
function publishSandbox() {
  const root = mkdtempSync(join(tmpdir(), 'plugin-lane-publish-'));
  const checkout = join(root, 'checkout');
  const remote = join(root, 'remote.git');
  const releases = join(root, 'releases');
  const bin = join(root, 'bin');
  const { privatePem, keys } = keyPair();
  for (const dir of [releases, bin, join(checkout, 'scripts'), join(checkout, 'plugin-lane')]) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(join(checkout, 'scripts/plugin-lane.ts'), readFileSync(join(ROOT, 'scripts/plugin-lane.ts')));
  writeFileSync(join(checkout, 'plugin-lane/keys.json'), JSON.stringify({ keys }));
  writeFileSync(
    join(bin, 'gh'),
    `#!/bin/bash
verb=$2 tag=$3
case "$verb" in
  view) [ -d "$RELEASES/$tag" ] || exit 1; case "$*" in *targetCommitish*) cat "$RELEASES/$tag/target" ;; esac ;;
  download)
    while [ $# -gt 0 ]; do case "$1" in --pattern) pattern=$2 ;; --dir) dir=$2 ;; esac; shift; done
    mkdir -p "$dir" && cp "$RELEASES/$tag/$pattern" "$dir/" ;;
  create)
    file=$4; while [ $# -gt 0 ]; do [ "$1" = --target ] && target=$2; shift; done
    mkdir "$RELEASES/$tag" && cp "$file" "$RELEASES/$tag/" && echo "$target" > "$RELEASES/$tag/target" ;;
esac
`,
    { mode: 0o755 },
  );

  const env: Record<string, string> = {
    PATH: `${bin}:${dirname(process.execPath)}:${process.env.PATH}`,
    HOME: root,
    RELEASES: releases,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `url.file://${remote}.insteadOf`,
    GIT_CONFIG_VALUE_0: 'https://x-access-token:none@github.com/o/r.git',
  };
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@invalid', ...args], {
      cwd,
      env,
      encoding: 'utf8',
    }).trim();
  git(root, 'init', '-q', '--bare', remote);
  git(checkout, 'init', '-q', '-b', 'dev');
  writeFileSync(join(checkout, '.gitignore'), 'dist/\nlane/\n');

  const DIRS = { 'genie-dsh': 'genie-dsh', 'genie-dsh-board': 'dsh-genie-board' } as const;
  type Plugin = keyof typeof DIRS;
  const versions: Record<Plugin, string> = { 'genie-dsh': '0.2.4', 'genie-dsh-board': '0.1.0' };
  const commit = () => {
    git(checkout, 'add', '-A');
    git(checkout, 'commit', '-q', '--allow-empty', '-m', 'change');
  };
  /** The checkout declares `version` for `plugin`, committed. */
  const bump = (plugin: Plugin, version: string) => {
    versions[plugin] = version;
    const source = JSON.parse(readFileSync(join(ROOT, 'plugins', DIRS[plugin], 'package.json'), 'utf8'));
    mkdirSync(join(checkout, 'plugins', DIRS[plugin]), { recursive: true });
    writeFileSync(join(checkout, 'plugins', DIRS[plugin], 'package.json'), JSON.stringify({ ...source, version }));
    commit();
  };
  bump('genie-dsh', versions['genie-dsh']);
  bump('genie-dsh-board', versions['genie-dsh-board']);
  /** A file of the plugin changes with no version bump. */
  const touch = (plugin: Plugin) => {
    writeFileSync(join(checkout, 'plugins', DIRS[plugin], 'NOTES'), 'changed');
    commit();
  };

  const publishJob = laneJob('publish');
  const legs = (publishJob.strategy as YamlRecord | undefined)?.matrix as YamlRecord | undefined;

  /** One matrix leg, step by step; `packed: false` is a pack leg that left no artifact. */
  const publish = (plugin: Plugin, { packed = true } = {}) => {
    const matrix = (legs?.include as Record<string, string>[] | undefined)?.find((leg) => leg.plugin === plugin) ?? {};
    for (const left of ['dist', 'lane']) rmSync(join(checkout, left), { recursive: true, force: true });
    mkdirSync(join(checkout, 'dist'));
    if (packed) {
      const file = `automagik-${plugin}-${versions[plugin]}.tgz`;
      writeFileSync(join(checkout, 'dist', file), `${plugin} ${versions[plugin]}`);
      const described = execFileSync(process.execPath, ['scripts/plugin-lane.ts', 'describe', `dist/${file}`], {
        cwd: checkout,
        env,
      });
      writeFileSync(join(checkout, 'dist/packed.json'), described);
    }
    const outputs: Record<string, Record<string, string>> = {};
    const fill = (value: string) =>
      value.replace(/\$\{\{\s*([^}]+?)\s*\}\}/g, (_, expression: string) => {
        const [scope, a, , b] = expression.split('.') as [string, string, string?, string?];
        if (scope === 'matrix') return matrix[a] ?? '';
        if (scope === 'steps') return outputs[a]?.[b as string] ?? '';
        if (expression === 'secrets.PLUGIN_LANE_KEY') return privatePem;
        throw new Error(`the test cannot resolve ${expression}`);
      });
    for (const step of publishJob.steps as YamlRecord[]) {
      if (typeof step.run !== 'string') continue;
      const output = join(root, 'output');
      writeFileSync(output, '');
      const stepEnv = Object.fromEntries(
        Object.entries((step.env ?? {}) as Record<string, string>).map(([name, value]) => [name, fill(value)]),
      );
      const ran = Bun.spawnSync(['bash', '-e', '-c', fill(step.run)], {
        cwd: checkout,
        env: {
          ...env,
          ...stepEnv,
          GH_TOKEN: 'none',
          GITHUB_OUTPUT: output,
          GITHUB_REPOSITORY: 'o/r',
          GITHUB_SHA: git(checkout, 'rev-parse', 'HEAD'),
        },
      });
      if (typeof step.id === 'string') {
        outputs[step.id] = Object.fromEntries(
          readFileSync(output, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map((line) => line.split('=') as [string, string]),
        );
      }
      if (ran.exitCode !== 0) return { ok: false, log: `${ran.stdout}${ran.stderr}` };
    }
    return { ok: true, log: '' };
  };

  const files = () => git(root, '--git-dir', remote, 'ls-tree', '--name-only', 'lane').split('\n').filter(Boolean);
  /** A file of the lane branch, byte for byte. */
  const published = (file: string) =>
    execFileSync('git', ['--git-dir', remote, 'show', `lane:${file}`], { env, encoding: 'utf8' });
  const lane = (file: string) => {
    const bytes = Buffer.from(published(file));
    return verifyLane(bytes, published(`${file}.sig`), keys);
  };
  const released = () => readdirSync(releases).sort();
  const cleanup = () => rmSync(root, { recursive: true, force: true });
  return { publish, bump, touch, files, published, lane, released, cleanup };
}

/** The sandbox with genie-dsh's lane already on the branch, as it is today. */
function withDshLane(body: (box: ReturnType<typeof publishSandbox>) => void) {
  const box = publishSandbox();
  try {
    expect(box.publish('genie-dsh')).toEqual({ ok: true, log: '' });
    body(box);
  } finally {
    box.cleanup();
  }
}

const DSH_PAIR = ['lane.json', 'lane.json.sig'];
const BOARD_PAIR = ['board.json', 'board.json.sig'];

describe('plugin lane publish job', () => {
  const bytesOf = (box: ReturnType<typeof publishSandbox>, pair: string[]) => pair.map(box.published);
  const names = (box: ReturnType<typeof publishSandbox>, file: string) => box.lane(file).plugins.map((p) => p.name);

  test('the first board publish adds its pair and leaves lane.json as genie-dsh alone, byte for byte', () => {
    withDshLane((box) => {
      expect(box.files()).toEqual(DSH_PAIR);
      const before = bytesOf(box, DSH_PAIR);
      expect(box.publish('genie-dsh-board')).toEqual({ ok: true, log: '' });
      expect(box.files()).toEqual([...BOARD_PAIR, ...DSH_PAIR]);
      expect(bytesOf(box, DSH_PAIR)).toEqual(before);
      expect(names(box, 'lane.json')).toEqual(['@automagik/genie-dsh']);
      expect(box.lane('lane.json')).toMatchObject({ version: '0.2.4', sequence: 20_004 });
      expect(names(box, 'board.json')).toEqual(['@automagik/genie-dsh-board']);
      expect(box.lane('board.json')).toMatchObject({ version: '0.1.0', sequence: 10_000, base: '0.0.0' });
    });
  });

  test("publishing genie-dsh leaves the board's pair byte for byte", () => {
    withDshLane((box) => {
      box.publish('genie-dsh-board');
      const before = bytesOf(box, BOARD_PAIR);
      box.bump('genie-dsh', '0.2.5');
      expect(box.publish('genie-dsh')).toEqual({ ok: true, log: '' });
      expect(box.lane('lane.json').version).toBe('0.2.5');
      expect(bytesOf(box, BOARD_PAIR)).toEqual(before);
    });
  });

  test('a board that cannot be published does not hold genie-dsh back', () => {
    withDshLane((box) => {
      box.publish('genie-dsh-board');
      box.touch('genie-dsh-board');
      box.bump('genie-dsh', '0.2.5');
      const failed = box.publish('genie-dsh-board');
      expect(failed.ok).toBe(false);
      expect(failed.log).toContain('plugin-lane.board_bump_required');
      expect(box.publish('genie-dsh', { packed: true })).toEqual({ ok: true, log: '' });
      expect(box.lane('lane.json').version).toBe('0.2.5');
      expect(box.lane('board.json').version).toBe('0.1.0');

      // A board whose pack leg failed: its publish leg fails, and genie-dsh's does not.
      box.bump('genie-dsh-board', '0.1.1');
      box.bump('genie-dsh', '0.2.6');
      expect(box.publish('genie-dsh-board', { packed: false }).ok).toBe(false);
      expect(box.publish('genie-dsh')).toEqual({ ok: true, log: '' });
    });
    // Four publishes in real Git repositories: about 1 s on Linux, 2 to 5 s on the macOS runners.
  }, 20_000);

  test('a genie-dsh that cannot be published does not hold the board back', () => {
    withDshLane((box) => {
      box.publish('genie-dsh-board');
      box.bump('genie-dsh', '0.2.3');
      box.bump('genie-dsh-board', '0.1.1');
      const before = bytesOf(box, DSH_PAIR);
      expect(box.publish('genie-dsh').log).toContain('0.2.3 is older than the published 0.2.4');
      expect(box.publish('genie-dsh-board')).toEqual({ ok: true, log: '' });
      expect(box.lane('board.json').version).toBe('0.1.1');
      expect(bytesOf(box, DSH_PAIR)).toEqual(before);
    });
  });

  test('a rollback is refused before anything is released, on either lane', () => {
    withDshLane((box) => {
      box.bump('genie-dsh-board', '0.1.1');
      box.publish('genie-dsh-board');
      const released = box.released();
      const before = bytesOf(box, [...DSH_PAIR, ...BOARD_PAIR]);
      for (const [plugin, older] of [
        ['genie-dsh', '0.2.3'],
        ['genie-dsh-board', '0.1.0'],
      ] as const) {
        box.bump(plugin, older);
        expect(box.publish(plugin).log).toContain(`${older} is older than the published`);
      }
      expect(box.released()).toEqual(released);
      expect(bytesOf(box, [...DSH_PAIR, ...BOARD_PAIR])).toEqual(before);
    });
  });
});
