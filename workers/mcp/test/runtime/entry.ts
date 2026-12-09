// Local-only harness. Never deployed; identities and credentials are fixed fakes.
import { FasMcpAgent, type McpProps } from '../../src/index.js';
import { withBoundedBody } from '../../src/request-limits.js';
import { withRuntimeResponseBuffer } from '../../src/runtime-response.js';
import { withSessionContext } from '../../src/session-context.js';

export class RuntimeHarnessAgent extends FasMcpAgent {
  private readonly coldStartId = crypto.randomUUID();
  override async init() {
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
