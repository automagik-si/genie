import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, it } from "node:test";
import { parseCustomProviders } from "../src/custom-providers.js";
import { rlmLoop, TIMEOUT_ANSWER } from "../src/rlm.js";
const execFileAsync = promisify(execFile);
const CLI_PATH = fileURLToPath(new URL("../src/cli.js", import.meta.url));
async function withHangingServer() {
    const server = createServer((_req, res) => {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(": hang\n\n");
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    if (!addr || typeof addr === "string")
        throw new Error("TCP address required");
    return {
        port: addr.port,
        async close() {
            server.closeAllConnections();
            await new Promise((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
        },
    };
}
async function runCliAsync(args, opts) {
    try {
        const { stdout, stderr } = await execFileAsync(process.execPath, [CLI_PATH, ...args], {
            cwd: opts.cwd,
            env: opts.env,
            timeout: 15_000,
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
describe("genie-F7: timeout accounting, non-zero exit, session save, and batch status", () => {
    it("rlmLoop sets budgetHit: 'timeout' on timeout abort", async () => {
        const srv = await withHangingServer();
        const keyEnv = "MIKRO_TIMEOUT_UNIT_KEY";
        process.env[keyEnv] = "fixture-key";
        try {
            const providers = parseCustomProviders({
                "timeout-fixture": {
                    "base-url": `http://127.0.0.1:${srv.port}/v1`,
                    "api-key-env": keyEnv,
                    models: { control: { cost: { input: 1, output: 2 } } },
                },
            }, "timeout fixture");
            const config = {
                system: null,
                tools: [],
                criteria: null,
                model: { provider: "timeout-fixture", model: "control", providers },
                configDir: process.cwd(),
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
                storage: {
                    enabled: "never",
                    mode: "memory",
                    dataDir: "~/.mikro/data",
                    port: 0,
                    chunkSize: null,
                    chunkUtilization: 0.6,
                    charsPerToken: 4,
                },
                prompt: { appendStopProtocol: true },
                temperature: null,
                providers,
                configSource: "defaults",
                validate: null,
            };
            const rlmMod = (await import("../src/rlm.js"));
            assert.equal(rlmMod.TIMEOUT_BUDGET_HIT, "timeout");
            const result = await rlmLoop("q", null, config, {
                maxIterations: 2,
                maxRetries: 0,
                timeout: 50,
                verbose: false,
                output: "json",
                cache: false,
            });
            assert.equal(result.answer, TIMEOUT_ANSWER);
            assert.equal(result.budgetHit, "timeout");
        }
        finally {
            delete process.env[keyEnv];
            await srv.close();
        }
    });
    it("mikro CLI exits 1 on timeout and does not persist TIMEOUT_ANSWER session", async () => {
        const server = createServer(async (req, res) => {
            const chunks = [];
            for await (const c of req) {
                chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
            }
            const body = Buffer.concat(chunks).toString("utf-8");
            res.writeHead(200, { "Content-Type": "text/event-stream" });
            if (body.includes("FAST_COMPLETE_CONTROL")) {
                res.end(`data: ${JSON.stringify({
                    id: "f7-fast-control",
                    object: "chat.completion.chunk",
                    model: "control",
                    choices: [{ index: 0, delta: { role: "assistant", content: 'FINAL("normal-ok")' }, finish_reason: "stop" }],
                    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
                })}\n\ndata: [DONE]\n\n`);
                return;
            }
            res.write(": hang\n\n");
        });
        await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
        const addr = server.address();
        assert.ok(addr && typeof addr !== "string");
        const dir = await mkdtemp(join(tmpdir(), "mikro-f7-cli-"));
        const home = await mkdtemp(join(tmpdir(), "mikro-f7-home-"));
        try {
            await mkdir(join(dir, ".mikro"), { recursive: true });
            await writeFile(join(dir, ".mikro", "mikro.yaml"), [
                "model:",
                "  provider: timeout-cli",
                "  model: control",
                "providers:",
                "  timeout-cli:",
                `    base-url: http://127.0.0.1:${addr.port}/v1`,
                "    api-key-env: MIKRO_TIMEOUT_CLI_KEY",
                "    models:",
                "      control:",
                "        cost: { input: 1, output: 2 }",
            ].join("\n") + "\n");
            const env = { ...process.env, HOME: home, MIKRO_TIMEOUT_CLI_KEY: "fixture-key" };
            const sessionsRoot = join(home, ".mikro", "sessions");
            const res = await runCliAsync(["hang", "--timeout", "50", "--output", "json"], {
                cwd: dir,
                env,
            });
            assert.equal(res.code, 1, `expected exit 1 on timeout, got ${res.code}; stdout=${res.stdout}`);
            const parsed = JSON.parse(res.stdout);
            assert.equal(parsed.answer, TIMEOUT_ANSWER);
            assert.equal(parsed.budgetHit, "timeout");
            // saveSession writes ~/.mikro/sessions/<runId>/{meta.json,usage.json,answer.txt,...};
            // on timeout, no session directory or file may be created.
            await assert.rejects(readdir(sessionsRoot), { code: "ENOENT" });
            // Positive control: a normal non-timeout run under the exact same HOME MUST write a session directory
            // in sessionsRoot, proving the ENOENT assertion above checks the real saveSession location.
            const okRes = await runCliAsync(["FAST_COMPLETE_CONTROL", "--output", "json"], {
                cwd: dir,
                env,
            });
            assert.equal(okRes.code, 0, `expected exit 0 on normal run, got ${okRes.code}; stderr=${okRes.stderr}`);
            const okParsed = JSON.parse(okRes.stdout);
            assert.equal(okParsed.answer, "normal-ok");
            const sessionDirs = await readdir(sessionsRoot);
            assert.equal(sessionDirs.length, 1, `expected 1 persisted session dir after normal run, got ${sessionDirs.length}`);
            const savedAnswer = await readFile(join(sessionsRoot, sessionDirs[0], "answer.txt"), "utf-8");
            assert.equal(savedAnswer, "normal-ok");
            const savedMeta = JSON.parse(await readFile(join(sessionsRoot, sessionDirs[0], "meta.json"), "utf-8"));
            assert.equal(savedMeta.query, "FAST_COMPLETE_CONTROL");
        }
        finally {
            server.closeAllConnections();
            await new Promise((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
            await rm(dir, { recursive: true, force: true });
            await rm(home, { recursive: true, force: true });
        }
    });
    it("mikro batch marks timed-out items failed/timed_out, leaves completed === 0, and exits 1", async () => {
        const srv = await withHangingServer();
        const dir = await mkdtemp(join(tmpdir(), "mikro-f7-batch-"));
        const home = await mkdtemp(join(tmpdir(), "mikro-f7-bhome-"));
        try {
            await mkdir(join(dir, ".mikro"), { recursive: true });
            await writeFile(join(dir, ".mikro", "mikro.yaml"), [
                "model:",
                "  provider: timeout-batch",
                "  model: control",
                "providers:",
                "  timeout-batch:",
                `    base-url: http://127.0.0.1:${srv.port}/v1`,
                "    api-key-env: MIKRO_TIMEOUT_BATCH_KEY",
                "    models:",
                "      control:",
                "        cost: { input: 1, output: 2 }",
            ].join("\n") + "\n");
            const qFile = join(dir, "questions.txt");
            await writeFile(qFile, "Q1\nQ2\n");
            const res = await runCliAsync(["batch", qFile, "--timeout", "50"], {
                cwd: dir,
                env: { ...process.env, HOME: home, MIKRO_TIMEOUT_BATCH_KEY: "fixture-key" },
            });
            assert.equal(res.code, 1, `expected exit 1 on batch timeouts, got ${res.code}`);
            const lines = res.stdout
                .trim()
                .split("\n")
                .map((l) => JSON.parse(l));
            assert.equal(lines.length, 3);
            for (const item of lines.slice(0, 2)) {
                assert.equal(item.status, "timed_out");
                assert.equal(item.timed_out, true);
                assert.equal(item.failed, true);
            }
            const agg = lines[2];
            assert.equal(agg.type, "aggregate");
            assert.equal(agg.completed, 0);
            assert.equal(agg.timed_out, 2);
            assert.equal(agg.failed, 2);
        }
        finally {
            await srv.close();
            await rm(dir, { recursive: true, force: true });
            await rm(home, { recursive: true, force: true });
        }
    });
});
//# sourceMappingURL=timeout-handling.test.js.map