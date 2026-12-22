import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { MikroAcpAgent } from "../src/acp/agent.js";
import { SessionStore } from "../src/acp/session-store.js";
describe("genie-F8: settings.json propagation to MCP and ACP", () => {
    it("applies settings.json model overrides over mikro.yaml in MCP and ACP while agent.yaml wins", async () => {
        const hits = [];
        const server = createServer(async (req, res) => {
            for await (const _c of req) {
                // drain
            }
            hits.push(req.url ?? "");
            res.writeHead(200, { "Content-Type": "text/event-stream" });
            res.end(`data: ${JSON.stringify({
                id: "f8-fixture",
                object: "chat.completion.chunk",
                model: "fixture-model",
                choices: [{ index: 0, delta: { role: "assistant", content: 'FINAL("ok")' }, finish_reason: "stop" }],
                usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
            })}\n\ndata: [DONE]\n\n`);
        });
        await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
        const addr = server.address();
        assert.ok(addr && typeof addr !== "string");
        const cwd = await mkdtemp(join(tmpdir(), "mikro-f8-cwd-"));
        const home = await mkdtemp(join(tmpdir(), "mikro-f8-home-"));
        const agentsDir = await mkdtemp(join(tmpdir(), "mikro-f8-agents-"));
        const acpSessionsDir = await mkdtemp(join(tmpdir(), "mikro-f8-acpsess-"));
        const prevHome = process.env.HOME;
        const prevKey = process.env.MIKRO_F8_KEY;
        const prevAcpSessions = process.env.MIKRO_ACP_SESSIONS_DIR;
        let transport;
        try {
            await mkdir(join(home, ".mikro"), { recursive: true });
            await writeFile(join(home, ".mikro", "settings.json"), JSON.stringify({
                "model.provider": "fixture-settings",
                "model.model": "settings-model",
            }));
            await mkdir(join(cwd, ".mikro"), { recursive: true });
            await writeFile(join(cwd, ".mikro", "mikro.yaml"), [
                "model:",
                "  provider: fixture-yaml",
                "  model: yaml-model",
                "providers:",
                "  fixture-yaml:",
                `    base-url: http://127.0.0.1:${addr.port}/yaml/v1`,
                "    api-key-env: MIKRO_F8_KEY",
                "    models:",
                "      yaml-model:",
                "        cost: { input: 1, output: 2 }",
                "  fixture-settings:",
                `    base-url: http://127.0.0.1:${addr.port}/settings/v1`,
                "    api-key-env: MIKRO_F8_KEY",
                "    models:",
                "      settings-model:",
                "        cost: { input: 1, output: 2 }",
                "  fixture-agent:",
                `    base-url: http://127.0.0.1:${addr.port}/agent/v1`,
                "    api-key-env: MIKRO_F8_KEY",
                "    models:",
                "      agent-model:",
                "        cost: { input: 1, output: 2 }",
            ].join("\n") + "\n");
            await mkdir(join(agentsDir, "pinned"), { recursive: true });
            await writeFile(join(agentsDir, "pinned", "agent.yaml"), "shape: single-step\nmodel: fixture-agent/agent-model\n");
            const env = {};
            for (const [k, v] of Object.entries(process.env)) {
                if (v !== undefined)
                    env[k] = v;
            }
            env.HOME = home;
            env.MIKRO_F8_KEY = "fixture-key";
            env.MIKRO_AGENTS_DIR = agentsDir;
            transport = new StdioClientTransport({
                command: process.execPath,
                args: [fileURLToPath(new URL("../src/cli.js", import.meta.url)), "mcp", "--dir", cwd],
                env,
                stderr: "pipe",
            });
            const client = new Client({ name: "f8-test", version: "1" });
            await client.connect(transport);
            const mcpRes = await client.callTool({ name: "mikro_query", arguments: { prompt: "ping" } });
            assert.equal(mcpRes.isError, false);
            assert.equal(hits[0], "/settings/v1/chat/completions", "MCP mikro_query must route via settings.json provider");
            const agentRes = await client.callTool({ name: "mikro_pinned", arguments: { prompt: "ping" } });
            assert.equal(agentRes.isError, false);
            assert.equal(hits[1], "/agent/v1/chat/completions", "agent.yaml model must override settings.json");
            await transport.close();
            transport = undefined;
            // Now verify ACP newSession + prompt under HOME=home
            process.env.HOME = home;
            process.env.MIKRO_F8_KEY = "fixture-key";
            process.env.MIKRO_ACP_SESSIONS_DIR = acpSessionsDir;
            const acpAgent = new MikroAcpAgent({
                sessionUpdate: async () => { },
            });
            const { sessionId } = await acpAgent.newSession({ cwd, mcpServers: [] });
            const stored = await new SessionStore().load(sessionId);
            assert.deepEqual(stored?.configSnapshot, {
                provider: "fixture-settings",
                model: "settings-model",
            });
            const promptRes = await acpAgent.prompt({
                sessionId,
                prompt: [{ type: "text", text: "ping acp" }],
            });
            assert.equal(promptRes.stopReason, "end_turn");
            assert.equal(hits[2], "/settings/v1/chat/completions", "ACP prompt must route via settings.json provider");
        }
        finally {
            await transport?.close().catch(() => { });
            if (prevHome === undefined)
                delete process.env.HOME;
            else
                process.env.HOME = prevHome;
            if (prevKey === undefined)
                delete process.env.MIKRO_F8_KEY;
            else
                process.env.MIKRO_F8_KEY = prevKey;
            if (prevAcpSessions === undefined)
                delete process.env.MIKRO_ACP_SESSIONS_DIR;
            else
                process.env.MIKRO_ACP_SESSIONS_DIR = prevAcpSessions;
            server.closeAllConnections();
            await new Promise((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
            await rm(cwd, { recursive: true, force: true });
            await rm(home, { recursive: true, force: true });
            await rm(agentsDir, { recursive: true, force: true });
            await rm(acpSessionsDir, { recursive: true, force: true });
        }
    });
    it("enforces budget.max_cost from settings.json in both MCP and ACP execution", async () => {
        let mcpHits = 0;
        let acpHits = 0;
        const server = createServer(async (req, res) => {
            const chunks = [];
            for await (const c of req) {
                chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
            }
            const body = Buffer.concat(chunks).toString("utf-8");
            const isAcp = body.includes("ACP_COST_CAP_PROBE");
            const turn = isAcp ? ++acpHits : ++mcpHits;
            // Turn 1 incurs $0.06 (10k input * $5/1M + 1k output * $10/1M), crossing settings.json budget.max_cost ($0.05)
            // without finalizing. If budget.max_cost is NOT propagated, turn 2 would run and return FINAL("over-budget").
            const content = turn === 1 ? "```repl\nx = 1 + 1\nprint(x)\n```" : 'FINAL("over-budget")';
            res.writeHead(200, { "Content-Type": "text/event-stream" });
            res.end(`data: ${JSON.stringify({
                id: `f8-cost-${isAcp ? "acp" : "mcp"}-${turn}`,
                object: "chat.completion.chunk",
                model: "cost-model",
                choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: "stop" }],
                usage: { prompt_tokens: 10000, completion_tokens: 1000, total_tokens: 11000 },
            })}\n\ndata: [DONE]\n\n`);
        });
        await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
        const addr = server.address();
        assert.ok(addr && typeof addr !== "string");
        const cwd = await mkdtemp(join(tmpdir(), "mikro-f8-cost-cwd-"));
        const home = await mkdtemp(join(tmpdir(), "mikro-f8-cost-home-"));
        const agentsDir = await mkdtemp(join(tmpdir(), "mikro-f8-cost-agents-"));
        const acpSessionsDir = await mkdtemp(join(tmpdir(), "mikro-f8-cost-acpsess-"));
        const prevHome = process.env.HOME;
        const prevAuth = process.env.MIKRO_TEST_BUDGET_ENV;
        const prevAcpSessions = process.env.MIKRO_ACP_SESSIONS_DIR;
        let transport;
        try {
            await mkdir(join(home, ".mikro"), { recursive: true });
            await writeFile(join(home, ".mikro", "settings.json"), JSON.stringify({
                "budget.max_cost": 0.05,
            }));
            await mkdir(join(cwd, ".mikro"), { recursive: true });
            // Deliberately omit budget.max-cost from mikro.yaml so ONLY settings.json supplies the cap.
            await writeFile(join(cwd, ".mikro", "mikro.yaml"), [
                "model:",
                "  provider: fixture-cost",
                "  model: cost-model",
                "providers:",
                "  fixture-cost:",
                `    base-url: http://127.0.0.1:${addr.port}/cost/v1`,
                "    api-key-env: MIKRO_TEST_BUDGET_ENV",
                "    models:",
                "      cost-model:",
                "        cost: { input: 5, output: 10 }",
            ].join("\n") + "\n");
            const env = {};
            for (const [k, v] of Object.entries(process.env)) {
                if (v !== undefined)
                    env[k] = v;
            }
            env.HOME = home;
            env.MIKRO_TEST_BUDGET_ENV = "fixture-val";
            env.MIKRO_AGENTS_DIR = agentsDir;
            transport = new StdioClientTransport({
                command: process.execPath,
                args: [fileURLToPath(new URL("../src/cli.js", import.meta.url)), "mcp", "--dir", cwd],
                env,
                stderr: "pipe",
            });
            const client = new Client({ name: "f8-cost-test", version: "1" });
            await client.connect(transport);
            const mcpRes = await client.callTool({
                name: "mikro_query",
                arguments: { prompt: "MCP_COST_CAP_PROBE" },
            });
            assert.equal(mcpRes.isError, true, "MCP mikro_query must stop with error when settings.json budget.max_cost is exceeded");
            const mcpText = mcpRes.content
                .map((c) => c.text ?? "")
                .join("\n");
            assert.match(mcpText, /max-cost/i, `expected max-cost stop reason in MCP output, got: ${mcpText}`);
            assert.doesNotMatch(mcpText, /over-budget/i, "MCP must not continue to iteration 2 after exceeding budget.max_cost");
            assert.equal(mcpHits, 1, "MCP must stop after 1 LLM call once settings.json budget.max_cost is exceeded");
            await transport.close();
            transport = undefined;
            // Verify ACP enforces budget.max_cost from settings.json on prompt execution
            process.env.HOME = home;
            process.env.MIKRO_TEST_BUDGET_ENV = "fixture-val";
            process.env.MIKRO_ACP_SESSIONS_DIR = acpSessionsDir;
            const acpAgent = new MikroAcpAgent({
                sessionUpdate: async () => { },
            });
            const { sessionId } = await acpAgent.newSession({ cwd, mcpServers: [] });
            await assert.rejects(() => acpAgent.prompt({
                sessionId,
                prompt: [{ type: "text", text: "ACP_COST_CAP_PROBE" }],
            }), (err) => {
                const msg = err instanceof Error ? err.message : "";
                const serialized = `${msg} ${JSON.stringify(err)}`;
                assert.match(serialized, /max-cost/i, `expected max-cost error from ACP prompt, got: ${serialized}`);
                return true;
            });
            assert.equal(acpHits, 1, "ACP must stop after 1 LLM call once settings.json budget.max_cost is exceeded");
        }
        finally {
            await transport?.close().catch(() => { });
            if (prevHome === undefined)
                delete process.env.HOME;
            else
                process.env.HOME = prevHome;
            if (prevAuth === undefined)
                delete process.env.MIKRO_TEST_BUDGET_ENV;
            else
                process.env.MIKRO_TEST_BUDGET_ENV = prevAuth;
            if (prevAcpSessions === undefined)
                delete process.env.MIKRO_ACP_SESSIONS_DIR;
            else
                process.env.MIKRO_ACP_SESSIONS_DIR = prevAcpSessions;
            server.closeAllConnections();
            await new Promise((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
            await rm(cwd, { recursive: true, force: true });
            await rm(home, { recursive: true, force: true });
            await rm(agentsDir, { recursive: true, force: true });
            await rm(acpSessionsDir, { recursive: true, force: true });
        }
    });
});
//# sourceMappingURL=settings-propagation.test.js.map