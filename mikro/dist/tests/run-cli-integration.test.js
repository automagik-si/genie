import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { scaffold } from "../src/scaffold.js";
import { parseToolsMd } from "../src/config.js";
import { REPL } from "../src/repl.js";
const execFileAsync = promisify(execFile);
const CLI_PATH = fileURLToPath(new URL("../src/cli.js", import.meta.url));
async function runCliAsync(args, opts = {}) {
    try {
        const { stdout, stderr } = await execFileAsync(process.execPath, [CLI_PATH, ...args], {
            cwd: opts.cwd,
            env: opts.env,
            timeout: opts.timeout ?? 15_000,
        });
        return { code: 0, stdout, stderr };
    }
    catch (err) {
        const e = err;
        return {
            code: typeof e.code === "number" ? e.code : 1,
            stdout: e.stdout ?? "",
            stderr: e.stderr ?? "",
        };
    }
}
describe("run_cli integration", () => {
    it("scaffolded project inherits a direct run_cli example", async () => {
        const dir = await mkdtemp(join(tmpdir(), "mikro-cli-scaffold-"));
        try {
            await scaffold(dir, "default");
            const tools = await readFile(join(dir, ".mikro", "TOOLS.md"), "utf-8");
            assert.ok(parseToolsMd(tools).some((t) => t.code.includes("run_cli")));
            assert.doesNotMatch(tools, /rtk/i);
        }
        finally {
            await rm(dir, { recursive: true, force: true });
        }
    });
    it("doctor ignores legacy always mode and does not probe RTK", async () => {
        const dir = await mkdtemp(join(tmpdir(), "mikro-doctor-"));
        try {
            await mkdir(join(dir, ".mikro"));
            await writeFile(join(dir, ".mikro", "mikro.yaml"), "rtk:\n  enabled: always\n");
            await writeFile(join(dir, "rtk"), "#!/bin/sh\necho probed > probe-marker\nexit 1\n", { mode: 0o755 });
            const env = { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH ?? ""}` };
            // Doctor checks presence only; these inert keys prevent unrelated warnings.
            for (const key of ["GEMINI_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GROQ_API_KEY", "XAI_API_KEY", "OPENROUTER_API_KEY"]) {
                env[key] = "test-placeholder";
            }
            const { stdout, stderr } = await execFileAsync(process.execPath, [
                fileURLToPath(new URL("../src/cli.js", import.meta.url)), "doctor",
            ], { cwd: dir, env, timeout: 15_000 });
            assert.match(stdout, /LLM providers:/);
            assert.match(stdout, /Config:/);
            assert.doesNotMatch(stdout + stderr, /rtk/i);
            await assert.rejects(readFile(join(dir, "probe-marker")), { code: "ENOENT" });
        }
        finally {
            await rm(dir, { recursive: true, force: true });
        }
    });
    it("executes directly even with RTK on PATH and the old mode enabled", async (ctx) => {
        try {
            await execFileAsync("python3", ["--version"], { timeout: 2_000 });
        }
        catch {
            ctx.skip("python3 not available");
            return;
        }
        const dir = await mkdtemp(join(tmpdir(), "mikro-run-cli-"));
        const originalPath = process.env.PATH;
        const originalMode = process.env._MIKRO_RTK_MODE;
        const repl = new REPL();
        try {
            // If automatic routing returns, this shim makes the failure observable.
            await writeFile(join(dir, "rtk"), "#!/bin/sh\necho unexpected-wrapper\nexit 99\n", { mode: 0o755 });
            process.env.PATH = `${dir}${delimiter}${originalPath ?? ""}`;
            process.env._MIKRO_RTK_MODE = "on";
            await repl.start({ toolsLevel: "standard" });
            const result = await repl.execute(`import json, sys
r = run_cli(sys.executable, "-c", "import sys; print(sys.stdin.read(), end=''); print(sys.argv[1], file=sys.stderr); sys.exit(7)", "literal ; $(echo injected)", input="hello\\n")
print(json.dumps(r))`);
            assert.equal(result.error, undefined, result.stderr);
            assert.deepEqual(JSON.parse(result.stdout.trim()), {
                returncode: 7,
                stdout: "hello\n",
                stderr: "literal ; $(echo injected)\n",
            });
        }
        finally {
            await repl.stop();
            if (originalPath === undefined)
                delete process.env.PATH;
            else
                process.env.PATH = originalPath;
            if (originalMode === undefined)
                delete process.env._MIKRO_RTK_MODE;
            else
                process.env._MIKRO_RTK_MODE = originalMode;
            await rm(dir, { recursive: true, force: true });
        }
    });
});
describe("genie-F2: CLI config validation and settings wiring", () => {
    it("config set rejects unknown keys without writing settings.json", async () => {
        const home = await mkdtemp(join(tmpdir(), "mikro-f2-unk-"));
        try {
            const res = await runCliAsync(["config", "set", "unknown.key", "value"], {
                env: { ...process.env, HOME: home },
            });
            assert.notEqual(res.code, 0);
            assert.match(res.stderr, /unknown/i);
            await assert.rejects(readFile(join(home, ".mikro", "settings.json"), "utf-8"), { code: "ENOENT" });
        }
        finally {
            await rm(home, { recursive: true, force: true });
        }
    });
    it("config set rejects invalid values for documented keys", async () => {
        const home = await mkdtemp(join(tmpdir(), "mikro-f2-val-"));
        const invalidPairs = [
            ["budget.max_cost", "-5"],
            ["budget.max_cost", "0"],
            ["budget.max_tokens", "1.5"],
            ["budget.max_depth", "-1"],
            ["gemini.thinking_level", "xhigh"],
            ["gemini.google_search", "maybe"],
            ["tools_level", "mega"],
            ["cache.retention", "forever"],
        ];
        try {
            for (const [key, val] of invalidPairs) {
                const res = await runCliAsync(["config", "set", key, val], {
                    env: { ...process.env, HOME: home },
                });
                assert.notEqual(res.code, 0, `expected config set ${key} ${val} to fail`);
            }
            await assert.rejects(readFile(join(home, ".mikro", "settings.json"), "utf-8"), { code: "ENOENT" });
        }
        finally {
            await rm(home, { recursive: true, force: true });
        }
    });
    it("config set keeps all-digit API keys as strings", async () => {
        const home = await mkdtemp(join(tmpdir(), "mikro-f2-key-"));
        try {
            const res = await runCliAsync(["config", "set", "GEMINI_API_KEY", "123456789"], {
                env: { ...process.env, HOME: home },
            });
            assert.equal(res.code, 0, res.stderr);
            const saved = JSON.parse(await readFile(join(home, ".mikro", "settings.json"), "utf-8"));
            assert.equal(saved.GEMINI_API_KEY, "123456789");
            assert.equal(typeof saved.GEMINI_API_KEY, "string");
        }
        finally {
            await rm(home, { recursive: true, force: true });
        }
    });
    it("wires cache.retention from settings.json into mikro cache --estimate", async () => {
        const dir = await mkdtemp(join(tmpdir(), "mikro-f2-cache-"));
        try {
            const ctxFile = join(dir, "ctx.md");
            await writeFile(ctxFile, "hello cache world\n");
            const setRes = await runCliAsync(["config", "set", "cache.retention", "short"], {
                cwd: dir,
                env: { ...process.env, HOME: dir },
            });
            assert.equal(setRes.code, 0, setRes.stderr);
            const estRes = await runCliAsync(["cache", "--context", ctxFile, "--estimate"], {
                cwd: dir,
                env: { ...process.env, HOME: dir },
            });
            assert.equal(estRes.code, 0, estRes.stderr);
            assert.match(estRes.stdout, /ttl:\s+300s/);
        }
        finally {
            await rm(dir, { recursive: true, force: true });
        }
    });
    it("wires budget.max_cost from settings.json into mikro batch", async () => {
        const dir = await mkdtemp(join(tmpdir(), "mikro-f2-batch-"));
        let requests = 0;
        const server = createServer(async (req, res) => {
            for await (const _c of req) {
                // drain
            }
            requests++;
            res.writeHead(200, { "Content-Type": "text/event-stream" });
            res.end(`data: ${JSON.stringify({
                id: `f2-${requests}`,
                object: "chat.completion.chunk",
                model: "control",
                choices: [{ index: 0, delta: { role: "assistant", content: 'FINAL("done")' }, finish_reason: "stop" }],
                usage: { prompt_tokens: 10000, completion_tokens: 1000, total_tokens: 11000 },
            })}\n\ndata: [DONE]\n\n`);
        });
        await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
        const addr = server.address();
        assert.ok(addr && typeof addr !== "string");
        try {
            await mkdir(join(dir, ".mikro"), { recursive: true });
            await writeFile(join(dir, ".mikro", "mikro.yaml"), [
                "model:",
                "  provider: f2-fixture",
                "  model: control",
                "providers:",
                "  f2-fixture:",
                `    base-url: http://127.0.0.1:${addr.port}/v1`,
                "    api-key-env: MIKRO_F2_TEST_KEY",
                "    models:",
                "      control:",
                "        cost:",
                "          input: 5",
                "          output: 10",
            ].join("\n") + "\n");
            const qFile = join(dir, "questions.txt");
            await writeFile(qFile, "First question\nSecond question\n");
            const env = { ...process.env, HOME: dir, MIKRO_F2_TEST_KEY: "fixture-key" };
            const setRes = await runCliAsync(["config", "set", "budget.max_cost", "0.05"], { cwd: dir, env });
            assert.equal(setRes.code, 0, setRes.stderr);
            const batchRes = await runCliAsync(["batch", qFile], { cwd: dir, env, timeout: 30_000 });
            assert.equal(batchRes.code, 0, batchRes.stderr);
            assert.equal(requests, 1, "second question should not run once budget.max_cost is reached");
        }
        finally {
            server.closeAllConnections();
            await new Promise((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
            await rm(dir, { recursive: true, force: true });
        }
    });
});
describe("genie-F3: CLI --batch-api and --parallel validation", () => {
    it("mikro batch --batch-api fails closed with exit code 2 before any LLM call", async () => {
        const dir = await mkdtemp(join(tmpdir(), "mikro-f3-cli-"));
        try {
            const qFile = join(dir, "q.txt");
            await writeFile(qFile, "Q1\n");
            const res = await runCliAsync(["batch", qFile, "--batch-api"], {
                cwd: dir,
                env: { PATH: process.env.PATH ?? "", HOME: dir },
            });
            assert.equal(res.code, 2, `expected exit code 2, got ${res.code}; stderr=${res.stderr}`);
            assert.match(res.stderr, /--batch-api/i);
            assert.match(res.stderr, /not.*implement/i);
        }
        finally {
            await rm(dir, { recursive: true, force: true });
        }
    });
    it("mikro batch rejects invalid --parallel values", async () => {
        const dir = await mkdtemp(join(tmpdir(), "mikro-f3-par-"));
        try {
            const qFile = join(dir, "q.txt");
            await writeFile(qFile, "Q1\n");
            for (const bad of ["0", "-1", "1.5", "abc"]) {
                const res = await runCliAsync(["batch", qFile, "--parallel", bad], {
                    cwd: dir,
                    env: { PATH: process.env.PATH ?? "", HOME: dir },
                });
                assert.notEqual(res.code, 0, `expected --parallel ${bad} to fail`);
                assert.match(res.stderr, /--parallel/i);
            }
        }
        finally {
            await rm(dir, { recursive: true, force: true });
        }
    });
});
describe("genie-F6: mikro cache warmup fails non-zero on errors", () => {
    it("exits non-zero without printing cache warmup complete when API key is missing", async () => {
        const dir = await mkdtemp(join(tmpdir(), "mikro-f6-nokey-"));
        try {
            const ctxFile = join(dir, "ctx.md");
            await writeFile(ctxFile, "some context to cache\n");
            const res = await runCliAsync(["cache", "--context", ctxFile], {
                cwd: dir,
                env: { PATH: process.env.PATH ?? "", HOME: dir },
            });
            assert.notEqual(res.code, 0, `expected non-zero exit code; stderr=${res.stderr}`);
            assert.doesNotMatch(res.stderr, /cache warmup complete/i);
            assert.ok(res.stderr.trim().length > 0);
        }
        finally {
            await rm(dir, { recursive: true, force: true });
        }
    });
    it("exits non-zero without printing cache warmup complete on unknown provider", async () => {
        const dir = await mkdtemp(join(tmpdir(), "mikro-f6-prov-"));
        try {
            const ctxFile = join(dir, "ctx.md");
            await writeFile(ctxFile, "some context to cache\n");
            await mkdir(join(dir, ".mikro"), { recursive: true });
            await writeFile(join(dir, ".mikro", "mikro.yaml"), "model:\n  provider: invalid_prov\n  model: invalid_mod\n");
            const res = await runCliAsync(["cache", "--context", ctxFile], {
                cwd: dir,
                env: { PATH: process.env.PATH ?? "", HOME: dir },
            });
            assert.notEqual(res.code, 0, `expected non-zero exit code; stderr=${res.stderr}`);
            assert.doesNotMatch(res.stderr, /cache warmup complete/i);
        }
        finally {
            await rm(dir, { recursive: true, force: true });
        }
    });
});
//# sourceMappingURL=run-cli-integration.test.js.map