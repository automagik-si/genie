#!/usr/bin/env bun
/**
 * Genie's plugin lanes: genie-dsh and the Genie board are published without a Genie CLI release
 * or an Automagik one. The shape is Automagik's (automagik-si/automagik plugin-lane/README.md,
 * schemaVersion 1): a signed manifest on the `lane` branch of this repository, each tarball on
 * its own immutable release. Not on a rolling release as Automagik's is: this repository's
 * releases are immutable, so a published one takes no new files.
 *
 * Each plugin has its own lane, a signed pair of files that names it alone:
 *
 *   https://raw.githubusercontent.com/automagik-si/genie/lane/lane.json    genie-dsh (+ .sig)
 *   https://raw.githubusercontent.com/automagik-si/genie/lane/board.json   the board (+ .sig)
 *
 * Released Automagik apps refuse a lane.json that names anything but genie-dsh, so lane.json
 * never gains a second plugin.
 *
 * The signature is ed25519 over the exact bytes of the manifest, detached, base64; the public
 * keys are plugin-lane/keys.json, and the private key exists only as the PLUGIN_LANE_KEY
 * Actions secret. .github/workflows/plugin-lane.yml runs each step:
 *
 *   bun scripts/plugin-lane.ts pack <dir> [plugin]                 npm pack one plugin into dir; print its entry
 *   bun scripts/plugin-lane.ts describe <tgz>                     the same entry for a tarball already released
 *   bun scripts/plugin-lane.ts manifest <packed.json> <commit> <issuedAt> [lane-dir]   print lane.json
 *   bun scripts/plugin-lane.ts sign <lane.json>                    print its signature (PLUGIN_LANE_KEY, PEM)
 *   bun scripts/plugin-lane.ts verify <lane.json> <lane.json.sig>  check it against plugin-lane/keys.json
 */
// Every import is a node builtin on purpose: .github/workflows/plugin-lane.yml's publish job
// (contents: write, the PLUGIN_LANE_KEY secret) runs this file without installing or building
// anything, and a package import here would make that job fetch and execute third-party code.
import { execFileSync } from 'node:child_process';
import { createHash, createPrivateKey, createPublicKey, sign as signBytes, verify as verifyBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

export const ROOT = join(import.meta.dir, '..');
export const SCHEMA_VERSION = 1;
export const PUBLISHER = 'genie';
export const KEY_ID = 'genie-2026-10';
export const REPOSITORY = 'https://github.com/automagik-si/genie';

/** One package and its lane: where it lives, what npm calls its tarball, its release tag. */
export interface PluginSpec {
  id: PluginId;
  name: string;
  dir: string;
  tarballPrefix: string;
  releasePrefix: string;
  /** The manifest's name on the lane branch: `<lane>.json` and `<lane>.json.sig`. */
  lane: 'lane' | 'board';
  /** Set for a plugin with no Bot team peer: its `base`, and its lane may start on an existing branch. */
  peerless?: { base: string };
}
export type PluginId = 'genie-dsh' | 'genie-dsh-board';

const GENIE_DSH: PluginSpec = {
  id: 'genie-dsh',
  name: '@automagik/genie-dsh',
  dir: join(ROOT, 'plugins', 'genie-dsh'),
  tarballPrefix: 'automagik-genie-dsh-',
  releasePrefix: 'genie-dsh-v',
  lane: 'lane',
};
const GENIE_DSH_BOARD: PluginSpec = {
  id: 'genie-dsh-board',
  name: '@automagik/genie-dsh-board',
  dir: join(ROOT, 'plugins', 'dsh-genie-board'),
  tarballPrefix: 'automagik-genie-dsh-board-',
  releasePrefix: 'genie-dsh-board-v',
  lane: 'board',
  // A reader takes a lane only on an app at or past its base: 0.0.0 is every app.
  peerless: { base: '0.0.0' },
};
export const PLUGINS: readonly PluginSpec[] = [GENIE_DSH, GENIE_DSH_BOARD];
/** The genie-dsh package, lane.json's one member. */
export const PLUGIN_DIR = GENIE_DSH.dir;

/** A tarball name matches the longest prefix first: the board's starts with genie-dsh's. */
const BY_LONGEST_PREFIX = [...PLUGINS].sort((a, b) => b.tarballPrefix.length - a.tarballPrefix.length);

/** What `pack` writes: the tarball npm made, and what describes its bytes. */
export interface Packed {
  name: string;
  version: string;
  file: string;
  integrity: string;
  sha256: string;
  size: number;
  /** The plugin's own DSH range (package.json engines.dsh). */
  dsh: string;
  /** The lowest Bot team release the plugin runs on (its @automagik/bots-dsh peer range). */
  base: string;
}

export interface Lane {
  schemaVersion: number;
  publisher: typeof PUBLISHER;
  keyId: string;
  sequence: number;
  issuedAt: string;
  repository: string;
  version: string;
  commit: string;
  base: string;
  plugins: {
    name: string;
    version: string;
    url: string;
    integrity: string;
    sha256: string;
    size: number;
    engines: { dsh: string };
  }[];
}

export interface LaneKey {
  keyId: string;
  publicKey: string;
}

export interface ManifestOptions {
  commit: string;
  issuedAt: string;
  /** The lane already on the lane branch, verified by `readPreviousLane`; it orders the next lane. */
  previous?: Lane;
}

/** A version's place in the lane's order, so a consumer refuses an older lane: M.m.p as M·10⁸ + m·10⁴ + p. */
export function sequenceOf(version: string): number {
  const match = /^(\d{1,4})\.(\d{1,4})\.(\d{1,4})$/.exec(version);
  if (!match) throw new Error(`not a release version: ${version}`);
  return Number(match[1]) * 100_000_000 + Number(match[2]) * 10_000 + Number(match[3]);
}

/** The floor of a `>=x.y.z` peer range: the Bot team release the plugin was built against. */
export function baseOf(peerRange: string | undefined): string {
  const match = /^>=\s*(\d+\.\d+\.\d+)/.exec(peerRange ?? '');
  if (!match?.[1]) throw new Error(`@automagik/bots-dsh peer range has no >= floor: ${peerRange}`);
  return match[1];
}

function pluginOf(id: string): PluginSpec {
  const spec = PLUGINS.find((plugin) => plugin.id === id);
  if (!spec) throw new Error(`lane: unknown plugin ${id} (expected ${PLUGINS.map((plugin) => plugin.id).join(' | ')})`);
  return spec;
}

function specOf(name: string): PluginSpec {
  const spec = PLUGINS.find((plugin) => plugin.name === name);
  if (!spec) throw new Error(`lane: ${name} is not one of the lane's plugins`);
  return spec;
}

/** Describe a plugin's tarball from its own bytes, with the range fields the checkout declares. */
export function describe(file: string, plugin?: PluginId): Packed {
  const spec = plugin
    ? pluginOf(plugin)
    : (BY_LONGEST_PREFIX.find(
        (candidate) => basename(file).startsWith(candidate.tarballPrefix) && basename(file).endsWith('.tgz'),
      ) ?? null);
  if (!spec) throw new Error(`lane: no plugin packs ${basename(file)}`);
  const pkg = JSON.parse(readFileSync(join(spec.dir, 'package.json'), 'utf8'));
  if (!pkg.engines?.dsh) throw new Error(`${spec.id} declares no engines.dsh`);
  const name = basename(file);
  const version = name.slice(spec.tarballPrefix.length, -'.tgz'.length);
  if (version !== pkg.version) throw new Error(`${name} is not ${spec.id} ${pkg.version}`);
  const bytes = readFileSync(file);
  const peer = pkg.peerDependencies?.['@automagik/bots-dsh'];
  return {
    name: pkg.name,
    version,
    file: name,
    integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}`,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    size: bytes.length,
    dsh: pkg.engines.dsh,
    base: peer === undefined && spec.peerless ? spec.peerless.base : baseOf(peer),
  };
}

/** npm pack one plugin into `dir` (relative to the caller's folder, not the plugin's) and describe the tarball. */
export function pack(dir: string, plugin: PluginId = 'genie-dsh'): Packed {
  const spec = pluginOf(plugin);
  const out = resolve(dir);
  const [entry] = JSON.parse(
    execFileSync('npm', ['pack', '--json', '--pack-destination', out], { cwd: spec.dir, encoding: 'utf8' }),
  );
  const packed = describe(join(out, entry.filename), plugin);
  if (packed.integrity !== entry.integrity) throw new Error('npm and this script disagree on the tarball integrity');
  return packed;
}

/**
 * The lane `name` already has on the lane branch: both files must be there, and the signature
 * must verify. Only a peerless plugin may find neither, which is its first publish.
 */
export function readPreviousLane(dir: string, name: string, keys: LaneKey[] = laneKeys()): Lane | undefined {
  const spec = specOf(name);
  const file = `${spec.lane}.json`;
  const held = readdirSync(dir);
  if (spec.peerless && !held.includes(file) && !held.includes(`${file}.sig`)) return undefined;
  const read = (entry: string) => {
    try {
      return readFileSync(join(dir, entry));
    } catch {
      throw new Error(`lane: the lane branch has no readable ${entry} in ${dir}`);
    }
  };
  const bytes = read(file);
  return verifyLane(bytes, read(`${file}.sig`).toString('utf8'), keys);
}

function laneKeys(): LaneKey[] {
  return JSON.parse(readFileSync(join(ROOT, 'plugin-lane', 'keys.json'), 'utf8')).keys;
}

export const signLane = (bytes: Buffer, privatePem: string) =>
  signBytes(null, bytes, createPrivateKey(privatePem)).toString('base64');

/** The lane, once its signature checks out against one of `keys` and its schema is known. */
export function verifyLane(bytes: Buffer, signature: string, keys: LaneKey[]): Lane {
  const lane = JSON.parse(bytes.toString('utf8')) as Lane;
  const key = keys.find((entry) => entry.keyId === lane.keyId);
  if (!key) throw new Error(`lane: no key ${lane.keyId}`);
  if (!verifyBytes(null, bytes, createPublicKey(key.publicKey), Buffer.from(signature.trim(), 'base64'))) {
    throw new Error('lane: the signature does not match');
  }
  if (lane.schemaVersion !== SCHEMA_VERSION) throw new Error(`lane: schema ${lane.schemaVersion}`);
  if (lane.publisher !== PUBLISHER) throw new Error(`lane: publisher ${lane.publisher}`);
  return lane;
}

/**
 * Refuse a lane that would take a consumer back: it must still name the published plugin, no
 * older, and unchanged under an unchanged version. The sequence is the plugin's version.
 */
function refuseRollback(published: Lane, next: Lane): void {
  const contents = ({ integrity, sha256, size, engines }: Lane['plugins'][number]) =>
    JSON.stringify([integrity, sha256, size, engines.dsh]);
  const [entry] = next.plugins as [Lane['plugins'][number]];
  const other = published.plugins.find((plugin) => plugin.name !== entry.name);
  if (other) throw new Error(`lane: this lane drops ${other.name}, which is published`);
  const [was] = published.plugins;
  if (next.sequence < published.sequence) {
    throw new Error(`lane: ${entry.name} ${entry.version} is older than the published ${published.version}`);
  }
  if (next.sequence === published.sequence && was && contents(entry) !== contents(was)) {
    throw new Error(`lane: ${was.name} ${was.version} is already published with other contents; bump its version`);
  }
}

/** The manifest of one packed plugin's lane, ordered after the one the branch already published. */
export function manifest(packed: Packed, { commit, issuedAt, previous }: ManifestOptions): Lane {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`not a commit: ${commit}`);
  if (previous && (!Number.isInteger(previous.sequence) || !Array.isArray(previous.plugins))) {
    throw new Error('lane: the previous lane is not a lane');
  }
  const spec = specOf(packed.name);
  const lane: Lane = {
    schemaVersion: SCHEMA_VERSION,
    publisher: PUBLISHER,
    keyId: KEY_ID,
    sequence: sequenceOf(packed.version),
    issuedAt,
    repository: REPOSITORY,
    version: packed.version,
    commit,
    base: packed.base,
    plugins: [
      {
        name: packed.name,
        version: packed.version,
        url: `${REPOSITORY}/releases/download/${spec.releasePrefix}${packed.version}/${packed.file}`,
        integrity: packed.integrity,
        sha256: packed.sha256,
        size: packed.size,
        engines: { dsh: packed.dsh },
      },
    ],
  };
  if (previous) refuseRollback(previous, lane);
  return lane;
}

if (import.meta.main) {
  const [command, ...args] = process.argv.slice(2);
  const out = (text: string) => process.stdout.write(`${text}\n`);
  if (command === 'pack' && (args.length === 1 || args.length === 2)) {
    const [dir, plugin] = args as [string, PluginId | undefined];
    out(JSON.stringify(pack(dir, plugin), null, 2));
  } else if (command === 'describe' && args.length === 1) {
    out(JSON.stringify(describe(args[0] as string), null, 2));
  } else if (command === 'manifest' && (args.length === 3 || args.length === 4)) {
    const [file, commit, issuedAt, laneDir] = args as [string, string, string, string | undefined];
    const packed = JSON.parse(readFileSync(file, 'utf8')) as Packed;
    // The plugin's own lane on the branch, verified here before its sequence or entry is read.
    const previous = laneDir ? readPreviousLane(laneDir, packed.name) : undefined;
    out(JSON.stringify(manifest(packed, { commit, issuedAt, previous }), null, 2));
  } else if (command === 'sign' && args.length === 1) {
    const key = process.env.PLUGIN_LANE_KEY;
    if (!key) throw new Error('PLUGIN_LANE_KEY is not set');
    out(signLane(readFileSync(args[0] as string), key));
  } else if (command === 'verify' && args.length === 2) {
    const lane = verifyLane(readFileSync(args[0] as string), readFileSync(args[1] as string, 'utf8'), laneKeys());
    out(`lane ${lane.version} (sequence ${lane.sequence}) is signed by ${lane.keyId}`);
  } else {
    process.stderr.write(
      'usage: bun scripts/plugin-lane.ts pack <dir> [plugin] | describe <tgz> | manifest <packed.json> <commit> <issuedAt> [lane-dir] | sign <lane.json> | verify <lane.json> <sig>\n',
    );
    process.exit(2);
  }
}
