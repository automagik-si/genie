/**
 * Runs `updateCommand` or `upgradeCommand` in its own process, so the caller
 * owns HOME and GENIE_HOME. Network, terminal and delivery are stubbed from the
 * JSON scenario in GENIE_TEST_SCENARIO; every stubbed step is appended to the
 * events file, so a test can prove what was and was not reached.
 */
import { appendFileSync } from 'node:fs';
import { type LatestManifest, updateCommand, upgradeCommand } from '../../src/genie-commands/update.js';

interface Scenario {
  verb: 'update' | 'upgrade';
  options: Record<string, boolean>;
  installed: string;
  /** What another process left installed by the time this one holds the lease. */
  installedUnderLease?: string;
  events: string;
  /** update: what the selected channel manifest names. */
  latest?: string;
  /** upgrade: what each of the two manifest sources answers; null is unreachable. */
  raw?: { status: number; body: string } | null;
  api?: { status: number; body: string } | null;
  /** upgrade: the same two answers for the dev branch; without it both branches answer alike. */
  onDev?: Pick<Scenario, 'raw' | 'api'>;
  /** A terminal is attached, and this is what gets typed into it. */
  terminal?: boolean;
  /** Real terminal detection over a stdin and stdout that both claim to be one. */
  tty?: boolean;
  answer?: string;
  deliveryError?: string;
}

const scenario = JSON.parse(process.env.GENIE_TEST_SCENARIO ?? '') as Scenario;
const record = (event: string) => appendFileSync(scenario.events, `${event}\n`);

let leased = false;
const shared = {
  readInstalledVersion: () => (leased && scenario.installedUnderLease) || scenario.installed,
  resolvePlatform: () => 'linux-x64-glibc',
  recoverPendingState: () => {
    leased = true;
    record('recovery');
  },
  requireCanonicalInstall: () => record('canonical'),
  deliverSelectedManifest: async (manifest: LatestManifest) => {
    record(`delivery ${manifest.version}`);
    if (scenario.deliveryError) throw new Error(scenario.deliveryError);
    return [];
  },
  finalizeSelectedDelivery: async () => {
    record('finalize');
    return true;
  },
};

if (scenario.tty || (scenario.verb === 'update' && scenario.terminal)) {
  Object.defineProperty(process.stdin, 'isTTY', { value: true });
  Object.defineProperty(process.stdout, 'isTTY', { value: true });
}

if (scenario.verb === 'update') {
  await updateCommand(scenario.options, {
    ...shared,
    fetchManifest: async (channel) => ({
      schema_version: 1,
      channel,
      version: scenario.latest as string,
      released_at: '2026-12-22T00:00:00Z',
      tarball_base: `https://github.com/automagik-si/genie/releases/download/v${scenario.latest}`,
      platforms: ['linux-x64-glibc'],
      manifestBytes: '{}\n',
      manifestSha256: 'a'.repeat(64),
    }),
  });
} else {
  await upgradeCommand(scenario.options, {
    ...shared,
    fetchUpgradeSource: async (url) => {
      record(`fetch ${url}`);
      // `onDev` answers for the dev branch; without it both branches answer alike.
      const { raw, api } = scenario.onDev && /\/genie\/dev\/|ref=dev$/.test(url) ? scenario.onDev : scenario;
      return (url.startsWith('https://api.github.com/') ? api : raw) ?? null;
    },
    ...(scenario.terminal
      ? {
          isTerminal: () => true,
          ask: async (question: string) => {
            record(`ask ${question.trim()}`);
            return scenario.answer ?? '';
          },
        }
      : {}),
  });
}

process.exit(Number(process.exitCode ?? 0));
