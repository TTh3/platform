import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { describe, expect, it } from "vitest";

describe("ChatGPT live-app plugin permission contract", () => {
  it.each(["mcp.json", ".mcp.json"])("requests live read/change scopes in %s", (file) => {
    const config = JSON.parse(readFileSync(new URL(`../integrations/chatgpt/freeappstore-hosted/${file}`, import.meta.url), "utf8"));
    const server = config.mcpServers.freeappstore;
    const auth = server.extensions["com.openai"].auth;
    expect(server.url).toBe("https://mcp.freeappstore.online/mcp");
    expect(auth.type).toBe("oauth");
    expect(auth.client.mode).toBe("dcr");
    expect(auth.baseScopes).toEqual(["read", "app_read", "app_write"]);
    expect(auth.defaultScopes).toEqual(auth.baseScopes);
  });
});
