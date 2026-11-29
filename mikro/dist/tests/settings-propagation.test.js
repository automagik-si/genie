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
                "budget.max_cost": 0.42,
                "budget.max_depth": 2,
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
});
//# sourceMappingURL=settings-propagation.test.js.map