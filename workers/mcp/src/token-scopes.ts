import { OAuthError, type TokenExchangeCallbackOptions, type TokenExchangeCallbackResult } from "@cloudflare/workers-oauth-provider";
import { MCP_SCOPES, type McpScope, parseScopes } from "./safety.js";
import { TOKEN_SCOPE_VERSION } from "./token-scope-version.js";

export { TOKEN_SCOPE_VERSION } from "./token-scope-version.js";

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** Provider callback inputs are effective token scopes, never consent requests. */
function knownScopes(value: unknown): McpScope[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(value.filter((scope): scope is McpScope => typeof scope === "string" && (MCP_SCOPES as readonly string[]).includes(scope))),
  ];
}

/** Keep authorization props aligned with this token's effective scope.
 * The provider otherwise supplies the original consent-grant props to a
 * downscoped access token. Updating accessTokenScope alone is insufficient.
 */
export function restrictTokenScopes(options: TokenExchangeCallbackOptions): TokenExchangeCallbackResult {
  if (!record(options.props)) throw new OAuthError("invalid_grant", { description: "Invalid authorization context" });
  const props = options.props;
  if (
    typeof props.userId !== "string" ||
    !props.userId ||
    typeof props.token !== "string" ||
    !props.token ||
    typeof options.clientId !== "string" ||
    !options.clientId ||
    (props.clientId !== undefined && props.clientId !== options.clientId) ||
    (props.authorizationId !== undefined && (typeof props.authorizationId !== "string" || !props.authorizationId))
  )
    throw new OAuthError("invalid_grant", { description: "Invalid authorization context" });
  const grantScopes = knownScopes(options.scope);
  // Old grants without recorded scopes retain only their builder-era ceiling.
  // A malformed or explicitly empty recorded value never invokes a fallback.
  const consentScopes = props.scopes === undefined || props.scopes === null ? parseScopes(undefined) : knownScopes(props.scopes);
  const scopes = knownScopes(options.requestedScope).filter((scope) => grantScopes.includes(scope) && consentScopes.includes(scope));
  const migrated = props.authorizationId === undefined || props.clientId === undefined || Object.hasOwn(props, "tokenScopeVersion");
  const { tokenScopeVersion: _oldVersion, ...consentProps } = props;
  const grantProps = {
    ...consentProps,
    authorizationId: props.authorizationId ?? crypto.randomUUID(),
    clientId: options.clientId,
  };
  return {
    accessTokenProps: { ...grantProps, scopes, tokenScopeVersion: TOKEN_SCOPE_VERSION },
    accessTokenScope: scopes,
    // Persist missing identity metadata once so refresh keeps the same grant
    // identity. Never replace the grant ceiling with one token's narrower scope.
    ...(migrated ? { newProps: grantProps } : {}),
  };
}
