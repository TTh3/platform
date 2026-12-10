import type { TokenExchangeCallbackOptions } from "@cloudflare/workers-oauth-provider";
import { describe, expect, it, vi } from "vitest";

// OAuthProvider itself needs workerd's cloudflare:workers entrypoint. Its real
// crypto/storage/token handling is covered by test/token-scopes, not this unit.
vi.mock("@cloudflare/workers-oauth-provider", () => ({
  OAuthError: class extends Error {
    constructor(
      readonly code: string,
      options: { description: string },
    ) {
      super(options.description);
    }
  },
}));

import { hasCurrentTokenScopeVersion } from "./token-scope-version.js";
import { restrictTokenScopes, TOKEN_SCOPE_VERSION } from "./token-scopes.js";

const broad = ["read", "write", "runtime", "app_read", "app_write", "app_destructive"];
const props = {
  userId: "gh:963",
  token: "fas-session",
  scopes: broad,
  authorizationId: "11111111-1111-1111-1111-111111111111",
  clientId: "client-1",
};
const options = (overrides: Partial<TokenExchangeCallbackOptions> = {}): TokenExchangeCallbackOptions => ({
  grantType: "authorization_code" as TokenExchangeCallbackOptions["grantType"],
  clientId: "client-1",
  userId: "gh_963",
  grantId: "grant-1",
  scope: broad,
  requestedScope: broad,
  props,
  ...overrides,
});

describe("effective OAuth token scope props", () => {
  it.each(["authorization_code", "refresh_token"] as const)(
    "restricts %s access props to the effective requested token scope",
    (grantType) => {
      const result = restrictTokenScopes(
        options({
          grantType: grantType as TokenExchangeCallbackOptions["grantType"],
          requestedScope: ["app_read", "read"],
        }),
      );
      expect(result.accessTokenScope).toEqual(["app_read", "read"]);
      expect(result.accessTokenProps).toEqual({ ...props, scopes: ["app_read", "read"], tokenScopeVersion: TOKEN_SCOPE_VERSION });
      expect(result.newProps).toBeUndefined();
      expect(props.scopes).toEqual(broad);
    },
  );

  it.each([{ requestedScope: [] }, { requestedScope: ["unrecognized"] }, { requestedScope: ["openid", "profile"] }])(
    "grants nothing when the effective token scopes are $requestedScope",
    ({ requestedScope }) => {
      const result = restrictTokenScopes(options({ requestedScope }));
      expect(result.accessTokenScope).toEqual([]);
      expect(result.accessTokenProps.scopes).toEqual([]);
    },
  );

  it("intersects token, provider grant and consent ceilings without escalation", () => {
    const result = restrictTokenScopes(
      options({
        scope: ["read", "write", "app_read"],
        props: { ...props, scopes: ["read", "app_read", "app_write"] },
        requestedScope: ["app_write", "write", "read", "app_read", "app_read", "unknown"],
      }),
    );
    expect(result.accessTokenScope).toEqual(["read", "app_read"]);
    expect(result.accessTokenProps.scopes).toEqual(result.accessTokenScope);
  });

  it.each([[], "read", {}, false])("never falls back for an explicit malformed or empty consent ceiling: %j", (scopes) => {
    const result = restrictTokenScopes(options({ props: { ...props, scopes } }));
    expect(result.accessTokenProps.scopes).toEqual([]);
  });

  it("keeps legacy grants builder-only and persists one stable authorization identity", () => {
    const legacy = { userId: props.userId, token: props.token };
    const result = restrictTokenScopes(options({ props: legacy }));
    expect(result.accessTokenProps.scopes).toEqual(["read", "write", "runtime"]);
    expect(result.newProps.authorizationId).toMatch(/^[a-f0-9-]{36}$/);
    expect(result.newProps.clientId).toBe("client-1");
    expect(result.newProps).not.toHaveProperty("tokenScopeVersion");
    expect(result.accessTokenProps.tokenScopeVersion).toBe(TOKEN_SCOPE_VERSION);
    expect(legacy).not.toHaveProperty("authorizationId");
    const refreshed = restrictTokenScopes(options({ props: result.newProps, requestedScope: ["read"] }));
    expect(refreshed.accessTokenProps.authorizationId).toBe(result.newProps.authorizationId);
    expect(refreshed.accessTokenProps.scopes).toEqual(["read"]);
    expect(refreshed.newProps).toBeUndefined();
  });

  it("retains an explicit empty legacy grant while repairing missing identities", () => {
    const result = restrictTokenScopes(options({ props: { userId: props.userId, token: props.token, scopes: [] } }));
    expect(result.accessTokenProps.scopes).toEqual([]);
    expect(result.newProps.scopes).toEqual([]);
  });

  it("preserves an existing grant identity when only its client metadata needs migration", () => {
    const { clientId: _client, ...legacy } = props;
    const result = restrictTokenScopes(options({ props: legacy }));
    expect(result.newProps.authorizationId).toBe(props.authorizationId);
    expect(result.newProps.clientId).toBe(props.clientId);
  });

  it("keeps the version marker out of migrated grant props, even when stale grant metadata contains one", () => {
    const original = { ...props, tokenScopeVersion: 0 };
    const result = restrictTokenScopes(options({ props: original, requestedScope: ["read"] }));
    expect(result.newProps).not.toHaveProperty("tokenScopeVersion");
    expect(result.newProps.scopes).toEqual(broad);
    expect(result.accessTokenProps.scopes).toEqual(["read"]);
    expect(result.accessTokenProps.tokenScopeVersion).toBe(1);
    expect(original.tokenScopeVersion).toBe(0);
  });

  it.each([undefined, null, {}, { tokenScopeVersion: 0 }, { tokenScopeVersion: "1" }, { tokenScopeVersion: true }])(
    "rejects unmarked or stale token scope versions: %j",
    (value) => {
      expect(hasCurrentTokenScopeVersion(value)).toBe(false);
    },
  );

  it("accepts only the current numeric token scope marker", () => {
    expect(hasCurrentTokenScopeVersion({ tokenScopeVersion: TOKEN_SCOPE_VERSION })).toBe(true);
  });

  it.each([null, {}, { ...props, clientId: "other-client" }, { ...props, authorizationId: "" }, { ...props, authorizationId: false }])(
    "rejects invalid or mismatched authorization contexts",
    (invalid) => {
      expect(() => restrictTokenScopes(options({ props: invalid }))).toThrow("Invalid authorization context");
    },
  );
});
