// Local regression fixture only. Never deploy: it substitutes a fixed consenting
// identity while exercising the real provider's encrypted tokens, code and refresh.
import OAuthProvider, { type OAuthHelpers, type OAuthProviderOptions } from '@cloudflare/workers-oauth-provider';
import { createRuntimeHandlers, runtimePermissions, runtimeScopeChallenge } from '../../src/runtime.js';
import { hasScope, MCP_SCOPES } from '../../src/safety.js';
import { restrictTokenScopes } from '../../src/token-scopes.js';
import { withTokenScopeValidation } from '../../src/token-scope-request.js';
import { hasCurrentTokenScopeVersion } from '../../src/token-scope-version.js';

interface Env {
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: OAuthHelpers;
}
type Props = { scopes: string[]; authorizationId: string; clientId: string; token: string; tokenScopeVersion?: number };
const options: OAuthProviderOptions<Env> = {
  apiRoute: '/api',
  apiHandler: {
    async fetch(request: Request, env: Env, ctx: ExecutionContext) {
      const props = (ctx as ExecutionContext & { props: Props }).props;
      if (!hasCurrentTokenScopeVersion(props))
        return Response.json({ error: 'refresh_required' }, { status: 401 });
      const context = { env, scopes: props.scopes };
      const path = new URL(request.url).pathname;
      if (path === '/api/write' && !hasScope(context, 'write'))
        return Response.json({ error: 'missing_scope' }, { status: 403 });
      if (path === '/api/app-read' && !runtimePermissions({ apiBase: '', ...props }).includes('app_read'))
        return Response.json(await createRuntimeHandlers(() => ({ apiBase: '', ...props })).listOpenApps(), { status: 403 });
      if (path === '/api/app-write' && !runtimePermissions({ apiBase: '', ...props }).includes('app_write'))
        return Response.json(runtimeScopeChallenge({ apiBase: '', ...props }, ['app_read', 'app_write'], 'No app operation was executed.'), { status: 403 });
      return Response.json({
        scopes: props.scopes,
        authorizationId: props.authorizationId,
        clientId: props.clientId,
        tokenScopeVersion: props.tokenScopeVersion,
        canWrite: hasScope(context, 'write'),
        appPermissions: runtimePermissions({ apiBase: '', ...props }),
      });
    },
  },
  defaultHandler: {
    async fetch(request: Request, env: Env) {
      const url = new URL(request.url);
      if (url.pathname === '/health') return Response.json({ ok: true });
      if (url.pathname !== '/authorize') return new Response('Not found', { status: 404 });
      const auth = await env.OAUTH_PROVIDER.parseAuthRequest(request);
      const legacy = url.searchParams.get('legacy') === '1';
      const props = {
        userId: 'test:scope-user',
        token: 'isolated-test-fas-session',
        ...(!legacy ? {
          scopes: auth.scope,
          authorizationId: crypto.randomUUID(),
          clientId: auth.clientId,
        } : {}),
      };
      const result = await env.OAUTH_PROVIDER.completeAuthorization({
        request: auth,
        userId: 'scope-user',
        scope: auth.scope,
        metadata: {},
        props,
        revokeExistingGrants: false,
      });
      return new Response(null, { status: 302, headers: { Location: result.redirectTo } });
    },
  },
  authorizeEndpoint: '/authorize',
  tokenEndpoint: '/token',
  clientRegistrationEndpoint: '/register',
  scopesSupported: [...MCP_SCOPES],
  allowPlainPKCE: false,
  tokenExchangeCallback: restrictTokenScopes,
};
const provider = new OAuthProvider<Env>(options);
// Test-only issuer reproducing already-issued pre-patch tokens. Never route
// this endpoint from the production entry: it intentionally omits the callback.
const previousProvider = new OAuthProvider<Env>({
  ...options,
  tokenEndpoint: '/previous-token',
  tokenExchangeCallback: undefined,
});

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    if (new URL(request.url).pathname === '/previous-token')
      return previousProvider.fetch(request, env, ctx);
    return withTokenScopeValidation(request, (validated) => provider.fetch(validated, env, ctx));
  },
};
