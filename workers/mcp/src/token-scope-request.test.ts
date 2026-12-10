import { describe, expect, it, vi } from "vitest";
import { MAX_REQUEST_BODY_BYTES } from "./request-limits.js";
import { withTokenScopeValidation } from "./token-scope-request.js";

const tokenRequest = (body: BodyInit, type = "application/x-www-form-urlencoded") =>
  new Request("https://mcp.test/token", { method: "POST", headers: { "Content-Type": type }, body });

describe("token request scope syntax", () => {
  it.each(["", " ", "\t", "\n", "read\twrite", " read", "read ", 'read"write', "read\\write"])(
    "rejects an explicit invalid scope without calling the provider: %j",
    async (scope) => {
      const next = vi.fn();
      const response = await withTokenScopeValidation(tokenRequest(new URLSearchParams({ scope, refresh_token: "private" })), next);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: "invalid_scope" });
      expect(next).not.toHaveBeenCalled();
    },
  );

  it("rejects duplicate form scope fields even when one is empty", async () => {
    const next = vi.fn();
    const response = await withTokenScopeValidation(tokenRequest("scope=app_read&scope="), next);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "invalid_request" });
    expect(next).not.toHaveBeenCalled();
  });

  it.each(["application/json", "multipart/form-data", "text/plain"])(
    "leaves unsupported token content types disabled: %s",
    async (type) => {
      const next = vi.fn();
      const response = await withTokenScopeValidation(tokenRequest('{"scope":[]}', type), next);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: "invalid_request" });
      expect(next).not.toHaveBeenCalled();
    },
  );

  it.each([undefined, "read", "app_read app_write", "read  write"])(
    "preserves omitted or valid scope and passes the original body to the provider: %j",
    async (scope) => {
      const params = new URLSearchParams({ grant_type: "refresh_token", refresh_token: "private" });
      if (scope !== undefined) params.set("scope", scope);
      const next = vi.fn(async (request: Request) => Response.json({ body: await request.text() }));
      const response = await withTokenScopeValidation(tokenRequest(params), next);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ body: params.toString() });
      expect(next).toHaveBeenCalledOnce();
    },
  );

  it("bounds an undeclared streaming body before cloning or parsing", async () => {
    const next = vi.fn();
    const response = await withTokenScopeValidation(tokenRequest("x".repeat(MAX_REQUEST_BODY_BYTES + 1)), next);
    expect(response.status).toBe(413);
    expect(next).not.toHaveBeenCalled();
  });

  it("does not inspect other routes or GET discovery", async () => {
    const next = vi.fn(async () => new Response("untouched"));
    for (const request of [new Request("https://mcp.test/token"), new Request("https://mcp.test/mcp", { method: "POST", body: "scope=" })])
      expect(await (await withTokenScopeValidation(request, next)).text()).toBe("untouched");
    expect(next).toHaveBeenCalledTimes(2);
  });
});
