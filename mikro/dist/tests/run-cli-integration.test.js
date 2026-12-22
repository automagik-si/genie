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
    // One paid turn costs $0.06: 10000 input at $5 and 1000 output at $10 per million.
    async function batchFixture(reply, yamlExtra, run) {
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
                choices: [{ index: 0, delta: { role: "assistant", content: reply }, finish_reason: "stop" }],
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
                ...yamlExtra,
            ].join("\n") + "\n");
            const qFile = join(dir, "questions.txt");
            await writeFile(qFile, "Q1\nQ2\nQ3\nQ4\nQ5\n");
            const env = { ...process.env, HOME: dir, MIKRO_F2_TEST_KEY: "fixture-key" };
            await run({ dir, qFile, env, requests: () => requests });
        }
        finally {
            server.closeAllConnections();
            await new Promise((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
            await rm(dir, { recursive: true, force: true });
        }
    }
    const aggregateOf = (stdout) => JSON.parse(stdout.trim().split("\n").at(-1) ?? "{}");
    const yamlCap = ["budget:", "  max-cost: 0.10"];
    it("keeps a mikro.yaml budget.max-cost per question: every batch question is answered", async () => {
        await batchFixture('FINAL("done")', yamlCap, async ({ dir, qFile, env, requests }) => {
            const res = await runCliAsync(["batch", qFile], { cwd: dir, env, timeout: 30_000 });
            assert.equal(res.code, 0, res.stderr);
            assert.equal(requests(), 5);
            assert.equal(aggregateOf(res.stdout).completed, 5);
        });
    });
    it("keeps a stored budget.max_cost per question, not batch-wide", async () => {
        // No FINAL: each question must stop after its one turn crossed its own cap.
        await batchFixture("still thinking", [], async ({ dir, qFile, env, requests }) => {
            const setRes = await runCliAsync(["config", "set", "budget.max_cost", "0.05"], { cwd: dir, env });
            assert.equal(setRes.code, 0, setRes.stderr);
            const res = await runCliAsync(["batch", qFile], { cwd: dir, env, timeout: 60_000 });
            assert.equal(res.code, 1, res.stderr);
            assert.equal(requests(), 5);
            assert.equal(aggregateOf(res.stdout).failed, 5);
        });
    });
    it("caps the whole batch with --max-cost only", async () => {
        await batchFixture('FINAL("done")', yamlCap, async ({ dir, qFile, env, requests }) => {
            const res = await runCliAsync(["batch", qFile, "--max-cost", "0.05"], { cwd: dir, env, timeout: 30_000 });
            assert.equal(res.code, 0, res.stderr);
            assert.equal(requests(), 1);
        });
    });
    it("warns about invalid stored settings, ignores them and still answers", async () => {
        await batchFixture('FINAL("done")', [], async ({ dir, env, requests }) => {
            await writeFile(join(dir, ".mikro", "settings.json"), JSON.stringify({
                "budget.max_cost": 0,
                tools_level: "all",
                "model.model": "",
                OPENAI_API_KEY: "sk-fixture-never-print",
            }));
            const res = await runCliAsync(["a question"], { cwd: dir, env, timeout: 30_000 });
            assert.equal(res.code, 0, res.stderr);
            assert.equal(requests(), 1);
            assert.match(res.stdout, /done/);
            assert.doesNotMatch(res.stdout, /ignoring/);
            assert.doesNotMatch(res.stdout + res.stderr, /never-print/);
            for (const key of ["budget.max_cost", "tools_level", "model.model"]) {
                const warnings = res.stderr.split("\n").filter((line) => line.includes(`ignoring invalid "${key}"`));
                assert.equal(warnings.length, 1, res.stderr);
                assert.ok(warnings[0].includes(join(dir, ".mikro", "settings.json")), warnings[0]);
                assert.ok(warnings[0].includes(`mikro config delete ${key}`), warnings[0]);
            }
        });
    });
});
describe("genie-F3: CLI --batch-api and --parallel validation", () => {
    it("mikro batch --batch-api fails closed with exit code 2 before any LLM call", async () => {
        const dir = await mkdtemp(join(tmpdir(), "mikro-f3-cli-"));
        let requests = 0;
        const server = createServer(async (req, res) => {
            requests++;
            for await (const _c of req) {
                // drain
            }
            res.writeHead(200, { "Content-Type": "text/event-stream" });
            res.end(`data: ${JSON.stringify({
                id: "f3-batch-api-unexpected",
                object: "chat.completion.chunk",
                model: "control",
                choices: [{ index: 0, delta: { role: "assistant", content: 'FINAL("should-not-run")' }, finish_reason: "stop" }],
                usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
            })}\n\ndata: [DONE]\n\n`);
        });
        await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
        const addr = server.address();
        assert.ok(addr && typeof addr !== "string");
        try {
            await mkdir(join(dir, ".mikro"), { recursive: true });
            await writeFile(join(dir, ".mikro", "mikro.yaml"), [
                "model:",
                "  provider: f3-batch-api-fixture",
                "  model: control",
                "providers:",
                "  f3-batch-api-fixture:",
                `    base-url: http://127.0.0.1:${addr.port}/v1`,
                "    api-key-env: MIKRO_TEST_BATCH_API_ENV",
                "    models:",
                "      control:",
                "        cost: { input: 1, output: 1 }",
            ].join("\n") + "\n");
            const qFile = join(dir, "q.txt");
            await writeFile(qFile, "Q1\n");
            const res = await runCliAsync(["batch", qFile, "--batch-api"], {
                cwd: dir,
                env: { ...process.env, HOME: dir, MIKRO_TEST_BATCH_API_ENV: "fixture-val" },
            });
            assert.equal(res.code, 2, `expected exit code 2, got ${res.code}; stderr=${res.stderr}`);
            assert.equal(requests, 0, "batch --batch-api must fail closed before making any LLM HTTP call");
            assert.match(res.stderr, /--batch-api/i);
            assert.match(res.stderr, /not.*implement/i);
        }
        finally {
            server.closeAllConnections();
            await new Promise((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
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
describe("genie-F2 & genie-F3: CLI --model override on batch/cache and parallel error isolation", () => {
    it("mikro batch --model and mikro cache --model override settings.json model", async () => {
        const dir = await mkdtemp(join(tmpdir(), "mikro-f2-model-cli-"));
        const urls = [];
        const server = createServer(async (req, res) => {
            urls.push(req.url ?? "");
            for await (const _c of req) {
                // drain
            }
            res.writeHead(200, { "Content-Type": "text/event-stream" });
            res.end(`data: ${JSON.stringify({
                id: `f2-model-${urls.length}`,
                object: "chat.completion.chunk",
                model: "m-cli",
                choices: [{ index: 0, delta: { role: "assistant", content: 'FINAL("ok")' }, finish_reason: "stop" }],
                usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 },
            })}\n\ndata: [DONE]\n\n`);
        });
        await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
        const addr = server.address();
        assert.ok(addr && typeof addr !== "string");
        try {
            await mkdir(join(dir, ".mikro"), { recursive: true });
            await writeFile(join(dir, ".mikro", "mikro.yaml"), [
                "providers:",
                "  prov-settings:",
                `    base-url: http://127.0.0.1:${addr.port}/settings/v1`,
                "    api-key-env: MIKRO_TEST_MODEL_ENV",
                "    models:",
                "      m-settings:",
                "        cost: { input: 1, output: 1 }",
                "  prov-cli:",
                `    base-url: http://127.0.0.1:${addr.port}/cli/v1`,
                "    api-key-env: MIKRO_TEST_MODEL_ENV",
                "    models:",
                "      m-cli:",
                "        cost: { input: 1, output: 1 }",
            ].join("\n") + "\n");
            const qFile = join(dir, "q.txt");
            const ctxFile = join(dir, "ctx.md");
            await writeFile(qFile, "Hello\n");
            await writeFile(ctxFile, "Cacheable context content\n");
            const env = { ...process.env, HOME: dir, MIKRO_TEST_MODEL_ENV: "fixture-val" };
            const setProv = await runCliAsync(["config", "set", "model.provider", "prov-settings"], { cwd: dir, env });
            assert.equal(setProv.code, 0, setProv.stderr);
            const setMod = await runCliAsync(["config", "set", "model.model", "m-settings"], { cwd: dir, env });
            assert.equal(setMod.code, 0, setMod.stderr);
            const batchRes = await runCliAsync(["batch", qFile, "--model", "prov-cli/m-cli"], {
                cwd: dir,
                env,
                timeout: 30_000,
            });
            assert.equal(batchRes.code, 0, batchRes.stderr);
            const cacheRes = await runCliAsync(["cache", "--context", ctxFile, "--model", "prov-cli/m-cli"], {
                cwd: dir,
                env,
                timeout: 30_000,
            });
            assert.equal(cacheRes.code, 0, cacheRes.stderr);
            assert.deepEqual(urls, ["/cli/v1/chat/completions", "/cli/v1/chat/completions"]);
        }
        finally {
            server.closeAllConnections();
            await new Promise((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
            await rm(dir, { recursive: true, force: true });
        }
    });
    it("mikro batch --parallel 3 --max-iterations 1 emits all 3 JSONL items + aggregate and exits 1 when one item exhausts maxIterations", async () => {
        const dir = await mkdtemp(join(tmpdir(), "mikro-f3-par-cli-"));
        let requests = 0;
        const server = createServer(async (req, res) => {
            requests++;
            const chunks = [];
            for await (const c of req) {
                chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
            }
            const body = Buffer.concat(chunks).toString("utf-8");
            const isBad = body.includes("BAD_Q");
            const content = isBad ? "```repl\nx = 1 + 1\nprint(x)\n```" : 'FINAL("ok")';
            res.writeHead(200, { "Content-Type": "text/event-stream" });
            res.end(`data: ${JSON.stringify({
                id: "f3-par-cli",
                object: "chat.completion.chunk",
                model: "control",
                choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: "stop" }],
                usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 },
            })}\n\ndata: [DONE]\n\n`);
        });
        await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
        const addr = server.address();
        assert.ok(addr && typeof addr !== "string");
        try {
            await mkdir(join(dir, ".mikro"), { recursive: true });
            await writeFile(join(dir, ".mikro", "mikro.yaml"), [
                "model:",
                "  provider: f3-fixture",
                "  model: control",
                "providers:",
                "  f3-fixture:",
                `    base-url: http://127.0.0.1:${addr.port}/v1`,
                "    api-key-env: MIKRO_TEST_BATCH_ENV",
                "    models:",
                "      control:",
                "        cost: { input: 1, output: 1 }",
            ].join("\n") + "\n");
            const qFile = join(dir, "q.txt");
            await writeFile(qFile, "GOOD_1\nBAD_Q\nGOOD_2\n");
            const env = { ...process.env, HOME: dir, MIKRO_TEST_BATCH_ENV: "fixture-val" };
            const res = await runCliAsync(["batch", qFile, "--parallel", "3", "--max-iterations", "1"], {
                cwd: dir,
                env,
                timeout: 30_000,
            });
            assert.equal(res.code, 1, `expected exit code 1, got ${res.code}; stderr=${res.stderr}`);
            assert.equal(requests, 3, "each of the 3 parallel items must make exactly 1 bounded LLM HTTP call");
            const lines = res.stdout
                .trim()
                .split("\n")
                .filter((l) => l.trim().length > 0)
                .map((l) => JSON.parse(l));
            assert.equal(lines.length, 4, `expected 3 item lines + 1 aggregate line, got ${lines.length}: ${res.stdout}`);
            assert.equal(lines[0].question, "GOOD_1");
            assert.equal(lines[0].status, "completed");
            assert.equal(lines[1].question, "BAD_Q");
            assert.equal(lines[1].status, "failed");
            assert.equal(lines[1].failed, true);
            assert.match(String(lines[1].error ?? lines[1].answer), /maxIterations/i);
            assert.equal(lines[2].question, "GOOD_2");
            assert.equal(lines[2].status, "completed");
            assert.equal(lines[3].type, "aggregate");
            assert.equal(lines[3].total_questions, 3);
            assert.equal(lines[3].completed, 2);
            assert.equal(lines[3].failed, 1);
            assert.equal(lines[3].timed_out, 0);
        }
        finally {
            server.closeAllConnections();
            await new Promise((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
            await rm(dir, { recursive: true, force: true });
        }
    });
});
//# sourceMappingURL=run-cli-integration.test.js.map