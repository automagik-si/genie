import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { mkdtemp, writeFile, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runBatch } from "../src/batch.js";
import { parseCustomProviders } from "../src/custom-providers.js";
import { RLMRunError } from "../src/rlm.js";
import { PgStorage } from "../src/storage.js";
describe("runBatch", () => {
    it("exports runBatch as a function", () => {
        assert.equal(typeof runBatch, "function");
    });
    it("accepts the correct parameter signature", () => {
        // runBatch(questionsFile, context, config, options?)
        // options has a default value so .length is 3
        assert.equal(runBatch.length, 3);
    });
});
describe("batch question file parsing", () => {
    let dir;
    it("reads questions from a file (one per line)", async () => {
        dir = await mkdtemp(join(tmpdir(), "mikro-batch-"));
        const questionsPath = join(dir, "questions.txt");
        await writeFile(questionsPath, "What is TypeScript?\nHow does caching work?\nExplain recursion.\n");
        const content = await readFile(questionsPath, "utf-8");
        const questions = content
            .split("\n")
            .map((q) => q.trim())
            .filter((q) => q.length > 0 && !q.startsWith("#"));
        assert.equal(questions.length, 3);
        assert.equal(questions[0], "What is TypeScript?");
        assert.equal(questions[1], "How does caching work?");
        assert.equal(questions[2], "Explain recursion.");
        await rm(dir, { recursive: true });
    });
    it("skips empty lines", async () => {
        dir = await mkdtemp(join(tmpdir(), "mikro-batch-"));
        const questionsPath = join(dir, "questions.txt");
        await writeFile(questionsPath, "First question\n\n\nSecond question\n\n");
        const content = await readFile(questionsPath, "utf-8");
        const questions = content
            .split("\n")
            .map((q) => q.trim())
            .filter((q) => q.length > 0 && !q.startsWith("#"));
        assert.equal(questions.length, 2);
        assert.equal(questions[0], "First question");
        assert.equal(questions[1], "Second question");
        await rm(dir, { recursive: true });
    });
    it("skips comment lines starting with #", async () => {
        dir = await mkdtemp(join(tmpdir(), "mikro-batch-"));
        const questionsPath = join(dir, "questions.txt");
        await writeFile(questionsPath, "# This is a comment\nActual question\n# Another comment\nSecond question\n");
        const content = await readFile(questionsPath, "utf-8");
        const questions = content
            .split("\n")
            .map((q) => q.trim())
            .filter((q) => q.length > 0 && !q.startsWith("#"));
        assert.equal(questions.length, 2);
        assert.equal(questions[0], "Actual question");
        assert.equal(questions[1], "Second question");
        await rm(dir, { recursive: true });
    });
    it("trims whitespace from questions", async () => {
        dir = await mkdtemp(join(tmpdir(), "mikro-batch-"));
        const questionsPath = join(dir, "questions.txt");
        await writeFile(questionsPath, "  padded question  \n\tanother one\t\n");
        const content = await readFile(questionsPath, "utf-8");
        const questions = content
            .split("\n")
            .map((q) => q.trim())
            .filter((q) => q.length > 0 && !q.startsWith("#"));
        assert.equal(questions.length, 2);
        assert.equal(questions[0], "padded question");
        assert.equal(questions[1], "another one");
        await rm(dir, { recursive: true });
    });
    it("handles file with only comments and empty lines", async () => {
        dir = await mkdtemp(join(tmpdir(), "mikro-batch-"));
        const questionsPath = join(dir, "questions.txt");
        await writeFile(questionsPath, "# comment\n\n# another comment\n\n");
        const content = await readFile(questionsPath, "utf-8");
        const questions = content
            .split("\n")
            .map((q) => q.trim())
            .filter((q) => q.length > 0 && !q.startsWith("#"));
        assert.equal(questions.length, 0);
        await rm(dir, { recursive: true });
    });
    it("handles single question file", async () => {
        dir = await mkdtemp(join(tmpdir(), "mikro-batch-"));
        const questionsPath = join(dir, "questions.txt");
        await writeFile(questionsPath, "Just one question\n");
        const content = await readFile(questionsPath, "utf-8");
        const questions = content
            .split("\n")
            .map((q) => q.trim())
            .filter((q) => q.length > 0 && !q.startsWith("#"));
        assert.equal(questions.length, 1);
        assert.equal(questions[0], "Just one question");
        await rm(dir, { recursive: true });
    });
    it("preserves question content with special characters", async () => {
        dir = await mkdtemp(join(tmpdir(), "mikro-batch-"));
        const questionsPath = join(dir, "questions.txt");
        await writeFile(questionsPath, 'What is O(n^2)?\nHow does `async/await` work?\nExplain "prompt caching".\n');
        const content = await readFile(questionsPath, "utf-8");
        const questions = content
            .split("\n")
            .map((q) => q.trim())
            .filter((q) => q.length > 0 && !q.startsWith("#"));
        assert.equal(questions.length, 3);
        assert.equal(questions[0], "What is O(n^2)?");
        assert.ok(questions[1].includes("`async/await`"));
        assert.ok(questions[2].includes('"prompt caching"'));
        await rm(dir, { recursive: true });
    });
});
describe("BatchOptions interface", () => {
    it("allows empty options object", () => {
        const opts = {};
        assert.equal(opts.maxCost, undefined);
        assert.equal(opts.parallel, undefined);
    });
    it("accepts maxCost option", () => {
        const opts = { maxCost: 5.0 };
        assert.equal(opts.maxCost, 5.0);
    });
    it("accepts parallel option", () => {
        const opts = { parallel: 4 };
        assert.equal(opts.parallel, 4);
    });
    it("accepts RLMOptions fields", () => {
        const opts = {
            maxCost: 2.0,
            parallel: 2,
            maxIterations: 5,
            timeout: 30000,
            verbose: true,
        };
        assert.equal(opts.maxCost, 2.0);
        assert.equal(opts.maxIterations, 5);
        assert.equal(opts.timeout, 30000);
        assert.equal(opts.verbose, true);
    });
});
async function withBatchServer(onRequest) {
    let requests = 0;
    const server = createServer(async (req, res) => {
        const chunks = [];
        for await (const chunk of req) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        const body = Buffer.concat(chunks).toString("utf-8");
        const idx = ++requests;
        const reply = await onRequest(idx, body);
        if (reply.status && reply.status >= 400) {
            res.writeHead(reply.status, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: { message: reply.text } }));
            return;
        }
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.end(`data: ${JSON.stringify({
            id: `batch-${idx}`,
            object: "chat.completion.chunk",
            model: "batch-control",
            choices: [{ index: 0, delta: { role: "assistant", content: reply.text }, finish_reason: "stop" }],
            usage: reply.usage ?? { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 },
        })}\n\ndata: [DONE]\n\n`);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    if (!addr || typeof addr === "string")
        throw new Error("TCP address required");
    const keyEnv = "MIKRO_BATCH_TEST_KEY";
    process.env[keyEnv] = "fixture-key";
    const providers = parseCustomProviders({
        "batch-fixture": {
            "base-url": `http://127.0.0.1:${addr.port}/v1`,
            "api-key-env": keyEnv,
            models: {
                control: { cost: { input: 10, output: 10, cacheRead: 1, cacheWrite: 0 } },
            },
        },
    }, "batch fixture");
    const config = {
        system: null,
        tools: [],
        criteria: null,
        model: { provider: "batch-fixture", model: "control", providers },
        configDir: process.cwd(),
        budget: { maxCost: null, maxTokens: null, maxDepth: null },
        contextConfig: { extensions: [".md"], exclude: [] },
        toolsLevel: "core",
        cache: { enabled: true, strategy: "full", retention: "long" },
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
    return {
        config,
        get requests() {
            return requests;
        },
        async close() {
            delete process.env[keyEnv];
            server.closeAllConnections();
            await new Promise((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
        },
    };
}
describe("genie-F3: runBatch fail-closed batchApi, maxCost: 0, parallel, and cache_savings", () => {
    it("fails closed with exitCode 2 when batchApi is true before any loop call", async () => {
        const dir = await mkdtemp(join(tmpdir(), "mikro-batch-f3-"));
        const qFile = join(dir, "q.txt");
        await writeFile(qFile, "Q1\n");
        let spyCalls = 0;
        const spyLoop = async () => {
            spyCalls++;
            throw new Error("should not be called");
        };
        const googleConfig = {
            system: null,
            tools: [],
            criteria: null,
            model: { provider: "google", model: "gemini-3.1-flash-lite-preview" },
            configDir: dir,
            budget: { maxCost: null, maxTokens: null, maxDepth: null },
            contextConfig: { extensions: [".md"], exclude: [] },
            toolsLevel: "core",
            cache: { enabled: true, strategy: "full", retention: "long" },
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
            providers: [],
            configSource: "defaults",
            validate: null,
        };
        const prevGemini = process.env.GEMINI_API_KEY;
        const prevGoogle = process.env.GOOGLE_API_KEY;
        delete process.env.GEMINI_API_KEY;
        delete process.env.GOOGLE_API_KEY;
        try {
            await assert.rejects(() => runBatch(qFile, null, googleConfig, {
                batchApi: true,
                loop: spyLoop,
            }), (err) => {
                assert.ok(err instanceof Error);
                assert.equal(err.exitCode, 2);
                assert.match(err.message, /--batch-api/i);
                assert.match(err.message, /not implemented/i);
                return true;
            });
            assert.equal(spyCalls, 0);
        }
        finally {
            if (prevGemini !== undefined)
                process.env.GEMINI_API_KEY = prevGemini;
            if (prevGoogle !== undefined)
                process.env.GOOGLE_API_KEY = prevGoogle;
            await rm(dir, { recursive: true, force: true });
        }
    });
    it("stops immediately when maxCost is 0 without executing any questions", async () => {
        const dir = await mkdtemp(join(tmpdir(), "mikro-batch-max0-"));
        const qFile = join(dir, "q.txt");
        await writeFile(qFile, "Q1\nQ2\n");
        const srv = await withBatchServer(() => ({ text: 'FINAL("ok")' }));
        let spyCalls = 0;
        const spyLoop = async () => {
            spyCalls++;
            return {
                answer: "ok",
                references: [],
                usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, totalCost: 0.01, llmCalls: 1 },
                iterations: 1,
                model: "batch-fixture/control",
                budgetHit: null,
            };
        };
        const logs = [];
        const origLog = console.log;
        console.log = (...args) => logs.push(args.map(String).join(" "));
        try {
            await runBatch(qFile, null, srv.config, {
                maxIterations: 2,
                maxCost: 0,
                loop: spyLoop,
            });
            assert.equal(spyCalls, 0);
            assert.equal(srv.requests, 0);
            const agg = JSON.parse(logs[logs.length - 1] ?? "{}");
            assert.equal(agg.type, "aggregate");
            assert.equal(agg.completed, 0);
        }
        finally {
            console.log = origLog;
            await srv.close();
            await rm(dir, { recursive: true, force: true });
        }
    });
    it("executes questions with bounded concurrency when parallel > 1", async () => {
        const dir = await mkdtemp(join(tmpdir(), "mikro-batch-par-"));
        const qFile = join(dir, "q.txt");
        await writeFile(qFile, "Q1\nQ2\nQ3\nQ4\n");
        const srv = await withBatchServer(() => ({ text: 'FINAL("ok")' }));
        let active = 0;
        let maxConcurrent = 0;
        const spyLoop = async (q) => {
            active++;
            if (active > maxConcurrent)
                maxConcurrent = active;
            await new Promise((r) => setTimeout(r, 40));
            active--;
            return {
                answer: `ans:${q}`,
                references: [],
                usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, totalCost: 0.01, llmCalls: 1 },
                iterations: 1,
                model: "batch-fixture/control",
                budgetHit: null,
            };
        };
        const logs = [];
        const origLog = console.log;
        console.log = (...args) => logs.push(args.map(String).join(" "));
        try {
            await runBatch(qFile, null, srv.config, {
                maxIterations: 2,
                parallel: 2,
                loop: spyLoop,
            });
            assert.equal(maxConcurrent, 2);
            const itemLines = logs.slice(0, 4).map((l) => JSON.parse(l));
            assert.deepEqual(itemLines.map((l) => l.question), ["Q1", "Q2", "Q3", "Q4"]);
        }
        finally {
            console.log = origLog;
            await srv.close();
            await rm(dir, { recursive: true, force: true });
        }
    });
    it("reports raw cache_read_tokens and cache_savings: null instead of fabricated math", async () => {
        const dir = await mkdtemp(join(tmpdir(), "mikro-batch-cache-"));
        const qFile = join(dir, "q.txt");
        await writeFile(qFile, "Q1\n");
        const srv = await withBatchServer(() => ({
            text: 'FINAL("ok")',
            usage: {
                prompt_tokens: 500_000,
                completion_tokens: 10,
                total_tokens: 500_010,
                prompt_tokens_details: { cached_tokens: 10 },
            },
        }));
        const spyLoop = async () => ({
            answer: "ok",
            references: [],
            usage: { inputTokens: 500_000, outputTokens: 10, cacheReadTokens: 10, cacheWriteTokens: 0, totalCost: 5.0, llmCalls: 1 },
            iterations: 1,
            model: "batch-fixture/control",
            budgetHit: null,
        });
        const logs = [];
        const origLog = console.log;
        console.log = (...args) => logs.push(args.map(String).join(" "));
        try {
            await runBatch(qFile, null, srv.config, {
                maxIterations: 2,
                loop: spyLoop,
            });
            const agg = JSON.parse(logs[logs.length - 1] ?? "{}");
            assert.equal(agg.type, "aggregate");
            assert.equal(agg.cache_read_tokens, 10);
            assert.equal(agg.cache_savings, null);
        }
        finally {
            console.log = origLog;
            await srv.close();
            await rm(dir, { recursive: true, force: true });
        }
    });
    it("isolates per-item RLMRunError under parallel: 3, settles all workers, emits deterministic JSONL + aggregate, and accounts partial usage", async () => {
        const dir = await mkdtemp(join(tmpdir(), "mikro-batch-err-iso-"));
        const qFile = join(dir, "q.txt");
        await writeFile(qFile, "Q1\nQ2\nQ3\n");
        const srv = await withBatchServer(() => ({ text: 'FINAL("ok")' }));
        let q1Finished = false;
        let q3Finished = false;
        const spyLoop = async (q) => {
            if (q === "Q1") {
                await new Promise((r) => setTimeout(r, 80));
                q1Finished = true;
                return {
                    answer: "ans:Q1",
                    references: [],
                    usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 10, cacheWriteTokens: 0, totalCost: 0.1, llmCalls: 1 },
                    iterations: 1,
                    model: "batch-fixture/control",
                    budgetHit: null,
                };
            }
            if (q === "Q2") {
                await new Promise((r) => setTimeout(r, 15));
                throw new RLMRunError("HTTP 500 Internal Server Error", 2, null, { inputTokens: 120, outputTokens: 30, cacheReadTokens: 40, cacheWriteTokens: 0, totalCost: 0.25, llmCalls: 2 });
            }
            await new Promise((r) => setTimeout(r, 25));
            q3Finished = true;
            return {
                answer: "ans:Q3",
                references: [],
                usage: { inputTokens: 20, outputTokens: 10, cacheReadTokens: 5, cacheWriteTokens: 0, totalCost: 0.05, llmCalls: 1 },
                iterations: 1,
                model: "batch-fixture/control",
                budgetHit: null,
            };
        };
        const logs = [];
        const origLog = console.log;
        console.log = (...args) => logs.push(args.map(String).join(" "));
        try {
            const aggregate = await runBatch(qFile, null, srv.config, {
                maxIterations: 2,
                parallel: 3,
                loop: spyLoop,
            });
            assert.equal(q1Finished, true, "parallel sibling Q1 must settle before runBatch resolves");
            assert.equal(q3Finished, true, "parallel sibling Q3 must settle before runBatch resolves");
            assert.equal(aggregate.total_questions, 3);
            assert.equal(aggregate.completed, 2);
            assert.equal(aggregate.failed, 1);
            assert.equal(aggregate.timed_out, 0);
            assert.ok(Math.abs(aggregate.total_cost - 0.4) < 1e-9, `expected total_cost 0.4, got ${aggregate.total_cost}`);
            assert.equal(aggregate.cache_read_tokens, 55);
            assert.equal(logs.length, 4, `expected 3 items + 1 aggregate, got ${logs.length}`);
            const parsed = logs.map((l) => JSON.parse(l));
            assert.deepEqual(parsed.slice(0, 3).map((r) => r.question), ["Q1", "Q2", "Q3"]);
            assert.equal(parsed[0].status, "completed");
            assert.equal(parsed[1].status, "failed");
            assert.equal(parsed[1].failed, true);
            assert.equal(parsed[1].error, "HTTP 500 Internal Server Error");
            assert.equal(parsed[1].answer, "HTTP 500 Internal Server Error");
            assert.deepEqual(parsed[1].stats, {
                iterations: 2,
                inputTokens: 120,
                outputTokens: 30,
                cost: 0.25,
            });
            assert.equal(parsed[2].status, "completed");
            assert.equal(parsed[3].type, "aggregate");
            assert.equal(parsed[3].failed, 1);
            assert.equal(parsed[3].completed, 2);
        }
        finally {
            console.log = origLog;
            await srv.close();
            await rm(dir, { recursive: true, force: true });
        }
    });
    it("isolates non-RLMRunError exceptions with zeroed stats under parallel execution", async () => {
        const dir = await mkdtemp(join(tmpdir(), "mikro-batch-err-plain-"));
        const qFile = join(dir, "q.txt");
        await writeFile(qFile, "Q1\nQ2\n");
        const srv = await withBatchServer(() => ({ text: 'FINAL("ok")' }));
        const spyLoop = async (q) => {
            if (q === "Q1") {
                throw new Error("unexpected network reset");
            }
            return {
                answer: "ans:Q2",
                references: [],
                usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, totalCost: 0.02, llmCalls: 1 },
                iterations: 1,
                model: "batch-fixture/control",
                budgetHit: null,
            };
        };
        const logs = [];
        const origLog = console.log;
        console.log = (...args) => logs.push(args.map(String).join(" "));
        try {
            const aggregate = await runBatch(qFile, null, srv.config, {
                maxIterations: 2,
                parallel: 2,
                loop: spyLoop,
            });
            assert.equal(aggregate.completed, 1);
            assert.equal(aggregate.failed, 1);
            assert.equal(aggregate.timed_out, 0);
            assert.equal(logs.length, 3);
            const item1 = JSON.parse(logs[0]);
            assert.equal(item1.question, "Q1");
            assert.equal(item1.status, "failed");
            assert.equal(item1.failed, true);
            assert.equal(item1.error, "unexpected network reset");
            assert.deepEqual(item1.stats, {
                iterations: 0,
                inputTokens: 0,
                outputTokens: 0,
                cost: 0,
            });
        }
        finally {
            console.log = origLog;
            await srv.close();
            await rm(dir, { recursive: true, force: true });
        }
    });
    it("counts paid usage when a plain Error follows a model turn, so --max-cost still stops", async () => {
        const dir = await mkdtemp(join(tmpdir(), "mikro-batch-err-paid-"));
        const qFile = join(dir, "q.txt");
        await writeFile(qFile, "Q1\nQ2\nQ3\n");
        // Real rlmLoop: the paid turn's code kills the REPL, which surfaces as a plain Error.
        const srv = await withBatchServer(() => ({ text: "```repl\nimport os\nos._exit(3)\n```" }));
        const logs = [];
        const origLog = console.log;
        console.log = (...args) => logs.push(args.map(String).join(" "));
        try {
            const aggregate = await runBatch(qFile, null, srv.config, { maxIterations: 2, maxCost: 0.0001 });
            assert.equal(srv.requests, 1, "no further question may be dispatched once the cap is crossed");
            assert.equal(aggregate.failed, 1);
            // 100 input + 10 output tokens at $10 per million.
            assert.ok(Math.abs(aggregate.total_cost - 0.0011) < 1e-12, `total_cost ${aggregate.total_cost}`);
            const item = JSON.parse(logs[0]);
            assert.match(item.error, /REPL/);
            assert.deepEqual(item.stats, { iterations: 1, inputTokens: 100, outputTokens: 10, cost: aggregate.total_cost });
        }
        finally {
            console.log = origLog;
            await srv.close();
            await rm(dir, { recursive: true, force: true });
        }
    });
    it("shares batch-owned persistent PgStorage cleanly across parallel workers without startup/truncate/stop collisions", async () => {
        const dir = await mkdtemp(join(tmpdir(), "mikro-batch-pg-par-"));
        const dataDir = join(dir, "pgdata");
        const qFile = join(dir, "q.txt");
        await writeFile(qFile, "Find alpha\nFind beta\nFind gamma\n");
        const context = {
            type: "string",
            content: [
                "alpha record value=101",
                "beta record value=202",
                "gamma record value=303",
                "delta filler line",
            ].join("\n"),
            metadata: "4 lines",
        };
        let activeRequests = 0;
        let maxConcurrentRequests = 0;
        const srv = await withBatchServer(async (_idx, body) => {
            activeRequests++;
            if (activeRequests > maxConcurrentRequests)
                maxConcurrentRequests = activeRequests;
            await new Promise((r) => setTimeout(r, 40));
            activeRequests--;
            const term = body.includes("Find alpha")
                ? "alpha"
                : body.includes("Find beta")
                    ? "beta"
                    : "gamma";
            // Stagger worker durations so one worker finishes while siblings are still querying Postgres.
            const sleepSec = term === "alpha" ? "0.02" : term === "beta" ? "0.25" : "0.4";
            return {
                text: [
                    "```repl",
                    "import json, time",
                    "c1 = pg_count()",
                    `hits = json.loads(pg_search(${JSON.stringify(term)}))`,
                    `time.sleep(${sleepSec})`,
                    'rows = json.loads(pg_query("SELECT COUNT(*)::int AS cnt FROM records"))',
                    'c2 = rows[0]["cnt"]',
                    `answer = f"${term}:{c1}:{c2}:{hits[0]['content']}"`,
                    'FINAL_VAR("answer")',
                    "```",
                ].join("\n"),
            };
        });
        const config = {
            ...srv.config,
            storage: {
                ...srv.config.storage,
                enabled: "always",
                mode: "persistent",
                dataDir,
                port: 0,
            },
        };
        const logs = [];
        const origLog = console.log;
        console.log = (...args) => logs.push(args.map(String).join(" "));
        try {
            const aggregate = await runBatch(qFile, context, config, {
                maxIterations: 2,
                timeout: 30_000,
                parallel: 3,
                cache: false,
                storageMode: true,
            });
            assert.ok(maxConcurrentRequests >= 2, `expected real concurrent execution under storageMode + parallel: 3, got maxConcurrentRequests=${maxConcurrentRequests}`);
            assert.equal(aggregate.total_questions, 3);
            assert.equal(aggregate.completed, 3, `expected all 3 parallel storage questions to complete; logs=${JSON.stringify(logs)}`);
            assert.equal(aggregate.failed, 0);
            assert.equal(aggregate.timed_out, 0);
            assert.equal(logs.length, 4);
            const items = logs.slice(0, 3).map((l) => JSON.parse(l));
            assert.deepEqual(items.map((i) => ({ question: i.question, status: i.status, answer: i.answer })), [
                { question: "Find alpha", status: "completed", answer: "alpha:4:4:alpha record value=101" },
                { question: "Find beta", status: "completed", answer: "beta:4:4:beta record value=202" },
                { question: "Find gamma", status: "completed", answer: "gamma:4:4:gamma record value=303" },
            ]);
            // Batch-owned server must be stopped and sidecar cleaned up after all workers finish.
            assert.equal(existsSync(join(dataDir, ".mikro-server.json")), false);
            // All 3 worker sessions must be persisted cleanly in persistent storage.
            const verifyStorage = new PgStorage();
            try {
                await verifyStorage.start(config.storage);
                const sessions = await verifyStorage.query("SELECT query, status FROM mikro_sessions ORDER BY query");
                assert.deepEqual(sessions, [
                    { query: "Find alpha", status: "completed" },
                    { query: "Find beta", status: "completed" },
                    { query: "Find gamma", status: "completed" },
                ]);
            }
            finally {
                await verifyStorage.stop();
            }
        }
        finally {
            console.log = origLog;
            await srv.close();
            await rm(dir, { recursive: true, force: true });
        }
    });
    it("keeps shared persistent PgStorage alive for sibling workers when one parallel worker fails", async () => {
        const dir = await mkdtemp(join(tmpdir(), "mikro-batch-pg-err-"));
        const dataDir = join(dir, "pgdata");
        const qFile = join(dir, "q.txt");
        await writeFile(qFile, "Find alpha\nFind beta\nFind gamma\n");
        const context = {
            type: "string",
            content: [
                "alpha record value=101",
                "beta record value=202",
                "gamma record value=303",
            ].join("\n"),
            metadata: "3 lines",
        };
        const srv = await withBatchServer((_idx, body) => {
            if (body.includes("Find beta")) {
                return { status: 500, text: "simulated upstream 500" };
            }
            const term = body.includes("Find alpha") ? "alpha" : "gamma";
            return {
                text: [
                    "```repl",
                    "import json, time",
                    "time.sleep(0.25)",
                    `hits = json.loads(pg_search(${JSON.stringify(term)}))`,
                    `answer = f"${term}:{pg_count()}:{hits[0]['content']}"`,
                    'FINAL_VAR("answer")',
                    "```",
                ].join("\n"),
            };
        });
        const config = {
            ...srv.config,
            storage: {
                ...srv.config.storage,
                enabled: "always",
                mode: "persistent",
                dataDir,
                port: 0,
            },
        };
        const logs = [];
        const origLog = console.log;
        console.log = (...args) => logs.push(args.map(String).join(" "));
        try {
            const aggregate = await runBatch(qFile, context, config, {
                maxIterations: 2,
                timeout: 30_000,
                parallel: 3,
                cache: false,
                storageMode: true,
            });
            assert.equal(aggregate.total_questions, 3);
            assert.equal(aggregate.completed, 2);
            assert.equal(aggregate.failed, 1);
            assert.equal(aggregate.timed_out, 0);
            const items = logs.slice(0, 3).map((l) => JSON.parse(l));
            assert.equal(items[0].status, "completed");
            assert.equal(items[0].answer, "alpha:3:alpha record value=101");
            assert.equal(items[1].status, "failed");
            assert.equal(items[1].failed, true);
            assert.equal(items[2].status, "completed");
            assert.equal(items[2].answer, "gamma:3:gamma record value=303");
            assert.equal(existsSync(join(dataDir, ".mikro-server.json")), false);
            const verifyStorage = new PgStorage();
            try {
                await verifyStorage.start(config.storage);
                const sessions = await verifyStorage.query("SELECT query, status FROM mikro_sessions ORDER BY query");
                assert.deepEqual(sessions, [
                    { query: "Find alpha", status: "completed" },
                    { query: "Find beta", status: "failed" },
                    { query: "Find gamma", status: "completed" },
                ]);
            }
            finally {
                await verifyStorage.stop();
            }
        }
        finally {
            console.log = origLog;
            await srv.close();
            await rm(dir, { recursive: true, force: true });
        }
    });
});
describe("genie-F3: runBatch --max-cost x --parallel in-flight bound", () => {
    function makeStubConfig(configDir) {
        return {
            system: null,
            tools: [],
            criteria: null,
            model: { provider: "batch-fixture", model: "control" },
            configDir,
            budget: { maxCost: null, maxTokens: null, maxDepth: null },
            contextConfig: { extensions: [".md"], exclude: [] },
            toolsLevel: "core",
            cache: { enabled: true, strategy: "full", retention: "long" },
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
            providers: [],
            configSource: "defaults",
            validate: null,
        };
    }
    async function runMaxCostBoundCase(parallel, totalQuestions = 12) {
        const dir = await mkdtemp(join(tmpdir(), `mikro-batch-bound-p${parallel}-`));
        const qFile = join(dir, "questions.txt");
        const questions = Array.from({ length: totalQuestions }, (_, i) => `Q${i + 1}`);
        await writeFile(qFile, `${questions.join("\n")}\n`);
        const perItemCost = 0.06;
        const maxCost = 0.05;
        const dispatched = [];
        let active = 0;
        let maxConcurrent = 0;
        const spyLoop = async (q) => {
            const order = dispatched.push(q);
            active++;
            if (active > maxConcurrent)
                maxConcurrent = active;
            // First item finishes earlier so it crosses maxCost while sibling workers
            // are still in flight; remaining in-flight workers settle afterwards and
            // must observe budgetStopped without dispatching any next item.
            await new Promise((r) => setTimeout(r, order === 1 ? 15 : 40));
            active--;
            return {
                answer: `ans:${q}`,
                references: [],
                usage: {
                    inputTokens: 100,
                    outputTokens: 20,
                    cacheReadTokens: 0,
                    cacheWriteTokens: 0,
                    totalCost: perItemCost,
                    llmCalls: 1,
                },
                iterations: 1,
                model: "batch-fixture/control",
                budgetHit: null,
            };
        };
        const logs = [];
        const errors = [];
        const origLog = console.log;
        const origErr = console.error;
        console.log = (...args) => logs.push(args.map(String).join(" "));
        console.error = (...args) => errors.push(args.map(String).join(" "));
        try {
            const aggregate = await runBatch(qFile, null, makeStubConfig(dir), {
                maxIterations: 2,
                maxCost,
                parallel,
                loop: spyLoop,
            });
            return { aggregate, dispatched, maxConcurrent, logs, errors, perItemCost, totalQuestions };
        }
        finally {
            console.log = origLog;
            console.error = origErr;
            await rm(dir, { recursive: true, force: true });
        }
    }
    it("caps --parallel 1 at 1 dispatched item ($0.06) and stops before item 2", async () => {
        const res = await runMaxCostBoundCase(1, 12);
        assert.equal(res.dispatched.length, 1);
        assert.deepEqual(res.dispatched, ["Q1"]);
        assert.equal(res.aggregate.total_questions, 12);
        assert.equal(res.aggregate.completed, 1);
        assert.equal(res.aggregate.failed, 0);
        assert.ok(Math.abs(res.aggregate.total_cost - 0.06) < 1e-9, `expected exact $0.06 spend under --parallel 1, got ${res.aggregate.total_cost}`);
        assert.ok(res.aggregate.total_cost < res.totalQuestions * res.perItemCost);
        assert.equal(res.logs.length, 2, "expected 1 item JSONL line + 1 aggregate line");
        assert.ok(res.errors.some((line) => /budget exceeded/i.test(line)), `expected budget exceeded stderr notice, got: ${JSON.stringify(res.errors)}`);
    });
    it("bounds --parallel 3 to at most 3 in-flight items (<= $0.18) and dispatches no 4th+ item", async () => {
        const res = await runMaxCostBoundCase(3, 12);
        assert.ok(res.dispatched.length >= 1 && res.dispatched.length <= 3, `expected 1..3 dispatched items under --parallel 3, got ${res.dispatched.length}: ${JSON.stringify(res.dispatched)}`);
        assert.equal(res.maxConcurrent, 3, "expected all 3 parallel workers in flight before cap stop");
        assert.equal(res.aggregate.total_questions, 12);
        assert.equal(res.aggregate.completed, res.dispatched.length);
        assert.equal(res.aggregate.failed, 0);
        assert.ok(res.aggregate.total_cost <= 0.18 + 1e-9, `expected total_cost <= $0.18 under --parallel 3, got ${res.aggregate.total_cost}`);
        assert.ok(res.aggregate.total_cost < res.totalQuestions * res.perItemCost, `expected total_cost strictly < full batch $${(res.totalQuestions * res.perItemCost).toFixed(2)}, got ${res.aggregate.total_cost}`);
        for (const q of res.dispatched) {
            const num = Number(q.slice(1));
            assert.ok(num <= 3, `4th+ item ${q} must not dispatch once cap is crossed`);
        }
        assert.equal(res.logs.length, res.dispatched.length + 1);
        assert.ok(res.errors.some((line) => /budget exceeded/i.test(line)), `expected budget exceeded stderr notice, got: ${JSON.stringify(res.errors)}`);
    });
    it("bounds --parallel 8 to at most 8 in-flight items (<= $0.48) and dispatches no 9th+ item", async () => {
        const res = await runMaxCostBoundCase(8, 12);
        assert.ok(res.dispatched.length >= 1 && res.dispatched.length <= 8, `expected 1..8 dispatched items under --parallel 8, got ${res.dispatched.length}: ${JSON.stringify(res.dispatched)}`);
        assert.equal(res.maxConcurrent, 8, "expected all 8 parallel workers in flight before cap stop");
        assert.equal(res.aggregate.total_questions, 12);
        assert.equal(res.aggregate.completed, res.dispatched.length);
        assert.equal(res.aggregate.failed, 0);
        assert.ok(res.aggregate.total_cost <= 0.48 + 1e-9, `expected total_cost <= $0.48 under --parallel 8, got ${res.aggregate.total_cost}`);
        assert.ok(res.aggregate.total_cost < res.totalQuestions * res.perItemCost, `expected total_cost strictly < full batch $${(res.totalQuestions * res.perItemCost).toFixed(2)}, got ${res.aggregate.total_cost}`);
        for (const q of res.dispatched) {
            const num = Number(q.slice(1));
            assert.ok(num <= 8, `9th+ item ${q} must not dispatch once cap is crossed`);
        }
        assert.equal(res.logs.length, res.dispatched.length + 1);
        assert.ok(res.errors.some((line) => /budget exceeded/i.test(line)), `expected budget exceeded stderr notice, got: ${JSON.stringify(res.errors)}`);
    });
});
//# sourceMappingURL=batch.test.js.map