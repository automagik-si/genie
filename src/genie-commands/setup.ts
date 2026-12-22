import { homedir } from 'node:os';
import { join } from 'node:path';
import { confirm } from '@inquirer/prompts';
import {
  contractPath,
  getGenieConfigPath,
  loadGenieConfig,
  markSetupComplete,
  resetConfig,
  saveGenieConfig,
} from '../lib/genie-config.js';
import { resolveGenieHome } from '../lib/genie-home.js';
import { isInteractive } from '../lib/interactivity.js';
import { acquireLifecycleLease } from '../lib/lifecycle-lease.js';
import type { readIntegrationConsent } from '../lib/runtime-integrations.js';
import type { checkCommand } from '../lib/system-detect.js';
import { printErr, printOut } from '../lib/term-output.js';
import { installShortcuts, isShortcutsInstalled } from '../term-commands/shortcuts.js';
import type { GenieConfig } from '../types/genie-config.js';

export interface SetupOptions {
  quick?: boolean;
  shortcuts?: boolean;
  terminal?: boolean;
  session?: boolean;
  reset?: boolean;
  show?: boolean;
}

export interface SetupDeps {
  checkCommand?: typeof checkCommand;
  readIntegrationConsent?: typeof readIntegrationConsent;
  /** Interactive confirmation seam; production uses @inquirer/prompts. */
  confirm?: typeof confirm;
  /**
   * Whether this process may render a prompt at all; production uses
   * {@link isInteractive}. Same gate, same reason as `genie uninstall`: an
   * @inquirer/prompts question on a non-TTY stdin never resolves, so a wizard
   * section must refuse BEFORE it builds one (2026-09-15 dogfood B1).
   */
  canPrompt?: () => boolean;
  acquireLifecycleLease?: typeof acquireLifecycleLease;
  /** Test seam for the once-bound absolute executable path. */
  resolveExecutable?: (name: string, cwd: string) => string | null;
  cwd?: string;
}

/** The one stderr line `--session` and `--terminal` get: the flags stay accepted so scripts keep working. */
export const SETUP_RETIRED_SECTION_NOTICE =
  'genie setup: --session and --terminal no longer configure anything, because nothing in genie reads those settings.';

/** The one stderr line a wizard section that cannot prompt gets, before exit 2. */
export const SETUP_NON_INTERACTIVE_MESSAGE =
  'genie setup needs an interactive terminal for this section. Nothing was changed. Use `genie setup --quick` to accept the defaults, or re-run from a terminal without --no-interactive.';

export class SetupIntegrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SetupIntegrationError';
  }
}

/**
 * Print the header banner
 */
function printHeader(): void {
  printOut();
  printOut(`\x1b[1m\x1b[36m${'='.repeat(64)}\x1b[0m`);
  printOut('\x1b[1m\x1b[36m  Genie Setup Wizard\x1b[0m');
  printOut(`\x1b[1m\x1b[36m${'='.repeat(64)}\x1b[0m`);
  printOut();
}

/**
 * Print a section header
 */
function printSection(title: string, description?: string): void {
  printOut();
  printOut(`\x1b[1m${title}\x1b[0m`);
  if (description) {
    printOut(`\x1b[2m${description}\x1b[0m`);
  }
  printOut();
}

// ============================================================================
// Keyboard Shortcuts
// ============================================================================

async function configureShortcuts(config: GenieConfig, quick: boolean, deps: SetupDeps): Promise<GenieConfig> {
  printSection('Keyboard Shortcuts', 'Warp-like tmux shortcuts for quick navigation');

  const home = homedir();
  const tmuxConf = join(home, '.tmux.conf');
  const tmuxInstalled = isShortcutsInstalled(tmuxConf);

  if (tmuxInstalled) {
    printOut('  \x1b[32m\u2713\x1b[0m Tmux shortcuts already installed');
    config.shortcuts.tmuxInstalled = true;
    return config;
  }

  printOut('  Available shortcuts:');
  printOut('    \x1b[36mCtrl+T\x1b[0m \u2192 New tab (window)');
  printOut('    \x1b[36mCtrl+S\x1b[0m \u2192 Vertical split');
  printOut('    \x1b[36mCtrl+H\x1b[0m \u2192 Horizontal split');
  printOut();

  if (quick) {
    printOut('  Skipped in quick mode. Run \x1b[36mgenie setup --shortcuts\x1b[0m to install.');
    return config;
  }

  const installChoice = await confirm({
    message: 'Install tmux keyboard shortcuts?',
    default: false,
  });

  if (installChoice) {
    printOut();
    await withSetupLease(deps, async () => {
      // The prompt was answered without a lease. Re-read the target immediately
      // after acquisition so a concurrent setup cannot cause duplicate writes.
      if (!isShortcutsInstalled(tmuxConf)) await installShortcuts();
      config.shortcuts.tmuxInstalled = true;
    });
  } else {
    printOut('  Skipped. Run \x1b[36mgenie shortcuts install\x1b[0m later.');
  }

  return config;
}

// ============================================================================
// Summary and Save
// ============================================================================

function showSummary(config: GenieConfig): void {
  printSection('Summary', `Configuration saved to ${contractPath(getGenieConfigPath())}`);

  printOut(
    `  Shortcuts: ${config.shortcuts.tmuxInstalled ? '\x1b[32minstalled\x1b[0m' : '\x1b[2mnot installed\x1b[0m'}`,
  );
  printOut();
}

async function showSummaryAndSave(config: GenieConfig, baseline: GenieConfig, deps: SetupDeps): Promise<void> {
  config.setupComplete = true;
  config.lastSetupAt = new Date().toISOString();
  await saveSetupConfig(config, baseline, deps);

  showSummary(config);
  printOut('\x1b[32m\u2713 Configuration saved!\x1b[0m');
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
  printOut('  Start a session:  \x1b[36mgenie\x1b[0m');
  printOut('  Watch AI work:    \x1b[36mtmux attach -t genie\x1b[0m');
  printOut('  Check health:     \x1b[36mgenie doctor\x1b[0m');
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

  // `--session` and `--terminal` used to ask for settings nothing reads. They
  // stay accepted so existing scripts keep working, and alone they do nothing.
  if (options.session || options.terminal) {
    printErr(SETUP_RETIRED_SECTION_NOTICE);
    if (!options.shortcuts) return;
  }

  // Every path below this line renders prompts, except `--quick`, which skips
  // the shortcuts question and is therefore the scripted route. Decide
  // BEFORE the first prompt object exists: an @inquirer prompt on a non-TTY
  // stdin renders its question and then never resolves.
  const quick = options.quick ?? false;
  const willPrompt = !quick || options.shortcuts === true;
  if (willPrompt && !(deps.canPrompt ?? isInteractive)()) {
    printErr(SETUP_NON_INTERACTIVE_MESSAGE);
    process.exitCode = 2;
    return;
  }

  // Load existing config
  const config = await loadGenieConfig();
  const baseline = structuredClone(config);

  // Handle section-specific flags
  if (options.shortcuts) {
    printHeader();
    await configureShortcuts(config, false, deps);
    await withSetupLease(deps, () => markSetupComplete());
    return;
  }

  // Full wizard
  printHeader();

  if (quick) {
    printOut('\x1b[2mQuick mode: accepting all defaults\x1b[0m');
  }

  await configureShortcuts(config, quick, deps);

  await showSummaryAndSave(config, baseline, deps);

  // Print next steps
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

/** Acquire only for a bounded mutation; no interactive prompt calls this helper. */
async function withSetupLease<T>(deps: SetupDeps, mutation: () => T | Promise<T>): Promise<T> {
  const lifecycleLease = (deps.acquireLifecycleLease ?? acquireLifecycleLease)(resolveGenieHome());
  if ('skipped' in lifecycleLease) throw new SetupIntegrationError(lifecycleLease.skipped);
  try {
    return await mutation();
  } finally {
    lifecycleLease.release();
  }
}

/** Fail closed instead of overwriting config changed while the wizard prompted. */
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
