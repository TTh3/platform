// Local-only harness. Never deployed; identities and credentials are fixed fakes.
import { FasMcpAgent, type McpProps } from '../../src/index.js';
import { withBoundedBody } from '../../src/request-limits.js';
import { withRuntimeResponseBuffer } from '../../src/runtime-response.js';
import { withSessionContext } from '../../src/session-context.js';

export class RuntimeHarnessAgent extends FasMcpAgent {
  private readonly coldStartId = crypto.randomUUID();
  override async init() {
    // Fixed local-only service stand-ins exercise production tool wiring without
    // contacting the platform or reading a real account/session.
    const sessionId = '12345678-1234-4123-8123-123456789abc';
    const diagnostics = { version: 1, turn: { active: false, phase: null }, steps: { items: [
      { name: 'run_compliance_check', phase: 'failed', checks: [{ code: 'fonts', name: 'Brand fonts', status: 'fail', remediation: 'Include Manrope and Fraunces.' }] },
    ] }, preview: { revision: 'a'.repeat(64), errors: [] } };
    this.env.API_SERVICE = { fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (request.method !== 'GET') return Response.json({ error: 'fixture_read_only' }, { status: 405 });
      if (new URL(request.url).pathname === `/v1/agent/sessions/${sessionId}`)
        return Response.json({ session: request.headers.get('authorization') === 'Bearer fixed-test-session-not-a-credential' ? { id: sessionId } : null });
      return Response.json({ error: 'fixture_not_found' }, { status: 404 });
    } } as Fetcher;
    this.env.AGENT_SERVICE = { fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (request.method !== 'GET') return Response.json({ error: 'fixture_read_only' }, { status: 405 });
      const path = new URL(request.url).pathname;
      if (path === `/session/${sessionId}/diagnostics`) return Response.json(diagnostics);
      if (path === `/session/${sessionId}/status`) return Response.json({ diagnostics, devStatus: { state: 'idle' } });
      return Response.json({ error: 'fixture_not_found' }, { status: 404 });
    } } as Fetcher;
    await super.init();
    this.server.registerTool('runtime_test_context', {
      title: 'Inspect test authorization metadata',
      description: 'Local harness only; returns fixed, non-secret authorization metadata.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {},
    }, async () => ({ content: [{ type: 'text' as const, text: JSON.stringify({
      userId: this.props.userId, authorizationId: this.props.authorizationId,
      clientId: this.props.clientId, scopes: this.props.scopes, readOnly: this.props.readOnly,
      coldStartId: this.coldStartId,
    }) }] }));
  }
}
const route = withSessionContext(withRuntimeResponseBuffer(RuntimeHarnessAgent.serve('/mcp')));
const baseline: McpProps = {
  userId: 'runtime-test', token: 'fixed-test-session-not-a-credential',
  authorizationId: 'fixed-test-authorization', clientId: 'fixed-test-client',
  readOnly: false, scopes: ['read', 'app_read', 'app_write'],
  tokenScopeVersion: 1,
};
function trustedContext(request: Request): McpProps {
  switch (request.headers.get('X-Test-Context')) {
    case 'other-account': return { ...baseline, userId: 'other-test-account', token: 'another-fixed-test-session' };
    case 'other-grant': return { ...baseline, authorizationId: 'another-test-authorization' };
    case 'scope-down': return { ...baseline, scopes: ['read'] };
    case 'empty-scope': return { ...baseline, scopes: [] };
    case 'read-only': return { ...baseline, readOnly: true };
    case 'legacy-token': return { ...baseline, tokenScopeVersion: undefined };
    case 'invalid-version': return { ...baseline, tokenScopeVersion: 2 };
    case 'refreshed': return { ...baseline, scopes: ['app_write', 'read', 'app_read'] };
    default: return { ...baseline };
  }
}
export default {
  fetch(request: Request, env: unknown, ctx: ExecutionContext) {
    return withBoundedBody(request, async (bounded) => route.fetch(bounded, env, {
      props: trustedContext(request),
      waitUntil: ctx.waitUntil.bind(ctx), passThroughOnException: ctx.passThroughOnException.bind(ctx),
    } as ExecutionContext));
  },
};
