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

  if (settings["model.provider"] !== undefined && settings["model.provider"] !== null) {
    next.model.provider = assertNonEmptyString("model.provider", settings["model.provider"]);
  }
  if (settings["model.model"] !== undefined && settings["model.model"] !== null) {
    next.model.model = assertNonEmptyString("model.model", settings["model.model"]);
  }
  const canonicalSub = settings["model.sub_call_model"];
  const legacySub = settings["model.sub-call-model"];
  if (canonicalSub !== undefined && canonicalSub !== null) {
    next.model.subCallModel = assertNonEmptyString("model.sub_call_model", canonicalSub);
  } else if (legacySub !== undefined && legacySub !== null) {
    next.model.subCallModel = assertNonEmptyString("model.sub-call-model", legacySub);
  }

  if (settings["budget.max_cost"] !== undefined && settings["budget.max_cost"] !== null) {
    next.budget.maxCost = assertPositiveNumber("budget.max_cost", settings["budget.max_cost"]);
  }
  if (settings["budget.max_tokens"] !== undefined && settings["budget.max_tokens"] !== null) {
    next.budget.maxTokens = assertPositiveInt("budget.max_tokens", settings["budget.max_tokens"]);
  }
  if (settings["budget.max_depth"] !== undefined && settings["budget.max_depth"] !== null) {
    next.budget.maxDepth = assertNonNegativeInt("budget.max_depth", settings["budget.max_depth"]);
  }

  if (settings["gemini.thinking_level"] !== undefined && settings["gemini.thinking_level"] !== null) {
    next.gemini.thinkingLevel = assertThinkingLevel(
      "gemini.thinking_level",
      settings["gemini.thinking_level"]
    );
  }
  if (settings["gemini.google_search"] !== undefined && settings["gemini.google_search"] !== null) {
    next.gemini.googleSearch = assertBoolean(
      "gemini.google_search",
      settings["gemini.google_search"]
    );
  }
  if (settings["gemini.code_execution"] !== undefined && settings["gemini.code_execution"] !== null) {
    next.gemini.codeExecution = assertBoolean(
      "gemini.code_execution",
      settings["gemini.code_execution"]
    );
  }

  if (settings["tools_level"] !== undefined && settings["tools_level"] !== null) {
    next.toolsLevel = assertToolsLevel("tools_level", settings["tools_level"]);
  }
  if (settings["cache.retention"] !== undefined && settings["cache.retention"] !== null) {
    next.cache.retention = assertCacheRetention("cache.retention", settings["cache.retention"]);
  }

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
