import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { MikroAcpAgent } from "../src/acp/agent.js";
describe("genie-F4: ACP session/cancel aborts in-flight rlmLoop", () => {
    it("aborts active rlmLoop HTTP stream on cancel and frees promptInFlight", async () => {
        let requestCount = 0;
        let aborted1 = false;
        let resolveFirstArrived;
        const firstArrived = new Promise((resolve) => {
            resolveFirstArrived = resolve;
        });
        let resolveFirstClosed;
        const firstClosed = new Promise((resolve) => {
            resolveFirstClosed = resolve;
        });
        const server = createServer((req, res) => {
            requestCount++;
            if (requestCount === 1) {
                const markClosed = () => {
                    aborted1 = true;
                    resolveFirstClosed();
                };
                res.on("close", markClosed);
                req.socket?.on("close", markClosed);
                res.writeHead(200, { "Content-Type": "text/event-stream" });
                res.write(": keep-alive\n\n");
                resolveFirstArrived();
                return;
            }
            res.writeHead(200, { "Content-Type": "text/event-stream" });
            res.end(`data: ${JSON.stringify({
                id: "acp-cancel-2",
                object: "chat.completion.chunk",
                model: "control",
                choices: [{ index: 0, delta: { role: "assistant", content: 'FINAL("recovered")' }, finish_reason: "stop" }],
                usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
            })}\n\ndata: [DONE]\n\n`);
        });
        await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
        const addr = server.address();
        assert.ok(addr && typeof addr !== "string");
        const dir = await mkdtemp(join(tmpdir(), "mikro-acp-cancel-"));
        const sessionsDir = await mkdtemp(join(tmpdir(), "mikro-acp-cancel-sess-"));
        const prevSessionsDir = process.env.MIKRO_ACP_SESSIONS_DIR;
        const prevTimeout = process.env.MIKRO_ACP_RUN_TIMEOUT_MS;
        const prevKey = process.env.MIKRO_ACP_CANCEL_KEY;
        process.env.MIKRO_ACP_SESSIONS_DIR = sessionsDir;
        process.env.MIKRO_ACP_RUN_TIMEOUT_MS = "3000";
        process.env.MIKRO_ACP_CANCEL_KEY = "fixture-key";
        try {
            await mkdir(join(dir, ".mikro"), { recursive: true });
            await writeFile(join(dir, ".mikro", "mikro.yaml"), [
                "model:",
                "  provider: acp-cancel-fixture",
                "  model: control",
                "providers:",
                "  acp-cancel-fixture:",
                `    base-url: http://127.0.0.1:${addr.port}/v1`,
                "    api-key-env: MIKRO_ACP_CANCEL_KEY",
                "    models:",
                "      control:",
                "        cost: { input: 1, output: 2 }",
            ].join("\n") + "\n");
            const agent = new MikroAcpAgent({
                sessionUpdate: async () => { },
            });
            const { sessionId } = await agent.newSession({ cwd: dir, mcpServers: [] });
            const promptPromise = agent.prompt({
                sessionId,
                prompt: [{ type: "text", text: "hang" }],
            });
            await firstArrived;
            await agent.cancel({ sessionId });
            const outcome = await Promise.race([
                promptPromise,
                new Promise((_, reject) => setTimeout(() => reject(new Error("prompt() did not settle within 1500ms after session/cancel")), 1500)),
            ]);
            assert.equal(outcome.stopReason, "cancelled");
            await Promise.race([
                firstClosed,
                new Promise((_, reject) => setTimeout(() => reject(new Error("HTTP socket was not closed after session/cancel")), 500)),
            ]);
            assert.equal(aborted1, true, "in-flight HTTP request must be aborted on session/cancel");
            assert.equal(requestCount, 1);
            const second = await agent.prompt({
                sessionId,
                prompt: [{ type: "text", text: "second" }],
            });
            assert.equal(second.stopReason, "end_turn");
            assert.equal(requestCount, 2);
        }
        finally {
            server.closeAllConnections();
            await new Promise((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
            if (prevSessionsDir === undefined)
                delete process.env.MIKRO_ACP_SESSIONS_DIR;
            else
                process.env.MIKRO_ACP_SESSIONS_DIR = prevSessionsDir;
            if (prevTimeout === undefined)
                delete process.env.MIKRO_ACP_RUN_TIMEOUT_MS;
            else
                process.env.MIKRO_ACP_RUN_TIMEOUT_MS = prevTimeout;
            if (prevKey === undefined)
                delete process.env.MIKRO_ACP_CANCEL_KEY;
            else
                process.env.MIKRO_ACP_CANCEL_KEY = prevKey;
            await rm(dir, { recursive: true, force: true });
            await rm(sessionsDir, { recursive: true, force: true });
        }
    });
});
//# sourceMappingURL=acp-cancel.test.js.map