import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LatestManifest } from '../../src/genie-commands/update.js';
import { updateCommand, upgradeCommand } from '../../src/genie-commands/update.js';
import { copyFileBytes } from '../../src/lib/byte-copy.js';
import { testDeliveryEvidenceSeam } from '../../src/lib/delivery-evidence-verify.test-support.js';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`missing ${name}`);
  return value;
}

const tarballSource = required('GENIE_TEST_TARBALL');
const descriptorBytes = readFileSync(required('GENIE_TEST_DESCRIPTOR'));
const bundleBytes = readFileSync(required('GENIE_TEST_BUNDLE'));
const manifestBytes = readFileSync(required('GENIE_TEST_MANIFEST'), 'utf8');
const parsed = JSON.parse(manifestBytes) as Omit<LatestManifest, 'manifestBytes' | 'manifestSha256'>;
const manifest: LatestManifest = {
  ...parsed,
  manifestBytes,
  manifestSha256: createHash('sha256').update(manifestBytes).digest('hex'),
};

const dependencies: Parameters<typeof updateCommand>[1] = {
  downloadDeliveryAssets: async (_manifest, _platform, destination) => {
    mkdirSync(destination, { recursive: true });
    const releaseName = `genie-${manifest.version}-${_platform}.tar.gz`;
    const exactTarballPath = join(destination, releaseName);
    copyFileBytes(tarballSource, exactTarballPath, { exclusive: false });
    return { tarballPath: exactTarballPath, descriptorBytes, bundleBytes };
  },
  evidenceVerification: testDeliveryEvidenceSeam('1753228800'),
};

if (process.env.GENIE_TEST_VERB === 'upgrade') {
  await upgradeCommand(
    { yes: true },
    { ...dependencies, fetchUpgradeSource: async () => ({ status: 200, body: manifestBytes }) },
  );
} else {
  await updateCommand(
    { stable: true, yes: true, restart: false, verify: false },
    { ...dependencies, fetchManifest: async () => manifest },
  );
}

process.exit(process.exitCode ?? 0);
