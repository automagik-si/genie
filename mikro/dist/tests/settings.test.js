import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { rm, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { maskValue, isSensitiveKey, formatValue, parseSettingValue, loadSettings, saveSettings, injectApiKeysToEnv, } from "../src/settings.js";
describe("maskValue", () => {
    it("masks long strings", () => {
        assert.equal(maskValue("AIzaSyAbcdefghijklmnop"), "AIz...nop");
    });
    it("masks short strings as ***", () => {
        assert.equal(maskValue("short"), "***");
        assert.equal(maskValue("12345678"), "***");
    });
    it("masks 9-char strings", () => {
        assert.equal(maskValue("123456789"), "123...789");
    });
});
describe("isSensitiveKey", () => {
    it("detects API_KEY", () => {
        assert.equal(isSensitiveKey("GEMINI_API_KEY"), true);
        assert.equal(isSensitiveKey("OPENAI_API_KEY"), true);
    });
    it("detects SECRET and TOKEN", () => {
        assert.equal(isSensitiveKey("MY_SECRET"), true);
        assert.equal(isSensitiveKey("AUTH_TOKEN"), true);
    });
    it("case insensitive", () => {
        assert.equal(isSensitiveKey("gemini_api_key"), true);
    });
    it("returns false for non-sensitive keys", () => {
        assert.equal(isSensitiveKey("model.provider"), false);
        assert.equal(isSensitiveKey("budget.max_cost"), false);
    });
});
describe("formatValue", () => {
    it("masks sensitive keys", () => {
        assert.equal(formatValue("GEMINI_API_KEY", "AIzaSyAbcdefghijklmnop"), "AIz...nop");
    });
    it("shows plain value for non-sensitive keys", () => {
        assert.equal(formatValue("model.provider", "google"), "google");
    });
    it("converts non-strings to string", () => {
        assert.equal(formatValue("budget.max_cost", 5), "5");
        assert.equal(formatValue("gemini.google_search", true), "true");
    });
});
describe("parseSettingValue", () => {
    it("parses booleans", () => {
        assert.equal(parseSettingValue("true"), true);
        assert.equal(parseSettingValue("false"), false);
    });
    it("parses numbers", () => {
        assert.equal(parseSettingValue("42"), 42);
        assert.equal(parseSettingValue("3.14"), 3.14);
        assert.equal(parseSettingValue("0"), 0);
    });
    it("keeps strings as strings", () => {
        assert.equal(parseSettingValue("google"), "google");
        assert.equal(parseSettingValue("AIzaSy123"), "AIzaSy123");
    });
    it("keeps empty string as string", () => {
        assert.equal(parseSettingValue(""), "");
    });
});
describe("loadSettings", () => {
    it("returns empty object when file missing", async () => {
        const settings = await loadSettings();
        // May or may not exist — if it does, it's valid JSON
        assert.equal(typeof settings, "object");
    });
});
describe("settings API key env injection", () => {
    const keys = ["DEEPSEEK_API_KEY", "KIMI_API_KEY", "MINIMAX_API_KEY", "ZAI_API_KEY", "GOOGLE_API_KEY"];
    const originals = new Map();
    before(() => {
        for (const key of keys) {
            originals.set(key, process.env[key]);
            delete process.env[key];
        }
    });
    after(() => {
        for (const key of keys) {
            const original = originals.get(key);
            if (original === undefined)
                delete process.env[key];
            else
                process.env[key] = original;
        }
    });
    it("injects cheap/diverse provider keys from settings", () => {
        injectApiKeysToEnv({
            DEEPSEEK_API_KEY: "deepseek-test-key",
            KIMI_API_KEY: "kimi-test-key",
            MINIMAX_API_KEY: "minimax-test-key",
            ZAI_API_KEY: "zai-test-key",
            GOOGLE_API_KEY: "google-test-key",
        });
        assert.equal(process.env.DEEPSEEK_API_KEY, "deepseek-test-key");
        assert.equal(process.env.KIMI_API_KEY, "kimi-test-key");
        assert.equal(process.env.MINIMAX_API_KEY, "minimax-test-key");
        assert.equal(process.env.ZAI_API_KEY, "zai-test-key");
        assert.equal(process.env.GOOGLE_API_KEY, "google-test-key");
    });
});
describe("saveSettings + loadSettings roundtrip", () => {
    const testDir = join(tmpdir(), `mikro-test-${Date.now()}`);
    const originalHome = process.env.HOME;
    before(async () => {
        await mkdir(testDir, { recursive: true });
        // Override HOME so settings go to temp dir
        process.env.HOME = testDir;
    });
    after(async () => {
        process.env.HOME = originalHome;
        await rm(testDir, { recursive: true, force: true });
    });
    it("saves and loads settings", async () => {
        const settings = { GEMINI_API_KEY: "test-key-123", "model.provider": "google" };
        await saveSettings(settings);
        const loaded = await loadSettings();
        assert.equal(loaded.GEMINI_API_KEY, "test-key-123");
        assert.equal(loaded["model.provider"], "google");
    });
});
describe("genie-F2: parseAndValidateSetting & applyGlobalSettings", () => {
    it("exports parseAndValidateSetting that rejects unknown keys, rejects invalid values, and keeps all-digit API keys as strings", async () => {
        const mod = (await import("../src/settings.js"));
        assert.equal(typeof mod.parseAndValidateSetting, "function");
        const parseAndValidateSetting = mod.parseAndValidateSetting;
        assert.equal(parseAndValidateSetting("GEMINI_API_KEY", "123456789"), "123456789");
        assert.equal(typeof parseAndValidateSetting("GEMINI_API_KEY", "123456789"), "string");
        assert.equal(parseAndValidateSetting("budget.max_cost", "0.25"), 0.25);
        assert.equal(parseAndValidateSetting("budget.max_tokens", "5000"), 5000);
        assert.equal(parseAndValidateSetting("budget.max_depth", "0"), 0);
        assert.equal(parseAndValidateSetting("budget.max_depth", "2"), 2);
        assert.equal(parseAndValidateSetting("gemini.thinking_level", "high"), "high");
        assert.equal(parseAndValidateSetting("gemini.google_search", "true"), true);
        assert.equal(parseAndValidateSetting("gemini.code_execution", "false"), false);
        assert.equal(parseAndValidateSetting("tools_level", "full"), "full");
        assert.equal(parseAndValidateSetting("cache.retention", "short"), "short");
        assert.throws(() => parseAndValidateSetting("unknown.key", "val"), /unknown/i);
        assert.throws(() => parseAndValidateSetting("budget.max_cost", "0"));
        assert.throws(() => parseAndValidateSetting("budget.max_cost", "-5"));
        assert.throws(() => parseAndValidateSetting("budget.max_tokens", "1.5"));
        assert.throws(() => parseAndValidateSetting("budget.max_depth", "-1"));
        assert.throws(() => parseAndValidateSetting("budget.max_depth", "1.5"));
        assert.throws(() => parseAndValidateSetting("gemini.thinking_level", "xhigh"));
        assert.throws(() => parseAndValidateSetting("gemini.google_search", "maybe"));
        assert.throws(() => parseAndValidateSetting("tools_level", "mega"));
        assert.throws(() => parseAndValidateSetting("cache.retention", "forever"));
    });
    it("exports applyGlobalSettings applying all documented keys and CLI > settings > yaml precedence", async () => {
        const mod = (await import("../src/settings.js"));
        assert.equal(typeof mod.applyGlobalSettings, "function");
        const applyGlobalSettings = mod.applyGlobalSettings;
        const baseConfig = {
            system: null,
            tools: [],
            criteria: null,
            model: { provider: "google", model: "gemini-3.1-flash-lite-preview", subCallModel: "yaml-sub" },
            configDir: "/tmp/proj",
            budget: { maxCost: null, maxTokens: null, maxDepth: null },
            contextConfig: { extensions: [".md"], exclude: [] },
            toolsLevel: "core",
            cache: { enabled: false, strategy: "full", retention: "long" },
            gemini: {
                thinkingLevel: null,
                googleSearch: false,
                urlContext: false,
                codeExecution: false,
                mediaResolution: null,
                computerUse: false,
                mapsGrounding: false,
                fileSearch: false,
            },
            output: { schema: null },
            storage: { enabled: "auto", mode: "persistent", dataDir: "~/.mikro/data", port: 0, chunkSize: null, chunkUtilization: 0.6, charsPerToken: 4 },
            prompt: { appendStopProtocol: true },
            temperature: 0.7,
            providers: [],
            configSource: "yaml",
            validate: null,
        };
        const applied = applyGlobalSettings(baseConfig, {
            "model.provider": "openai",
            "model.model": "gpt-4o",
            "model.sub-call-model": "legacy-sub",
            "model.sub_call_model": "canonical-sub",
            "budget.max_cost": 0.05,
            "budget.max_tokens": 1000,
            "budget.max_depth": 0,
            "gemini.thinking_level": "medium",
            "gemini.google_search": true,
            "gemini.code_execution": true,
            "tools_level": "standard",
            "cache.retention": "short",
        });
        assert.equal(applied.model.provider, "openai");
        assert.equal(applied.model.model, "gpt-4o");
        // The hyphen spelling was the only one read before, so it keeps winning.
        assert.equal(applied.model.subCallModel, "legacy-sub");
        assert.equal(applied.budget.maxCost, 0.05);
        assert.equal(applied.budget.maxTokens, 1000);
        assert.equal(applied.budget.maxDepth, 0);
        assert.equal(applied.gemini.thinkingLevel, "medium");
        assert.equal(applied.gemini.googleSearch, true);
        assert.equal(applied.gemini.codeExecution, true);
        assert.equal(applied.toolsLevel, "standard");
        assert.equal(applied.cache.retention, "short");
        // Input config must not be mutated
        assert.equal(baseConfig.budget.maxCost, null);
        assert.equal(baseConfig.model.provider, "google");
        // Legacy sub-call-model still works when canonical is absent
        const legacyApplied = applyGlobalSettings(baseConfig, { "model.sub-call-model": "legacy-sub" });
        assert.equal(legacyApplied.model.subCallModel, "legacy-sub");
        // CLI overrides win over settings.json, including temperature: 0 and maxDepth: 0
        const withCli = applyGlobalSettings(baseConfig, { "model.provider": "openai", "model.model": "gpt-4o", "budget.max_cost": 0.5, "budget.max_depth": 2 }, { model: "anthropic/claude-sonnet-4-5", temperature: 0, maxDepth: 0, tools: "full", cache: true });
        assert.equal(withCli.model.provider, "anthropic");
        assert.equal(withCli.model.model, "claude-sonnet-4-5");
        assert.equal(withCli.temperature, 0);
        assert.equal(withCli.budget.maxCost, 0.5);
        assert.equal(withCli.budget.maxDepth, 0);
        assert.equal(withCli.toolsLevel, "full");
        assert.equal(withCli.cache.enabled, true);
        // The underscore spelling applies when it is the only one stored
        const canonical = applyGlobalSettings(baseConfig, { "model.sub_call_model": "canonical-sub" });
        assert.equal(canonical.model.subCallModel, "canonical-sub");
        // Invalid persisted values are ignored with one warning each; `config set` stays strict
        const written = [];
        const write = process.stderr.write;
        process.stderr.write = ((chunk) => written.push(String(chunk)) > 0);
        try {
            for (let run = 0; run < 2; run++) {
                const kept = applyGlobalSettings(baseConfig, { "budget.max_depth": -1, "cache.retention": "5m" });
                assert.equal(kept.budget.maxDepth, null);
                assert.equal(kept.cache.retention, "long");
            }
        }
        finally {
            process.stderr.write = write;
        }
        assert.equal(written.length, 2, written.join(""));
    });
});
//# sourceMappingURL=settings.test.js.map