import { existsSync, readFileSync } from 'node:fs';
import {
  contractPath,
  getGenieConfigPath,
  loadGenieConfig,
  resetConfig,
  saveGenieConfig,
} from '../lib/genie-config.js';
import { resolveGenieHome } from '../lib/genie-home.js';
import { acquireLifecycleLease } from '../lib/lifecycle-lease.js';
import { printErr, printOut } from '../lib/term-output.js';
import { type GenieConfig, GenieConfigSchema } from '../types/genie-config.js';

export interface SetupOptions {
  quick?: boolean;
  reset?: boolean;
  show?: boolean;
}

export interface SetupDeps {
  acquireLifecycleLease?: typeof acquireLifecycleLease;
}

export class SetupIntegrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SetupIntegrationError';
  }
}

/** Loading falls back to defaults for a config it cannot read; saving those would erase the user's settings. */
function refuseUnreadableConfig(): void {
  const path = getGenieConfigPath();
  if (!existsSync(path)) return;
  try {
    GenieConfigSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
  } catch {
    throw new SetupIntegrationError(
      `${contractPath(path)} cannot be read, so nothing was changed. Correct it, or replace it with the defaults: genie setup --reset`,
    );
  }
}

// ============================================================================
// Save
// ============================================================================

async function completeAndSave(config: GenieConfig, baseline: GenieConfig, deps: SetupDeps): Promise<void> {
  config.setupComplete = true;
  config.lastSetupAt = new Date().toISOString();
  await saveSetupConfig(config, baseline, deps);

  printOut(`\x1b[32m\u2713 Configuration saved!\x1b[0m ${contractPath(getGenieConfigPath())}`);
}

// ============================================================================
// Show Current Config
// ============================================================================

async function showCurrentConfig(): Promise<void> {
  const config = await loadGenieConfig();

  printOut();
  printOut('\x1b[1mCurrent Genie Configuration\x1b[0m');
  printOut(`\x1b[2m${contractPath(getGenieConfigPath())}\x1b[0m`);
  printOut();
  printOut(JSON.stringify(config, null, 2));
  printOut();
}

// ============================================================================
// Print Next Steps
// ============================================================================

function printNextSteps(): void {
  printOut();
  printOut('\x1b[1mNext Steps:\x1b[0m');
  printOut();
  printOut('  Check health:  \x1b[36mgenie doctor\x1b[0m');
  printOut();
}

// ============================================================================
// Main Setup Command
// ============================================================================

async function runSetupCommand(options: SetupOptions, deps: SetupDeps): Promise<void> {
  // Handle --show flag
  if (options.show) {
    await showCurrentConfig();
    return;
  }

  // Handle --reset flag
  if (options.reset) {
    await withSetupLease(deps, () => resetConfig());
    printOut('\x1b[32m\u2713 Configuration reset to defaults.\x1b[0m');
    printOut();
    return;
  }

  refuseUnreadableConfig();
  const config = await loadGenieConfig();
  const baseline = structuredClone(config);
  await completeAndSave(config, baseline, deps);

  printNextSteps();
}

/** Run setup with clean, actionable failure semantics and no false success banner. */
export async function setupCommand(options: SetupOptions = {}, deps: SetupDeps = {}): Promise<void> {
  try {
    await runSetupCommand(options, deps);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    printErr(`Error: Genie setup failed: ${detail}`);
    process.exitCode = 1;
  }
}

/** Acquire only for a bounded mutation. */
async function withSetupLease<T>(deps: SetupDeps, mutation: () => T | Promise<T>): Promise<T> {
  const lifecycleLease = (deps.acquireLifecycleLease ?? acquireLifecycleLease)(resolveGenieHome());
  if ('skipped' in lifecycleLease) throw new SetupIntegrationError(lifecycleLease.skipped);
  try {
    return await mutation();
  } finally {
    lifecycleLease.release();
  }
}

/** Fail closed instead of overwriting config changed between the read and the write. */
async function saveSetupConfig(config: GenieConfig, baseline: GenieConfig, deps: SetupDeps): Promise<void> {
  await withSetupLease(deps, () => saveSetupConfigUnderHeldLease(config, baseline));
}

/** Config CAS used after the caller has acquired the outer lifecycle lease. */
async function saveSetupConfigUnderHeldLease(config: GenieConfig, baseline: GenieConfig): Promise<void> {
  const current = await loadGenieConfig();
  if (JSON.stringify(current) !== JSON.stringify(baseline)) {
    throw new SetupIntegrationError('Genie configuration changed while setup was open; review it and retry setup');
  }
  await saveGenieConfig(config);
}
