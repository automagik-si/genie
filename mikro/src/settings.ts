/**
 * Global settings management for mikro.
 *
 * Stores API keys and defaults in ~/.mikro/settings.json.
 *
 * Priority: CLI flags > settings.json > mikro.yaml > hardcoded defaults.
 *
 * settings.json beats mikro.yaml, not the other way round: the point of
 * `mikro config set model.provider …` is that it takes effect in a checkout that
 * already has its own `model:` block, so `applySettingsModelOverrides`
 * (src/cli.ts:33-39) is applied *after* `loadConfig` (src/cli.ts:324-325). This
 * comment said the reverse until 2026-07-27; the ordering was never what it
 * claimed, and it matters — pinning a recursive child's model works only
 * because settings.json outranks the ambient yaml.
 */

import { readFile, writeFile, mkdir, chmod } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import type { MikroConfig, ToolsLevel } from "./config.js";
import { isValidThinkingLevel, THINKING_LEVELS, type ThinkingLevel } from "./gemini.js";

// ─── Types ──────────────────────────────────────────────

export interface GlobalSettings {
  [key: string]: unknown;
}

// ─── Constants ──────────────────────────────────────────

/** Keys that contain secrets and must be masked in output */
const SENSITIVE_PATTERNS = ["API_KEY", "SECRET", "TOKEN"];

/** Map of settings keys to environment variable names (for API key injection) */
const ENV_KEY_MAP: Record<string, string> = {
  GEMINI_API_KEY: "GEMINI_API_KEY",
  GOOGLE_API_KEY: "GOOGLE_API_KEY",
  ANTHROPIC_API_KEY: "ANTHROPIC_API_KEY",
  OPENAI_API_KEY: "OPENAI_API_KEY",
  GROQ_API_KEY: "GROQ_API_KEY",
  XAI_API_KEY: "XAI_API_KEY",
  OPENROUTER_API_KEY: "OPENROUTER_API_KEY",
  DEEPSEEK_API_KEY: "DEEPSEEK_API_KEY",
  KIMI_API_KEY: "KIMI_API_KEY",
  MOONSHOT_API_KEY: "MOONSHOT_API_KEY",
  MINIMAX_API_KEY: "MINIMAX_API_KEY",
  ZAI_API_KEY: "ZAI_API_KEY",
  GLM_API_KEY: "GLM_API_KEY",
};

// ─── Paths ──────────────────────────────────────────────

export function getSettingsDir(): string {
  return join(homedir(), ".mikro");
}

export function getSettingsPath(): string {
  return join(getSettingsDir(), "settings.json");
}

// ─── CRUD ───────────────────────────────────────────────

export async function loadSettings(): Promise<GlobalSettings> {
  try {
    const content = await readFile(getSettingsPath(), "utf-8");
    return JSON.parse(content) as GlobalSettings;
  } catch {
    return {};
  }
}

export async function saveSettings(settings: GlobalSettings): Promise<void> {
  const dir = getSettingsDir();
  await mkdir(dir, { recursive: true });
  const filePath = getSettingsPath();
  await writeFile(filePath, JSON.stringify(settings, null, 2) + "\n", "utf-8");
  await chmod(filePath, 0o600);
}

// ─── Env Injection ──────────────────────────────────────

/**
 * Inject API keys from settings into process.env.
 * Only sets env vars that are NOT already set (env takes priority).
 */
export function injectApiKeysToEnv(settings: GlobalSettings): void {
  for (const [settingsKey, envVar] of Object.entries(ENV_KEY_MAP)) {
    const value = settings[settingsKey];
    if (typeof value === "string" && value && !process.env[envVar]) {
      process.env[envVar] = value;
    }
  }
}

// ─── Display Helpers ────────────────────────────────────

/** Check if a key is sensitive (contains API_KEY, SECRET, or TOKEN) */
export function isSensitiveKey(key: string): boolean {
  const upper = key.toUpperCase();
  return SENSITIVE_PATTERNS.some((p) => upper.includes(p));
}

/** Mask a value for display: "val...lue" (first 3 + last 3) */
export function maskValue(value: string): string {
  if (value.length <= 8) return "***";
  return `${value.slice(0, 3)}...${value.slice(-3)}`;
}

/** Format a value for display, masking if sensitive */
export function formatValue(key: string, value: unknown): string {
  if (isSensitiveKey(key) && typeof value === "string") {
    return maskValue(value);
  }
  return String(value);
}

// ─── Config Defaults ────────────────────────────────────

/**
 * Parse a settings value with type coercion.
 * Numbers, booleans, and arrays (comma-separated) are auto-detected.
 */
export function parseSettingValue(value: string): unknown {
  // Boolean
  if (value === "true") return true;
  if (value === "false") return false;
  // Number
  const num = Number(value);
  if (!isNaN(num) && value.trim() !== "") return num;
  // String
  return value;
}

// ─── Validation & Global Application ────────────────────

export interface CliConfigOverrides {
  model?: string | null;
  thinking?: ThinkingLevel | null;
  temperature?: number | null;
  cache?: boolean;
  tools?: ToolsLevel | null;
  maxCost?: number | null;
  maxTokens?: number | null;
  maxDepth?: number | null;
}

const VALID_TOOLS_LEVELS: readonly ToolsLevel[] = ["core", "standard", "full"];
const VALID_CACHE_RETENTIONS = ["short", "long"] as const;

function parseStrictNumber(key: string, raw: string): number {
  const trimmed = raw.trim();
  if (trimmed === "") {
    throw new Error(`Invalid value for ${key}: expected a number, got empty string`);
  }
  const n = Number(trimmed);
  if (!Number.isFinite(n)) {
    throw new Error(`Invalid value for ${key}: expected a finite number, got "${raw}"`);
  }
  return n;
}

function assertNonEmptyString(key: string, value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`Invalid value for ${key}: must be a non-empty string`);
  }
  return value.trim();
}

function assertPositiveNumber(key: string, value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`Invalid value for ${key}: must be a finite number > 0, got ${JSON.stringify(value)}`);
  }
  return value;
}

function assertPositiveInt(key: string, value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new Error(`Invalid value for ${key}: must be a positive integer, got ${JSON.stringify(value)}`);
  }
  return value;
}

function assertNonNegativeInt(key: string, value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new Error(`Invalid value for ${key}: must be a non-negative integer, got ${JSON.stringify(value)}`);
  }
  return value;
}

function assertBoolean(key: string, value: unknown): boolean {
  if (typeof value !== "boolean") {
    throw new Error(`Invalid value for ${key}: must be true or false, got ${JSON.stringify(value)}`);
  }
  return value;
}

function assertThinkingLevel(key: string, value: unknown): ThinkingLevel {
  if (typeof value !== "string" || !isValidThinkingLevel(value)) {
    throw new Error(
      `Invalid value for ${key}: must be one of ${THINKING_LEVELS.join(", ")}, got ${JSON.stringify(value)}`
    );
  }
  return value;
}

function assertToolsLevel(key: string, value: unknown): ToolsLevel {
  if (typeof value !== "string" || !VALID_TOOLS_LEVELS.includes(value as ToolsLevel)) {
    throw new Error(
      `Invalid value for ${key}: must be one of ${VALID_TOOLS_LEVELS.join(", ")}, got ${JSON.stringify(value)}`
    );
  }
  return value as ToolsLevel;
}

function assertCacheRetention(key: string, value: unknown): "short" | "long" {
  if (typeof value !== "string" || !VALID_CACHE_RETENTIONS.includes(value as "short" | "long")) {
    throw new Error(
      `Invalid value for ${key}: must be one of ${VALID_CACHE_RETENTIONS.join(", ")}, got ${JSON.stringify(value)}`
    );
  }
  return value as "short" | "long";
}

/**
 * Parse and validate a `mikro config set <key> <value>` entry.
 * Rejects unknown keys and invalid values, and preserves API keys (including
 * all-digit strings) as raw strings without numeric coercion.
 */
export function parseAndValidateSetting(key: string, rawValue: string): unknown {
  if (Object.hasOwn(ENV_KEY_MAP, key)) {
    return assertNonEmptyString(key, rawValue);
  }

  switch (key) {
    case "model.provider":
    case "model.model":
    case "model.sub_call_model":
    case "model.sub-call-model":
      return assertNonEmptyString(key, rawValue);

    case "budget.max_cost":
      return assertPositiveNumber(key, parseStrictNumber(key, rawValue));

    case "budget.max_tokens":
      return assertPositiveInt(key, parseStrictNumber(key, rawValue));

    case "budget.max_depth":
      return assertNonNegativeInt(key, parseStrictNumber(key, rawValue));

    case "gemini.thinking_level":
      return assertThinkingLevel(key, rawValue.trim());

    case "gemini.google_search":
    case "gemini.code_execution": {
      const trimmed = rawValue.trim();
      if (trimmed === "true") return true;
      if (trimmed === "false") return false;
      throw new Error(`Invalid value for ${key}: must be true or false, got "${rawValue}"`);
    }

    case "tools_level":
      return assertToolsLevel(key, rawValue.trim());

    case "cache.retention":
      return assertCacheRetention(key, rawValue.trim());

    default:
      throw new Error(
        `Unknown setting key "${key}". Run "mikro config --help" to see supported keys.`
      );
  }
}

function applyModelRefInline(model: MikroConfig["model"], ref: string): MikroConfig["model"] {
  const trimmed = ref.trim();
  if (!trimmed) return model;
  const idx = trimmed.indexOf("/");
  if (idx <= 0 || idx === trimmed.length - 1) {
    return { ...model, model: trimmed, subCallModel: trimmed };
  }
  const provider = trimmed.slice(0, idx);
  const modelId = trimmed.slice(idx + 1);
  return {
    ...model,
    provider,
    model: modelId,
    subCallModel: modelId,
  };
}

const warnedSettings = new Set<string>();

/**
 * One stored setting, or undefined when it is absent or invalid. An invalid value
 * must not refuse every run: it is warned about once, on stderr (stdout carries
 * MCP, ACP and JSON output), and ignored. The value is never printed.
 */
function storedValue<T>(
  settings: GlobalSettings,
  key: string,
  check: (key: string, value: unknown) => T
): T | undefined {
  const value = settings[key];
  if (value === undefined || value === null) return undefined;
  try {
    return check(key, value);
  } catch {
    if (!warnedSettings.has(key)) {
      warnedSettings.add(key);
      process.stderr.write(
        `mikro: ignoring invalid "${key}" in ${getSettingsPath()}; remove it with \`mikro config delete ${key}\`\n`
      );
    }
    return undefined;
  }
}

/**
 * Apply global settings (~/.mikro/settings.json) and optional CLI overrides onto
 * a loaded MikroConfig without mutating the input object.
 *
 * Precedence: CLI flags > settings.json > mikro.yaml > hardcoded defaults.
 */
export function applyGlobalSettings(
  config: MikroConfig,
  settings: GlobalSettings = {},
  cliOverrides?: CliConfigOverrides
): MikroConfig {
  const next: MikroConfig = {
    ...config,
    model: { ...config.model },
    budget: { ...config.budget },
    gemini: { ...config.gemini },
    cache: { ...config.cache },
  };

  const provider = storedValue(settings, "model.provider", assertNonEmptyString);
  if (provider !== undefined) next.model.provider = provider;
  const model = storedValue(settings, "model.model", assertNonEmptyString);
  if (model !== undefined) next.model.model = model;
  // The hyphen spelling was the only one read before, so it wins when both are stored.
  const subCallModel =
    storedValue(settings, "model.sub-call-model", assertNonEmptyString) ??
    storedValue(settings, "model.sub_call_model", assertNonEmptyString);
  if (subCallModel !== undefined) next.model.subCallModel = subCallModel;

  const maxCost = storedValue(settings, "budget.max_cost", assertPositiveNumber);
  if (maxCost !== undefined) next.budget.maxCost = maxCost;
  const maxTokens = storedValue(settings, "budget.max_tokens", assertPositiveInt);
  if (maxTokens !== undefined) next.budget.maxTokens = maxTokens;
  const maxDepth = storedValue(settings, "budget.max_depth", assertNonNegativeInt);
  if (maxDepth !== undefined) next.budget.maxDepth = maxDepth;

  const thinking = storedValue(settings, "gemini.thinking_level", assertThinkingLevel);
  if (thinking !== undefined) next.gemini.thinkingLevel = thinking;
  const googleSearch = storedValue(settings, "gemini.google_search", assertBoolean);
  if (googleSearch !== undefined) next.gemini.googleSearch = googleSearch;
  const codeExecution = storedValue(settings, "gemini.code_execution", assertBoolean);
  if (codeExecution !== undefined) next.gemini.codeExecution = codeExecution;

  const toolsLevel = storedValue(settings, "tools_level", assertToolsLevel);
  if (toolsLevel !== undefined) next.toolsLevel = toolsLevel;
  const retention = storedValue(settings, "cache.retention", assertCacheRetention);
  if (retention !== undefined) next.cache.retention = retention;

  if (cliOverrides) {
    if (cliOverrides.model) {
      next.model = applyModelRefInline(next.model, cliOverrides.model);
    }
    if (cliOverrides.thinking) {
      next.gemini.thinkingLevel = cliOverrides.thinking;
    }
    if (cliOverrides.temperature != null) {
      next.temperature = cliOverrides.temperature;
    }
    if (cliOverrides.cache) {
      next.cache.enabled = true;
    }
    if (cliOverrides.tools) {
      next.toolsLevel = cliOverrides.tools;
    }
    if (cliOverrides.maxCost != null) {
      next.budget.maxCost = cliOverrides.maxCost;
    }
    if (cliOverrides.maxTokens != null) {
      next.budget.maxTokens = cliOverrides.maxTokens;
    }
    if (cliOverrides.maxDepth != null) {
      next.budget.maxDepth = cliOverrides.maxDepth;
    }
  }

  return next;
}
