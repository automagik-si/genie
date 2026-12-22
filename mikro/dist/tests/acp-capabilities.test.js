import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PROTOCOL_VERSION } from "@agentclientprotocol/sdk";
import { MikroAcpAgent } from "../src/acp/agent.js";
describe("genie-F10: ACP mcpCapabilities truthfulness", () => {
    it("reports mcpCapabilities http: false and sse: false when no MCP client exists", async () => {
        const agent = new MikroAcpAgent({});
        const res = await agent.initialize({ protocolVersion: PROTOCOL_VERSION });
        assert.equal(res.agentCapabilities?.mcpCapabilities?.http, false);
        assert.equal(res.agentCapabilities?.mcpCapabilities?.sse, false);
    });
});
//# sourceMappingURL=acp-capabilities.test.js.map