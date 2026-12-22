/**
 * Child process for update-temp-root.test.ts. `update.ts` binds GENIE_HOME and the temp directory
 * at import, and a promotion failure reaches the real promotion engine, so each case runs in its
 * own process against a disposable home. Only the release download and the Sigstore signature math
 * are replaced; extraction, every evidence binding and the promotion are the production code.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DELIVERY_EVIDENCE_REPOSITORY } from '../../lib/delivery-evidence-verify.js';
import { testDeliveryEvidenceSeam } from '../../lib/delivery-evidence-verify.test-support.js';
import { INSTALL_PAYLOAD_MEMBERS } from '../../lib/install-promotion.js';
import { scanPhysicalTree } from '../../lib/release-payload-proof.js';
import { type LatestManifest, updateCommand } from '../update.js';

export type FailurePoint = 'none' | 'download' | 'extraction' | 'verification' | 'admission' | 'promotion';

const point = process.argv[2] as FailurePoint;
const version = '6.261221.1';
const platform =
  process.platform === 'darwin' ? 'darwin-arm64' : process.arch === 'arm64' ? 'linux-arm64' : 'linux-x64-glibc';
const tarballName = `genie-${version}-${platform}.tar.gz`;
const sha256 = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');

/** A real payload tarball whose binary misreports its version at the phase the case names. */
function buildTarball(destination: string): { binarySha256: string; treeSha256: string } {
  const payload = mkdtempSync(join(process.env.GENIE_HOME as string, '..', 'payload-'));
  for (const name of INSTALL_PAYLOAD_MEMBERS) {
    if (name !== 'genie' && name !== 'VERSION' && name !== 'LICENSE') mkdirSync(join(payload, name), { mode: 0o755 });
  }
  mkdirSync(join(payload, 'plugins', 'genie'), { mode: 0o755 });
  writeFileSync(join(payload, 'LICENSE'), 'license\n', { mode: 0o644 });
  writeFileSync(join(payload, 'VERSION'), `${version}\n`, { mode: 0o644 });
  const wrong = { none: '', admission: '*', promotion: '*/bin/genie', download: '', extraction: '', verification: '' }[
    point
  ];
  const script = wrong
    ? `#!/bin/sh\ncase "$0" in ${wrong}) echo genie 0.0.1 ;; *) echo genie ${version} ;; esac\n`
    : `#!/bin/sh\necho genie ${version}\n`;
  writeFileSync(join(payload, 'genie'), script);
  chmodSync(join(payload, 'genie'), 0o755);
  const tree = scanPhysicalTree(join(payload, 'plugins', 'genie'));
  execFileSync('tar', ['-czf', destination, '-C', payload, '.']);
  return { binarySha256: sha256(script), treeSha256: tree.digest as string };
}

const manifestObject = {
  schema_version: 1,
  channel: 'stable' as const,
  version,
  released_at: '2026-12-21T00:00:00Z',
  tarball_base: `https://github.com/${DELIVERY_EVIDENCE_REPOSITORY}/releases/download/v${version}`,
  platforms: [platform],
};
const manifestBytes = `${JSON.stringify(manifestObject, null, 2)}\n`;
const manifest: LatestManifest = { ...manifestObject, manifestBytes, manifestSha256: sha256(manifestBytes) };

await updateCommand(
  { yes: true, stable: true },
  {
    fetchManifest: async () => manifest,
    readInstalledVersion: () => '6.261101.1',
    resolvePlatform: () => platform,
    acquireLease: () => ({ path: join(process.env.GENIE_HOME as string, 'lease'), release: () => undefined }),
    recoverPendingState: () => undefined,
    persistSelectedChannel: async () => undefined,
    requireCanonicalInstall: () => undefined,
    finalizeSelectedDelivery: async () => true,
    evidenceVerification: testDeliveryEvidenceSeam('1758000000'),
    downloadDeliveryAssets: async (_manifest, _platform, destDir) => {
      const tarballPath = join(destDir, tarballName);
      writeFileSync(tarballPath, 'partial');
      if (point === 'download') throw new Error('injected download failure');
      if (point === 'extraction')
        return { tarballPath, descriptorBytes: Buffer.alloc(0), bundleBytes: Buffer.alloc(0) };
      const built = buildTarball(tarballPath);
      const descriptorBytes = `${JSON.stringify({
        schemaVersion: 1,
        repository: DELIVERY_EVIDENCE_REPOSITORY,
        version,
        channel: 'stable',
        platformId: platform,
        platformTriple: `${process.platform}-${process.arch}`,
        releaseTag: `v${version}`,
        releaseName: tarballName,
        releaseManifestSha256: sha256(manifestBytes),
        artifactSha256: sha256(readFileSync(tarballPath)),
        installedBinarySha256: built.binarySha256,
        canonicalPayloadSha256: built.treeSha256,
        sourceSha: 'a'.repeat(40),
        sourceBranch: 'main',
        sourceCiRunId: '35040810369',
        controlSha: 'b'.repeat(40),
        digestAlgorithm: 'genie-physical-tree-v1',
      })}\n`;
      const statement = {
        _type: 'https://in-toto.io/Statement/v1',
        subject: [
          {
            name: 'delivery-evidence.json',
            // The verification case signs different bytes than the descriptor it ships.
            digest: { sha256: point === 'verification' ? 'f'.repeat(64) : sha256(descriptorBytes) },
          },
        ],
        predicateType: `https://github.com/${DELIVERY_EVIDENCE_REPOSITORY}/delivery-evidence/v1`,
        predicate: { schemaVersion: 1 },
      };
      const bundleBytes = JSON.stringify({
        mediaType: 'application/vnd.dev.sigstore.bundle.v0.3+json',
        dsseEnvelope: {
          payload: Buffer.from(JSON.stringify(statement)).toString('base64'),
          payloadType: 'application/vnd.in-toto+json',
          signatures: [{ keyid: '', sig: 'AA==' }],
        },
        verificationMaterial: { certificate: { rawBytes: 'AA==' }, tlogEntries: [] },
      });
      return { tarballPath, descriptorBytes: Buffer.from(descriptorBytes), bundleBytes: Buffer.from(bundleBytes) };
    },
  },
);
