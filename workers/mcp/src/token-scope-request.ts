import { withBoundedBody } from "./request-limits.js";

const error = (code: "invalid_scope" | "invalid_request", description: string) =>
  Response.json(
    { error: code, error_description: description },
    {
      status: 400,
      headers: { "Cache-Control": "no-store" },
    },
  );
// RFC 6749 scope-token excludes quotes, backslashes, spaces and non-ASCII.
// Permit multiple separating spaces for existing clients, but no empty or
// whitespace-only scope (the provider otherwise treats an empty string as all).
const SCOPE_SYNTAX = /^[\x21\x23-\x5b\x5d-\x7e]+(?: +[\x21\x23-\x5b\x5d-\x7e]+)*$/;

/** Validate only the provider's supported token request format. The nested byte
 * cap keeps this safe when tested/called independently; production already calls
 * it inside withBoundedBody. No token/code/client credential is logged or echoed.
 */
export async function withTokenScopeValidation(request: Request, next: (request: Request) => Promise<Response>): Promise<Response> {
  if (request.method !== "POST" || new URL(request.url).pathname !== "/token") return next(request);
  return withBoundedBody(request, async (bounded) => {
    const type = bounded.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
    // workers-oauth-provider 0.8.1 accepts form encoding only, not JSON/multipart.
    if (type !== "application/x-www-form-urlencoded")
      return error("invalid_request", "Content-Type must be application/x-www-form-urlencoded");
    let form: URLSearchParams;
    try {
      form = new URLSearchParams(await bounded.clone().text());
    } catch {
      return error("invalid_request", "Request body must be valid form data");
    }
    const scopes = form.getAll("scope");
    if (scopes.length > 1) return error("invalid_request", "Scope must not be repeated");
    if (scopes.length === 1 && !SCOPE_SYNTAX.test(scopes[0]!))
      return error("invalid_scope", "An explicit scope must contain valid scope tokens");
    return next(bounded);
  });
}
