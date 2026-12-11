import { isSessionId, ownsSession } from "./lib.js";

export const SESSION_READ_TIMEOUT_MS = 10_000;

type SessionReadContext = {
  apiBase: string;
  apiService?: Fetcher;
  agentBase: string;
  agentService?: Fetcher;
  userId?: string;
  token: string;
};

type SessionReadResult = { response: Response; error?: never } | { error: string; response?: never };

const unavailable =
  "No saved session is available to this account for that id. Check the session id in the Console /app/build/app/<id> URL or agent_build result.";
const verificationFailed = "Could not verify session ownership with FreeAppStore. Retry shortly; no agent session was accessed.";

/** Authorize before routing a browser id to the agent Durable Object. The API
 * performs a user-scoped lookup with the original first-party session token.
 * Namespace sessions predate the Console index and keep their existing gate.
 * Only GET status/history/diagnostics is exposed: never create, bind or resume.
 */
export async function readAgentSession(
  context: SessionReadContext,
  sessionId: string,
  endpoint: "status" | "history" | "diagnostics",
): Promise<SessionReadResult> {
  if (!isSessionId(sessionId)) return { error: "Invalid session id: use 1–128 letters, numbers, underscores or hyphens." };
  if (!context.userId || !context.token)
    return { error: "Reconnect the FreeAppStore connector to verify your account before reading a session." };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), SESSION_READ_TIMEOUT_MS);
  let verifying = true;
  try {
    const init: RequestInit = {
      method: "GET",
      headers: { Authorization: `Bearer ${context.token}` },
      signal: controller.signal,
      redirect: "manual",
    };
    if (!(await ownsSession(context.userId, sessionId))) {
      const url = `${context.apiBase}/v1/agent/sessions/${encodeURIComponent(sessionId)}`;
      // A binding failure must not retry through public routing or fail open.
      const ownership = context.apiService ? await context.apiService.fetch(url, init) : await fetch(url, init);
      if (!ownership.ok) {
        await ownership.body?.cancel();
        if (ownership.status === 401)
          return {
            error: "FreeAppStore could not authenticate your session. Reconnect the connector, then retry; no agent session was accessed.",
          };
        if (ownership.status === 403 || ownership.status === 404) return { error: unavailable };
        return { error: verificationFailed };
      }
      const data = (await ownership.json()) as { session?: { id?: unknown } | null };
      if (data.session === null) return { error: unavailable };
      if (!data.session || data.session.id !== sessionId) return { error: verificationFailed };
    }
    verifying = false;
    const url = `${context.agentBase}/session/${encodeURIComponent(sessionId)}/${endpoint}`;
    const response = context.agentService ? await context.agentService.fetch(url, init) : await fetch(url, init);
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401)
        return { error: "The VibeCode agent could not authenticate your session. Reconnect the FreeAppStore connector, then retry." };
      if (response.status === 403) return { error: "The VibeCode agent refused access to that session for this account." };
      if (response.status === 404 || response.status === 400) return { error: "No readable VibeCode session was found for that id." };
      return { error: `Could not read the VibeCode session: the agent answered HTTP ${response.status}. Retry shortly.` };
    }
    // Consume within the deadline so failed bodies become safe tool errors.
    const data: unknown = await response.json();
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("invalid_response");
    return { response: Response.json(data) };
  } catch {
    // Exception text may contain a credential or upstream response body.
    return { error: verifying ? verificationFailed : "Could not read the VibeCode session within its response limits. Retry shortly." };
  } finally {
    clearTimeout(timeout);
  }
}
