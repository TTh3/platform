import { boundedToolOutput } from "./tool-output";

async function readLogBody(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return text + decoder.decode();
      const remaining = 512_000 - bytes;
      text += decoder.decode(chunk.value.subarray(0, remaining), { stream: true });
      bytes += chunk.value.length;
      if (bytes >= 512_000) {
        await reader.cancel();
        return `${text}\n[Job log exceeded the retained download limit.]`;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

/** GitHub's signed log URL gets no API Authorization header and never enters the result. */
export async function failedJobLog(repo: string, jobId: number, token: string, agentName: string): Promise<string> {
  try {
    const signal = AbortSignal.timeout(10_000);
    let response = await fetch(`https://api.github.com/repos/${repo}/actions/jobs/${jobId}/logs`, {
      headers: { Authorization: `Bearer ${token}`, "User-Agent": agentName, Accept: "application/vnd.github+json" },
      redirect: "manual",
      signal,
    });
    if (response.status === 302) {
      const url = new URL(response.headers.get("Location") ?? "");
      if (
        url.protocol !== "https:" ||
        (url.port && url.port !== "443") ||
        url.username ||
        url.password ||
        !/(?:\.blob\.core\.windows\.net|\.actions\.githubusercontent\.com)$/.test(url.hostname)
      )
        return "Failed job log detail unavailable.";
      response = await fetch(url.href, { redirect: "manual", signal });
    }
    if (!response.ok) return `Failed job log detail unavailable (HTTP ${response.status}).`;
    const text = await readLogBody(response);
    return boundedToolOutput(text.replaceAll(token, "[REDACTED]"), 4000);
  } catch {
    return "Failed job log detail unavailable.";
  }
}
